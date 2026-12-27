import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect } from 'node:net';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDesk, FEE, MAX_OPEN } from '../office/js/desk.js';
import { COIN_TRADERS, COIN_TRADERS as TRADERS, PERP_TRADERS } from '../office/js/layout.js';
import { createOffice, hyperliquid } from '../src/office.js';

const MIN = 60_000, H = 60 * MIN, T0 = 1_800_000_000_000;
const near = (a, b, tol = 0.02) => assert.ok(Math.abs(a - b) <= tol, `${a} is not close to ${b}`);

// The plain play styles, without what each trader has been taught: the engine is what is tested here.
const PLAIN = TRADERS.map(({ tweak, ...t }) => t);

function setup(over = {}) {
  const s = { t: T0, events: [], n: 0 };
  s.make = (saved) => {
    s.desk = createDesk({ traders: PLAIN, saved, now: () => s.t, ...over });
    s.desk.on((e) => s.events.push(e));
  };
  s.make();
  s.alert = (token = 'A', o = {}) => s.desk.alert({ id: `x${s.n++}`, token, symbol: token, at: s.t, price: 1, mcap: 50_000, who: 'Smart wallet 1', people: 1, ...o });
  /** Each value is one sample a minute later. */
  s.tick = (token, ...prices) => prices.forEach((p) => { s.t += MIN; s.desk.prices(p == null ? {} : { [token]: p }); });
  s.who = (id) => s.desk.snapshot().traders.find((t) => t.id === id);
  s.sells = (id) => s.events.filter((e) => e.type === 'sell' && e.traderId === id);
  s.buyers = () => [...new Set(s.events.filter((e) => e.type === 'buy').map((e) => e.traderId))].sort();
  s.check = () => {
    for (const t of s.desk.snapshot().traders) {
      assert.ok(t.cash >= 0 && Number.isFinite(t.equity) && t.open.length <= MAX_OPEN, t.id);
      near(t.cash + t.open.reduce((q, o) => q + o.value, 0), t.equity, 0.1);
      near(t.equity - 10_000, t.pnl);
    }
  };
  return s;
}

test('entry filters match the bios', () => {
  const all = TRADERS.map((t) => t.id).sort();
  const bought = (o) => { const s = setup(); s.alert('A', o); return s.buyers(); };
  const without = (...ids) => all.filter((id) => !ids.includes(id));
  assert.deepEqual(bought({ mcap: 50_000, people: 1 }), without('ryu', 'hana'));
  assert.deepEqual(bought({ mcap: 19_999, people: 2 }), without('taro'));
  assert.deepEqual(bought({ mcap: 20_000, people: 1 }), without('ryu', 'hana', 'taro'));
  assert.deepEqual(bought({ mcap: 30_000, people: 2 }), without('ryu'));
  assert.deepEqual(bought({ mcap: null, people: 1 }), without('ryu', 'hana', 'taro'));
  assert.deepEqual(bought({ price: null }), []);
  assert.deepEqual(bought({ price: NaN }), []);
});

test('Kaze leaves at 1.5x, Yuki waits for 5x and sits through a crash', () => {
  const s = setup();
  s.alert();
  s.tick('A', 1.6, 1.7);
  assert.equal(s.sells('kaze').length, 1);
  assert.equal(s.sells('kaze')[0].x, 1.5); // a limit order: the target, not the better price
  s.tick('A', 0.6, 0.25, 0.1, 0.1);
  assert.equal(s.who('yuki').open.length, 1);
  s.tick('A', 0.29, 0.8, 2, 4.9, 4.9);
  assert.equal(s.who('yuki').open.length, 1);
  s.tick('A', 5.2, 5.2);
  assert.equal(s.sells('yuki')[0].x, 5);
  assert.equal(s.who('yuki').wins, 1);
  s.check();
});

test('Mika sells a third at 2x, a third at 4x and rides the rest', () => {
  const s = setup();
  s.alert();
  const { cost } = s.who('mika').open[0];
  s.tick('A', 2.1, 2.1);
  near(s.who('mika').open[0].cost, (cost * 2) / 3);
  s.tick('A', 4.1, 4.1);
  near(s.who('mika').open[0].cost, cost / 3);
  s.tick('A', 9, 9, 5);
  assert.equal(s.who('mika').open.length, 1);
  assert.equal(s.who('mika').wins + s.who('mika').losses, 0); // counted once, when the position is closed
  s.tick('A', 4.4);
  assert.deepEqual(s.sells('mika').map((e) => e.x), [2, 4, 4.4]);
  assert.equal(s.who('mika').wins, 1);
  s.check();
});

test('Sora takes the cost out at 3x and holds for 20x', () => {
  const s = setup();
  s.alert();
  const { cost } = s.who('sora').open[0];
  s.tick('A', 3, 3);
  near(s.sells('sora')[0].usd, cost);
  s.tick('A', 0.7, 0.2); // no stop once the cost is out
  assert.equal(s.who('sora').open.length, 1);
  s.tick('A', 0.6, 1.7, 5, 14, 25, 25);
  assert.equal(s.sells('sora')[1].x, 20);
  s.check();
});

test('Taro bets smallest with the tightest stop; Ryu bets big', () => {
  const s = setup();
  s.alert('A', { mcap: 1e6 });
  const size = (id) => s.events.find((e) => e.type === 'buy' && e.traderId === id).usd;
  assert.equal(size('taro'), 300);
  assert.ok(['kaze', 'yuki', 'mika', 'sora'].every((id) => size(id) > size('taro')));
  s.tick('A', 0.84);
  assert.deepEqual([...new Set(s.events.filter((e) => e.type === 'sell').map((e) => e.traderId))], ['taro']);
  s.alert('B', { mcap: 19_000 });
  assert.equal(size('ryu'), 950); // 12% of equity, capped at 5% of the coin's market cap
});

test('Jin buys every alert at the same size, adding and making room as needed', () => {
  const s = setup();
  for (let i = 0; i < 60; i++) {
    s.t += MIN;
    const n = i % 4 === 3 ? 0 : i; // every fourth alert is the same coin again
    s.alert(`T${n}`, { price: 0.001 * (n + 1) });
    s.desk.prices(Object.fromEntries(s.desk.held().map((k) => [k, 0.001 * (Number(k.slice(1)) + 1)])));
    s.check();
  }
  const buys = s.events.filter((e) => e.type === 'buy' && e.traderId === 'jin');
  assert.equal(buys.length, 60);
  assert.ok(buys.every((e) => e.usd === 250));
  assert.ok(s.sells('jin').some((e) => e.reason === 'Making room'));
});

test('what a trader has been taught is used: coin size, targets, stop, and it survives a restart', () => {
  const s = setup({ traders: PLAIN.filter((t) => t.id === 'kaze' || t.id === 'ryu') });
  const teach = (id, tweak) => s.desk.learn(id, 1, { tweak, note: 'x' }, s.t);
  assert.equal(teach('kaze', { minMcap: 50_000, goal: 4, stop: 0.6 }), true);
  assert.equal(teach('ryu', { minMcap: 50_000, maxMcap: null }), true);
  s.make(JSON.parse(JSON.stringify(s.desk.serialize())));
  s.alert('A', { mcap: 49_999 });
  s.alert('B', { mcap: null });
  assert.deepEqual(s.buyers(), []);
  s.alert('C', { mcap: 50_000 });
  assert.deepEqual(s.buyers(), ['kaze', 'ryu']);
  s.tick('C', 2.9, 2.9);
  assert.equal(s.sells('kaze').length, 0);
  s.tick('C', 3.1, 3.1);
  assert.equal(s.sells('kaze')[0].x, 3); // 1.5x became 3x
  assert.equal(s.who('kaze').level, 2);
});

test('the coin traders keep to their own rules, and every rule is one the engine knows', () => {
  for (const t of COIN_TRADERS) {
    assert.ok(Object.keys(t.tweak).every((k) => ['minMcap', 'maxMcap', 'goal', 'stop', 'hold'].includes(k)), t.id);
    assert.ok(t.tweak.stop > 0 && t.tweak.stop < 1 && t.tweak.hold > 0 && t.tweak.goal > 0, t.id);
  }
});

test('a flat round trip costs exactly the two fees', () => {
  const s = setup();
  s.alert();
  s.t += 47 * H;
  s.desk.prices({ A: 1 });
  s.t += H;
  s.desk.prices({ A: 1 });
  assert.equal(s.desk.held().length, 0); // the time stop closes everyone by 48h
  const { usd } = s.events.find((e) => e.type === 'buy' && e.traderId === 'yuki');
  near(s.who('yuki').pnl, usd * ((1 - FEE) ** 2 - 1));
  assert.equal(s.who('yuki').losses, 1);
  assert.equal(s.who('yuki').mood, 'flat');
  s.check();
});

test('one glitch price, up or down, sells nothing and moves nothing', () => {
  const s = setup();
  s.alert();
  s.tick('A', 1);
  const before = s.desk.snapshot().traders.map((t) => t.equity);
  s.tick('A', 5000);
  s.tick('A', 1, 0.00001);
  assert.deepEqual(s.desk.snapshot().traders.map((t) => t.equity), before);
  s.tick('A', 1, 1.55, 1); // a normal-sized high that did not hold
  for (const bad of [0, -1, NaN, Infinity, 'x']) s.tick('A', bad);
  s.tick('A', 1);
  assert.equal(s.sells('kaze').length, 0);
  assert.equal(s.events.filter((e) => e.type === 'sell').length, 0);
  s.tick('A', 0.01, 0.01); // a real rug holds
  assert.equal(s.sells('kaze')[0].reason, 'Stop loss');
  s.check();
});

test('a missing price is shown dead at the last price, then written off', () => {
  const s = setup();
  s.alert();
  s.tick('A', 1.2, null);
  s.t += 2 * H;
  s.desk.prices({});
  assert.equal(s.who('yuki').open[0].dead, false);
  s.t += 2 * H;
  s.desk.prices(new Map());
  assert.equal(s.who('yuki').open[0].dead, true);
  assert.equal(s.who('yuki').open[0].x, 1.2);
  s.t += 3 * H;
  s.desk.prices({});
  assert.equal(s.desk.held().length, 0);
  assert.match(s.sells('yuki')[0].reason, /written off/);
  s.check();
});

test('thousands of random steps: books always reconcile, history stays bounded, same input same result', () => {
  const run = () => {
    const s = setup();
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    const px = {};
    for (let i = 0; i < 4000; i++) {
      s.t += 10 * MIN;
      if (rnd() < 0.2) { const k = `T${Math.floor(rnd() * 300)}`; px[k] ??= 10 ** (-8 * rnd()); s.alert(k, { price: px[k], mcap: 3000 + rnd() * 90_000, people: 1 + Math.floor(rnd() * 3) }); }
      for (const k in px) px[k] *= rnd() < 0.02 ? 0.05 : rnd() < 0.02 ? 6 : 0.9 + rnd() * 0.22;
      const seen = Object.fromEntries(Object.entries(px).filter(() => rnd() > 0.1));
      s.desk.prices(seen);
      if (i % 50 === 0) s.check();
    }
    return s;
  };
  const a = run();
  assert.deepEqual(a.desk.serialize(), run().desk.serialize());
  assert.ok(JSON.stringify(a.desk.serialize()).length < 80_000);
  const snap = a.desk.snapshot();
  assert.equal(snap.alerts.length, 12);
  assert.ok(snap.traders.every((t) => t.recent.length <= 8));
  assert.deepEqual(snap.traders.map((t) => t.rank).sort(), [1, 2, 3, 4, 5, 6, 7, 8]);
});

test('a restart carries on exactly, and junk in the saved state is survived', () => {
  const s = setup();
  s.alert();
  s.tick('A', 1.4, 1.6); // the first of the two samples Kaze needs
  const before = s.desk.snapshot();
  s.make(JSON.parse(JSON.stringify(s.desk.serialize())));
  assert.deepEqual(s.desk.snapshot(), before);
  s.tick('A', 1.6);
  assert.equal(s.sells('kaze').length, 1);
  for (const junk of ['x', 5, [], { traders: 'no', alerts: 3 }, { traders: [{ id: 'kaze', cash: -5, open: [{}] }, null] }]) {
    s.make(junk);
    assert.equal(s.who('kaze').cash, 10_000);
  }
});

test('only known fields get in, a repeated alert counts once, a bad listener is harmless', () => {
  const s = setup();
  s.desk.on(() => { throw new Error('boom'); });
  const a = { id: 'same', token: 'A', price: 1, who: 'Secret Name', person: 'Secret Name', wallet: 'W', link: 'javascript:alert(1)' };
  assert.equal(s.desk.alert(a), true);
  assert.equal(s.desk.alert(a), false);
  assert.equal(s.desk.alert(null), false);
  const text = JSON.stringify([s.desk.snapshot(), s.desk.serialize(), s.events]);
  assert.doesNotMatch(text, /Secret|javascript|wallet":/);
});

// ---------------------------------------------------------------- the server

const KEY = 'a-long-enough-test-key';
async function open(t, over = {}) {
  const base = mkdtempSync(join(tmpdir(), 'office-'));
  const webDir = join(base, 'web'), dataDir = join(base, 'data');
  mkdirSync(webDir);
  mkdirSync(join(webDir, 'js'));
  writeFileSync(join(webDir, 'index.html'), '<script type="importmap">{"imports":{}}</script><script type="module" src="js/a.js"></script>');
  writeFileSync(join(webDir, 'js/a.js'), 'export {}');
  writeFileSync(join(webDir, '.env'), 'secret');
  writeFileSync(join(webDir, 'notes.md'), 'secret');
  writeFileSync(join(base, 'outside.json'), '"secret"');
  symlinkSync(join(base, 'outside.json'), join(webDir, 'link.json'));
  const s = { dataDir, webDir, prices: {}, asked: 0 };
  s.start = async () => {
    s.office = createOffice({ dataDir, webDir, port: 0, key: KEY, pollMs: 1e6, perps: null, getMarket: async (chain, ts) => (s.asked++, new Map(ts.filter((k) => s.prices[k]).map((k) => [k, s.prices[k]]))), ...over });
    assert.equal(await s.office.ready, true);
    s.url = `http://127.0.0.1:${s.office.port}`;
  };
  s.get = (p, o) => fetch(s.url + p, o);
  s.state = async () => (await s.get(`/api/state?key=${KEY}`)).json();
  s.alert = async (o = {}) => { s.office.alert({ token: 'Tok1', symbol: 'ONE', price: 1, mcap: 50_000, person: 'zed the whale', people: 1, ...o }); await new Promise((r) => setTimeout(r, 15)); };
  await s.start();
  t.after(() => s.office.close());
  return s;
}
/** fetch() tidies paths up, so the nasty ones go over a plain socket. */
const raw = (port, path) => new Promise((resolve, reject) => {
  let out = '';
  const c = connect(port, '127.0.0.1', () => c.write(`GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`));
  c.on('data', (d) => (out += d)).on('end', () => resolve(out)).on('error', reject);
});
async function readUntil(reader, re) {
  let out = '';
  const dec = new TextDecoder();
  while (!re.test(out)) {
    const { value, done } = await reader.read();
    if (done) break;
    out += dec.decode(value, { stream: true });
  }
  return out;
}

test('without a key the office never opens', () => {
  for (const key of [undefined, '', '   ']) assert.equal(createOffice({ dataDir: tmpdir(), webDir: tmpdir(), port: 0, key, getMarket: async () => new Map() }), null);
});

test('the API needs the key, and nothing can be written', async (t) => {
  const s = await open(t);
  for (const p of ['/api/state', '/api/stream', '/api/nope', '/api/state?key=', '/api/state?key=wrong', `/api/state?key=${KEY}x`]) assert.equal((await s.get(p)).status, 401, p);
  assert.equal((await s.get('/api/state', { headers: { authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await s.get('/api/state', { headers: { authorization: `Bearer ${KEY}` } })).status, 200);
  const ok = await s.get(`/api/state?key=${KEY}`);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal((await ok.json()).traders.length, 12);
  assert.equal((await s.get(`/api/nope?key=${KEY}`)).status, 404);
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) assert.equal((await s.get(`/api/state?key=${KEY}`, { method })).status, 405);
  const head = await s.get(`/api/state?key=${KEY}`, { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
});

test('serves only the web folder', async (t) => {
  const s = await open(t);
  const home = await s.get('/');
  assert.equal(home.headers.get('content-type'), 'text/html; charset=utf-8');
  const csp = home.headers.get('content-security-policy');
  assert.match(csp, /script-src 'self' https:\/\/cdn\.jsdelivr\.net 'sha256-[^']+=';/);
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff');
  const js = await s.get('/js/a.js');
  assert.equal(js.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await s.get('/js/a.js', { headers: { 'if-none-match': js.headers.get('etag') } })).status, 304);
  for (const p of ['/../outside.json', '/..%2foutside.json', '/%2e%2e/outside.json', '/js/../../outside.json', '/js/..%5c..%5coutside.json', '//outside.json', '/link.json', '/.env', '/notes.md', '/js', '/js/', '/a%00.js', '/%zz', '/../data/office.json', '/etc/passwd', 'http://x/../outside.json']) {
    const out = await raw(s.office.port, p);
    assert.match(out, /^HTTP\/1\.1 40[04] /, p);
    assert.doesNotMatch(out, /secret|root:/, p);
  }
});

test('people stay anonymous everywhere, keep their number across a restart, and names never reach the log', async (t) => {
  const lines = [], real = console.log;
  console.log = (...a) => lines.push(a.join(' '));
  t.after(() => (console.log = real));
  const s = await open(t);
  const stream = await s.get(`/api/stream?key=${KEY}`);
  const reader = stream.body.getReader();
  await s.alert();
  await s.alert({ token: 'Tok2', person: 'yolanda', people: 2 });
  await s.alert({ token: 'Tok3' });
  const live = await readUntil(reader, /Tok3[\s\S]*event: snapshot/);
  await reader.cancel();
  const snap = await s.state();
  assert.deepEqual(snap.alerts.map((a) => a.who), ['Smart wallet 1', 'Smart wallet 2', 'Smart wallet 1']);
  await s.office.close();
  await s.start();
  await s.alert({ token: 'Tok4', person: 'yolanda' });
  const after = await s.state();
  assert.equal(after.alerts[0].who, 'Smart wallet 2');
  assert.equal(after.stats.alerts, 4);
  await s.office.close();
  writeFileSync(join(s.dataDir, 'office.json'), '{"people":[["zed the whale",1]],BROKEN');
  await s.start();
  const fresh = await s.state();
  assert.equal(fresh.stats.alerts, 0);
  assert.ok(existsSync(join(s.dataDir, 'office.json.bad')));
  for (const text of [live, JSON.stringify([snap, after, fresh]), lines.join('\n')]) assert.doesNotMatch(text, /zed|whale|yolanda|person/i);
  assert.match(readFileSync(join(s.dataDir, 'office.json.bad'), 'utf8'), /zed the whale/);
});

test('the stream sends a snapshot, trades and a heartbeat, and has a viewer cap', async (t) => {
  const s = await open(t, { heartbeatMs: 40, maxClients: 1 });
  const res = await s.get(`/api/stream?key=${KEY}`);
  assert.match(res.headers.get('content-type'), /text\/event-stream/);
  const reader = res.body.getReader();
  assert.match(await readUntil(reader, /: ping/), /event: snapshot\ndata: \{/);
  assert.equal((await s.get(`/api/stream?key=${KEY}`)).status, 503);
  const got = readUntil(reader, /event: trade/);
  await s.alert();
  const e = JSON.parse(/event: trade\ndata: (.*)/.exec(await got)[1]);
  assert.equal(e.type, 'buy');
  await reader.cancel();
  await new Promise((r) => setTimeout(r, 50));
  const again = await s.get(`/api/stream?key=${KEY}`);
  assert.equal(again.status, 200); // the seat is free again
  await again.body.cancel();
});

test('prices are only fetched while something is held; a failed or drained lookup sells nothing', async (t) => {
  let fail = false;
  const s = await open(t);
  await s.office.poll();
  assert.equal(s.asked, 0);
  await s.alert();
  s.prices.Tok1 = { price: 3.2, liquidity: 30_000, mcap: 80_000 };
  await s.office.poll();
  await s.office.poll();
  assert.equal(s.asked, 2);
  const kaze = (x) => x.traders.find((k) => k.id === 'kaze');
  assert.equal(kaze(await s.state()).wins, 1);
  s.prices.Tok1 = { price: 0.01, liquidity: 5, mcap: 5000 }; // drained pool
  await s.office.poll();
  await s.office.poll();
  assert.equal((await s.state()).traders.find((k) => k.id === 'yuki').open[0].x, 3.2);
  const broken = await open(t, { getMarket: async () => { if (fail) throw new Error('down'); return new Map(); } });
  await broken.alert();
  fail = true;
  await broken.office.poll();
  assert.equal((await broken.state()).traders.find((k) => k.id === 'yuki').open.length, 1);
});

test('nothing the alert path passes can throw, and a taken port only turns the page off', async (t) => {
  const s = await open(t);
  for (const bad of [undefined, null, {}, { token: 5 }, { token: 'X', price: 'abc', person: null }, { token: {}, people: -1 }]) s.office.alert(bad);
  const other = createOffice({ dataDir: s.dataDir, webDir: s.webDir, port: s.office.port, key: KEY, getMarket: async () => new Map() });
  assert.equal(await other.ready, false);
  other.alert({ token: 'X', price: 1, person: 'p' });
  await other.close();
  assert.equal((await s.get('/')).status, 200);
});

test('the Hyperliquid pit trades live bars, survives a restart, and an outage never stops the office', async (t) => {
  const BAR = 5 * 60_000, SLOW = 48 * BAR, T0 = 1_800_000_000_000 - (1_800_000_000_000 % SLOW);
  let clock = T0 + 10_000, broken = false;
  const asked = [];
  const perps = {
    async bars(coin, from, to, slow = false) {
      if (broken) throw new Error('Hyperliquid answered 429');
      asked.push(slow ? 'slow' : 'fast');
      const len = slow ? SLOW : BAR, out = [];
      for (let x = Math.ceil(from / len) * len; x + len <= to; x += len) { const c = 100 * 1.001 ** ((x - T0) / SLOW) * ((x / len) % 2 ? 1.02 : 1); out.push({ t: x, o: c, h: c, l: c, c }); }
      return out.slice(-5000);
    },
    funding: async () => [], mids: async () => ({ BTC: 100 }),
  };
  const s = await open(t, { perps, now: () => clock });
  await s.office.pollPit(); await new Promise((r) => setTimeout(r, 50));
  await s.office.train();
  const kuro = async () => (await s.state()).traders.find((x) => x.id === 'kuro');
  assert.equal((await kuro()).open.length, 4); // decides on the last 4-hour close at once
  assert.ok((await s.state()).traders.filter((x) => x.venue === 'hl').every((x) => x.level > 1 || x.checked));
  const n = asked.length;
  await s.office.pollPit(); await s.office.train(); // the bars are known and training is weekly: nothing is asked again
  assert.equal(asked.length, n);
  await s.office.close();
  await s.start();
  await s.office.pollPit(); await new Promise((r) => setTimeout(r, 50));
  assert.equal((await kuro()).open.length, 4);
  assert.equal(asked.length, n + 8); // charts only: no second training
  clock += SLOW;
  await s.office.pollPit();
  assert.equal(asked.length, n + 16);
  broken = true; clock += 2 * BAR;
  await s.office.pollPit();
  assert.equal((await s.get('/')).status, 200);
});

test('Hyperliquid answers are read as numbers, and a bar still running is left out', async () => {
  const sent = [];
  const hl = hyperliquid({ fetcher: async (url, o) => (sent.push([url, JSON.parse(o.body)]), { ok: true, json: async () => [{ t: 0, o: '1', h: '3', l: '0.5', c: '2' }, { t: 300_000, o: '2', h: '2', l: '2', c: '2' }] }) });
  assert.deepEqual(await hl.bars('BTC', 0, 400_000), [{ t: 0, o: 1, h: 3, l: 0.5, c: 2 }]);
  assert.deepEqual(sent[0][1], { type: 'candleSnapshot', req: { coin: 'BTC', interval: '5m', startTime: 0, endTime: 400_000 } });
  await assert.rejects(hyperliquid({ fetcher: async () => ({ ok: false, status: 429 }) }).mids(), /429/);
  assert.equal(PERP_TRADERS.length, 4);
});

test('live: a trader who goes broke is reviewed from the full trade log and replaced', async (t) => {
  let clock = 1_800_000_000_000;
  const s = await open(t, { now: () => clock });
  // Start almost broke, so one bad coin does it.
  await s.office.close();
  const file = join(s.dataDir, 'office.json'), saved = JSON.parse(readFileSync(file, 'utf8'));
  const ryu = saved.desk.traders.find((x) => x.id === 'ryu');
  ryu.cash = 1050;
  writeFileSync(file, JSON.stringify(saved));
  await s.start();
  await s.alert({ mcap: 60_000 });
  for (const p of [0.3, 0.3, 0.05, 0.05]) { s.prices.Tok1 = { price: p, liquidity: 50_000, mcap: 10_000 }; clock += 60_000; await s.office.poll(); }
  await s.office.hire();
  const v = (await s.state()).traders.find((x) => x.id === 'ryu');
  assert.equal(v.gen, 2);
  assert.equal(v.equity, 10_000);
  assert.equal(v.past[0].name, 'Ryu');
  assert.equal(v.past[0].trades, 1);
  await s.office.close();
  const log = readFileSync(join(s.dataDir, 'trades.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.ok(log.some((e) => e.type === 'broke' && e.traderId === 'ryu') && log.some((e) => e.type === 'hire'));
  const tape = readFileSync(join(s.dataDir, 'tape.jsonl'), 'utf8');
  assert.doesNotMatch(tape, /zed the whale/);
  assert.ok(tape.trim().split('\n').length >= 3);
  await s.start();
  assert.equal((await s.state()).traders.find((x) => x.id === 'ryu').name, v.name);
});
