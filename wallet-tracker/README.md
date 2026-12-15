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
