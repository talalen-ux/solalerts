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
