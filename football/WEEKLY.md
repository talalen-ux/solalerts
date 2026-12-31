# Weekly parlay card runbook

Runs every Thursday morning (UK). It produces the card for the next 7 days (Thursday to Wednesday:
league rounds plus the midweek cup nights) across 31 leagues and 6 continental cups, and
republishes it to the same page: https://claude.ai/artifact/4j98Go6HigD8VvHx9qbFWP

Work on branch `claude/solana-token-alerts-mYL5N` of `talalen-ux/solalerts`. Another job also
pushes to this branch, so always `git pull --rebase` before pushing.

The session must run in the **solalerts** cloud environment, which allows `site.api.espn.com`.
That host is the data source for fixtures, results and team colours.

The page hides every match once it has kicked off, using the viewer's clock, and drops any
ready-made slip with a leg already played. So a card thins out through the week until the next run.

The scheduled session cannot push to GitHub (the repo is not in its authorized set), so it only
publishes the page. Cards are build outputs and need not be committed.

## Steps

0. **Set up.** `python3 -m pip install -q requests numpy` (a fresh container lacks `requests`).

1. **Build the card.** This fetches ESPN results and fixtures, fits each league and builds the slips.
   ```
   python3 -m football.weekly card            # today + 7 days -> football/cards/<date>/
   ```
   Check that it reports at least 200 matches and that the form-winners list is not empty. If
   ESPN is unreachable, the fetch fails with an HTTP error: report that and stop.

2. **Team news (optional).** For the biggest matches, write `<LEAGUE>_news.json` using the team
   names exactly as they appear in `card.json` (format in `football/adjust.py`), then rebuild with
   `--news <dir>`. Apply only absences you can source.

3. **Publish** `football/cards/<date>/parlay-card.html` with the Artifact tool, passing
   `url: https://claude.ai/artifact/4j98Go6HigD8VvHx9qbFWP` (read the artifact first, as the
   tool requires) so the link stays the same.

4. **Do not commit or push.** The push is refused in scheduled sessions; skip it.

5. **Report.** Give the World five-fold, the form treble, the core treble, the number of matches and leagues, and
   anything that failed.

## Coverage

Leagues (per-league models): Premier League, La Liga, Serie A, Bundesliga, Ligue 1, Eredivisie,
Primeira Liga, Belgium, Turkey, Russia, Scotland, Greece, Austria, Denmark, Norway, Sweden,
Championship, League One, League Two, 2. Bundesliga, LaLiga 2, Serie B, Ligue 2, Saudi Pro League,
J1 League, South Africa, Brasileirão, Argentina, Chile, MLS, Liga MX.

Cups (one cross-league model, `football/globalmodel.py`): Champions League, Europa League,
Conference League, AFC Champions League Elite, Copa Libertadores, Copa Sudamericana. Team ratings
sit on top of league levels that the cup results link together. In the 2025-26 walk-forward it
beat base rates by 7.7% on 973 cup matches (`football/research/cup_backtest.py`).

Dropped after testing: A-League Men, where the model did worse than base rates.

**Even competitions.** Legs are capped at 80% in the second divisions, League One and Two,
Austria, Denmark, Sweden, Chile, MLS, Liga MX, Argentina and the Libertadores. In these the model
gains less than 4% over base rates, and its 80%+ legs came in about 3 points short.

## Wildcards

Each card also carries 10-, 15- and 19-leg accumulators: the most likely result (up to 92%, or
80% in the even competitions) from that many different matches. Each one states a typical
bookmaker price and the average return at a 5% margin per leg: about 61p, 48p and 40p per £1.

## Build tab

The card opens on a pick list for building your own slip: every straight win at 70% or better
(up to 30, strongest first) and the 30 strongest "win or draw" picks between 70% and 92%. Tapping
a pick adds it; the slip shows the combined chance, fair odds, the leg-count check and a copy
button, and is remembered on the device for that week. One pick per match.

## Team stats and head-to-head

Each fixture shows league position, the last-10 record (goals for and against, goal difference,
clean sheets), the trend (last 5 v previous 5) and meetings this season and last
(`football/teamstats.py`). Tested over 2024-26 in 19 leagues (`football/research/context_stats.py`,
`recent_strength.py`): head-to-head, table position and trend added nothing; a goal-rate
correction from last-10 numbers did not help out of sample. One split held in both seasons for
favourites: "solid" recent shape (4+ clean sheets, goal difference not negative) won 3.7 points
above the model, "shaky" (0-1 clean sheets or negative goal difference) 3.2 below. It is shown as
a flag on picks; probabilities are unchanged.

## Players

Each run reads the line-ups of every team's last 8 matches from ESPN match summaries (about 2,500
requests, 80 seconds) and grades players: star, regular, rotation, fringe, plus hot, cold and
"missed last game" (`football/players.py`). Grades are shown per fixture and on the Winners tab.
They do not move probabilities on their own: over a year in 12 leagues, a top star not starting
cost 4% of expected goals and added 4% conceded, and "missed the previous squad" predicted little
(`football/research/star_absence.py`). Confirmed absences still go through `--news`.

## Winners by league

The first tab ranks straight match-winner picks: the best win in every competition, the biggest
mismatches overall, and winner-only slips that take one pick per competition (World treble,
five-fold and eight-fold, Big five, League tour, European nights). Form and model slips also take
at most one leg per competition, and wildcards at most two.

## Double-headers

A team may appear twice on a slip when it plays two matches in the window (for example a
Champions League night, then the league). The card also lists the top "team ×2" doubles. The legs
are multiplied as independent: short rest and a previous win made no measurable difference over
2024-26 (`football/research/short_rest.py`).

## Bookmaker odds and value picks

`football/datagaffer.py` reads DataGaffer's public JSON (datagaffer.com): bookmaker odds for
matches in the next three days and team indices (PPDA, pace, xG for/against, luck). It is
optional: if the site is unreachable the card is built without odds.

- Picks and fixtures show the book price next to the fair price.
- `value_bets` lists selections where the book price beats a 50/50 blend of the model and the
  de-margined market by 3 to 15 points of return, one per match, plus a value double and treble.
- Not backtested: there is no odds history here. Our pressing and pace indices correlate about
  0.5-0.6 with DataGaffer's, so theirs are shown on fixtures and ours stay in the model.
- Odds cover only three days, so a Thursday build prices Thursday to Saturday.

## Playing style (pressing and pace)

`football/style.py` computes two indices per team from the match stats in ESPN summaries, over
its last 10 matches, as percentiles within its league: pressing (opponent passes per tackle,
interception or foul; an approximation of PPDA) and pace (shots per match, both sides).

Tested over a year in 11 leagues (`research/style_test.py`, `style_followup.py`,
`goal_level_and_press.py`):
- Favourites that press hard won 6.7 points more than predicted, in both half-years and
  separately from recent shape. A small tilt toward the harder-pressing side (`PRESS_TILT = 0.06`)
  improved 1X2 log loss out of sample in both directions, so it is applied to league matches.
- Pace did not add to goals or results beyond the model.
- "Under" goal legs were overconfident (Under 3.5 at 70%+: 77.1% predicted, 73.6% won) in both
  half-years. Slips price Under 2.5 and Under 3.5 legs 3 points lower (`TOTALS_OFFSETS`). A
  goal-level factor and a totals reweighting were tested and rejected (too small / unstable).

## Reviewing a card

`PYTHONPATH=. python3 football/research/review.py <card.json>` scores a past card against the
results: every slip, every favourite call, and the misses at 60%+ with what happened in each.
`football/research/miss_factors.py` gives the year-long picture (12 leagues, 1,832 favourites):

- A red card for the favourite cut its win rate from 61% predicted to 42%; one for the opponent
  raised it to 78%. Reds happen in about 9% of team-matches and are barely predictable (a team's
  rate in one half-year correlates 0.2 with the next).
- Favourites that were behind on shots on target won 33%; ahead by 3 or more, 80%.
- Stars starting or not, rotation, and home v away favourite made no reliable difference to
  whether favourites won.
- Draws were predicted at 21.6% and came in at 21.9%.

First review, card of 23 Nov 2026 (279 matches played): favourites predicted 61%, won 64%.

## Fallback

If ESPN becomes unavailable, `python3 -m football.weekly card --source openfootball` still covers
the big five leagues. Their results come from `football/ledger/`, which `gaps` and `ingest` keep
up to date from researched scores.

## All games and the country filter

The Build tab has an "All games" list beside Wins and Win-or-draw: every match on the card in
date order (top leagues first within a day) with the side more likely to win, however close.
A country filter sits under the list selector and above the league selector on Fixtures;
the league-to-country map is `COUNTRIES` in `weekend.py`. Over a winter break, build with
`--days 14` so the leagues' first games back are on the card.

## Next round only (default)

`python3 -m football.weekly card` now puts only each league's next round on the card: fixtures in
kick-off order until a team would play again or match days are more than two days apart, looking
up to 28 days ahead (`LOOKAHEAD_DAYS`) so leagues on a break still show their first round back.
Pass `--days N` to get every match in a fixed window instead.

## Bookmaker prices from ESPN

ESPN's scoreboard lists a bookmaker's prices (DraftKings) for most upcoming fixtures: home, draw,
away and one goals line. `espn._odds` converts them to decimal and the loader stores them on the
fixture (`extra["odds"]`); `weekend.py` attaches them before DataGaffer's feed, which adds more
markets for the next three days. Current and future months are refetched hourly so prices are
at most an hour old at build time. They are a snapshot: the card does not update between builds.

## Win chances blended with the bookmaker

Where a match has bookmaker prices, the card's chances are 85% the bookmaker's (margin removed)
and 15% the model (`MARKET_WEIGHT` in `weekend.py`), for home/draw/away and for the quoted
over/under line; the score matrix is rescaled so every market stays consistent. On the 108 priced
matches of the December 2026 cards the 1X2 log loss was 1.062 for the model and 1.015 for the
bookmaker, over/under 2.5 was 0.700 against 0.681, and favourites the model rated 6+ points above
the price won 6 of 18. Value picks use the same blend, so there are few.

Picking rules checked against results (787 settled matches from those cards, plus two seasons of
seven leagues, 4,716 matches, where the model's home/draw/away and goals numbers were well
calibrated, so the model itself was left alone):
- win legs in the form, one-per-league and double-header slips need 60%+ (`SLIP_MIN_WIN`);
- straight wins in the evenly matched leagues with no bookmaker price are left out of slips and
  the 70%+ list (`unproven_win`): favourites at 60%+ there won 11 of 23 against 66% predicted.

## Track record (Results tab)

`record.py` snapshots each card's win picks, value picks and slips, scores them against results
at the next build, and keeps the running record in `football/history.json` and inside the page.
A build without the repository history can pass `--prev PAGE.html` (the previous card's page) to
carry the record forward. Profit is counted only for picks that had a real price recorded.

## Sevens

`seven_folds` builds three seven-leg win slips at bookmaker prices: at most two heavy favourites
(1.35 or shorter) each, and no match in two slips.

## Match details window

Tapping a match in Build opens a sheet with each team's league position, goals scored and
conceded, and its top scorers this season (`espn.scorers`, from ESPN team rosters, cached 12 hours).
The circle on the left adds the pick without opening the sheet.

## Advanced team figures (five big leagues)

Shown in the match window for the Premier League, La Liga, Serie A, Bundesliga and Ligue 1:
- `shots.py`: non-penalty expected goals for/against per game, the difference overall and split
  home/away, clear chances (shots worth 0.3+ xG) and attacking share, over each team's last 10
  league games, leaving out games with a red card. xG comes from our own shot-location model,
  fitted on 47,429 non-penalty shots from 1,862 matches in ESPN's play-by-play (Dec 2025 to
  Dec 2026); it is calibrated on those shots but knows nothing about defenders or the keeper.
- `fotmob.py`: points, expected points and season xG from FotMob's league table page, and a
  verdict: "running hot" when points beat expected points by 4+ and 0.3 a game, "underrated"
  when they trail by that much, otherwise "backed by performance".
Not available from any source reachable here: expected threat (xT), progressive passes and
carries, and true field tilt. FBref and FootyStats refuse automated requests.

The page uses the dark theme.

## Research applied (Dec 2026)

- Kelly staking: "Your parlay" shows the quarter-Kelly stake as a share of bankroll from our chance
  and the bookmaker odds, or "0, no edge" when the chance is below what the odds need.
- Parlay margin and the favourite-longshot bias are explained in About.
- xG as a predictor was tested and NOT applied: tilting the goal rates by each team's last-10
  gap between non-penalty xG and goals (1,331 big-five matches, Feb to Dec 2026, fitted on one
  half-year and tested on the other, both ways) made the 1X2 log loss slightly worse
  (0.9769 -> 0.9774 and 1.0061 -> 1.0076). Our shot-location xG is display only.

## Latest (Results tab)

"Latest" is the first button beside Won / Lost / All. For slips it shows the newest scored card's
slips: winners, then those still alive (`record["in_play"]`), then the lost ones. For picks it
shows the most recently decided picks, newest match first (`record["latest"]`).
