// The Hyperliquid pit: four PAPER traders on leveraged perpetuals. Pretend money, real prices, real funding rates.
// Pure logic (no DOM, three.js or Node imports): the server runs it live, the browser runs it for the replay.
// It only ever reads public prices: there is no wallet, key or order code here.
import { BUST, learnt, savedSeat, seat, seatView, takeSeat } from './seats.js';
export const BAR = 5 * 60_000;
export const SLOW = 4 * 3600_000;   // the traders decide on 4-hour bars; losses are checked on 5-minute ones
export const FEE = 0.00045;     // Hyperliquid's base taker fee, on the full position size, each way
export const SLIP = 0.0002;     // what a market order gives up, each way
const KEEP_BARS = 2, KEEP_SLOW = 420, KEEP_RECENT = 8, KEEP_LEVELS = 12;
const VOL_BARS = 180;           // a month of 4-hour bars

/** max: Hyperliquid's own leverage limit for the coin (Dec 2026). It also sets when a position is liquidated. */
export const COINS = { BTC: { max: 40 }, ETH: { max: 25 }, SOL: { max: 20 }, HYPE: { max: 10 } };
export const COIN_LIST = Object.keys(COINS);

const pos = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const cents = (n) => Math.round(n * 100) / 100;
const copy = (o) => JSON.parse(JSON.stringify(o));
/**
 * How each one trades. Nobody relies on a single rule: each trader is a panel of rules that all vote on every coin
 * after each closed 4-hour bar, from -1 (short) to 1 (long). `w` is how much say each rule has; training moves it.
 *  lev: leverage, capped by the coin's own limit · risk: yearly swing aimed for per coin, so a wild coin gets a smaller
 *  position · enter: the vote needed to open; it closes when the vote turns against it · stop: optional, share of entry
 */
const clip = (x) => Math.max(-1, Math.min(1, x));
const DAY_BARS = 6;
export const PLAYS = {
  // Fast average against slow average, over five speeds.
  trend: {
    lev: 3, risk: 0.3, enter: 0.2, rules: [[12, 60], [30, 120], [60, 180], [60, 300], [120, 300]],
    vote: (s, [fast, slow]) => (s.n < slow ? 0 : s.ema(fast) > s.ema(slow) ? 1 : -1),
    why: { 1: 'Trend is up', [-1]: 'Trend is down', 0: 'The trend turned' },
  },
  // How far the price has come in 1 to 9 weeks, for how wild the coin is.
  momentum: {
    lev: 3, risk: 0.4, enter: 0.4, rules: [7, 14, 21, 30, 60],
    vote: (s, days) => { const k = days * DAY_BARS; return s.c.length <= k || !s.vol ? 0 : clip(1.5 * (s.c.at(-1) / s.c.at(-1 - k) - 1) / (s.vol * Math.sqrt(k / 2190))); },
    why: { 1: 'Strong move up', [-1]: 'Strong move down', 0: 'The move faded' },
  },
  // Where the price sits between the highest high and lowest low of 5 to 60 days.
  breakout: {
    lev: 3, risk: 0.4, enter: 0.6, rules: [5, 10, 20, 30, 60],
    vote: (s, days) => { const k = days * DAY_BARS; if (s.c.length <= k) return 0; const hi = s.high(k), lo = s.low(k); return clip((2 * s.c.at(-1) - hi - lo) / (hi - lo)); },
    why: { 1: 'Near the top of its range', [-1]: 'Near the bottom of its range', 0: 'Back inside the range' },
  },
  // Long the strongest coin and short the weakest, so the whole market moving matters less.
  pair: {
    lev: 2, risk: 0.4, rules: [3, 7, 14, 30], every: 18,
    /** Each rule ranks the coins; the ranks are added up. */
    pick(all, w) {
      const sum = new Map();
      this.rules.forEach((days, i) => {
        const k = days * DAY_BARS, list = all.filter(([, s]) => s.c.length > k).map(([coin, s]) => [coin, s.c.at(-1) / s.c.at(-1 - k)]).sort((a, b) => a[1] - b[1]);
        list.forEach(([coin], r) => sum.set(coin, (sum.get(coin) || 0) + w[i] * r));
      });
      const list = [...sum].sort((a, b) => b[1] - a[1]);
      return list.length > 1 ? { [list[0][0]]: 1, [list.at(-1)[0]]: -1 } : {};
    },
    why: { 1: 'Strongest coin', [-1]: 'Weakest coin', 0: 'No longer at the top or bottom' },
  },
};
/** Equal say unless trained; always adds up to 1. */
export function weights(play) {
  const n = play.rules?.length || 0, w = Array.isArray(play.w) && play.w.length === n && play.w.every((x) => finite(x) && x >= 0) ? play.w : new Array(n).fill(1), sum = w.reduce((a, b) => a + b, 0);
  return sum > 0 ? w.map((x) => x / sum) : new Array(n).fill(1 / n);
}

/** One coin's closed 4-hour bars with the running numbers the plays need. */
function series() {
  const s = { t: 0, n: 0, c: [], h: [], l: [], vol: 0 }, emas = new Map();
  const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  s.push = (x) => {
    s.t = x.t + SLOW; s.n++;
    for (const k of ['c', 'h', 'l']) { s[k].push(x[k]); if (s[k].length > KEEP_SLOW) s[k].shift(); }
    for (const [k, e] of emas) emas.set(k, e + (2 / (k + 1)) * (x.c - e));
    const m = Math.min(VOL_BARS, s.c.length - 1), r = [];
    for (let i = s.c.length - m; i < s.c.length; i++) r.push(s.c[i] / s.c[i - 1] - 1);
    const a = m ? mean(r) : 0;
    s.vol = m >= 30 ? Math.max(0.1, Math.sqrt(r.reduce((x, y) => x + (y - a) ** 2, 0) / m) * Math.sqrt(2190)) : 0;   // per year
  };
  /** Highest high and lowest low of the k bars before the last one. */
  s.high = (k) => Math.max(...s.h.slice(-k - 1, -1));
  s.low = (k) => Math.min(...s.l.slice(-k - 1, -1));
  s.ema = (k) => {
    if (!emas.has(k)) emas.set(k, s.c.reduce((e, c) => e + (2 / (k + 1)) * (c - e), s.c[0]));
    return emas.get(k);
  };
  /** Standard deviations away from the average of the last k closes. */
  s.stretch = (k) => {
    const c = s.c.slice(-k), a = mean(c), sd = Math.sqrt(c.reduce((x, y) => x + (y - a) ** 2, 0) / c.length);
    return c.length === k && sd > 0 ? (c.at(-1) - a) / sd : 0;
  };
  return s;
}

/** Isolated margin: the price at which the exchange closes the position (maintenance is half the margin at max leverage). */
export function liquidation(entry, side, lev, max) {
  const keep = 1 / (2 * max);
  return entry * (1 - (side * (1 / lev - keep)) / (1 - side * keep));
}

const okPosition = (p) => p && COINS[p.token] && Math.abs(p.side) === 1 && ['entry', 'mark', 'best', 'liq', 'cost', 'qty', 'lev', 'at'].every((k) => pos(p[k])) && finite(p.funding);

/** step: length of the bars given to bars(); a long test feeds it 4-hour ones. */
export function createPerps({ traders, saved = null, cash = 10_000, step = BAR, plays = PLAYS }) {
  const old = saved && typeof saved === 'object' ? saved : {};
  const start = pos(old.start) || cash;
  const bars = new Map(COIN_LIST.map((c) => [c, []]));       // closed bars, oldest first: refilled after a restart, never saved
  const slow = new Map(COIN_LIST.map((c) => [c, series()]));  // the same for 4-hour bars
  const decided = pos(old.decided) || 0;                    // last 4-hour close acted on before a restart
  let lastDecided = decided;
  const done = Object.fromEntries(COIN_LIST.map((c) => [c, pos(old.done?.[c]) || 0]));   // last bar traded on
  const paid = Object.fromEntries(COIN_LIST.map((c) => [c, pos(old.paid?.[c]) || 0]));   // last funding hour charged
  const books = traders.map((t) => {
    const s = Array.isArray(old.traders) ? old.traders.find((o) => o?.id === t.id) : null;
    const ok = s && finite(s.cash) && s.cash >= 0;
    return {
      ...seat(t, s, (k) => Object.hasOwn(plays, k)), cash: ok ? s.cash : start, wins: (ok && pos(s.wins)) || 0, losses: (ok && pos(s.losses)) || 0,
      liquidated: (ok && pos(s.liquidated)) || 0, 
      open: ok && Array.isArray(s.open) ? copy(s.open.filter(okPosition)) : [], recent: ok && Array.isArray(s.recent) ? copy(s.recent).slice(0, KEEP_RECENT) : [],
    };
  });
  const setPlay = (b) => { b.play = { ...plays[b.t.style], ...b.t.tweak }; };
  books.forEach(setPlay);
  const listeners = new Set();
  const tell = (e) => { for (const fn of listeners) { try { fn({ ...e }); } catch { /* a broken listener must not stop the pit */ } } };

  const gain = (p, price = p.mark) => p.side * p.qty * (price - p.entry);
  const worth = (p) => Math.max(0, p.cost + gain(p) + p.funding);   // isolated: a position can lose its margin, never more
  const equity = (b) => b.open.reduce((sum, p) => sum + worth(p), b.cash);

  function record(b, e) {
    b.recent.unshift(e); b.recent.length = Math.min(b.recent.length, KEEP_RECENT);
    tell({ ...e, gen: b.gen });
  }

  /** Down to the last 10%: everything is closed and the desk waits for a replacement. */
  function checkBroke(b, at) {
    if (b.out || equity(b) > start * BUST) return;
    for (const p of [...b.open]) close(b, p, p.mark, 'Out of money', at);
    b.out = at;
    tell({ type: 'broke', traderId: b.t.id, gen: b.gen, name: b.t.name, at });
  }

  function open(b, coin, side, price, at) {
    const { play } = b, max = COINS[coin].max, lev = Math.min(play.lev, max);
    // Four coins share the account: half of (risk / how wild the coin is), at most the whole account per coin.
    const vol = slow.get(coin).vol, size0 = play.size ? equity(b) * play.size * lev : vol ? equity(b) * Math.min(play.risk / vol, 2) / 2 : 0;
    const cost = Math.min(size0 / lev, b.cash / (1 + lev * FEE));
    if (cost < 25) return;
    const entry = price * (1 + side * SLIP), size = cost * lev, fee = size * FEE;
    b.cash -= cost + fee;
    b.open.push({ token: coin, side, lev, at, entry, mark: price, best: price, cost, qty: size / entry, fee, funding: 0, liq: liquidation(entry, side, lev, max) });
    b.since ||= at;
    record(b, { type: 'buy', perp: true, side, lev, traderId: b.t.id, token: coin, symbol: coin, usd: cents(cost), reason: play.why[side], at });
  }

  function close(b, p, price, reason, at, wiped = false) {
    const fill = price * (1 - p.side * SLIP), fee = wiped ? 0 : p.qty * fill * FEE;
    const back = wiped ? 0 : Math.max(0, p.cost + gain(p, fill) + p.funding - fee), pnl = back - p.cost - p.fee;
    b.cash += back;
    b.open.splice(b.open.indexOf(p), 1);
    if (wiped) b.liquidated++;
    if (pnl > 0) b.wins++; else b.losses++;
    record(b, { type: 'sell', perp: true, side: p.side, lev: p.lev, traderId: b.t.id, token: p.token, symbol: p.token, usd: cents(back), x: Math.round((back / p.cost) * 1000) / 1000, pnl: cents(pnl), wiped, reason, at });
  }

  /** One closed bar for one position. When a bar holds both a loss and a win level, the loss is taken to have come first. */
  function manage(b, p, bar, at) {
    const { play } = b, s = p.side, worst = s > 0 ? bar.l : bar.h, top = s > 0 ? bar.h : bar.l;
    const past = (price, level) => (s > 0 ? price <= level : price >= level);
    const stop = play.stop ? p.entry * (1 - s * play.stop) : null;
    const liqFirst = stop == null || (p.liq - stop) * s >= 0;
    if (past(bar.o, p.liq) || (liqFirst && past(worst, p.liq))) return close(b, p, p.liq, 'Liquidated', at, true);
    // A bar that opens beyond the stop fills there, not at the stop.
    if (stop != null && past(worst, stop)) return close(b, p, past(bar.o, stop) ? bar.o : stop, 'Stop loss', at);
    if (play.take && !past(top, p.entry * (1 + s * play.take))) return close(b, p, p.entry * (1 + s * play.take), `Price moved ${play.take * 100}% its way`, at);
    p.mark = bar.c;
    if ((top - p.best) * s > 0) p.best = top;
  }

  function sideOf(play, s, cur) {
    if (play.side) return play.side(s, cur);
    const w = weights(play), v = play.rules.reduce((sum, rule, i) => sum + w[i] * play.vote(s, rule), 0);
    return v >= play.enter ? 1 : v <= -play.enter ? -1 : v * cur > 0 ? cur : 0;
  }

  /** After a closed 4-hour bar: hold what the play wants. */
  function decide(b, at, fresh) {
    const { play } = b;
    let want = null;
    if (play.pick) {
      if (Math.floor(at / SLOW) % play.every && b.open.length) return;
      want = play.pick([...slow].filter(([, s]) => s.t === at), weights(play));
    }
    for (const coin of fresh) {
      const s = slow.get(coin), p = b.open.find((o) => o.token === coin), cur = p?.side || 0;
      const side = want ? want[coin] || 0 : sideOf(play, s, cur);
      if (side === cur) continue;
      const last = bars.get(coin).at(-1), price = last && last.t + step > at ? last.c : s.c.at(-1), when = Math.max(at, last ? last.t + step : 0);
      if (p) close(b, p, price, play.why[side], when);
      if (side) open(b, coin, side, price, when);
    }
  }

  const view = (b) => {
    const eq = equity(b), pnl = eq - start, { id, name, role, style, bio } = b.t;
    return {
      id, name, role, style, bio, ...seatView(b), venue: 'hl', liquidated: b.liquidated,
      cash: cents(b.cash), equity: cents(eq), pnl: cents(pnl), pnlPct: cents((pnl / start) * 100), wins: b.wins, losses: b.losses, rank: 0,
      mood: pnl > start * 0.005 ? 'up' : pnl < -start * 0.005 ? 'down' : 'flat',
      open: b.open.map((p) => ({ perp: true, token: p.token, symbol: p.token, side: p.side, lev: p.lev, entry: p.entry, liq: p.liq, cost: cents(p.cost), value: cents(worth(p)), x: Math.round((worth(p) / p.cost) * 1000) / 1000, at: p.at })),
      recent: copy(b.recent), lastEvent: b.recent[0] ? { ...b.recent[0] } : null,
    };
  };

  /** Hands out valid, unseen bars in time order, all coins of one moment together. */
  function each(map, last, fn, len) {
    const next = [];
    for (const coin of COIN_LIST) {
      let seen = last(coin);
      for (const x of map?.[coin] || []) if (x.t > seen && ['o', 'h', 'l', 'c'].every((k) => pos(x[k]))) { next.push([coin, x]); seen = x.t; }
    }
    next.sort((x, y) => x[1].t - y[1].t);
    for (let i = 0; i < next.length;) {
      const { t } = next[i][1], group = [];
      while (i < next.length && next[i][1].t === t) group.push(next[i++]);
      fn(t + len, group);
    }
  }

  return {
    /** Closed 5-minute bars, { BTC: [{ t, o, h, l, c }] }, t = open time: stops and liquidations. Bars already seen are skipped. */
    bars(map) {
      each(map, (c) => bars.get(c).at(-1)?.t ?? 0, (at, group) => {
        for (const [coin, x] of group) {
          const list = bars.get(coin);
          list.push(x); if (list.length > KEEP_BARS) list.shift();
          if (x.t <= done[coin]) continue;
          done[coin] = x.t;
          for (const b of books) { const p = b.open.find((o) => o.token === coin); if (p && p.at < at) manage(b, p, x, at); }
        }
        for (const b of books) checkBroke(b, at);
      }, step);
    },
    /** Closed 4-hour bars: the decisions. Nobody opens on a bar that closed before `from`, or twice on the same one. */
    slow(map, { from = 0 } = {}) {
      each(map, (c) => slow.get(c).t - SLOW, (at, group) => {
        for (const [coin, x] of group) slow.get(coin).push(x);
        if (at <= decided || at < from) return;
        lastDecided = at;
        for (const b of books) if (!b.out) decide(b, at, group.map(([c]) => c));
      }, SLOW);
    },
    /** Prices between bars. They move the shown value only; stops and liquidations are judged on the full bar. */
    marks(map) {
      for (const b of books) for (const p of b.open) { const x = pos(map?.[p.token]); if (x && Math.abs(x / p.mark - 1) < 0.2) p.mark = x; }
    },
    /** Hourly funding: longs pay shorts when the rate is positive. */
    funding(coin, rate, t) {
      if (!COINS[coin] || !finite(rate) || Math.abs(rate) > 0.04 || t <= paid[coin]) return;
      paid[coin] = t;
      for (const b of books) for (const p of b.open) if (p.token === coin && p.at < t) p.funding -= p.side * p.qty * p.mark * rate;
    },
    traders: () => books.map(view),
    lastSlow: (coin) => slow.get(coin)?.t ?? 0,
    lastBar: (coin) => bars.get(coin)?.at(-1)?.t ?? 0,
    lastDone: () => Math.max(...Object.values(done)),
    serialize: () => copy({ v: 2, start, done, paid, decided: lastDecided, traders: books.map((b) => ({ id: b.t.id, cash: b.cash, wins: b.wins, losses: b.losses, liquidated: b.liquidated, open: b.open, recent: b.recent, ...savedSeat(b) })) }),
    /** Traders who are out of money and wait for a replacement. */
    broke: () => books.filter((b) => b.out).map((b) => ({ ...b.t, gen: b.gen, since: b.since, out: b.out })),
    /** Training: new settings for the same rules. The account and open trades stay as they are. */
    learn(id, gen, lesson, at) {
      const b = books.find((x) => x.t.id === id);
      if (!b || b.out || b.gen !== gen) return false;
      if (!learnt(b, lesson, equity(b), at)) return false;
      setPlay(b);
      tell({ type: 'learn', traderId: id, gen, name: b.t.name, level: b.skill.level, at });
      return true;
    },
    seats: () => books.map((b) => ({ ...b.t, gen: b.gen, level: b.skill.level })),
    /** The replacement takes the desk. gen guards against replacing the same trader twice. */
    replace(id, gen, hire, at) {
      const i = books.findIndex((b) => b.t.id === id), b = books[i];
      if (!b?.out || b.gen !== gen || !plays[hire.style]) return false;
      takeSeat(b, traders[i], hire, at);
      b.cash = start; b.liquidated = 0; setPlay(b);
      tell({ type: 'hire', traderId: id, gen: b.gen, name: b.t.name, old: b.past[0].name, at });
      return true;
    },

    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}

/** Ranks two groups of traders as one floor. */
export function rankAll(traders) {
  [...traders].sort((a, b) => b.equity - a.equity).forEach((t, i) => { t.rank = i + 1; });
  return traders;
}
