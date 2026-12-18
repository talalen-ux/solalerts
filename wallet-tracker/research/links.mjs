// Find wallets connected to the tracked Solana wallets by plain transfers (SOL/USDC/USDT),
// then check whether those wallets trade memecoins (a possible switched / side wallet).
// Free data only (public RPC). Usage: node research/links.mjs   env: DAYS=30 MAX_SIGS=800 MIN_SOL=0.5
//   ONLY="siris,zinc,<address>"  scan just these tracked wallets (names or addresses)
//   TAG=top                       suffix for the cache/report files (report goes to cache/ when set)
import { loadWallets } from '../src/wallets.js';
import { parseSolanaTrade } from '../src/solana.js';
import { plainTransfers } from '../src/links.js';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const CACHE = join(HERE, 'cache');
mkdirSync(CACHE, { recursive: true });
const DAYS = Number(process.env.DAYS || 30);
const MAX_SIGS = Number(process.env.MAX_SIGS || 800);
const MIN_SOL = Number(process.env.MIN_SOL || 0.5);
const RPC = process.env.SOLANA_RPC_URL || 'https://solana-rpc.publicnode.com';
// publicnode keeps only ~2-3 days of transactions (older ones come back null): fall back to the
// official endpoint, which has full history but stricter rate limits.
const ARCHIVE_RPC = process.env.ARCHIVE_RPC_URL || 'https://api.mainnet-beta.solana.com';
const TAG = process.env.TAG ? `-${process.env.TAG}` : '';
const NOW = Date.now(), START = NOW - DAYS * 86400_000;
const day = new Date(NOW).toISOString().slice(0, 10);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (...a) => console.error(new Date().toISOString().slice(11, 19), ...a);
async function rpc(method, params, url = RPC) {
  for (let i = 0; i < 6; i++) {
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(25000) });
      if (r.status === 429) { await sleep(2000 * (i + 1)); continue; }
      const j = await r.json();
      if (j.error) throw new Error(j.error.message);
      return j.result;
    } catch { await sleep(1500 * (i + 1)); }
  }
  return null;
}
const TX_OPTS = { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' };
// Transactions older than ~2 days go straight to the archive (publicnode would answer null).
const getTx = async (sig, blockTime) => {
  const old = blockTime && Date.now() / 1000 - blockTime > 1.8 * 86400;
  if (!old) {
    const tx = await rpc('getTransaction', [sig, TX_OPTS]);
    if (tx || RPC === ARCHIVE_RPC) return tx;
  }
  return rpc('getTransaction', [sig, TX_OPTS], ARCHIVE_RPC);
};
const pool = async (items, n, fn) => { const q = [...items]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); };

const { solana: allSolana } = loadWallets(join(HERE, '..', 'wallets.csv'));
const only = (process.env.ONLY || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
const solana = only.length ? new Map([...allSolana].filter(([a, n]) => only.includes(a.toLowerCase()) || only.includes(String(n).toLowerCase()))) : allSolana;
if (only.length) say(`scanning ${solana.size} of ${allSolana.size} tracked wallets: ${[...solana.values()].join(', ')}`);
// Names from the full uploaded list too, so links to known-but-untracked wallets are named.
const known = new Map(allSolana);
const full = join(HERE, 'all_wallets_2026-12-16.csv');
if (existsSync(full)) for (const [a, n] of loadWallets(full).solana) if (!known.has(a)) known.set(a, n);

// ---------- 1. plain transfers of every tracked wallet ----------
const transfers = await (async () => {
  const f = join(CACHE, `transfers-${day}-${DAYS}d${TAG}.json`);
  if (existsSync(f)) return JSON.parse(readFileSync(f, 'utf8'));
  const out = [];
  let done = 0, txs = 0;
  // Per-wallet cache, so an interrupted scan resumes where it stopped.
  const wdir = join(CACHE, 'linkscan');
  mkdirSync(wdir, { recursive: true });
  await pool([...solana], 5, async ([addr, name]) => {
    const wf = join(wdir, `${addr}-${day}-${DAYS}d-${MAX_SIGS}.json`);
    if (existsSync(wf)) { out.push(...JSON.parse(readFileSync(wf, 'utf8'))); say(`${name}: cached`); done++; return; }
    const mine = [];
    let before, n = 0;
    const sigs = [];
    while (n < MAX_SIGS) {
      const page = (await rpc('getSignaturesForAddress', [addr, { limit: 1000, before }], ARCHIVE_RPC)) || [];
      if (!page.length) break;
      let stop = false;
      for (const s of page) { if (s.blockTime * 1000 < START) { stop = true; break; } if (!s.err) sigs.push(s); if (++n >= MAX_SIGS) break; }
      if (stop || page.length < 1000) break;
      before = page.at(-1).signature;
    }
    let failed = 0;
    await pool(sigs, Number(process.env.TX_CONCURRENCY || 4), async (s) => {
      const tx = await getTx(s.signature, s.blockTime);
      txs++;
      if (!tx) { failed++; return; }
      // SOL / stablecoin moves under MIN_SOL are noise; any memecoin bag moved counts.
      for (const t of plainTransfers(tx, addr, { tokens: true })) {
        if (t.symbol === 'SOL' ? t.amount < MIN_SOL : t.symbol !== 'TOKEN' && t.amount < MIN_SOL * 50) continue;
        mine.push({ wallet: addr, name, ...t, at: tx.blockTime * 1000, sig: s.signature });
      }
    });
    mine.sort((a, b) => b.at - a.at);
    writeFileSync(wf, JSON.stringify(mine));
    out.push(...mine);
    done++;
    say(`${name}: ${sigs.length} txs, ${mine.filter((t) => t.symbol !== 'TOKEN').length} SOL/stable + ${mine.filter((t) => t.symbol === 'TOKEN').length} token transfers, ${failed} txs unreadable (${done}/${solana.size} wallets)`);
  });
  writeFileSync(f, JSON.stringify(out));
  return out;
})();
say(`${transfers.length} plain transfers in ${DAYS}d (${transfers.filter((t) => t.symbol === 'TOKEN').length} of them token moves)`);

// ---------- 2. profile each counterparty ----------
const byCp = new Map();
for (const t of transfers) {
  const c = byCp.get(t.counterparty) || { addr: t.counterparty, links: [] };
  c.links.push(t);
  byCp.set(t.counterparty, c);
}
const profiles = {};
await pool([...byCp.values()].filter((c) => !allSolana.has(c.addr)), 8, async (c) => {
  const sigs = (await rpc('getSignaturesForAddress', [c.addr, { limit: 1000 }], ARCHIVE_RPC)) || [];
  const p = { totalSigs: sigs.length, newest: sigs[0]?.blockTime * 1000 || null, oldestSeen: sigs.at(-1)?.blockTime * 1000 || null };
  // 1000+ transactions in under 2 days = exchange / bot / service, not a personal wallet.
  p.service = sigs.length >= 1000 && p.newest - p.oldestSeen < 2 * 86400_000;
  p.trades = [];
  if (!p.service) {
    for (const s of sigs.filter((s) => !s.err).slice(0, 60)) {
      const tx = await getTx(s.signature);
      const t = tx && parseSolanaTrade(tx, c.addr);
      if (t) p.trades.push({ side: t.side, token: t.token, at: tx.blockTime * 1000 });
    }
  }
  profiles[c.addr] = p;
});

// ---------- 3. score & report ----------
const fmtT = (ms) => new Date(ms).toISOString().slice(5, 16).replace('T', ' ');
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const rows = [];
const internal = [];
for (const c of byCp.values()) {
  const out = c.links.filter((l) => l.dir === 'out'), inn = c.links.filter((l) => l.dir === 'in');
  const people = [...new Set(c.links.map((l) => l.name))];
  if (allSolana.has(c.addr)) {
    const other = allSolana.get(c.addr);
    if (people.some((n) => n.trim().toLowerCase() !== other.trim().toLowerCase())) internal.push({ a: other, b: people, links: c.links });
    continue;
  }
  const p = profiles[c.addr];
  if (!p || p.service) continue;
  const firstFund = Math.min(...(out.length ? out : c.links).map((l) => l.at));
  const buys = p.trades.filter((t) => t.side === 'buy');
  const buysAfter = buys.filter((t) => t.at >= firstFund);
  const sent = out.reduce((s, l) => s + (l.symbol === 'SOL' ? l.amount : 0), 0);
  const tokOut = out.filter((l) => l.symbol === 'TOKEN'), tokIn = inn.filter((l) => l.symbol === 'TOKEN');
  const tokMints = new Set([...tokOut, ...tokIn].map((l) => l.mint));
  const recv = inn.reduce((s, l) => s + (l.symbol === 'SOL' ? l.amount : 0), 0);
  let score = 0;
  if (out.length) score += 2;
  if (buysAfter.length) score += 3;
  if (buysAfter.length >= 5) score += 1;
  if (people.length >= 2) score += 2;
  if (out.length >= 2) score += 1;
  if (sent >= 5 || out.some((l) => l.symbol !== 'SOL' && l.amount >= 250)) score += 1;
  if (inn.length && out.length) score += 1; // money goes both ways
  // Memecoin bags moved between wallets: the same person splitting or hiding a position.
  if (tokOut.length) score += 2;
  if (tokIn.length) score += 1;
  if (tokMints.size >= 2) score += 1;
  if (p.totalSigs < 1000) score += 1; // personal-size wallet
  if (buys.length === 0) score -= 3; // never trades: probably an exchange deposit or storage
  const amt = (ls) => {
    const money = Object.entries(ls.filter((l) => l.symbol !== 'TOKEN').reduce((m, l) => ((m[l.symbol] = (m[l.symbol] || 0) + l.amount), m), {})).map(([k, v]) => `${v.toFixed(k === 'SOL' ? 1 : 0)} ${k}`);
    const toks = new Set(ls.filter((l) => l.symbol === 'TOKEN').map((l) => l.mint)).size;
    return [...money, toks ? `${toks} token${toks > 1 ? 's' : ''}` : null].filter(Boolean).join(' + ') || '0';
  };
  rows.push({ outLabel: amt(out), inLabel: amt(inn), addr: c.addr, knownAs: known.get(c.addr) || null, people, out: out.length, inn: inn.length, sent, recv, firstFund, lastLink: Math.max(...c.links.map((l) => l.at)), buys: buys.length, buysAfter: buysAfter.length, lastTrade: p.trades[0]?.at || null, totalSigs: p.totalSigs, tokOut: tokOut.length, tokIn: tokIn.length, tokMints: [...tokMints], score });
}
rows.sort((a, b) => b.score - a.score || b.sent - a.sent);
const strong = rows.filter((r) => r.score >= 6), maybe = rows.filter((r) => r.score >= 4 && r.score < 6);
const L = [];
L.push(`# Wallet links: ${day} (last ${DAYS} days, Solana)`, '');
L.push(`Scanned ${solana.size} tracked wallets (up to ${MAX_SIGS} transactions each) for **plain transfers** of ≥ ${MIN_SOL} SOL (or ≥ $${MIN_SOL * 50} USDC/USDT): wallet-to-wallet moves, not swaps or trading-bot fees. ${transfers.length} transfers to/from ${byCp.size} other wallets. Exchanges and services (1000+ transactions in under 2 days) were dropped.`, '');
L.push('Score: sent money out (+2), wallet buys tokens after being funded (+3, +1 if 5+ buys), funded by 2+ tracked people (+2), several transfers (+1), ≥ 5 SOL sent (+1), money both ways (+1), personal-size wallet (+1), never trades (−3). **Strong ≥ 6, possible 4–5.** A link is evidence, not proof: it could be a friend, a team member or an OTC payment.', '');
const table = (list) => {
  L.push('| Wallet | Already in your full list as | Linked to | Sent → / ← received | First funded | Buys after funding | Last trade | Score |', '|---|---|---|---|---|---|---|---|');
  for (const r of list) L.push(`| \`${r.addr}\` | ${r.knownAs || '-'} | ${r.people.join(', ')} | ${r.out}× ${r.outLabel} → / ${r.inn}× ${r.inLabel} ← | ${fmtT(r.firstFund)} | ${r.buysAfter} (of ${r.buys} seen) | ${r.lastTrade ? fmtT(r.lastTrade) : '-'} | ${r.score} |`);
};
L.push(`## Strong links (${strong.length})`, ''); table(strong);
L.push('', `## Possible links (${maybe.length})`, ''); table(maybe);
L.push('', `## Tracked wallets moving money between different names (${internal.length})`, '', 'These may be the same person under two labels.', '');
for (const i of internal) L.push(`- **${i.a}** ↔ ${i.b.join(', ')} (${i.links.length} transfers, ${i.links.reduce((s, l) => s + (l.symbol === 'SOL' ? l.amount : 0), 0).toFixed(1)} SOL)`);
const outFile = TAG ? join(CACHE, `links-${day}${TAG}.md`) : join(HERE, `links-${day}.md`);
writeFileSync(outFile, L.join('\n') + '\n');
writeFileSync(join(CACHE, `links-${day}${TAG}.json`), JSON.stringify({ rows, internal }));
say(`wrote ${outFile}: ${strong.length} strong, ${maybe.length} possible, ${internal.length} internal`);
