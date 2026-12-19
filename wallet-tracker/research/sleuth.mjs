// Sleuth: fast wallet questions without reading transactions.
//
// The slow part of on-chain digging is getTransaction (one request per transaction, rate-limited).
// Most questions can be answered from signature lists instead: getSignaturesForAddress returns
// 1,000 transactions (signature, slot, time) per request. Sleuth works in a funnel:
//
//   1. Fingerprint (signature lists only): wallets run by one person share transactions, act in the
//      same blocks far more often than chance, and keep the same waking hours. Compared against what
//      chance would give, this separates "same operator" from "busy wallets that overlap".
//   2. Token probe (one request per wallet): a wallet's history on ONE token lives in its token
//      account, whose address is computed locally. "Did X ever touch token T, and when?" costs 1-2 calls.
//   3. Only the shortlist that survives 1-2 gets full transaction reads (links.mjs, analyze.mjs).
//
// Usage:
//   node research/sleuth.mjs same <wallet> <wallet> [...]      who is the same operator (pairwise)
//   node research/sleuth.mjs token <mint> <wallet> [...]        did these wallets touch this token
//   node research/sleuth.mjs launch <mint> [n]                  creator + first n buyers of a pump.fun token
// Wallets can be names from wallets.csv. Env: PAGES (default 2 = last 2,000 txs), ARCHIVE_RPC_URL.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { associatedTokenAccount, findProgramAddress, b58decode, onCurve } from '../src/devcheck.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const RECENT = 'https://solana-rpc.publicnode.com'; // fast, ~2 days of history
const ARCHIVE = process.env.ARCHIVE_RPC_URL || 'https://api.mainnet-beta.solana.com'; // full history, rate-limited
const PAGES = Number(process.env.PAGES || 2);
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
const PUMP = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const iso = (t) => (t ? new Date(t * 1000).toISOString().slice(0, 16).replace('T', ' ') : '-');

async function rpc(url, method, params) {
  for (let i = 0; i < 8; i++) {
    try {
      const r = await (await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20000) })).json();
      if (r.error && /many|limit/i.test(r.error.message)) { await sleep(1500 * (i + 1)); continue; }
      if (r.error) throw new Error(r.error.message);
      return r.result;
    } catch (e) {
      if (i === 7 || /Invalid param/.test(e.message)) throw e;
      await sleep(1000 * (i + 1));
    }
  }
}

/** Last PAGES×1000 signatures. Archive first (full history); recent RPC if the archive refuses. */
async function sigs(addr, pages = PAGES) {
  const out = [];
  let before;
  for (let p = 0; p < pages; p++) {
    let page;
    try { page = await rpc(ARCHIVE, 'getSignaturesForAddress', [addr, { limit: 1000, before }]); }
    catch { page = await rpc(RECENT, 'getSignaturesForAddress', [addr, { limit: 1000, before }]); }
    if (!page?.length) break;
    out.push(...page.filter((s) => s.blockTime));
    before = page.at(-1).signature;
    if (page.length < 1000) break;
  }
  return out;
}

function names() {
  const m = new Map();
  try {
    for (const line of readFileSync(join(HERE, '..', 'wallets.csv'), 'utf8').split('\n').slice(1)) {
      const [addr, name, type] = line.split('","').map((x) => x.replace(/"/g, ''));
      if (addr && type === 'solana') m.set(name.toLowerCase(), addr), m.set(addr, name);
    }
  } catch {}
  return m;
}
const N = names();
const resolve = (x) => N.get(x.toLowerCase()) || x;
const label = (a) => (N.has(a) ? `${N.get(a)} (${a.slice(0, 4)}…)` : `${a.slice(0, 4)}…${a.slice(-4)}`);

// ---------- 1. Fingerprint ----------

/** Compare two signature lists over the time both were active. Pure function (tested). */
export function compare(A, B) {
  const lo = Math.max(A.at(-1).blockTime, B.at(-1).blockTime);
  const hi = Math.min(A[0].blockTime, B[0].blockTime);
  const a = A.filter((s) => s.blockTime >= lo && s.blockTime <= hi);
  const b = B.filter((s) => s.blockTime >= lo && s.blockTime <= hi);
  if (hi <= lo || a.length < 5 || b.length < 5) return { overlap: false, aN: a.length, bN: b.length };
  const bSig = new Set(b.map((s) => s.signature));
  const shared = a.filter((s) => bSig.has(s.signature)).length;
  // Same block (±1 slot, ~0.8 s) as the other wallet, excluding shared txs.
  const bSlots = new Set();
  for (const s of b) for (const d of [-1, 0, 1]) bSlots.add(s.slot + d);
  const near = a.filter((s) => !bSig.has(s.signature) && bSlots.has(s.slot)).length;
  // What chance would give: share of the window's slots that sit next to a B transaction.
  const slotsInWindow = Math.max(1, Math.max(...a.map((s) => s.slot), ...b.map((s) => s.slot)) - Math.min(...a.map((s) => s.slot), ...b.map((s) => s.slot)));
  const chance = Math.min(1, new Set(b.map((s) => s.slot)).size * 3 / slotsInWindow);
  const nearRate = near / a.length;
  const lift = chance > 0 ? nearRate / chance : 0;
  // Waking hours: 24-bin activity profile, cosine similarity.
  const prof = (l) => { const h = new Array(24).fill(0); for (const s of l) h[new Date(s.blockTime * 1000).getUTCHours()]++; return h; };
  const pa = prof(a), pb = prof(b);
  const dot = pa.reduce((s, v, i) => s + v * pb[i], 0), na = Math.hypot(...pa), nb = Math.hypot(...pb);
  const hours = na && nb ? dot / (na * nb) : 0;
  let verdict = 'unrelated';
  if (shared >= 3 || (nearRate >= 0.2 && lift >= 20)) verdict = 'SAME OPERATOR';
  else if (shared >= 2 || (near >= 3 && lift >= 5)) verdict = 'linked?';
  else if (shared === 1) verdict = 'weak (1 shared tx: could be someone else\'s swap)';
  return { overlap: true, aN: a.length, bN: b.length, shared, near, nearRate, lift, hours, verdict, from: lo, to: hi };
}

// A shared tx only counts if one of the two wallets signed it. Third-party txs that touch both are common:
// pump.fun's fee crank (HckQ93…) pays every holder of a token in batched txs, swap routers, airdrops.
async function verifyShared(c, A, B, x, y) {
  const bSig = new Set(B.map((s) => s.signature));
  const shared = A.filter((s) => bSig.has(s.signature)).slice(0, 8);
  let own = 0;
  for (const s of shared) {
    const t = await rpc(ARCHIVE, 'getTransaction', [s.signature, { encoding: 'json', maxSupportedTransactionVersion: 1 }]).catch(() => null);
    const n = t?.transaction?.message?.header?.numRequiredSignatures || 1;
    const signers = (t?.transaction?.message?.accountKeys || []).slice(0, n);
    if (signers.includes(x) || signers.includes(y)) own++;
  }
  if (own === 0) {
    c.thirdParty = c.shared; c.shared = 0;
    // Batched third-party payouts also land in neighbouring blocks, so timing alone can't be trusted here.
    c.verdict = c.near >= 3 && c.lift >= 5 ? 'weak (only third-party txs in common, e.g. fee payouts)' : 'unrelated';
  } else if (own < shared.length) c.verdict += ` (${own}/${shared.length} shared txs signed by them)`;
}

async function same(wallets) {
  const lists = {};
  for (const w of wallets) {
    lists[w] = await sigs(w);
    const l = lists[w];
    console.log(`${label(w).padEnd(30)} ${String(l.length).padStart(5)} txs  ${iso(l.at(-1)?.blockTime)} → ${iso(l[0]?.blockTime)}`);
  }
  console.log('\npair                                                   shared  same-block   vs chance  hours  verdict');
  const rows = [];
  for (let i = 0; i < wallets.length; i++) for (let j = i + 1; j < wallets.length; j++) {
    const [x, y] = lists[wallets[i]].length <= lists[wallets[j]].length ? [wallets[i], wallets[j]] : [wallets[j], wallets[i]];
    if (!lists[x].length || !lists[y].length) continue;
    const c = compare(lists[x], lists[y]);
    if (c.shared) await verifyShared(c, lists[x], lists[y], x, y);
    rows.push({ x, y, c });
  }
  rows.sort((p, q) => (q.c.shared || 0) - (p.c.shared || 0) || (q.c.lift || 0) - (p.c.lift || 0));
  for (const { x, y, c } of rows) {
    const pair = `${label(x)} ~ ${label(y)}`.padEnd(54);
    if (!c.overlap) { console.log(`${pair} no time overlap in the last ${PAGES * 1000} txs`); continue; }
    if (c.thirdParty) c.verdict += ` [${c.thirdParty} third-party txs ignored]`;
    console.log(`${pair} ${String(c.shared).padStart(6)}  ${String(c.near).padStart(4)} (${(c.nearRate * 100).toFixed(0).padStart(2)}%)  ${c.lift.toFixed(1).padStart(8)}x  ${c.hours.toFixed(2)}  ${c.verdict}`);
  }
  console.log('\nshared = same transaction. same-block = within ~0.8 s of the other wallet. vs chance = how many times');
  console.log('more often than random timing would give. hours = similarity of active hours (1 = identical).');
}

// ---------- 2. Token probe ----------

async function token(mint, wallets) {
  const info = await rpc(RECENT, 'getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
  const prog = info?.value?.owner === TOKEN22 ? TOKEN22 : TOKEN;
  console.log(`token ${mint} (${prog === TOKEN22 ? 'Token-2022' : 'SPL'})\n`);
  for (const w of wallets) {
    const ata = associatedTokenAccount(w, mint, prog);
    const s = await sigs(ata, 3);
    const held = await rpc(RECENT, 'getTokenAccountsByOwner', [w, { mint }, { encoding: 'jsonParsed' }]).catch(() => null)
      || await rpc(ARCHIVE, 'getTokenAccountsByOwner', [w, { mint }, { encoding: 'jsonParsed' }]).catch(() => null);
    const now = (held?.value || []).reduce((t, a) => t + (a.account.data.parsed.info.tokenAmount.uiAmount || 0), 0);
    console.log(`${label(w).padEnd(30)} ${s.length ? `${s.length} txs, first ${iso(s.at(-1).blockTime)}, last ${iso(s[0].blockTime)}` : 'never touched it'}${now ? `, holds ${Math.round(now).toLocaleString()}` : ''}`);
  }
}

// ---------- 3. Launch ----------

async function launch(mint, n = 20) {
  const curve = findProgramAddress([Buffer.from('bonding-curve'), b58decode(mint)], PUMP);
  const s = await sigs(curve, 30);
  if (!s.length) return console.log('no pump.fun bonding curve found for this mint');
  const oldest = s.slice().reverse().filter((x) => !x.err).slice(0, n * 2);
  const buyers = [];
  let creator = null;
  for (const x of oldest) {
    const t = await rpc(ARCHIVE, 'getTransaction', [x.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }]).catch(() => null);
    if (!t) continue;
    const signer = t.transaction.message.accountKeys[0].pubkey;
    if (!creator && t.meta.logMessages?.some((l) => /Instruction: Create/.test(l))) { creator = signer; console.log(`creator ${label(signer)}  launched ${iso(x.blockTime)}`); }
    const got = (t.meta.postTokenBalances || []).some((b) => b.mint === mint && b.owner === signer && onCurve(b58decode(signer)) &&
      (b.uiTokenAmount.uiAmount || 0) > ((t.meta.preTokenBalances || []).find((p) => p.accountIndex === b.accountIndex)?.uiTokenAmount.uiAmount || 0));
    if (got && !buyers.some((b) => b.w === signer)) buyers.push({ w: signer, t: x.blockTime });
    if (buyers.length >= n) break;
  }
  const t0 = buyers[0]?.t;
  console.log(`\nfirst ${buyers.length} buyers (seconds after launch):`);
  for (const [i, b] of buyers.entries()) console.log(`${String(i + 1).padStart(3)}. ${b.w}  +${b.t - t0}s${N.has(b.w) ? `  ← tracked: ${N.get(b.w)}` : ''}${b.w === creator ? '  ← creator' : ''}`);
  console.log(`\nNext: node research/sleuth.mjs same ${creator || ''} <the buyers you care about>`);
}

// ---------- CLI ----------
if (import.meta.url === `file://${process.argv[1]}`) {
  const [cmd, ...args] = process.argv.slice(2);
  const t = Date.now();
  if (cmd === 'same' && args.length >= 2) await same(args.map(resolve));
  else if (cmd === 'token' && args.length >= 2) await token(args[0], args.slice(1).map(resolve));
  else if (cmd === 'launch' && args[0]) await launch(args[0], Number(args[1] || 20));
  else console.log('usage: sleuth.mjs same <w> <w>... | token <mint> <w>... | launch <mint> [n]');
  console.log(`\n(${((Date.now() - t) / 1000).toFixed(0)} s)`);
}
