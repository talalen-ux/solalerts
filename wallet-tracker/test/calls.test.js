import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCalls } from '../src/calls.js';

test('replies once per milestone under the original alert', async () => {
  let price = 1;
  const sent = [];
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getPrices: async (_, ts) => new Map(ts.map((t) => [t, price])), reply: (t, id) => sent.push([t, id]) });
  c.record({ chain: 'solana', token: 'T', symbol: 'MOON', price: 1, mcap: 5500, who: 'eve', msgId: 42 });
  c.record({ chain: 'solana', token: 'T', symbol: 'MOON', price: 3, mcap: 16500, who: 'other', msgId: 43 }); // not a new call
  price = 1.5; await c.poll();
  assert.equal(sent.length, 0);
  price = 2.2; await c.poll();
  assert.equal(sent.length, 0); // must hold on two polls in a row
  price = 2.5; await c.poll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1], 42);
  assert.match(sent[0][0], /MOON 2\.5x/);
  price = 12; await c.poll(); await c.poll(); // jumps past 5x straight to 10x: one reply, for 10x
  assert.equal(sent.length, 2);
  assert.match(sent[1][0], /🌕.*12x.*MC \$5\.5K → \$66\.0K/s);
  assert.match(c.summary(24), /peak <b>12x<\/b>/);
});

test('a glitched price (FUTA 2026-12-18) never posts or becomes the peak', async () => {
  let snap = { price: 1, mcap: 6900, liquidity: 5500 };
  const sent = [];
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getMarket: async (_, ts) => new Map(ts.map((t) => [t, snap])), reply: (t) => sent.push(t) });
  c.record({ chain: 'solana', token: 'F', symbol: 'FUTA', price: 1, mcap: 6900, who: 'zinc', msgId: 1 });
  snap = { price: 16267, mcap: 6900 * 16267, liquidity: 5500 }; // $112M on $5.5K liquidity
  await c.poll(); await c.poll();
  snap = { price: 16267, mcap: 6900, liquidity: 5500 }; // price and market cap disagree
  await c.poll(); await c.poll();
  assert.equal(sent.length, 0);
  assert.doesNotMatch(c.summary(24), /16267x/);
});

test('follow-up replies: socials added, graduated, heating up, two exits', async () => {
  let snap = { price: 1, hasSocials: false, dex: 'pumpfun', onCurve: true, buys5m: 5, sells5m: 5, mcap: 10_000 };
  const sent = [];
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getMarket: async (_, ts) => new Map(ts.map((t) => [t, snap])), reply: (t, id) => sent.push([t, id]) });
  c.record({ chain: 'solana', token: 'T', symbol: 'ABC', price: 1, mcap: 10_000, who: 'eve', whoKey: 'eve', msgId: 7, hasSocials: false, onCurve: true });
  await c.poll();
  assert.equal(sent.length, 0);
  snap = { ...snap, price: 1.5, hasSocials: true, twitter: 'https://x.com/abc', dex: 'pumpswap', onCurve: false, buys5m: 80, sells5m: 30, mcap: 15_000 };
  await c.poll();
  const texts = sent.map((s) => s[0]).join('\n');
  assert.match(texts, /📣 <b>\$ABC<\/b> just added socials/);
  assert.match(texts, /🎓 <b>\$ABC<\/b> graduated/);
  assert.match(texts, /🔥 <b>\$ABC<\/b> heating up: 80 buys vs 30 sells/);
  assert.ok(sent.every((s) => s[1] === 7));
  await c.poll(); // each follow-up fires once
  assert.equal(sent.length, 3);
  c.exit('solana', 'T', 'eve', 'eve');
  c.exit('solana', 'T', 'eve', 'eve');
  assert.equal(sent.length, 3);
  c.exit('solana', 'T', 'bob', 'bob');
  assert.match(sent.at(-1)[0], /🚪 <b>\$ABC<\/b>: eve, bob sold/);
  assert.equal(c.scoutStats().get('eve').n, 1);
});

test('/mooners lists calls that ran 5x+ since the call, biggest first', async () => {
  const prices = new Map([['A', 1], ['B', 1], ['C', 1]]);
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getPrices: async () => prices, reply: () => {} });
  c.record({ chain: 'solana', token: 'A', symbol: 'AAA', price: 1, mcap: 10_000, who: 'siris', msgId: 1 });
  c.record({ chain: 'solana', token: 'B', symbol: 'BBB', price: 1, mcap: 5_000, who: 'zinc', msgId: 2, tier: 'QUIET' });
  c.record({ chain: 'solana', token: 'C', symbol: 'CCC', price: 1, mcap: 8_000, who: 'kitty', msgId: 3 });
  prices.set('A', 6); prices.set('B', 30); prices.set('C', 3);
  await c.poll(); await c.poll();
  const m = c.mooners();
  assert.match(m, /calls that ran 5x\+, last 7d/);
  assert.match(m, /2 of 3 calls \(67%\)/);
  assert.ok(m.indexOf('BBB') < m.indexOf('AAA'));
  assert.match(m, /🌕 <a [^>]+>\$BBB<\/a> <b>30x<\/b> · called at \$5\.0K/);
  assert.doesNotMatch(m, /CCC/);
  assert.match(c.summary(24), /▫️ No socials 1\/1/);
});

test('/mooners pages past the first 25 for the "Show N more" button', async () => {
  const prices = new Map();
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getPrices: async () => prices, reply: () => {} });
  for (let i = 0; i < 30; i++) {
    c.record({ chain: 'solana', token: 'T' + i, symbol: 'S' + i, price: 1, mcap: 10_000, who: 'w', msgId: i + 1 });
    prices.set('T' + i, 6 + i);
  }
  await c.poll(); await c.poll();
  assert.equal(c.moonersCount(), 30);
  assert.match(c.mooners(), /…and 5 more/);
  const more = c.mooners(168, 5, 25, 25);
  assert.match(more, /#26–30 of 30/);
  assert.match(more, /^26\. /m);
  assert.doesNotMatch(more, /more$/);
});

test('/calls scores the runner score against results', async () => {
  const prices = new Map([['A', 1], ['B', 1], ['C', 1]]);
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getPrices: async () => prices, reply: () => {} });
  c.record({ chain: 'solana', token: 'A', symbol: 'AAA', price: 1, mcap: 60_000, who: 'w', msgId: 1, runner: 4 });
  c.record({ chain: 'solana', token: 'B', symbol: 'BBB', price: 1, mcap: 60_000, who: 'w', msgId: 2, runner: 1 });
  c.record({ chain: 'solana', token: 'C', symbol: 'CCC', price: 1, mcap: 60_000, who: 'w', msgId: 3, runner: 0 });
  prices.set('A', 3); prices.set('B', 1.2); prices.set('C', 0.5);
  await c.poll(); await c.poll();
  assert.match(c.summary(24), /Runner score: 🚀 3-4 1\/1 · 1-2 0\/1 · 0 0\/1 hit 2x/);
});

test('/topperformers ranks wallets by hit rate and lists runners and noisy wallets', async () => {
  const peaks = { A1: 3, A2: 2.5, A3: 1.2, B1: 1, B2: 1, B3: 1, B4: 1, B5: 1.1, C1: 40, D1: 6.2, E1: 1.5 };
  const c = createCalls({ dataDir: mkdtempSync(join(tmpdir(), 'calls-')), getPrices: async (_, ts) => new Map(ts.map((t) => [t, peaks[t]])), reply: () => {} });
  for (const t of ['A1', 'A2', 'A3']) c.record({ chain: 'solana', token: t, symbol: t, price: 1, who: 'alice' });
  for (const t of ['B1', 'B2', 'B3', 'B4', 'B5']) c.record({ chain: 'solana', token: t, symbol: t, price: 1, who: 'bob' });
  c.record({ chain: 'solana', token: 'C1', symbol: 'MOON', price: 1, who: 'carl' });
  c.record({ chain: 'solana', token: 'D1', symbol: 'MID', price: 1, who: 'dora' });
  c.record({ chain: 'solana', token: 'E1', symbol: 'LOW', price: 1, who: 'eve' });
  await c.poll(); await c.poll();
  const out = c.performers(24);
  assert.match(out, /Top performers, last 24h/);
  assert.match(out, /1\. alice: 2\/3 hit 2x \(67%\)/);
  assert.match(out, /Found 10x\+ runners[\s\S]*carl: 40x \$MOON/);
  assert.match(out, /under 3 calls<\/b>\ndora: 1\/1 hit 2x · best 6\.2x \$MID/); // 1-2 calls, 2x to 10x
  assert.equal(out.match(/carl/g).length, 1, 'a 10x+ runner is not listed twice');
  assert.doesNotMatch(out, /eve/);
  assert.match(out, /Many calls, few hits[\s\S]*bob: 0\/5/);
  assert.match(c.performers(720), /all time/);
});
