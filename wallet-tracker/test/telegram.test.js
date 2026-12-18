import test from 'node:test';
import assert from 'node:assert/strict';
import { createTelegram } from '../src/telegram.js';

test('a rejected button never costs the alert: copy button dropped, then all buttons', async () => {
  const realFetch = globalThis.fetch;
  const bodies = [];
  globalThis.fetch = async (url, opts) => {
    const body = JSON.parse(opts.body);
    bodies.push(body);
    const bad = JSON.stringify(body.reply_markup || {}).includes('copy_text');
    return { json: async () => (bad ? { ok: false, error_code: 400, description: 'Bad Request: unsupported button' } : { ok: true, result: { message_id: 9 } }) };
  };
  try {
    const tg = createTelegram({ token: 'x', chatId: '-100', minGapMs: 0 });
    const markup = { inline_keyboard: [[{ text: '𝕏', url: 'https://x.com' }, { text: '📋 CA', copy_text: { text: 'T' } }]] };
    const id = await tg.post('hello', { replyMarkup: markup });
    assert.equal(id, 9);
    assert.equal(bodies.length, 2);
    assert.deepEqual(bodies[1].reply_markup, { inline_keyboard: [[{ text: '𝕏', url: 'https://x.com' }]] });
  } finally {
    globalThis.fetch = realFetch;
  }
});
