import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseAlert,
  createFirstAlerts,
  messageLink,
  formatFirstAlertCard,
  startFirstAlerts,
} from '../src/firstalert.js';
import { createTelegram } from '../src/telegram.js';

const NANA = '0x4953ff0b1ac5b578015ed8e0e43996b28d750492';
const MINT = '7GCihgDB8fe6KNjn2MYtkzZcRjQy3t9GHdC8uHYmW2hr';
const PUMP = 'Fq9bcbWwXjSvtZDNrCbVHuDBAYyUv2Z9yJmcpkgYpump';

test('parseAlert: realistic formats', () => {
  const a = parseAlert(`🔔 Filter 1 - PLAIN-BROAD (complement of tight)\n$NANA Banana Cat\nCA: ${NANA}\nMC: $23.5K | Buyers 42`);
  assert.deepEqual(a, { address: NANA, chain: 'evm', mcapUsd: 23500, filter: 'Filter 1 - PLAIN-BROAD (complement of tight)', symbol: 'NANA' });

  const b = parseAlert(`Filter 2 - PLAIN-TIGHT (no hooks)\nToken: ${NANA.toUpperCase().replace('0X', '0x')}\nMarket Cap $1.2M`);
  assert.equal(b.address.toLowerCase(), NANA);
  assert.equal(b.mcapUsd, 1_200_000);

  // Comma thousands, value before the label.
  const c = parseAlert(`💰 $23,519 MC\n${NANA}`);
  assert.equal(c.mcapUsd, 23519);

  // Solana mint (pump suffix), mcap in millions, filter label "Filter: X".
  const d = parseAlert(`Filter: T20-PRIME\n$WIF\nMint: ${PUMP}\nmcap 2.5m`);
  assert.equal(d.chain, 'solana');
  assert.equal(d.address, PUMP); // Solana addresses keep their case
  assert.equal(d.mcapUsd, 2_500_000);
  assert.equal(d.filter, 'T20-PRIME');

  // No market cap in the message.
  const e = parseAlert(`New token ${MINT}`);
  assert.equal(e.address, MINT);
  assert.equal(e.mcapUsd, null);

  // No address at all.
  assert.equal(parseAlert('Filter 1 fired: $NANA MC $23K'), null);
  assert.equal(parseAlert(''), null);

  // ATH / launch figures are not the current market cap.
  assert.equal(parseAlert(`ATH MC: $500K\nMC: $40K\n${NANA}`).mcapUsd, 40000);
  // FDV only as a fallback.
  assert.equal(parseAlert(`FDV $88K\n${NANA}`).mcapUsd, 88000);
});

test('parseAlert: the labelled token wins over wallets, pairs and tx hashes', () => {
  const dev = '0x1111111111111111111111111111111111111111';
  const pair = '0x2222222222222222222222222222222222222222';
  const tx = '0x' + 'ab'.repeat(32);
  const p = parseAlert(`Dev wallet: ${dev}\nPair: ${pair}\nTx ${tx}\nCA: ${NANA}\nMC $30K`);
  assert.equal(p.address, NANA);
  // "Dev address:" is a wallet even though it says address; "Hooked · CA:" is still the token.
  assert.equal(parseAlert(`Dev address: ${dev}\nHooked · CA: ${NANA}`).address, NANA);
  // A 64-hex tx hash alone is not a token.
  assert.equal(parseAlert(`tx ${tx}`), null);
  // Without labels, the first address wins.
  assert.equal(parseAlert(`${NANA} bought by ${dev}`).address, NANA);
});

test('parseAlert: addresses inside link entities', () => {
  const text = 'NANA  Chart · Buyer\nMC $23.5K';
  const entities = [
    { type: 'text_link', offset: 6, length: 5, url: `https://gmgn.ai/eth/token/${NANA}` },
    { type: 'text_link', offset: 14, length: 5, url: 'https://gmgn.ai/eth/address/0x1111111111111111111111111111111111111111' },
  ];
  const p = parseAlert(text, entities);
  assert.equal(p.address, NANA);
  assert.equal(p.mcapUsd, 23500);
  // Only a wallet link -> nothing to key on.
  assert.equal(parseAlert(text, [entities[1]]), null);
  // An inline wallet URL in the text is ignored too.
  assert.equal(parseAlert('https://solscan.io/account/' + MINT), null);
});

test('messageLink', () => {
  assert.equal(messageLink({ id: -1001234567890 }, 55), 'https://t.me/c/1234567890/55');
  assert.equal(messageLink('-1001234567890', 7), 'https://t.me/c/1234567890/7');
  assert.equal(messageLink({ id: -1001234567890, username: 'drbt_alerts' }, 9), 'https://t.me/drbt_alerts/9');
  assert.equal(messageLink('@drbt_alerts', 9), 'https://t.me/drbt_alerts/9');
  assert.equal(messageLink({ id: -4012345 }, 9), null); // basic group: no message links
});

test('store: first, repeat, redelivery, symbol lookup, persistence, pruning, corrupt file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'first-'));
  let now = Date.UTC(2026, 11, 16, 12);
  const mk = () => createFirstAlerts({ dataDir: dir, now: () => now, keepDays: 30 });
  const s = mk();
  const p1 = { address: NANA, chain: 'evm', mcapUsd: 23500, filter: 'Filter 1', symbol: 'NANA' };
  const r1 = s.record('-100123', 10, p1, now, 'https://t.me/c/123/10');
  assert.equal(r1.isFirst, true);
  assert.equal(s.record('-100123', 10, p1, now).duplicate, true); // Telegram redelivery

  now += 3600_000;
  const r2 = s.record('-100123', 11, { ...p1, address: NANA.toUpperCase().replace('0X', '0x'), mcapUsd: 71000, filter: 'Filter 2' }, now);
  assert.equal(r2.isFirst, false);
  assert.equal(r2.first.messageId, 10);
  assert.equal(r2.first.mcapUsd, 23500); // first alert's figures never change
  assert.equal(r2.first.filter, 'Filter 1');
  assert.equal(r2.first.count, 2);
  assert.equal(r2.first.lastMcapUsd, 71000);

  // Solana keys are case-sensitive.
  s.record('-100123', 12, { address: PUMP, chain: 'solana', mcapUsd: 1, filter: null, symbol: 'WIF' }, now);
  assert.equal(s.lookup(PUMP).symbol, 'WIF');
  assert.equal(s.lookup(PUMP.toLowerCase()), null);
  assert.equal(s.lookup('$nana').messageId, 10);
  assert.equal(s.lookup(NANA.toUpperCase().replace('0X', '0x')).messageId, 10);

  // Persists (debounced write; flush forces it) and survives a restart, incl. redelivery guard.
  s.flush();
  const s2 = mk();
  assert.equal(s2.size, 2);
  assert.equal(s2.record('-100123', 11, p1, now).duplicate, true);
  assert.equal(s2.lookup(NANA).count, 2);

  // Older than keepDays is dropped when a new token arrives.
  now += 31 * 86400_000;
  s2.record('-100123', 99, { address: MINT, chain: 'solana', mcapUsd: 5, filter: null, symbol: null }, now);
  assert.equal(s2.lookup(NANA), null);
  assert.equal(s2.size, 1);

  // A corrupt file is moved aside, not fatal.
  writeFileSync(join(dir, 'first-alerts.json'), '{not json');
  const s3 = mk();
  assert.equal(s3.size, 0);
  assert.ok(readdirSync(dir).some((f) => f.startsWith('first-alerts.json.corrupt-')));
});

test('card: text, escaping and button', () => {
  const now = Date.UTC(2026, 11, 16, 14, 14);
  const first = {
    mcapUsd: 23500,
    filter: 'Filter 1 - <PLAIN> & broad',
    symbol: 'NANA',
    at: Date.UTC(2026, 11, 16, 12),
    count: 2,
    link: 'https://t.me/c/123/10',
  };
  const c = formatFirstAlertCard(first, { mcapUsd: 71000 }, now);
  assert.match(c.text, /first alerted at <b>\$23\.5K<\/b> MC/);
  assert.match(c.text, /2h 14m ago · Filter 1 - &lt;PLAIN&gt; &amp; broad/);
  assert.match(c.text, /\$71\.0K now = <b>3\.02x<\/b>/);
  assert.match(c.text, /alert #2/);
  assert.deepEqual(c.reply_markup, { inline_keyboard: [[{ text: '⏮ First alert', url: 'https://t.me/c/123/10' }]] });

  const noLink = formatFirstAlertCard({ ...first, link: null, mcapUsd: null }, null, now);
  assert.equal(noLink.reply_markup, undefined);
  assert.match(noLink.text, /MC not shown in the alert/);
  assert.match(noLink.text, /No button/);

  const mark = formatFirstAlertCard(first, null, now, { mode: 'first' });
  assert.match(mark.text, /🥇 \$NANA first alert at <b>\$23\.5K<\/b> MC/);
});

function fakeTg() {
  const sent = [];
  let handler = null;
  return {
    sent,
    botId: 777,
    onPost(h) {
      handler = h;
    },
    sendReply(chatId, text, opts = {}) {
      sent.push({ chatId, text, ...opts });
    },
    push(m) {
      return handler(m);
    },
  };
}

test('startFirstAlerts: replies only to repeats in watched chats', () => {
  const tg = fakeTg();
  const dir = mkdtempSync(join(tmpdir(), 'first-'));
  let now = Date.UTC(2026, 11, 16, 12);
  const fa = startFirstAlerts({ tg, chatIds: '1234567890, @other', dataDir: dir, now: () => now });
  const chat = { id: -1001234567890, type: 'channel', title: 'DRBT alerts' };
  const post = (id, text, extra = {}) => tg.push({ chat, message_id: id, date: now / 1000, text, ...extra });

  post(1, `Filter 1 - PLAIN-BROAD\n$NANA\nCA: ${NANA}\nMC: $23.5K`);
  assert.equal(tg.sent.length, 0); // first alert: no reply by default

  now += 2 * 3600_000;
  post(2, `Filter 2 - PLAIN-TIGHT\n$NANA\nCA: ${NANA}\nMC: $33.7K`);
  assert.equal(tg.sent.length, 1);
  const r = tg.sent[0];
  assert.equal(r.chatId, chat.id);
  assert.equal(r.replyTo, 2);
  assert.match(r.text, /\$23\.5K/);
  assert.match(r.text, /Filter 1 - PLAIN-BROAD/);
  assert.equal(r.replyMarkup.inline_keyboard[0][0].url, 'https://t.me/c/1234567890/1');

  post(2, `Filter 2 - PLAIN-TIGHT\nCA: ${NANA}\nMC: $33.7K`); // redelivered update
  assert.equal(tg.sent.length, 1);

  // Our own messages, unwatched chats and posts without an address are ignored.
  tg.push({ chat, message_id: 3, from: { id: 777 }, text: `CA: ${NANA}` });
  tg.push({ chat: { id: -100999, type: 'channel' }, message_id: 4, text: `CA: ${NANA}` });
  post(5, 'gm');
  assert.equal(tg.sent.length, 1);

  // /first in the alerts chat answers with the card and button.
  post(6, '/first $nana');
  assert.equal(tg.sent.length, 2);
  assert.match(tg.sent[1].text, /first alerted at/);
  assert.ok(tg.sent[1].replyMarkup);
  post(7, '/first 0x9999999999999999999999999999999999999999');
  assert.match(tg.sent[2].text, /Not seen/);

  // Public chat by @username.
  tg.push({ chat: { id: -100555, username: 'other', type: 'channel' }, message_id: 8, date: now / 1000, text: `CA: ${NANA}` });
  assert.equal(tg.sent.length, 4); // same token, different chat: still a repeat
  assert.equal(tg.sent[3].replyMarkup.inline_keyboard[0][0].url, 'https://t.me/c/1234567890/1');
  assert.ok(fa.watches({ id: -100555, username: 'Other' }));
});

test('startFirstAlerts: FIRST_ALERT_MARK_FIRST and source-bot filter', () => {
  const tg = fakeTg();
  const dir = mkdtempSync(join(tmpdir(), 'first-'));
  startFirstAlerts({ tg, chatIds: '-1001', sourceBots: '@drbt_bot', markFirst: true, dataDir: dir });
  const chat = { id: -1001, type: 'supergroup' };
  tg.push({ chat, message_id: 1, from: { id: 5, username: 'someone' }, text: `CA: ${NANA}` });
  assert.equal(tg.sent.length, 0); // not from the alert bot
  tg.push({ chat, message_id: 2, via_bot: { username: 'DRBT_bot' }, text: `CA: ${NANA}\nMC $10K` });
  assert.equal(tg.sent.length, 1);
  assert.match(tg.sent[0].text, /🥇/);
  assert.equal(tg.sent[0].replyMarkup, undefined);
});

test('telegram: one update loop feeds onPost and onCommand (tracker chat only)', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  let polls = 0;
  let tg;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    if (String(url).endsWith('/getUpdates')) {
      polls++;
      if (polls === 1) {
        return {
          json: async () => ({
            ok: true,
            result: [
              { update_id: 5, channel_post: { chat: { id: -100111 }, message_id: 1, text: '/stats kenzo' } },
              { update_id: 6, channel_post: { chat: { id: -100222 }, message_id: 2, text: '/stats other chat' } },
            ],
          }),
        };
      }
      tg.stop();
      return { json: async () => ({ ok: true, result: [] }) };
    }
    return { json: async () => ({ ok: true, result: { message_id: 9 } }) };
  };
  try {
    tg = createTelegram({ token: 'T', chatId: '-100111', minGapMs: 0 });
    const posts = [];
    const cmds = [];
    tg.onPost((m) => posts.push(m.message_id));
    tg.onCommand((cmd, arg) => cmds.push([cmd, arg]));
    for (let i = 0; i < 50 && polls < 2; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(polls, 2); // a single poller, offset advanced
    assert.equal(calls.filter((c) => c.url.endsWith('/getUpdates'))[1].body.offset, 7);
    assert.deepEqual(posts, [1, 2]);
    assert.deepEqual(cmds, [['stats', 'kenzo']]);

    tg.sendReply(-100222, 'hi', { replyTo: 2, replyMarkup: { inline_keyboard: [] } });
    for (let i = 0; i < 50 && !calls.some((c) => c.url.endsWith('/sendMessage')); i++) await new Promise((r) => setTimeout(r, 5));
    const sent = calls.find((c) => c.url.endsWith('/sendMessage')).body;
    assert.equal(sent.chat_id, -100222);
    assert.deepEqual(sent.reply_parameters, { message_id: 2, allow_sending_without_reply: true });
    assert.ok(sent.reply_markup);
  } finally {
    globalThis.fetch = realFetch;
  }
});
