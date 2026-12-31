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

## Reading the results without Telegram

Set `DATA_KEY` (16 or more random characters, not the same as `OFFICE_KEY`) and give the Railway service a public domain. `/data/top?hours=24`, `/data/test`, `/data/calls`, `/data/buys` and `/data/signs` then answer requests that send `Authorization: Bearer <key>`. Read only; off without the key.

## Alert office (3D game page)

Twelve paper traders with $10,000 of pretend money each: eight react to the posted alerts, four trade BTC, ETH, SOL and HYPE on Hyperliquid prices with leverage (real fees, funding and liquidations). It never holds a wallet, a key or order code.

**Rules.** The Hyperliquid four decide once per closed 4-hour bar. Each is a panel of simple rules over several time spans that vote on direction; wild coins get smaller positions. The coin traders skip coins under $50K, aim for far targets, cut at -40% and never hold past 3 hours. These rules were picked on 503 alerts and checked on 943 others (prices 5 minutes after the wallet bought): the loss per dollar fell by half or more for Yuki, Ryu, Mika and Sora, a little for Hana, Kaze and Jin, and not at all for Taro. All eight still lost 15 to 23 cents per dollar there.

**Training.** Soon after the start and then weekly, every trader is retrained. Hyperliquid: the say of each rule moves a small step towards what worked over the whole price history (up to 5,000 bars of 4 hours), and only if the monthly results do not get less steady. Coins: single changes are tried on the recorded alerts and one is kept only if it was clearly better in both halves. Often nothing changes; following the latest winner lost money in tests. The panel in the game shows each trader's level and what was learnt.

**Going broke.** A trader who falls to 10% of the starting money is broke: every trade is reviewed, other rule sets are tested on real prices in two separate halves, and the one with the best worse half takes the desk. Accounts are kept in `office.json`, every trade ever made in `trades.jsonl` and the recent alerts and prices (28 days) in `tape.jsonl`, all in the data folder, so it needs a permanent volume. Off by default.

1. In Railway, add the variable `OFFICE_KEY`: 16 or more random characters that you make up.
2. In Railway, open the service's Settings, then Networking, and generate a public domain.
3. Open the domain, pick "Connect to my live alerts" and enter the key.

Anyone with the address can open the page and its replay; live alerts need the key. Wallets show as "Smart wallet N", never by name. The traders' books live in `DATA_DIR/office.json`, so keep `DATA_DIR` on the volume.

## Sleuth: fast wallet questions

`research/sleuth.mjs` answers "same person?", "did they touch this token?" and "who launched and bought first?"
from signature lists (1,000 transactions per request) instead of reading every transaction:

    node research/sleuth.mjs same zinc 5ie2… 7N4b… "Tomj pf"     # same operator? shared txs, same-block rate vs chance, active hours
    node research/sleuth.mjs token <mint> "Tomj pf" Ew6q…          # one request per wallet, via its computed token account
    node research/sleuth.mjs launch <mint> 20                      # creator and first buyers of a pump.fun token

Read full transactions (`links.mjs`, `analyze.mjs`) only for the shortlist it leaves.

## Daily wallet scout

Once a day (`SCOUT_HOUR`, default 13 UTC; `SCOUT=0` turns it off) the bot looks for wallets worth copying
that we don't track yet, and posts them to the chat. It never adds a wallet itself.
It takes the pump.fun tokens on GeckoTerminal's trending list that are under 30h old and worth $100K+, then
reads who bought each one 30 s to 30 min after launch. The first 30 s are skipped because launch-block buyers
are snipers that buy every launch. Hits are remembered for 7 days, so a wallet that is early on runners on
different days adds up. Each candidate is vetted on its recent trades: busy bots (40+ tx/h), wallets buying
60+ new tokens a day and wallets not up at least 0.5 SOL are dropped. Wallets that bought the same runner in
the same block are flagged as maybe one owner. `/scout` shows the latest report and `/scout now` runs it now
(admins). It uses GeckoTerminal and the free RPC (`FREE_RPC_URL`), not Helius credits.
Early buyers are read from the pump.fun bonding curve, which also covers launchpads built on pump.fun's
program (tokens without the "pump" ending); other launchpads such as Raydium LaunchLab fall back to the mint's
own history, which only works while the token isn't too busy.

Each day's picks are then watched read-only for 7 days (`WATCH_DAYS`, at most `WATCH_MAX`=30 at a time,
`WATCH=0` turns it off). Every 6 hours the bot reads their new transactions on the free RPC and tallies
SOL in and out per token: no Helius credits and no alerts. `/watching` shows how they're doing (admins can add wallets by hand with `/watch add <address...> [note]`), and when the
week ends the bot posts each wallet's record.

## Focus filter

`/focus on|off` (admins; on by default, `FOCUS=0` turns it off for good). A solo Solana buy alerts only
when the token launched between 18:00 and 23:59 UTC and its launch metadata has a description: in a study
of 34 mooners vs 60 flops bought by the same wallets, 78% of mooners had a description (flops 50%) and 53%
launched in that window (flops 38%). Buys by two or more tracked wallets, and S/A/CURVE tiers, always alert.
Missing data never holds an alert back. `/focus` shows how many alerts it held back.

## Dump check (pump.fun)

On the pump.fun curve nobody can pull liquidity, so the real risk is the dev or insiders dumping.
Solana buy alerts get a line under the safety line, for example
`⚠️ Dev sold 77% of his 4% · Top 10 hold 30% · Insiders hold 18%`. ⚠️ means the dev sold half or more,
the top 10 wallets (curve left out) hold 40%+, insiders hold 15%+, or a dev who hasn't sold holds 5%+.
It uses the rugcheck full report plus the dev's token account history on a free RPC (`FREE_RPC_URL`),
so it costs no Helius credits. `DEV_CHECK=0` turns it off.

✅ **Clean spread** replaces 👤 when holders look like this month's best runners (their top 10 held
16-32%, dev about 0%): top 10 at most 30%, dev under 2%, insiders under 5%, and no single wallet over 8%.
It is a hint, not proof: checked today, dead tokens look just as spread out, so what counts is the
spread at alert time. `/calls` shows the 2x hit rate of clean vs mixed vs crowded (⚠️) alerts, so the
tag can be judged on live results.

## Runner score

Solana buy alerts on tokens at $50K+ market cap get a line such as
`🚀 Runner score 3/4 · ⚡ $50K+ in 9m · 1h vol $180K · few insiders`. It comes from a study of 119
Solana tokens measured from their first $50K (2026-12-21), where speed and a clean early buyer base
separated runners from flops and wallet counts did not:

- **+2** reached $50K within 15 minutes of launch, **+1** within 60 minutes;
- **+1** $60K+ traded in the last hour (DexScreener);
- **+1** insiders hold under 5% (rugcheck), **-1** when insiders hold 15%+ or the dump check warns.

The study's sample was small and partly chosen from known winners, so `/calls` shows the 2x hit rate
of 🚀 3-4 vs 1-2 vs 0 alerts to judge the score live. `RUNNER_SCORE=0` turns it off.

## Sell alerts

Sell alerts and the 🚪 "wallets sold" replies are off by default. Post `/sells on` in the channel to
turn them on, `/sells off` to turn them off, or `/sells` to see which it is. The choice is saved in
`DATA_DIR/settings.json`, so it survives restarts. Exit events still go to the agent webhook (the
autobuyer) either way.

## Wallet hit rate

Each wallet's first buy of a token is followed for 24h, with the price checked every 3 minutes. A buy counts as a **hit** if the token reaches `HIT_MULTIPLE` (default 2x) of the wallet's entry price within those 24h.
- Once a wallet has 3 or more finished buys, its alerts show a line like `🎯 kenzo pf: 7/12 buys hit 2x (58%) · median peak 2.4x`.
- A leaderboard is posted daily at `REPORT_HOUR_UTC` (default 00:00 UTC).
- Pushes that only touch other folders of this repository do not restart the bot (`watchPatterns` in `railway.json`). Who is in each token and earlier buys are kept in `DATA_DIR/memory.json`, so a restart no longer forgets them.
- History covers the last 30 days and is stored in `DATA_DIR`. On Railway, add a **Volume** mounted at `/data` and set `DATA_DIR=/data`. Without a volume, the history resets on every deploy.

## First-alert button (DRBT alerts)

When several filters alert the same token, every repeat alert gets a reply with the market cap at the token's **first** alert, which filter fired first, how long ago, how far it has moved since, and a **⏮ First alert** button that jumps to that first message:

    ↩️ $NANA first alerted at $23.5K MC
    🕐 2h 14m ago · Filter 1 - PLAIN-BROAD (complement of tight)
    📈 $71.0K now = 3.02x since the first alert
    🔁 alert #2 for this token
    [⏮ First alert]

The bot can't edit DRBT's messages, so it replies to them. Type `/first <contract or $SYMBOL>` in the alerts chat or the tracker chat to get the same card for any token.

Setup:
1. Create a Telegram **channel** for the alerts (or reuse one). Add the DRBT bot and this bot as admins. This bot needs "Post messages".
2. In DRBT, point every filter's destination at that channel. That covers the Robinhood filters and the Solana ones.
3. Set `FIRST_ALERT_CHAT_IDS` to the channel's `-100…` id or `@username` and redeploy. Use commas for more than one chat.
4. In the logs, `[first-alert] seeing alerts in "…"` means it works.
   - If nothing shows up within 6h, the log says what's wrong.
   - If posts arrive but none can be read, the log includes one sample message. Paste it to Claude to tune the parser.

Notes:
- Telegram never delivers one bot's messages to another bot **in a group**. That's why alerts should go to a channel, where posts arrive as channel posts.
  - If channel posts still don't arrive, link a discussion group to the channel, add this bot to the group, and watch the group's id instead. Channel posts are auto-forwarded there.
- Button links work in channels and supergroups. A basic group has no message links: the card says so and leaves the button out.
- Optional settings:
  - `FIRST_ALERT_SOURCE_BOTS`: only count posts from these bots.
  - `FIRST_ALERT_MARK_FIRST=1`: also reply "🥇 First alert at $X" to first alerts.
- History is kept for 30 days in `DATA_DIR/first-alerts.json`. Use the same `/data` volume as the hit-rate stats.
- A token is matched by its contract address, so the same token counts as a repeat across filters and chats.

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

Two more event types carry the tracker's final judgement (used by `../autobuyer`):
- `{"type":"alert", ...}` once a buy alert is posted: `tier` (`CURVE`, `S`, `A` or null), `scout`, `people` (distinct people in), `mcap`, `liquidity`, `priceUsd`, `onCurve`, `hasSocials`, `copycat`, `safety` (`ok`/`warn`/`danger`), `weak`, `walletName`, `at`.
- `{"type":"exit", "token", "symbol", "sellers": [...], "xSinceCall"}` when two different tracked buyers of a called token have sold.

A ready-made buyer for this feed lives in `autobuyer/` (paper mode by default); see its README.
