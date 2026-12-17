/**
 * Alert tiers, from the 2026-12-16 winners-vs-control analysis (research/report-2026-12-16.md):
 *  - a 2nd tracked wallet buying within 10 minutes of the first hit 3x+ 60% of the time
 *    (base rate 22%); 3+ wallets in hit 7/8 (partly because late buyers pile into runners).
 *  - tokens first bought by weak wallets (DROP verdict) hit 0/20, so those wallets never
 *    trigger a tier.
 *
 * holders: Map(personKey -> { name, first }) for one token (first = that person's first buy time).
 * me: person key of the current buyer. Returns null or
 *   { level: 'S'|'A', count, fastMs, firstName, top: [names] }.
 */
export function computeTier(holders, me, now, { fastMs = 10 * 60_000, bundleMs = 0, top = new Set(), weak = new Set() } = {}) {
  if (!holders || !holders.has(me) || weak.has(me)) return null;
  const sorted = [...holders].filter(([k]) => !weak.has(k)).sort((a, b) => a[1].first - b[1].first);
  if (sorted.length < 2) return null;
  const [firstKey, first] = sorted[0];
  // Wallets buying within bundleMs of the first are usually the same person (2026-12-17 research:
  // on flops the 2nd "buyer" came a median 6s after the first, on winners ~14 min): don't count them.
  const strong = sorted.filter(([k, v], i) => i === 0 || v.first - first.first >= bundleMs);
  if (strong.length < 2 || !strong.some(([k]) => k === me)) return null;
  const mine = holders.get(me);
  if (firstKey === me) return null; // the first wallet's adds are not a new signal
  const gap = mine.first - first.first;
  // Only the moment a new wallet joins is an event: repeat buys by the same person don't re-trigger.
  if (now - mine.first > 60_000) return null;
  const count = strong.length;
  const fast2 = strong[1][1].first - first.first <= fastMs; // 2nd wallet came within fastMs of the 1st
  const topIn = strong.filter(([k]) => top.has(k)).map(([, v]) => v.name);
  let level = null;
  if ((fast2 && topIn.length) || (count >= 3 && gap <= 3600_000)) level = 'S';
  else if ((fast2 && gap <= fastMs) || count >= 3) level = 'A';
  return level && { level, count, fastMs: gap, firstName: first.name, top: topIn };
}

/**
 * Distinct people in a token, in buy order: weak wallets left out, and anyone who joined within
 * bundleMs of the first buyer folded into them (same person's other wallet / bundle).
 */
export function distinctPeople(holders, { bundleMs = 0, weak = new Set() } = {}) {
  const sorted = [...holders].filter(([k]) => !weak.has(k)).sort((a, b) => a[1].first - b[1].first);
  if (!sorted.length) return [];
  const t0 = sorted[0][1].first;
  return sorted.filter(([, v], i) => i === 0 || v.first - t0 >= bundleMs);
}

export const parseNames = (s) => new Set(String(s || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean));
