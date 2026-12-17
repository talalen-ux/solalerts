/**
 * Should this tracker alert be bought? Returns { buy: true } or { buy: false, why }.
 * Rules (wallet-tracker 2026-12-17 pooled analysis, 465 tokens, base hit rate 16%):
 *   🎓 curve buy + 2nd different person: 12 winners / 1 flop
 *   3+ different people in:               16 winners / 1 flop
 *   solo buy, no socials:                 13 winners / 177 flops (never bought here)
 */
export function decide(a, cfg, { holding = () => false, openCount = 0, paused = false } = {}) {
  if (a.type !== 'alert') return { buy: false, why: 'not-an-alert' };
  if (a.chain !== 'solana') return { buy: false, why: 'chain' };
  if (paused) return { buy: false, why: 'paused' };
  if (a.at && Date.now() - a.at > cfg.maxAlertAgeMs) return { buy: false, why: 'stale' };
  if (holding(a.token)) return { buy: false, why: 'already-bought' };
  if (openCount >= cfg.maxOpen) return { buy: false, why: 'max-open' };

  const people = a.people || 1;
  const tierOk =
    (cfg.tiers.includes('CURVE') && a.tier === 'CURVE') ||
    (cfg.tiers.includes('S') && a.tier === 'S') ||
    (cfg.tiers.includes('A') && a.tier === 'A') ||
    (cfg.tiers.includes('3IN') && people >= 3) ||
    (cfg.tiers.includes('SCOUT') && a.scout);
  if (!tierOk) return { buy: false, why: 'signal-too-weak' };
  if (a.weak) return { buy: false, why: 'weak-wallet' };
  if (!(a.mcap > 0)) return { buy: false, why: 'no-mcap' };
  if (a.mcap > cfg.maxEntryMc) return { buy: false, why: 'mcap-too-high' };
  if (cfg.minLiquidity && !(a.liquidity >= cfg.minLiquidity) && !a.onCurve) return { buy: false, why: 'low-liquidity' };
  if (cfg.skipCopycat && a.copycat) return { buy: false, why: 'copycat' };
  if (cfg.skipDanger && a.safety === 'danger') return { buy: false, why: 'safety-danger' };
  if (cfg.requireSocials && !a.hasSocials) return { buy: false, why: 'no-socials' };
  if (!a.hasSocials && people < 2) return { buy: false, why: 'solo-no-socials' };
  return { buy: true };
}
