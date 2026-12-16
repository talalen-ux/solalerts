// Master-prompt analysis: Part 1 ranks tracked traders, Part 2 compares winning vs flopped tokens.
// Free data only: Solana public RPC (or SOLANA_RPC_URL), DexScreener, GeckoTerminal, rugcheck.
// Usage: node research/analyze.mjs   (env: DAYS=5 MAX_SIGS=600 SOLANA_RPC_URL=...)
// Caches raw data in research/cache/ so re-runs only fetch what is missing.
import { loadWallets } from '../src/wallets.js';
import { parseSolanaTrade } from '../src/solana.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, 'cache');
mkdirSync(CACHE, { recursive: true });
const DAYS = Number(process.env.DAYS || 5);
const MAX_SIGS = Number(process.env.MAX_SIGS || 600);
const TAG = process.env.TAG ? `-${process.env.TAG}` : '';
const WALLETS_FILE = process.env.WALLETS || join(HERE, '..', 'wallets.csv');
const RPC = process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com';
const NOW = Date.now();
const START = NOW - DAYS * 86400_000;
const COPY_DELAY_HAIRCUT = 0.10; // copier assumed to enter 10% worse than the wallet (latency + impact)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a);

async function rpc(method, params) {
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(25000) });
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch { await sleep(700 * (i + 1)); }
  }
  return null;
}
async function getJson(url, tries = 5) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20000) });
      if (r.status === 429) { await sleep(5000 * (i + 1)); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch { await sleep(1500); }
  }
  return null;
}
const cached = async (name, fn) => {
  const f = join(CACHE, name);
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const v = await fn();
  writeFileSync(f, JSON.stringify(v));
  return v;
};
const median = (a) => { const s = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const wilson = (k, n, z = 1.64) => { if (!n) return 0; const p = k / n; return (p + z * z / (2 * n) - z * Math.sqrt((p * (1 - p) + z * z / (4 * n)) / n)) / (1 + z * z / n); };
const f$ = (v) => v == null ? '?' : `${v < 0 ? '-' : ''}$${Math.abs(v) >= 1e6 ? (Math.abs(v) / 1e6).toFixed(2) + 'M' : Math.abs(v) >= 1e3 ? (Math.abs(v) / 1e3).toFixed(1) + 'K' : Math.abs(v).toFixed(0)}`;
const fx = (v) => v == null ? '?' : `${v >= 10 ? v.toFixed(0) : v.toFixed(2)}x`;
const fp = (v) => v == null ? '?' : `${Math.round(v * 100)}%`;
const fdur = (ms) => ms == null ? '?' : ms < 3600_000 ? `${Math.round(ms / 60000)}m` : ms < 86400_000 ? `${(ms / 3600_000).toFixed(1)}h` : `${(ms / 86400_000).toFixed(1)}d`;

// ---------- 1. trades of every tracked Solana wallet ----------
const sol = (await getJson('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd'))?.solana?.usd;
if (!sol) throw new Error('no SOL price');
const { solana } = loadWallets(WALLETS_FILE);
const day = new Date(NOW).toISOString().slice(0, 10);
const trades = await cached(`trades-${day}-${DAYS}d${TAG}.json`, async () => {
  const out = [];
  let done = 0;
  const list = [...solana];
  await Promise.all(Array.from({ length: 6 }, async (_, k) => {
    for (let i = k; i < list.length; i += 6) {
      const [addr, name] = list[i];
      let before, n = 0;
      outer: while (n < MAX_SIGS) {
        const sigs = (await rpc('getSignaturesForAddress', [addr, { limit: 100, before }])) || [];
        if (!sigs.length) break;
        for (const s of sigs) {
          if (s.blockTime && s.blockTime * 1000 < START) break outer;
          n++;
          if (s.err) continue;
          const tx = await rpc('getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
          const t = tx && parseSolanaTrade(tx, addr);
          if (t) out.push({ who: name.trim().toLowerCase(), name, addr, side: t.side, token: t.token, amount: t.amount, usd: t.spent.symbol === 'SOL' ? t.spent.amount * sol : t.spent.amount, at: tx.blockTime * 1000, sig: s.signature });
        }
        before = sigs.at(-1).signature;
        if (sigs.length < 100) break;
      }
      if (++done % 10 === 0) say(`wallets ${done}/${list.length}, trades ${out.length}`);
    }
  }));
  return out;
});
say(`${trades.length} trades in ${DAYS}d across ${new Set(trades.map((t) => t.who)).size} people, SOL $${sol}`);

// ---------- 2. token data: DexScreener now + GeckoTerminal 15m candles ----------
const tokens = [...new Set(trades.filter((t) => t.side === 'buy').map((t) => t.token))];
const tokData = await cached(`tokens-${day}-${DAYS}d${TAG}.json`, async () => {
  const out = {};
  for (let i = 0; i < tokens.length; i += 30) {
    const batch = tokens.slice(i, i + 30);
    const ds = await getJson(`https://api.dexscreener.com/tokens/v1/solana/${batch.join(',')}`);
    for (const p of Array.isArray(ds) ? ds : []) {
      const t = p.baseToken?.address;
      if (!batch.includes(t)) continue;
      const o = (out[t] ||= { pairs: [] });
      o.pairs.push({ addr: p.pairAddress, dex: p.dexId, liq: p.liquidity?.usd || 0, created: p.pairCreatedAt, price: Number(p.priceUsd) || null, mcap: p.marketCap || p.fdv || null, symbol: p.baseToken.symbol, socials: (p.info?.socials?.length || 0) + (p.info?.websites?.length || 0) });
    }
    await sleep(250);
  }
  say(`dexscreener: ${Object.keys(out).length}/${tokens.length} tokens have pairs`);
  let k = 0;
  for (const [t, o] of Object.entries(out)) {
    const best = o.pairs.sort((a, b) => b.liq - a.liq)[0];
    Object.assign(o, { symbol: best.symbol, price: best.price, mcap: best.mcap, liq: best.liq, dex: best.dex, socials: Math.max(...o.pairs.map((p) => p.socials)), created: Math.min(...o.pairs.map((p) => p.created || Infinity)) });
    o.supply = best.price && best.mcap ? best.mcap / best.price : null;
    const c = await getJson(`https://api.geckoterminal.com/api/v2/networks/solana/pools/${best.addr}/ohlcv/minute?aggregate=15&limit=1000&currency=usd&token=${t}`);
    o.candles = (c?.data?.attributes?.ohlcv_list || []).map((x) => [x[0] * 1000, x[4]]).sort((a, b) => a[0] - b[0]); // [ts, close]
    const rc = await getJson(`https://api.rugcheck.xyz/v1/tokens/${t}/report/summary`, 2);
    o.rug = rc ? { score: rc.score_normalised, danger: (rc.risks || []).filter((r) => r.level === 'danger').map((r) => r.name), lp: rc.lpLockedPct } : null;
    if (++k % 25 === 0) say(`candles ${k}/${Object.keys(out).length}`);
    await sleep(2100); // GeckoTerminal free tier ~30 calls/min
  }
  return out;
});

// Close-based peak (robust to single-candle wicks) within 24h after `at`.
function peakAfter(token, at, entry) {
  const c = tokData[token]?.candles;
  if (!c?.length || !(entry > 0)) return null;
  let peak = 0, seen = false;
  for (const [ts, close] of c) if (ts >= at - 15 * 60_000 && ts <= at + 86400_000) { seen = true; if (close > peak) peak = close; }
  if (!seen) return null;
  const m = peak / entry;
  return m > 500 ? null : m; // >500x from a 15m close is almost always bad price data
}
function priceAround(token, at) {
  const c = tokData[token]?.candles;
  if (!c?.length) return null;
  let best = null;
  for (const [ts, close] of c) if (ts <= at) best = close; else break;
  return best;
}

// ---------- PART 1: rank the traders ----------
const people = new Map();
for (const t of trades.sort((a, b) => a.at - b.at)) {
  let p = people.get(t.who);
  if (!p) people.set(t.who, (p = { name: t.name, toks: new Map(), n: 0, buysUsd: [] }));
  p.n++;
  let k = p.toks.get(t.token);
  if (!k) p.toks.set(t.token, (k = { cost: 0, bought: 0, proceeds: 0, sold: 0, sells: 0, first: null, last: null, firstBuy: null }));
  if (t.side === 'buy') {
    k.cost += t.usd; k.bought += t.amount; p.buysUsd.push(t.usd);
    k.first ??= t.at; k.firstBuy ??= t;
  } else if (k.bought > 0) {
    const q = Math.min(t.amount, k.bought - k.sold);
    if (q > 0) { k.sold += q; k.proceeds += t.usd * (q / t.amount); k.sells++; k.last = t.at; }
  }
}
const ranked = [];
for (const [who, p] of people) {
  const closed = [], peaks = [], entryMcaps = [], holds = [], caps = [], open = [];
  let realized = 0, unreal = 0, gross = 0, loss = 0, wins = 0, scaled = 0, roundTrip = 0, hit2 = 0, hit5 = 0, withPeak = 0;
  for (const [tok, k] of p.toks) {
    if (!(k.bought > 0) || !(k.cost > 0)) continue;
    const entry = k.cost / k.bought;
    const pk = peakAfter(tok, k.first, entry);
    if (pk != null) { withPeak++; peaks.push(pk); if (pk >= 2) hit2++; if (pk >= 5) hit5++; }
    const sup = tokData[tok]?.supply;
    if (sup) entryMcaps.push(entry * sup);
    const frac = k.sold / k.bought;
    const costSold = k.cost * frac;
    if (k.sold > 0) { realized += k.proceeds - costSold; if (k.proceeds > costSold) gross += k.proceeds - costSold; else loss += costSold - k.proceeds; }
    const rest = k.bought - k.sold;
    const px = tokData[tok]?.price;
    if (rest > 0 && px) unreal += rest * px - (k.cost - costSold);
    if (frac >= 0.9) {
      const rm = k.proceeds / costSold;
      closed.push(rm);
      if (rm > 1) wins++;
      if (k.sells >= 2) scaled++;
      if (pk != null && pk >= 2 && rm < 1) roundTrip++;
      if (pk) caps.push(Math.min(1, rm / pk));
      holds.push(k.last - k.first);
    } else open.push(tok);
  }
  const nClosed = closed.length;
  const pf = loss > 0 ? gross / loss : gross > 0 ? 9.99 : 0;
  const slipAdj = median(closed.map((m) => m / (1 + COPY_DELAY_HAIRCUT)));
  const days = Math.max(1, DAYS);
  const tradesPerDay = p.n / days;
  const medHold = median(holds);
  const flags = [];
  if (tradesPerDay > 150) flags.push('bot-like volume');
  if (medHold != null && medHold < 120_000 && nClosed >= 5) flags.push('flips <2m (exit-liquidity risk)');
  const snipes = [...p.toks.entries()].filter(([tok, k]) => k.first && tokData[tok]?.created && k.first - tokData[tok].created < 5_000).length;
  if (snipes >= 3) flags.push(`${snipes} buys <5s after pair creation (sniper/bundle?)`);
  const score = wilson(wins, nClosed) * Math.min(pf, 5) * (slipAdj && slipAdj > 1 ? 1 : 0.5);
  let verdict = 'WATCH';
  if (nClosed >= 5 && realized > 0 && pf >= 1.5 && wilson(wins, nClosed) >= 0.3 && !flags.some((f) => f.startsWith('bot'))) verdict = 'COPY';
  if (nClosed >= 5 && (realized < 0 && pf < 0.7)) verdict = 'DROP';
  if (flags.some((f) => f.startsWith('bot'))) verdict = verdict === 'COPY' ? 'WATCH' : verdict;
  ranked.push({ who, name: p.name, trades: p.n, tokens: p.toks.size, nClosed, wins, winRate: nClosed ? wins / nClosed : null, realized, unreal, realMult: median(closed), peak: median(peaks), capture: median(caps), entryMcap: median(entryMcaps), hold: medHold, scaledPct: nClosed ? scaled / nClosed : null, roundTrip, hit2: withPeak ? hit2 / withPeak : null, hit5: withPeak ? hit5 / withPeak : null, withPeak, slipAdj, pf, score, flags, verdict, medBuy: median(p.buysUsd) });
}
ranked.sort((a, b) => b.score - a.score || b.realized - a.realized);
const tierOf = new Map(ranked.map((r) => [r.who, r.verdict]));

// ---------- PART 2: winners vs control ----------
const firstBuy = new Map(); // token -> first tracked buy
const buyersOf = new Map();
for (const t of trades.filter((t) => t.side === 'buy').sort((a, b) => a.at - b.at)) {
  if (!firstBuy.has(t.token)) firstBuy.set(t.token, t);
  const b = buyersOf.get(t.token) || new Map();
  if (!b.has(t.who)) b.set(t.who, t.at);
  buyersOf.set(t.token, b);
}
const rows = [];
for (const [tok, fb] of firstBuy) {
  const d = tokData[tok];
  if (!d || !(fb.amount > 0) || fb.usd < 10) continue;
  const entry = fb.usd / fb.amount;
  const pk = peakAfter(tok, fb.at, entry);
  if (pk == null) continue;
  const buyers = [...(buyersOf.get(tok) || new Map())].filter(([, at]) => at - fb.at <= 86400_000).sort((a, b) => a[1] - b[1]);
  const p = people.get(fb.who);
  const pre = priceAround(tok, fb.at - 3600_000), atE = priceAround(tok, fb.at);
  rows.push({
    token: tok, symbol: d.symbol, at: fb.at, first: fb.name, peak: pk,
    cls: pk >= 3 ? 'win' : pk < 1.2 ? 'flop' : 'mid',
    entryMcap: d.supply ? entry * d.supply : null,
    minsSinceLaunch: d.created && isFinite(d.created) ? (fb.at - d.created) / 60000 : null,
    nBuyers: buyers.length,
    secsTo2nd: buyers.length >= 2 ? (buyers[1][1] - buyers[0][1]) / 1000 : null,
    copyTier: buyers.some(([w]) => tierOf.get(w) === 'COPY'),
    firstTier: tierOf.get(fb.who) || 'WATCH',
    conviction: p && median(p.buysUsd) ? fb.usd / median(p.buysUsd) : null,
    hour: new Date(fb.at).getUTCHours(),
    pad: tok.endsWith('pump') ? 'pump.fun' : tok.endsWith('bonk') ? 'bonk' : 'other',
    dex: d.dex, socials: d.socials > 0,
    rugDanger: d.rug ? d.rug.danger.length > 0 : null,
    momentum1h: pre && atE ? atE / pre - 1 : null,
    buyUsd: fb.usd,
  });
}
const W = rows.filter((r) => r.cls === 'win'), F = rows.filter((r) => r.cls === 'flop');
const base = W.length / Math.max(1, W.length + F.length);
const FEATURES = {
  'Entry market cap': (r) => r.entryMcap == null ? null : r.entryMcap < 20e3 ? '<$20K' : r.entryMcap < 100e3 ? '$20K-100K' : r.entryMcap < 1e6 ? '$100K-1M' : '>$1M',
  'Time since launch': (r) => r.minsSinceLaunch == null ? null : r.minsSinceLaunch < 10 ? '<10m' : r.minsSinceLaunch < 60 ? '10-60m' : r.minsSinceLaunch < 1440 ? '1-24h' : '>1d',
  'Tracked wallets in (wallet overlap)': (r) => r.nBuyers >= 3 ? '3+' : r.nBuyers === 2 ? '2' : '1',
  'Time to 2nd tracked buyer': (r) => r.secsTo2nd == null ? 'no 2nd' : r.secsTo2nd < 600 ? '<10m' : r.secsTo2nd < 3600 ? '10-60m' : '>1h',
  'COPY-tier wallet involved': (r) => r.copyTier ? 'yes' : 'no',
  'First buyer tier': (r) => r.firstTier,
  'Buyer conviction (size vs usual)': (r) => r.conviction == null ? null : r.conviction >= 2 ? '2x+ usual' : r.conviction >= 0.75 ? 'usual' : 'small',
  'Buy size': (r) => r.buyUsd < 100 ? '<$100' : r.buyUsd < 500 ? '$100-500' : r.buyUsd < 2000 ? '$500-2K' : '$2K+',
  'Launchpad': (r) => r.pad,
  'Socials listed': (r) => r.socials ? 'yes' : 'no',
  'Rugcheck danger flag (now)': (r) => r.rugDanger == null ? null : r.rugDanger ? 'yes' : 'no',
  'Momentum 1h before entry': (r) => r.momentum1h == null ? null : r.momentum1h > 1 ? '>+100%' : r.momentum1h > 0.2 ? '+20-100%' : r.momentum1h > -0.2 ? 'flat' : 'falling',
  'Hour of entry (UTC)': (r) => r.hour < 6 ? '00-06' : r.hour < 12 ? '06-12' : r.hour < 18 ? '12-18' : '18-24',
};
const lifts = [];
for (const [feat, fn] of Object.entries(FEATURES)) {
  const b = new Map();
  for (const r of [...W, ...F]) { const v = fn(r); if (v == null) continue; const o = b.get(v) || { w: 0, f: 0 }; r.cls === 'win' ? o.w++ : o.f++; b.set(v, o); }
  for (const [v, o] of b) { const n = o.w + o.f; lifts.push({ feat, v, w: o.w, f: o.f, n, rate: o.w / n, lift: base ? o.w / n / base : null }); }
}
// Rules: pairs of buckets, built on the older part of the window, tested on the newest 30%.
const sorted = [...W, ...F].sort((a, b) => a.at - b.at);
const cut = sorted[Math.floor(sorted.length * 0.7)]?.at ?? NOW;
const train = sorted.filter((r) => r.at < cut), test = sorted.filter((r) => r.at >= cut);
const conds = lifts.filter((l) => l.n >= 5 && l.lift > 1.1).map((l) => ({ name: `${l.feat} = ${l.v}`, fn: (r) => FEATURES[l.feat](r) === l.v }));
const evalRule = (fns, set) => { const m = set.filter((r) => fns.every((f) => f(r))); const w = m.filter((r) => r.cls === 'win').length; return { n: m.length, w, rate: m.length ? w / m.length : null }; };
const rules = [];
for (let i = 0; i < conds.length; i++) for (let j = i + 1; j < conds.length; j++) {
  if (conds[i].name.split(' = ')[0] === conds[j].name.split(' = ')[0]) continue;
  const tr = evalRule([conds[i].fn, conds[j].fn], train);
  if (tr.n < 4) continue;
  rules.push({ name: `${conds[i].name} AND ${conds[j].name}`, fns: [conds[i].fn, conds[j].fn], tr, te: evalRule([conds[i].fn, conds[j].fn], test), all: evalRule([conds[i].fn, conds[j].fn], sorted) });
}
for (const c of conds) { const tr = evalRule([c.fn], train); if (tr.n >= 5) rules.push({ name: c.name, fns: [c.fn], tr, te: evalRule([c.fn], test), all: evalRule([c.fn], sorted) }); }
rules.sort((a, b) => wilson(b.tr.w, b.tr.n) - wilson(a.tr.w, a.tr.n));
const trainBase = train.filter((r) => r.cls === 'win').length / Math.max(1, train.length);
const testBase = test.filter((r) => r.cls === 'win').length / Math.max(1, test.length);

// ---------- report ----------
const L = [];
L.push(`# Wallet & winner analysis: ${day} (last ${DAYS} days, Solana)`, '');
L.push(`Data: ${trades.length} swaps by ${people.size} tracked people (up to ${MAX_SIGS} transactions per wallet), ${tokens.length} tokens. Prices: DexScreener now; 15-minute GeckoTerminal closes for peaks (wicks ignored). USD uses today's SOL price ($${sol}). Copier entry assumed ${COPY_DELAY_HAIRCUT * 100}% worse than the wallet's.`, '');
L.push('## Part 1: Trader leaderboard', '');
L.push('Score = Wilson lower bound of win rate × profit factor (capped at 5), halved when the slippage-adjusted median trade loses. Closed = 90%+ of the position sold inside the window. Insider/dev links and wash trading were **not checked** (needs funding-graph data).', '');
L.push('| # | Trader | Verdict | Closed | Win rate | Realized PnL | Open PnL | Realized x | Entry→peak x | Capture | Entry MC | Hold | Scaled out | Round-trips | Hit 2x / 5x | Slip-adj x | Profit factor | Flags |');
L.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
ranked.filter((r) => r.nClosed + r.tokens > 0).forEach((r, i) => L.push(`| ${i + 1} | ${r.name} | **${r.verdict}** | ${r.nClosed} | ${r.nClosed ? `${r.wins}/${r.nClosed} (${fp(r.winRate)})` : '-'} | ${f$(r.realized)} | ${f$(r.unreal)} | ${fx(r.realMult)} | ${fx(r.peak)} | ${fp(r.capture)} | ${f$(r.entryMcap)} | ${fdur(r.hold)} | ${fp(r.scaledPct)} | ${r.roundTrip} | ${fp(r.hit2)} / ${fp(r.hit5)} (n=${r.withPeak}) | ${fx(r.slipAdj)} | ${r.pf.toFixed(2)} | ${r.flags.join('; ') || '-'} |`));
L.push('', `Inactive in window: ${[...solana.values()].filter((n) => !people.has(n.trim().toLowerCase())).length} wallets made no swaps.`, '');
L.push('## Part 2: What the winners had in common', '');
L.push(`Winners = first tracked entry reached **3x+** (15m close) within 24h: **${W.length}**. Control = never passed **1.2x**: **${F.length}**. In between: ${rows.length - W.length - F.length} (excluded). Base hit rate ${fp(base)}.`, '');
L.push('### Winners vs control (medians)', '', '| Feature | Winners | Control |', '|---|---|---|');
const med = (set, k) => median(set.map((r) => r[k]));
L.push(`| Entry market cap | ${f$(med(W, 'entryMcap'))} | ${f$(med(F, 'entryMcap'))} |`);
L.push(`| Minutes since launch | ${med(W, 'minsSinceLaunch')?.toFixed(0) ?? '?'} | ${med(F, 'minsSinceLaunch')?.toFixed(0) ?? '?'} |`);
L.push(`| Tracked wallets in (24h) | ${med(W, 'nBuyers')} | ${med(F, 'nBuyers')} |`);
L.push(`| Buyer conviction (x usual size) | ${fx(med(W, 'conviction'))} | ${fx(med(F, 'conviction'))} |`);
L.push(`| First buy size | ${f$(med(W, 'buyUsd'))} | ${f$(med(F, 'buyUsd'))} |`);
L.push(`| Momentum 1h before entry | ${fp(med(W, 'momentum1h'))} | ${fp(med(F, 'momentum1h'))} |`);
L.push(`| COPY-tier wallet involved | ${fp(W.filter((r) => r.copyTier).length / Math.max(1, W.length))} | ${fp(F.filter((r) => r.copyTier).length / Math.max(1, F.length))} |`);
L.push(`| Socials listed | ${fp(W.filter((r) => r.socials).length / Math.max(1, W.length))} | ${fp(F.filter((r) => r.socials).length / Math.max(1, F.length))} |`);
L.push('', '### Lift by feature bucket (hit rate in bucket ÷ base rate; n ≥ 5 shown)', '', '| Feature | Bucket | Winners | Flops | Hit rate | Lift |', '|---|---|---|---|---|---|');
for (const l of lifts.filter((l) => l.n >= 5).sort((a, b) => b.lift - a.lift)) L.push(`| ${l.feat} | ${l.v} | ${l.w} | ${l.f} | ${fp(l.rate)} | ${l.lift.toFixed(2)} |`);
L.push('', '### Candidate rules (built on the oldest 70%, tested on the newest 30%)', '');
L.push(`Base hit rate: train ${fp(trainBase)} (n=${train.length}), test ${fp(testBase)} (n=${test.length}). Test-period tokens may still run, so their numbers are a lower bound.`, '');
L.push('| Rule | Train hits | Test hits | All |', '|---|---|---|---|');
for (const r of rules.slice(0, 10)) L.push(`| ${r.name} | ${r.tr.w}/${r.tr.n} (${fp(r.tr.rate)}) | ${r.te.n ? `${r.te.w}/${r.te.n} (${fp(r.te.rate)})` : 'no matches'} | ${r.all.w}/${r.all.n} |`);
L.push('', '### Winners list', '', '| Token | First buyer | Entry MC | Peak | Wallets in |', '|---|---|---|---|---|');
for (const r of W.sort((a, b) => b.peak - a.peak)) L.push(`| ${r.symbol} | ${r.first} | ${f$(r.entryMcap)} | ${fx(r.peak)} | ${r.nBuyers} |`);
const outFile = join(HERE, `report-${day}${TAG}.md`);
writeFileSync(outFile, L.join('\n') + '\n');
writeFileSync(join(CACHE, `summary-${day}${TAG}.json`), JSON.stringify({ ranked, rows, lifts, rules: rules.slice(0, 10).map(({ fns, ...r }) => r) }));
say('wrote', outFile);
