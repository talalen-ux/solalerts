import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBuy } from '../src/format.js';

const buy = { side: 'buy', chain: 'solana', wallet: 'W', name: 'siris', token: 'T', amount: 1000, spent: { amount: 1, symbol: 'SOL' }, sig: 's' };
const head = (mcap, b = buy) => formatBuy(b, { symbol: 'X', mcap }, { spentUsd: 50, buyers: ['siris'], nth: 1 }).split('\n')[1];

test('market-cap titles on buys', () => {
  assert.match(head(12_000), /SUB \$20K/);
  assert.match(head(35_000), /SUB \$50K/);
  assert.match(head(99_000), /SUB \$100K/);
  assert.doesNotMatch(head(250_000), /SUB/);
  assert.doesNotMatch(head(null), /SUB/);
});

test('no market-cap title on sells', () => {
  assert.doesNotMatch(head(12_000, { ...buy, side: 'sell', soldPct: 50 }), /SUB/);
});

test('first line says who bought how much of what', () => {
  const t = formatBuy({ ...buy, name: 'kenzo pf', spent: { amount: 500.09, symbol: 'USDC' } }, { symbol: 'WALTER', mcap: 233_600 }, { spentUsd: 500, buyers: ['kenzo pf'], nth: 1 });
  assert.match(t.split('\n')[0], /kenzo pf<\/a> bought <b>\$500 \$WALTER<\/b>$/); // no "(500.09 USDC)" repeat
  const sol = formatBuy(buy, { symbol: 'X' }, { spentUsd: 150, buyers: ['siris'], nth: 1 }).split('\n')[0];
  assert.match(sol, /bought <b>\$150 \$X<\/b> \(1\.00 SOL\)/);
  const sell = formatBuy({ ...buy, side: 'sell', soldPct: 100 }, { symbol: 'X' }, { spentUsd: 900, buyers: [], nth: 1 }).split('\n')[0];
  assert.match(sell, /siris<\/a> sold 100% of <b>\$X<\/b> for <b>\$900<\/b>/);
});

test('timer line names who was first and how long before this buy', () => {
  const tier = { level: 'S', count: 5, fastMs: 71 * 60_000, firstName: 'zinc', top: [] };
  const t = formatBuy({ ...buy, name: 'kenzo pf' }, { symbol: 'W' }, { spentUsd: 500, buyers: ['zinc', 'kenzo pf'], nth: 1, tier });
  assert.match(t, /With zinc, in 71m before/);
});

test('button row 2: plain X (account or search), copy-CA, Tx', async () => {
  const { alertButtons } = await import('../src/format.js');
  const [, withX] = alertButtons(buy, { twitter: 'https://x.com/proj' }).inline_keyboard;
  assert.deepEqual(withX.map((b) => b.text), ['𝕏', '📋 CA', '🧾 Tx']);
  assert.equal(withX[0].url, 'https://x.com/proj');
  assert.deepEqual(withX[1].copy_text, { text: 'T' });
  const [, noX] = alertButtons(buy, {}).inline_keyboard;
  assert.equal(noX[0].text, '𝕏');
  assert.match(noX[0].url, /x\.com\/search\?q=T/);
});

test('alerts carry a links line (Dawn, GMGN, Chart, X, Tx) and no "No flags" / "Clean spread" lines', async () => {
  const { formatBuy, alertLinks } = await import('../src/format.js');
  const { safetyLine } = await import('../src/safety.js');
  const buy = { chain: 'solana', side: 'buy', token: 'Mint111', wallet: 'W111', name: 'alice', sig: 'Sig111', spent: { amount: 1, symbol: 'SOL' } };
  const withX = alertLinks(buy, { twitter: 'https://x.com/proj' });
  assert.match(withX, /<a href="https:\/\/x\.com\/proj">X<\/a>/);
  assert.match(withX, /DawnTradeBot\?start=Mint111.*gmgn\.ai\/sol\/token\/Mint111.*dexscreener\.com\/solana\/Mint111.*>Tx</);
  assert.match(alertLinks(buy, {}), /x\.com\/search\?q=Mint111&amp;f=live">X search</);
  assert.equal(safetyLine({ level: 'ok', risks: [], lpLockedPct: 100, dump: { clean: true, warn: false, line: '✅ Clean spread · Top 10 hold 22%' } }), null);
  assert.match(safetyLine({ level: 'ok', risks: [], dump: { clean: false, warn: true, line: '⚠️ Dev sold 80%' } }), /^⚠️ Dev sold 80%$/);
  assert.match(safetyLine({ level: 'danger', risks: [{ name: 'Mint authority', level: 'danger' }] }), /⛔ Mint authority/);
  const text = formatBuy(buy, { symbol: 'MONA', mcap: 74_300, twitter: 'https://x.com/proj' }, { spentUsd: 500, buyers: ['alice'], nth: 1, safety: null, personKey: (n) => n });
  assert.match(text, /GMGN.*>X<\/a>/);
  assert.doesNotMatch(text, /No flags|Clean spread/);
});

test('the weak-wallet mark is left off pump.fun tokens only', () => {
  const buy = (token) => ({ side: 'buy', chain: 'solana', wallet: 'W', name: 'weaky', token, amount: 1, spent: { amount: 1, symbol: 'SOL' }, sig: 's' });
  const opts = { spentUsd: 60, buyers: ['weaky', 'weak2', 'star'], nth: 1, weak: new Set(['weaky', 'weak2']), top: new Set(['star']) };
  const pump = formatBuy(buy('FYgaJcuqXyL7RWdpgUHcxc2Lx74hDUyhuvEAAMv8pump'), { symbol: 'T' }, opts);
  assert.doesNotMatch(pump, /⚠️/);
  assert.match(pump, /star ⭐/);
  assert.match(formatBuy(buy('5ncjxroYnJJ9DaXQA3gCNRCVDx6XgdioHb1BCXxrcMYt'), { symbol: 'T' }, opts), /weaky ⚠️[\s\S]*weak2 ⚠️/);
});
