import { fetchJson } from './util.js';

/**
 * Focus filter (/focus on|off). From a 2026-12-20 study of 34 mooners vs 60 flops bought by the same
 * tracked wallets, the two launch-time traits that leaned mooner were a description in the token's
 * launch metadata (78% vs 50%) and a launch between 18:00 and 23:59 UTC (53% vs 38%).
 * A solo buy passes when neither trait is known to be missing. Multi-wallet and tiered buys always pass.
 */
export const FOCUS_HOURS = [18, 23];

/** Launch metadata JSON (pump.fun puts it on IPFS). Resolves the description: string, '' (none) or null (unreadable). */
const descCache = new Map();
export function launchDescription(uri, timeout = 2500) {
  if (!uri) return Promise.resolve(null);
  if (descCache.has(uri)) return descCache.get(uri);
  const urls = [uri];
  const ipfs = uri.split('/ipfs/')[1];
  if (ipfs) urls.push(`https://dweb.link/ipfs/${ipfs}`);
  const p = Promise.any(urls.map((u) => fetchJson(u, { timeout })))
    .then((j) => (typeof j?.description === 'string' ? j.description.trim() : ''))
    .catch(() => null);
  descCache.set(uri, p);
  if (descCache.size > 5000) descCache.delete(descCache.keys().next().value);
  return p;
}

/**
 * { pass, reason } for a solo buy. launchAt: ms or ISO; description: string | '' | null (unknown).
 * Unknown data never blocks an alert.
 */
export function focusCheck({ launchAt, description }) {
  const t = launchAt ? new Date(launchAt) : null;
  const hour = t && !isNaN(t) ? t.getUTCHours() : null;
  if (hour != null && (hour < FOCUS_HOURS[0] || hour > FOCUS_HOURS[1])) return { pass: false, reason: 'focus-hour' };
  if (description === '') return { pass: false, reason: 'focus-no-description' };
  return { pass: true, reason: null };
}
