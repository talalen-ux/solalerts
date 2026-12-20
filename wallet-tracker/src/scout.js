import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fetchJson, rpcHttp, limiter, log, sleep } from './util.js';
import { findProgramAddress, b58decode } from './devcheck.js';

/**
 * Daily wallet scout. Finds wallets worth copying that we don't track yet, and posts them for a human
 * to decide (it never adds a wallet itself).
 *
 *  1. Runners: tokens from any launchpad on GeckoTerminal's trending list that are under 30h old (so a free RPC
 *     still has their whole history) and already worth $100K+, biggest first. Wash-traded tokens (volume > 50x market cap) are skipped.
 *  2. Early buyers by choice: wallets that bought 30 s to 30 min after launch. The first seconds are left
 *     out on purpose: launch-block buyers are snipers that buy every launch (see README "Scout").
 *  3. Memory: hits are kept 7 days, so a wallet early on runners on different days still adds up.
 *  4. Vetting: recent trades on the free RPC. Bots (busy, or 60+ new tokens a day) and wallets losing
 *     SOL are dropped. Wallets that bought the same runner in the same block are flagged as one owner.
 * Uses no Helius credits: GeckoTerminal plus FREE_RPC_URL.
 */
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const WSOL = 'So11111111111111111111111111111111111111112';
const STABLE = new Set([WSOL, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
const DAY = 86400_000;

export const SCOUT_RULES = {
  runners: 8, // runners checked per day
  minMcap: 100_000, // a pump.fun token that graduated and still holds $100K+ (24h change misses runners that already pulled back)
  maxAgeH: 30,
  minLiq: 15_000,
  minVol: 150_000,
  maxVolToMcap: 50,
  windowSec: [30, 1800], // "early by choice": 30 s to 30 min after launch
  readsPerRunner: 400,
  minBuySol: 0.2, // dust buys say nothing about conviction
  sigPages: 120, // 120,000 pool transactions at most (busy Raydium pools) before giving up
  keepDays: 7,
  maxTxPerHour: 40,
  maxTokensPerDay: 60,
  minNetSol: 0.5,
  report: 6,
};

/** A buy of `mint` by the transaction's signer: { w, tokens, sol, slot, at } or null. */
export function parseBuy(tx, mint) {
  const m = tx?.transaction?.message;
  if (!m || tx.meta?.err) return null;
  const keys = (m.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
  const w = keys[0];
  const amt = (list) => (list || []).filter((b) => b.mint === mint && b.owner === w).reduce((s, b) => s + Number(b.uiTokenAmount?.uiAmount || 0), 0);
  const tokens = amt(tx.meta.postTokenBalances) - amt(tx.meta.preTokenBalances);
  if (!(tokens > 0)) return null;
  const sol = (tx.meta.preBalances[0] - tx.meta.postBalances[0]) / 1e9;
  return { w, tokens, sol, slot: tx.slot, at: (tx.blockTime || 0) * 1000 };
}

/** Trading profile from a wallet's recent transactions (signer = wallet). */
export function profile(w, txs, sigs) {
  const per = new Map(); // mint -> { bought, sol }
  let netSol = 0, swaps = 0;
  for (const tx of txs) {
    const m = tx?.transaction?.message;
    if (!m || tx.meta?.err) continue;
    const keys = (m.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey)).concat(tx.meta.loadedAddresses?.writable || [], tx.meta.loadedAddresses?.readonly || []);
    const i = keys.indexOf(w);
    if (i < 0) continue;
    const bal = (list) => {
      const o = new Map();
      for (const b of list || []) if (b.owner === w && b.mint !== WSOL) o.set(b.mint, (o.get(b.mint) || 0) + Number(b.uiTokenAmount?.uiAmount || 0));
      return o;
    };
    const pre = bal(tx.meta.preTokenBalances), post = bal(tx.meta.postTokenBalances);
    const changed = [...new Set([...pre.keys(), ...post.keys()])].filter((k) => (post.get(k) || 0) !== (pre.get(k) || 0));
    if (!changed.length) continue;
    const dSol = (tx.meta.postBalances[i] - tx.meta.preBalances[i]) / 1e9;
    swaps++;
    netSol += dSol;
    for (const k of changed) {
      const d = per.get(k) || { bought: false, sol: 0 };
      if ((post.get(k) || 0) > (pre.get(k) || 0)) d.bought = true;
      d.sol += dSol / changed.length;
      per.set(k, d);
    }
  }
  const times = (sigs || []).map((s) => s.blockTime).filter(Boolean);
  const hours = times.length > 1 ? (Math.max(...times) - Math.min(...times)) / 3600 : 0;
  const bought = [...per.values()].filter((d) => d.bought);
  // Tokens a day from the transactions read; tx/h from the whole signature list.
  const readHours = (() => {
    const t = txs.map((x) => x?.blockTime).filter(Boolean);
    return t.length > 1 ? (Math.max(...t) - Math.min(...t)) / 3600 : 0;
  })();
  return {
    swaps,
    netSol: Math.round(netSol * 100) / 100,
    tokens: bought.length,
    tokensPerDay: readHours > 0.5 ? Math.round((bought.length / readHours) * 24) : bought.length,
    winRate: bought.length ? Math.round((bought.filter((d) => d.sol > 0).length / bought.length) * 100) : 0,
    txPerHour: hours > 0 ? Math.round((sigs.length / hours) * 10) / 10 : sigs?.length || 0,
    hours: Math.round(readHours),
  };
}

/** Why a profile is not worth copying, or null. */
export function rejectReason(p, r = SCOUT_RULES) {
  if (p.txPerHour > r.maxTxPerHour) return 'bot (busy)';
  if (p.tokensPerDay > r.maxTokensPerDay) return 'bot (buys everything)';
  if (p.swaps < 3) return 'too few trades';
  if (p.netSol < r.minNetSol) return 'not profitable';
  return null;
}

/** Candidates from 7-day memory: wallets early on 2+ different runners first, then by entry. */
export function rank(memory, { tracked = new Set(), now = Date.now(), keepDays = SCOUT_RULES.keepDays } = {}) {
  const out = [];
  for (const [w, hits] of Object.entries(memory)) {
    if (tracked.has(w)) continue;
    const recent = hits.filter((h) => now - h.at < keepDays * DAY);
    const mints = new Set(recent.map((h) => h.mint));
    if (!mints.size) continue;
    const medMc = recent.map((h) => h.mcUsd || 0).sort((a, b) => a - b)[Math.floor(recent.length / 2)];
    out.push({ w, runners: mints.size, hits: recent, medMc });
  }
  return out.sort((a, b) => b.runners - a.runners || a.medMc - b.medMc);
}

/** Same-block buys on a shared runner: likely one owner (or one copy bot). */
export function sameOwnerPairs(cands) {
  const pairs = [];
  for (let i = 0; i < cands.length; i++)
    for (let j = i + 1; j < cands.length; j++) {
      const a = cands[i], b = cands[j];
      const shared = a.hits.filter((h) => b.hits.some((g) => g.mint === h.mint && Math.abs(g.slot - h.slot) <= 1));
      if (shared.length) pairs.push([a.w, b.w]);
    }
  return pairs;
}

export function createScout({ dataDir, rpcUrl, post, tracked = () => new Set(), solUsd = () => 0, onPicks = null, rules = SCOUT_RULES, hourUtc = 13 }) {
  const file = join(dataDir, 'scout.json');
  let state = { memory: {}, lastRun: 0, lastReport: null };
  try { state = { ...state, ...JSON.parse(readFileSync(file, 'utf8')) }; } catch { /* first run */ }
  const save = () => {
    try { mkdirSync(dataDir, { recursive: true }); writeFileSync(file, JSON.stringify(state)); } catch (e) { log(`[scout] save: ${e.message}`); }
  };
  const limit = limiter(6);
  const rpc = (method, params) => limit(async () => {
    for (let i = 0; i < 4; i++) {
      try { return await rpcHttp(rpcUrl, method, params, 15_000); } catch { await sleep(700 * (i + 1)); }
    }
    return null;
  });
  const getTx = (sig) => rpc('getTransaction', [sig, { encoding: 'json', maxSupportedTransactionVersion: 1 }]);

  async function runners() {
    const seen = new Map();
    for (let page = 1; page <= 5; page++) {
      const j = await fetchJson(`https://api.geckoterminal.com/api/v2/networks/solana/trending_pools?duration=24h&page=${page}`, { timeout: 10_000, headers: { accept: 'application/json' } }).catch(() => null);
      for (const p of j?.data || []) {
        const a = p.attributes, mint = p.relationships?.base_token?.data?.id?.split('_')[1];
        if (!mint || seen.has(mint) || STABLE.has(mint)) continue;
        const mc = Number(a.market_cap_usd || a.fdv_usd || 0), vol = Number(a.volume_usd?.h24 || 0), liq = Number(a.reserve_in_usd || 0);
        const ageH = (Date.now() - Date.parse(a.pool_created_at)) / 3600_000;
        const gain = Number(a.price_change_percentage?.h24 || 0);
        if (mc < rules.minMcap || liq < rules.minLiq || vol < rules.minVol || !(ageH <= rules.maxAgeH) || (mc && vol / mc > rules.maxVolToMcap)) continue;
        seen.set(mint, { mint, sym: a.name.split(' / ')[0], gain, mc });
      }
      await sleep(3000); // GeckoTerminal: ~30 calls a minute
    }
    return [...seen.values()].sort((a, b) => b.mc - a.mc).slice(0, rules.runners);
  }

  /** Every signature of `addr` back to its first, or null if there are more than the page cap allows. */
  async function history(addr) {
    let before;
    const sigs = [];
    for (let p = 0; p < rules.sigPages; p++) {
      const page = await rpc('getSignaturesForAddress', [addr, { limit: 1000, ...(before ? { before } : {}) }]);
      if (!page?.length) return sigs.length ? { sigs, oldest: sigs[sigs.length - 1] } : null;
      sigs.push(...page);
      before = page[page.length - 1].signature;
      if (page.length < 1000) return { sigs, oldest: page[page.length - 1] };
    }
    return null;
  }

  /**
   * Where the token first traded: DexScreener's oldest pair for it (a pump.fun curve, a Raydium CPMM or
   * LaunchLab pool, a Meteora pool...). That pool's history starts at launch and holds every early trade,
   * so the scout reads exactly one known account instead of trying addresses.
   */
  async function launchVenue(mint) {
    const pairs = await fetchJson(`https://api.dexscreener.com/token-pairs/v1/solana/${mint}`, { timeout: 8000 }).catch(() => null);
    const first = (Array.isArray(pairs) ? pairs : []).filter((p) => p.pairAddress && p.pairCreatedAt).sort((a, b) => a.pairCreatedAt - b.pairCreatedAt)[0];
    if (!first) return null;
    // A PumpSwap pool is where a pump.fun curve graduates to; the launch itself happened on the curve,
    // which DexScreener sometimes no longer lists. The curve address is fixed by the mint, so read that.
    if (first.dexId === 'pumpswap') return { account: findProgramAddress([Buffer.from('bonding-curve'), b58decode(mint)], PUMP), venue: 'pumpfun curve' };
    return { account: first.pairAddress, venue: [first.dexId, ...(first.labels || [])].join(' ') };
  }

  /** Early-by-choice buyers of one runner, read from the pool it launched in. */
  async function earlyBuyers(r) {
    const v = await launchVenue(r.mint);
    if (!v) return { ...r, skipped: 'no pool on DexScreener' };
    const h = await history(v.account);
    if (!h) return { ...r, venue: v.venue, skipped: `${v.venue} pool too busy to read back to launch` };
    const { sigs, oldest } = h;
    const launch = oldest.blockTime * 1000;
    const inWindow = sigs
      .filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= launch + rules.windowSec[0] * 1000 && s.blockTime * 1000 <= launch + rules.windowSec[1] * 1000)
      .reverse();
    const step = Math.max(1, inWindow.length / rules.readsPerRunner);
    const pick = [];
    for (let i = 0; i < inWindow.length && pick.length < rules.readsPerRunner; i += step) pick.push(inWindow[Math.floor(i)]);
    const txs = await Promise.all(pick.map((s) => getTx(s.signature)));
    const buyers = new Map();
    const sol = solUsd();
    for (const tx of txs) {
      const b = parseBuy(tx, r.mint);
      if (!b || buyers.has(b.w) || b.sol < rules.minBuySol) continue;
      buyers.set(b.w, { ...b, sec: Math.round((b.at - launch) / 1000), mcUsd: sol ? Math.round((b.sol / b.tokens) * 1e9 * sol) : null });
    }
    return { ...r, venue: v.venue, launch, buyers: [...buyers.values()] };
  }

  async function vet(w) {
    const sigs = (await rpc('getSignaturesForAddress', [w, { limit: 1000 }])) || [];
    const txs = await Promise.all(sigs.filter((s) => !s.err).slice(0, 150).map((s) => getTx(s.signature)));
    return profile(w, txs.filter(Boolean), sigs);
  }

  async function run() {
    const t0 = Date.now();
    const list = await runners();
    const done = [];
    for (const r of list) {
      const res = await earlyBuyers(r).catch((e) => ({ ...r, skipped: e.message }));
      done.push(res);
      for (const b of res.buyers || []) {
        const hits = (state.memory[b.w] ||= []);
        if (!hits.some((h) => h.mint === r.mint)) hits.push({ mint: r.mint, sym: r.sym, at: Date.now(), sec: b.sec, slot: b.slot, mcUsd: b.mcUsd, sol: Math.round(b.sol * 100) / 100 });
      }
    }
    // Forget hits older than 7 days.
    for (const [w, hits] of Object.entries(state.memory)) {
      const keep = hits.filter((h) => Date.now() - h.at < rules.keepDays * DAY);
      if (keep.length) state.memory[w] = keep; else delete state.memory[w];
    }
    const ranked = rank(state.memory, { tracked: tracked() });
    // Vet the best 40: wallets on 2+ runners first, then single-runner wallets that got in cheapest.
    const vetted = [];
    for (const c of ranked.slice(0, 40)) {
      const p = await vet(c.w).catch(() => null);
      if (!p) continue;
      const why = rejectReason(p, rules);
      if (!why) vetted.push({ ...c, p });
      if (vetted.length >= rules.report * 2) break;
    }
    vetted.sort((a, b) => b.runners - a.runners || b.p.netSol - a.p.netSol);
    // Wallets that bought a runner in the same block are probably one owner: keep the best one, list the rest.
    const pairs = sameOwnerPairs(vetted);
    const top = [];
    for (const c of vetted) {
      if (top.length >= rules.report) break;
      const twin = top.find((t) => pairs.some((p) => p.includes(t.w) && p.includes(c.w)));
      if (twin) (twin.twins ||= []).push(c.w);
      else top.push(c);
    }
    const watched = onPicks ? onPicks(top) : [];
    state.lastRun = Date.now();
    state.lastReport = report(done, top, ranked.length, Math.round((Date.now() - t0) / 60_000), watched);
    save();
    log(`[scout] ${done.length} runners, ${ranked.length} early wallets, ${top.length} passed`);
    return state.lastReport;
  }

  function report(done, top, seen, mins, watched = []) {
    const ok = done.filter((d) => d.buyers);
    const lines = [
      '<b>🔎 Daily wallet scout</b>',
      `Runners checked: ${ok.map((d) => `$${esc(d.sym)} (${esc(d.venue)})`).join(', ') || 'none'}`,
      ...done.filter((d) => !d.buyers).map((d) => `Skipped $${esc(d.sym)}: ${esc(d.skipped)}`),
      `${seen} early buyers in memory (7 days) · bots and losing wallets dropped`,
      '',
    ];
    if (!top.length) lines.push('No wallet passed today. Nothing to add.');
    top.forEach((c, i) => {
      const with_ = (c.twins || []).map((w) => w.slice(0, 6));
      const entries = c.hits.map((h) => `$${esc(h.sym)} ${h.mcUsd ? `@ $${fmtK(h.mcUsd)}` : ''} +${Math.round(h.sec / 60)}m`).join(', ');
      lines.push(
        `${i + 1}. <code>${c.w}</code>`,
        `   Early on ${c.runners} runner${c.runners > 1 ? 's' : ''}: ${entries}`,
        `   Recent trades (${c.p.hours}h): ${c.p.netSol >= 0 ? '+' : ''}${c.p.netSol} SOL · ${c.p.winRate}% of tokens in profit · ${c.p.tokensPerDay} tokens/day` +
          (with_.length ? `\n   ⚠️ Probably the same owner as ${with_.join(', ')} (bought in the same block)` : ''),
        ''
      );
    });
    if (watched.length) lines.push(`👀 Watching ${watched.length} of them read-only for 7 days (no alerts): /watching shows how they do.`);
    lines.push('Nothing was added to the tracked list. To track one, add it to wallets.csv.', `<i>Took ${mins} min.</i>`);
    return lines.join('\n');
  }

  let timer = null;
  let running = false;
  async function tick() {
    const now = new Date();
    const due = now.getUTCHours() === hourUtc && Date.now() - state.lastRun > 20 * 3600_000;
    if (!due || running) return;
    running = true;
    try {
      const text = await run();
      if (text) post(text);
    } catch (e) {
      log(`[scout] ${e.message}`);
    } finally {
      running = false;
    }
  }
  return {
    earlyBuyers,
    vet,
    start() {
      timer = setInterval(tick, 10 * 60_000);
      timer.unref?.();
      tick();
    },
    /** Last report, or null before the first run. */
    last: () => state.lastReport,
    get running() { return running; },
    runNow: async () => {
      if (running) return null;
      running = true;
      try { return await run(); } finally { running = false; }
    },
  };
}

const esc = (s) => String(s ?? '').replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
const fmtK = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : `${Math.round(n / 1000)}K`);
