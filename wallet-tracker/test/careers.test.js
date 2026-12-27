import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createDesk, STYLES } from '../office/js/desk.js';
import { BAR, COIN_LIST, createPerps, PLAYS } from '../office/js/perps.js';
import { candidates, RECRUITS, recruitNow, review } from '../office/js/careers.js';
import { buildTimeline } from '../office/js/feed.js';
import { TRADERS } from '../office/js/layout.js';

const T = 1_800_000_000_000;
const load = (f) => JSON.parse(readFileSync(new URL(`../office/${f}`, import.meta.url)));
const tape = buildTimeline(load('demo.json'));
const perps = load('perps.json');
const bars = Object.fromEntries(COIN_LIST.map((c) => [c, perps.coins[c].bars.map((b, i) => ({ t: perps.from + i * BAR, o: b[0], h: b[1], l: b[2], c: b[3] }))]));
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

test('a leveraged trader who is wiped out is replaced by rules that survived both halves of the test', () => {
  const trader = { ...who('akira'), tweak: { size: 0.95 } }, pit = createPerps({ traders: [trader] }), events = [];
  pit.on((e) => events.push(e));
  const feed = [...new Array(13).fill([100, 100, 100, 100]), [100, 102, 100, 102], [102, 102, 50, 50]];
  feed.forEach(([o, h, l, c], i) => pit.bars({ BTC: [{ t: T + i * BAR, o, h, l, c }] }));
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
  for (const c of candidates('hl')) assert.ok(PLAYS[c.style] && c.tweak.lev <= 10);
  for (const c of candidates()) assert.ok(STYLES[c.style]);
});
