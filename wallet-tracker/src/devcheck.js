import { createHash } from 'node:crypto';
import { rpcHttp, log } from './util.js';

/**
 * Pump.fun dump risk: on the launch curve nobody can pull liquidity, so the danger is the dev
 * (and wallets bundled with the dev) selling into buyers. From the rugcheck full report we know
 * what the dev holds now; this module finds what the dev held at peak, from the dev's own token
 * account history, so the alert can say "dev sold 80%".
 * Uses a free RPC (FREE_RPC_URL, default publicnode): a dev's token account has a handful of txs.
 */
const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';

export function b58decode(s) {
  let n = 0n;
  for (const c of s) {
    const i = ALPHABET.indexOf(c);
    if (i < 0) throw new Error('bad base58');
    n = n * 58n + BigInt(i);
  }
  const out = [];
  while (n > 0n) { out.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of s) { if (c !== '1') break; out.unshift(0); }
  return Buffer.from(out);
}

export function b58encode(buf) {
  let n = 0n;
  for (const b of buf) n = (n << 8n) | BigInt(b);
  let s = '';
  while (n > 0n) { s = ALPHABET[Number(n % 58n)] + s; n /= 58n; }
  for (const b of buf) { if (b !== 0) break; s = '1' + s; }
  return s;
}

// Ed25519 point check: a program address must NOT be a valid curve point.
const P = 2n ** 255n - 19n;
const modp = (a) => ((a % P) + P) % P;
function powmod(b, e) {
  let r = 1n;
  b = modp(b);
  while (e > 0n) { if (e & 1n) r = (r * b) % P; b = (b * b) % P; e >>= 1n; }
  return r;
}
const D = modp(-121665n * powmod(121666n, P - 2n));
export function onCurve(bytes) {
  const b = Buffer.from(bytes);
  b[31] &= 0x7f;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(b[i]);
  if (y >= P) return false;
  const y2 = (y * y) % P;
  const u = modp(y2 - 1n), v = modp(D * y2 + 1n);
  const x2 = (u * powmod(v, P - 2n)) % P;
  return x2 === 0n || powmod(x2, (P - 1n) / 2n) === 1n;
}

export function findProgramAddress(seeds, programId) {
  const prog = b58decode(programId);
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash('sha256');
    for (const s of seeds) h.update(s);
    h.update(Buffer.from([bump])).update(prog).update('ProgramDerivedAddress');
    const out = h.digest();
    if (!onCurve(out)) return b58encode(out);
  }
  throw new Error('no program address');
}

export function associatedTokenAccount(owner, mint, tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA') {
  return findProgramAddress([b58decode(owner), b58decode(tokenProgram), b58decode(mint)], ATA_PROGRAM);
}

/**
 * Most the dev held of this mint, read from the dev's token account history (capped at `maxTx`).
 * Returns { peak, txs } (ui amounts) or null when it can't tell.
 */
export async function devPeak(rpcUrl, { mint, creator, tokenProgram }, { maxTx = 6 } = {}) {
  try {
    const ata = associatedTokenAccount(creator, mint, tokenProgram);
    const sigs = await rpcHttp(rpcUrl, 'getSignaturesForAddress', [ata, { limit: 25 }], 4000);
    if (!Array.isArray(sigs)) return null;
    if (!sigs.length) return { peak: 0, txs: 0 };
    let peak = 0;
    // Oldest first: the dev's buy at launch is where the peak almost always is.
    const txs = await Promise.all(sigs.slice().reverse().slice(0, maxTx).map((s) =>
      rpcHttp(rpcUrl, 'getTransaction', [s.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1 }], 4000).catch(() => null)));
    for (const tx of txs) {
      for (const b of [...(tx?.meta?.preTokenBalances || []), ...(tx?.meta?.postTokenBalances || [])]) {
        if (b.mint === mint && b.owner === creator) peak = Math.max(peak, Number(b.uiTokenAmount?.uiAmountString || 0));
      }
    }
    return { peak, txs: sigs.length };
  } catch (e) {
    log(`[devcheck] ${mint.slice(0, 8)}: ${e.message}`);
    return null;
  }
}

/**
 * Holder picture from a rugcheck full report: dev %, top-10 % (curve/pool/locker accounts left out),
 * insider %. Percentages are of total supply.
 */
const isWallet = (a) => { try { return onCurve(b58decode(a)); } catch { return false; } };

export function holderStats(r) {
  if (!r || !r.token) return null;
  const supply = Number(r.token.supply) / 10 ** (r.token.decimals ?? 6);
  if (!(supply > 0)) return null;
  const skip = new Set((r.markets || []).flatMap((m) => [m.pubkey, m.liquidityAAccount, m.liquidityBAccount]).filter(Boolean));
  for (const [addr, k] of Object.entries(r.knownAccounts || {})) if (k?.type === 'AMM' || k?.type === 'LOCKER') skip.add(addr);
  const holders = (r.topHolders || []).filter((h) => !skip.has(h.owner) && !skip.has(h.address));
  const top10 = holders.slice(0, 10).reduce((s, h) => s + (h.pct || 0), 0);
  const insider = holders.filter((h) => h.insider).reduce((s, h) => s + (h.pct || 0), 0);
  const maxHolder = holders.reduce((m, h) => Math.max(m, h.pct || 0), 0);
  // Rugcheck sometimes names a program account (e.g. a pump.fun fee vault) as creator: not a person.
  const creator = r.creator && isWallet(r.creator) ? r.creator : null;
  const devNow = creator && typeof r.creatorBalance === 'number' ? r.creatorBalance / 10 ** (r.token.decimals ?? 6) : null;
  const ageH = r.detectedAt ? (Date.now() - Date.parse(r.detectedAt)) / 3_600_000 : null;
  return {
    creator,
    ageH,
    devNow,
    devPct: devNow != null ? (devNow / supply) * 100 : null,
    top10Pct: top10,
    insiderPct: insider,
    maxHolderPct: maxHolder,
    insiderNets: r.graphInsidersDetected || 0,
    supply,
  };
}

/** "👤 Dev sold 100% · Top 10 hold 28% · Insiders 12%" plus a warning level. */
export function dumpRisk(h, peak) {
  if (!h) return null;
  const parts = [];
  let warn = false;
  if (peak && peak.peak > 0 && h.devNow != null) {
    const sold = Math.max(0, Math.min(100, Math.round((1 - h.devNow / peak.peak) * 100)));
    if (sold >= 50) warn = true;
    const had = fmtPct((peak.peak / h.supply) * 100);
    parts.push(sold > 0 ? `Dev sold ${sold}% of his ${had}` : `Dev holds ${fmtPct(h.devPct)}, not sold`);
  } else if (h.devPct != null) {
    if (h.devPct >= 5) warn = true;
    const fresh = h.ageH != null && h.ageH < 36;
    parts.push(peak && peak.peak === 0 && peak.txs === 0 && fresh && !h.devNow ? `Dev didn't buy` : `Dev holds ${fmtPct(h.devPct)}`);
  }
  if (h.top10Pct) {
    if (h.top10Pct >= 40) warn = true;
    parts.push(`Top 10 hold ${fmtPct(h.top10Pct)}`);
  }
  if (h.insiderPct >= 1) {
    if (h.insiderPct >= 15) warn = true;
    parts.push(`Insiders hold ${fmtPct(h.insiderPct)}`);
  }
  if (!parts.length) return null;
  const clean = !warn && cleanSpread(h);
  return { warn, clean, insiderPct: h.insiderPct ?? null, line: `${warn ? '⚠️' : clean ? '✅ Clean spread ·' : '👤'} ${parts.join(' · ')}` };
}

/**
 * Clean spread, the holder picture of this month's best runners (top 10 held 16-32%, dev ~0%):
 * top 10 at most 30%, dev under 2%, insiders under 5%, no single wallet over 8%.
 * Only said when the top-10 number is known.
 */
export const CLEAN = { top10: 30, dev: 2, insider: 5, maxHolder: 8 };
export function cleanSpread(h) {
  if (!h || !(h.top10Pct > 0)) return false;
  return h.top10Pct <= CLEAN.top10 && (h.devPct == null || h.devPct < CLEAN.dev) && (h.insiderPct || 0) < CLEAN.insider && (h.maxHolderPct ?? 0) <= CLEAN.maxHolder;
}

const fmtPct = (p) => (p === 0 ? '0%' : p < 1 ? `${p.toFixed(1)}%` : `${Math.round(p)}%`);
