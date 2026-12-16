# Wallet buy tracker -> Telegram

Streams buys from the wallets in `wallets.csv` (Solana + EVM) over websockets and posts each one to a Telegram channel. It flags clusters, where 2 or more tracked wallets buy the same token within `CLUSTER_WINDOW_HOURS`.

It needs an **always-on** host (VPS, Railway, Fly). Serverless hosts like Vercel can't hold the websockets open.

    cp .env.example .env   # fill in
    npm install && npm start
    DRY_RUN=1 npm start    # print alerts instead of sending

## Deploy on Railway

1. Railway → New Project → Deploy from GitHub repo → `talalen-ux/solalerts`.
2. Service Settings → **Root Directory** = `wallet-tracker`. Set the branch to the one this code is on.
3. Variables → add the variables from `.env.example` (at least `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `HELIUS_API_KEY` and one `*_WS_URL` for each EVM chain you want).
4. Deploy. A "✅ Wallet tracker online" message in the channel means it's running.

To change wallets, edit `wallets.csv` and push. Railway redeploys on its own.

## Wallet hit rate

Each wallet's first buy of a token is followed for 24h, with the price checked every 3 minutes. A buy counts as a **hit** if the token reaches `HIT_MULTIPLE` (default 2x) of the wallet's entry price within those 24h.
- Once a wallet has 3 or more finished buys, its alerts show a line like `🎯 kenzo pf: 7/12 buys hit 2x (58%) · median peak 2.4x`.
- A leaderboard is posted daily at `REPORT_HOUR_UTC` (default 00:00 UTC).
- History covers the last 30 days and is stored in `DATA_DIR`. On Railway, add a **Volume** mounted at `/data` and set `DATA_DIR=/data`. Without a volume, the history resets on every deploy.

## Agent webhook (feed for a trading bot)

Set `AGENT_WEBHOOK_URL` (one or more URLs, comma-separated) and `AGENT_WEBHOOK_SECRET` (any long random string, the same one on both sides). Every buy and sell is then POSTed as JSON the moment it's detected, before any enrichment and before Telegram.
- The tracker won't send unsigned. If the secret is missing, the feed stays off.
- If the agent runs in **another Railway project**, use its public domain (`https://….up.railway.app/hook`).
- If it runs in the **same project**, use its private address (`http://agent.railway.internal:PORT/hook`). Private traffic never leaves Railway and is faster.

```json
{ "type": "trade", "side": "buy", "chain": "solana",
  "token": "63hc…pump", "wallet": "7YH3…ws18", "walletName": "A / Missor 2",
  "tokenAmount": 5945977.56, "quote": { "amount": 1988.5, "symbol": "USDC", "usd": 1988.5 },
  "soldPct": null, "realizedPnl": null, "buyNumber": 1,
  "clusterWallets": ["A / Missor 2", "kenzo pf"],
  "walletStats": { "buysFollowed": 12, "hitRate": 0.58, "hitMultiple": 2, "medianPeak": 2.4,
                   "closedTrades": 8, "profitableRate": 0.62, "realizedPnlUsd": 3200 },
  "tx": "…", "detectedAt": 1797369600000 }
```

Verify each request in the agent before acting on it (Node example):

```js
import { createHmac, timingSafeEqual } from 'node:crypto';
function verify(req, rawBody, secret) {
  const ts = req.headers['x-tracker-timestamp'];
  const sig = req.headers['x-tracker-signature'] || '';
  if (!ts || Math.abs(Date.now() - Number(ts)) > 30_000) return false; // stale or replayed
  const want = 'sha256=' + createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want));
}
```

The tracker only reports trades. All buying decisions, sizing and risk limits belong in the agent. Use `clusterWallets` and `walletStats` to be selective rather than copying every buy.
