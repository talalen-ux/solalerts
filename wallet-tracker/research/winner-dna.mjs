// Deep dive on the winners and a time-matched sample of flops from analyze.mjs (run it first with DAYS=1 TAG=24h).
// Per token: deployer, dev buy, launch-slot snipers/bundles, holder concentration, tracked buyer order,
// transfers to tracked wallets before their buy, narrative, launch hour. Free data only.
// Usage: DAY=2026-12-17 node research/winner-dna.mjs   (env: N=15)
import { loadWallets } from '../src/wallets.js';
import { parseSolanaTrade } from '../src/solana.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, 'cache');
const DEEP = join(CACHE, 'deep');
mkdirSync(DEEP, { recursive: true });
const RPC = process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com';
const DAY = process.env.DAY || new Date().toISOString().slice(0, 10);
const N = Number(process.env.N || 15);
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a);

// ---- RPC with a global concurrency cap of 4 and backoff ----
let active = 0; const waiters = [];
const acquire = async () => { while (active >= 4) await new Promise((r) => waiters.push(r)); active++; };
const release = () => { active--; waiters.shift()?.(); };
async function rpc(method, params) {
  await acquire();
  try {
    for (let i = 0; i < 6; i++) {
      try {
        const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(30000) });
        if (r.status === 429) { await sleep(1500 * (i + 1)); continue; }
        const j = await r.json();
        if (j.error) { if (/not found|invalid/i.test(j.error.message)) return null; throw new Error(j.error.message); }
        return j.result;
      } catch { await sleep(800 * (i + 1)); }
    }
    return null;
  } finally { release(); }
}
const getTx = (sig) => rpc('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' }]);
async function getJson(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(30000) });
      if (r.status === 429) { await sleep(5000 * (i + 1)); continue; }
      if (!r.ok) return null;
      return await r.json();
    } catch { await sleep(2000); }
  }
  return null;
}
const median = (a) => { const s = a.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const keyOf = (k) => (typeof k === 'string' ? k : k.pubkey);

// ---- inputs from analyze.mjs ----
const summary = JSON.parse(readFileSync(join(CACHE, `summary-${DAY}-24h.json`), 'utf8'));
const trades = JSON.parse(readFileSync(join(CACHE, `trades-${DAY}-1d-24h.json`), 'utf8'));
const tokData = JSON.parse(readFileSync(join(CACHE, `tokens-${DAY}-1d-24h.json`), 'utf8'));
const { solana: tracked } = loadWallets(join(HERE, '..', 'wallets.csv'));
const rows = summary.rows;
const wins = rows.filter((r) => r.cls === 'win').sort((a, b) => b.peak - a.peak).slice(0, N);
const flopPool = rows.filter((r) => r.cls === 'flop');
const flops = [];
for (const w of wins) { // time-matched control: the unused flop whose first tracked buy is closest in time
  let best = null;
  for (const f of flopPool) if (!flops.includes(f) && (!best || Math.abs(f.at - w.at) < Math.abs(best.at - w.at))) best = f;
  if (best) flops.push(best);
}
say(`rows ${rows.length}: ${rows.filter((r) => r.cls === 'win').length} win / ${flopPool.length} flop; deep sample ${wins.length} + ${flops.length}`);

// ---- narrative ----
const THEMES = {
  AI: /\b(ai|gpt|agent|agi|bot|neural|llm|claude|grok|openai|robot|cyber|quant)\b|ai$/i,
  animal: /(dog|doge|cat|kitty|frog|pepe|inu|shib|monkey|ape|bear|bull|penguin|pengu|fish|bird|hamster|goat|horse|pig|duck|wolf|fox|panda|lion|tiger|rat|mouse|bunny|rabbit|whale|shark|chimp|bonk|wif|moo|cow|sheep|owl|turtle|snake|dragon|unicorn|capybara|otter|seal|crab|bee)/i,
  political: /(trump|maga|biden|kamala|elect|vote|president|america|usa|congress|potus|vance|putin|politic|govern|tariff|doge\s?dept)/i,
  celebrity: /(elon|musk|kanye|ye\b|drake|taylor|swift|tate|mrbeast|beast|kardashian|saylor|cz\b|vitalik|toly|snoop|diddy|messi|ronaldo|obama)/i,
  holiday: /(christmas|xmas|santa|elf|grinch|reindeer|snow|winter|gift|jingle|new\s?year|holiday|rudolph)/i,
  crypto_meta: /(pump|sol|coin|btc|bitcoin|eth|token|crypto|moon|100x|degen|rug|chad|based|wagmi|gm\b|lambo|airdrop|meme)/i,
  internet_meme: /(wojak|chad|giga|sigma|rizz|skibidi|npc|cope|seethe|kek|lol|lmao|bro|vibe|aura|goon|brainrot|67|sixseven|italian)/i,
};
const themesOf = (s) => Object.entries(THEMES).filter(([, re]) => re.test(s)).map(([k]) => k);

// ---- per-token deep fetch (cached) ----
// Note: publicnode refuses "indexed" calls (getTokenSupply, getTokenLargestAccounts), so supply comes from the
// mint account and holders from rugcheck's topHolders (AMM/locker accounts it labels are excluded).
async function oldestMintSig(mint, maxPages = Number(process.env.MAX_PAGES || 400)) { // page the mint's history back to its first tx
  let before, pages = 0;
  while (pages < maxPages) {
    const s = await rpc('getSignaturesForAddress', [mint, { limit: 1000, before }]);
    if (!s) return { pages, sig: null };
    pages++;
    if (s.length < 1000) return { pages, sig: s.filter((x) => !x.err).sort((a, b) => a.slot - b.slot)[0]?.signature ?? null };
    before = s.at(-1).signature;
  }
  return { pages, sig: null };
}
// Positive token change per signer owner (buyers) in a tx of either getTransaction or getBlock(accounts) shape.
function tokenGains(tx, mint) {
  const keys = tx.transaction.message?.accountKeys || tx.transaction.accountKeys;
  const signers = new Set(keys.filter((k) => typeof k !== 'string' && k.signer).map(keyOf));
  const d = new Map();
  for (const [arr, sg] of [[tx.meta?.preTokenBalances || [], -1], [tx.meta?.postTokenBalances || [], 1]])
    for (const b of arr) if (b.mint === mint && b.owner) d.set(b.owner, (d.get(b.owner) || 0) + sg * Number(b.uiTokenAmount.uiAmountString || 0));
  return { payer: keyOf(keys[0]), gains: [...d].filter(([o, v]) => v > 0 && signers.has(o)), all: d };
}
const CREATE_LOG = /Instruction: (Create|CreateV2|InitializeMint2?|InitializeV2|InitializeWithToken2022|InitializeVirtualPoolWith\w+)$/;
const isCreate = (tx, mint) => tx && (tx.meta?.logMessages || []).some((l) => CREATE_LOG.test(l)) && (tx.meta.postTokenBalances || []).some((b) => b.mint === mint);
// publicnode keeps only ~1.5 days of signature history; launches before this cannot be traced on-chain here.
const HORIZON = Date.parse(process.env.HORIZON || '2026-12-16T00:35:00Z');

async function deep(row) {
  const f = join(DEEP, `${row.token}.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const mint = row.token, out = { mint };
  const acc = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const mi = acc?.value?.data?.parsed?.info;
  out.supply = mi ? Number(mi.supply) / 10 ** mi.decimals : null;
  const md = mi?.extensions?.find((e) => e.extension === 'tokenMetadata')?.state;

  const rc = await getJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`);
  await sleep(600);
  if (rc) {
    const dec = rc.token?.decimals ?? 6, sup = rc.token?.supply ? rc.token.supply / 10 ** dec : out.supply;
    const known = rc.knownAccounts || {};
    const poolish = (a) => known[a] && known[a].type !== 'CREATOR';
    const holders = (rc.topHolders || []).filter((h) => !poolish(h.owner) && !poolish(h.address));
    out.rc = {
      creator: rc.creator ?? null, totalHolders: rc.totalHolders ?? null, graphInsidersDetected: rc.graphInsidersDetected ?? null,
      insiderNetworks: (rc.insiderNetworks || []).map((n) => ({ size: n.size, type: n.type, pct: sup && n.tokenAmount != null ? n.tokenAmount / 10 ** dec / sup * 100 : null })),
      launchpad: rc.launchpad?.platform ?? rc.launchpad?.name ?? null, name: rc.tokenMeta?.name ?? null, uri: rc.tokenMeta?.uri ?? null,
      score: rc.score_normalised ?? null, risks: (rc.risks || []).map((r) => `${r.level}:${r.name}`),
      top10ExPools: holders.length ? holders.slice(0, 10).reduce((s, h) => s + (h.pct || 0), 0) : null,
      top1ExPools: holders[0]?.pct ?? null, poolsExcluded: (rc.topHolders || []).length - holders.length,
      creatorHoldsPct: rc.creator ? (rc.topHolders || []).filter((h) => h.owner === rc.creator).reduce((s, h) => s + (h.pct || 0), 0) : null,
      insiderHolders: holders.filter((h) => h.insider).length,
      trackedInTop: holders.filter((h) => tracked.has(h.owner)).map((h) => tracked.get(h.owner)),
      holders: holders.slice(0, 20).map((h) => [h.owner, h.pct, h.insider]),
    };
  }
  out.name = out.rc?.name || md?.name || null;
  out.rcCreator = out.rc?.creator ?? null;

  // creation tx: first look in the rugcheck creator's history near the pair-creation time, else page the mint
  let createSig = null, createTx = null, cs = [];
  if (out.rcCreator) {
    cs = (await rpc('getSignaturesForAddress', [out.rcCreator, { limit: 1000 }])) || [];
    const created = tokData[mint]?.created;
    const near = cs.filter((s) => !s.err && (created && isFinite(created) ? Math.abs(s.blockTime * 1000 - created) < 20 * 60_000 : true)).slice(-25);
    for (const s of near.reverse()) {
      const tx = await getTx(s.signature);
      if (isCreate(tx, mint)) { createSig = s.signature; createTx = tx; break; }
    }
  }
  const dsCreated = tokData[mint]?.created;
  out.beforeHorizon = dsCreated && isFinite(dsCreated) ? dsCreated < HORIZON : null;
  if (!createTx && !out.beforeHorizon) {
    const o = await oldestMintSig(mint);
    out.mintPagesScanned = o.pages;
    if (o.sig) {
      const tx = await getTx(o.sig);
      if (isCreate(tx, mint)) { createSig = o.sig; createTx = tx; } else out.oldestNotCreate = true; // history horizon reached first
    }
  }
  out.deployer = createTx ? keyOf(createTx.transaction.message.accountKeys[0]) : null;
  out.creator = out.deployer ?? out.rcCreator;
  out.creatorSource = out.deployer ? (out.deployer === out.rcCreator ? 'on-chain create tx fee payer = rugcheck creator' : 'on-chain create tx fee payer (rugcheck creator differs)') : out.rcCreator ? 'rugcheck only (create tx not reached)' : null;
  out.rcCreatorDiffers = out.deployer && out.rcCreator ? out.deployer !== out.rcCreator : null;
  if (out.creator && out.creator !== out.rcCreator) cs = (await rpc('getSignaturesForAddress', [out.creator, { limit: 1000 }])) || [];
  if (createTx) {
    out.launchSlot = createTx.slot; out.launchAt = createTx.blockTime * 1000;
    out.createSolSpent = (createTx.meta.preBalances[0] - createTx.meta.postBalances[0]) / 1e9;
    // first 3 slots: every tx touching the mint
    let dev = 0, snipe = 0, ntx = 0; const sn = new Set(), slot0 = new Set();
    for (let i = 0; i < 3; i++) {
      const b = await rpc('getBlock', [out.launchSlot + i, { encoding: 'jsonParsed', transactionDetails: 'accounts', rewards: false, maxSupportedTransactionVersion: 1 }]);
      if (!b) continue;
      for (const tx of b.transactions || []) {
        if (tx.meta?.err || !(tx.meta?.postTokenBalances || []).some((x) => x.mint === mint)) continue;
        ntx++;
        for (const [o, v] of tokenGains(tx, mint).gains) {
          if (o === out.creator) { dev += v; continue; }
          snipe += v; sn.add(o); if (i === 0) slot0.add(o);
        }
      }
    }
    const sup = out.supply || 1e9;
    out.earlyTxs = ntx; out.devBuyPct = dev / sup * 100; out.sniperPct = snipe / sup * 100; out.snipers = sn.size; out.bundleBuyersSlot0 = slot0.size;
    out.trackedAmongSnipers = [...sn].filter((a) => tracked.has(a)).map((a) => tracked.get(a));
  }

  // creator history: wallet age and pump.fun creates in its last 7 days (sampled)
  if (out.creator) {
    out.creatorTxs = cs.length; out.creatorTxsCapped = cs.length === 1000;
    const oldest = cs.at(-1)?.blockTime;
    out.creatorAgeDays = oldest ? (Date.now() / 1000 - oldest) / 86400 : null;
    const recent = cs.filter((s) => !s.err && s.blockTime && Date.now() / 1000 - s.blockTime < 7 * 86400);
    const pick = recent.length <= 80 ? recent : recent.filter((_, i) => i % Math.ceil(recent.length / 80) === 0);
    const txs = await Promise.all(pick.map((s) => s.signature === createSig ? createTx : getTx(s.signature)));
    const mints = new Set();
    for (const tx of txs) {
      if (!tx || keyOf(tx.transaction.message.accountKeys[0]) !== out.creator) continue;
      if (!(tx.meta?.logMessages || []).some((l) => CREATE_LOG.test(l))) continue;
      for (const b of tx.meta.postTokenBalances || []) if (b.mint && b.mint !== 'So11111111111111111111111111111111111111112') mints.add(b.mint);
    }
    out.creatorRecent7d = recent.length; out.creatorSampled = pick.length; out.creatorCreates7d = mints.size; out.creatorMints = [...mints].slice(0, 8);
  }

  if (out.rc?.uri) {
    const m = await getJson(out.rc.uri, 1);
    if (m) out.meta = { twitter: !!m.twitter, telegram: !!m.telegram, website: !!m.website, desc: (m.description || '').slice(0, 160) };
  }
  writeFileSync(f, JSON.stringify(out));
  return out;
}

// Did a tracked buyer receive the token by transfer (no quote paid) before its first buy?
async function insiderCheck(row, buys, launchAt) {
  const res = [];
  for (const b of buys) {
    const since = Math.min(launchAt ?? b.at - 3600_000, b.at) - 60_000;
    const sigs = ((await rpc('getSignaturesForAddress', [b.addr, { before: b.sig, limit: 100 }])) || []).filter((s) => !s.err && s.blockTime && s.blockTime * 1000 >= since).slice(0, 30);
    let got = false;
    for (const s of sigs) {
      const tx = await getTx(s.signature);
      if (!tx) continue;
      const { all } = tokenGains(tx, row.token);
      if ((all.get(b.addr) || 0) > 0) {
        const t = parseSolanaTrade(tx, b.addr);
        if (!t || t.side !== 'buy') { got = true; break; }
      }
    }
    res.push({ who: b.name, receivedBefore: got, checked: sigs.length });
  }
  return res;
}

const sample = [...wins.map((r) => ({ r, grp: 'win' })), ...flops.map((r) => ({ r, grp: 'flop' }))];
const out = [];
let k = 0;
for (const { r, grp } of sample) {
  const d = await deep(r);
  const buys = trades.filter((t) => t.side === 'buy' && t.token === r.token).sort((a, b) => a.at - b.at);
  const firstByWho = []; const seen = new Set();
  for (const b of buys) if (!seen.has(b.who)) { seen.add(b.who); firstByWho.push(b); }
  const insiderFile = join(DEEP, `${r.token}.insider.json`);
  const ins = existsSync(insiderFile) ? JSON.parse(readFileSync(insiderFile, 'utf8')) : await insiderCheck(r, firstByWho.slice(0, 6), d.launchAt);
  writeFileSync(insiderFile, JSON.stringify(ins));
  const td = tokData[r.token] || {};
  const name = d.name || td.symbol || '';
  const launchAt = d.launchAt ?? (isFinite(td.created) ? td.created : null);
  out.push({
    grp, token: r.token, symbol: r.symbol, name, peak: r.peak, entryMcap: r.entryMcap, nowMult: td.mcap && r.entryMcap ? td.mcap / r.entryMcap : null, mcapNow: td.mcap ?? null, liqNow: td.liq ?? null,
    at: r.at, hoursOfData: (Date.now() - r.at) / 3600_000, nBuyers: r.nBuyers, momentum1h: r.momentum1h, minsSinceLaunchDex: r.minsSinceLaunch,
    launchAt, launchSource: d.launchAt ? 'rpc' : launchAt ? 'dexscreener pair' : null, launchHourUtc: launchAt ? new Date(launchAt).getUTCHours() : null,
    minsLaunchToFirstTracked: launchAt ? (r.at - launchAt) / 60000 : null,
    buyers: firstByWho.map((b) => ({ who: b.name, minsAfterLaunch: launchAt ? (b.at - launchAt) / 60000 : null, minsAfterFirst: (b.at - firstByWho[0].at) / 60000, usd: b.usd })),
    creator: d.creator, creatorSource: d.creatorSource, rcCreatorDiffers: d.rcCreatorDiffers ?? null, deployerHoldsPct: d.rc?.holders && d.deployer ? d.rc.holders.filter((h) => h[0] === d.deployer).reduce((s, h) => s + (h[1] || 0), 0) : null, creatorAgeDays: d.creatorAgeDays, creatorTxs: d.creatorTxs, creatorTxsCapped: d.creatorTxsCapped, creatorCreates7d: d.creatorCreates7d ?? null, creatorRecent7d: d.creatorRecent7d ?? null, creatorSampled: d.creatorSampled ?? null, creatorMints: d.creatorMints ?? [],
    devBuyPct: d.devBuyPct ?? null, createSolSpent: d.createSolSpent ?? null, sniperPct: d.sniperPct ?? null, snipers: d.snipers ?? null, bundleBuyersSlot0: d.bundleBuyersSlot0 ?? null, earlyTxs: d.earlyTxs ?? null, trackedAmongSnipers: d.trackedAmongSnipers ?? [],
    top10ExPools: d.rc?.top10ExPools ?? null, top1ExPools: d.rc?.top1ExPools ?? null, creatorHoldsPct: d.rc?.creatorHoldsPct ?? null, insiderHolders: d.rc?.insiderHolders ?? null, trackedInTop: d.rc?.trackedInTop ?? [],
    totalHolders: d.rc?.totalHolders ?? null, insidersGraph: d.rc?.graphInsidersDetected ?? null, insiderNetPct: d.rc?.insiderNetworks?.reduce((s, n) => s + (n.pct || 0), 0) ?? null, rcScore: d.rc?.score ?? null, rcRisks: d.rc?.risks ?? null, launchpad: d.rc?.launchpad ?? r.pad,
    themes: themesOf(`${name} ${r.symbol}`), socialsDex: r.socials, metaSocials: d.meta ? d.meta.twitter || d.meta.telegram || d.meta.website : null, metaTwitter: d.meta?.twitter ?? null, desc: d.meta?.desc ?? null,
    insider: ins, insiderAny: ins.some((x) => x.receivedBefore), createFound: d.launchSlot != null,
  });
  say(`${++k}/${sample.length} ${grp} ${r.symbol} creator=${d.creatorSource} dev=${d.devBuyPct?.toFixed?.(1)} snipe=${d.sniperPct?.toFixed?.(1)} top10=${d.rc?.top10ExPools?.toFixed?.(1)} creates7d=${d.creatorCreates7d}`);
}
writeFileSync(join(CACHE, `winner-dna-${DAY}.json`), JSON.stringify({ day: DAY, generated: Date.now(), sample: out }, null, 1));
say('wrote', join(CACHE, `winner-dna-${DAY}.json`));
