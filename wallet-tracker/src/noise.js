/**
 * Alert noise filter. Every trade still feeds stats, PnL, tiers and the agent webhook;
 * this only decides whether it is worth a Telegram message.
 *
 * Measured on 2026-12-17 (24h, 1,172 tracked trades): 425 of 694 buys were repeat buys of a
 * token the person already held, 175 sells were partial trims under 50%, and 110 buys came
 * from weak (losing) wallets buying alone.
 */
export function noiseRules(env = {}) {
  const num = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  return {
    minUsd: num('MIN_BUY_USD', 50), // buys and sells smaller than this are muted
    repeatHours: num('REPEAT_MUTE_HOURS', 6), // same person + token again within this window = repeat
    addMultiple: num('ADD_MULTIPLE', 2), // ...unless it's at least this many times their first buy
    sellMinPct: num('SELL_MIN_PCT', 50), // sells trimming less than this % of the bag are muted
    maxMcapUsd: num('MAX_MCAP_USD', 2_000_000), // buys above this market cap are muted (0 = off)
    weakNeedPeople: num('WEAK_MIN_PEOPLE', 3), // weak wallets only alert inside a cluster this big
  };
}

/**
 * ctx: { side, spentUsd, repeat: { n, firstUsd } | null, soldPct, weak, people, tier, mcap }
 * Returns null to alert, or a short reason string when muted.
 */
export function muteReason(ctx, r) {
  const { side, spentUsd, repeat, soldPct, weak, people = 1, tier, mcap } = ctx;
  if (r.minUsd && spentUsd != null && spentUsd < r.minUsd) return 'small';
  if (side === 'sell') {
    if (weak) return 'weak-wallet';
    if (soldPct != null && soldPct < r.sellMinPct) return 'partial-sell';
    if (soldPct == null && spentUsd != null && spentUsd < 250) return 'partial-sell';
    return null;
  }
  if (tier) return null; // tiered alerts always go out
  if (repeat && repeat.n > 1 && !(spentUsd >= r.addMultiple * (repeat.firstUsd || Infinity))) return 'repeat-buy';
  if (weak && people < r.weakNeedPeople) return 'weak-wallet';
  if (r.maxMcapUsd && mcap > r.maxMcapUsd) return 'large-cap';
  return null;
}
