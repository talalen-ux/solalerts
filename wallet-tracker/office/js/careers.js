// What happens when a PAPER trader goes broke: every trade it made is reviewed, replacements are tested on
// real past prices, and the best one takes the desk with a fresh $10,000. Pure logic, no DOM or Node imports.
import { createDesk, STYLES } from './desk.js';
import { COIN_LIST, createPerps, PLAYS, SLOW, weights } from './perps.js';
import { TRADERS } from './layout.js';

const DAY = 86400_000;
const usd = (n) => `${n < 0 ? '-' : ''}$${Math.abs(Math.round(n)).toLocaleString('en-US')}`;
const pct = (n) => `${n > 0 ? '+' : n < 0 ? '-' : ''}${Math.abs(n).toFixed(1)}%`;
const signed = (n) => `${n > 0 ? '+' : ''}${usd(n)}`;

/** New faces, in the order they are hired. The desk keeps its own accent colour. */
export const RECRUITS = [
  { name: 'Ren', look: { hair: 'spiky', hairColor: '#ff7a45', eyes: '#1fae6b', outfit: '#2b3a8f', accessory: 'goggles', build: 'slim' } },
  { name: 'Emi', look: { hair: 'ponytail', hairColor: '#5b2a86', eyes: '#ff4d8d', outfit: '#ffe9f3', accessory: 'headphones', build: 'slim' } },
  { name: 'Goro', look: { hair: 'slick', hairColor: '#7a4a2b', eyes: '#0a7cff', outfit: '#e2572b', accessory: 'glasses', build: 'broad' } },
  { name: 'Yuna', look: { hair: 'twintails', hairColor: '#6fd3ff', eyes: '#7a3cff', outfit: '#ff6b6b', accessory: 'catears', build: 'slim' } },
  { name: 'Riku', look: { hair: 'short', hairColor: '#f4d35e', eyes: '#2255cc', outfit: '#5a2ea6', accessory: 'headphones', build: 'broad' } },
  { name: 'Saya', look: { hair: 'long', hairColor: '#c2264f', eyes: '#c98a00', outfit: '#222a55', accessory: 'bow', build: 'slim' } },
  { name: 'Dai', look: { hair: 'mohawk', hairColor: '#35c96f', eyes: '#6a2bd9', outfit: '#f4f1ff', accessory: 'goggles', build: 'broad' } },
  { name: 'Kiko', look: { hair: 'bob', hairColor: '#ffb3c7', eyes: '#1b9aaa', outfit: '#3d5afe', accessory: 'glasses', build: 'slim' } },
  { name: 'Shun', look: { hair: 'spiky', hairColor: '#dfe6f5', eyes: '#d7263d', outfit: '#1b7f79', accessory: 'scarf', build: 'slim' } },
  { name: 'Noa', look: { hair: 'ponytail', hairColor: '#1f2540', eyes: '#1fb5ff', outfit: '#ffc93c', accessory: 'visor', build: 'slim' } },
];

/** One trader's closed trades (sell events) -> what went wrong, in numbers and in plain sentences. */
export function review(trades, { name, since = null, until = null } = {}) {
  const sells = trades.filter((e) => e.type === 'sell' && Number.isFinite(e.pnl));
  const group = (key) => {
    const m = new Map();
    for (const e of sells) { const k = key(e), g = m.get(k) || { key: k, n: 0, pnl: 0 }; g.n++; g.pnl += e.pnl; m.set(k, g); }
    return [...m.values()].sort((a, b) => a.pnl - b.pnl);
  };
  const wins = sells.filter((e) => e.pnl > 0), losses = sells.filter((e) => e.pnl <= 0);
  const mean = (l) => (l.length ? l.reduce((s, e) => s + e.pnl, 0) / l.length : 0);
  const reason = group((e) => e.reason)[0], coin = group((e) => e.symbol)[0], side = group((e) => e.side)[0];
  const wiped = sells.filter((e) => e.wiped), pnl = sells.reduce((s, e) => s + e.pnl, 0);
  const worst = losses.reduce((a, e) => (!a || e.pnl < a.pnl ? e : a), null);
  const days = since && until ? (until - since) / DAY : null;
  const notes = [];
  if (sells.length) {
    notes.push(`${sells.length} closed trades, ${Math.round((wins.length / sells.length) * 100)}% made money. Average win ${signed(mean(wins))}, average loss ${signed(mean(losses))}.`);
    if (wiped.length) notes.push(`Liquidated ${wiped.length} times, which cost ${usd(-wiped.reduce((s, e) => s + e.pnl, 0))}.`);
    if (reason?.pnl < 0 && !(wiped.length && reason.key === 'Liquidated')) notes.push(`Most was lost on "${reason.key}": ${signed(reason.pnl)} over ${reason.n} trades.`);
    if (coin?.pnl < 0) notes.push(sells[0].perp ? `Worst coin ${coin.key}: ${signed(coin.pnl)}.${side?.pnl < 0 ? ` ${side.key > 0 ? 'Longs' : 'Shorts'} lost the most: ${signed(side.pnl)}.` : ''}` : `Worst coin $${coin.key}: ${signed(coin.pnl)}.`);
  } else notes.push('No closed trades on record.');
  return { name, days: days == null ? null : Math.round(days * 10) / 10, trades: sells.length, wins: wins.length, liquidated: wiped.length, pnl: Math.round(pnl), worst: worst ? { symbol: worst.symbol, pnl: worst.pnl } : null, notes };
}

/** The rule sets a replacement can have, most careful first (a draw goes to the careful one). */
export function candidates(venue) {
  const out = [];
  if (venue === 'hl') {
    for (const lev of [2, 3]) for (const risk of [0.2, 0.4]) for (const style of Object.keys(PLAYS)) out.push({ style, tweak: { lev, risk } });
    return out;
  }
  for (const part of [0.5, 1]) for (const t of TRADERS.filter((x) => !x.venue)) for (const hold of [3, 24]) {
    const s = STYLES[t.style], size = s.usd ? { usd: s.usd * part } : { size: s.size * part };
    out.push({ style: t.style, tweak: { ...t.tweak, ...size, hold: hold * 3600_000 } });
  }
  return out;
}

const asTraders = (list) => list.map((c, i) => ({ id: String(i), name: String(i), style: c.style, tweak: c.tweak }));
const results = (traders) => traders.map((t) => ({ pct: t.pnlPct, n: t.wins + t.losses, bad: !!t.liquidated || !!t.out }));

const WARM = 420 * SLOW, MONTH = 30 * DAY;
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
/** Steadiness: average monthly result against how much it jumps around. */
const steady = (r) => { const m = mean(r), sd = Math.sqrt(mean(r.map((x) => (x - m) ** 2))); return sd > 0 ? m / sd : 0; };

/** The span every coin but the youngest covers, less the weeks the charts need to fill. */
function span(bars) {
  const first = COIN_LIST.map((c) => bars[c]?.[0]?.t ?? Infinity).sort((a, b) => a - b), end = Math.min(...COIN_LIST.map((c) => bars[c]?.at(-1)?.t ?? 0)) + SLOW;
  return { start: first[first.length - 2] + WARM, end };
}

/** Runs rule sets on closed 4-hour bars, { BTC: [{t,o,h,l,c}] }, with the same engine that trades live. Yields so a server can breathe. */
function* run(list, bars, a, b) {
  const pit = createPerps({ traders: asTraders(list), step: SLOW }), months = list.map(() => []), at = {};
  let last = null, n = 0;
  for (const c of COIN_LIST) at[c] = Math.max(0, bars[c].findIndex((x) => x.t >= a - WARM));
  for (let t = a - WARM; t < b; t += SLOW) {
    const part = {};
    for (const c of COIN_LIST) { while (bars[c][at[c]]?.t < t) at[c]++; if (bars[c][at[c]]?.t === t) part[c] = [bars[c][at[c]]]; }
    pit.bars(part); pit.slow(part, { from: a });
    // The usual funding rate, 0.01% every 8 hours: the real history would be thousands of requests.
    if (t >= a && (t / SLOW) % 2 === 0) for (const c of COIN_LIST) pit.funding(c, 0.0001, t + SLOW + 1);
    if (t >= a && Math.floor((t - a) / MONTH) !== Math.floor((t + SLOW - a) / MONTH)) {
      const eq = pit.traders().map((x) => x.equity);
      eq.forEach((e, i) => months[i].push(e / (last ? last[i] : 10_000) - 1)); last = eq;
    }
    if (++n % 60 === 0) yield;
  }
  return results(pit.traders()).map((r, i) => ({ ...r, steady: months[i].length > 2 ? steady(months[i]) : 0, months: months[i] }));
}

function* testPerps(list, bars) {
  const { start, end } = span(bars);
  if (!(end - start >= 120 * DAY)) return null;
  const mid = start + Math.floor((end - start) / 2 / SLOW) * SLOW, halves = [];
  for (const [a, b] of [[start, mid], [mid, end]]) halves.push(yield* run(list, bars, a, b));
  return { halves, days: (end - start) / DAY };
}

const ruleName = { trend: ([a, b]) => `${a * 4 / 24} against ${b * 4 / 24} days`, momentum: (d) => `${d}-day move`, breakout: (d) => `${d}-day range`, pair: (d) => `${d}-day ranking` };

/**
 * Training for the leveraged traders. Every rule on a trader's panel is run alone over the whole price history, and
 * rules with a steadier record get more say. The step is small on purpose: in tests, chasing the best recent rule
 * turned gains into losses, while small steps on the full record did no harm.
 */
export function* trainPerps(seats, bars) {
  const { start, end } = span(bars), lessons = [];
  if (!(end - start >= 365 * DAY)) return lessons;
  for (const t of seats) {
    const play = { ...PLAYS[t.style], ...t.tweak }, n = play.rules.length;
    const alone = play.rules.map((_, k) => ({ style: t.style, tweak: { ...t.tweak, w: play.rules.map((_, j) => +(j === k)) } }));
    const r = yield* run(alone, bars, start, end);
    const raw = r.map((x) => Math.exp(0.5 * Math.max(-2, Math.min(2, x.steady * Math.sqrt(x.months.length))))), sum = raw.reduce((a, b) => a + b, 0);
    const w = raw.map((x) => Math.round((x / sum) * 1000) / 1000), old = weights(play);
    if (Math.max(...w.map((x, i) => Math.abs(x - old[i]))) < 0.02) { lessons.push({ id: t.id, gen: t.gen, kept: true, note: `Checked ${n} rules on ${Math.round((end - start) / DAY)} days of prices. Nothing new: the rules stay.` }); continue; }
    const [a, b] = yield* run([{ style: t.style, tweak: t.tweak }, { style: t.style, tweak: { ...t.tweak, w } }], bars, start, end);
    if (b.bad || b.steady < a.steady) { lessons.push({ id: t.id, gen: t.gen, kept: true, note: `Checked ${n} rules on ${Math.round((end - start) / DAY)} days of prices. Shifting their say made the monthly results less steady, so the rules stay (${pct(a.pct)} over that time).` }); continue; }
    const name = ruleName[t.style], top = w.indexOf(Math.max(...w)), low = w.indexOf(Math.min(...w));
    lessons.push({ id: t.id, gen: t.gen, tweak: { w }, note: `Checked ${n} rules on ${Math.round((end - start) / DAY)} days of prices. Most say: ${name(play.rules[top])} (${Math.round(w[top] * 100)}%), least: ${name(play.rules[low])} (${Math.round(w[low] * 100)}%). Same test before and after: ${pct(a.pct)}, ${pct(b.pct)}.` });
  }
  return lessons;
}

/** Single changes a coin trader can learn. Bet size is left out: betting less always looks better when losing. */
function drills(t) {
  const r = { ...STYLES[t.style], ...t.tweak }, k = (n) => `$${n / 1000}K`, out = [];
  for (const m of [20_000, 50_000, 100_000]) if (m !== (r.minMcap || 0)) out.push([{ minMcap: m }, `skips coins under ${k(m)}`]);
  if (r.minMcap) out.push([{ minMcap: 0 }, 'buys coins of any size again']);
  for (const g of [1, 2, 4, 6]) if (g !== (r.goal || 1)) out.push([{ goal: g }, g < (r.goal || 1) ? 'takes profit sooner' : 'aims for bigger wins']);
  for (const s of [0.4, 0.6, 0.75]) if (s !== r.stop) out.push([{ stop: s }, `sells when a coin is down ${Math.round((1 - s) * 100)}%`]);
  for (const h of [3, 6, 24, 48]) if (h * 3600_000 !== r.hold) out.push([{ hold: h * 3600_000 }, `never holds longer than ${h} hours`]);
  return out;
}

/**
 * Training for the coin traders, on the alerts and prices really seen. One change at a time, and only if it earned
 * clearly more per dollar in BOTH halves of the record: with this few alerts, anything less is luck.
 */
export function* trainCoins(seats, tape) {
  const lessons = [];
  for (const t of seats) {
    const list = drills(t), r = yield* testCoins([{ style: t.style, tweak: t.tweak }, ...list.map(([tweak]) => ({ style: t.style, tweak: { ...t.tweak, ...tweak } }))], tape);
    if (!r) return lessons;
    const [a, b] = r.halves, cents = (x) => `${x < 0 ? '-' : '+'}${Math.abs(Math.round(x * 100))}¢`, days = Math.max(1, Math.round(r.days)), base = [a[0].per, b[0].per];
    const lift = (i) => Math.min(a[i].per - base[0], b[i].per - base[1]);
    const best = list.map((_, i) => i + 1).filter((i) => a[i].n >= 15 && b[i].n >= 15 && lift(i) > 0.03).sort((x, y) => lift(y) - lift(x))[0];
    const head = `Tried ${list.length} changes on ${r.alerts} real alerts from ${days} days.`;
    if (!best) lessons.push({ id: t.id, gen: t.gen, kept: true, note: `${head} None was better in both halves, so the rules stay.` });
    else lessons.push({ id: t.id, gen: t.gen, tweak: list[best - 1][0], note: `${head} Now ${list[best - 1][1]}. Result per dollar in the two halves: ${base.map(cents).join(', ')} before, ${cents(a[best].per)}, ${cents(b[best].per)} after.` });
  }
  return lessons;
}

/** Coin rules on the alerts and prices really seen: [{ t, alert }] and [{ t, token, price }] (price null: no market). */
function* testCoins(list, tape) {
  const calls = tape.filter((e) => e.alert);
  if (calls.length < 20) return null;
  const mid = calls[Math.floor(calls.length / 2)].t, end = tape.at(-1).t, halves = [];
  for (const [a, b] of [[calls[0].t, mid], [mid, end + 1]]) {
    let clock = a, n = 0;
    const spent = list.map(() => 0), made = list.map(() => 0);
    const desk = createDesk({ traders: asTraders(list), now: () => clock }), last = new Map();
    desk.on((e) => { if (e.type === 'buy') spent[+e.traderId] += e.usd; else if (e.type === 'sell') made[+e.traderId] += e.pnl; });
    const price = () => { const map = {}; for (const k of desk.held()) if (last.has(k)) map[k] = last.get(k); desk.prices(map, clock); };
    let due = a;
    for (const e of tape) {
      if (e.t < a || e.t > b + 2 * DAY) continue;
      while (e.t >= due) { clock = due; price(); due += 60_000 * 5; if (++n % 40 === 0) yield; }
      clock = e.t;
      if (e.alert) { if (e.t < b) desk.alert(e.alert); } else if (e.price > 0) last.set(e.token, e.price); else last.delete(e.token);
    }
    price();
    const all = desk.snapshot().traders;
    halves.push(results(all).map((r, i) => ({ ...r, per: spent[i] ? (made[i] + all[i].open.reduce((s, o) => s + o.value - o.cost, 0)) / spent[i] : 0 })));
  }
  return { halves, days: (end - calls[0].t) / DAY, alerts: calls.length };
}

const same = (a, b) => a.style === b.style && JSON.stringify(rules(a)) === JSON.stringify(rules(b));
const rules = (c) => ({ ...(STYLES[c.style] || PLAYS[c.style]), ...c.tweak });

function describe(c, venue) {
  const base = TRADERS.find((t) => t.style === c.style), r = rules(c);
  if (venue === 'hl') {
    const what = { breakout: 'Long at the top of the range, short at the bottom.', trend: 'Stays on the side of the trend.', momentum: 'Rides big moves until they fade.', pair: 'Long the strongest coin, short the weakest.' }[c.style];
    return { role: base.role, bio: `Hyperliquid, ${r.lev}x. ${what}${r.risk < 0.4 ? ' Careful size.' : ''}` };
  }
  const half = r.usd ? r.usd < STYLES[c.style].usd : r.size < STYLES[c.style].size;
  return { role: base.role, bio: `${base.bio}${half ? ' Half-size bets.' : ''}` };
}

/**
 * Finds the replacement: every rule set is run on past prices in two separate halves and judged by its WORSE half,
 * so one lucky stretch is not enough. Anything that would have been liquidated or gone broke is out.
 * Generator: drain it, or await between steps. Returns the hire for engine.replace().
 */
export function* recruit({ trader, report, data, taken = [] }) {
  const venue = trader.venue, list = candidates(venue), fired = { style: trader.style, tweak: trader.tweak || {} };
  const test = yield* (venue === 'hl' ? testPerps : testCoins)([...list, fired], data);
  const scored = list.map((c, i) => ({ c, h: test ? test.halves.map((r) => r[i]) : [] }))
    .filter(({ c, h }) => !same(c, fired) && h.every((r) => !r.bad && r.n >= 3))
    .map((o) => ({ ...o, score: o.h.length ? Math.min(...o.h.map((r) => r.pct)) : 0 }))
    .sort((a, b) => b.score - a.score);
  const best = test && scored[0], c = best ? best.c : list.find((x) => !same(x, fired)), old = test?.halves.map((r) => r.at(-1).pct);
  const span = test ? Math.round(test.days) > 1 ? `${Math.round(test.days)} days` : 'day' : '';
  const why = !best ? 'Not enough price history to test replacements yet, so the most careful rules got the job.'
    : `${best.score > 0 ? `Best of ${list.length} rule sets tested on the last ${span}` : `None of ${list.length} rule sets made money in both halves of the last ${span}; this one held up best`}: ${best.h.map((r) => pct(r.pct)).join(', then ')}. The old rules: ${old.map(pct).join(', then ')}.`;
  const face = RECRUITS.find((r) => !taken.includes(r.name)) || RECRUITS[taken.length % RECRUITS.length];
  const again = taken.filter((n) => n.split(' ')[0] === face.name).length;
  return { name: again ? `${face.name} ${again + 1}` : face.name, look: { ...face.look, accent: trader.look?.accent || '#ffffff' }, style: c.style, tweak: c.tweak, ...describe(c, venue), proven: !!best && best.score > 0, why, report };
}
/** Runs recruit() in one go (the browser replay). */
export function recruitNow(args) { const g = recruit(args); let s; do s = g.next(); while (!s.done); return s.value; }
/** Every name that has ever had a desk. */
export const namesOf = (views) => views.flatMap((v) => [v.name, ...(v.past || []).map((p) => p.name)]);
