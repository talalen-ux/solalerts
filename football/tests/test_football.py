"""Offline tests: synthetic leagues, no network."""

import math
import random
from datetime import date, timedelta

import numpy as np
import pytest

from football import markets
from football.data import Match, TeamResolver, norm_name
from football.model import DixonColes
from football.parlay import MatchPrediction, build_parlays, candidate_legs


def synthetic_league(seed=0, seasons=2, strengths=None):
    rng = np.random.default_rng(seed)
    teams = [f"Team {c}" for c in "ABCDEFGHIJ"]
    strengths = strengths or {t: s for t, s in zip(teams, np.linspace(0.5, -0.5, len(teams)))}
    out, d = [], date(2024, 8, 10)
    for _ in range(seasons):
        for h in teams:
            for a in teams:
                if h == a:
                    continue
                lam = math.exp(0.15 + 0.25 + strengths[h] - strengths[a] * 0.5)
                mu = math.exp(0.15 + strengths[a] - strengths[h] * 0.5)
                out.append(Match("EPL", d, h, a, int(rng.poisson(lam)), int(rng.poisson(mu))))
                d += timedelta(days=1)
    return out, teams


def test_score_matrix_is_a_distribution():
    ms, teams = synthetic_league()
    m = DixonColes().fit(ms, date(2027, 1, 1))
    M = m.score_matrix(teams[0], teams[-1])
    assert M.shape == (11, 11)
    assert abs(M.sum() - 1) < 1e-9 and (M >= 0).all()


def test_model_recovers_team_order():
    ms, teams = synthetic_league(seasons=4)
    m = DixonColes(ridge=1.0).fit(ms, date(2030, 1, 1))
    order = [t for t, *_ in m.table()]
    assert order[0] in teams[:2] and order[-1] in teams[-2:]
    assert m.home_adv > 0.1
    p = markets.all_probs(m.score_matrix(teams[0], teams[-1]))
    assert p["H"] > 0.6 and p["A"] < 0.15


def test_fit_ignores_future_matches():
    ms, teams = synthetic_league()
    cutoff = ms[50].date
    a = DixonColes().fit(ms, cutoff)
    b = DixonColes().fit(ms[:50], cutoff)
    assert a.mu == pytest.approx(b.mu)


def test_market_identities():
    ms, teams = synthetic_league()
    M = DixonColes().fit(ms, date(2027, 1, 1)).score_matrix(teams[2], teams[5])
    p = markets.all_probs(M)
    assert p["H"] + p["D"] + p["A"] == pytest.approx(1)
    assert p["1X"] == pytest.approx(p["H"] + p["D"])
    assert p["O2.5"] + p["U2.5"] == pytest.approx(1)
    assert p["BTTS_Y"] + p["BTTS_N"] == pytest.approx(1)
    # same-game pricing: contradictory selections are impossible, nested ones collapse
    assert markets.prob(M, "H", "A") == 0
    assert markets.prob(M, "H_WTN", "H") == pytest.approx(p["H_WTN"])
    assert markets.prob(M, "H", "O2.5") <= min(p["H"], p["O2.5"])


def test_implied_probs_remove_margin():
    ip = markets.implied_probs({"H": 2.0, "D": 3.4, "A": 3.6})
    assert sum(ip[c] for c in "HDA") == pytest.approx(1)


def _preds():
    ms, teams = synthetic_league()
    model = DixonColes().fit(ms, date(2027, 1, 1))
    fixtures = [Match("EPL", date(2027, 1, 2), teams[i], teams[-1 - i]) for i in range(5)]
    return [MatchPrediction(f, model.score_matrix(f.home, f.away), model.expected_goals(f.home, f.away))
            for f in fixtures]


def test_safe_parlay_one_leg_per_match_and_price_floor():
    preds = _preds()
    legs = candidate_legs(preds, min_leg_prob=0.55, max_leg_prob=0.9)
    parlays = build_parlays(legs, 3, mode="safe", top=3, min_fair_odds=2.0)
    assert parlays
    for p in parlays:
        assert len({id(l.pred) for l in p.legs}) == 3
        assert p.fair_odds >= 2.0
        assert all(0.55 <= l.prob <= 0.9 for l in p.legs)
    assert parlays[0].prob >= parlays[-1].prob - 1e-12


def test_sgp_legs_priced_jointly():
    preds = _preds()
    legs = [l for l in candidate_legs(preds, sgp=True, min_leg_prob=0.3, max_leg_prob=0.95)
            if len(l.codes) == 2]
    assert legs
    for l in legs:
        assert l.model_prob == pytest.approx(markets.prob(l.pred.matrix, *l.codes))


def test_value_mode_requires_positive_ev():
    preds = _preds()
    for p in preds:  # generous prices on home win / double chance
        p.odds = {"H": 1.25 / p.probs["H"], "1X": 1.2 / p.probs["1X"], "O1.5": 0.9 / p.probs["O1.5"]}
    legs = candidate_legs(preds, require_odds=True, min_edge=0.02, min_leg_prob=0.3, max_leg_prob=0.99)
    assert legs and all(l.edge >= 0.02 and "O1.5" not in l.codes for l in legs)
    parlays = build_parlays(legs, 2, mode="value", min_parlay_prob=0.05)
    assert parlays and all(p.ev > 0 and p.kelly() > 0 for p in parlays)


def test_team_resolver():
    r = TeamResolver(["Manchester United FC", "Manchester City FC", "Tottenham Hotspur FC",
                      "Borussia Mönchengladbach", "Paris Saint-Germain FC"])
    assert r.resolve("Man United") == "Manchester United FC"
    assert r.resolve("Man City") == "Manchester City FC"
    assert r.resolve("Spurs") == "Tottenham Hotspur FC"
    assert r.resolve("M'gladbach") == "Borussia Mönchengladbach"
    assert r.resolve("PSG") == "Paris Saint-Germain FC"
    assert norm_name("AFC Bournemouth") == "bournemouth"


def test_team_news_adjustments():
    from football import adjust
    k = date(2026, 11, 8)
    info = {"absences": [{"player": "X", "pos": "FW", "status": "out", "importance": "key"},
                         {"player": "Y", "pos": "GK", "status": "doubtful", "importance": "key"},
                         {"player": "Z", "pos": "DF", "status": "out", "importance": "rotation"}],
            "europe_midweek": "2026-11-05 UEL"}
    att, conc, why = adjust.team_factors(info, k)
    assert att == pytest.approx(1 - 0.04 - 0.03)
    assert conc == pytest.approx(1 + 0.04 + 0.03 + 0.01 + 0.02)
    assert len(why) == 3
    many = {"absences": [{"pos": "FW", "status": "out", "importance": "key"}] * 10}
    assert adjust.team_factors(many, k)[0] == pytest.approx(0.85)   # capped
    lam, mu, _, _ = adjust.adjusted_rates(1.5, 1.0, info, None, k)
    assert lam == pytest.approx(1.5 * att) and mu == pytest.approx(1.0 * conc)


def test_form_winners_filters_and_ranks(monkeypatch):
    from football import weekend
    preds = _preds()
    ms, _ = synthetic_league()

    class St:  # minimal league state: weekend.form_winners only reads .matches
        matches = ms
    # every fixture's home team gets a WWWWW history by construction below
    fake_form = lambda matches, team, before, n=5: [{"r": "W", "score": "1-0", "opp": "X", "home": True}] * 5
    monkeypatch.setattr(weekend, "form_string", fake_form)
    rows, tiers = weekend.form_winners(preds, {"EPL": St})
    assert rows and all(r["prob"] >= weekend.FORM_MIN_PROB for r in rows)
    assert [r["prob"] for r in rows] == sorted((r["prob"] for r in rows), reverse=True)
    dbl = tiers[0]["options"][0]
    assert dbl["prob"] == pytest.approx(rows[0]["prob"] * rows[1]["prob"], rel=1e-3)
    assert all(l["code"] in ("H", "A") for t in tiers for o in t["options"] for l in o["legs"])


def test_weekly_ingest_dedupes(tmp_path, monkeypatch):
    from football import weekly, data as d
    monkeypatch.setattr(weekly, "LEDGER", tmp_path / "ledger")
    monkeypatch.setattr(d, "load_league", lambda lg, y, s=3, refresh=False: [
        Match(lg, date(2026, 9, 1), "A FC", "B FC"), Match(lg, date(2026, 9, 8), "B FC", "A FC")])
    src = tmp_path / "src"; src.mkdir()
    (src / "EPL_new_results.csv").write_text(
        "date,home,away,home_goals,away_goals,league\n2026-11-07,A FC,B FC,1,0,EPL\n"
        "2026-11-07,A FC,Nope FC,2,0,EPL\n2026-11-08,B FC,A FC,,,EPL\n")
    assert weekly.ingest(src) == {"EPL": 1}
    (src / "EPL_new_results.csv").write_text(
        "date,home,away,home_goals,away_goals,league\n2026-11-07,A FC,B FC,2,0,EPL\n")
    weekly.ingest(src)
    rows = (tmp_path / "ledger" / "EPL.csv").read_text().strip().splitlines()
    assert rows[1:] == ["2026-11-07,A FC,B FC,2,0,EPL"]


def test_next_friday():
    from football.weekly import next_friday
    assert next_friday(date(2026, 11, 22)) == date(2026, 11, 27)
    assert next_friday(date(2026, 11, 27)) == date(2026, 11, 27)


def test_espn_parse_results_fixtures_and_colours():
    from football import espn
    def ev(i, d, done, hs, as_, status="STATUS_FULL_TIME"):
        return {"id": str(i), "date": d, "status": {"type": {"name": status, "completed": done}},
                "competitions": [{"neutralSite": False, "competitors": [
                    {"homeAway": "home", "score": hs, "team": {"displayName": "Al Nassr", "abbreviation": "NSR",
                                                               "color": "f7f316", "alternateColor": "1c31ce"}},
                    {"homeAway": "away", "score": as_, "team": {"displayName": "Al Hilal", "abbreviation": "HIL"}}]}]}
    ms = espn._parse("SAUDI", {"events": [ev(1, "2026-11-20T17:00Z", True, "2", "1"),
                                          ev(2, "2026-11-28T17:00Z", False, "0", "0", "STATUS_SCHEDULED"),
                                          ev(3, "2026-11-29T17:00Z", False, "0", "0", "STATUS_POSTPONED")]})
    assert len(ms) == 2
    assert ms[0].played and (ms[0].home_goals, ms[0].away_goals) == (2, 1)
    assert not ms[1].played and ms[1].date == date(2026, 11, 28)
    assert espn.TEAM_META["Al Nassr"] == ("NSR", "#f7f316", "#1c31ce")
    assert espn.TEAM_META["Al Hilal"][1] == "#8e8e93"   # no colour in feed -> neutral


def test_badge_clashes_within_league_get_initials():
    from football import badges, espn
    espn.TEAM_META.update({"Dundee": ("DUN", "#000040", "#ffffff"), "Dundee United": ("DUN", "#ff621a", "#009f00")})
    b = badges.for_teams({("Dundee", "SCOTLAND"), ("Dundee United", "SCOTLAND")})
    assert b["Dundee"][0] != b["Dundee United"][0]


def test_wildcards_take_best_leg_per_match():
    import math as _m
    from football import weekend
    ms, teams = synthetic_league(seasons=3)
    model = DixonColes().fit(ms, date(2028, 1, 1))
    fx = [Match("EPL", date(2028, 1, 2) + timedelta(days=i % 3), teams[i % 10], teams[(i * 3 + 1) % 10])
          for i in range(30) if teams[i % 10] != teams[(i * 3 + 1) % 10]]
    preds = [MatchPrediction(f, model.score_matrix(f.home, f.away), model.expected_goals(f.home, f.away)) for f in fx]
    w = weekend.wildcard_accas(preds, sizes=(5, 10))
    assert [x["legs_n"] for x in w] == [5, 10]
    top = w[0]["options"][0]
    assert len({l["match"] + l["date"] for l in top["legs"]}) == 5          # one leg per match
    assert top["prob"] == pytest.approx(_m.prod(l["prob"] for l in top["legs"]), rel=1e-3)
    assert w[0]["options"][1]["prob"] <= top["prob"] + 1e-9               # alternatives are weaker
    assert w[1]["expected_return"] == pytest.approx(1.05 ** -10 - 1, abs=1e-3)
    assert all(l["prob"] <= weekend.WILDCARD_MAX_LEG for l in top["legs"])


def test_double_headers_same_team_two_matches():
    from football import weekend
    ms, teams = synthetic_league(seasons=3)
    model = DixonColes().fit(ms, date(2028, 1, 1))
    fx = [Match("EPL", date(2028, 1, 2), teams[0], teams[9]), Match("EPL", date(2028, 1, 5), teams[8], teams[0]),
          Match("EPL", date(2028, 1, 2), teams[1], teams[7]), Match("EPL", date(2028, 1, 6), teams[1], teams[6])]
    preds = [MatchPrediction(f, model.score_matrix(f.home, f.away), model.expected_goals(f.home, f.away)) for f in fx]
    dh = weekend.double_headers(preds)
    first = dh[0]["options"][0]
    assert dh[0]["team"] in (teams[0], teams[1]) and len(first["legs"]) == 2
    assert first["legs"][0]["match"] != first["legs"][1]["match"]
    assert first["prob"] == pytest.approx(first["legs"][0]["prob"] * first["legs"][1]["prob"], rel=1e-3)
    assert dh[-1]["legs_n"] == 4


def test_whelan_leg_thresholds_match_published_table():
    from football import research_rules as rr
    table = {2: .335, 3: .526, 4: .634, 5: .703, 6: .750, 7: .784, 8: .811, 9: .831, 10: .848}  # sigma=1, e=0.01
    for n, p in table.items():
        assert rr.leg_threshold(n) == pytest.approx(p, abs=0.004)
    assert rr.max_legs(0.30) == 1 and rr.max_legs(0.45) == 2 and rr.max_legs(0.72) == 5
    c = rr.check([0.5] * 4)
    assert c["near_miss"] == pytest.approx(4 / 16) and not c["within_rule"]


def test_winners_by_league_one_pick_per_league_and_spread():
    from football import weekend
    from football.parlay import Leg
    ms, teams = synthetic_league(seasons=3)
    model = DixonColes().fit(ms, date(2028, 1, 1))

    class St:
        matches = ms
    preds, states = [], {}
    for i, lg in enumerate(["EPL", "LALIGA", "SERIEA", "SAUDI"]):
        states[lg] = St
        for h, a in ((teams[0], teams[9 - i]), (teams[1 + i], teams[8])):
            f = Match(lg, date(2028, 1, 2), h, a)
            preds.append(MatchPrediction(f, model.score_matrix(h, a), model.expected_goals(h, a)))
    w = weekend.winners_by_league(preds, states)
    assert len(w["league_best"]) == 4 and len({r["league"] for r in w["league_best"]}) == 4
    probs = [r["prob"] for r in w["mismatches"]]
    assert probs == sorted(probs, reverse=True)
    assert all(r["prob"] > r["loser_prob"] for r in w["mismatches"])
    treble = next(t for t in w["world_tiers"] if t["name"] == "World treble")["options"][0]
    assert len({l["league"] for l in treble["legs"]}) == 3 and all(l["code"] in "HA" for l in treble["legs"])
    # the generic builder honours the league spread too
    legs = [Leg(p, ("H",), p.probs["H"], p.probs["H"]) for p in preds]
    for par in build_parlays(legs, 3, max_per_league=1):
        assert len({l.pred.match.league for l in par.legs}) == 3


def test_player_grades():
    from football import players
    def row(i, name, pos, start, g=0, a=0, sh=0, played=True):
        return {"id": str(i), "name": name, "pos": pos, "start": start, "played": played, "totalGoals": g,
                "goalAssists": a, "totalShots": sh, "shotsOnTarget": 0, "yellowCards": 0, "redCards": 0, "ownGoals": 0}
    logs = []
    for k in range(8):
        rows = [row(1, "Striker", "F", True, g=1, sh=3), row(2, "Keeper", "G", True),
                row(3, "Sub", "M", False, played=k < 1), row(4, "Winger", "LW", True, sh=2)]
        if k < 7:
            rows.append(row(5, "Captain", "CD", True))          # absent from the last squad
        logs.append((None, rows))
    p = players.profile(logs)
    tier = {x["name"]: x["tier"] for x in p["players"]}
    assert tier == {"Striker": "star", "Keeper": "regular", "Winger": "regular", "Captain": "regular", "Sub": "fringe"}
    assert [x["name"] for x in p["hot"]] == ["Striker"]
    assert [x["name"] for x in p["cold"]] == ["Winger"]
    assert [x["name"] for x in p["missed_last"]] == ["Captain"]
    assert p["star_goal_share"] == 1.0
    assert players.profile(logs[:2])["players"] == []


def test_top_picks_are_70_plus_sorted_and_limited():
    from football import weekend
    ms, teams = synthetic_league(seasons=3)
    model = DixonColes(ridge=1.0).fit(ms, date(2028, 1, 1))
    fx = [Match("EPL", date(2028, 1, 2) + timedelta(days=i), teams[i % 3], teams[9 - (i % 4)]) for i in range(40)]
    preds = [MatchPrediction(f, model.score_matrix(f.home, f.away), model.expected_goals(f.home, f.away)) for f in fx]
    t = weekend.top_picks(preds, {})
    for key, codes in (("wins", "HA"), ("safe", ("1X", "X2"))):
        rows = t[key]
        assert len(rows) <= weekend.PICK_LIMIT
        assert all(r["prob"] >= weekend.PICK_MIN_PROB and r["code"] in codes for r in rows)
        assert [r["prob"] for r in rows] == sorted((r["prob"] for r in rows), reverse=True)
        assert len({r["id"] for r in rows}) == len(rows)
    assert t["wins"] and all(r["prob"] <= weekend.WILDCARD_MAX_LEG for r in t["safe"])


def test_teamstats_table_last10_h2h_shape():
    from football import teamstats
    def mk(d, h, a, hg, ag, season=2026):
        return Match("EPL", d, h, a, hg, ag, extra={"season": season})
    ms = [mk(date(2026, 8, 1) + timedelta(days=7 * i), "A", "B" if i % 2 else "C", 2, 0) for i in range(10)]
    ms += [mk(date(2025, 9, 1), "B", "A", 1, 1, season=2025), mk(date(2026, 8, 3), "B", "C", 0, 0)]
    t = teamstats.table(ms, 2026, date(2027, 1, 1))
    assert t["A"]["pos"] == 1 and t["A"]["pts"] == 30 and t["A"]["gd"] == 20 and t["A"]["of"] == 3
    idx = teamstats.index_by_team(ms)
    l10 = teamstats.last_n(idx["A"], "A", date(2027, 1, 1))
    assert (l10["w"], l10["gf"], l10["ga"], l10["cs"], l10["trend"]) == (10, 20, 0, 10, "steady")
    assert teamstats.shape(l10) == "solid"
    assert teamstats.shape({"played": 10, "cs": 1, "gd": 5}) == "shaky" and teamstats.shape({"played": 10, "cs": 3, "gd": 2}) is None
    h = teamstats.head_to_head(idx["A"], "A", "B", date(2027, 1, 1), 2026)
    assert len(h["this_season"]) == 5 and len(h["last_season"]) == 1 and (h["home_w"], h["draws"], h["away_w"]) == (5, 1, 0)


def test_style_indices_and_offsets():
    from football import style
    stats = {"A": {"totalPasses": 500, "totalTackles": 20, "interceptions": 10, "foulsCommitted": 10, "totalShots": 15},
             "B": {"totalPasses": 300, "totalTackles": 10, "interceptions": 5, "foulsCommitted": 5, "totalShots": 5}}
    a, b = style.match_style(stats, "A", "B"), style.match_style(stats, "B", "A")
    assert a["ppda"] == pytest.approx(300 / 40) and b["ppda"] == pytest.approx(500 / 20) and a["pace"] == 20
    assert style.match_style(stats, "A", "C") is None and style.team_style([a] * 4) is None
    grp = style.percentiles({t: {"ppda": p, "pace": q} for t, p, q in (("W", 6, 30), ("X", 9, 26), ("Y", 12, 22), ("Z", 15, 18))})
    assert grp["W"]["press_pct"] == 100 and grp["Z"]["press_pct"] == 0 and grp["W"]["pace_pct"] == 100
    assert grp["W"]["quadrant"] == "High pace · high press" and grp["Z"]["quadrant"] == "Low pace · low press"
    preds = _preds()
    base = {l.code: l.prob for l in candidate_legs(preds[:1], codes=["U3.5", "O1.5"], min_leg_prob=0, max_leg_prob=1)}
    adj = {l.code: l.prob for l in candidate_legs(preds[:1], codes=["U3.5", "O1.5"], min_leg_prob=0, max_leg_prob=1,
                                                  offsets={"U3.5": -0.03})}
    assert adj["U3.5"] == pytest.approx(base["U3.5"] - 0.03) and adj["O1.5"] == pytest.approx(base["O1.5"])


def test_datagaffer_odds_attach_and_value(monkeypatch):
    from football import datagaffer, weekend
    preds = _preds()
    for p in preds:
        p.match.league = "EPL"
    p0 = preds[0]
    feed = [{"league_id": 39, "league": {"id": 39}, "date": p0.match.date.isoformat() + "T15:00:00+00:00",
             "home": {"name": p0.match.home}, "away": {"name": p0.match.away},
             "book_odds": {"home_win": round(1.12 / p0.probs["H"], 2), "draw": round(0.95 / p0.probs["D"], 2),
                           "away_win": round(0.95 / p0.probs["A"], 2),
                           "over_2_5": 1.9, "under_2_5": 1.9, "fh_draw": 2.2, "home_o1_5": 0}},
            {"league_id": 9999, "date": "2028-01-01T00:00:00+00:00", "home": {"name": "X"}, "away": {"name": "Y"},
             "book_odds": {"home_win": 2.0}}]
    monkeypatch.setattr(datagaffer, "_get", lambda name: feed if name == "fixtures.json" else [])
    fx = datagaffer.fixtures()
    assert len(fx) == 1 and set(fx[0]["odds"]) == {"H", "D", "A", "O2.5", "U2.5"}     # unknown keys and zero prices dropped
    assert datagaffer.attach_odds(preds) == 1 and p0.odds["D"] > 1
    rows, tiers = weekend.value_bets(preds)
    assert rows and all(weekend.VALUE_MIN_EDGE <= r["edge"] <= weekend.VALUE_MAX_EDGE for r in rows)
    assert rows[0]["code"] == "H" and rows[0]["model_prob"] > rows[0]["prob"]      # blended toward the market
    assert len({r["match_id"] for r in rows}) == len(rows) and tiers == []          # one match with odds: no slip


def test_datagaffer_survives_missing_feed(monkeypatch):
    from football import datagaffer
    monkeypatch.setattr(datagaffer, "_get", lambda name: None)
    assert datagaffer.fixtures() == [] and datagaffer.attach_odds(_preds()) == 0
    assert datagaffer.team_indices({"EPL": {"Team A"}}) == {}


def test_next_round_stops_when_a_team_plays_again_or_after_a_gap():
    from datetime import date
    from football import engine
    from football.data import Match
    def mk(d, h, a):
        return Match(league="EPL", date=date(2026, 12, d), time="15:00", home=h, away=a, home_goals=None, away_goals=None)
    fx = [mk(26, "A", "B"), mk(27, "C", "D"), mk(29, "A", "C"), mk(30, "B", "D")]
    assert [(m.home, m.away) for m in engine.next_round(fx)] == [("A", "B"), ("C", "D")]
    gap = [mk(20, "A", "B"), mk(26, "C", "D")]
    assert len(engine.next_round(gap)) == 1


def test_espn_odds_are_converted_to_decimal_and_null_entries_skipped():
    from football import espn
    comp = {"odds": [None, {"provider": {"name": "DraftKings"}, "overUnder": 2.5,
            "moneyline": {"home": {"close": {"odds": "+120"}}, "draw": {"open": {"odds": "+250"}}, "away": {"close": {"odds": "-150"}}},
            "total": {"over": {"close": {"odds": "EVEN"}}, "under": {"close": {"odds": "-110"}}}}]}
    odds, book = espn._odds(comp)
    assert book == "DraftKings"
    assert odds == {"H": 2.2, "D": 3.5, "A": 1.667, "O2.5": 2.0, "U2.5": 1.909}
    assert espn._odds({}) == ({}, None)


def test_market_blend_moves_result_chances_toward_the_bookmaker():
    import numpy as np
    from football import markets, weekend
    from football.data import Match
    from football.parlay import MatchPrediction
    from datetime import date
    lam, mu = 1.2, 1.4
    from math import exp, factorial
    n = markets.SELECTIONS[0].mask.shape[0]
    mx = np.array([[exp(-lam) * lam**i / factorial(i) * exp(-mu) * mu**j / factorial(j) for j in range(n)] for i in range(n)])
    mx /= mx.sum()
    p = MatchPrediction(Match("EPL", date(2026, 12, 26), "Hull City", "Liverpool"), mx, (lam, mu))
    before = dict(p.probs)
    p.odds = {"H": 5.75, "D": 4.6, "A": 1.526}
    assert weekend.blend_with_market([p]) == 1
    imp = markets.implied_probs(p.odds)
    for k in "HDA":
        want = (1 - weekend.MARKET_WEIGHT) * before[k] + weekend.MARKET_WEIGHT * imp[k]
        assert abs(p.probs[k] - want) < 1e-9
    assert abs(p.matrix.sum() - 1) < 1e-9 and p.notes["model_probs"]["A"] == round(before["A"], 4)
    both = MatchPrediction(Match("EPL", date(2026, 12, 26), "C", "D"), mx.copy(), (lam, mu))
    b0 = dict(both.probs)
    both.odds = {"H": 2.5, "D": 3.4, "A": 2.9, "O2.5": 1.7, "U2.5": 2.2}
    weekend.blend_with_market([both])
    imp = markets.implied_probs(both.odds)
    for k in ("H", "D", "A", "O2.5", "U2.5"):       # both markets hold at once
        assert abs(both.probs[k] - ((1 - weekend.MARKET_WEIGHT) * b0[k] + weekend.MARKET_WEIGHT * imp[k])) < 1e-3
    unpriced = MatchPrediction(Match("EPL", date(2026, 12, 26), "A", "B"), mx.copy(), (lam, mu))
    assert weekend.blend_with_market([unpriced]) == 0


def test_record_scores_picks_and_slips_and_files_finished_cards():
    from datetime import date
    from football import record
    leg = lambda h, a, c, **k: {"l": "EPL", "d": "2026-12-01", "h": h, "a": a, "c": c, "t": f"{h} {c}", "p": 0.7, **k}
    snap = {"start": "2026-12-01", "days": 7,
            "picks": [{**leg("A", "B", "H", o=1.5), "k": "win"}, {**leg("C", "D", "A"), "k": "win"},
                      {**leg("E", "F", "O2.5", o=2.0), "k": "value"}],
            "slips": [{"n": "Double", "g": "tiers", "p": 0.5, "f": 2.0, "o": 3.0, "legs": [leg("A", "B", "H"), leg("E", "F", "O2.5")]},
                      {"n": "Lost", "g": "tiers", "p": 0.5, "f": 2.0, "legs": [leg("C", "D", "A"), leg("G", "H", "H")]}]}
    idx = {("EPL", "A", "B", "2026-12-01"): (2, 0), ("EPL", "C", "D", "2026-12-02"): (1, 0), ("EPL", "E", "F", "2026-12-01"): (2, 1)}
    state, rec = record.settle({"settled": [], "open": [snap], "last": None}, idx, date(2026, 12, 10))
    t = rec["total"]
    assert (t["win"]["n"], t["win"]["w"], t["win"]["priced"], t["win"]["pl"]) == (2, 1, 1, 0.5)
    assert (t["value"]["w"], t["value"]["pl"]) == (1, 1.0)
    assert (t["slips"]["n"], t["slips"]["w"], t["slips"]["pl"]) == (2, 1, 2.0)      # second slip lost on C v D
    assert state["open"] == [] and len(state["settled"]) == 1 and len(rec["last"]["picks"]) == 3
    assert record.settle({"settled": [], "open": [snap], "last": None}, {}, date(2026, 12, 1))[1]["cards"] == []
