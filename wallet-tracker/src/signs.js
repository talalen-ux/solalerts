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
    // The list isn't in date order, so on a longer one the coin may be on another page: accepted as theirs.
    if (!coin && !(made?.count > 50)) return null;
    return { launchAt: coin?.created_timestamp || launchAt, devLaunches: made.count };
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
  return { launchAt, devLaunches: null };
}

/**
 * Quiet one-week test (2026-12-27): does anything known at the buy predict what runs next?
 * Every token a tracked person buys under maxMcap is recorded and followed for 24h, measured from
 * the price a follower gets (first market price a minute or more after the buy), not the wallet's own.
 * The goal is the few big runners a week, so hits are 5x and 10x, never 2x. All cutoffs are tested side by
 * side, with a bar that allows for how many there are. Two leads from the study of 2,539 past alerts are
 * tested on their own, and one way of trading them: all fixed before this data existed.
 * Alerts are unchanged. One result post at the end; /signs any time.
 */
export function createSigns({ dataDir, getMarket, facts, post, minMcap = 1500, maxMcap = 20_000, days = 7, followMs = DAY, pollMs = 60_000, now = Date.now }) {
  const file = join(dataDir, 'signs.json');
  const LATE = 10 * 60_000; // no market price within 10 min of when it was due: not measurable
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
      if (!t.second && person !== t.who && now() - t.at <= DAY) {
        t.second = { who: person, at: now(), price };
        save();
      }
      return queue;
    }
    // Launchpad tokens have 1B supply, so the price alone gives the market cap.
    const mcap = /(pump|bonk)$/.test(token) ? price * 1e9 : null;
    // Under minMcap is a misread price (an untouched launch is already above it): such rows faked 4x wins in the past data.
    if (mcap != null && (mcap < minMcap || mcap >= maxMcap)) return queue;
    const e = (state.tokens[token] = { who: person, at: now(), price, mcap, second: null, launchAt: null, devLaunches: null });
    queue = queue.then(async () => {
      if (e.mcap == null) {
        const m = (await getMarket('solana', [token])).get(token);
        e.mcap = m?.mcap && m.price ? (m.mcap / m.price) * price : null;
        // Too big, or unknown size: not part of the test.
        if (e.mcap == null || e.mcap < minMcap || e.mcap >= maxMcap) return void delete state.tokens[token];
      }
      Object.assign(e, await facts(token));
    }).catch((err) => {
      if (e.mcap == null) delete state.tokens[token];
      log(`[signs] ${token.slice(0, 8)}: ${err.message}`);
    }).then(save);
    return queue;
  }

  /**
   * Follow one entry (`o[key]`): it opens at the first market price once `due`, and a high must hold
   * on two samples in a row, so one bad price never counts.
   */
  function follow(o, key, due, price) {
    const e = o[key];
    if (!e) {
      if (now() >= due && now() - due <= LATE) o[key] = { at: now(), price, peakX: 1, lastX: 1 };
    } else if (now() - e.at < followMs) {
      const x = price / e.price;
      e.peakX = Math.max(e.peakX, Math.min(x, e.lastX));
      e.lastX = x;
    }
  }

  async function poll() {
    const live = Object.entries(state.tokens).filter(([, t]) => now() - Math.max(t.at, t.second?.at || 0) < followMs + 2 * LATE);
    if (live.length) {
      const m = await getMarket('solana', live.map(([k]) => k));
      for (const [k, t] of live) {
        const s = m.get(k);
        if (!(s?.price > 0) || (s.liquidity > 0 && s.mcap > s.liquidity * 200)) continue;
        follow(t, 'entry', t.at + 60_000, s.price);
        follow(t, 'entry5', t.at + 5 * 60_000, s.price);
        if (t.second) follow(t.second, 'entry', t.second.at + 60_000, s.price);
      }
      save();
    }
    if (!state.reported && now() >= endsAt() && (await post(summary()))) {
      state.reported = true;
      save();
    }
  }

  const finished = (e) => e && now() - e.at >= followMs;
  const hits = (l, x) => l.filter((e) => e.peakX >= x).length;
  const pct = (l, x) => (l.length ? `${Math.round((100 * hits(l, x)) / l.length)}%` : '–');
  const age = (t) => (t.launchAt ? Math.max(0, t.at - t.launchAt) / 60_000 : null);
  const CUTS = [
    ['Token age', age, [[1, '1 min'], [5, '5 min'], [30, '30 min'], [180, '3h'], [1440, '1 day']]],
    ['Dev launches', (t) => t.devLaunches ?? null, [2, 5, 10, 30, 100, 300, 1000, 5000]],
    ['Market cap', (t) => t.mcap, [[3000, '$3K'], [5000, '$5K'], [10_000, '$10K']]],
  ];
  const BANDS = [[0, 5, '0-5 min later'], [5, 15, '5-15 min later'], [15, 60, '15-60 min later'], [60, 1440, '1-24h later']];
  const TESTS = 2 * CUTS.reduce((n, [, , c]) => n + c.length, BANDS.length); // each at 5x and at 10x

  /** z-score of the gap in "hit x", or null when there is too little to compare. */
  function gap(yes, no, x) {
    const a = hits(yes, x), b = hits(no, x);
    if (Math.min(yes.length, no.length) < 20 || a + b < 8) return null;
    const p = (a + b) / (yes.length + no.length);
    return (a / yes.length - b / no.length) / Math.sqrt(p * (1 - p) * (1 / yes.length + 1 / no.length) || 1);
  }

  function summary() {
    // Only finished 24h follow-ups count, so late buys can't look like flops.
    const all = Object.values(state.tokens).filter((t) => t.mcap != null);
    const old = all.filter((t) => now() - t.at >= followMs + 2 * LATE);
    const done = old.filter((t) => finished(t.entry));
    const day = Math.min(days, Math.floor((now() - state.start) / DAY) + 1);
    const over = now() >= endsAt();
    const lines = [`<b>🔬 Under-$${maxMcap / 1000}K test, ${over ? `${days}-day result` : `day ${day} of ${days}`}</b>`, `${done.length} tokens followed for 24h${over ? '' : ` · ${all.length - old.length} still running`}${old.length > done.length ? ` · ${old.length - done.length} never got a price` : ''}`];
    if (!done.length) return [...lines, 'Nothing finished yet.'].join('\n');
    const entries = (l) => l.map((t) => t.entry);
    const base = entries(done);
    lines.push(`Buying about a minute after the wallet: ${pct(base, 5)} hit 5x · ${pct(base, 10)} hit 10x · ${pct(base, 20)} hit 20x`);

    // The leads, fixed in advance: two tests, so |z| 2.24 is 1 in 20 over both.
    const lead = (label, yes, no, x) => {
      const z = gap(yes, no, x);
      return `${label}: ${pct(yes, x)} vs ${pct(no, x)} hit ${x}x (${yes.length}/${no.length}) · <b>${z == null ? 'too few' : z <= -2.24 ? 'confirmed' : z >= 2.24 ? 'the opposite is true' : 'not confirmed'}</b>`;
    };
    const devs = done.filter((t) => t.devLaunches);
    const mass = (t) => t.devLaunches >= 5000;
    const at5 = done.filter((t) => finished(t.entry5));
    const x5 = (t) => t.entry5.price / t.entry.price; // about 4 minutes after the entry
    const joins = (a, b) => done.filter((t) => t.second && finished(t.second.entry) && t.second.at - t.at >= a * 60_000 && t.second.at - t.at < b * 60_000).map((t) => t.second.entry);
    // $100 on every token, 3% costs, out at 10x or after 24h; with a cut, out at 5 min unless it is up enough.
    const perTrade = (cut) => {
      const v = at5.map((t) => 97 * (x5(t) < cut ? x5(t) : t.entry.peakX >= 10 ? 10 : t.entry.lastX) - 100);
      const avg = Math.round(v.reduce((a, b) => a + b, 0) / v.length);
      return `${avg < 0 ? '-' : '+'}$${Math.abs(avg)}`;
    };
    lines.push('', '<b>Big runners rarely come from these</b>',
      lead('Down 30%+ after 5 min', entries(at5.filter((t) => x5(t) <= 0.7)), entries(at5.filter((t) => x5(t) > 0.7)), 10),
      lead('Dev with 5,000+ launches', entries(devs.filter(mass)), entries(devs.filter((t) => !mass(t))), 10));
    if (at5.length) lines.push('', '<b>$100 on every token, out at 10x or 24h</b>', `Hold them all: ${perTrade(0)} a trade`, `Cut at 5 min if down 30%+: ${perTrade(0.7)}`, `Cut at 5 min unless up 50%+: ${perTrade(1.5)}`);

    const found = [];
    const row = (sign, label, yes, no) => {
      const said = [5, 10].map((x) => {
        const z = gap(yes, no, x);
        // |z| 3.3 is 1 in 1,000 for a single test, so about 1 in 20 over all of them.
        const v = z >= 3.3 ? 'better' : z <= -3.3 ? 'worse' : null;
        if (v) found.push(`${sign} ${label} is ${v} at ${x}x`);
        return `${pct(yes, x)} vs ${pct(no, x)}`;
      });
      return `${label}: ${said.join(' · ')} (${yes.length}/${no.length})`;
    };
    lines.push('', '<b>Every cutoff</b>: at or above vs below, hit 5x · hit 10x');
    for (const [sign, of, cuts] of CUTS) {
      const known = done.filter((t) => of(t) != null);
      lines.push('', `<b>${sign}</b>`);
      for (const c of cuts) {
        const [min, label] = Array.isArray(c) ? c : [c, String(c)];
        lines.push(row(sign, `${label}+`, entries(known.filter((t) => of(t) >= min)), entries(known.filter((t) => of(t) < min))));
      }
    }
    lines.push('', '<b>2nd wallet joins</b> (a minute after it, vs a first buy)');
    for (const [a, b, label] of BANDS) lines.push(row('2nd wallet', label, joins(a, b), base));
    lines.push('', found.length ? `Beats luck across ${TESTS} tests: ${found.join(' · ')}` : `None of the ${TESTS} cutoff tests beats luck${over ? '.' : ' yet.'}`);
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
