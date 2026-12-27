// The trading desk: eight PAPER traders reacting to real alerts. Pretend money only.
// Pure logic (no DOM, three.js or Node imports): the server runs it live, the browser runs it for the replay.
import { BUST, learnt, savedSeat, seat, seatView, takeSeat } from './seats.js';
const MIN = 60_000;
const HOUR = 60 * MIN;
export const FEE = 0.015; // charged on every fill, each way
export const MAX_OPEN = 12;
export const MAX_HOLD = 48 * HOUR;
export const DEAD_AFTER = 3 * HOUR; // no price for this long: shown as dead, still at its last price
export const WRITE_OFF_AFTER = 6 * HOUR; // still none: closed for nothing
const MIN_BUY = 25; // smaller tickets are skipped
const MCAP_SHARE = 0.05; // nobody could buy more of a tiny coin than this at the alert price
const UNKNOWN_MCAP_MAX = 500;
const JUMP_UP = 3, JUMP_DOWN = 0.2; // a move this big in one sample must be confirmed by the next one
const KEEP_ALERTS = 12, KEEP_RECENT = 8;

/**
 * How each style trades. Multiples are price / entry price.
 *  size: share of equity per buy (or usd: a fixed ticket) · want(alert): entry filter
 *  steps: take-profits in order, { x, part } sells that part of the ORIGINAL position ('cost' = just enough
 *         to get the money back, 'rest' = everything left)
 *  stop: sell everything at or below this multiple · stopAfter: the stop once the first step filled (null = none)
 *  minMcap, maxMcap: leave smaller or bigger coins alone · goal: stretches every target (2 turns 3x into 5x)
 *  trail: after the last step, sell when the price falls to this share of its high · hold: time stop
 */
export const STYLES = {
  scalp: { size: 0.08, want: () => true, steps: [{ x: 1.5, part: 'rest' }], stop: 0.75, hold: 4 * HOUR },
  patient: { size: 0.05, want: () => true, steps: [{ x: 5, part: 'rest' }], stop: null, hold: MAX_HOLD },
  degen: { size: 0.12, want: () => true, maxMcap: 20_000, steps: [{ x: 3, part: 1 / 2 }, { x: 10, part: 'rest' }], stop: 0.4, stopAfter: 1, hold: 24 * HOUR },
  cluster: { size: 0.08, want: (a) => a.people >= 2, steps: [{ x: 2, part: 1 / 2 }, { x: 4, part: 'rest' }], stop: 0.6, stopAfter: 1, hold: 24 * HOUR },
  safe: { size: 0.03, want: (a) => a.mcap != null && a.mcap >= 30_000, steps: [{ x: 1.4, part: 'rest' }], stop: 0.85, hold: 12 * HOUR },
  ladder: { size: 0.07, want: () => true, steps: [{ x: 2, part: 1 / 3 }, { x: 4, part: 1 / 3 }], stop: 0.5, stopAfter: 1, trail: 0.5, hold: MAX_HOLD },
  moon: { size: 0.06, want: () => true, steps: [{ x: 3, part: 'cost' }, { x: 20, part: 'rest' }], stop: 0.4, stopAfter: null, hold: MAX_HOLD },
  // Same ticket every time. Adds on a repeat alert, and sells its oldest coin when it needs the room.
  every: { usd: 250, want: () => true, add: true, rotate: true, steps: [{ x: 2, part: 'rest' }], stop: 0.5, hold: 24 * HOUR },
};

const pos = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : null);
const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const cents = (n) => Math.round(n * 100) / 100;
const mult = (n) => Math.round(n * 1000) / 1000;
const text = (s, max) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g, '').trim().slice(0, max);
const copy = (o) => JSON.parse(JSON.stringify(o));

/** Only these fields ever get in, so nothing private can ride along on an alert. */
function cleanAlert(a, at) {
  const token = text(a?.token, 64);
  if (!token) return null;
  return {
    id: text(a.id, 40) || `${token}:${at}`,
    token,
    symbol: text(a.symbol, 20) || token.slice(0, 6),
    chain: 'solana',
    at,
    price: pos(a.price),
    mcap: pos(a.mcap),
    who: /^Smart wallet \d{1,6}$/.test(a.who) ? a.who : 'Smart wallet',
    people: Math.max(1, Math.floor(pos(a.people) || 1)),
    link: /^https:\/\/[^\s"'<>]+$/.test(a.link) ? a.link.slice(0, 300) : null,
  };
}

const okPosition = (p) => p && typeof p.token === 'string' && ['qty', 'qty0', 'entry', 'mark', 'last', 'peak', 'cost'].every((k) => pos(p[k])) && finite(p.at) && finite(p.step) && finite(p.realized);

export function createDesk({ traders, saved = null, now = Date.now, cash = 10_000 }) {
  const old = saved && typeof saved === 'object' ? saved : {};
  const start = pos(old.start) || cash;
  const alerts = Array.isArray(old.alerts) ? copy(old.alerts).slice(0, KEEP_ALERTS) : [];
  const stats = { alerts: pos(old.stats?.alerts) || 0, trades: pos(old.stats?.trades) || 0 };
  const books = traders.map((t) => {
    const s = Array.isArray(old.traders) ? old.traders.find((o) => o?.id === t.id) : null;
    const ok = s && finite(s.cash) && s.cash >= 0;
    return {
      ...seat(t, s, (k) => Object.hasOwn(STYLES, k)),
      cash: ok ? s.cash : start,
      wins: (ok && pos(s.wins)) || 0,
      losses: (ok && pos(s.losses)) || 0,
      open: ok && Array.isArray(s.open) ? copy(s.open.filter(okPosition)) : [],
      recent: ok && Array.isArray(s.recent) ? copy(s.recent).slice(0, KEEP_RECENT) : [],
    };
  });
  const setStyle = (b) => {
    const s = b.style = { ...(STYLES[b.t.style] || STYLES.every), ...b.t.tweak };
    if (s.goal) s.steps = s.steps.map((o) => ({ ...o, x: mult(1 + (o.x - 1) * s.goal) }));
  };
  books.forEach(setStyle);
  const listeners = new Set();
  const tell = (e) => { for (const fn of listeners) { try { fn({ ...e }); } catch { /* a broken listener must not stop the desk */ } } };

  const equity = (b) => b.open.reduce((sum, p) => sum + p.qty * p.mark, b.cash);

  function record(b, e) {
    stats.trades++;
    b.recent.unshift(e);
    b.recent.length = Math.min(b.recent.length, KEEP_RECENT);
    tell({ ...e, gen: b.gen });
  }

  /** Down to the last 10%: everything is sold and the desk waits for a replacement. */
  function checkBroke(b, at) {
    if (b.out || equity(b) > start * BUST) return;
    for (const p of [...b.open]) sell(b, p, p.qty, p.missSince ? 0 : p.mark, 'Out of money', at);
    b.out = at;
    tell({ type: 'broke', traderId: b.t.id, gen: b.gen, name: b.t.name, at });
  }

  function buy(b, a) {
    const { style } = b;
    let p = b.open.find((o) => o.token === a.token);
    if (b.out || !style.want(a) || (style.minMcap && !(a.mcap >= style.minMcap)) || (style.maxMcap && !(a.mcap > 0 && a.mcap < style.maxMcap)) || (p && !style.add)) return;
    if (p) {
      sample(p, a.price);
      if (p.pend) return; // alert and market disagree wildly: don't add on a price in doubt
    }
    const budget = style.usd || Math.min(equity(b) * style.size, a.mcap ? a.mcap * MCAP_SHARE : UNKNOWN_MCAP_MAX);
    // The Machine makes room by selling its oldest coin that still has a price.
    while (style.rotate && ((!p && b.open.length >= MAX_OPEN) || b.cash < budget)) {
      const oldest = b.open.filter((o) => o !== p && !o.missSince && !o.pend).sort((x, y) => x.at - y.at)[0];
      if (!oldest) break;
      sell(b, oldest, oldest.qty, oldest.mark, 'Making room', a.at);
    }
    if (!p && b.open.length >= MAX_OPEN) return;
    const usd = style.usd ? (b.cash >= budget ? budget : 0) : Math.min(budget, b.cash);
    if (usd < MIN_BUY) return;
    const qty = (usd * (1 - FEE)) / a.price;
    b.cash -= usd;
    if (p) {
      p.entry = (p.entry * p.qty + a.price * qty) / (p.qty + qty);
      p.qty += qty;
      p.qty0 = p.qty;
      p.cost += usd;
      p.at = a.at;
      p.last = Math.min(p.last, p.mark);
    } else {
      p = { token: a.token, symbol: a.symbol, link: a.link, mcap: a.mcap, at: a.at, entry: a.price, mark: a.price, last: a.price, peak: a.price, pend: null, missSince: null, qty, qty0: qty, cost: usd, step: 0, realized: 0 };
      b.open.push(p);
    }
    b.since ||= a.at;
    record(b, { type: 'buy', traderId: b.t.id, token: a.token, symbol: a.symbol, usd: cents(usd), reason: a.people >= 2 ? `${a.people} smart wallets in` : 'Smart wallet alert', at: a.at });
  }

  function sell(b, p, qty, price, reason, at) {
    const all = qty >= p.qty * (1 - 1e-9);
    if (all) qty = p.qty;
    const usd = qty * price * (1 - FEE);
    const cost = all ? p.cost : p.cost * (qty / p.qty);
    b.cash += usd;
    p.qty -= qty;
    p.cost -= cost;
    p.realized += usd - cost;
    if (all) {
      b.open.splice(b.open.indexOf(p), 1);
      if (p.realized > 0) b.wins++;
      else b.losses++;
    }
    record(b, { type: 'sell', traderId: b.t.id, token: p.token, symbol: p.symbol, usd: cents(usd), x: mult(price / p.entry), pnl: cents(usd - cost), reason, at });
  }

  /** Take one price in. A jump too big to believe waits in `pend` until the next sample agrees. */
  function sample(p, price) {
    const r = price / p.mark;
    if (r <= JUMP_UP && r >= JUMP_DOWN) {
      p.last = p.mark;
      p.mark = price;
    } else if (p.pend && p.pend > p.mark === price > p.mark) {
      // Confirmed: use whichever of the two samples is the smaller move.
      p.last = p.mark = price > p.mark ? Math.min(p.pend, price) : Math.max(p.pend, price);
    } else {
      p.pend = price;
      return;
    }
    p.pend = null;
    p.peak = Math.max(p.peak, Math.min(p.mark, p.last)); // a high counts once two samples held it
  }

  function manage(b, p, price, at) {
    if (!price) {
      p.missSince ??= at;
      if (at - p.missSince >= WRITE_OFF_AFTER) sell(b, p, p.qty, 0, 'Price gone, written off', at);
      return;
    }
    p.missSince = null;
    sample(p, price);
    if (p.pend) return;
    const { style } = b;
    const held = Math.min(p.mark, p.last);
    while (p.step < style.steps.length && held >= p.entry * style.steps[p.step].x) {
      // Like a limit order: fills at the target, never at a better price.
      const { x, part } = style.steps[p.step++];
      const target = p.entry * x;
      const qty = part === 'rest' ? p.qty : part === 'cost' ? p.cost / (target * (1 - FEE)) : p.qty0 * part;
      sell(b, p, Math.min(qty, p.qty), target, part === 'cost' ? `Took the cost out at ${x}x` : `Hit ${x}x`, at);
      if (!b.open.includes(p)) return;
    }
    const x = p.mark / p.entry;
    const stop = p.step && style.stopAfter !== undefined ? style.stopAfter : style.stop;
    if (stop != null && x <= stop) sell(b, p, p.qty, p.mark, p.step ? 'Stop on the rest' : 'Stop loss', at);
    else if (style.trail && p.step >= style.steps.length && p.mark <= p.peak * style.trail) sell(b, p, p.qty, p.mark, 'Fell back from the top', at);
    else if (at - p.at >= Math.min(style.hold, MAX_HOLD)) sell(b, p, p.qty, p.mark, 'Time is up', at);
  }

  const view = (b) => {
    const eq = equity(b), pnl = eq - start;
    const { id, name, role, style, bio } = b.t;
    return {
      id, name, role, style, bio, ...seatView(b),
      cash: cents(b.cash), equity: cents(eq), pnl: cents(pnl), pnlPct: cents((pnl / start) * 100),
      wins: b.wins, losses: b.losses, rank: 0,
      mood: pnl > start * 0.005 ? 'up' : pnl < -start * 0.005 ? 'down' : 'flat',
      open: b.open.map((p) => ({ token: p.token, symbol: p.symbol, cost: cents(p.cost), value: cents(p.qty * p.mark), x: mult(p.mark / p.entry), at: p.at, mcap: p.mcap, link: p.link, dead: p.dead === true })),
      recent: copy(b.recent),
      lastEvent: b.recent[0] ? { ...b.recent[0] } : null,
    };
  };

  return {
    /** A new alert: every trader decides on the spot. Returns false for junk or a repeat of the same alert. */
    alert(raw) {
      const a = cleanAlert(raw, finite(raw?.at) ? raw.at : now());
      if (!a || alerts.some((o) => o.id === a.id)) return false;
      alerts.unshift(a);
      alerts.length = Math.min(alerts.length, KEEP_ALERTS);
      stats.alerts++;
      if (a.price) for (const b of books) buy(b, a);
      return true;
    },
    /** Current prices (object or Map, token -> USD). Call it only with a real answer: a held token that is absent counts as missing. */
    prices(map, at = now()) {
      const get = map instanceof Map ? (k) => map.get(k) : (k) => (map && Object.hasOwn(map, k) ? map[k] : null);
      for (const b of books) {
        for (const p of [...b.open]) {
          manage(b, p, pos(get(p.token)), at);
          p.dead = p.missSince != null && at - p.missSince >= DEAD_AFTER;
        }
        checkBroke(b, at);
      }
    },
    snapshot() {
      const list = books.map(view);
      [...list].sort((a, b) => b.equity - a.equity).forEach((t, i) => (t.rank = i + 1));
      return { at: now(), alerts: copy(alerts), traders: list, stats: { ...stats } };
    },
    /** Plain JSON; hand it back as `saved` to carry on. */
    serialize: () => copy({ v: 1, start, stats, alerts, traders: books.map((b) => ({ id: b.t.id, cash: b.cash, wins: b.wins, losses: b.losses, open: b.open, recent: b.recent, ...savedSeat(b) })) }),
    /** Traders who are out of money and wait for a replacement. */
    broke: () => books.filter((b) => b.out).map((b) => ({ ...b.t, gen: b.gen, since: b.since, out: b.out })),
    /** Training: new settings for the same rules. The account and open trades stay as they are. */
    learn(id, gen, lesson, at) {
      const b = books.find((x) => x.t.id === id);
      if (!b || b.out || b.gen !== gen) return false;
      if (!learnt(b, lesson, equity(b), at)) return false;
      setStyle(b);
      tell({ type: 'learn', traderId: id, gen, name: b.t.name, level: b.skill.level, at });
      return true;
    },
    seats: () => books.map((b) => ({ ...b.t, gen: b.gen, level: b.skill.level })),
    /** The replacement takes the desk. gen guards against replacing the same trader twice. */
    replace(id, gen, hire, at) {
      const i = books.findIndex((b) => b.t.id === id), b = books[i];
      if (!b?.out || b.gen !== gen || !STYLES[hire.style]) return false;
      takeSeat(b, traders[i], hire, at);
      b.cash = start; setStyle(b);
      tell({ type: 'hire', traderId: id, gen: b.gen, name: b.t.name, old: b.past[0].name, at });
      return true;
    },

    /** Tokens that need prices. */
    held: () => [...new Set(books.flatMap((b) => b.open.map((p) => p.token)))],
    on(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}
