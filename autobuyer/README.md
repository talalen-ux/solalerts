# Auto-buyer

Buys the wallet tracker's strongest calls and manages the exits. **Paper mode by default:** it simulates every
trade at real prices (10% worse than the screen, each way) and reports PnL, without touching a wallet. Run it in
paper mode for at least a week; go live only if `/pnl` is positive.

```
wallet-tracker ──signed webhook (alert / exit)──▶ autobuyer ──Jupiter swap──▶ your hot wallet
```

## What it buys (defaults, from the tracker's 465-token winners-vs-flops analysis)
Only alerts that are **all** of:
- 🎓 **CURVE** (2nd different person buying on the launch curve), **S-tier**, or **3+ different people** in (`BUY_TIERS`)
- market cap ≤ **$30K** (`MAX_ENTRY_MC`)
- not a copycat ticker, no ⛔ safety danger, not a weak wallet, not a solo buy with no socials
- a token it has not bought in the last 30 days, under the open-position cap, and the alert is < 60s old

## How it sells
| Rule | Default |
|---|---|
| Take profit 1 | sell **50%** at **2x** (`TP1_X`, `TP1_PCT`) |
| Take profit 2 | sell **50% of the rest** at **5x** (`TP2_X`, `TP2_PCT`) |
| Trailing stop (after TP1) | sell the rest **40%** below the peak (`TRAIL_PCT`) |
| Stop loss (before TP1) | sell all at **−40%** (`STOP_PCT`) |
| Time stop | sell all after **24h** if TP1 never hit (`TIME_STOP_HOURS`) |
| 🚪 Exit signal | sell all when the tracker reports 2 tracked buyers sold (`SELL_ON_EXIT`) |

Prices are checked every 15s (`POLL_SECONDS`) from DexScreener.

## Risk limits
`BUY_SOL` (0.2) per trade · `MAX_OPEN` (5) positions · `DAILY_LOSS_SOL` (1): buying stops for the rest of the UTC day
once today's realized loss reaches it · `SLIPPAGE_BPS` (2000 = 20%) · `/pause` and `/sellall` in Telegram.

## Set up on Railway
1. **New service** in the same Railway project → from this GitHub repo → Settings → **Root Directory: `autobuyer`**.
   Name the service `autobuyer`. Add a **volume** mounted at `/data`.
2. **Variables** on the auto-buyer:
   - `AGENT_WEBHOOK_SECRET` = a long random string
   - `DATA_DIR=/data`
   - `PORT=8080`
   - optional Telegram: create a **new bot** with @BotFather (not the tracker's bot), add it to a private chat or
     group, then set `AUTOBUY_BOT_TOKEN` and `AUTOBUY_CHAT_ID`.
3. **Variables** on the wallet tracker:
   - `AGENT_WEBHOOK_URL=http://autobuyer.railway.internal:8080/hook` (add it after a comma if you already have a URL there)
   - `AGENT_WEBHOOK_SECRET` = the same string as above
4. Deploy. The auto-buyer posts "Auto-buyer started in PAPER mode". `GET /health` shows mode and open positions.

## Going live (only after paper results are good)
1. Make a **fresh Solana wallet** just for this, and fund it with only what you can lose (plus ~0.05 SOL for fees).
2. Set `PRIVATE_KEY` (its base58 secret key, as exported from Phantom) **in Railway variables only**: never in the
   repo or in chat. Set `HELIUS_API_KEY` (or `SOLANA_RPC_URL`) for fast sending.
3. Set `LIVE=1` and redeploy. It posts "🔴 LIVE auto-buyer started" with the wallet balance.
4. To stop: `/pause` (stops buying, still manages exits), `/sellall`, or set `LIVE=0`.

Swaps go through Jupiter (quote → swap → signed locally → sent with a priority fee). It refuses to sign any
transaction whose fee payer is not its own wallet.

## Telegram commands (auto-buyer bot)
`/positions` · `/pnl` · `/pause` · `/resume` · `/sellall` · `/skipped` (why alerts were not bought)

## Honest caveats
- You enter **after** the tracked wallet, usually seconds later and at a higher price. Paper mode charges 10% each way for this.
- The buy rules come from a few days of data; the tracker's `/calls` shows live hit rates per alert type. Tighten `BUY_TIERS` if one type underperforms.
- Memecoins can go to zero between two price checks. Size every trade as a loss you accept.
