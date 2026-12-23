"""DataGaffer public data files: bookmaker odds for the next three days and team indices.

The site (datagaffer.com) serves the JSON its own pages read:
  fixtures.json, fixtures_tomorrow.json, fixtures_day_after_tomorrow.json
      one row per match with `book_odds` (decimal prices for about 35 markets)
  dg_ratings.json
      about 450 teams with PPDA, pace, expected goals for/against per game and "luck"

Everything here is optional: if the site is unreachable or its format changes, the functions
return empty results and the card is built without odds.
"""

from __future__ import annotations

import json
import os
import time
from datetime import date, datetime, timedelta
from pathlib import Path

import requests

from .data import TeamResolver

BASE = "https://www.datagaffer.com/"
CACHE = Path(os.environ.get("FOOTBALL_CACHE", Path(__file__).parent / ".cache")) / "datagaffer"
TTL = 3 * 3600
FIXTURE_FILES = ("fixtures.json", "fixtures_tomorrow.json", "fixtures_day_after_tomorrow.json")

# API-Football league ids used by the site -> league keys used here
LEAGUE_IDS = {39: "EPL", 140: "LALIGA", 135: "SERIEA", 78: "BUNDESLIGA", 61: "LIGUE1", 88: "EREDIVISIE",
              94: "PRIMEIRA", 144: "BELGIUM", 203: "TURKEY", 307: "SAUDI", 40: "CHAMPIONSHIP", 79: "BUNDESLIGA2",
              141: "LALIGA2", 253: "MLS", 262: "LIGAMX", 71: "BRAZIL", 103: "NORWAY", 113: "SWEDEN",
              119: "DENMARK", 218: "AUSTRIA", 179: "SCOTLAND", 235: "RUSSIA", 197: "GREECE", 136: "SERIEB",
              62: "LIGUE2", 41: "LEAGUEONE", 42: "LEAGUETWO", 128: "ARGENTINA", 98: "JAPAN", 265: "CHILE",
              288: "SOUTHAFRICA", 2: "UCL", 3: "UEL", 848: "UECL", 17: "ACLE", 13: "LIBERTADORES",
              11: "SUDAMERICANA"}

ODDS_KEYS = {"home_win": "H", "draw": "D", "away_win": "A", "btts_yes": "BTTS_Y", "btts_no": "BTTS_N",
             "dc_home_draw": "1X", "dc_draw_away": "X2", "dc_home_away": "12"}
for _n in ("1_5", "2_5", "3_5", "4_5"):
    ODDS_KEYS[f"over_{_n}"] = "O" + _n.replace("_", ".")
    ODDS_KEYS[f"under_{_n}"] = "U" + _n.replace("_", ".")
for _n in ("0_5", "1_5", "2_5"):
    for _side, _c in (("home", "H"), ("away", "A")):
        ODDS_KEYS[f"{_side}_o{_n}"] = f"{_c}O" + _n.replace("_", ".")
        ODDS_KEYS[f"{_side}_u{_n}"] = f"{_c}U" + _n.replace("_", ".")


def _get(name: str):
    path = CACHE / name
    if path.exists() and time.time() - path.stat().st_mtime < TTL:
        return json.loads(path.read_text())
    try:
        r = requests.get(BASE + name, timeout=30, headers={"User-Agent": "Mozilla/5.0 (football-card)"})
        r.raise_for_status()
        data = r.json()
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data))
        return data
    except (requests.RequestException, ValueError):
        return json.loads(path.read_text()) if path.exists() else None


def fixtures() -> list[dict]:
    """[{league, date, home, away, odds: {selection code: decimal odds}}] for the next three days."""
    out = []
    for name in FIXTURE_FILES:
        for f in _get(name) or []:
            try:
                key = LEAGUE_IDS.get(f.get("league_id") or f["league"]["id"])
                when = datetime.fromisoformat(f["date"])
                odds = {}
                for k, v in (f.get("book_odds") or {}).items():
                    if k in ODDS_KEYS and v:
                        v = float(v)
                        if v > 1.0:
                            odds[ODDS_KEYS[k]] = v
                if key and odds:
                    out.append({"league": key, "date": when.date(), "home": f["home"]["name"],
                                "away": f["away"]["name"], "odds": odds})
            except (KeyError, TypeError, ValueError):
                continue
    return out


def attach_odds(preds) -> int:
    """Set .odds on the predictions that match a DataGaffer fixture. Returns how many matched."""
    n = 0
    by_league = {}
    for p in preds:
        by_league.setdefault(p.match.league, []).append(p)
    for f in fixtures():
        cands = [p for p in by_league.get(f["league"], []) if abs((p.match.date - f["date"]).days) <= 1]
        if not cands:
            continue
        res = TeamResolver({t for p in cands for t in (p.match.home, p.match.away)})
        h, a = res.resolve(f["home"]), res.resolve(f["away"])
        for p in cands:
            if p.match.home == h and p.match.away == a:
                # ESPN's book prices (if any) stay for markets this feed lacks; this feed's prices,
                # which cover more markets, win where both quote one
                p.odds = {**(p.odds or {}), **f["odds"]}
                p.notes["odds_book"] = "+".join(x for x in (p.notes.get("odds_book"), "DataGaffer") if x)
                n += 1
                break
    return n


def team_indices(teams_by_league: dict[str, set]) -> dict[str, dict]:
    """{our team name: {ppda, ppda_index, pace_index, xgf, xga, luck}} for teams the site rates."""
    rows = _get("dg_ratings.json") or []
    by_league = {}
    for r in rows:
        key = LEAGUE_IDS.get(r.get("league_id"))
        if key:
            by_league.setdefault(key, []).append(r)
    out = {}
    for key, ours in teams_by_league.items():
        if key not in by_league or not ours:
            continue
        res = TeamResolver(ours)
        for r in by_league[key]:
            name = res.resolve(r.get("team", ""))
            if name and name not in out:
                try:
                    out[name] = {"ppda": round(float(r["ppda"]), 2), "press": round(float(r["ppda_index"])),
                                 "pace": round(float(r["pace_index"])), "xgf": round(float(r["xgf_per"]), 2),
                                 "xga": round(float(r["xga_per"]), 2), "gf": round(float(r["gf_per"]), 2),
                                 "ga": round(float(r["ga_per"]), 2), "luck": round(float(r["luck_per"]), 2)}
                except (KeyError, TypeError, ValueError):
                    continue
    return out
