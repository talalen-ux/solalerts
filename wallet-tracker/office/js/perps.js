// The Hyperliquid pit: four PAPER traders on leveraged perpetuals. Pretend money, real prices, real funding rates.
// Pure logic (no DOM, three.js or Node imports): the server runs it live, the browser runs it for the replay.
// It only ever reads public prices: there is no wallet, key or order code here.
import { BUST, savedSeat, seat, seatView, takeSeat } from './seats.js';
export const BAR = 5 * 60_000;
const HOUR = 3600_000, HOUR_BARS = 12, DAY_BARS = 288;
export const FEE = 0.00045;     // Hyperliquid's base taker fee, on the full position size, each way
export const SLIP = 0.0002;     // what a market order gives up, each way
const KEEP_BARS = DAY_BARS + 2, KEEP_RECENT = 8;

/** max: Hyperliquid's own leverage limit for the coin (Dec 2026). It also sets when a position is liquidated. */
export const COINS = { BTC: { max: 40 }, ETH: { max: 25 }, SOL: { max: 20 }, HYPE: { max: 10 } };
export const COIN_LIST = Object.keys(COINS);

const pos = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const cents = (n) => Math.round(n * 100) / 100;
const copy = (o) => JSON.parse(JSON.stringify(o));
const change = (bars, n) => bars[bars.length - 1].c / bars[bars.length - 1 - n].c - 1;

/**
 * How each one trades. lev is capped by the coin's own limit. size: share of the account put up as margin.
 *  enter(bars): 1 long, -1 short, 0 nothing, judged on closed 5-minute bars only
 *  stop / take / trail: price moves as a share of the entry price (of the best price for trail) · hold: time stop
 *  leave(bars, p): a reason to close, or nothing · rest: wait this long before trading the same coin again
 */
export const PLAYS = {
  breakout: {
    lev: 5, size: 0.2, stop: 0.02, trail: 0.03, hold: 72 * HOUR, rest: HOUR,
    enter(b) {
      if (b.length < DAY_BARS + 1) return 0;
      const now = b[b.length - 1].c, day = b.slice(-DAY_BARS - 1, -1);
      return now > Math.max(...day.map((x) => x.h)) ? 1 : now < Math.min(...day.map((x) => x.l)) ? -1 : 0;
    },
    why: { 1: 'New 24h high', [-1]: 'New 24h low' },
  },
  fade: {
    lev: 10, size: 0.12, stop: 0.015, hold: 6 * HOUR, rest: HOUR,
    enter(b) { const z = stretch(b); return z > 2.5 ? -1 : z < -2.5 ? 1 : 0; },
    leave: (b, p) => (stretch(b) * p.side >= 0 ? 'Back to normal' : null),
    why: { 1: 'Dropped too fast', [-1]: 'Rose too fast' },
  },
  // Everything the exchange allows and no stop: right quickly, or liquidated.
  max: {
    lev: 40, size: 0.1, take: 0.02, hold: 12 * HOUR, rest: 2 * HOUR, most: 2,
    enter(b) { if (b.length <= HOUR_BARS) return 0; const m = change(b, HOUR_BARS); return m > 0.01 ? 1 : m < -0.01 ? -1 : 0; },
    why: { 1: 'Up 1% in an hour', [-1]: 'Down 1% in an hour' },
  },
  // Long the day's strongest coin and short its weakest, so the whole market moving matters less.
  pair: { lev: 3, size: 0.3, every: 8 * HOUR, hold: 72 * HOUR, why: { 1: 'Strongest today', [-1]: 'Weakest today' } },
};

/** How many standard deviations the price is from its 4-hour average. */
function stretch(b) {
  if (b.length < 48) return 0;
  const c = b.slice(-48).map((x) => x.c), mean = c.reduce((a, x) => a + x, 0) / 48;
  const sd = Math.sqrt(c.reduce((a, x) => a + (x - mean) ** 2, 0) / 48);
  return sd > 0 ? (c[47] - mean) / sd : 0;
}

/** Isolated margin: the price at which the exchange closes the position (maintenance is half the margin at max leverage). */
export function liquidation(entry, side, lev, max) {
  const keep = 1 / (2 * max);
  return entry * (1 - (side * (1 / lev - keep)) / (1 - side * keep));
}

const okPosition = (p) => p && COINS[p.token] && Math.abs(p.side) === 1 && ['entry', 'mark', 'best', 'liq', 'cost', 'qty', 'lev', 'at'].every((k) => pos(p[k])) && finite(p.funding);

export function createPerps({ traders, saved = null, cash = 10_000 }) {
  const old = saved && typeof saved === 'object' ? saved : {};
  const start = pos(old.start) || cash;
  const bars = new Map(COIN_LIST.map((c) => [c, []]));       // closed bars, oldest first: refilled after a restart, never saved
  const done = Object.fromEntries(COIN_LIST.map((c) => [c, pos(old.done?.[c]) || 0]));   // last bar traded on
  const paid = Object.fromEntries(COIN_LIST.map((c) => [c, pos(old.paid?.[c]) || 0]));   // last funding hour charged
  const books = traders.map((t) => {
    const s = Array.isArray(old.traders) ? old.traders.find((o) => o?.id === t.id) : null;
    const ok = s && finite(s.cash) && s.cash >= 0;
    return {
      ...seat(t, s, (k) => Object.hasOwn(PLAYS, k)), cash: ok ? s.cash : start, wins: (ok && pos(s.wins)) || 0, losses: (ok && pos(s.losses)) || 0,
      liquidated: (ok && pos(s.liquidated)) || 0, rested: (ok && s.rested) || {}, turned: (ok && pos(s.turned)) || 0,
      open: ok && Array.isArray(s.open) ? copy(s.open.filter(okPosition)) : [], recent: ok && Array.isArray(s.recent) ? copy(s.recent).slice(0, KEEP_RECENT) : [],
    };
  });
  const setPlay = (b) => { b.play = { ...PLAYS[b.t.style], ...b.t.tweak }; };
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
    const cost = Math.min(equity(b) * play.size, b.cash / (1 + lev * FEE));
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
    b.rested[p.token] = at;
    if (wiped) b.liquidated++;
    if (pnl > 0) b.wins++; else b.losses++;
    record(b, { type: 'sell', perp: true, side: p.side, lev: p.lev, traderId: b.t.id, token: p.token, symbol: p.token, usd: cents(back), x: Math.round((back / p.cost) * 1000) / 1000, pnl: cents(pnl), wiped, reason, at });
  }

  /** One closed bar for one position. When a bar holds both a loss and a win level, the loss is taken to have come first. */
  function manage(b, p, bar, list, at) {
    const { play } = b, s = p.side, worst = s > 0 ? bar.l : bar.h, top = s > 0 ? bar.h : bar.l;
    const past = (price, level) => (s > 0 ? price <= level : price >= level);
    let stop = play.stop ? p.entry * (1 - s * play.stop) : null, why = 'Stop loss';
    if (play.trail) {
      const t = p.best * (1 - s * play.trail);
      if (stop == null || (t - stop) * s > 0) { stop = t; if ((t - p.entry) * s > 0) why = 'Fell back from the best price'; }
    }
    const liqFirst = stop == null || (p.liq - stop) * s >= 0;
    if (past(bar.o, p.liq) || (liqFirst && past(worst, p.liq))) return close(b, p, p.liq, 'Liquidated', at, true);
    // A bar that opens beyond the stop fills there, not at the stop.
    if (stop != null && past(worst, stop)) return close(b, p, past(bar.o, stop) ? bar.o : stop, why, at);
    if (play.take && !past(top, p.entry * (1 + s * play.take))) return close(b, p, p.entry * (1 + s * play.take), `Price moved ${play.take * 100}% its way`, at);
    p.mark = bar.c;
    if ((top - p.best) * s > 0) p.best = top;
    const reason = at - p.at >= play.hold ? 'Time is up' : play.leave?.(list, p);
    if (reason) close(b, p, bar.c, reason, at);
  }

  function rebalance(b, at) {
    if (Math.floor(at / b.play.every) <= Math.floor(b.turned / b.play.every)) return;
    const list = COIN_LIST.filter((c) => bars.get(c).length > DAY_BARS && bars.get(c).at(-1).t + BAR === at).map((c) => [c, change(bars.get(c), DAY_BARS)]).sort((x, y) => y[1] - x[1]);
    if (list.length < COIN_LIST.length) return;   // compare only when every coin has its full day
    b.turned = at;
    const want = new Map([[list[0][0], 1], [list.at(-1)[0], -1]]);
    for (const p of [...b.open]) if (want.get(p.token) !== p.side) close(b, p, p.mark, 'Switching sides', at);
    for (const [coin, side] of want) if (!b.open.some((p) => p.token === coin)) open(b, coin, side, bars.get(coin).at(-1).c, at);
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

  return {
    /**
     * Closed 5-minute bars of all coins, { BTC: [{ t, o, h, l, c }] }, t = open time. Bars already seen are skipped.
     * from: on bars that closed before this moment open positions are managed, but nobody opens on the past.
     */
    bars(map, { from = 0 } = {}) {
      const next = [];
      for (const coin of COIN_LIST) {
        let last = bars.get(coin).at(-1)?.t ?? 0;
        for (const x of map?.[coin] || []) if (x.t > last && ['o', 'h', 'l', 'c'].every((k) => pos(x[k]))) { next.push([coin, x]); last = x.t; }
      }
      next.sort((x, y) => x[1].t - y[1].t || COIN_LIST.indexOf(x[0]) - COIN_LIST.indexOf(y[0]));
      for (let i = 0; i < next.length;) {
        const t = next[i][1].t, at = t + BAR, fresh = [];
        for (; i < next.length && next[i][1].t === t; i++) {
          const [coin, x] = next[i], list = bars.get(coin);
          list.push(x); if (list.length > KEEP_BARS) list.shift();
          if (t > done[coin]) { done[coin] = t; fresh.push([coin, x, list]); }
        }
        for (const b of books) {
          if (b.out) continue;
          for (const [coin, x, list] of fresh) {
            const p = b.open.find((o) => o.token === coin);
            if (p) { manage(b, p, x, list, at); continue; }
            if (at <= from || !b.play.enter || b.open.length >= (b.play.most || COIN_LIST.length) || at - (b.rested[coin] || 0) < b.play.rest) continue;
            const side = b.play.enter(list);
            if (side) open(b, coin, side, x.c, at);
          }
          if (b.play.every && fresh.length && at > from) rebalance(b, at);
          checkBroke(b, at);
        }
      }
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
    lastBar: (coin) => bars.get(coin)?.at(-1)?.t ?? 0,
    lastDone: () => Math.max(...Object.values(done)),
    serialize: () => copy({ v: 1, start, done, paid, traders: books.map((b) => ({ id: b.t.id, cash: b.cash, wins: b.wins, losses: b.losses, liquidated: b.liquidated, rested: b.rested, turned: b.turned, open: b.open, recent: b.recent, ...savedSeat(b) })) }),
    /** Traders who are out of money and wait for a replacement. */
    broke: () => books.filter((b) => b.out).map((b) => ({ ...b.t, gen: b.gen, since: b.since, out: b.out })),
    /** The replacement takes the desk. gen guards against replacing the same trader twice. */
    replace(id, gen, hire, at) {
      const i = books.findIndex((b) => b.t.id === id), b = books[i];
      if (!b?.out || b.gen !== gen || !PLAYS[hire.style]) return false;
      takeSeat(b, traders[i], hire, at);
      b.cash = start; b.liquidated = 0; b.rested = {}; b.turned = 0; setPlay(b);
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
