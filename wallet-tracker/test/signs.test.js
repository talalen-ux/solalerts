import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSigns, launchFacts } from '../src/signs.js';

const H = 3600_000;
const dir = () => mkdtempSync(join(tmpdir(), 'signs-'));
function setup(over = {}) {
  const s = { t: 1_800_000_000_000, prices: {}, posts: [], dataDir: dir() };
  s.make = () => createSigns({
    dataDir: s.dataDir,
    getMarket: async (_, ts) => new Map(ts.filter((k) => s.prices[k]).map((k) => [k, s.prices[k]])),
    facts: async () => ({ launchAt: s.t - 5 * H, devLaunches: 2 }),
    post: async (x) => (s.posts.push(x), true),
    now: () => s.t,
    ...over,
  });
  s.signs = s.make();
  return s;
}

test('records only buys under $20K, with the 2nd person inside the hour', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000005 });
  await s.signs.note({ token: 'Bigpump', person: 'zinc', price: 0.00005 }); // $50K
  s.t += 10 * 60_000;
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000006 }); // same person adding
  assert.equal(s.signs.tokens.Apump.second, null);
  await s.signs.note({ token: 'Apump', person: 'downsin', price: 0.00001 });
  assert.equal(s.signs.tokens.Apump.second.who, 'downsin');
  assert.equal(s.signs.tokens.Apump.devLaunches, 2);
  assert.equal(s.signs.tokens.Bigpump, undefined);
});

test('a misread price (market cap under $1.5K) is not recorded', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.0000001 });
  assert.equal(s.signs.tokens.Apump, undefined);
});

test('tokens without a launchpad suffix use the real market cap, and are dropped when unknown', async () => {
  const s = setup();
  s.prices.Small = { price: 0.001, mcap: 9000 };
  s.prices.Glitch = { price: 0.001, mcap: 300 };
  s.prices.Large = { price: 0.001, mcap: 5e6 };
  for (const token of ['Small', 'Large', 'Glitch', 'Nowhere']) await s.signs.note({ token, person: 'a', price: 0.001 });
  assert.deepEqual(Object.keys(s.signs.tokens), ['Small']);
});

test('measured from the price a minute later, and a peak needs two samples', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000005 });
  s.prices.Apump = { price: 0.00001 };
  await s.signs.poll();
  assert.equal(s.signs.tokens.Apump.entry, undefined); // too soon
  s.t += 61_000;
  await s.signs.poll();
  assert.equal(s.signs.tokens.Apump.entry.price, 0.00001); // the wallet paid half that
  s.prices.Apump = { price: 0.0005 }; // one bad print
  await s.signs.poll();
  s.prices.Apump = { price: 0.00003 };
  await s.signs.poll();
  await s.signs.poll();
  assert.ok(Math.abs(s.signs.tokens.Apump.entry.peakX - 3) < 1e-9);
});

test('a token first priced long after the buy is left out, and counted', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000005 });
  s.t += 30 * 60_000;
  s.prices.Apump = { price: 0.00001 };
  await s.signs.poll();
  assert.equal(s.signs.tokens.Apump.entry, undefined);
  s.t += 25 * H;
  assert.match(s.signs.summary(), /0 tokens followed for 24h · 0 still running · 1 never got a price/);
});

test('posts once after the week, survives a restart, and stops recording', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000005 });
  s.prices.Apump = { price: 0.000005 };
  s.t += 61_000;
  await s.signs.poll();
  assert.equal(s.posts.length, 0);
  s.t += 3 * 24 * H;
  s.signs = s.make(); // restart mid-week keeps the start date and the tokens
  s.t += 4 * 24 * H;
  await s.signs.poll();
  await s.signs.poll();
  assert.equal(s.posts.length, 1);
  assert.match(s.posts[0], /7-day result[\s\S]*1 tokens followed[\s\S]*too few[\s\S]*None of the 40 cutoff tests beats luck\./);
  await s.signs.note({ token: 'Latepump', person: 'zinc', price: 0.000005 });
  assert.equal(s.signs.tokens.Latepump, undefined);
});

test('a failed post is retried', async () => {
  let ok = false, n = 0;
  const s = setup({ post: async () => (n++, ok) });
  s.t += 8 * 24 * H;
  await s.signs.poll();
  ok = true;
  await s.signs.poll();
  await s.signs.poll();
  assert.equal(n, 2);
});

/** 60 tokens bought at $5K; price(i) is the multiple each one goes to. */
async function run(s, n, before, after) {
  for (let i = 0; i < n; i++) {
    await before(i);
    s.prices[`T${i}pump`] = { price: 0.000005 };
  }
  s.t += 61_000;
  await s.signs.poll();
  s.t += 5 * 60_000;
  await s.signs.poll();
  for (let i = 0; i < n; i++) s.prices[`T${i}pump`] = { price: 0.000005 * after(i) };
  await s.signs.poll();
  await s.signs.poll();
  s.t += 25 * H;
  return s.signs.summary();
}

test('every cutoff is tested at 5x and 10x, and only a gap bigger than luck is called', async () => {
  let made = 0;
  const s = setup({ facts: async () => ({ launchAt: null, devLaunches: made }) });
  const text = await run(s, 60, (i) => {
    made = i < 30 ? 1 : 6000;
    return s.signs.note({ token: `T${i}pump`, person: 'a', price: 0.000005 });
  }, (i) => (i < 24 || i === 40 ? 12 : 0.8));
  assert.match(text, /\n300\+: 3% vs 80% · 3% vs 80% \(30\/30\)/);
  assert.match(text, /Dev with 5,000\+ launches: 3% vs 80% hit 10x \(30\/30\) · <b>confirmed/);
  assert.match(text, /Beats luck across 40 tests: Dev launches 2\+ is worse at 5x/);
  assert.ok(text.length < 4000, 'fits one Telegram message');
});

test('the money lines: hold everything, or cut at 5 minutes', async () => {
  const s = setup();
  for (let i = 0; i < 4; i++) {
    await s.signs.note({ token: `T${i}pump`, person: 'a', price: 0.000005 });
    s.prices[`T${i}pump`] = { price: 0.000005 };
  }
  const go = async (x) => { x.forEach((v, i) => { s.prices[`T${i}pump`] = { price: 0.000005 * v }; }); await s.signs.poll(); };
  s.t += 61_000;
  await go([1, 1, 1, 1]);
  s.t += 5 * 60_000;
  await go([2, 0.5, 1, 1]); // one moving, one down by half, two flat
  await go([12, 0.1, 0.1, 0.1]);
  await go([12, 0.1, 0.1, 0.1]);
  s.t += 25 * H;
  // 97% of the average of 10, .1, .1, .1 · 10, .5, .1, .1 · 10, .5, 1, 1
  assert.match(s.signs.summary(), /Hold them all: \+\$150 a trade\nCut at 5 min if down 30%\+: \+\$159\nCut at 5 min unless up 50%\+: \+\$203/);
});

test('the 2nd wallet is judged from its own time, not the first buyer\'s price', async () => {
  const s = setup();
  for (let i = 0; i < 25; i++) {
    await s.signs.note({ token: `T${i}pump`, person: 'a', price: 0.000002 });
    s.prices[`T${i}pump`] = { price: 0.000002 };
  }
  s.t += 61_000;
  await s.signs.poll();
  for (let i = 0; i < 25; i++) { // joins after a 12x
    s.prices[`T${i}pump`] = { price: 0.000024 };
    await s.signs.note({ token: `T${i}pump`, person: 'b', price: 0.000024 });
  }
  for (let i = 0; i < 4; i++) { s.t += 61_000; await s.signs.poll(); }
  s.t += 25 * H;
  assert.match(s.signs.summary(), /a minute after the wallet: 100% hit 5x[\s\S]*0-5 min later: 0% vs 100% · 0% vs 100% \(25\/25\)/);
});

test('launchFacts finds the dev behind a fee-share account, and refuses a dev that does not own the coin', async () => {
  const dev = Buffer.alloc(32, 7);
  const acc = Buffer.concat([Buffer.alloc(43), dev, Buffer.alloc(100)]);
  const asked = [];
  const get = async (u) => {
    if (u.includes('rugcheck')) return { creator: 'FeeAcc', detectedAt: '2026-12-27T00:00:00Z' };
    asked.push(u);
    return u.includes('/FeeAcc?') ? { count: 0, coins: [] } : { count: 12, coins: [{ mint: 'M', created_timestamp: 5 }] };
  };
  const rpc = async (_, m) => (m === 'getAccountInfo' ? { value: { owner: 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ', data: [acc.toString('base64')] } } : []);
  assert.deepEqual(await launchFacts('x', 'M', { rpc, get }), { launchAt: 5, devLaunches: 12 });
  assert.match(asked[1], /\/US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx\?/);
  const mass = async (u) => (u.includes('rugcheck') ? { creator: 'Mass' } : { count: 900, coins: [{ mint: 'newer' }] });
  assert.deepEqual(await launchFacts('x', 'M', { rpc, get: mass }), { launchAt: null, devLaunches: 900 });
  assert.deepEqual(await launchFacts('x', 'Other', { rpc, get }), { launchAt: Date.parse('2026-12-27T00:00:00Z'), devLaunches: null });
});
