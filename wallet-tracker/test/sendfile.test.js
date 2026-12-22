import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTelegram } from '../src/telegram.js';

test('sendFile uploads to the configured chat only', async () => {
  const seen = [];
  const orig = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    seen.push({ url, chat: opts.body.get('chat_id'), name: opts.body.get('document').name });
    return { json: async () => ({ ok: true }) };
  };
  try {
    const tg = createTelegram({ token: 'T', chatId: ' -100123 ' });
    assert.equal(await tg.sendFile('calls.json', Buffer.from('[]'), 'cap'), true);
    assert.equal(seen.length, 1);
    assert.match(seen[0].url, /sendDocument$/);
    assert.equal(seen[0].chat, '-100123');
    assert.equal(seen[0].name, 'calls.json');
  } finally {
    globalThis.fetch = orig;
  }
});

test('sendFile reports failure instead of throwing', async () => {
  const orig = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('network down'); };
  try {
    const tg = createTelegram({ token: 'T', chatId: '-100123' });
    assert.equal(await tg.sendFile('buys.json', Buffer.from('{}')), false);
  } finally {
    globalThis.fetch = orig;
  }
});
