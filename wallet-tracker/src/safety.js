import { fetchJson, log, withTimeout } from './util.js';
import { holderStats, devPeak, dumpRisk } from './devcheck.js';
import { launchDescription } from './focus.js';

const env = process.env;
const DEV_CHECK = env.DEV_CHECK !== '0';
const FREE_RPC = env.FREE_RPC_URL || 'https://solana-rpc.publicnode.com';

/**
 * Free token-safety second opinion, cached per token. Never a guarantee.
 *  - Solana: rugcheck.xyz report summary (risk list, normalised score 0-100, LP locked %).
 *  - EVM:    honeypot.is (honeypot simulation, buy/sell tax, open source).
 * Returns { level: 'ok'|'warn'|'danger', score?, risks: [{ name, level }], lpLockedPct?, buyTax?, sellTax? } or null.
 */
const cache = new Map();
const CACHE_MS = 15 * 60_000;
const HP_CHAIN = { ethereum: 1, base: 8453, bsc: 56 };

export async function tokenSafety(chain, token) {
  const key = `${chain}:${token}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.v;
  let v = null;
  try {
    v = chain === 'solana' ? await rugcheck(token) : HP_CHAIN[chain] ? await honeypot(chain, token) : null;
  } catch (e) {
    log(`[safety] ${chain} ${token.slice(0, 8)}: ${e.message}`);
  }
  if (v) {
    cache.set(key, { at: Date.now(), v });
    if (cache.size > 5000) cache.delete(cache.keys().next().value);
  }
  return v;
}

async function rugcheck(mint) {
  // Full report (~9 KB, ~0.5 s): risks plus creator and top holders for the pump.fun dump check.
  const j = await fetchJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/report`, { timeout: 2500 });
  if (!j || !Array.isArray(j.risks)) return null;
  const risks = j.risks.map((r) => ({ name: r.name, level: r.level, value: r.value }));
  // On the pump.fun curve nobody can pull liquidity, so "LP locked" means nothing there.
  const amm = (j.markets || []).find((m) => m.marketType !== 'pump_fun');
  const lp = amm?.lp?.lpLockedPct;
  const out = {
    level: worst(risks.map((r) => r.level)),
    score: j.score_normalised ?? null,
    risks,
    lpLockedPct: typeof lp === 'number' ? lp : null,
    // For the focus filter: when rugcheck first saw the token, and the launch description.
    launchAt: j.detectedAt || null,
    description: undefined,
  };
  const descP = launchDescription(j.tokenMeta?.uri).then((d) => (out.description = d));
  if (DEV_CHECK) {
    const h = holderStats(j);
    // The dev history lookup gets 0.9 s; if slower, it still lands in the cache for the next alert.
    const devP = h?.creator ? devPeak(FREE_RPC, { mint, creator: h.creator, tokenProgram: j.tokenProgram }) : Promise.resolve(null);
    const peak = await withTimeout(devP, 900);
    out.dump = dumpRisk(h, peak);
    if (!peak && h?.creator) devP.then((p) => { if (p) out.dump = dumpRisk(h, p); });
  }
  // Late metadata still fills the cache for the next alert on this token; unknown never blocks.
  await withTimeout(descP, DEV_CHECK ? 300 : 900);
  return out;
}

async function honeypot(chain, address) {
  const j = await fetchJson(`https://api.honeypot.is/v2/IsHoneypot?address=${address}&chainID=${HP_CHAIN[chain]}`, { timeout: 2500 });
  if (!j || !j.summary) return null;
  const risks = [];
  if (j.honeypotResult?.isHoneypot) risks.push({ name: 'Honeypot (cannot sell)', level: 'danger' });
  const buyTax = j.simulationResult?.buyTax, sellTax = j.simulationResult?.sellTax;
  if (sellTax > 10 || buyTax > 10) risks.push({ name: `Tax ${Math.round(buyTax ?? 0)}/${Math.round(sellTax ?? 0)}%`, level: sellTax > 30 ? 'danger' : 'warn' });
  if (j.contractCode && j.contractCode.openSource === false) risks.push({ name: 'Closed source', level: 'warn' });
  for (const f of j.summary.flags || []) risks.push({ name: f.flag || f.description || String(f), level: f.severity === 'high' || f.severity === 'critical' ? 'danger' : 'warn' });
  return { level: worst(risks.map((r) => r.level)), risks, buyTax, sellTax };
}

const worst = (levels) => (levels.includes('danger') ? 'danger' : levels.includes('warn') ? 'warn' : 'ok');

/** Alert lines, e.g. "🛡 No flags" plus "⚠️ Dev sold 80% of his 4% · Top 10 hold 31%". */
export function safetyLine(s) {
  if (!s) return null;
  // Only problems are shown: a clean token gets no "No flags" / "Clean spread" line.
  const main = s.level === 'ok' ? null : riskLine(s);
  const dump = s.dump && !s.dump.clean ? s.dump.line : null;
  return [main, dump].filter(Boolean).join('\n') || null;
}

function riskLine(s) {
  const lp = s.lpLockedPct != null ? `LP locked ${Math.round(s.lpLockedPct)}%` : null;
  const tax = s.buyTax != null ? `Tax ${Math.round(s.buyTax)}/${Math.round(s.sellTax ?? 0)}%` : null;
  if (s.level === 'ok') return `🛡 No flags${lp ? ` · ${lp}` : ''}${tax ? ` · ${tax}` : ''}`;
  const names = s.risks
    .filter((r) => r.level === 'danger')
    .concat(s.risks.filter((r) => r.level !== 'danger'))
    .slice(0, 3)
    .map((r) => r.name.replace(/^Large Amount of /, ''));
  return `${s.level === 'danger' ? '⛔' : '⚠️'} ${names.join(', ')}${s.score != null ? ` · risk ${s.score}/100` : ''}`;
}
