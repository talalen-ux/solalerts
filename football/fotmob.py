"""FotMob league tables with expected goals and expected points (five big leagues).

The league table page embeds the data its xG tab shows: per team, points, expected points,
expected goals for and against. One page per league, cached for six hours. Optional: if the site
is unreachable or its page changes, `xg_tables` returns what it could read (possibly nothing).
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

import requests

from .data import TeamResolver

CACHE = Path(os.environ.get("FOOTBALL_CACHE", Path(__file__).parent / ".cache")) / "fotmob"
TTL = 6 * 3600
URL = "https://www.fotmob.com/en-GB/leagues/{id}/table?filter=xg"
LEAGUE_IDS = {"EPL": 47, "LALIGA": 87, "SERIEA": 55, "BUNDESLIGA": 54, "LIGUE1": 53}
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36"

HOT_PER_GAME, HOT_MIN = 0.30, 4.0     # points above/below expected, per game and in total, to call it


def parse(html: str) -> list[dict]:
    m = re.search(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', html, re.S)
    if not m:
        return []
    tables = json.loads(m.group(1))["props"]["pageProps"]["table"]
    rows = (tables[0].get("data") or {}).get("table", {}).get("xg") or []
    out = []
    for r in rows:
        try:
            gf, ga = (int(x) for x in str(r["scoresStr"]).split("-"))
            out.append({"name": r["name"], "played": int(r["played"]), "pts": int(r["pts"]),
                        "xpts": round(float(r["xPoints"]), 1), "gf": gf, "ga": ga,
                        "xg": round(float(r["xg"]), 1), "xga": round(float(r["xgConceded"]), 1)})
        except (KeyError, TypeError, ValueError):
            continue
    return out


def _rows(key: str) -> list[dict]:
    path = CACHE / f"{key}.json"
    if path.exists() and time.time() - path.stat().st_mtime < TTL:
        return json.loads(path.read_text())
    try:
        r = requests.get(URL.format(id=LEAGUE_IDS[key]), timeout=40, headers={"User-Agent": UA})
        rows = parse(r.text) if r.status_code == 200 else []
    except (requests.RequestException, ValueError, KeyError, IndexError, TypeError):
        rows = []
    if rows:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(rows, ensure_ascii=False))
        return rows
    return json.loads(path.read_text()) if path.exists() else []


def verdict(row: dict) -> str:
    """'hot' = results ahead of chances (regression candidate), 'cold' = behind them, 'fair' = in line."""
    d = row["pts"] - row["xpts"]
    if row["played"] and abs(d) >= HOT_MIN and abs(d) / row["played"] >= HOT_PER_GAME:
        return "hot" if d > 0 else "cold"
    return "fair"


def xg_tables(names_by_league: dict) -> dict:
    """{our team name: row with 'verdict'} for the leagues FotMob covers here."""
    out = {}
    for key, names in names_by_league.items():
        if key not in LEAGUE_IDS or not names:
            continue
        res = TeamResolver(names)
        for row in _rows(key):
            ours = res.resolve(row["name"])
            if ours:
                out[ours] = {**{k: v for k, v in row.items() if k != "name"}, "verdict": verdict(row),
                             "xgd": round(row["xg"] - row["xga"], 1)}
        time.sleep(1)
    return out
