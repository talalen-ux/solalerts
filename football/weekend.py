"""Weekend card: fit with filled-in results, apply team news, build parlay tiers, emit JSON.

    python3 -m football.weekend --research DIR --start 2026-11-06 --days 4 --out card.json
DIR holds <LEAGUE>_results.csv and <LEAGUE>_news.json files.
"""

from __future__ import annotations

import argparse
import math
import json
from datetime import date, datetime, timedelta
from pathlib import Path

from . import badges, engine, markets, research_rules
from .adjust import load_news
from .geo import distance_km
from .leagues import LEAGUES, season_start_year
from .parlay import Leg, build_parlays, candidate_legs

# Main-line markets only: the model beat base rates on results (1X2 / double chance) and
# these carry the lowest bookmaker margin. "Team scores 1+" and "no draw" legs are left out:
# they add little information and books load their margin onto them.
CARD_CODES = ["H", "A", "1X", "X2", "O1.5", "O2.5", "U2.5", "U3.5", "BTTS_Y", "BTTS_N",
              "HO1.5", "AO1.5", "H_WTN", "A_WTN"]

TIERS = [  # name, legs, min fair odds, sgp, note
    ("Banker double", 2, 1.6, False, "two strongest legs on the card"),
    ("Core treble", 3, 2.0, False, "about even money, one leg per match"),
    ("Four-fold", 4, 3.0, False, "about 3/1"),
    ("Same-game builder treble", 3, 4.0, True, "legs may pair two selections on one match, priced jointly"),
    ("Long shot", 5, 5.5, True, "about 9/2, for small stakes"),  # 7.0 needed 68% legs: too long by Whelan's rule
]


def form_string(matches, team, before, n=5):
    gs = sorted((m for m in matches if m.played and m.date < before and team in (m.home, m.away)),
                key=lambda m: m.date)[-n:]
    out = []
    for m in gs:
        gf, ga = (m.home_goals, m.away_goals) if m.home == team else (m.away_goals, m.home_goals)
        out.append({"r": "W" if gf > ga else "D" if gf == ga else "L", "score": f"{gf}-{ga}",
                    "opp": m.away if m.home == team else m.home, "home": m.home == team})
    return out


# Leagues where the model beat base rates by under 4% in the 2025-26 walk-forward
# (football/research/espn_backtest.py). Their 80%+ legs won 80.5% vs 84.1% predicted, so legs
# from them are capped at 80%, where calibration held (74.8% predicted, 74.2% won).
LOW_CONFIDENCE = {"CHAMPIONSHIP", "BUNDESLIGA2", "LALIGA2", "SERIEB", "LIGUE2", "AUSTRIA", "DENMARK",
                  "MLS", "LIGAMX", "ARGENTINA", "LEAGUEONE", "LEAGUETWO", "SWEDEN", "CHILE",
                  "LIBERTADORES"}  # last one from research/cup_backtest.py (+1.8%)
LOW_CONFIDENCE_CAP = 0.80


# Measured in research/goal_level_and_press.py and style_followup.py (11 leagues, 2025-26):
# - favourites that press harder than their opponent win more than the goal model says; a tilt of
#   this size improved 1X2 log loss out of sample in both half-years (fitted 0.06 and 0.14).
PRESS_TILT = 0.06
# - "under" legs were overconfident in both half-years (Under 3.5 at 70%+: 77.1% predicted, 73.6%
#   won), so slips price them 3 points lower. A full reweighting of totals was unstable and is not used.
TOTALS_OFFSETS = {"U2.5": -0.03, "U3.5": -0.03}


def _style_brief(s):
    if not s or "press_pct" not in s:
        return None
    return {"press": s["press_pct"], "pace": s["pace_pct"], "ppda": round(s["ppda"], 1),
            "shots": round(s["pace"], 1), "quadrant": s["quadrant"]}


def kickoff(m) -> str:
    """Kick-off as an ISO UTC timestamp, so the page can hide matches once they have started.
    Feeds without a time (openfootball) count as the end of the match day."""
    t = (m.time or "").replace(" UTC", "")
    return f"{m.date.isoformat()}T{t}:00Z" if len(t) == 5 and t[2] == ":" else f"{m.date.isoformat()}T23:59:00Z"


def league_spread(legs, n_legs, base=1):
    """Legs allowed per competition: `base` when enough competitions are on the card, more when
    there are too few to fill the slip (e.g. a single-league card)."""
    n_leagues = len({l.pred.match.league for l in legs}) or 1
    return max(base, math.ceil(n_legs / n_leagues))


def unproven_win(p, code) -> bool:
    """A straight win in an evenly matched league that no bookmaker has priced: the model alone
    has been a poor guide there (Dec 2026 cards: favourites at 60%+ won 11 of 23, 66% predicted)."""
    return p.match.league in LOW_CONFIDENCE and code in ("H", "A") and "market_probs" not in p.notes


def capped(legs):
    return [l for l in legs if not (l.pred.match.league in LOW_CONFIDENCE and l.prob > LOW_CONFIDENCE_CAP)
            and not any(unproven_win(l.pred, c) for c in l.codes)]


def league_label(key):
    from . import espn
    if key in espn.LEAGUES:
        _, name, short, region = espn.LEAGUES[key]
        return [name, short, region]
    if key in espn.CUPS:
        _, name, short, _ = espn.CUPS[key]
        return [name, short, "Cups"]
    return [LEAGUES[key]["name"], key, "Europe"]


def league_name(key):
    return league_label(key)[0]


FORM_MIN_WINS = 3        # "top performing": won at least 3 of the last 5 league games
FORM_MIN_PROB = 0.60     # and clear favourite to win this one. Across two seasons of seven leagues
                         # favourites at 60%+ won as often as predicted or more (70-80%: 80% won,
                         # 75% predicted); the 50-60% band is close to a coin toss and sank slips.
SLIP_MIN_WIN = 0.60      # the same floor for the one-per-league and double-header slips


def form_winners(preds, states):
    """In-form teams ranked by the model's probability that they win again, plus win-only accas.

    Form is the filter, the model is the ranking: on 2023-26 data a separate last-5 form term
    added nothing to the time-decayed ratings, so form does not boost the probabilities.
    """
    rows, legs = [], []
    for p in preds:
        m = p.match
        st = states[m.league]
        for side, code, opp in (("home", "H", m.away), ("away", "A", m.home)):
            team = getattr(m, side)
            f = form_string(st.matches, team, m.date)
            wins = sum(x["r"] == "W" for x in f)
            if len(f) < 5 or wins < FORM_MIN_WINS or p.probs[code] < FORM_MIN_PROB:
                continue
            if (m.league in LOW_CONFIDENCE and p.probs[code] > LOW_CONFIDENCE_CAP) or unproven_win(p, code):
                continue
            rows.append({"team": team, "opponent": opp, "home": side == "home", "league": m.league,
                         "date": m.date.isoformat(), "ko": kickoff(m), "wins": wins, "form": "".join(x["r"] for x in f),
                         "prob": round(p.probs[code], 4), "fair": round(1 / p.probs[code], 2),
                         "odds": p.odds.get(code)})
            legs.append(Leg(p, (code,), p.probs[code], p.probs[code], p.odds.get(code)))
    rows.sort(key=lambda r: -r["prob"])
    tiers = []
    for name, n, note in (("Form double", 2, "the two in-form teams most likely to win"),
                          ("Form treble", 3, "three in-form favourites, one per match"),
                          ("Form four-fold", 4, "four in-form favourites")):
        ps = build_parlays(legs, n, mode="safe", top=2, max_per_league=league_spread(legs, n))
        tiers.append({"name": name, "note": note, "legs_n": n, "target": 1.0, "form": True,
                      "options": [{"prob": round(x.prob, 4), "fair": round(x.fair_odds, 2),
                                   "legs": [leg_json(l) for l in x.legs]} for x in ps]})
    return rows, tiers


def team_notes(info):
    """Key absences, in-form players and manager change from a team's news entry, for display."""
    info = info or {}
    absn = [a for a in info.get("absences", []) if isinstance(a, dict) and a.get("importance") == "key"]
    mgr = info.get("manager_change")
    return {"abs": [f"{a.get('player')} ({a.get('pos')}{', doubtful' if a.get('status') == 'doubtful' else ''})"
                    for a in absn],
            "inform": [x for x in info.get("in_form", []) if isinstance(x, dict)][:3],
            "mgr": mgr if mgr not in (None, "", "unverified") else None}


PICK_MIN_PROB = 0.70
PICK_LIMIT = 30


def top_picks(preds, team_players, min_prob=PICK_MIN_PROB, limit=PICK_LIMIT):
    """Pick lists for the build-your-own slip: straight wins at 70%+ and, as a safer set,
    "win or draw" at 70%+ (up to the 92% ceiling where calibration was checked)."""
    def rows(codes, ceiling):
        out = []
        for p in preds:
            m = p.match
            code = max(codes, key=lambda c: p.probs[c])
            prob = p.probs[code]
            if not (min_prob <= prob <= ceiling) or (min_prob > 0 and unproven_win(p, code)):
                continue
            team, opp = (m.home, m.away) if code in ("H", "1X") else (m.away, m.home)
            tp = team_players.get(team) or {}
            leg = leg_json(Leg(p, (code,), prob, prob, p.odds.get(code)))
            if p.notes.get("model_probs") and code in p.notes["model_probs"]:
                leg["model"], leg["market"] = p.notes["model_probs"][code], p.notes["market_probs"][code]
            out.append({**leg, "id": f"{m.league}|{m.date}|{m.home}|{m.away}|{code}",
                        "match_id": f"{m.league}|{m.date}|{m.home}|{m.away}", "team": team, "opponent": opp,
                        "is_home": code in ("H", "1X"), "time": m.time,
                        "even": m.league in LOW_CONFIDENCE and prob > LOW_CONFIDENCE_CAP,
                        "stars": tp.get("stars", [])[:1], "missed_last": tp.get("missed_last", [])[:2]})
        return sorted(out, key=lambda r: -r["prob"])[:limit]
    wins, safe = rows(("H", "A"), 1.0), rows(("1X", "X2"), WILDCARD_MAX_LEG)
    min_prob, limit = 0.0, None          # every match, favourite to win, however close
    return {"wins": wins, "safe": safe, "all": rows(("H", "A"), 1.0)}


# Country shown in the card's country filter; continental cups are grouped under one label.
COUNTRIES = {
    "EPL": "England", "CHAMPIONSHIP": "England", "LEAGUEONE": "England", "LEAGUETWO": "England",
    "LALIGA": "Spain", "LALIGA2": "Spain", "SERIEA": "Italy", "SERIEB": "Italy",
    "BUNDESLIGA": "Germany", "BUNDESLIGA2": "Germany", "LIGUE1": "France", "LIGUE2": "France",
    "EREDIVISIE": "Netherlands", "PRIMEIRA": "Portugal", "BELGIUM": "Belgium", "TURKEY": "Turkey",
    "RUSSIA": "Russia", "SCOTLAND": "Scotland", "GREECE": "Greece", "AUSTRIA": "Austria",
    "DENMARK": "Denmark", "NORWAY": "Norway", "SWEDEN": "Sweden", "SAUDI": "Saudi Arabia",
    "JAPAN": "Japan", "BRAZIL": "Brazil", "ARGENTINA": "Argentina", "MLS": "USA", "LIGAMX": "Mexico",
    "SOUTHAFRICA": "South Africa", "CHILE": "Chile",
    "UCL": "Europe cups", "UEL": "Europe cups", "UECL": "Europe cups", "ACLE": "Asia cups",
    "LIBERTADORES": "South America cups", "SUDAMERICANA": "South America cups",
}
COUNTRY_ORDER = ["England", "Spain", "Italy", "Germany", "France", "Europe cups"]


def countries_json(league_keys):
    """League -> country for the leagues on the card, plus the filter order (big five first)."""
    by = {k: COUNTRIES.get(k, "Other") for k in league_keys}
    present = set(by.values())
    order = [c for c in COUNTRY_ORDER if c in present] + sorted(present - set(COUNTRY_ORDER))
    return {"by_league": by, "order": order}


VALUE_CODES = ["H", "A", "D", "1X", "X2", "O1.5", "O2.5", "U2.5", "O3.5", "U3.5", "BTTS_Y", "BTTS_N", "HO1.5", "AO1.5"]
VALUE_MODEL_WEIGHT = 0.15   # same blend as the card's win chances (see MARKET_WEIGHT)
MARKET_WEIGHT = 0.85        # share of the bookmaker's de-margined 1X2 probability in the card's
                            # result chances. On the 108 priced matches of the Dec 2026 cards the
                            # 1X2 log loss was 1.062 model, 1.034 half-and-half, 1.015 bookmaker.


def blend_with_market(preds, weight=MARKET_WEIGHT) -> int:
    """Pull each priced match's chances toward the bookmaker's: home/draw/away, and over/under on
    the goals line the bookmaker quotes.

    The score matrix is rescaled region by region and the two markets are fitted in turn until
    both hold, so every market priced off it stays consistent. The untouched model numbers are
    kept in notes["model_probs"]. Returns the number of matches with home/draw/away prices.
    """
    masks = {s.code: s.mask for s in markets.SELECTIONS}
    n = 0
    for p in preds:
        imp = markets.implied_probs(p.odds) if p.odds else {}
        groups = []
        if all(k in p.odds for k in "HDA"):
            groups.append(("H", "D", "A"))
        for k in p.odds:
            if k[0] == "O" and k[1:2].isdigit() and "U" + k[1:] in p.odds and k in masks and "U" + k[1:] in masks:
                groups.append((k, "U" + k[1:]))
        if not groups:
            continue
        model = dict(p.probs)
        target = {k: (1 - weight) * model[k] + weight * imp[k] for g in groups for k in g}
        mx = p.matrix.copy()
        for _ in range(6 if len(groups) > 1 else 1):
            for g in groups:
                for k in g:
                    now = mx[masks[k]].sum()
                    if now > 0:
                        mx[masks[k]] *= target[k] / now
        p.matrix = mx / mx.sum()
        p.probs = markets.all_probs(p.matrix)
        if groups[0] == ("H", "D", "A"):
            p.notes["model_probs"] = {k: round(model[k], 4) for k in "HDA"}
            p.notes["market_probs"] = {k: round(imp[k], 4) for k in "HDA"}
            n += 1
    return n


VALUE_MIN_EDGE, VALUE_MAX_EDGE = 0.03, 0.15   # bigger "edges" are almost always model error


def value_bets(preds, limit=PICK_LIMIT):
    """Selections where the bookmaker pays more than our blended probability says is fair.

    Only matches with bookmaker odds. The probability is the card's blend (mostly the market
    with its margin removed), so an edge needs the model to disagree strongly with the price.
    On the December 2026 cards the model disagreeing with the bookmaker was not a good sign:
    favourites it rated 6+ points higher won 6 of 18. Expect few value picks.
    """
    with_odds = [p for p in preds if p.odds]
    legs = capped(candidate_legs(with_odds, codes=VALUE_CODES, min_leg_prob=0.30, max_leg_prob=0.95,
                                 model_weight=VALUE_MODEL_WEIGHT, require_odds=True, min_edge=VALUE_MIN_EDGE,
                                 offsets=TOTALS_OFFSETS))
    legs = [l for l in legs if l.edge <= VALUE_MAX_EDGE]
    best = {}
    for l in legs:                       # one selection per match: the largest edge
        k = id(l.pred)
        if k not in best or l.edge > best[k].edge:
            best[k] = l
    ranked = sorted(best.values(), key=lambda l: -l.edge)[:limit]
    rows = []
    for l in ranked:
        m = l.pred.match
        rows.append({**leg_json(l), "id": f"{m.league}|{m.date}|{m.home}|{m.away}|{l.code}",
                     "match_id": f"{m.league}|{m.date}|{m.home}|{m.away}", "time": m.time, "value": True})
    tiers = []
    for name, n in (("Value double", 2), ("Value treble", 3)):
        ps = build_parlays(ranked, n, mode="value", top=2, min_parlay_prob=0.08,
                           max_per_league=league_spread(ranked, n)) if len(ranked) >= n else []
        if ps:
            tiers.append({"name": name, "note": "legs where the bookmaker pays above our fair price",
                          "legs_n": n, "target": 1.0, "value": True,
                          "options": [{"prob": round(x.prob, 4), "fair": round(x.fair_odds, 2),
                                       "odds": round(x.odds, 2), "ev": round(x.ev, 4),
                                       "legs": [leg_json(l) for l in x.legs]} for x in ps]})
    return rows, tiers


BIG_FIVE = ["EPL", "LALIGA", "SERIEA", "BUNDESLIGA", "LIGUE1"]
EUROPE_NIGHTS = ["UCL", "UEL", "UECL"]


def winners_by_league(preds, states, min_prob=SLIP_MIN_WIN):
    """Straight match-winner picks: the biggest mismatches overall, the best one in each
    competition, and winner-only accumulators that take one pick per competition."""
    rows = []
    for p in preds:
        m = p.match
        code = "H" if p.probs["H"] >= p.probs["A"] else "A"
        prob = p.probs[code]
        if prob < min_prob or unproven_win(p, code):
            continue
        winner, loser = (m.home, m.away) if code == "H" else (m.away, m.home)
        st = states[m.league]
        leg = Leg(p, (code,), prob, prob, p.odds.get(code))
        rows.append({"leg": leg, "team": winner, "opponent": loser, "home": code == "H",
                     "league": m.league, "date": m.date.isoformat(), "ko": kickoff(m), "prob": round(prob, 4),
                     "fair": round(1 / prob, 2), "odds": p.odds.get(code), "loser_prob": round(p.probs["A" if code == "H" else "H"], 4),
                     "draw_prob": round(p.probs["D"], 4),
                     "form": "".join(x["r"] for x in form_string(st.matches, winner, m.date)),
                     "loser_form": "".join(x["r"] for x in form_string(st.matches, loser, m.date)),
                     # even competitions: 80%+ calls ran ~3 points short, so they stay off the slips
                     "capped": m.league in LOW_CONFIDENCE and prob > LOW_CONFIDENCE_CAP})
    rows.sort(key=lambda r: -r["prob"])
    best = {}
    for r in rows:
        if not r["capped"]:
            best.setdefault(r["league"], r)
    league_best = sorted(best.values(), key=lambda r: -r["prob"])

    def tier(name, note, picks):
        legs = [r["leg"] for r in picks]
        prob = math.prod(l.prob for l in legs)
        return {"name": name, "note": note, "legs_n": len(legs), "target": 1.0, "world": True,
                "options": [{"prob": round(prob, 4), "fair": round(1 / prob, 2), "legs": [leg_json(l) for l in legs]}]}

    tiers = []
    for n, name in ((3, "World treble"), (5, "World five-fold"), (8, "World eight-fold")):
        if len(league_best) >= n:
            tiers.append(tier(name, f"the best win from each of the {n} strongest leagues this week", league_best[:n]))
    big = [best[k] for k in BIG_FIVE if k in best]
    if len(big) >= 4:
        tiers.append(tier("Big five", "best win in England, Spain, Italy, Germany and France"
                          if len(big) == 5 else "best win in each big-five league with a favourite", big))
    tour = [best[k] for k in ("LALIGA", "SERIEA", "LIGUE1", "UCL", "UEL", "SAUDI") if k in best]
    if len(tour) >= 4:
        tiers.append(tier("League tour", "best win in Spain, Italy, France, the Champions League, "
                          "Europa League and Saudi Pro League" if len(tour) == 6 else
                          "best win in each of Spain, Italy, France, UCL, UEL and Saudi that has a favourite", tour))
    eur = [best[k] for k in EUROPE_NIGHTS if k in best]
    if len(eur) >= 2:
        tiers.append(tier("European nights", "best win in each UEFA competition", eur))
    strip = lambda r: {k: v for k, v in r.items() if k != "leg"}
    return {"mismatches": [strip(r) for r in rows[:15]], "league_best": [strip(r) for r in league_best],
            "world_tiers": tiers}


SEVEN_BANKER_ODDS = 1.35    # a win priced at or below this counts as a heavy favourite
SEVEN_MAX_BANKERS = 2


def seven_folds(preds, n=7):
    """Three ready-made seven-leg win slips at bookmaker prices, each with at most two heavy
    favourites and no match shared between slips: the strongest legs, the soonest games, and
    the legs with the best expected return."""
    legs = []
    for p in preds:
        code = "H" if p.probs["H"] >= p.probs["A"] else "A"
        if p.odds.get(code) and all(k in p.odds for k in "HDA"):
            legs.append(Leg(p, (code,), p.probs[code], p.probs[code], p.odds[code]))
    legs = capped(legs)
    bankers = sorted((l for l in legs if l.odds <= SEVEN_BANKER_ODDS), key=lambda l: -l.prob)
    rest = [l for l in legs if l.odds > SEVEN_BANKER_ODDS and l.prob >= 0.40]
    if not rest:
        return []
    first = min(l.pred.match.date for l in legs)
    soon = lambda l: (l.pred.match.date - first).days <= 3
    used, out = set(), []

    def take(cands, k):
        got = []
        for l in cands:
            if id(l.pred) not in used and len(got) < k:
                got.append(l)
                used.add(id(l.pred))
        return got

    plans = [("Strongest seven", "two heavy favourites plus the five most likely of the rest", bankers,
              sorted(rest, key=lambda l: -l.prob)),
             ("Soonest seven", "all played in the first few days of the round", [l for l in bankers if soon(l)],
              sorted((l for l in rest if soon(l)), key=lambda l: -l.prob)),
             ("Bigger-price seven", "two heavy favourites plus the five best-paying legs for their chance",
              bankers, sorted((l for l in rest if l.odds >= 1.8), key=lambda l: -(l.prob * l.odds)))]
    for name, note, b, r in plans:
        picked = take(b, SEVEN_MAX_BANKERS)
        picked += take(r, n - len(picked))
        if len(picked) < n:
            for l in picked:
                used.discard(id(l.pred))
            continue
        picked.sort(key=lambda l: kickoff(l.pred.match))
        prob, odds = math.prod(l.prob for l in picked), math.prod(l.odds for l in picked)
        out.append({"name": name, "note": note, "legs_n": n, "target": 1.0, "seven": True,
                    "options": [{"prob": round(prob, 4), "fair": round(1 / prob, 2), "odds": round(odds, 2),
                                 "ev": round(prob * odds - 1, 4), "legs": [leg_json(l) for l in picked]}]})
    return out


def double_headers(preds, top=4, min_leg=SLIP_MIN_WIN):
    """Same team to win both of its games in the window (e.g. Champions League, then the league).

    The two legs are multiplied as independent: over 2024-26 a favourite playing 2-4 days after a
    win won 62.9% against 61.5% predicted, and short rest moved goals by under 2%
    (research/short_rest.py).
    """
    by_team = {}
    for p in preds:
        m = p.match
        for team, code in ((m.home, "H"), (m.away, "A")):
            by_team.setdefault(team, []).append(Leg(p, (code,), p.probs[code], p.probs[code], p.odds.get(code)))
    rows = []
    for team, legs in by_team.items():
        legs = sorted(capped([l for l in legs if l.prob >= min_leg]), key=lambda l: l.pred.match.date)
        if len(legs) < 2 or legs[0].pred.match.date == legs[1].pred.match.date:
            continue
        pair = legs[:2]
        rows.append((pair[0].prob * pair[1].prob, team, pair))
    rows.sort(key=lambda r: -r[0])
    out = [{"name": f"{team} ×2", "note": "to win both games this week", "legs_n": 2, "target": 1.0,
            "double_header": True, "team": team,
            "options": [{"prob": round(prob, 4), "fair": round(1 / prob, 2), "legs": [leg_json(l) for l in pair]}]}
           for prob, team, pair in rows[:top]]
    if len(rows) >= 2:
        legs4 = rows[0][2] + rows[1][2]
        prob = rows[0][0] * rows[1][0]
        out.append({"name": "Double-header four-fold", "note": f"{rows[0][1]} and {rows[1][1]} both win twice",
                    "legs_n": 4, "target": 1.0, "double_header": True,
                    "options": [{"prob": round(prob, 4), "fair": round(1 / prob, 2),
                                 "legs": [leg_json(l) for l in legs4]}]})
    return out


WILDCARD_SIZES = (10, 15, 19)
WILDCARD_MAX_PER_LEAGUE = 2
WILDCARD_MAX_LEG = 0.92    # calibration held in the 90%+ bucket (92.2% predicted, 92.1% won)
BOOK_MARGIN = 0.05         # typical bookmaker margin per leg, used only for the warning figures


def wildcard_accas(preds, sizes=WILDCARD_SIZES, alternatives=2):
    """Long accumulators: the most likely leg from each of the N best matches.

    With one leg per match and independent matches, the highest joint probability for N legs is
    simply the N strongest per-match legs, so this is greedy. Alternatives swap the weakest legs
    for the next-best matches.
    """
    legs = capped(candidate_legs(preds, codes=CARD_CODES, min_leg_prob=0.60, max_leg_prob=WILDCARD_MAX_LEG,
                                 model_weight=1.0, offsets=TOTALS_OFFSETS))
    best = {}
    for l in legs:
        k = id(l.pred)
        if k not in best or l.prob > best[k].prob:
            best[k] = l
    ranked, per_league = [], {}
    limit = league_spread(list(best.values()), max(sizes), WILDCARD_MAX_PER_LEAGUE)
    for l in sorted(best.values(), key=lambda l: -l.prob):   # normally at most 2 legs per competition
        lg = l.pred.match.league
        if per_league.get(lg, 0) < limit:
            per_league[lg] = per_league.get(lg, 0) + 1
            ranked.append(l)
    out = []
    for n in sizes:
        if len(ranked) < n:
            continue
        opts = []
        for shift in range(alternatives + 1):
            chosen = ranked[:n - shift] + ranked[n:n + shift] if shift else ranked[:n]
            if len(chosen) < n:
                break
            chosen = sorted(chosen, key=lambda l: (l.pred.match.date, l.pred.match.time))
            prob = math.prod(l.prob for l in chosen)
            opts.append({"prob": round(prob, 5), "fair": round(1 / prob, 2),
                         "legs": [leg_json(l) for l in chosen]})
        book_factor = (1 + BOOK_MARGIN) ** -n
        out.append({"name": f"{n}-leg wildcard", "note": f"the {n} most likely results this week, one per match",
                    "legs_n": n, "target": 1.0, "wildcard": True,
                    "typical_book_odds": round(opts[0]["fair"] * book_factor, 1),
                    "expected_return": round(book_factor - 1, 3), "options": opts})
    return out


def leg_json(l):
    m = l.pred.match
    book = {}
    if l.odds:
        book = {"odds": round(l.odds, 2), "edge": round(l.prob * l.odds - 1, 4), "model_prob": round(l.model_prob, 4)}
    return {**book, "league": m.league, "date": m.date.isoformat(), "ko": kickoff(m), "match": l.pred.title,
            "home": m.home, "away": m.away,
            "pick": l.describe(), "code": l.code, "prob": round(l.prob, 4), "fair": round(l.fair_odds, 2)}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--research", required=True)
    ap.add_argument("--leagues", default="EPL,LALIGA,SERIEA,BUNDESLIGA,LIGUE1")
    ap.add_argument("--source", choices=["openfootball", "espn"], default="openfootball")
    ap.add_argument("--start", type=lambda s: datetime.strptime(s, "%Y-%m-%d").date(), default=date.today())
    ap.add_argument("--days", type=int, default=4)
    ap.add_argument("--next-round", action="store_true",
                    help="keep only each league's next round within the window")
    ap.add_argument("--out", required=True)
    a = ap.parse_args(argv)
    research = Path(a.research)
    leagues = a.leagues.split(",")

    import tempfile, csv
    merged = Path(tempfile.mkdtemp()) / "results.csv"
    n_results = 0
    with merged.open("w", newline="") as out:
        w = csv.writer(out)
        w.writerow(["date", "home", "away", "home_goals", "away_goals", "league"])
        for lg in leagues:
            f = research / f"{lg}_results.csv"
            if f.exists():
                for row in csv.DictReader(f.open(encoding="utf-8-sig")):
                    if row.get("home_goals", "").strip() != "" and row.get("away_goals", "").strip() != "":
                        w.writerow([row["date"], row["home"], row["away"], row["home_goals"],
                                    row["away_goals"], lg])
                        n_results += 1

    news = load_news([research])
    states = engine.load_and_fit(leagues, a.start, results_csv=None if a.source == "espn" else str(merged),
                                 source=a.source)
    preds = []
    for st in states.values():
        fx = engine.upcoming(st, a.start, a.days)
        if a.next_round:
            fx = engine.next_round(fx)
        preds += engine.predict(st, fx, news)

    n_odds, dg_idx = 0, {}
    if a.source == "espn":
        from . import datagaffer
        for p in preds:                      # bookmaker prices ESPN lists for the fixture
            if p.match.extra.get("odds"):
                p.odds = dict(p.match.extra["odds"])
                p.notes["odds_book"] = p.match.extra.get("odds_book") or "bookmaker"
        datagaffer.attach_odds(preds)        # then DataGaffer's wider set of markets, next 3 days
        n_odds = sum(1 for p in preds if p.odds)
        by_lg = {}
        for p in preds:
            by_lg.setdefault(p.match.league, set()).update((p.match.home, p.match.away))
        dg_idx = datagaffer.team_indices(by_lg)

    team_players = {}
    if a.source == "espn":
        from . import players
        seen, allm = set(), []
        for st in states.values():
            for m in list(st.matches) + list(getattr(st, "fixtures", [])):
                k = m.extra.get("espn_id")
                if k and k not in seen:
                    seen.add(k); allm.append(m)
        teams = {t for p in preds for t in (p.match.home, p.match.away)}
        logs = players.fetch_for(teams, allm, a.start)
        team_players = {t: players.brief(players.profile(l)) for t, l in logs.items()}

    team_stats, h2h_for = {}, (lambda m: None)
    if a.source == "espn":
        from . import espn, teamstats
        idx = teamstats.index_by_team(allm)
        domestic = {}                                   # team -> its league table row
        for key, st in states.items():
            if key in espn.CUPS:
                continue
            seasons = [m.extra.get("season") for m in st.matches if m.played and m.date < a.start]
            if not seasons or seasons[-1] is None:
                continue
            season = max(x for x in seasons[-40:] if x is not None)
            for team, row in teamstats.table(st.matches, season, a.start).items():
                if team not in domestic or row["played"] > domestic[team]["played"]:
                    domestic[team] = {**row, "league": key}
        for t in {t for p in preds for t in (p.match.home, p.match.away)}:
            l10 = teamstats.last_n(idx.get(t, []), t, a.start)
            team_stats[t] = {"last10": l10, "table": domestic.get(t), "shape": teamstats.shape(l10)}
        h2h_for = lambda m: teamstats.head_to_head(idx.get(m.home, []), m.home, m.away, a.start, m.extra.get("season"))

    team_style = {}
    if a.source == "espn":
        from . import style as style_mod
        raw = {t: style_mod.team_style(l) for t, l in players.style_logs(
            {t for p in preds for t in (p.match.home, p.match.away)}, allm, a.start).items()}
        groups = {}
        for t, sty in raw.items():
            if sty:
                groups.setdefault((domestic.get(t) or {}).get("league"), {})[t] = sty
        for lg, grp in groups.items():
            if lg:
                team_style.update(style_mod.percentiles(grp))
        for p in preds:                     # pressing tilt: league matches only, same-league percentiles
            m = p.match
            sh, sa = team_style.get(m.home), team_style.get(m.away)
            if m.league in espn.CUPS or not sh or not sa or "press_pct" not in sh or "press_pct" not in sa:
                continue
            if (domestic.get(m.home) or {}).get("league") != m.league or (domestic.get(m.away) or {}).get("league") != m.league:
                continue
            e = PRESS_TILT * (sh["press_pct"] - sa["press_pct"]) / 100
            lam, mu = p.xg[0] * math.exp(e), p.xg[1] * math.exp(-e)
            p.notes.setdefault("base_xg", p.xg)
            p.matrix = states[m.league].model.matrix_from_rates(lam, mu)
            p.xg = (lam, mu)
            p.probs = markets.all_probs(p.matrix)

    import copy
    raw_preds = [copy.copy(p) for p in preds]      # model-only numbers, for the value comparison
    n_blended = blend_with_market(preds)

    matches = []
    team_adv = {}                               # shot-based figures and expected points, big five only
    try:
        from . import shots as _shots, fotmob as _fotmob
        big = {k: states[k].matches for k in _shots.LEAGUES if k in states}
        if a.source == "espn" and big:
            for t, v in _shots.team_numbers(big, a.start).items():
                team_adv.setdefault(t, {}).update(v)
            names = {k: sorted({t for m in ms for t in (m.home, m.away) if m.date >= a.start - timedelta(days=120)})
                     for k, ms in big.items()}
            for t, v in _fotmob.xg_tables(names).items():
                team_adv.setdefault(t, {}).update({"pts": v["pts"], "xpts": v["xpts"], "xg": v["xg"], "xga": v["xga"],
                                                   "xgd": v["xgd"], "gf": v["gf"], "ga": v["ga"],
                                                   "verdict": v["verdict"]})
    except Exception as e:                      # extras: never fail the card
        print(f"   advanced stats unavailable: {e}")
    team_scorers = {}
    try:
        from . import espn as _espn
        if _espn.TEAM_IDS:
            team_scorers = _espn.scorers_for([(p.match.league, t) for p in preds for t in (p.match.home, p.match.away)])
    except Exception as e:                      # scorers are a nice-to-have: never fail the card
        print(f"   top scorers unavailable: {e}")

    for p in preds:
        m = p.match
        st = states[m.league]
        km = distance_km(m.home, m.away)
        matches.append({
            "league": m.league, "league_name": league_name(m.league), "date": m.date.isoformat(), "ko": kickoff(m),
            "time": m.time, "home": m.home, "away": m.away,
            "xg": [round(x, 2) for x in p.xg],
            "base_xg": [round(x, 2) for x in p.notes.get("base_xg", p.xg)],
            "probs": {k: round(v, 4) for k, v in p.probs.items()},
            "scores": [[h, a_, round(q, 4)] for h, a_, q in markets.most_likely_scores(p.matrix, 3)],
            "home_form": form_string(st.matches, m.home, m.date),
            "away_form": form_string(st.matches, m.away, m.date),
            "home_news": p.notes.get("home_news", []), "away_news": p.notes.get("away_news", []),
            **{f"{side}_{k}": v for side in ("home", "away")
               for k, v in team_notes(news.get(getattr(m, side))).items()},
            "km": round(km) if km is not None else None,
            "home_players": team_players.get(m.home), "away_players": team_players.get(m.away),
            "home_scorers": team_scorers.get(m.home), "away_scorers": team_scorers.get(m.away),
            "home_adv": team_adv.get(m.home), "away_adv": team_adv.get(m.away),
            "home_stats": team_stats.get(m.home), "away_stats": team_stats.get(m.away), "h2h": h2h_for(m),
            "home_style": _style_brief(team_style.get(m.home)), "away_style": _style_brief(team_style.get(m.away)),
            "odds": {k: p.odds[k] for k in ("H", "D", "A", "O2.5", "U2.5", "BTTS_Y") if k in p.odds} or None,
            "odds_book": p.notes.get("odds_book") if p.odds else None,
            "model_probs": p.notes.get("model_probs"), "market_probs": p.notes.get("market_probs"),
            "home_dg": dg_idx.get(m.home), "away_dg": dg_idx.get(m.away),
        })

    season_start = date(season_start_year(a.start), 7, 1)
    tiers = []
    for name, n, odds, sgp, note in TIERS:
        legs = capped(candidate_legs(preds, codes=CARD_CODES, min_leg_prob=0.55, max_leg_prob=0.90, sgp=sgp,
                                     model_weight=1.0, offsets=TOTALS_OFFSETS))
        ps = build_parlays(legs, n, mode="safe", top=3, min_fair_odds=odds,
                           max_per_league=league_spread(legs, n))
        tiers.append({"name": name, "note": note, "legs_n": n, "target": odds,
                      "options": [{"prob": round(p.prob, 4), "fair": round(p.fair_odds, 2),
                                   "legs": [leg_json(l) for l in p.legs]} for p in ps]})

    form_teams, form_tiers = form_winners(preds, states)
    winners = winners_by_league(preds, states)
    for key in ("mismatches", "league_best"):
        for r in winners[key]:
            tp, op = team_players.get(r["team"]) or {}, team_players.get(r["opponent"]) or {}
            r["stars"] = tp.get("stars", [])[:2]
            r["missed_last"] = tp.get("missed_last", [])[:2]
            r["opp_missed_last"] = op.get("missed_last", [])[:2]
            ts = team_stats.get(r["team"]) or {}
            r["shape"], r["pos"] = ts.get("shape"), (ts.get("table") or {}).get("pos")
    picks = top_picks(preds, team_players)
    for rows in picks.values():
        for r in rows:
            ts = team_stats.get(r["team"]) or {}
            r["shape"], r["pos"] = ts.get("shape"), (ts.get("table") or {}).get("pos")
            r["press"] = (team_style.get(r["team"]) or {}).get("press_pct")
            l10 = ts.get("last10") or {}
            r["last10"] = {k: l10.get(k) for k in ("w", "d", "l", "gf", "ga", "cs")} if l10 else None
    value_picks, value_tiers = value_bets(raw_preds)
    picks["value"] = value_picks
    wildcards = wildcard_accas(preds)
    doubles = double_headers(preds)
    sevens = seven_folds(preds)

    singles = sorted(capped(candidate_legs(preds, codes=CARD_CODES, min_leg_prob=0.60, max_leg_prob=0.92,
                                            model_weight=1.0, offsets=TOTALS_OFFSETS)),
                     key=lambda l: -l.prob)
    span = max([(p.match.date - a.start).days + 1 for p in preds] or [a.days]) if a.next_round else a.days
    card = {"generated": date.today().isoformat(), "window": [a.start.isoformat(), span],
            "next_round": bool(a.next_round),
            "results_added": n_results, "teams_with_news": len(news),
            "last_result": {lg: str(st.last_result) for lg, st in states.items()},
            "missing_before_window": {lg: sum(1 for m in st.matches if not m.played
                                              and season_start <= m.date < a.start)
                                      for lg, st in states.items()},
            "matches": matches, "tiers": tiers, "form_teams": form_teams, "form_tiers": form_tiers,
            "wildcards": wildcards, "double_headers": doubles, **winners, "top_picks": picks,
            "value_tiers": value_tiers, "odds_matches": n_odds, "sevens": sevens, "blended_matches": n_blended,
            "market_weight": MARKET_WEIGHT,
            "leg_thresholds": [0, 0] + [round(research_rules.leg_threshold(n), 4) for n in range(2, 31)],
            "badges": badges.for_teams({(t, m["league"]) for m in matches for t in (m["home"], m["away"])}),
            "league_marks": badges.league_marks({m["league"] for m in matches}),
            "league_names": {k: league_label(k) for k in {m["league"] for m in matches}},
            "countries": countries_json({m["league"] for m in matches}),
            "low_confidence": sorted(LOW_CONFIDENCE & {m["league"] for m in matches}),
            "top_singles": [leg_json(l) for l in singles[:15]]}
    for t in form_tiers + tiers + wildcards + doubles + winners["world_tiers"] + value_tiers:
        for o in t["options"]:
            o["check"] = research_rules.check([l["prob"] for l in o["legs"]])
    Path(a.out).write_text(json.dumps(card, indent=1, ensure_ascii=False))
    print(f"{len(matches)} matches, {n_results} results merged, news for {len(news)} teams -> {a.out}")
    print("\nIn-form teams most likely to win again:")
    for f in form_teams[:10]:
        print(f"   {f['team']} ({f['wins']}W in last 5) v {f['opponent']}: {f['prob'] * 100:.0f}%")
    print(f"\nBookmaker odds attached to {n_odds} matches; {len(value_picks)} value picks.")
    for t in value_tiers + winners["world_tiers"] + form_tiers + tiers + wildcards + doubles:
        if t["options"]:
            o = t["options"][0]
            print(f"\n{t['name']}: {o['prob'] * 100:.1f}% @ fair {o['fair']}")
            for l in o["legs"]:
                print(f"   {l['match']}: {l['pick']} ({l['prob'] * 100:.0f}%)")


if __name__ == "__main__":
    main()
