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

test('a 2nd person after the hour does not count', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000005 });
  s.t += 2 * H;
  await s.signs.note({ token: 'Apump', person: 'downsin', price: 0.000005 });
  assert.equal(s.signs.tokens.Apump.second, null);
});

test('tokens without a launchpad suffix use the real market cap, and are dropped when unknown', async () => {
  const s = setup();
  s.prices.Small = { price: 0.001, mcap: 9000 };
  s.prices.Large = { price: 0.001, mcap: 5e6 };
  for (const token of ['Small', 'Large', 'Nowhere']) await s.signs.note({ token, person: 'a', price: 0.001 });
  assert.deepEqual(Object.keys(s.signs.tokens), ['Small']);
});

test('peaks need two samples, and the 2nd wallet is measured from its own price', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000005 });
  await s.signs.note({ token: 'Apump', person: 'downsin', price: 0.00001 });
  s.prices.Apump = { price: 0.0005 };
  await s.signs.poll();
  s.prices.Apump = { price: 0.000015 };
  await s.signs.poll();
  await s.signs.poll();
  assert.ok(Math.abs(s.signs.tokens.Apump.peakX - 3) < 1e-9);
  assert.ok(Math.abs(s.signs.tokens.Apump.second.peakX - 1.5) < 1e-9);
});

test('posts once after the week, survives a restart, and stops recording', async () => {
  const s = setup();
  await s.signs.note({ token: 'Apump', person: 'zinc', price: 0.000005 });
  await s.signs.poll();
  assert.equal(s.posts.length, 0);
  s.t += 3 * 24 * H;
  s.signs = s.make(); // restart mid-week keeps the start date and the tokens
  s.t += 4 * 24 * H;
  await s.signs.poll();
  await s.signs.poll();
  assert.equal(s.posts.length, 1);
  assert.match(s.posts[0], /7-day result[\s\S]*1 tokens followed[\s\S]*too few[\s\S]*Nothing beats luck/);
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

test('every cutoff is tested, and only a gap bigger than luck is called', async () => {
  let made = 0;
  const s = setup({ facts: async () => ({ launchAt: null, devLaunches: made, devDay: 1 }) });
  for (let i = 0; i < 60; i++) {
    const token = `T${i}pump`;
    made = i < 30 ? 1 : 400;
    await s.signs.note({ token, person: 'a', price: 0.000005 });
    s.prices[token] = { price: i < 24 || i === 40 ? 0.00002 : 0.000004 };
  }
  await s.signs.poll();
  await s.signs.poll();
  s.t += 25 * H;
  const text = s.signs.summary();
  assert.match(text, /\n300\+: 3% vs 80% \(30\/30\) · <b>worse<\/b>\n1000\+: – vs 42% \(0\/60\) · too few/);
  assert.match(text, /Beats luck across 23 tests: Dev launches 2\+: worse/);
});

test('the 2nd wallet is judged from its own price, not the first buyer\'s', async () => {
  const s = setup();
  for (let i = 0; i < 25; i++) {
    const token = `T${i}pump`;
    await s.signs.note({ token, person: 'a', price: 0.000002 });
    s.t += 60_000;
    await s.signs.note({ token, person: 'b', price: 0.00001 }); // joins after a 5x
    s.prices[token] = { price: 0.00001 };
  }
  await s.signs.poll();
  await s.signs.poll();
  s.t += 25 * H;
  assert.match(s.signs.summary(), /All: 100% hit 2x[\s\S]*0-5 min later: 0% vs 100%/);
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
  assert.deepEqual(await launchFacts('x', 'M', { rpc, get }), { launchAt: 5, devLaunches: 12, devDay: 0 });
  assert.match(asked[1], /\/US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx\?/);
  const mass = async (u) => (u.includes('rugcheck') ? { creator: 'Mass' } : { count: 900, coins: [{ mint: 'newer' }] });
  assert.deepEqual(await launchFacts('x', 'M', { rpc, get: mass }), { launchAt: null, devLaunches: 900, devDay: 0 });
  assert.deepEqual(await launchFacts('x', 'Other', { rpc, get }), { launchAt: Date.parse('2026-12-27T00:00:00Z'), devLaunches: null, devDay: null });
});
