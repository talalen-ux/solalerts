import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What to do with an open position at this price. Returns null, or { pct, reason } where pct is the
 * share of what is still held to sell (100 = everything).
 *   before TP1: stop loss at -STOP_PCT, time stop after TIME_STOP_HOURS, TP1 at TP1_X
 *   after TP1:  TP2 at TP2_X, then a trailing stop TRAIL_PCT below the peak
 */
export function exitAction(pos, price, now, cfg) {
  if (!(price > 0) || !(pos.entryPrice > 0)) return null;
  const x = price / pos.entryPrice;
  if (!pos.tp1) {
    if (x <= 1 - cfg.stopPct / 100) return { pct: 100, reason: `stop ${Math.round((x - 1) * 100)}%` };
    if (x >= cfg.tp1X) return { pct: cfg.tp1Pct, reason: `TP1 ${x.toFixed(1)}x`, mark: 'tp1' };
    if (now - pos.openedAt > cfg.timeStopHours * 3600_000) return { pct: 100, reason: `time stop ${x.toFixed(2)}x` };
    return null;
  }
  if (!pos.tp2 && x >= cfg.tp2X) return { pct: cfg.tp2Pct, reason: `TP2 ${x.toFixed(1)}x`, mark: 'tp2' };
  if (price <= pos.peak * (1 - cfg.trailPct / 100)) return { pct: 100, reason: `trailing stop ${x.toFixed(1)}x` };
  return null;
}

/** Open/closed positions and today's realized PnL, persisted at DATA_DIR/positions.json. */
export function createBook(dataDir) {
  const file = join(dataDir, 'positions.json');
  let state = { open: {}, closed: [], day: '', dayPnlSol: 0, seen: {} };
  try {
    if (existsSync(file)) state = { ...state, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {}
  const today = () => new Date().toISOString().slice(0, 10);
  function rollDay() {
    if (state.day !== today()) {
      state.day = today();
      state.dayPnlSol = 0;
    }
  }
  function save() {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(file + '.tmp', JSON.stringify(state));
    renameSync(file + '.tmp', file);
  }
  return {
    get open() {
      return Object.values(state.open);
    },
    get closed() {
      return state.closed;
    },
    has: (token) => !!state.open[token] || !!state.seen[token],
    dayPnl() {
      rollDay();
      return state.dayPnlSol;
    },
    add(pos) {
      state.open[pos.token] = pos;
      state.seen[pos.token] = Date.now();
      // forget tokens seen over 30 days ago (never re-buy inside that window)
      for (const [t, at] of Object.entries(state.seen)) if (Date.now() - at > 30 * 86400_000) delete state.seen[t];
      save();
    },
    /** Record a sale of pct% of what is held. Returns the realized PnL of this sale in SOL. */
    sold(token, pct, solOut, reason) {
      rollDay();
      const p = state.open[token];
      if (!p) return 0;
      const frac = p.held * (pct / 100);
      const cost = p.costSol * frac;
      const pnl = solOut - cost;
      p.held -= frac;
      p.realizedSol += solOut;
      p.sales.push({ at: Date.now(), pct, solOut, reason });
      state.dayPnlSol += pnl;
      if (p.held <= 0.001 || pct >= 100) {
        p.held = 0;
        p.closedAt = Date.now();
        p.pnlSol = p.realizedSol - p.costSol;
        state.closed.push(p);
        if (state.closed.length > 500) state.closed.shift();
        delete state.open[token];
      }
      save();
      return pnl;
    },
    save,
  };
}

/** A new position record. held = share of the original bag still held (1 = all). */
export function newPosition({ token, symbol, costSol, entryPrice, tokensRaw = null, sig = null, alert }) {
  return {
    token, symbol, costSol, entryPrice, tokensRaw, buySig: sig,
    openedAt: Date.now(), peak: entryPrice, held: 1, tp1: false, tp2: false, realizedSol: 0, sales: [],
    signal: alert ? { tier: alert.tier, people: alert.people, mcap: alert.mcap, walletName: alert.walletName, onCurve: alert.onCurve } : null,
  };
}
