import { sleep, log } from './util.js';

/**
 * Telegram sender with a FIFO queue. Telegram allows ~20 messages/minute into one
 * group/channel and answers 429 with retry_after when exceeded; we pace to ~1/s
 * and honour retry_after so nothing is dropped during bursts.
 */
export function createTelegram({ token, chatId: initialChatId, minGapMs = 1000, dryRun = false }) {
  // Values pasted into dashboards often carry quotes, spaces or invisible characters.
  let disabled = false;
  let chatId = String(initialChatId ?? '').replace(/[\s"'`\u200b-\u200f\ufeff]/g, '');
  const queue = [];
  let running = false;
  let last = 0;

  let botId = null;
  let stopped = false;
  const postHandlers = [];
  const callbackHandlers = [];
  const adminCache = new Map(); // userId -> { at, ok }
  let polling = false;

  // Queue items are { text } for the tracker chat, or { chatId, text, replyTo, replyMarkup }.
  async function send(item) {
    const { text } = item;
    if (dryRun) {
      const btn = item.replyMarkup?.inline_keyboard?.flat().map((b) => `[${b.text} -> ${b.url}]`).join(' ');
      const where = item.chatId != null ? ` (to ${item.chatId}${item.replyTo ? `, reply to #${item.replyTo}` : ''})` : '';
      console.log('\n' + text.replace(/<[^>]+>/g, '') + (btn ? `\n${btn}` : '') + where + '\n');
      return null;
    }
    const body = {
      chat_id: item.chatId ?? chatId,
      text,
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    };
    // allow_sending_without_reply: if the alert was deleted, still post the card.
    if (item.replyTo) body.reply_parameters = { message_id: item.replyTo, allow_sending_without_reply: true };
    if (item.replyMarkup) body.reply_markup = item.replyMarkup;
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(10_000),
        });
        const j = await res.json();
        if (j.ok) return j.result?.message_id ?? null;
        if (j.error_code === 429) {
          await sleep((j.parameters?.retry_after || 3) * 1000);
          continue;
        }
        log(`[telegram] ${j.error_code} ${j.description}`);
        // A button Telegram rejects must not cost the alert: drop copy buttons, then all buttons.
        if (j.error_code === 400 && body.reply_markup) {
          const rows = body.reply_markup.inline_keyboard?.map((r) => r.filter((b) => !b.copy_text)).filter((r) => r.length);
          const hadCopy = JSON.stringify(body.reply_markup).includes('copy_text');
          if (hadCopy && rows?.length) body.reply_markup = { inline_keyboard: rows };
          else delete body.reply_markup;
          continue;
        }
        return null;
      } catch (e) {
        log(`[telegram] ${e.message}`);
        await sleep(1000 * (attempt + 1));
      }
    }
    return null;
  }

  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const wait = last + minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      const item = queue.shift();
      const id = await send(item);
      item.done?.(id);
    }
    running = false;
  }

  async function api(method, body) {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(10_000),
    });
    return res.json();
  }

  /**
   * TELEGRAM_CHAT_ID didn't work: try the common "-100" prefix mistake, then look at the
   * bot's recent updates for a channel it was added to. Returns a working chat id or null.
   */
  async function discoverChat(reason) {
    const raw = String(chatId ?? '').trim();
    const candidates = [];
    if (/^\d+$/.test(raw)) candidates.push(`-100${raw}`, `-${raw}`);
    if (/^-\d+$/.test(raw) && !raw.startsWith('-100')) candidates.push(`-100${raw.slice(1)}`);
    if (raw && !/^-?\d+$/.test(raw) && !raw.startsWith('@')) candidates.push(`@${raw.replace(/^https?:\/\/t\.me\//, '')}`);
    for (const c of candidates) {
      if ((await api('getChat', { chat_id: c })).ok) {
        log(`[telegram] TELEGRAM_CHAT_ID "${raw}" didn't work, "${c}" does. Using it (set TELEGRAM_CHAT_ID=${c} to make it permanent).`);
        return c;
      }
    }
    const up = await api('getUpdates', { allowed_updates: ['my_chat_member', 'channel_post', 'message'], timeout: 0 });
    const chats = new Map();
    for (const u of up.result || []) {
      const c = (u.my_chat_member || u.channel_post || u.message)?.chat;
      if (c && (c.type === 'channel' || c.type === 'supergroup' || c.type === 'group')) chats.set(String(c.id), c.title);
    }
    // Never switch to another chat on our own: that could post alerts somewhere unintended.
    log(
      `[telegram] PROBLEM: TELEGRAM_CHAT_ID "${raw}" not found (${reason}); NOT posting anywhere. ` +
        (chats.size
          ? `Chats this bot can see: ${[...chats].map(([i, t]) => `"${t}" = ${i}`).join(', ')}. `
          : 'This bot has seen no channel in the last 24h. ') +
        `Make this bot an admin of your channel, post a message there, and redeploy.`
    );
    return null;
  }

  /** Verify token, chat and posting rights at startup; logs a plain-English reason if not. */
  async function check() {
    try {
      const me = await api('getMe');
      if (!me.ok) return log(`[telegram] PROBLEM: TELEGRAM_BOT_TOKEN rejected (${me.description}). Copy it again from @BotFather.`);
      botId = me.result.id;
      log(`[telegram] bot is @${me.result.username}, TELEGRAM_CHAT_ID is "${chatId}"`);
      if (chatId.replace(/^-(100)?/, '') === String(me.result.id)) {
        log(`[telegram] PROBLEM: TELEGRAM_CHAT_ID is the bot's own id, not the channel's. Looking for the channel instead.`);
      }
      let chat = await api('getChat', { chat_id: chatId });
      if (!chat.ok) {
        const found = await discoverChat(chat.description);
        if (found) {
          chatId = found;
          chat = await api('getChat', { chat_id: chatId });
        }
      }
      if (!chat.ok) {
        disabled = true;
        return log(
          `[telegram] PROBLEM: can't open chat "${chatId}" (${chat.description}). ` +
            `TELEGRAM_CHAT_ID must be the channel's -100... id or @username, and @${me.result.username} must be an admin of it.`
        );
      }
      const m = await api('getChatMember', { chat_id: chatId, user_id: me.result.id });
      const st = m.result?.status;
      if (chat.result.type === 'channel' && !(st === 'administrator' && m.result.can_post_messages !== false)) {
        return log(`[telegram] PROBLEM: @${me.result.username} is "${st || 'not a member'}" in the channel. Make it an admin with "Post messages".`);
      }
      log(`[telegram] OK: @${me.result.username} can post to "${chat.result.title || chatId}"`);
    } catch (e) {
      log(`[telegram] check failed: ${e.message}`);
    }
  }

  /**
   * ONE long-poll loop for the whole bot (a second getUpdates poller on the same token gets
   * 409 Conflict). Every channel post / message goes to each handler registered with onPost.
   */
  function startPolling() {
    if (dryRun || polling) return;
    polling = true;
    let offset = 0;
    (async function loop() {
      while (!stopped) {
        try {
          const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ offset, timeout: 25, allowed_updates: ['message', 'channel_post', 'callback_query'] }),
            signal: AbortSignal.timeout(35_000),
          });
          const j = await res.json();
          if (!j.ok) {
            await sleep(j.error_code === 409 ? 30_000 : 5000); // 409: another instance is polling
            continue;
          }
          for (const u of j.result) {
            offset = u.update_id + 1;
            if (u.callback_query) {
              for (const h of callbackHandlers) {
                try {
                  await h(u.callback_query);
                } catch (e) {
                  log(`[telegram] button handler failed: ${e.message}`);
                }
              }
              continue;
            }
            const m = u.channel_post || u.message;
            if (!m) continue;
            for (const h of postHandlers) {
              try {
                await h(m);
              } catch (e) {
                log(`[telegram] update handler failed: ${e.message}`);
              }
            }
          }
        } catch {
          await sleep(5000);
        }
      }
      polling = false;
    })();
  }

  /** Receive every message / channel post from any chat this bot is in. */
  function onPost(handler) {
    postHandlers.push(handler);
    startPolling();
  }

  /**
   * "/command arg" posts in the configured chat (channel posts included).
   * Only messages from that chat are honoured.
   */
  function onCommand(handler) {
    onPost((m) => {
      // The tracker chat, or a private chat with the bot (the handler checks who is asking there).
      if (!m?.text || (String(m.chat.id) !== String(chatId) && m.chat.type !== 'private')) return;
      const hit = m.text.trim().match(/^\/(\w+)(?:@\w+)?\s*(.*)$/s);
      if (hit) return handler(hit[1].toLowerCase(), hit[2].trim(), m);
    });
  }

  /** Tap-button presses (inline keyboard callback_data). */
  function onCallback(handler) {
    callbackHandlers.push(handler);
    startPolling();
  }

  /** Is this user an admin/owner of the tracker chat? Cached 10 minutes. */
  async function isAdmin(userId) {
    const hit = adminCache.get(userId);
    if (hit && Date.now() - hit.at < 600_000) return hit.ok;
    const m = await api('getChatMember', { chat_id: chatId, user_id: userId }).catch(() => null);
    const ok = ['administrator', 'creator'].includes(m?.result?.status);
    adminCache.set(userId, { at: Date.now(), ok });
    return ok;
  }

  return {
    check,
    onCommand,
    onPost,
    onCallback,
    isAdmin,
    /** Popup or toast answer to a button press. */
    answerCallback(id, text, alert = false) {
      return api('answerCallbackQuery', { callback_query_id: id, text, show_alert: alert }).catch(() => null);
    },
    /** Register the "/" menu (private chats with the bot; Telegram channels have no "/" menu). */
    setCommands(commands) {
      if (dryRun) return;
      return api('setMyCommands', { commands }).then((r) => !r.ok && log(`[telegram] setMyCommands: ${r.description}`)).catch(() => null);
    },
    pin(messageId) {
      if (dryRun || !messageId) return;
      return api('pinChatMessage', { chat_id: chatId, message_id: messageId, disable_notification: true })
        .then((r) => !r.ok && log(`[telegram] pin failed (${r.description}): give the bot "Pin messages" rights to pin the menu.`))
        .catch(() => null);
    },
    get chatId() {
      return chatId;
    },
    /** Post to the tracker chat. Resolves to the message id (null if not sent). */
    post(text, { replyTo, replyMarkup } = {}) {
      if (disabled) return Promise.resolve(null);
      return new Promise((done) => {
        queue.push({ text, replyTo, replyMarkup, done });
        pump();
      });
    },
    /** Upload a file to the tracker chat only (never another chat). Resolves to true when sent. */
    async sendFile(filename, content, caption = '') {
      if (dryRun) return console.log(`\n[file] ${filename} (${content.length} bytes) ${caption}\n`), true;
      if (disabled) return false;
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', caption);
      form.append('document', new Blob([content], { type: 'application/json' }), filename);
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
        const j = await res.json();
        if (!j.ok) log(`[telegram] sendDocument ${filename}: ${j.error_code} ${j.description}`);
        return !!j.ok;
      } catch (e) {
        log(`[telegram] sendDocument ${filename}: ${e.message}`);
        return false;
      }
    },
    /** Send to any chat (e.g. the alerts channel), optionally as a reply with buttons. */
    sendReply(toChatId, text, { replyTo, replyMarkup } = {}) {
      queue.push({ chatId: toChatId, text, replyTo, replyMarkup });
      pump();
    },
    get botId() {
      return botId;
    },
    stop() {
      stopped = true;
    },
    get backlog() {
      return queue.length;
    },
  };
}
