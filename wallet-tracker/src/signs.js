import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { fetchJson, log, rpcHttp } from './util.js';

const HOUR = 3600_000;
const DAY = 24 * HOUR;
const FEE_PROGRAM = 'pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ';
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58(bytes) {
  let n = BigInt('0x' + (Buffer.from(bytes).toString('hex') || '0'));
  let s = '';
  for (; n > 0n; n /= 58n) s = B58[Number(n % 58n)] + s;
  for (const b of bytes) { if (b) break; s = '1' + s; }
  return s;
}

/**
 * When a token launched and how many coins its dev has launched on pump.fun. Free sources only.
 * rugcheck's "creator" can be a pump.fun fee-share account, which stores the real dev at byte 43.
 * A dev with a short list only counts when this very coin is on it; anything else stays null (unknown).
 */
export async function launchFacts(rpcUrl, mint, { rpc = rpcHttp, get = fetchJson } = {}) {
  const coins = (dev) => get(`https://frontend-api-v3.pump.fun/coins-v2/user-created-coins/${dev}?offset=0&limit=50&includeNsfw=true`, { timeout: 6000 }).catch(() => null);
  const report = await get(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`, { timeout: 6000 }).catch(() => null);
  const launchAt = Date.parse(report?.detectedAt) || null;
  const tried = new Set();
  const check = async (dev) => {
    if (!dev || tried.has(dev)) return null;
    tried.add(dev);
    const made = await coins(dev);
    const coin = made?.coins?.find((c) => c.mint === mint);
    // Mass launchers push a coin off the first page within hours: a longer list is accepted as theirs.
    if (!coin && !(made?.count > 50)) return null;
    // The list is newest first; 50 means "50 or more" launches in the last day.
    const devDay = made.coins.filter((c) => c.created_timestamp > Date.now() - DAY).length;
    return { launchAt: coin?.created_timestamp || launchAt, devLaunches: made.count, devDay };
  };
  const direct = await check(report?.creator);
  if (direct) return direct;
  if (report?.creator) {
    const acc = await rpc(rpcUrl, 'getAccountInfo', [report.creator, { encoding: 'base64' }], 6000).catch(() => null);
    if (acc?.value?.owner === FEE_PROGRAM) {
      const data = Buffer.from(acc.value.data[0], 'base64');
      const viaFee = await check(data.length >= 75 ? base58(data.subarray(43, 75)) : null);
      if (viaFee) return viaFee;
    }
  }
  // Fresh token: its first transaction is within one page, and the signer is the dev.
  const sigs = await rpc(rpcUrl, 'getSignaturesForAddress', [mint, { limit: 1000 }], 8000).catch(() => null);
  if (sigs?.length && sigs.length < 1000) {
    const tx = await rpc(rpcUrl, 'getTransaction', [sigs.at(-1).signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }], 8000).catch(() => null);
    const viaTx = await check(tx?.transaction?.message?.accountKeys?.find((k) => k.signer)?.pubkey);
    if (viaTx) return viaTx;
  }
  return { launchAt, devLaunches: null, devDay: null };
}

/**
 * Quiet one-week test (2026-12-27): does anything known at the buy predict what runs next?
 * Every token a tracked person buys under maxMcap is recorded raw and followed for 24h. Nothing
 * assumes a cutoff: the result tests them all side by side and says which gaps beat luck.
 * Background: on 687 past buys no dev-launch cutoff mattered, and the 2nd-wallet edge vanished once
 * measured from the 2nd wallet's own price. Alerts are unchanged. One result post at the end; /signs any time.
 */
export function createSigns({ dataDir, getMarket, facts, post, maxMcap = 20_000, days = 7, followMs = DAY, joinMs = HOUR, pollMs = 120_000, now = Date.now }) {
  const file = join(dataDir, 'signs.json');
  let state = { start: now(), reported: false, tokens: {} };
  try {
    if (existsSync(file)) state = { ...state, ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch (e) {
    log(`[signs] could not read ${file}: ${e.message}`);
  }
  function save() {
    try {
      mkdirSync(dataDir, { recursive: true });
      writeFileSync(file + '.tmp', JSON.stringify(state));
      renameSync(file + '.tmp', file);
    } catch (e) {
      log(`[signs] save failed: ${e.message}`);
    }
  }
  if (!existsSync(file)) save(); // the week starts at the first run, not at the first buy

  const endsAt = () => state.start + days * DAY;
  let queue = Promise.resolve(); // lookups run one at a time, never on the alert path

  /** A tracked person bought. price = what they paid per token, in USD. */
  function note({ token, person, price }) {
    if (!(price > 0) || now() >= endsAt()) return queue;
    const t = state.tokens[token];
    if (t) {
      if (!t.second && person !== t.who && now() - t.at <= joinMs) {
        t.second = { who: person, at: now(), price, peakX: 1, lastX: 1 };
        save();
      }
      return queue;
    }
    // Launchpad tokens have 1B supply, so the price alone gives the market cap.
    const mcap = /(pump|bonk)$/.test(token) ? price * 1e9 : null;
    if (mcap >= maxMcap) return queue;
    const e = (state.tokens[token] = { who: person, at: now(), price, mcap, peakX: 1, lastX: 1, second: null, launchAt: null, devLaunches: null, devDay: null });
    queue = queue.then(async () => {
      if (e.mcap == null) {
        const m = (await getMarket('solana', [token])).get(token);
        e.mcap = m?.mcap && m.price ? (m.mcap / m.price) * price : null;
        // Too big, or unknown size: not part of the test.
        if (e.mcap == null || e.mcap >= maxMcap) return void delete state.tokens[token];
      }
      Object.assign(e, await facts(token));
    }).catch((err) => {
      if (e.mcap == null) delete state.tokens[token];
      log(`[signs] ${token.slice(0, 8)}: ${err.message}`);
    }).then(save);
    return queue;
  }

  // A high must hold on two samples in a row, so one bad price never counts.
  const sample = (o, price) => {
    const x = price / o.price;
    o.peakX = Math.max(o.peakX, Math.min(x, o.lastX));
    o.lastX = x;
  };

  async function poll() {
    const live = Object.entries(state.tokens).filter(([, t]) => now() - t.at < followMs + joinMs);
    if (live.length) {
      const m = await getMarket('solana', live.map(([k]) => k));
      for (const [k, t] of live) {
        const s = m.get(k);
        if (!(s?.price > 0) || (s.liquidity > 0 && s.mcap > s.liquidity * 200)) continue;
        if (now() - t.at < followMs) sample(t, s.price);
        if (t.second && now() - t.second.at < followMs) sample(t.second, s.price);
      }
      save();
    }
    if (!state.reported && now() >= endsAt() && (await post(summary()))) {
      state.reported = true;
      save();
    }
  }

  const hits = (l, x) => l.filter((t) => t.peakX >= x).length;
  const pct = (l, x) => (l.length ? `${Math.round((100 * hits(l, x)) / l.length)}%` : '–');
  const age = (t) => (t.launchAt ? Math.max(0, t.at - t.launchAt) / 60_000 : null);
  const CUTS = [
    ['Token age', age, [[1, '1 min'], [5, '5 min'], [30, '30 min'], [180, '3h'], [1440, '1 day']]],
    ['Dev launches', (t) => t.devLaunches ?? null, [2, 5, 10, 30, 100, 300, 1000, 5000]],
    ['Dev launches in 24h', (t) => t.devDay ?? null, [2, 5, 10, 30]],
    ['Market cap', (t) => t.mcap, [[3000, '$3K'], [5000, '$5K'], [10_000, '$10K']]],
  ];
  const BANDS = [[0, 5], [5, 15], [15, 60]];
  const TESTS = CUTS.reduce((n, [, , c]) => n + c.length, BANDS.length);

  /** Is the gap in "hit 2x" bigger than luck, given how many cutoffs are tried at once? */
  function verdict(yes, no) {
    if (Math.min(yes.length, no.length) < 20) return 'few';
    const a = hits(yes, 2), b = hits(no, 2), p = (a + b) / (yes.length + no.length);
    const z = (a / yes.length - b / no.length) / Math.sqrt(p * (1 - p) * (1 / yes.length + 1 / no.length) || 1);
    // |z| 3.1 is about 1 in 500 for a single test, so roughly 1 in 20 over all of them.
    return z >= 3.1 ? 'better' : z <= -3.1 ? 'worse' : '';
  }

  function summary() {
    // Only finished 24h follow-ups count, so late buys can't look like flops.
    const all = Object.values(state.tokens);
    const done = all.filter((t) => t.mcap != null && now() - t.at >= followMs);
    const day = Math.min(days, Math.floor((now() - state.start) / DAY) + 1);
    const over = now() >= endsAt();
    const lines = [`<b>🔬 Under-$${maxMcap / 1000}K test, ${over ? `${days}-day result` : `day ${day} of ${days}`}</b>`, `${done.length} tokens followed for 24h${over ? '' : ` · ${all.length - done.length} still running`}`];
    if (!done.length) return [...lines, 'Nothing finished yet.'].join('\n');
    lines.push(`All: ${pct(done, 2)} hit 2x · ${pct(done, 4)} hit 4x`, '', 'Share that hit 2x, at or above each cutoff vs below it:');
    const found = [];
    const row = (sign, label, yes, no) => {
      const v = verdict(yes, no);
      if (v === 'better' || v === 'worse') found.push(`${sign} ${label}: ${v}`);
      return `${label}: ${pct(yes, 2)} vs ${pct(no, 2)} (${yes.length}/${no.length})${v === 'few' ? ' · too few' : v ? ` · <b>${v}</b>` : ''}`;
    };
    for (const [sign, of, cuts] of CUTS) {
      const known = done.filter((t) => of(t) != null);
      lines.push('', `<b>${sign}</b>`);
      for (const c of cuts) {
        const [min, label] = Array.isArray(c) ? c : [c, String(c)];
        lines.push(row(sign, `${label}+`, known.filter((t) => of(t) >= min), known.filter((t) => of(t) < min)));
      }
    }
    // From the 2nd wallet's own price, against an ordinary first buy: it often joins because the price already rose.
    lines.push('', '<b>2nd wallet joins</b> (from its own price, vs a first buy)');
    for (const [a, b] of BANDS) {
      const gap = (t) => (t.second.at - t.at) / 60_000;
      const join = done.filter((t) => t.second && now() - t.second.at >= followMs && gap(t) >= a && (gap(t) < b || b === 60)).map((t) => t.second);
      lines.push(row('2nd wallet', `${a}-${b} min later`, join, done));
    }
    lines.push('', found.length ? `Beats luck across ${TESTS} tests: ${found.join(' · ')}` : `Nothing beats luck across ${TESTS} tests${over ? '.' : ' yet.'}`);
    return lines.join('\n');
  }

  let timer = null;
  let busy = false;
  return {
    note,
    poll,
    summary,
    start() {
      timer = setInterval(async () => {
        if (busy || state.reported) return;
        busy = true;
        await poll().catch((e) => log(`[signs] ${e.message}`));
        busy = false;
      }, pollMs);
      timer.unref?.();
    },
    get tokens() {
      return state.tokens;
    },
  };
}
