"""Glue: load leagues, fit one model per league, predict a fixture window, attach odds."""

from __future__ import annotations

import csv
from dataclasses import dataclass
from datetime import date, timedelta

from . import data
from .leagues import LEAGUES, season_start_year
from .markets import BY_CODE
from .model import DixonColes, DEFAULT_RIDGE, DEFAULT_XI
from .parlay import MatchPrediction


@dataclass
class LeagueState:
    league: str
    matches: list[data.Match]
    model: DixonColes
    last_result: date | None


def load_and_fit(leagues: list[str], as_of: date, seasons: int = 3, refresh: bool = False,
                 results_csv: str | None = None, xi: float = DEFAULT_XI,
                 ridge: float = DEFAULT_RIDGE, source: str = "openfootball") -> dict[str, LeagueState]:
    """source "espn" covers every league in espn.LEAGUES with live results; "openfootball"
    covers the original seven (its feed stopped on 20 Sept 2026, hence results_csv)."""
    states = {}
    if source == "espn":
        from . import espn
        all_matches = espn.load_many(leagues, as_of + timedelta(days=45), months_back=12 * seasons)
    else:
        start = season_start_year(as_of)
        all_matches = {lg: data.load_league(lg, start, seasons, refresh) for lg in leagues}
    if results_csv:
        for lg in leagues:
            data.merge_results_csv(all_matches[lg], results_csv)
    cups = []
    if source == "espn":
        from . import espn
        cups = [k for k in leagues if k in espn.CUPS]
        leagues = [k for k in leagues if k not in espn.CUPS]
    for lg in leagues:
        ms = all_matches[lg]
        model = DixonColes(xi=xi, ridge=ridge).fit(ms, as_of, lg)
        states[lg] = LeagueState(lg, ms, model, data.latest_result_date(
            [m for m in ms if m.date < as_of]))
    if cups:
        states.update(_fit_cups(cups, all_matches, as_of, leagues))
    return states


def _fit_cups(cups, all_matches, as_of, leagues):
    """One cross-league model for the continental cups (see globalmodel.py)."""
    from .globalmodel import GlobalModel
    domestic = {k: all_matches[k] for k in leagues}
    cup_ms = [m for k in cups for m in all_matches[k]]
    everything = [m for ms in all_matches.values() for m in ms]
    g = GlobalModel().fit(everything, GlobalModel.assign_leagues(domestic, cup_ms, as_of), as_of)
    out = {}
    for k in cups:
        ms = all_matches[k]
        last = data.latest_result_date([m for m in ms if m.date < as_of])
        # matches = everything, so a cup team's "last 5" spans league and cup games
        out[k] = LeagueState(k, everything, g, last)
        out[k].fixtures = ms
    return out


def upcoming(state: LeagueState, start: date, days: int) -> list[data.Match]:
    end = start + timedelta(days=days)
    pool = getattr(state, "fixtures", None) or state.matches
    return sorted((m for m in pool if not m.played and start <= m.date < end and m.league == state.league),
                  key=lambda m: (m.date, m.time))


def next_round(fixtures: list[data.Match], max_gap_days: int = 2) -> list[data.Match]:
    """The league's next round only: fixtures in kick-off order until a team would play a second
    time or there is a gap of more than `max_gap_days` between match days."""
    out, seen, last = [], set(), None
    for m in sorted(fixtures, key=lambda m: (m.date, m.time)):
        if m.home in seen or m.away in seen:
            break
        if last is not None and (m.date - last).days > max_gap_days:
            break
        out.append(m)
        seen.update((m.home, m.away))
        last = m.date
    return out


def predict(state: LeagueState, fixtures: list[data.Match], news: dict | None = None) -> list[MatchPrediction]:
    """Predictions; with `news` (see adjust.py) expected goals are adjusted for team news."""
    from . import adjust
    out = []
    for m in fixtures:
        lam, mu = state.model.expected_goals(m.home, m.away, m.extra.get("neutral", False))
        notes = {}
        if news:
            base = (lam, mu)
            lam, mu, hw, aw = adjust.adjusted_rates(lam, mu, news.get(m.home), news.get(m.away), m.date)
            notes = {"base_xg": base, "home_news": hw, "away_news": aw}
        p = MatchPrediction(m, state.model.matrix_from_rates(lam, mu), (lam, mu))
        p.notes = notes
        out.append(p)
    return out


def attach_odds(preds: list[MatchPrediction], path: str) -> tuple[int, list[str]]:
    """Read odds CSV: home,away,selection,odds[,league,date]. Returns (rows used, problems).

    `selection` is a code from markets.BY_CODE (H, D, A, O2.5, BTTS_Y, ...) or a same-game
    combo joined with '+', e.g. 'H+O1.5'.
    """
    resolver = data.TeamResolver({t for p in preds for t in (p.match.home, p.match.away)})
    by_teams = {(p.match.home, p.match.away): p for p in preds}
    used, problems = 0, []
    with open(path, newline="", encoding="utf-8-sig") as fh:
        for i, row in enumerate(csv.DictReader(fh), start=2):
            home, away = resolver.resolve(row["home"]), resolver.resolve(row["away"])
            p = by_teams.get((home, away))
            sel = row["selection"].strip().upper().replace("BTTS_YES", "BTTS_Y").replace("BTTS_NO", "BTTS_N")
            sel = "+".join(c.strip() for c in sel.split("+"))
            if p is None:
                problems.append(f"line {i}: no fixture in window for {row['home']} v {row['away']}")
                continue
            if not all(c in BY_CODE for c in sel.split("+")):
                problems.append(f"line {i}: unknown selection {row['selection']!r}")
                continue
            try:
                odds = float(row["odds"])
            except ValueError:
                problems.append(f"line {i}: bad odds {row['odds']!r}")
                continue
            if odds <= 1:
                problems.append(f"line {i}: odds must be decimal > 1")
                continue
            p.odds[sel] = odds
            used += 1
    return used, problems


def resolve_leagues(arg: str) -> list[str]:
    if arg.upper() == "ALL":
        return list(LEAGUES)
    from .leagues import resolve
    return [resolve(x) for x in arg.split(",")]
