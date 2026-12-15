import { sleep, log } from './util.js';

/**
 * Telegram sender with a FIFO queue. Telegram allows ~20 messages/minute into one
 * group/channel and answers 429 with retry_after when exceeded; we pace to ~1/s
 * and honour retry_after so nothing is dropped during bursts.
 */
export function createTelegram({ token, chatId, minGapMs = 1000, dryRun = false }) {
  const queue = [];
  let running = false;
  let last = 0;

  async function send(text) {
    if (dryRun) return console.log('\n' + text.replace(/<[^>]+>/g, '') + '\n');
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            chat_id: chatId,
            text,
            parse_mode: 'HTML',
            link_preview_options: { is_disabled: true },
          }),
          signal: AbortSignal.timeout(10_000),
        });
        const j = await res.json();
        if (j.ok) return;
        if (j.error_code === 429) {
          await sleep((j.parameters?.retry_after || 3) * 1000);
          continue;
        }
        log(`[telegram] ${j.error_code} ${j.description}`);
        return;
      } catch (e) {
        log(`[telegram] ${e.message}`);
        await sleep(1000 * (attempt + 1));
      }
    }
  }

  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const wait = last + minGapMs - Date.now();
      if (wait > 0) await sleep(wait);
      last = Date.now();
      await send(queue.shift());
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

  /** Verify token, chat and posting rights at startup; logs a plain-English reason if not. */
  async function check() {
    try {
      const me = await api('getMe');
      if (!me.ok) return log(`[telegram] PROBLEM: TELEGRAM_BOT_TOKEN rejected (${me.description}). Copy it again from @BotFather.`);
      const chat = await api('getChat', { chat_id: chatId });
      if (!chat.ok) {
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

  return {
    check,
    post(text) {
      queue.push(text);
      pump();
    },
    get backlog() {
      return queue.length;
    },
  };
}
