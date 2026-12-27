// What happens when a PAPER trader goes broke: every trade it made is reviewed, replacements are tested on
// real past prices, and the best one takes the desk with a fresh $10,000. Pure logic, no DOM or Node imports.
import { createDesk, STYLES } from './desk.js';
import { BAR, COIN_LIST, COINS, createPerps, PLAYS } from './perps.js';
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
    for (const lev of [2, 3, 5]) for (const every of [8, 24]) out.push({ style: 'pair', tweak: { lev, every: every * 3600_000 } });
    for (const lev of [2, 3, 5, 10]) for (const style of ['breakout', 'fade']) for (const wide of [1, 2]) {
      const p = PLAYS[style];
      out.push({ style, tweak: { lev, stop: p.stop * wide, ...(p.trail ? { trail: p.trail * wide } : {}) } });
    }
    for (const lev of [3, 5, 10]) for (const take of [0.02, 0.04]) out.push({ style: 'max', tweak: { lev, take, stop: 0.02 } });
    return out;
  }
  for (const part of [0.5, 1]) for (const [style, s] of Object.entries(STYLES)) {
    const size = s.usd ? { usd: s.usd * part } : { size: s.size * part };
    out.push({ style, tweak: size });
    if (s.stop !== 0.7) out.push({ style, tweak: { ...size, stop: 0.7 } });
  }
  return out;
}

const asTraders = (list) => list.map((c, i) => ({ id: String(i), name: String(i), style: c.style, tweak: c.tweak }));
const results = (traders) => traders.map((t) => ({ pct: t.pnlPct, n: t.wins + t.losses, bad: !!t.liquidated || !!t.out }));

/** Leveraged rules on real candles, { BTC: [{t,o,h,l,c}] }: the two halves are separate accounts. Yields so a server can breathe. */
function* testPerps(list, bars) {
  const all = COIN_LIST.map((c) => bars[c] || []), first = Math.max(...all.map((b) => b[0]?.t ?? Infinity)), end = Math.min(...all.map((b) => b.at(-1)?.t ?? 0)) + BAR;
  const start = first + DAY + BAR, mid = start + Math.floor((end - start) / 2 / BAR) * BAR, halves = [];
  if (!(end - start >= DAY)) return null;
  for (const [a, b] of [[start, mid], [mid, end]]) {
    const pit = createPerps({ traders: asTraders(list) });
    for (let t = a - DAY - 2 * BAR; t < b; t += 36 * BAR) {
      const part = {};
      for (const c of COIN_LIST) part[c] = bars[c].filter((x) => x.t >= t && x.t < Math.min(t + 36 * BAR, b));
      pit.bars(part, { from: a });
      yield;
    }
    halves.push(results(pit.traders()));
  }
  return { halves, days: (end - start) / DAY };
}

/** Coin rules on the alerts and prices really seen: [{ t, alert }] and [{ t, token, price }] (price null: no market). */
function* testCoins(list, tape) {
  const calls = tape.filter((e) => e.alert);
  if (calls.length < 20) return null;
  const mid = calls[Math.floor(calls.length / 2)].t, end = tape.at(-1).t, halves = [];
  for (const [a, b] of [[calls[0].t, mid], [mid, end + 1]]) {
    let clock = a, n = 0;
    const desk = createDesk({ traders: asTraders(list), now: () => clock }), last = new Map();
    const price = () => { const map = {}; for (const k of desk.held()) if (last.has(k)) map[k] = last.get(k); desk.prices(map, clock); };
    let due = a;
    for (const e of tape) {
      if (e.t < a || e.t > b + 2 * DAY) continue;
      while (e.t >= due) { clock = due; price(); due += 60_000 * 5; if (++n % 40 === 0) yield; }
      clock = e.t;
      if (e.alert) { if (e.t < b) desk.alert(e.alert); } else if (e.price > 0) last.set(e.token, e.price); else last.delete(e.token);
    }
    price();
    halves.push(results(desk.snapshot().traders));
  }
  return { halves, days: (end - calls[0].t) / DAY };
}

const same = (a, b) => a.style === b.style && JSON.stringify(rules(a)) === JSON.stringify(rules(b));
const rules = (c) => ({ ...(STYLES[c.style] || PLAYS[c.style]), ...c.tweak });

function describe(c, venue) {
  const base = TRADERS.find((t) => t.style === c.style), r = rules(c);
  if (venue === 'hl') {
    const what = { breakout: 'Buys new 24h highs, shorts new lows.', fade: 'Bets against moves that went too far, too fast.', max: `Follows fast moves, out at ${(r.take * 100).toFixed(0)}%.`, pair: `Long the strongest coin, short the weakest. Checks every ${r.every / 3600_000}h.` }[c.style];
    return { role: base.role === 'The Maxer' ? 'The Chaser' : base.role, bio: `Hyperliquid, ${r.lev}x. ${what}${r.stop ? ` Stop at ${(r.stop * 100).toFixed(1)}%.` : ''}` };
  }
  const half = r.usd ? r.usd < STYLES[c.style].usd : r.size < STYLES[c.style].size;
  return { role: base.role, bio: `${base.bio}${half ? ' Half-size bets.' : ''}${c.tweak.stop ? ` Sells if a coin drops ${Math.round((1 - c.tweak.stop) * 100)}%.` : ''}` };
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
