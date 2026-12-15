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

  return {
    post(text) {
      queue.push(text);
      pump();
    },
    get backlog() {
      return queue.length;
    },
  };
}
