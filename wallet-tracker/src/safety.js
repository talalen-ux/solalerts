import { fetchJson, log } from './util.js';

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
  const j = await fetchJson(`https://api.rugcheck.xyz/v1/tokens/${mint}/report/summary`, { timeout: 2500 });
  if (!j || !Array.isArray(j.risks)) return null;
  const risks = j.risks.map((r) => ({ name: r.name, level: r.level, value: r.value }));
  return {
    level: worst(risks.map((r) => r.level)),
    score: j.score_normalised ?? null,
    risks,
    lpLockedPct: typeof j.lpLockedPct === 'number' ? j.lpLockedPct : null,
  };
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

/** One alert line, e.g. "🛡 Safe · LP locked 100%" or "⛔ LP unlocked, Low liquidity". */
export function safetyLine(s) {
  if (!s) return null;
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
