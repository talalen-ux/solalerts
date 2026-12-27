import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BAR, COINS, COIN_LIST, createPerps, FEE, liquidation, SLIP } from '../office/js/perps.js';
import { createReplay } from '../office/js/feed.js';
import { PERP_TRADERS } from '../office/js/layout.js';

const T0 = 1_800_000_000_000 - (1_800_000_000_000 % (8 * 3600_000));
const only = (style) => PERP_TRADERS.filter((t) => t.style === style);
/** Feeds closing prices for one coin; a bar may also be given in full. */
function pit(style, saved) {
  const p = createPerps({ traders: only(style), saved }), events = [];
  p.on((e) => events.push(e));
  let i = 0, last = null;
  const feed = (coin, list, opt) => {
    p.bars({ [coin]: list.map((x) => { const b = typeof x === 'number' ? { o: last ?? x, h: Math.max(last ?? x, x), l: Math.min(last ?? x, x), c: x } : x; last = b.c; return { t: T0 + i++ * BAR, ...b }; }) }, opt);
  };
  return { p, events, feed, who: () => p.traders()[0], now: () => T0 + i * BAR };
}
const flat = (n, x = 100) => new Array(n).fill(x);
const near = (a, b, d = 0.02) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);

test('liquidation price: closer with more leverage, on the losing side', () => {
  near(liquidation(100, 1, 10, 50), 100 * (1 - 0.09 / 0.99), 1e-9);
  near(liquidation(100, -1, 10, 50), 100 * (1 + 0.09 / 1.01), 1e-9);
  assert.ok(liquidation(100, 1, 40, 40) > 98.7 && liquidation(100, 1, 40, 40) < 98.8);
  assert.ok(liquidation(100, 1, 3, 40) < 68);
});

test('max leverage: a liquidation costs the margin and the fee, never more', () => {
  const s = pit('max');
  s.feed('BTC', [...flat(13), 101.5]);
  const o = s.who().open[0];
  assert.equal(o.lev, 40);
  assert.equal(o.side, 1);
  near(o.cost, 1000);
  s.feed('BTC', [{ o: 101.5, h: 101.5, l: 60, c: 70 }]); // far through the liquidation price
  const e = s.events.at(-1);
  assert.equal(e.wiped, true);
  assert.equal(e.usd, 0);
  near(e.pnl, -1000 - 40_000 * FEE);
  near(s.who().equity, 10_000 - 1000 - 40_000 * FEE);
  assert.equal(s.who().liquidated, 1);
});

test('leverage is capped at what the exchange allows for the coin', () => {
  for (const coin of COIN_LIST) {
    const s = pit('max');
    s.feed(coin, [...flat(13), 98]);
    assert.equal(s.who().open[0].lev, COINS[coin].max);
    assert.equal(s.who().open[0].side, -1);
  }
});

test('a win pays leverage times the move, less fees and slippage', () => {
  const s = pit('max');
  s.feed('SOL', [...flat(13), 102, { o: 102, h: 110, l: 101.9, c: 109 }]);
  const entry = 102 * (1 + SLIP), fill = entry * 1.02 * (1 - SLIP), qty = 20_000 / entry;
  near(s.events.at(-1).pnl, qty * (fill - entry) - 20_000 * FEE - qty * fill * FEE, 0.02);
});

test('when one bar holds both the loss and the win level, the loss counts', () => {
  const s = pit('max');
  s.feed('BTC', [...flat(13), 101.5, { o: 101.5, h: 120, l: 80, c: 110 }]);
  assert.equal(s.events.at(-1).wiped, true);
});

test('a price that jumps over the stop fills at the worse price', () => {
  const s = pit('breakout');
  s.feed('ETH', [...flat(289), 101]);
  const o = s.who().open[0];
  assert.equal(o.side, 1);
  s.feed('ETH', [{ o: 95, h: 96, l: 94, c: 95.5 }]);
  const e = s.events.at(-1);
  assert.equal(e.reason, 'Stop loss');
  assert.equal(e.wiped, false);
  const qty = (o.cost * 5) / o.entry, fill = 95 * (1 - SLIP);
  near(e.pnl, qty * (fill - o.entry) - o.cost * 5 * FEE - qty * fill * FEE, 0.05);
});

test('funding: longs pay when the rate is positive, each hour once', () => {
  const s = pit('max');
  s.feed('BTC', [...flat(13), 101.5]);
  const before = s.who().equity, t = s.now() + 1000;
  s.p.funding('BTC', 0.0001, t);
  s.p.funding('BTC', 0.0001, t);
  s.p.funding('ETH', 0.0001, t);
  near(before - s.who().equity, 40_000 * 0.0001, 0.1);
});

test('nobody opens on old bars, but a position from before a restart is followed through the gap', () => {
  const s = pit('max');
  s.feed('BTC', [...flat(13), 101.5], { from: T0 + 1e9 });
  assert.equal(s.who().open.length, 0);

  const a = pit('max');
  a.feed('BTC', [...flat(13), 101.5]);
  const b = createPerps({ traders: only('max'), saved: JSON.parse(JSON.stringify(a.p.serialize())) });
  assert.deepEqual(b.traders(), a.p.traders());
  const all = [...flat(13), 101.5].map((c, i) => ({ t: T0 + i * BAR, o: c, h: c, l: c, c }));
  b.bars({ BTC: [...all, { t: T0 + 14 * BAR, o: 101, h: 101, l: 90, c: 91 }, { t: T0 + 15 * BAR, o: 91, h: 91, l: 80, c: 80 }] }, { from: T0 + 1e9 });
  assert.equal(b.traders()[0].liquidated, 1);
  assert.equal(b.traders()[0].open.length, 0);
});

test('bad bars, marks and saved files are ignored', () => {
  const s = pit('max', { traders: [{ id: only('max')[0].id, cash: 9000, open: [{ token: 'BTC' }, null], recent: 'x' }], done: { BTC: 'no' } });
  assert.equal(s.who().equity, 9000);
  s.p.bars({ BTC: [{ t: T0, o: 0, h: NaN, l: 1, c: 1 }], DOGE: [{ t: T0, o: 1, h: 1, l: 1, c: 1 }] });
  s.p.bars(null);
  s.feed('BTC', [...flat(13), 101.5]);
  const v = s.who().equity;
  s.p.marks({ BTC: 1 });
  s.p.marks({ BTC: null });
  assert.equal(s.who().equity, v);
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
    assert.ok(t.cash >= 0 && t.wins + t.losses > 0);
  }
});
