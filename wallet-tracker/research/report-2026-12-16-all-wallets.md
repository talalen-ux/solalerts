# Wallet & winner analysis: 2026-12-16 (last 7 days, Solana)

Data: 2206 swaps by 88 tracked people (up to 600 transactions per wallet), 322 tokens. Prices: DexScreener now; 15-minute GeckoTerminal closes for peaks (wicks ignored). USD uses today's SOL price ($54.35). Copier entry assumed 10% worse than the wallet's.

## Part 1: Trader leaderboard

Score = Wilson lower bound of win rate × profit factor (capped at 5), halved when the slippage-adjusted median trade loses. Closed = 90%+ of the position sold inside the window. Insider/dev links and wash trading were **not checked** (needs funding-graph data).

| # | Trader | Verdict | Closed | Win rate | Realized PnL | Open PnL | Realized x | Entry→peak x | Capture | Entry MC | Hold | Scaled out | Round-trips | Hit 2x / 5x | Slip-adj x | Profit factor | Flags |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | Corey PF | **WATCH** | 4 | 4/4 (100%) | $747 | $0 | 1.38x | 2.54x | 64% | $27.9K | 1.1h | 100% | 0 | 75% / 0% (n=4) | 1.26x | 9.99 | - |
| 2 | Collectible #1 | **WATCH** | 3 | 3/3 (100%) | $263 | -$76 | 1.81x | 1.83x | 66% | $7.0K | 28m | 0% | 0 | 25% / 0% (n=4) | 1.65x | 9.99 | - |
| 3 | SoloFNF PF | **WATCH** | 3 | 3/3 (100%) | $254 | $321 | 1.22x | 1.21x | 68% | $8.8K | 2m | 0% | 0 | 20% / 0% (n=5) | 1.11x | 9.99 | - |
| 4 | A #11 | **WATCH** | 2 | 2/2 (100%) | $535 | $0 | 1.24x | 4.99x | 68% | $825.3K | 14m | 0% | 0 | 50% / 0% (n=2) | 1.13x | 9.99 | - |
| 5 | gr3g sife | **WATCH** | 2 | 2/2 (100%) | $89 | $1.1K | 1.98x | 0.96x | 100% | $4.2K | 10m | 0% | 0 | 0% / 0% (n=3) | 1.80x | 9.99 | - |
| 6 | Dior100x #1 | **WATCH** | 2 | 2/2 (100%) | $71 | $0 | 2.26x | 1.15x | 87% | $4.6K | 18m | 0% | 0 | 0% / 0% (n=1) | 2.06x | 9.99 | - |
| 7 | Lexapro #1 | **COPY** | 7 | 6/7 (86%) | $110 | $674 | 88x | 5.59x | 99% | $1.6K | 2m | 14% | 0 | 50% / 50% (n=12) | 80x | 3.86 | 7 buys <5s after pair creation (sniper/bundle?) |
| 8 | Notserious #2 | **WATCH** | 4 | 3/4 (75%) | $23 | $0 | 1.27x | 1.43x | 87% | $11.3K | 2m | 0% | 0 | 0% / 0% (n=3) | 1.15x | 12.04 | - |
| 9 | TOMJ PF | **COPY** | 7 | 5/7 (71%) | $1.2K | -$942 | 1.30x | 1.31x | 77% | $19.4K | 9m | 43% | 0 | 33% / 8% (n=12) | 1.18x | 4.34 | - |
| 10 | coyote pf | **WATCH** | 4 | 3/4 (75%) | $1.7K | $0 | 2.23x | 3.56x | 64% | $115.6K | 43m | 50% | 0 | 75% / 0% (n=4) | 2.03x | 4.52 | - |
| 11 | CGJ PF | **WATCH** | 1 | 1/1 (100%) | $583 | $546 | 2.20x | 3.29x | 67% | $507.3K | 3.5h | 0% | 0 | 67% / 33% (n=3) | 2.00x | 9.99 | - |
| 12 | A #9 | **WATCH** | 1 | 1/1 (100%) | $508 | $0 | 1.13x | 1.42x | 79% | $875.1K | 11m | 0% | 0 | 0% / 0% (n=1) | 1.02x | 9.99 | - |
| 13 | kenzo pf | **WATCH** | 3 | 2/3 (67%) | $2.8K | $0 | 1.42x | 2.24x | 64% | $179.5K | 2.1h | 67% | 0 | 67% / 0% (n=3) | 1.30x | 8.11 | - |
| 14 | The caller #1 | **WATCH** | 3 | 2/3 (67%) | $1.5K | $0 | 1.59x | 1.81x | 88% | $14.5K | 1.5h | 67% | 0 | 33% / 33% (n=3) | 1.45x | 28.29 | - |
| 15 | Remus #1 | **WATCH** | 2 | 2/2 (100%) | $32 | -$2.5K | 1.08x | 1.16x | 87% | $410.0K | 3.2h | 0% | 0 | 14% / 0% (n=7) | 0.98x | 9.99 | - |
| 16 | Xet FOMO | **COPY** | 8 | 6/8 (75%) | $319 | $0 | 1.21x | 0.90x | 100% | $7.8K | 5m | 13% | 0 | 0% / 0% (n=7) | 1.10x | 1.96 | - |
| 17 | Kmoney | **WATCH** | 1 | 1/1 (100%) | $16 | $0 | 1.05x | ? | ? | $48.1K | 1m | 0% | 0 | ? / ? (n=0) | 0.96x | 9.99 | - |
| 18 | Prodigy FOMO | **WATCH** | 1 | 1/1 (100%) | $10 | $309 | 1.04x | 1.03x | ? | $274.8K | 0m | 0% | 0 | 0% / 0% (n=9) | 0.94x | 9.99 | - |
| 19 | Genius #2 | **WATCH** | 2 | 1/2 (50%) | $103 | $0 | 1.36x | 1.86x | 86% | $9.8K | 43m | 100% | 0 | 0% / 0% (n=2) | 1.23x | 4.92 | - |
| 20 | Cora #2 | **WATCH** | 2 | 1/2 (50%) | $14 | $0 | 1.34x | 2.30x | 58% | $16.7K | 3m | 0% | 0 | 50% / 0% (n=2) | 1.21x | 4.79 | - |
| 21 | Gr3g #1 | **WATCH** | 5 | 4/5 (80%) | -$17 | $0 | 1.22x | 1.57x | 68% | $31.2K | 4m | 0% | 0 | 0% / 0% (n=5) | 1.11x | 0.95 | - |
| 22 | Has #1 | **WATCH** | 2 | 1/2 (50%) | $51 | $0 | 1.12x | 0.86x | 100% | $51.0K | 41m | 0% | 0 | 0% / 0% (n=1) | 1.02x | 2.62 | - |
| 23 | Siris #5 | **WATCH** | 22 | 6/22 (27%) | $1.9K | $310 | 0.83x | 1.23x | 81% | $13.9K | 8m | 23% | 2 | 29% / 8% (n=38) | 0.75x | 2.35 | 8 buys <5s after pair creation (sniper/bundle?) |
| 24 | zinc | **WATCH** | 80 | 26/80 (33%) | $146 | $26 | 0.93x | 1.02x | 91% | $12.4K | 1m | 46% | 0 | 18% / 1% (n=73) | 0.85x | 1.13 | flips <2m (exit-liquidity risk); 19 buys <5s after pair creation (sniper/bundle?) |
| 25 | Eddy #1 | **WATCH** | 7 | 3/7 (43%) | -$13 | $0 | 0.95x | 1.08x | 78% | $5.3K | 24m | 0% | 1 | 29% / 0% (n=7) | 0.86x | 0.92 | - |
| 26 | Dior100x #2 | **WATCH** | 5 | 2/5 (40%) | $4 | -$1.6K | 0.83x | 1.27x | 56% | $134.3K | 36m | 60% | 1 | 33% / 0% (n=9) | 0.76x | 1.00 | - |
| 27 | octosea PF | **WATCH** | 5 | 1/5 (20%) | $1.1K | $0 | 0.36x | 1.28x | 31% | $187.8K | 57m | 20% | 0 | 20% / 20% (n=5) | 0.33x | 1.79 | - |
| 28 | Moneyman PF | **DROP** | 13 | 5/13 (38%) | -$1.3K | -$1.8K | 0.84x | 1.38x | 88% | $27.8K | 15m | 8% | 0 | 11% / 0% (n=19) | 0.76x | 0.37 | 6 buys <5s after pair creation (sniper/bundle?) |
| 29 | Jacksondegen | **DROP** | 10 | 2/10 (20%) | -$319 | -$188 | 0.79x | 1.00x | 100% | $8.0K | 9m | 30% | 1 | 18% / 0% (n=11) | 0.72x | 0.52 | 4 buys <5s after pair creation (sniper/bundle?) |
| 30 | Genius #1 | **WATCH** | 3 | 2/3 (67%) | -$284 | $0 | 1.02x | 1.40x | 84% | $99.8K | 3m | 0% | 0 | 0% / 0% (n=3) | 0.93x | 0.12 | - |
| 31 | cousincrypto | **WATCH** | 2 | 1/2 (50%) | -$310 | $0 | 1.03x | 1.53x | 68% | $1.38M | 6.7h | 50% | 0 | 0% / 0% (n=1) | 0.94x | 0.23 | - |
| 32 | Rookiexbt | **DROP** | 6 | 1/6 (17%) | -$7.9K | -$8.0K | 0.56x | 1.54x | 38% | $99.0K | 42m | 33% | 1 | 18% / 0% (n=11) | 0.51x | 0.61 | 3 buys <5s after pair creation (sniper/bundle?) |
| 33 | Cora #1 | **WATCH** | 2 | 1/2 (50%) | -$31 | -$349 | 1.17x | 0.83x | 100% | $11.2K | 6m | 50% | 0 | 0% / 0% (n=3) | 1.07x | 0.07 | - |
| 34 | Dirk #12 | **WATCH** | 4 | 1/4 (25%) | -$136 | $0 | 0.91x | 1.07x | 100% | $33.5K | 3m | 25% | 0 | 0% / 0% (n=4) | 0.83x | 0.29 | - |
| 35 | Zinc #1 | **WATCH** | 3 | 1/3 (33%) | -$634 | $2.2K | 0.94x | 1.26x | 57% | $186.7K | 19m | 0% | 0 | 17% / 17% (n=6) | 0.86x | 0.13 | - |
| 36 | venom pf | **DROP** | 11 | 1/11 (9%) | -$1.3K | -$1.6K | 0.81x | 1.23x | 72% | $21.1K | 19m | 9% | 0 | 7% / 0% (n=14) | 0.73x | 0.24 | - |
| 37 | Cortez PF | **DROP** | 14 | 2/14 (14%) | -$2.8K | $2.2K | 0.67x | 1.63x | 69% | $33.3K | 3m | 29% | 2 | 42% / 0% (n=12) | 0.61x | 0.10 | - |
| 38 | jimbo pf | **WATCH** | 4 | 1/4 (25%) | -$746 | $2 | 0.88x | 1.67x | 63% | $87.3K | 56m | 50% | 1 | 25% / 25% (n=4) | 0.80x | 0.07 | - |
| 39 | Vee alt fomo | **DROP** | 8 | 2/8 (25%) | -$13.2K | -$4.0K | 0.77x | 1.17x | 67% | $269.0K | 25m | 63% | 0 | 0% / 0% (n=7) | 0.70x | 0.01 | - |
| 40 | lyxe pf | **DROP** | 5 | 1/5 (20%) | -$2.1K | $0 | 0.91x | 1.11x | 38% | $140.1K | 31m | 40% | 1 | 40% / 0% (n=5) | 0.82x | 0.01 | - |
| 41 | Xander #1 | **DROP** | 11 | 1/11 (9%) | -$1.9K | $0 | 0.73x | 1.32x | 72% | $16.5K | 6m | 18% | 3 | 40% / 10% (n=10) | 0.66x | 0.02 | 3 buys <5s after pair creation (sniper/bundle?) |
| 42 | Moneyman #4 | **WATCH** | 0 | - | $0 | -$13 | ? | 1.18x | ? | $21.4K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 43 | Rasmr FOMO | **WATCH** | 0 | - | $0 | $0 | ? | ? | ? | ? | ? | ? | 0 | ? / ? (n=0) | ? | 0.00 | - |
| 44 | Cora FOMO | **WATCH** | 0 | - | $0 | -$32 | ? | 0.93x | ? | $12.3K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 45 | Wrld #2 | **WATCH** | 0 | - | $0 | $1.2K | ? | 2.52x | ? | $64.5K | ? | ? | 0 | 100% / 0% (n=1) | ? | 0.00 | - |
| 46 | Chark #3 | **WATCH** | 0 | - | $0 | $0 | ? | ? | ? | ? | ? | ? | 0 | ? / ? (n=0) | ? | 0.00 | - |
| 47 | Rektoshi #1 | **WATCH** | 0 | - | $0 | $73 | ? | 2.10x | ? | $3.33M | ? | ? | 0 | 50% / 0% (n=2) | ? | 0.00 | - |
| 48 | Unipcs #2 | **WATCH** | 0 | - | $0 | $0 | ? | ? | ? | ? | ? | ? | 0 | ? / ? (n=0) | ? | 0.00 | - |
| 49 | Shaw #1 | **WATCH** | 0 | - | $0 | $5 | ? | 2.14x | ? | $143.7K | ? | ? | 0 | 50% / 0% (n=2) | ? | 0.00 | - |
| 50 | Eddy #20 | **WATCH** | 0 | - | $0 | -$36 | ? | 1.11x | ? | $450.8K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 51 | Moneyman new 4 | **WATCH** | 0 | - | $0 | -$24 | ? | 1.56x | ? | $6.8K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 52 | Socrates #1 | **WATCH** | 0 | - | $0 | -$29 | ? | 1.41x | ? | $3.6K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 53 | dylandirtycalls pf | **WATCH** | 0 | - | $0 | $120 | ? | 1.35x | ? | $62.1K | ? | ? | 0 | 0% / 0% (n=2) | ? | 0.00 | - |
| 54 | Cryptochef #1 | **WATCH** | 0 | - | $0 | -$1 | ? | 1.00x | ? | $52.9K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 55 | Rowdy #3 | **WATCH** | 0 | - | $0 | $0 | ? | ? | ? | ? | ? | ? | 0 | ? / ? (n=0) | ? | 0.00 | - |
| 56 | Poorgoat FOMO | **WATCH** | 0 | - | $0 | $1 | ? | 1.02x | ? | $16.17M | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 57 | pwnlord PF | **WATCH** | 0 | - | $0 | $541 | ? | 1.09x | ? | $2.15M | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 58 | Dylan.eth #1 | **WATCH** | 0 | - | $0 | $1 | ? | 1.12x | ? | $686.2K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 59 | CTM FOMO | **WATCH** | 0 | - | $0 | $0 | ? | ? | ? | ? | ? | ? | 0 | ? / ? (n=0) | ? | 0.00 | - |
| 60 | Eric cryptoman #2 | **WATCH** | 0 | - | $0 | $0 | ? | ? | ? | ? | ? | ? | 0 | ? / ? (n=0) | ? | 0.00 | - |
| 61 | Marcell PF | **WATCH** | 0 | - | $0 | -$407 | ? | 1.00x | ? | $56.3K | ? | ? | 0 | 0% / 0% (n=1) | ? | 0.00 | - |
| 62 | Vee | **WATCH** | 0 | - | $0 | -$2.1K | ? | ? | ? | $198.0K | ? | ? | 0 | ? / ? (n=0) | ? | 0.00 | - |
| 63 | nz | **WATCH** | 1 | 0/1 (0%) | -$5 | $0 | 0.82x | 1.28x | 64% | $7.5K | 3.0h | 0% | 0 | 0% / 0% (n=1) | 0.75x | 0.00 | - |
| 64 | Maybe has | **WATCH** | 2 | 0/2 (0%) | -$8 | $1 | 0.97x | 1.15x | 86% | $2.2K | 3.6h | 0% | 0 | 0% / 0% (n=3) | 0.88x | 0.00 | - |
| 65 | Dyla faggot | **WATCH** | 1 | 0/1 (0%) | -$11 | $0 | 0.80x | 0.95x | 85% | $2.1K | 15m | 0% | 0 | 0% / 0% (n=1) | 0.73x | 0.00 | - |
| 66 | Rob #1 | **WATCH** | 1 | 0/1 (0%) | -$11 | $0 | 0.80x | 2.12x | 38% | $7.8K | 2m | 0% | 1 | 100% / 0% (n=1) | 0.73x | 0.00 | - |
| 67 | Dipwheeler #1 | **WATCH** | 2 | 0/2 (0%) | -$35 | $142 | 0.57x | 2.20x | 45% | $14.9K | 16.1h | 50% | 0 | 50% / 0% (n=4) | 0.52x | 0.00 | - |
| 68 | Matteo #3 | **WATCH** | 1 | 0/1 (0%) | -$41 | -$194 | 0.62x | 0.98x | ? | $15.5K | 12m | 0% | 0 | 0% / 0% (n=1) | 0.57x | 0.00 | - |
| 69 | Cora #3 | **WATCH** | 1 | 0/1 (0%) | -$43 | -$356 | 0.74x | 1.07x | ? | $50.3K | 6m | 0% | 0 | 0% / 0% (n=2) | 0.67x | 0.00 | - |
| 70 | Dirk #17 | **WATCH** | 1 | 0/1 (0%) | -$74 | $0 | 0.33x | 0.74x | 44% | $6.8K | 4m | 0% | 0 | 0% / 0% (n=1) | 0.30x | 0.00 | - |
| 71 | Poorgoat PF | **WATCH** | 2 | 0/2 (0%) | -$92 | $736 | 0.91x | 2.78x | 100% | $29.5K | 3.2h | 0% | 0 | 50% / 0% (n=4) | 0.83x | 0.00 | - |
| 72 | Hero FOMO SOL | **WATCH** | 2 | 0/2 (0%) | -$92 | $51 | 0.65x | 1.27x | 51% | $8.5K | 18.5h | 0% | 0 | 0% / 0% (n=3) | 0.59x | 0.00 | - |
| 73 | wuzie | **DROP** | 5 | 0/5 (0%) | -$108 | $356 | 0.79x | 1.29x | 56% | $196.3K | 2.6h | 20% | 0 | 14% / 14% (n=7) | 0.72x | 0.63 | - |
| 74 | dipwheeler pf | **WATCH** | 1 | 0/1 (0%) | -$122 | $466 | 0.61x | 2.81x | 75% | $11.6K | 53m | 0% | 0 | 50% / 0% (n=2) | 0.55x | 0.00 | - |
| 75 | dylan,eth pf | **WATCH** | 1 | 0/1 (0%) | -$139 | -$143 | 0.45x | 1.08x | 65% | $194.1K | 26m | 0% | 0 | 0% / 0% (n=3) | 0.41x | 0.00 | - |
| 76 | Eddy fomo alt | **WATCH** | 1 | 0/1 (0%) | -$141 | $0 | 0.20x | 2.49x | 8% | $6.7K | 7.4h | 0% | 1 | 100% / 0% (n=1) | 0.18x | 0.00 | - |
| 77 | Pain | **WATCH** | 1 | 0/1 (0%) | -$163 | -$2.1K | 0.77x | 1.24x | 62% | $3.89M | 0m | 0% | 0 | 0% / 0% (n=3) | 0.70x | 0.00 | - |
| 78 | Eddy deployer | **WATCH** | 1 | 0/1 (0%) | -$182 | $0 | 0.16x | 1.33x | 12% | $12.5K | 5.8h | 0% | 0 | 0% / 0% (n=1) | 0.15x | 0.00 | - |
| 79 | Rowdy #2 | **WATCH** | 1 | 0/1 (0%) | -$210 | $0 | 0.85x | 2.07x | 41% | $36.7K | 1.4h | 100% | 1 | 100% / 0% (n=1) | 0.77x | 0.00 | - |
| 80 | Resellcalendar FOMO | **WATCH** | 1 | 0/1 (0%) | -$321 | $0 | 0.68x | 1.51x | 45% | $66.2K | 1.5h | 100% | 0 | 0% / 0% (n=1) | 0.62x | 0.00 | - |
| 81 | Patty #1 | **WATCH** | 1 | 0/1 (0%) | -$602 | $0 | 0.18x | 1.56x | 12% | $20.7K | 1.9h | 0% | 0 | 0% / 0% (n=1) | 0.16x | 0.00 | - |
| 82 | Profit PF | **WATCH** | 1 | 0/1 (0%) | -$624 | -$1.9K | 0.38x | 2.01x | ? | $62.2K | 3.2h | 0% | 0 | 50% / 17% (n=6) | 0.34x | 0.00 | - |
| 83 | adam sol | **DROP** | 5 | 0/5 (0%) | -$957 | -$105 | 0.50x | 1.31x | 55% | $21.3K | 21m | 20% | 0 | 0% / 0% (n=6) | 0.46x | 0.28 | - |
| 84 | OGant #1 | **WATCH** | 2 | 0/2 (0%) | -$1.1K | $212 | 0.27x | 1.74x | 26% | $52.6K | 22.8h | 0% | 0 | 40% / 0% (n=5) | 0.24x | 0.00 | - |
| 85 | Profit #2 | **WATCH** | 1 | 0/1 (0%) | -$1.2K | $547 | 0.28x | 1.17x | 17% | $162.7K | 43m | 0% | 0 | 0% / 0% (n=5) | 0.25x | 0.03 | - |
| 86 | chairman | **WATCH** | 1 | 0/1 (0%) | -$2.7K | $45 | 0.54x | 1.45x | 59% | $67.0K | 1.0h | 0% | 0 | 0% / 0% (n=3) | 0.49x | 0.00 | - |
| 87 | 0xsneaky fomo sol | **DROP** | 10 | 0/10 (0%) | -$6.6K | $1.7K | 0.43x | 1.22x | 35% | $37.3K | 1.3h | 0% | 1 | 27% / 18% (n=11) | 0.39x | 0.02 | - |
| 88 | Aurelius FOMO | **WATCH** | 2 | 0/2 (0%) | -$11.1K | -$1.5K | 0.96x | 1.45x | 67% | $1.67M | 21.0h | 100% | 1 | 29% / 0% (n=7) | 0.88x | 0.51 | - |

Inactive in window: 117 wallets made no swaps.

## Part 2: What the winners had in common

Winners = first tracked entry reached **3x+** (15m close) within 24h: **28**. Control = never passed **1.2x**: **149**. In between: 104 (excluded). Base hit rate 16%.

### Winners vs control (medians)

| Feature | Winners | Control |
|---|---|---|
| Entry market cap | $8.9K | $14.8K |
| Minutes since launch | 0 | 8 |
| Tracked wallets in (24h) | 2 | 1 |
| Buyer conviction (x usual size) | 1.06x | 1.00x |
| First buy size | $163 | $111 |
| Momentum 1h before entry | 194% | 15% |
| COPY-tier wallet involved | 11% | 8% |
| Socials listed | 54% | 36% |

### Lift by feature bucket (hit rate in bucket ÷ base rate; n ≥ 5 shown)

| Feature | Bucket | Winners | Flops | Hit rate | Lift |
|---|---|---|---|---|---|
| Tracked wallets in (wallet overlap) | 3+ | 12 | 1 | 92% | 5.84 |
| Time to 2nd tracked buyer | 10-60m | 6 | 3 | 67% | 4.21 |
| Time to 2nd tracked buyer | >1h | 6 | 4 | 60% | 3.79 |
| Time to 2nd tracked buyer | <10m | 7 | 10 | 41% | 2.60 |
| Momentum 1h before entry | >+100% | 5 | 10 | 33% | 2.11 |
| Tracked wallets in (wallet overlap) | 2 | 7 | 16 | 30% | 1.92 |
| Socials listed | yes | 15 | 53 | 22% | 1.39 |
| Hour of entry (UTC) | 18-24 | 16 | 58 | 22% | 1.37 |
| Time since launch | 1-24h | 3 | 11 | 21% | 1.35 |
| Time since launch | <10m | 20 | 75 | 21% | 1.33 |
| Buy size | $100-500 | 15 | 58 | 21% | 1.30 |
| COPY-tier wallet involved | yes | 3 | 12 | 20% | 1.26 |
| Entry market cap | <$20K | 21 | 88 | 19% | 1.22 |
| First buyer tier | WATCH | 23 | 99 | 19% | 1.19 |
| Rugcheck danger flag (now) | no | 22 | 105 | 17% | 1.10 |
| Buyer conviction (size vs usual) | usual | 19 | 96 | 17% | 1.04 |
| Launchpad | other | 13 | 68 | 16% | 1.01 |
| Launchpad | pump.fun | 15 | 81 | 16% | 0.99 |
| COPY-tier wallet involved | no | 25 | 137 | 15% | 0.98 |
| Momentum 1h before entry | +20-100% | 2 | 11 | 15% | 0.97 |
| Buyer conviction (size vs usual) | 2x+ usual | 4 | 23 | 15% | 0.94 |
| Buyer conviction (size vs usual) | small | 5 | 30 | 14% | 0.90 |
| Buy size | $2K+ | 1 | 6 | 14% | 0.90 |
| Hour of entry (UTC) | 00-06 | 5 | 31 | 14% | 0.88 |
| Entry market cap | $20K-100K | 4 | 27 | 13% | 0.82 |
| Buy size | $500-2K | 3 | 21 | 13% | 0.79 |
| Hour of entry (UTC) | 06-12 | 1 | 7 | 13% | 0.79 |
| Buy size | <$100 | 9 | 64 | 12% | 0.78 |
| Rugcheck danger flag (now) | yes | 6 | 44 | 12% | 0.76 |
| Socials listed | no | 13 | 96 | 12% | 0.75 |
| Hour of entry (UTC) | 12-18 | 6 | 53 | 10% | 0.64 |
| First buyer tier | DROP | 4 | 39 | 9% | 0.59 |
| Time since launch | >1d | 4 | 42 | 9% | 0.55 |
| First buyer tier | COPY | 1 | 11 | 8% | 0.53 |
| Tracked wallets in (wallet overlap) | 1 | 9 | 132 | 6% | 0.40 |
| Time to 2nd tracked buyer | no 2nd | 9 | 132 | 6% | 0.40 |
| Entry market cap | $100K-1M | 1 | 15 | 6% | 0.40 |
| Time since launch | 10-60m | 1 | 18 | 5% | 0.33 |
| Entry market cap | >$1M | 0 | 9 | 0% | 0.00 |
| Momentum 1h before entry | flat | 0 | 34 | 0% | 0.00 |

### Candidate rules (built on the oldest 70%, tested on the newest 30%)

Base hit rate: train 15% (n=123), test 17% (n=54). Test-period tokens may still run, so their numbers are a lower bound.

| Rule | Train hits | Test hits | All |
|---|---|---|---|
| Entry market cap = <$20K AND Tracked wallets in (wallet overlap) = 3+ | 6/6 (100%) | 4/4 (100%) | 10/10 |
| Time since launch = <10m AND Tracked wallets in (wallet overlap) = 3+ | 5/5 (100%) | 3/3 (100%) | 8/8 |
| Tracked wallets in (wallet overlap) = 3+ AND Hour of entry (UTC) = 18-24 | 5/5 (100%) | 4/4 (100%) | 9/9 |
| Tracked wallets in (wallet overlap) = 3+ | 8/9 (89%) | 4/4 (100%) | 12/13 |
| Tracked wallets in (wallet overlap) = 3+ AND First buyer tier = WATCH | 5/6 (83%) | 4/4 (100%) | 9/10 |
| Tracked wallets in (wallet overlap) = 3+ AND Socials listed = yes | 5/6 (83%) | 3/3 (100%) | 8/9 |
| Entry market cap = <$20K AND Time to 2nd tracked buyer = >1h | 4/5 (80%) | 1/1 (100%) | 5/6 |
| Tracked wallets in (wallet overlap) = 3+ AND Buy size = $100-500 | 3/4 (75%) | 3/3 (100%) | 6/7 |
| Entry market cap = <$20K AND Momentum 1h before entry = >+100% | 3/5 (60%) | 1/1 (100%) | 4/6 |
| Time to 2nd tracked buyer = >1h AND Socials listed = yes | 3/5 (60%) | 1/1 (100%) | 4/6 |

### Winners list

| Token | First buyer | Entry MC | Peak | Wallets in |
|---|---|---|---|---|
| DMR | Siris #5 | $11.9K | 141x | 8 |
| MEMEVIRUS | Siris #5 | $4.9K | 33x | 3 |
| DMR | Siris #5 | $4.2K | 18x | 1 |
| Freefall | Xander #1 | $14.6K | 15x | 2 |
| Anthropic | Profit PF | $8.9K | 9.11x | 3 |
| BROK | Rookiexbt | $236.4K | 8.90x | 8 |
| LOOT | jimbo pf | $15.4K | 8.89x | 5 |
| KLING | Siris #5 | $4.0K | 6.25x | 1 |
| ULTIMA | 0xsneaky fomo sol | $76.7K | 5.38x | 6 |
| ESLint | zinc | $7.7K | 5.36x | 2 |
| AIHulud | Siris #5 | $2.8K | 5.12x | 2 |
| kEEPit | TOMJ PF | $12.1K | 4.49x | 3 |
| nobody | zinc | $15.9K | 4.37x | 1 |
| TROIKA | SoloFNF PF | $8.8K | 4.26x | 2 |
| TOKEN | Dior100x #2 | $8.3K | 4.24x | 3 |
| FADE | Jacksondegen | $12.8K | 4.08x | 1 |
| BEANIE | Poorgoat PF | $53.2K | 4.03x | 2 |
| Blanda | zinc | $5.2K | 3.98x | 7 |
| Moneycoin | dipwheeler pf | $8.2K | 3.97x | 3 |
| Jerkbot | Siris #5 | $5.7K | 3.96x | 1 |
| TOMMY | Eddy #1 | $4.3K | 3.88x | 5 |
| CREDIT | kenzo pf | $4.8K | 3.85x | 2 |
| MINECAT | zinc | ? | 3.85x | 1 |
| Clanker | zinc | ? | 3.66x | 1 |
| Anna | coyote pf | $12.0K | 3.62x | 3 |
|   | Collectible #1 | $1.6K | 3.49x | 1 |
| FAIR | Corey PF | $27.9K | 3.34x | 1 |
| REVV | zinc | $35.0K | 3.08x | 2 |
