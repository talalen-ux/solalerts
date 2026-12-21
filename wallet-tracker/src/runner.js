/**
 * Runner score: how a token looks at alert time against the patterns that separated runners
 * from flops in a 119-token Solana study (2026-12-21, each token measured from its first $50K):
 *  - Fast: reached $50K within 15 min of launch (5x in 4 of 5 unbiased tokens vs 13% otherwise),
 *    within 60 min also helped.
 *  - Volume: $60K+ traded recently (study: 30 min before $50K; here DexScreener's 1h volume).
 *  - Clean: few bundled/insider wallets (study: 20 or fewer bundlers = 56% 5x vs 11%). The bot has
 *    no GMGN key, so this uses rugcheck's insider holdings and the dump check.
 * Only for tokens at $50K+ (the study's starting point). A guide, not a guarantee.
 */
export const RUNNER = { minMcap: 50_000, fastMin: 15, quickMin: 60, vol: 60_000, insiderOk: 5, insiderBad: 15 };

const usd = (n) => (n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : `$${Math.round(n / 1e3)}K`);

/**
 * { score 0-4, parts, line } or null when the score doesn't apply.
 * launchAt: ms or ISO; dump: devcheck dumpRisk() result ({ warn, insiderPct }).
 */
export function runnerScore({ mcap, launchAt, vol1h, dump, now = Date.now() } = {}) {
  if (!(mcap >= RUNNER.minMcap)) return null;
  const t = launchAt ? new Date(launchAt).getTime() : NaN;
  const ageMin = Number.isFinite(t) && t <= now ? (now - t) / 60_000 : null;
  let score = 0;
  const parts = [];
  // Above $50K now and this young means it got there at least this fast.
  if (ageMin != null && ageMin <= RUNNER.fastMin) {
    score += 2;
    parts.push(`⚡ $50K+ in ${Math.max(1, Math.round(ageMin))}m`);
  } else if (ageMin != null && ageMin <= RUNNER.quickMin) {
    score += 1;
    parts.push(`$50K+ in ${Math.round(ageMin)}m`);
  }
  if (vol1h >= RUNNER.vol) {
    score += 1;
    parts.push(`1h vol ${usd(vol1h)}`);
  }
  const ins = dump?.insiderPct;
  if (dump && (dump.warn || ins >= RUNNER.insiderBad)) {
    score -= 1;
    parts.push('crowded holders');
  } else if (dump && ins != null && ins < RUNNER.insiderOk) {
    score += 1;
    parts.push('few insiders');
  }
  score = Math.max(0, Math.min(4, score));
  if (!parts.length) parts.push('no runner signs yet');
  return { score, parts, line: `${score >= 3 ? '🚀' : score === 2 ? '📈' : '▫️'} Runner score ${score}/4 · ${parts.join(' · ')}` };
}
