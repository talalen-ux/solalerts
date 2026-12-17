# Winner DNA: what the best tokens of the last 24h had in common (2026-12-17)

**Window:** first tracked buys from 2026-12-16 ~09:47 to 2026-12-17 ~09:47 UTC. **Source run:** `DAYS=1 TAG=24h node research/analyze.mjs` (report: `research/report-2026-12-17-24h.md`), then `DAY=2026-12-17 node research/winner-dna.mjs` for the deep dive (raw output: `research/cache/winner-dna-2026-12-17.json`, per-token caches in `research/cache/deep/`).

**Data:** 1,172 swaps by 76 tracked people, 160 tokens, 147 with usable prices. Winner = the first tracked entry reached **3x+** (15-minute close) within 24h: **15**. Flop = it never passed **1.2x**: **77**. Mid (1.2–3x): 55. Base hit rate among winners plus flops: **16%** (15/92). Across all 147 rows it is 10%.

**Deep sample:** all 15 winners, plus 15 flops matched on time (for each winner, the flop whose first tracked buy was closest in time). Sources: public RPC (create tx, first 3 slots via `getBlock`, deployer history, tracked wallets' txs before their buy), rugcheck full report (creator, top holders, insider networks, holder count), DexScreener (pairs, socials) and GeckoTerminal (prices).

> **Read this first. n is small.** 15 winners. Any trait backed by only 2 or 3 tokens is a lead to watch, not a finding. Of the 147 tokens, 67 had their first tracked buy less than 12h ago, so their peak and class are **provisional** (3 of the 15 winners and 8 of the 77 flops were bought less than 6h ago).

## Top 10 tokens of the last 24h (by peak multiple from the first tracked entry)

| # | Token | Mint | First tracked buyer | Entry MC | Peak (24h, 15m close) | Now vs entry | Wallets in | Hours since entry | Class |
|---|---|---|---|---|---|---|---|---|---|
| 1 | LOOT | `E5zTAfCtH1LADYc8DRPADcdtEByZhka9nHCVCjXjpump` | jimbo pf | $15.4K | 10.3x | 7.98x | 4 | 15.1 | win |
| 2 | BROK | `AhEQuwVHmBufqe9kNpsPah7qUEdAx4kETLD4R4R9pump` | Rookiexbt | $236.6K | 8.90x | 4.79x | 6 | 22.1 | win |
| 3 | whale | `FLFNJdyWDTdCJMaSKcKuZEDbMKb34qBQw54NHCUFxpcp` | coyote pf | unknown | 8.43x | unknown | 6 | 11.8 (provisional) | win |
| 4 | POB | `7vQVyJtye33J1wYihCwCEd8f5hKm6nG67doDHvXFpump` | Eddy deployer | $1.7K | 7.61x | 6.86x | 2 | 1.1 (provisional) | win |
| 5 | BOBO | `2UdteEPVZjNoSxKUR4F4GWySFraX6ZWrPEY9ovECS7mE` | gr3g sife | $4.4K | 7.27x | 0.24x | 2 | 10.3 (provisional) | win |
| 6 | Moneycoin | `3VWnq8UhvSsF3LHKtzGcZqSUUV9PGKDoCuwCBFEkYaja` | dipwheeler pf | $8.2K | 6.09x | 2.27x | 2 | 15.1 | win |
| 7 | NEURON | `9qaj3NxuBaxCAvFg6PeJyhVwBdyn35fTx6z4bmSApump` | Lexapro #1 | $48.8K | 5.44x | 4.93x | 2 | 15.9 | win |
| 8 | SHIBU | `7HTwXEv4o6iNzFgkhVGnR14QwtWaL2dwSdVLmdN1pump` | maybe AB | $26.8K | 5.19x | 1.83x | 2 | 11.8 (provisional) | win |
| 9 | TROIKA | `TroVUEQvsPY7wpSaawUZiKC1VBUxu95wC795sP9oCka` | solofnf pf | $8.8K | 4.26x | 1.98x | 1 | 19.7 | win |
| 10 | CREDIT | `DVkxhq9SaaannZUzgx7CzPzpMDfkGB4nzZCcpd9bpump` | kenzo pf | $4.8K | 3.85x | 0.30x | 1 | 12.8 | win |


"Now vs entry" is the DexScreener market cap at about 09:49 UTC divided by the entry market cap. whale's entry market cap is unknown because DexScreener gave no supply for it. Wallets in = distinct tracked wallets that bought within 24h of the first.

Notes on the top 5:
- **LOOT** (pump.fun, launched 12-16 19:16 UTC, confirmed on-chain): jimbo pf bought 9 min after launch, about 9 min before it graduated to PumpSwap. wuzie, Vee alt fomo and lyxe pf followed within 71 min. It still holds 8x.
- **BROK** is not an early play. It was about 2.7 days old and at a **$237K** market cap when Rookiexbt bought, and Corey PF, Aurelius FOMO, siris and cousincrypto all followed within about 55 min (6 wallets in total, 5 distinct people inside the first hour).
- **whale:** coyote pf bought on the curve about 15 min before graduation. Dior100x, Zinc, OGant and Vee alt fomo followed within 34 min (5 distinct people within an hour).
- **POB** was **deployed by the tracked wallet "Eddy deployer"** (it paid for the create tx and its dev buy was 2.9% of supply). kenzo pf bought 9 min later. It is only 1.1h old and still on the bonding curve, so treat it as provisional.
- **BOBO** (Raydium LaunchLab): gr3g sife plus his second wallet Gr3g #1 bought 1–3 min after launch. It peaked at 7.3x and is now **0.24x**, a full round-trip.

## Winners vs flops (deep sample: 15 winners and 15 time-matched flops)

"n" is how many tokens had the data. Rows marked † are measured **now**, so they partly reflect the outcome and are not something you could see at entry.

| Feature | Winners | Flops | Read |
|---|---|---|---|
| Peak multiple (median) | 5.19x (n=15) | 0.99x (n=15) | by definition |
| Tracked wallets in, 24h (median) | 2 (n=15) | 1 (n=15) | **big difference** |
| 2+ tracked wallets in | 12/15 (80%) | 3/15 (20%) | **4.0x** |
| 3+ tracked wallets in | 5/15 (33%) | 0/15 (0%) | **only winners** |
| 2nd tracked wallet within 60 min | 10/15 (67%) | 2/15 (13%) | **5.0x** |
| Minutes from 1st to 2nd tracked buyer (median) | 14 (n=12) | 0.1 (n=3) | flops' "2nd buyer" is usually the same person's other wallet, seconds later |
| Momentum in the 1h before entry (median) | +516% (n=4) | +37% (n=9) | big, but n is tiny (most tokens had no candles before entry) |
| Entry market cap (median) | $13.7K (n=14) | $20.2K (n=14) | small difference; all rows: $15.4K vs $11.6K, the other way |
| Entry MC < $20K | 8/14 (57%) | 7/14 (50%) | no signal this window |
| Pair or launch < 24h old at entry | 12/15 (80%) | 8/15 (53%) | 1.5x |
| pump.fun token | 12/15 | 11/15 | no difference |
| Create tx found on-chain (launch after the RPC history horizon) | 4/15 | 2/15 | data coverage only |
| Dev buy, % of supply in first 3 slots (median) | 0.54% (n=4) | 15.1% (n=2) | flops JEPA 20.1% and MMGA 10.1%, winners 0–2.9%: **n=6, a hint only** |
| Non-dev buys in first 3 slots, % of supply (median) | 36.1% (n=4) | 27.7% (n=2) | heavy launch bundling on both sides, n too small |
| Distinct non-dev buyers in launch slot (median) | 2.5 (n=4) | 5.5 (n=2) | n too small |
| Deployer wallet age, days (median) | 0.55 (n=15) | 0.49 (n=11) | almost every deployer is a fresh wallet: no signal |
| Deployer made 2+ tokens in 7d (sampled) | 2/15 | 1/11 | no signal (deployers rotate wallets) |
| Top-10 holders ex-pools, % (median) † | 24.0% (n=15) | 22.7% (n=13) | no difference |
| Holders now (median) † | 1,208 | 680 | outcome |
| Rugcheck insider wallets detected † | 25 | 4 | outcome-biased (more holders, more networks), but winners carry **13.5%** of supply in insider networks vs **3.1%** |
| Tracked wallet got the token by transfer before buying | 0/15 | 0/15 | none found (57 buyer checks, 404 txs scanned) |
| Tracked wallet among the first-3-slot buyers | 0/4 | 0/2 | tracked wallets are not the snipers |
| Socials on DexScreener † | 10/15 (67%) | 8/15 (53%) | slight (all rows: 10/15 vs 32/77, lift 1.46) |
| X link in token metadata | 2/5 | 7/9 | n small (IPFS fetches mostly failed) |
| Theme: animal / political / meme / AI / crypto / holiday | 3 / 1 / 1 / 0 / 2 / 0 | 2 / 0 / 0 / 1 / 3 / 0 | **no narrative edge**: 9/15 winners and 10/15 flops matched no theme keyword |
| Launch or listing hour 18–24 UTC | 9/15 | 8/15 | no difference (the whole market is busiest then) |

The same features across **all 92 winners plus flops** (the larger sample, from data available at alert time):

| Trait | Winners (of 15) | Flops (of 77) | Mids also matched (of 55) | Hit rate (W/(W+F)) |
|---|---|---|---|---|
| Pair ≤ 30 min old at the first tracked buy (curve or AMM) | 11 | 38 | n/a | 22% (lift 1.4) |
| Pair > 1 day old at the first tracked buy | 3 | 25 | n/a | 11% (lift 0.7) |
| **Bought on the curve ≤ 30 min before graduating to PumpSwap or Raydium** | **6** | **3** | 8 | **67%** |
| Still on the pump.fun curve today (never graduated) | 2 | 35 | n/a | 5%: the flop factory (outcome, not a predictor) |
| Entry MC > $1M | 0 | 10 | n/a | 0% |
| Momentum in the 1h before entry > +100% | 3 | 2 | n/a | 60% (n=5) |

## The clearest shared traits

1. **Several *different* people buying within the hour (the strongest signal, again).** 3+ distinct people within 60 min of the first tracked buy: **5 of 15 winners, 0 of 77 flops** (plus 5 mids, median peak 3.0x). 2+ distinct people within 60 min: 8 winners against 4 flops (67% of winners plus flops, against a 16% base: **about 4x lift**). Counting **people, not wallets**, matters. BOBO (gr3g sife plus Gr3g #1) and Moneycoin (dipwheeler pf plus Dipwheeler #1) were one person's two wallets, and flops' "second buyer" arrived a median of 6 seconds after the first, which is the signature of the same person. Winners' second buyer came a median of **14 min** later.
2. **The entry lands at the start of a pair's life, at or just before graduation, not on a fresh curve snipe.** In 6 winners (LOOT, whale, Anna, CREDIT, TROIKA, BOBO) the first tracked buy came on the bonding curve **0–30 min before the token graduated** to PumpSwap or Raydium, against only 3 of 77 flops. By contrast, 35 of the 77 flops were pump.fun tokens that are *still* on the curve: buying fresh launches that never graduate is where most losses came from. Tracked wallets were never among the first-3-slot snipers (0/6 where measurable), and none received the token by transfer first.
3. **Momentum before entry.** Where a price existed 1h before entry, winners had run a median **+516%** against +37% for flops. Rule "momentum > +100%": 3 winners, 2 flops. This agrees with the 12-16 report (winners +858%), but this window has only 5 such tokens.
4. **No narrative, launch-hour, deployer or holder-concentration edge.** Themes, launch hour, deployer wallet age (all under about 1.5 days), serial-deployer count and top-10 concentration (about 24% vs 23%) do not separate winners from flops at n=15. The pick is about *who* buys and *when*, not *what* the token is.
5. **Lead, not proven: small or no dev buy.** Where the launch could be traced, winners' devs bought 0–2.9% of supply while the two traced flops' devs bought 10–20%. n=6, so just log dev-buy % for now.

Wallet notes (same window): **coyote pf** was first into 2 winners (whale, Anna) and 0 flops. **Vee alt fomo** was in 3 winners and 2 flops. **gr3g sife** ranks #1 on the leaderboard by win rate on quick flips, but his tokens split 2 winners to 11 flops, so his buys alone are not a hold signal. **Eddy deployer** is a tracked wallet that *deployed* POB: treat its buys as dev buys.

## Candidate alert rules

Evaluated on all 147 first-buy rows; a rule "catches" a token if it would have fired at or near the first tracked buy. All of these were chosen after seeing this same 24h of data, so expect lower precision live.

| # | Rule (fires when…) | Winners caught (of 15) | Flops let through (of 77) | Mids (1.2–3x) also matched (of 55) | Median peak of matches |
|---|---|---|---|---|---|
| R1 | **3+ distinct people** buy within 60 min of the first tracked buy | **5** | **0** | 5 | 3.03x |
| R2 | 2+ distinct people within 60 min | 8 | 4 | 12 | 1.96x |
| R3 | R2 **and** socials listed on DexScreener | 6 | 1 | 6 | 1.96x |
| R4 | **Graduation alert:** a token graduates (pump.fun to PumpSwap, LaunchLab to Raydium) ≤ 30 min after a tracked wallet bought it on the curve | 6 | 3 | 8 | 2.70x |
| R5 | R4 **and** 2+ distinct people in | 3 | 0 | 1 | 8.43x |
| R6 | R2 **or** R4 (broad net) | 11 | 7 | 19 | 2.04x |
| R7 | Suppress: entry market cap > $1M | 0 suppressed | 10 suppressed | n/a | n/a |
| ref | Current definition: 2+ tracked *wallets* in 24h | 12 | 13 | 22 | 1.88x |

Stability check, split by time: "2+ wallets within 60 min" caught 4/7 winners and passed 3/37 flops in the older half (bought ≥ 12h ago). In the newer half it caught 6/8 winners and passed 5/40 flops. So the overlap signal held in both halves.

Suggested tiers: **R1 or R5 = high-conviction alert** (0 flops in 24h). **R2 or R4 = normal alert.** **R7 = mute.** Count people by collapsing each person's wallets (e.g. "gr3g sife" and "Gr3g #1"). The name heuristic used here (first word of the wallet name) is crude, so maintain a proper wallet-to-person map. Treat any tracked wallet named "deployer" as a dev.

## Per-token detail (deep sample)

Launch times marked * are DexScreener pair-creation times. For a graduated pump.fun token that is the **graduation** time, not the launch. Deployer "(rc)" = rugcheck's creator field, used when the create tx was beyond the RPC history. Creates 7d = token creations by that wallet in a sample of its last 7 days of txs. The minutes column counts from the launch, or from the pair creation for * rows, so negative = bought on the curve before graduation.

| Grp | Token | Name | Launchpad | Launch (UTC) | Deployer | Deployer age d | Creates 7d | Dev buy % | Slot0-2 buys % (buyers) | Top10 ex-pools % | Holders | Insider nets % | Tracked buyers (min after launch) | Transfer-in before buy | Themes | Socials |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| win | LOOT | Loot | pump_fun | 12-16 19:16 | AqZfzd… | 0.65 | 1/60tx | 1.08 | 41.2 (6) | 27.3 | 2655 | 1.2 | jimbo pf (9), wuzie (23), Vee alt fomo (64), lyxe pf (71) | none found | - |  DS |
| win | BROK | Brok | pump_fun | 12-13 20:30* | 4MwV4b… (rc) | 0.89 | 0/15tx | unknown | unknown | 20.6 | 12276 | 14.9 | Rookiexbt (3836), Corey PF (3867), Aurelius FOMO (3883), siris (3884), cousincrypto (3891) +1 | none found | internet_meme |  DS |
| win | whale | whalecoin | pump_fun | 12-16 22:54* | Fzmmc4… (rc) | 0.48 | 0/73tx | unknown | unknown | 19.1 | 3207 | 13.9 | coyote pf (-15), Dior100x #1 (1), Zinc #1 (3), OGant #1 (6), Vee alt fomo (19) +1 | none found | animal/crypto_meta |  |
| win | POB | Proof of Build | pump_fun | 12-17 09:20 | 26Dpsf… | 1.36 | 1/26tx | 2.91 | 46.9 (20) | 25.2 | 568 | 0.4 | Eddy deployer (0), kenzo pf (9) | none found | - |  |
| win | BOBO | Bobo The Bear | raydium_launchlab | 12-17 00:11 | 96YQH6… | 0.43 | 2/2tx | 0.00 | 18.2 (2) | 3.4 | 328 | 3.1 | gr3g sife (1), Gr3g #1 (3) | none found | animal |  |
| win | Moneycoin | Moneycoin | stonk_fun | 12-16 19:18 | 3PBBVv… | 0.63 | 2/2tx | 0.00 | 30.9 (3) | 30.3 | 1016 | 40.4 | dipwheeler pf (5), Dipwheeler #1 (6) | none found | crypto_meta |  DS |
| win | NEURON | Neuron Network | pump_fun | 12-15 19:28* | 9Meu7t… (rc) | 1.40 | 0/49tx | unknown | unknown | 28.4 | 1208 | 2.7 | Lexapro #1 (1387), Tomj pf (1489) | none found | - |  DS |
| win | SHIBU | SHIBU | pump_fun | 12-16 22:41* | EaUnBS… (rc) | 0.55 | 0/54tx | unknown | unknown | 22.8 | 1857 | 19.0 | maybe AB (0), Moneyman PF (34) | none found | animal | X DS |
| win | TROIKA | Troika | raydium_launchlab | 12-16 14:59* | WLHv2U… (rc) | 0.00 | 0/49tx | unknown | unknown | 24.0 | 633 | 0.0 | solofnf pf (-12) | none found | - |  DS |
| win | CREDIT | Credited X | pump_fun | 12-16 21:59* | 3PAhsi… (rc) | 0.54 | 0/63tx | unknown | unknown | 8.2 | 567 | 1.5 | kenzo pf (-17) | none found | - |  |
| win | TA | Trump Accounts | pump_fun | 12-11 21:16* | 5ZESik… (rc) | 0.37 | 0/4tx | unknown | unknown | 23.8 | 12174 | 44.3 | smokey pf (7449), octosea PF (7450), solofnf pf (7502) | none found | political |  DS |
| win | Anna | Anna's Archive | pump_fun | 12-16 21:02* | 5pM8Mb… (rc) | 0.58 | 0/80tx | unknown | unknown | 31.6 | 1090 | 13.5 | coyote pf (-1), Dirk #12 (0) | none found | - | X DS |
| win | TOYS | Souvenir Toy Drive | pump_fun | 12-17 05:46* | 3TPGhR… (rc) | 0.21 | 0/61tx | unknown | unknown | 62.1 | 2949 | 45.3 | dylandirtycalls pf (0), chairman (189) | none found | - |  DS |
| win | PDF | (offensive name, redacted) | pump_fun | 12-17 04:53* | 8ZCtge… (rc) | 0.23 | 0/72tx | unknown | unknown | 21.3 | 183 | 0.0 | gr3g sife (2) | none found | - |  |
| win | Pablo | Pablo | pump_fun | 12-12 05:42* | 9zF6B3… (rc) | 1.38 | 0/75tx | unknown | unknown | 26.3 | 2095 | 15.2 | dipwheeler pf (6996), adam sol (7010), poorgoat pf (7011) | none found | - |  DS |
| flop | Spread | Spread | pump_fun | 12-16 19:37* | 9JnoUu… (rc) | 0.61 | 0/21tx | unknown | unknown | 7.1 | 435 | 0.0 | maybe AB (0) | none found | - | X DS |
| flop | AAVA | AgenC Anime Video Agent | pump_fun | 06-26 02:50* | 7Qc4wN… (rc) | 0.91 | 0/46tx | unknown | unknown | 17.3 | 153 | 7.3 | maybe AB (249732) | none found | AI |  |
| flop | LinkedInu | LinkedInu | stonk_fun | 09-16 22:43* | unknown (rc) | unknown | unknown | unknown | unknown | 28.2 | 7915 | 4.8 | OGant #1 (131031) | none found | animal |  DS |
| flop | Solari | Solari | pump_fun | 11-28 18:23* | A7HZEN… (rc) | 1.38 | 0/17tx | unknown | unknown | 29.0 | 189 | 0.0 | maybe AB (26818), Dirk #17 (26818) | none found | crypto_meta |  |
| flop | JEPA | JEPA | pump_fun | 12-17 00:06 | E1icor… | 0.23 | 6/76tx | 20.10 | 6.7 (6) | 0.0 | 6 | 10.7 | gr3g sife (4) | none found | - | X |
| flop | ULTIMA | Ultima | meteora_dbc | 12-15 19:52* | unknown (rc) | unknown | unknown | unknown | unknown | 29.7 | 3665 | 0.6 | booba new 1 (1401), kenzo pf (2212) | none found | - | X DS |
| flop | CATE | Catecoin | pump_fun | 07-26 16:32* | 12cQ8t… (rc) | 0.16 | 0/77tx | unknown | unknown | 15.5 | 446152 | 46.0 | Poorgoat FOMO (206038) | none found | animal/crypto_meta | X DS |
| flop | BITBUX | BITBUX | pump_fun | 12-16 22:44* | BDLWiA… (rc) | 0.49 | 0/65tx | unknown | unknown | 19.4 | 1487 | 0.0 | Rookiexbt (0) | none found | - |  |
| flop | LAMPORT | Lamport Robotics | raydium_launchlab | 11-05 19:40* | unknown (rc) | unknown | unknown | unknown | unknown | 26.4 | 2471 | 1.8 | Vee alt fomo (58779) | none found | - | X DS |
| flop | MERT | Mert The Pooh | meteora_dbc | 11-16 16:16* | unknown (rc) | unknown | unknown | unknown | unknown | 31.6 | 960 | 14.4 | Prodigy FOMO (43530) | none found | - |  DS |
| flop | higher | (offensive name, redacted) | pump_fun | 12-16 23:28* | 5pUgxQ… (rc) | 1.41 | 0/77tx | unknown | unknown | 12.2 | 203 | 7.4 | gr3g sife (94), Gr3g #1 (94) | none found | - |  |
| flop | NOTHING | You’ll own nothing & be happy | pump_fun | 11-11 20:45* | DdykZa… (rc) | 1.15 | 0/41tx | unknown | unknown | 22.7 | 22511 | 0.0 | Prodigy FOMO (576035) | none found | - |  DS |
| flop | Jmail | Jmail Archive | pump_fun | 12-17 04:27* | HABEoq… (rc) | 0.31 | 0/24tx | unknown | unknown | 27.7 | 680 | 0.0 | Tomj pf (102) | none found | - | X |
| flop | FUCKBOT | HUANG FUCKBOT 2042 | pump_fun | 12-17 05:00* | DMyZLH… (rc) | 0.23 | 0/72tx | unknown | unknown | 0.0 | 57 | 3.1 | gr3g sife (0) | none found | - | X |
| flop | MMGA | Make Memes Great Again | pump_fun | 12-17 02:16 | GfDHdF… | 0.37 | 1/23tx | 10.14 | 48.6 (10) | 1.6 | 544 | 11.0 | siris (4) | none found | crypto_meta |  DS |


## Caveats

- **Small sample.** 15 winners, 77 flops and 55 mids. One or two tokens can swing any rate. The deep comparison is 15 against 15, and launch-level fields (dev buy, first-3-slot buys) exist for only 4 winners and 2 flops.
- **Provisional outcomes.** 67 of 147 first buys are less than 12h old, and 17 are less than 6h old (3 winners, 8 flops, 6 mids). Recent flops may still run and recent winners may not hold (BOBO and CREDIT already round-tripped to 0.24x and 0.30x). Peaks are 15-minute closes within 24h of entry, which ignores wicks.
- **RPC history horizon.** The public RPC (publicnode) only returns signature history back to about **2026-12-16 00:35 UTC**. It also refuses "indexed" calls (`getTokenLargestAccounts`, `getTokenSupply`). So the launch tx, dev buy and first-slot buyers could be traced only for tokens created after the horizon whose deployer history we could reach: LOOT, POB, BOBO, Moneycoin, JEPA and MMGA. For all other tokens these are **unknown**. Holder concentration comes from rugcheck's `topHolders` (excluding the AMM and locker accounts rugcheck labels), not from `getTokenLargestAccounts`.
- **Creator field.** rugcheck's `creator` often differs from the on-chain fee payer of the create tx (3 of the 6 traced launches). That can be a deploy service or relayer paying, or reassigned creator rights. The "deployer age" and "creates in 7d" stats use the on-chain payer when known, else rugcheck's creator. Creates are counted from a sample of up to 80 recent txs, and LP-mint creations at migration may be counted too.
- **Look-ahead.** Holders, insider networks, top-10 share, rugcheck score and socials are measured *now*, after the outcome. The graduation rule (R4) can only fire at graduation, which comes after the tracked buy. And "still on the curve" is an outcome, not a predictor.
- **Launch time.** Rows marked * use the DexScreener pair-creation time, which for graduated tokens is the graduation time, so "minutes since launch" in `analyze.mjs` measures pair age, not token age, for those tokens.
- **Same person, several wallets.** Overlap counts by wallet overstate convergence. The "distinct people" counts here group wallets by the first word of their name, which is a heuristic.
- **Narrative tagging** is a keyword match on name and ticker. No theme matched 19 of the 30 tokens. Token metadata (IPFS) loaded for only 14 of 30.
- **Insider transfers:** the check covers each tracked buyer's transactions (up to 30) between the launch (or 1h before the buy when the launch is unknown) and their first buy. 0 transfers were found in 404 txs, but older pre-positioning would be missed.
- The rules were chosen after seeing this data. A time-split check (older vs newer half) held for wallet overlap, but treat every precision figure as optimistic until it has been run on the next day.
