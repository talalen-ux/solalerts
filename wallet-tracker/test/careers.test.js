import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDesk, STYLES } from '../office/js/desk.js';
import { COIN_LIST, createPerps, PLAYS, SLOW, weights } from '../office/js/perps.js';
import { candidates, RECRUITS, recruitNow, review, trainPerps } from '../office/js/careers.js';
import { buildTimeline } from '../office/js/feed.js';
import { TRADERS } from '../office/js/layout.js';

const T = 1_800_000_000_000;
const load = (f) => JSON.parse(readFileSync(new URL(`../office/${f}`, import.meta.url)));
const tape = buildTimeline(load('demo.json'));
/** Three made-up years: long waves plus noise, always the same. */
const bars = (() => {
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) - 0.5;
  return Object.fromEntries(COIN_LIST.map((c, k) => {
    let p = 100;
    return [c, Array.from({ length: 3600 }, (_, i) => {
      const o = p; p *= 1 + 0.004 * Math.sin(i / (90 + 25 * k)) + 0.02 * rnd();
      return { t: T - (3600 - i) * SLOW, o, h: Math.max(o, p) * 1.002, l: Math.min(o, p) * 0.998, c: p };
    })];
  }));
})();
const who = (id) => TRADERS.find((t) => t.id === id);

/** A desk where one trader loses nearly everything on coins that go to zero. */
function ruin() {
  let t = T;
  const trader = { ...who('ryu'), tweak: { size: 0.9 } }, desk = createDesk({ traders: [trader, who('kaze')], now: () => t }), events = [];
  desk.on((e) => events.push(e));
  for (let i = 0; i < 40 && !desk.broke().length; i++) {
    desk.alert({ id: `a${i}`, token: `T${i}`, symbol: `C${i}`, price: 1, mcap: 19_000, people: 1, at: t });
    for (const p of [0.5, 0.21, 0.05, 0.02, 0.02]) desk.prices({ [`T${i}`]: p }, (t += 60_000));
  }
  return { desk, events, trader, now: () => t };
}

test('broke, reviewed, replaced: the new trader starts fresh and the old record is kept', () => {
  const { desk, events, now } = ruin();
  const [out] = desk.broke();
  assert.equal(out.id, 'ryu');
  assert.equal(desk.broke().length, 1);
  assert.equal(events.at(-1).type, 'broke');
  const before = desk.snapshot().traders.find((t) => t.id === 'ryu');
  assert.ok(before.out && before.equity <= 1000 && !before.open.length);
  desk.alert({ id: 'late', token: 'LATE', symbol: 'LATE', price: 1, mcap: 10_000, people: 1, at: now() });
  assert.equal(desk.snapshot().traders.find((t) => t.id === 'ryu').open.length, 0);

  const mine = events.filter((e) => e.traderId === 'ryu' && e.gen === 1), report = review(mine, { name: 'Ryu', since: out.since, until: out.out });
  assert.equal(report.trades, mine.filter((e) => e.type === 'sell').length);
  assert.ok(Math.abs(report.pnl - before.pnl) < 2);
  assert.match(report.notes.join(' '), /Most was lost on "Stop loss"/);

  const hire = recruitNow({ trader: out, report, data: tape, taken: ['Ren'] });
  assert.equal(hire.name, 'Emi');
  assert.ok(desk.replace('ryu', 1, hire, now()));
  assert.equal(desk.replace('ryu', 1, hire, now()), false); // only once
  const v = desk.snapshot().traders.find((t) => t.id === 'ryu');
  assert.deepEqual([v.name, v.gen, v.equity, v.wins, v.losses, v.out], ['Emi', 2, 10_000, 0, 0, false]);
  assert.equal(v.past[0].name, 'Ryu');
  assert.ok(v.look.hair && v.past[0].why);

  const again = createDesk({ traders: [who('ryu'), who('kaze')], saved: JSON.parse(JSON.stringify(desk.serialize())), now });
  assert.deepEqual(again.snapshot(), desk.snapshot());
  again.alert({ id: 'n', token: 'NEW', symbol: 'NEW', price: 1, mcap: 50_000, people: 3, at: now() });
  const size = again.snapshot().traders.find((t) => t.id === 'ryu').open[0]?.cost;
  const rule = { ...STYLES[hire.style], ...hire.tweak };
  if (size) assert.ok(Math.abs(size - Math.min(2500, rule.usd || 10_000 * rule.size)) < 1);
});

test('a leveraged trader who is wiped out is replaced by rules tested on both halves of the history', () => {
  const trader = { ...who('akira'), tweak: { lev: 20, size: 0.95, enter: 0.01 } }, pit = createPerps({ traders: [trader] }), events = [];
  pit.on((e) => events.push(e));
  pit.slow({ BTC: Array.from({ length: 400 }, (_, i) => { const c = 100 * 1.002 ** i * (i % 2 ? 1.001 : 1); return { t: T + i * SLOW, o: c, h: c, l: c, c }; }) }, { from: T + 400 * SLOW });
  pit.bars({ BTC: [{ t: T + 400 * SLOW, o: 200, h: 200, l: 50, c: 50 }] });
  const [out] = pit.broke();
  assert.equal(out.id, 'akira');
  const report = review(events, { name: 'Akira' });
  assert.equal(report.liquidated, 1);
  assert.match(report.notes.join(' '), /Liquidated 1 time/);
  const hire = recruitNow({ trader: out, report, data: bars });
  assert.ok(PLAYS[hire.style]);
  assert.equal(hire.look.accent, who('akira').look.accent);
  assert.equal(hire.proven, /^Best of/.test(hire.why));
  assert.ok(pit.replace('akira', 1, hire, T + 1e6));
  assert.equal(pit.traders()[0].equity, 10_000);
  assert.equal(pit.traders()[0].liquidated, 0);
});

test('without price history the most careful rules are chosen, and the text says so', () => {
  for (const [id, data] of [['kaze', []], ['rei', Object.fromEntries(COIN_LIST.map((c) => [c, []]))]]) {
    const hire = recruitNow({ trader: who(id), report: {}, data });
    assert.equal(hire.proven, false);
    assert.match(hire.why, /Not enough price history/);
  }
});

test('names never clash, and every rule set is valid', () => {
  const all = RECRUITS.map((r) => r.name);
  assert.equal(new Set([...all, ...TRADERS.map((t) => t.name)]).size, all.length + TRADERS.length);
  assert.equal(recruitNow({ trader: who('kaze'), report: {}, data: [], taken: all }).name, 'Ren 2');
  for (const c of candidates('hl')) assert.ok(PLAYS[c.style] && c.tweak.lev <= 3);
  for (const c of candidates()) assert.ok(STYLES[c.style]);
});

test('training moves the say of each rule by small steps and explains itself', () => {
  const seats = TRADERS.filter((t) => t.venue === 'hl').map((t) => ({ ...t, gen: 1 }));
  const go = (data) => { const g = trainPerps(seats, data); let r; do r = g.next(); while (!r.done); return r.value; };
  const lessons = go(bars);
  assert.equal(lessons.length, 4);
  for (const l of lessons) {
    assert.match(l.note, /^Checked \d rules on \d+ days/);
    if (l.kept) { assert.equal(l.tweak, undefined); continue; }
    const w = weights({ rules: l.tweak.w, w: l.tweak.w });
    assert.ok(Math.max(...w) / Math.min(...w) < 7.5); // no rule is ever silenced
  }
  assert.ok(lessons.some((l) => !l.kept));
  assert.deepEqual(go(bars), lessons);
  assert.deepEqual(go(Object.fromEntries(COIN_LIST.map((c) => [c, bars[c].slice(-900)]))), []); // too little history: hands off
});
