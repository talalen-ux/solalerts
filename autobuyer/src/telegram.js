/**
 * Minimal Telegram for the auto-buyer: posts to AUTOBUY_CHAT_ID and takes commands only from that chat.
 * Needs its OWN bot (AUTOBUY_BOT_TOKEN): two programs polling one bot token conflict.
 * Without a token it only logs.
 */
export function createTelegram(cfg, log) {
  const on = !!(cfg.tgToken && cfg.tgChat);
  const api = (method, body) =>
    fetch(`https://api.telegram.org/bot${cfg.tgToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(35_000),
    }).then((r) => r.json());
  const queue = [];
  let running = false;
  async function pump() {
    if (running) return;
    running = true;
    while (queue.length) {
      const text = queue.shift();
      try {
        const j = await api('sendMessage', { chat_id: cfg.tgChat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
        if (!j.ok) {
          if (j.error_code === 429) {
            queue.unshift(text);
            await new Promise((r) => setTimeout(r, (j.parameters?.retry_after || 3) * 1000));
          } else log(`[telegram] ${j.error_code} ${j.description}`);
        }
      } catch (e) {
        log(`[telegram] ${e.message}`);
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    running = false;
  }
  if (on) {
    api('setMyCommands', {
      commands: [
        { command: 'positions', description: 'Open positions' },
        { command: 'pnl', description: 'Profit and loss' },
        { command: 'pause', description: 'Stop buying (still manages exits)' },
        { command: 'resume', description: 'Start buying again' },
        { command: 'sellall', description: 'Sell every open position now' },
        { command: 'skipped', description: 'Why alerts were not bought' },
      ],
    }).catch(() => {});
  }
  return {
    post(text) {
      if (!on) return log('[tg]', text.replace(/<[^>]+>/g, ''));
      queue.push(text);
      pump();
    },
    onCommand(handler) {
      if (!on) return;
      let offset = 0;
      (async function loop() {
        for (;;) {
          try {
            const j = await api('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'channel_post'] });
            for (const u of j.result || []) {
              offset = u.update_id + 1;
              const m = u.message || u.channel_post;
              if (!m?.text || String(m.chat.id) !== String(cfg.tgChat)) continue;
              const hit = m.text.trim().match(/^\/(\w+)/);
              if (hit) await handler(hit[1].toLowerCase());
            }
            if (!j.ok) await new Promise((r) => setTimeout(r, 10_000));
          } catch {
            await new Promise((r) => setTimeout(r, 5000));
          }
        }
      })();
    },
  };
}
