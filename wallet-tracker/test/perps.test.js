import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAR, COINS, COIN_LIST, createPerps, FEE, liquidation, SLIP, SLOW, weights } from '../office/js/perps.js';
import { createReplay } from '../office/js/feed.js';
import { PERP_TRADERS } from '../office/js/layout.js';

const T0 = 1_800_000_000_000 - (1_800_000_000_000 % SLOW), START = T0 + SLOW;
const only = (style) => PERP_TRADERS.filter((t) => t.style === style);
// A blunt test play: long after a rise, short after a fall. The engine around it is what is tested here.
const plays = { momentum: { lev: 40, size: 0.1, side: (s, cur) => cur || (s.c.length < 2 ? 0 : Math.sign(s.c.at(-1) - s.c.at(-2))), why: { 1: 'Up', [-1]: 'Down', 0: 'Flat' } } };
const flatBar = (t, c) => ({ t, o: c, h: c, l: c, c });
/** One trader; go(coin, from, to) makes the 4-hour close that opens a position, then feed() sends 5-minute bars. */
function pit(play = {}, saved) {
  const trader = { ...only('momentum')[0], tweak: play }, p = createPerps({ traders: [trader], saved, plays }), events = [];
  p.on((e) => events.push(e));
  let i = 0;
  return {
    p, events, trader, who: () => p.traders()[0], now: () => START + i * BAR,
    go: (coin, a, b, opt) => p.slow({ [coin]: [flatBar(T0 - SLOW, a), flatBar(T0, b)] }, opt),
    feed: (coin, ...list) => p.bars({ [coin]: list.map((b) => ({ t: START + i++ * BAR, ...b })) }),
  };
}
const near = (a, b, d = 0.02) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);

test('liquidation price: closer with more leverage, on the losing side', () => {
  near(liquidation(100, 1, 10, 50), 100 * (1 - 0.09 / 0.99), 1e-9);
  near(liquidation(100, -1, 10, 50), 100 * (1 + 0.09 / 1.01), 1e-9);
  assert.ok(liquidation(100, 1, 40, 40) > 98.7 && liquidation(100, 1, 40, 40) < 98.8);
  assert.ok(liquidation(100, 1, 3, 40) < 68);
});

test('max leverage: a liquidation costs the margin and the fee, never more', () => {
  const s = pit();
  s.go('BTC', 100, 101.5);
  const o = s.who().open[0];
  assert.deepEqual([o.lev, o.side], [40, 1]);
  near(o.cost, 1000);
  s.feed('BTC', { o: 101.5, h: 101.5, l: 60, c: 70 }); // far through the liquidation price
  const e = s.events.at(-1);
  assert.equal(e.wiped, true);
  assert.equal(e.usd, 0);
  near(e.pnl, -1000 - 40_000 * FEE);
  near(s.who().equity, 10_000 - 1000 - 40_000 * FEE);
  assert.equal(s.who().liquidated, 1);
});

test('leverage is capped at what the exchange allows for the coin', () => {
  for (const coin of COIN_LIST) {
    const s = pit();
    s.go(coin, 100, 98);
    assert.deepEqual([s.who().open[0].lev, s.who().open[0].side], [COINS[coin].max, -1]);
  }
});

test('a win pays leverage times the move, less fees and slippage', () => {
  const s = pit({ take: 0.02 });
  s.go('SOL', 100, 102);
  s.feed('SOL', { o: 102, h: 110, l: 101.9, c: 109 });
  const entry = 102 * (1 + SLIP), fill = entry * 1.02 * (1 - SLIP), qty = 20_000 / entry;
  near(s.events.at(-1).pnl, qty * (fill - entry) - 20_000 * FEE - qty * fill * FEE, 0.02);
});

test('when one bar holds both the loss and the win level, the loss counts', () => {
  const s = pit({ take: 0.02 });
  s.go('BTC', 100, 101.5);
  s.feed('BTC', { o: 101.5, h: 120, l: 80, c: 110 });
  assert.equal(s.events.at(-1).wiped, true);
});

test('a price that jumps over the stop fills at the worse price', () => {
  const s = pit({ lev: 5, size: 0.2, stop: 0.02 });
  s.go('ETH', 100, 101);
  const o = s.who().open[0];
  s.feed('ETH', { o: 95, h: 96, l: 94, c: 95.5 });
  const e = s.events.at(-1);
  assert.equal(e.reason, 'Stop loss');
  assert.equal(e.wiped, false);
  const qty = (o.cost * 5) / o.entry, fill = 95 * (1 - SLIP);
  near(e.pnl, qty * (fill - o.entry) - o.cost * 5 * FEE - qty * fill * FEE, 0.05);
});

test('funding: longs pay when the rate is positive, each hour once', () => {
  const s = pit();
  s.go('BTC', 100, 101.5);
  const before = s.who().equity, t = s.now() + 1000;
  s.p.funding('BTC', 0.0001, t);
  s.p.funding('BTC', 0.0001, t);
  s.p.funding('ETH', 0.0001, t);
  near(before - s.who().equity, 40_000 * 0.0001, 0.1);
});

test('nobody opens on old bars or twice on one, and a position is followed through a restart', () => {
  const late = pit();
  late.go('BTC', 100, 101.5, { from: START + 1 });
  assert.equal(late.who().open.length, 0);

  const a = pit();
  a.go('BTC', 100, 101.5);
  const b = pit({}, JSON.parse(JSON.stringify(a.p.serialize())));
  assert.deepEqual(b.p.traders(), a.p.traders());
  b.go('BTC', 100, 101.5);
  assert.equal(b.events.length, 0);
  b.feed('BTC', { o: 101, h: 101, l: 90, c: 91 }, { o: 91, h: 91, l: 80, c: 80 });
  assert.equal(b.who().liquidated, 1);
  b.go('BTC', 100, 101.5); // the same 4-hour bar never opens a second trade
  assert.equal(b.who().open.length, 0);
});

test('a decision fills at the newest 5-minute price', () => {
  const s = pit();
  s.p.bars({ BTC: [flatBar(START, 103)] });
  s.go('BTC', 100, 101.5);
  near(s.who().open[0].entry, 103 * (1 + SLIP), 1e-9);
});

test('bad bars, marks and saved files are ignored', () => {
  const s = pit({}, { traders: [{ id: only('momentum')[0].id, cash: 9000, open: [{ token: 'BTC' }, null], recent: 'x' }], done: { BTC: 'no' } });
  assert.equal(s.who().equity, 9000);
  s.p.bars({ BTC: [{ t: T0, o: 0, h: NaN, l: 1, c: 1 }], DOGE: [flatBar(T0, 1)] });
  s.p.bars(null);
  s.p.slow(null);
  s.go('BTC', 100, 101.5);
  const v = s.who().equity;
  s.p.marks({ BTC: 1 });
  s.p.marks({ BTC: null });
  assert.equal(s.who().equity, v);
});

test('panels: every rule votes, wild coins get smaller positions, trained weights count', () => {
  assert.deepEqual(weights({ rules: [1, 2], w: [3, 1] }), [0.75, 0.25]);
  assert.deepEqual(weights({ rules: [1, 2], w: [0, 0] }), [0.5, 0.5]);
  assert.deepEqual(weights({ rules: [1, 2], w: [1, NaN] }), [0.5, 0.5]);
  const path = (n, step, wild) => Array.from({ length: n }, (_, i) => flatBar(T0 + i * SLOW, 100 * (1 + step) ** i * (1 + (i % 2 ? wild : -wild))));
  for (const style of ['trend', 'momentum', 'breakout']) for (const dir of [1, -1]) {
    const p = createPerps({ traders: only(style) });
    p.slow({ BTC: path(400, 0.002 * dir, 0.001), ETH: path(400, 0.002 * dir, 0.01) }, { from: T0 + 400 * SLOW });
    const [t] = p.traders();
    assert.deepEqual(t.open.map((o) => o.side), [dir, dir], style);
    assert.ok(t.open[1].cost < t.open[0].cost, style);
  }
  const p = createPerps({ traders: only('pair') });
  p.slow({ BTC: path(200, 0.001, 0.001), ETH: path(200, -0.002, 0.001), SOL: path(200, 0.003, 0.001) }, { from: T0 + 200 * SLOW });
  assert.deepEqual(p.traders()[0].open.map((o) => [o.token, o.side]), [['ETH', -1], ['SOL', 1]]);
});

test('training changes the rules, not the account, and survives a restart', () => {
  const [t] = only('breakout'), p = createPerps({ traders: [t] }), w = [0, 0, 0, 0, 1];
  assert.equal(p.learn(t.id, 2, { tweak: { w }, note: 'x' }, T0), false); // somebody else has the desk
  assert.equal(p.learn(t.id, 1, { kept: true, note: 'nothing new' }, T0), false);
  assert.equal(p.traders()[0].checked.note, 'nothing new');
  assert.equal(p.learn(t.id, 1, { tweak: { w }, note: 'more say for 60 days' }, T0), true);
  const again = createPerps({ traders: [t], saved: JSON.parse(JSON.stringify(p.serialize())) }).traders()[0];
  assert.deepEqual([again.level, again.equity, again.tweak.w, again.training[0].note], [2, 10_000, w, 'more say for 60 days']);
});

test('the real replay: books balance, same result every time, twelve traders ranked', () => {
  const load = (f) => JSON.parse(readFileSync(new URL(`../office/${f}`, import.meta.url)));
  const demo = load('demo.json'), perps = load('perps.json');
  const run = (step) => {
    const r = createReplay(demo, { perps }), sums = {};
    r.onEvent((e) => { if (e.perp && e.type === 'sell') sums[e.traderId] = (sums[e.traderId] || 0) + e.pnl; assert.ok(!e.perp || e.at >= r.from); });
    for (let t = r.from; t <= r.to; t += step) r.advance(t);
    r.advance(r.to);
    return { s: r.snapshot(), sums };
  };
  const { s, sums } = run(7 * 60_000);
  assert.deepEqual(run(3600_000).s.traders, s.traders);
  assert.deepEqual(s.traders.map((t) => t.rank).sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  for (const t of s.traders.filter((x) => x.venue)) {
    // Account = start + closed results + what the open positions made, less their opening fee.
    const open = t.open.reduce((n, o) => n + o.value - o.cost - o.cost * o.lev * FEE, 0);
    near(t.equity, 10_000 + (sums[t.id] || 0) + open, 0.5);
    assert.ok(t.cash >= 0);
  }
});
