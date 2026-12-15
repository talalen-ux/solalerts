# Wallet buy tracker -> Telegram

Streams buys from the wallets in `wallets.csv` (Solana + EVM) over websockets and posts each one to a Telegram channel. It flags clusters, where 2 or more tracked wallets buy the same token within `CLUSTER_WINDOW_HOURS`.

It needs an **always-on** host (VPS, Railway, Fly). Serverless hosts like Vercel can't hold the websockets open.

    cp .env.example .env   # fill in
    npm install && npm start
    DRY_RUN=1 npm start    # print alerts instead of sending
