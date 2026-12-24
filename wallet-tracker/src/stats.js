import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './util.js';

const HOUR = 3600_000;
const esc = (t) => String(t).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const WINDOW_MS = 24 * HOUR; // each buy is followed for 24h
const KEEP_MS = 30 * 24 * HOUR; // stats cover the last 30 days
const CHECKPOINTS = { m5: 5 * 60_000, h1: HOUR, h24: WINDOW_MS };

/**
 * Wallet hit-rate tracker. Every first buy of a token by a wallet (person) is followed for
 * 24h: price sampled every few minutes, peak multiple and 5m/1h/24h multiples recorded.
 * A buy "hits" when the token reached HIT_MULTIPLE x the entry price within 24h.
 * State is a small JSON file in DATA_DIR (mount a volume there to keep it across deploys).
 */
export function createStats({ dataDir, getPrices, post, hitMultiple = 2, sampleMs = 3 * 60_000, reportHourUtc = 0 }) {
  const file = join(dataDir, 'buys.json');
  let state = { buys: [], positions: {}, closed: [], lastReport: null };
  try {
    if (existsSync(file)) state = { ...state, ...JSON.parse(readFileSync(file, 'utf8')) };
    for (const b of state.buys) if (b.peak > 1000) b.peak = 1; // glitched peaks saved before the two-sample rule
    log(`[stats] loaded ${state.buys.length} tracked buys from ${file}`);
  } catch (e) {
    log(`[stats] could not read ${file}: ${e.message} (starting fresh)`);
  }

  let dirty = false;
  const save = () => {
    if (!dirty) return;
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file + '.tmp', JSON.stringify(state));
      renameSync(file + '.tmp', file);
      dirty = false;
    } catch (e) {
      log(`[stats] save failed: ${e.message}`);
    }
  };

  const person = (name) => name.trim().toLowerCase();

  function recordBuy(buy, entryPrice, spentUsd, symbol) {
    const who = person(buy.name);
    const now = Date.now();
    if (spentUsd > 0) {
      const k = `${who}:${buy.token}`;
      const pos = (state.positions[k] ||= { name: buy.name, chain: buy.chain, token: buy.token, cost: 0, bought: 0, proceeds: 0, sold: 0, at: now });
      if (symbol) pos.symbol = symbol;
      pos.cost += spentUsd;
      pos.bought += buy.amount;
      pos.at = now;
      dirty = true;
    }
    if (!(entryPrice > 0)) return;
    // Only the first buy of a token per person counts (adds/DCA don't inflate the record).
    if (state.buys.some((b) => b.who === who && b.token === buy.token && now - b.at < WINDOW_MS)) return;
    state.buys.push({ who, name: buy.name, chain: buy.chain, token: buy.token, symbol, at: now, entry: entryPrice, peak: 1 });
    dirty = true;
  }

  /**
   * Realized PnL of a sell against the average cost of the buys we saw.
   * Returns { pnlUsd, pnlPct } or null when we never saw this wallet buy the token.
   */
  function recordSell(sell, receivedUsd) {
    const k = `${person(sell.name)}:${sell.token}`;
    const pos = state.positions[k];
    if (!pos || !(pos.bought > 0) || !(receivedUsd > 0)) return null;
    const qty = Math.min(sell.amount, pos.bought - pos.sold);
    if (!(qty > 0)) return null;
    const costOfSold = (pos.cost / pos.bought) * qty;
    pos.sold += qty;
    pos.proceeds += receivedUsd;
    pos.at = Date.now();
    dirty = true;
    // Position closed (>= 90% sold): count it as a finished trade.
    if (pos.sold >= pos.bought * 0.9) {
      state.closed.push({ who: person(sell.name), name: sell.name, token: sell.token, symbol: pos.symbol, at: Date.now(), cost: pos.cost, proceeds: pos.proceeds });
      delete state.positions[k];
    }
    return { pnlUsd: receivedUsd - costOfSold, pnlPct: (receivedUsd / costOfSold - 1) * 100 };
  }

  /** Aggregate per person over finished (24h old) buys, plus early hits still in progress. */
  function summary() {
    const by = new Map();
    for (const b of state.buys) {
      const done = b.h24 != null || Date.now() - b.at >= WINDOW_MS;
      const hit = b.peak >= hitMultiple;
      if (!done && !hit) continue; // still open and undecided
      const s = entry(by, b.who, b.name);
      s.n++;
      if (hit) s.hits++;
      s.peaks.push(b.peak);
      if (b.h24 != null) s.h24.push(b.h24);
    }
    for (const c of state.closed) {
      const s = entry(by, c.who, c.name);
      s.closed++;
      if (c.proceeds > c.cost) s.wins++;
      s.pnl += c.proceeds - c.cost;
    }
    return by;
  }
  const entry = (by, who, name) => {
    let s = by.get(who);
    if (!s) by.set(who, (s = { name, n: 0, hits: 0, peaks: [], h24: [], closed: 0, wins: 0, pnl: 0 }));
    return s;
  };

  /** Wilson lower bound: ranks 15/20 above 1/1 (small samples are discounted). */
  const wilson = (k, n) => {
    if (!n) return 0;
    const z = 1.64, p = k / n;
    return (p + (z * z) / (2 * n) - z * Math.sqrt((p * (1 - p) + (z * z) / (4 * n)) / n)) / (1 + (z * z) / n);
  };
  const money = (v) => `${v < 0 ? '-' : '+'}$${Math.abs(v) >= 1000 ? (Math.abs(v) / 1000).toFixed(1) + 'K' : Math.abs(v).toFixed(0)}`;

  const median = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  const x = (m) => (m >= 10 ? m.toFixed(0) : m.toFixed(1)) + 'x';

  /** One short line for an alert, e.g. "7/12 hit 2x (58%) · +$3.1K realized". */
  /** Numbers for machine consumers (webhook): null fields when there is no data yet. */
  function statsFor(name) {
    const s = summary().get(person(name));
    if (!s) return { buysFollowed: 0, hitRate: null, medianPeak: null, closedTrades: 0, profitableRate: null, realizedPnlUsd: 0 };
    return {
      buysFollowed: s.n,
      hitRate: s.n ? s.hits / s.n : null,
      hitMultiple,
      medianPeak: median(s.peaks),
      closedTrades: s.closed,
      profitableRate: s.closed ? s.wins / s.closed : null,
      realizedPnlUsd: Math.round(s.pnl),
    };
  }

  function lineFor(name, minSample = 3) {
    const s = summary().get(person(name));
    if (!s) return null;
    const parts = [];
    if (s.n >= minSample) parts.push(`${s.hits}/${s.n} hit ${hitMultiple}x (${Math.round((s.hits / s.n) * 100)}%)`);
    if (s.closed >= minSample) parts.push(`${money(s.pnl)} realized`);
    return parts.length ? parts.join(' · ') : null;
  }

  /**
   * /top: wallets ranked by total PnL = realized (closed + partial sells) + open positions
   * at current prices, over everything seen in the last 30 days. Works from the first trade,
   * no 24h wait. Open positions with no price are counted at cost (0 PnL), not as losses.
   */
  async function topPerformers(limit = 10) {
    const by = new Map();
    const row = (who, name) => {
      if (!by.has(who)) by.set(who, { name, cost: 0, realized: 0, open: 0, tokens: 0, wins: 0, best: null });
      return by.get(who);
    };
    const open = Object.entries(state.positions);
    const prices = new Map();
    const byChain = new Map();
    for (const [, p] of open) {
      if (!byChain.has(p.chain)) byChain.set(p.chain, new Set());
      byChain.get(p.chain).add(p.token);
    }
    for (const [chain, toks] of byChain) {
      try {
        for (const [t, v] of await getPrices(chain, [...toks])) prices.set(t, v);
      } catch {}
    }
    const track = (r, pnl, cost, label) => {
      r.cost += cost;
      r.tokens++;
      if (pnl > 0) r.wins++;
      const m = (cost + pnl) / cost;
      if (!r.best || m > r.best.m) r.best = { m, label };
    };
    for (const [k, p] of open) {
      if (!(p.cost > 0 && p.bought > 0)) continue;
      const r = row(k.split(':')[0], p.name);
      const avg = p.cost / p.bought;
      const rem = p.bought - p.sold;
      const realized = p.proceeds - avg * p.sold;
      const price = prices.get(p.token);
      const unreal = price ? rem * price - avg * rem : 0;
      r.realized += realized;
      r.open += unreal;
      track(r, realized + unreal, p.cost, p.symbol || p.token.slice(0, 6));
    }
    for (const c of state.closed) {
      const r = row(c.who, c.name);
      r.realized += c.proceeds - c.cost;
      track(r, c.proceeds - c.cost, c.cost, c.symbol || c.token.slice(0, 6));
    }
    const rows = [...by.values()].filter((r) => r.tokens >= 2 && r.cost > 0);
    if (!rows.length) return 'Not enough trades yet: a wallet needs 2+ tokens bought while the bot was running.';
    rows.sort((a, b) => b.realized + b.open - (a.realized + a.open));
    const fmt = (r, i) => {
      const tot = r.realized + r.open;
      return (
        `${i + 1}. <b>${esc(r.name)}</b> ${money(tot)} (${tot >= 0 ? '+' : ''}${Math.round((tot / r.cost) * 100)}%) · ` +
        `${r.wins}/${r.tokens} in profit · best ${x(r.best.m)} $${esc(r.best.label)}` +
        (Math.abs(r.open) >= 1 ? ` · open ${money(r.open)}` : '')
      );
    };
    const top = rows.slice(0, limit).map(fmt);
    const worst = rows.length > limit ? rows.slice(-3).reverse().map((r) => `${esc(r.name)} ${money(r.realized + r.open)}`) : [];
    return (
      `🏆 <b>Top performers</b> (PnL since tracking, open positions at current price)\n\n${top.join('\n')}` +
      (worst.length ? `\n\n🥶 Worst: ${worst.join(' · ')}` : '')
    );
  }

  /** /mooners: tokens tracked wallets bought that ran the most, measured from the first tracked entry. */
  function mooners(hours = 24, limit = 10) {
    const since = Date.now() - hours * HOUR;
    const byTok = new Map();
    for (const b of state.buys) {
      if (b.at < since) continue;
      if (!byTok.has(b.token)) byTok.set(b.token, { first: b, buyers: new Set() });
      const t = byTok.get(b.token);
      if (b.at < t.first.at) t.first = b;
      t.buyers.add(b.name);
    }
    const rows = [...byTok.values()].filter((t) => t.first.peak >= 1.5).sort((a, b) => b.first.peak - a.first.peak).slice(0, limit);
    if (!rows.length) return `No token bought by tracked wallets has run 1.5x+ in the last ${hours}h yet.`;
    const ago = (ms) => (ms < HOUR ? `${Math.round(ms / 60000)}m` : `${Math.round(ms / HOUR)}h`);
    const lines = rows.map((t, i) => {
      const f = t.first;
      const others = t.buyers.size - 1;
      return (
        `${i + 1}. <b>$${esc(f.symbol || f.token.slice(0, 6))}</b> peak <b>${x(f.peak)}</b>` +
        ` · first: ${esc(f.name)} ${ago(Date.now() - f.at)} ago` +
        (others > 0 ? ` · +${others} more wallet${others > 1 ? 's' : ''}` : '') +
        `\n<code>${f.token}</code>`
      );
    });
    return `🚀 <b>Mooners, last ${hours}h</b> (peak from the first tracked wallet's entry)\n\n${lines.join('\n')}`;
  }

  /** Detailed card for /stats <name>. */
  function walletCard(query) {
    const q = person(query);
    const all = summary();
    const s = all.get(q) || [...all.entries()].find(([k]) => k.includes(q))?.[1];
    if (!s) return `No tracked buys yet for "${esc(query)}".`;
    const open = state.buys.filter((b) => person(b.name) === person(s.name) && b.h24 == null && b.peak < hitMultiple).length;
    return [
      `🎯 <b>${esc(s.name)}</b> (last 30 days)`,
      `Buys followed for 24h: ${s.n}${open ? ` (+${open} still open)` : ''}`,
      s.n ? `Hit ${hitMultiple}x: ${s.hits}/${s.n} (${Math.round((s.hits / s.n) * 100)}%) · median peak ${x(median(s.peaks))}` : null,
      s.h24.length ? `Median price after 24h: ${x(median(s.h24))}` : null,
      s.closed ? `Closed trades: ${s.wins}/${s.closed} in profit, realized ${money(s.pnl)}` : 'No closed trades seen yet',
    ].filter(Boolean).join('\n');
  }

  function leaderboard(minSample = 3) {
    const rows = [...summary().values()].filter((s) => s.n >= minSample);
    if (!rows.length) return null;
    rows.sort((a, b) => wilson(b.hits, b.n) - wilson(a.hits, a.n));
    const lines = rows
      .slice(0, 25)
      .map(
        (s, i) =>
          `${i + 1}. <b>${esc(s.name)}</b>: ${s.hits}/${s.n} hit ${hitMultiple}x (${Math.round((s.hits / s.n) * 100)}%) · med peak ${x(median(s.peaks))}` +
          (s.closed ? ` · ${s.wins}/${s.closed} profitable, ${money(s.pnl)}` : '')
      );
    return `📈 <b>Wallet leaderboard, last 30 days</b>\n<i>hit = token reached ${hitMultiple}x the wallet's entry within 24h · ranked by hit rate weighted by sample size</i>\n\n${lines.join('\n')}`;
  }

  async function sample() {
    const now = Date.now();
    state.buys = state.buys.filter((b) => now - b.at < KEEP_MS);
    state.closed = state.closed.filter((c) => now - c.at < KEEP_MS);
    for (const [k, p] of Object.entries(state.positions)) if (now - p.at > KEEP_MS) delete state.positions[k];
    // Every 30s in the first hour (when memecoins usually peak), then every 3 min.
    const open = state.buys.filter((b) => b.h24 == null && now - (b.last || 0) >= (now - b.at < HOUR ? 25_000 : sampleMs - 5000));
    const byChain = new Map();
    for (const b of open) {
      if (!byChain.has(b.chain)) byChain.set(b.chain, new Set());
      byChain.get(b.chain).add(b.token);
    }
    for (const [chain, tokens] of byChain) {
      let prices;
      try {
        prices = await getPrices(chain, [...tokens]);
      } catch (e) {
        log(`[stats] price fetch ${chain}: ${e.message}`);
        continue;
      }
      for (const b of open) {
        if (b.chain !== chain) continue;
        const p = prices.get(b.token);
        const age = now - b.at;
        if (!(p > 0)) {
          if (age >= WINDOW_MS) (b.h24 = 0), (dirty = true); // no price after 24h: treat as dead
          continue;
        }
        b.last = now;
        const m = p / b.entry;
        // A peak counts only when two samples in a row reach it, so one glitched DexScreener
        // price (e.g. $FUTA "16267x" on 2026-12-18) cannot become a wallet's peak.
        const held = Math.min(m, b.lastM ?? 1);
        b.lastM = m;
        if (held > b.peak && held < 1000) b.peak = held;
        for (const [k, t] of Object.entries(CHECKPOINTS)) if (b[k] == null && age >= t) b[k] = m;
        dirty = true;
      }
    }
    save();
  }

  function maybeReport() {
    const d = new Date();
    const today = d.toISOString().slice(0, 10);
    if (d.getUTCHours() !== reportHourUtc || state.lastReport === today) return;
    state.lastReport = today;
    dirty = true;
    save();
    const board = leaderboard();
    if (board) post(board);
  }

  function start() {
    let running = false;
    setInterval(async () => {
      if (running) return;
      running = true;
      await sample().catch((e) => log(`[stats] ${e.message}`));
      running = false;
      maybeReport();
    }, 30_000).unref();
    setInterval(save, 30_000).unref();
    for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => (save(), process.exit(0)));
  }

  /** Peak multiple a tracked buy reached (by wallet name and token); null if not followed. */
  function peakFor(name, token) {
    let best = null;
    for (const b of state.buys) if (b.name === name && b.token === token && (best == null || b.peak > best)) best = b.peak;
    return best;
  }

  /**
   * What the wallets whose name passes `match` did since `since`: one row per name, most 2x hits first.
   * Peaks are "so far" for buys under 24h old. Buys with no usable entry price are left out.
   */
  function windowStats(match, since) {
    const by = new Map();
    const row = (name) => {
      if (!by.has(name)) by.set(name, { name, n: 0, hits: 0, big: 0, best: null, closed: 0, wins: 0, pnl: 0 });
      return by.get(name);
    };
    for (const b of state.buys) {
      if (b.at < since || !match(b.name) || !(b.entry >= 1e-6)) continue;
      const r = row(b.name);
      r.n++;
      if (b.peak >= hitMultiple) r.hits++;
      if (b.peak >= 10) r.big++;
      if (!r.best || b.peak > r.best.peak) r.best = { token: b.token, symbol: b.symbol, chain: b.chain, peak: b.peak };
    }
    for (const c of state.closed) {
      if (c.at < since || !match(c.name)) continue;
      const r = row(c.name);
      r.closed++;
      if (c.proceeds > c.cost) r.wins++;
      r.pnl += c.proceeds - c.cost;
    }
    return [...by.values()].sort((a, b) => b.hits - a.hits || (b.best?.peak || 0) - (a.best?.peak || 0));
  }

  return { recordBuy, recordSell, statsFor, windowStats, peakFor, topPerformers, mooners, lineFor, walletCard, leaderboard, sample, start, get size() { return state.buys.length; } };
}
