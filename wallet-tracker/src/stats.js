import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { log } from './util.js';

const HOUR = 3600_000;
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
  let state = { buys: [], lastReport: null };
  try {
    if (existsSync(file)) state = JSON.parse(readFileSync(file, 'utf8'));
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

  function recordBuy(buy, entryPrice) {
    if (!(entryPrice > 0)) return;
    const who = person(buy.name);
    const now = Date.now();
    // Only the first buy of a token per person counts (adds/DCA don't inflate the record).
    if (state.buys.some((b) => b.who === who && b.token === buy.token && now - b.at < WINDOW_MS)) return;
    state.buys.push({ who, name: buy.name, chain: buy.chain, token: buy.token, at: now, entry: entryPrice, peak: 1 });
    dirty = true;
  }

  /** Aggregate per person over finished (24h old) buys, plus early hits still in progress. */
  function summary() {
    const by = new Map();
    for (const b of state.buys) {
      const done = b.h24 != null || Date.now() - b.at >= WINDOW_MS;
      const hit = b.peak >= hitMultiple;
      if (!done && !hit) continue; // still open and undecided
      let s = by.get(b.who);
      if (!s) by.set(b.who, (s = { name: b.name, n: 0, hits: 0, peaks: [], h24: [] }));
      s.n++;
      if (hit) s.hits++;
      s.peaks.push(b.peak);
      if (b.h24 != null) s.h24.push(b.h24);
    }
    return by;
  }

  const median = (a) => {
    if (!a.length) return null;
    const s = [...a].sort((x, y) => x - y);
    return s[Math.floor(s.length / 2)];
  };
  const x = (m) => (m >= 10 ? m.toFixed(0) : m.toFixed(1)) + 'x';

  /** One line for an alert, e.g. "kenzo pf: 7/12 buys hit 2x (58%) · median peak 2.4x". */
  function lineFor(name, minSample = 3) {
    const s = summary().get(person(name));
    if (!s || s.n < minSample) return null;
    return `${s.hits}/${s.n} buys hit ${hitMultiple}x (${Math.round((s.hits / s.n) * 100)}%) · median peak ${x(median(s.peaks))}`;
  }

  function leaderboard(minSample = 3) {
    const rows = [...summary().values()].filter((s) => s.n >= minSample);
    if (!rows.length) return null;
    rows.sort((a, b) => b.hits / b.n - a.hits / a.n || b.n - a.n);
    const lines = rows
      .slice(0, 25)
      .map(
        (s, i) =>
          `${i + 1}. ${s.name}: ${s.hits}/${s.n} hit ${hitMultiple}x (${Math.round((s.hits / s.n) * 100)}%) · med peak ${x(median(s.peaks))}` +
          (s.h24.length ? ` · med 24h ${x(median(s.h24))}` : '')
      );
    return `📈 <b>Wallet hit rate, last 30 days</b>\n(buys reaching ${hitMultiple}x within 24h, min ${minSample} buys)\n\n${lines.join('\n')}`;
  }

  async function sample() {
    const now = Date.now();
    state.buys = state.buys.filter((b) => now - b.at < KEEP_MS);
    const open = state.buys.filter((b) => b.h24 == null);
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
        const m = p / b.entry;
        if (m > b.peak) b.peak = m;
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
    }, sampleMs).unref();
    setInterval(save, 30_000).unref();
    for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => (save(), process.exit(0)));
  }

  return { recordBuy, lineFor, leaderboard, sample, start, get size() { return state.buys.length; } };
}
