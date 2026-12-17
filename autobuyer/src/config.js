/**
 * Every setting is a Railway variable. Defaults come from the 2026-12-17 winners-vs-flops analysis
 * of 465 tokens (wallet-tracker research): buy only the strongest signals, sell into strength.
 */
export function loadConfig(env = process.env) {
  const num = (k, d) => (env[k] != null && env[k] !== '' ? Number(env[k]) : d);
  const list = (k, d) => String(env[k] ?? d).split(',').map((s) => s.trim()).filter(Boolean);
  return {
    live: env.LIVE === '1', // anything else = paper trading (no key needed, no real orders)
    port: num('PORT', 8080),
    secret: env.AGENT_WEBHOOK_SECRET || '',
    dataDir: env.DATA_DIR || 'data',
    rpcUrl: env.SOLANA_RPC_URL || (env.HELIUS_API_KEY ? `https://mainnet.helius-rpc.com/?api-key=${env.HELIUS_API_KEY}` : 'https://solana-rpc.publicnode.com'),
    privateKey: env.PRIVATE_KEY || '', // base58 64-byte secret of a FRESH hot wallet; only read when LIVE=1

    // What to buy
    tiers: list('BUY_TIERS', 'CURVE,S,3IN'), // CURVE = 2nd different person on the launch curve; S = S-tier; 3IN = 3+ people
    maxEntryMc: num('MAX_ENTRY_MC', 30_000), // won 86% with a fast 2nd buyer under $30K
    minLiquidity: num('MIN_LIQUIDITY', 0),
    requireSocials: env.REQUIRE_SOCIALS === '1',
    skipCopycat: env.SKIP_COPYCAT !== '0',
    skipDanger: env.SKIP_DANGER !== '0',
    maxAlertAgeMs: num('MAX_ALERT_AGE_SECONDS', 60) * 1000, // never act on a stale alert

    // How much
    buySol: num('BUY_SOL', 0.2),
    maxOpen: num('MAX_OPEN', 5),
    dailyLossSol: num('DAILY_LOSS_SOL', 1), // buying pauses until 00:00 UTC once today's realized loss reaches this

    // Exits: sell TP1_PCT% of the bag at TP1_X, then TP2_PCT% of what is left at TP2_X, trail the rest.
    tp1X: num('TP1_X', 2),
    tp1Pct: num('TP1_PCT', 50),
    tp2X: num('TP2_X', 5),
    tp2Pct: num('TP2_PCT', 50),
    trailPct: num('TRAIL_PCT', 40), // after TP1: sell the rest when price falls this % from its peak
    stopPct: num('STOP_PCT', 40), // before TP1: sell everything at this % loss
    timeStopHours: num('TIME_STOP_HOURS', 24), // sell everything after this long if TP1 was never hit
    sellOnExit: env.SELL_ON_EXIT !== '0', // the tracker's 🚪 "2 tracked buyers sold" event

    // Execution
    slippageBps: num('SLIPPAGE_BPS', 2000),
    priorityLamports: num('PRIORITY_LAMPORTS', 300_000),
    paperSlippage: num('PAPER_SLIPPAGE', 0.1), // paper fills assume 10% worse than the screen price
    pollMs: num('POLL_SECONDS', 15) * 1000,

    // Telegram (a SEPARATE bot from the tracker's, or the two would fight over updates)
    tgToken: env.AUTOBUY_BOT_TOKEN || '',
    tgChat: env.AUTOBUY_CHAT_ID || '',
  };
}
