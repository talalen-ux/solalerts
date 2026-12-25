"""Shot-based team numbers worked out from ESPN's play-by-play: non-penalty expected goals,
clear chances and attacking share.

ESPN's match summary lists every shot with its pitch position, whether it was a header, a direct
free kick or a penalty, and whether it was scored. Each non-penalty shot is given a scoring chance
from where it was taken (a logistic model fitted on these same shots, see `fit`), and those are
added up per team. This is an estimate built from shot location only: it is not Opta/StatsBomb xG,
which also knows about defenders, the goalkeeper and the type of pass.

Not available from this feed, so not produced here: expected threat (xT), progressive passes and
carries, and true field tilt (share of final-third passes) all need pass-by-pass data.
"""

from __future__ import annotations

import json
import math
import os
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

from . import espn

CACHE = Path(os.environ.get("FOOTBALL_CACHE", Path(__file__).parent / ".cache")) / "espn" / "shots"
URL = "https://site.api.espn.com/apis/site/v2/sports/soccer/{code}/summary?event={eid}"
LEAGUES = ("EPL", "LALIGA", "SERIEA", "BUNDESLIGA", "LIGUE1")
WINDOW = 10                # league matches per team (rolling)
CLEAR_CHANCE = 0.30        # a shot at least this likely to go in counts as a clear chance

# Fitted by `fit` on non-penalty shots from the five leagues (see WEEKLY.md for the sample).
COEF = {"const": -4.5288, "dist": 0.0286, "angle": 3.5422, "head": -0.7425, "fk": 1.2912}


def _code(key):
    return (espn.LEAGUES.get(key) or espn.CUPS.get(key))[0]


def _compact(payload: dict) -> dict:
    teams = {}
    for x in payload.get("commentary") or []:
        p = x.get("play") or {}
        kind = (p.get("type") or {}).get("text") or ""
        team = (p.get("team") or {}).get("displayName")
        if not team:
            continue
        t = teams.setdefault(team, {"shots": [], "corners": 0, "reds": 0})
        if kind in ("Red Card", "Second Yellow Card") or "red card" in kind.lower():
            t["reds"] += 1
            continue
        if kind == "Corner Awarded":
            t["corners"] += 1
            continue
        text = p.get("text") or ""
        if "Own Goal" in kind or not ("Shot" in kind or kind.startswith("Goal") or kind.startswith("Penalty")):
            continue
        if p.get("fieldPositionX") is None:
            continue
        pen = kind.startswith("Penalty") or "penalty" in text.lower().split("(")[0] or "converts the penalty" in text
        px, py = float(p["fieldPositionX"]), float(p.get("fieldPositionY") or 0)
        if px <= 1.0001:                 # some matches give positions as 0-1 fractions, others 0-100
            px, py = px * 100, py * 100
        if px <= 0:
            continue
        t["shots"].append([round(px, 1), round(py, 1),
                           int("header" in text.lower()), int(bool(pen)),
                           int(kind.startswith("Goal") or kind == "Penalty - Scored"),
                           int("free kick" in text.lower() and "Free-kick" in kind or "from a free kick" in text.lower()
                               or "direct free kick" in text.lower())])
    return {"_v": 2, **teams}


def events(key: str, event_id: str) -> dict | None:
    """{team: {"shots": [[x, y, header, penalty, goal, free kick]], "corners": n}} for one match."""
    path = CACHE / _code(key) / f"{event_id}.json"
    if path.exists():
        cached = json.loads(path.read_text())
        if cached.get("_v") == 2:
            return cached
    for attempt in range(3):
        try:
            r = requests.get(URL.format(code=_code(key), eid=event_id), timeout=40)
            if r.status_code == 200:
                data = _compact(r.json())
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(json.dumps(data, ensure_ascii=False))
                return data
        except (requests.RequestException, ValueError):
            pass
        time.sleep(1 + attempt)
    return None


def features(shot):
    x, y, head, _pen, _goal, fk = shot
    dx, dy = max(100 - x, 0.3) * 1.05, (y - 50) * 0.68
    dist = math.hypot(dx, dy)
    angle = math.atan2(7.32 * dx, dx * dx + dy * dy - 3.66 ** 2)
    if angle < 0:
        angle += math.pi
    return dist, angle, head, fk


def xg(shot, coef=None) -> float:
    c = coef or COEF
    dist, angle, head, fk = features(shot)
    z = c["const"] + c["dist"] * dist + c["angle"] * angle + c["head"] * head + c["fk"] * fk
    return 1 / (1 + math.exp(-z))


def fit(all_shots) -> dict:
    """Logistic fit of goal on distance, angle, header and direct free kick (non-penalty shots)."""
    import numpy as np
    rows = [s for s in all_shots if not s[3]]
    X = np.array([[1.0, *features(s)] for s in rows])
    y = np.array([s[4] for s in rows], dtype=float)
    b = np.zeros(X.shape[1])
    for _ in range(50):
        p = 1 / (1 + np.exp(-X @ b))
        H = X.T @ (X * (p * (1 - p))[:, None]) + 1e-6 * np.eye(X.shape[1])
        step = np.linalg.solve(H, X.T @ (y - p))
        b += step
        if abs(step).max() < 1e-8:
            break
    return dict(zip(("const", "dist", "angle", "head", "fk"), (round(float(v), 4) for v in b)))


def team_numbers(all_matches_by_league: dict, before, n: int = WINDOW, workers: int = 12) -> dict:
    """{team: per-game figures over its last n league matches} for the five big leagues.
    Matches with a red card are left out; home and away splits need three games each."""
    plan, need = {}, {}
    for key in LEAGUES:
        by_team = {}
        for m in all_matches_by_league.get(key) or []:
            if m.played and m.date < before and m.extra.get("espn_id"):
                by_team.setdefault(m.home, []).append(m)
                by_team.setdefault(m.away, []).append(m)
        for t, ms in by_team.items():
            plan[t] = sorted(ms, key=lambda m: m.date)[-n:]
            for m in plan[t]:
                need[(key, m.extra["espn_id"])] = None
    keys = list(need)
    with ThreadPoolExecutor(workers) as ex:
        for k, res in zip(keys, ex.map(lambda k: events(*k), keys)):
            need[k] = res
    out = {}
    for t, ms in plan.items():
        tot = {"all": [0, 0.0, 0.0], "home": [0, 0.0, 0.0], "away": [0, 0.0, 0.0]}      # games, for, against
        cf = ca = sf = sa = kf = ka = reds = 0
        for m in ms:
            ev = need.get((m.league, m.extra["espn_id"])) or {}
            opp = m.away if t == m.home else m.home
            if t not in ev or opp not in ev:
                continue
            if ev[t].get("reds") or ev[opp].get("reds"):       # a sending-off distorts the whole match
                reds += 1
                continue
            mine, theirs = [s for s in ev[t]["shots"] if not s[3]], [s for s in ev[opp]["shots"] if not s[3]]
            xf, xa = [xg(s) for s in mine], [xg(s) for s in theirs]
            for k in ("all", "home" if t == m.home else "away"):
                tot[k][0] += 1; tot[k][1] += sum(xf); tot[k][2] += sum(xa)
            cf += sum(v >= CLEAR_CHANCE for v in xf); ca += sum(v >= CLEAR_CHANCE for v in xa)
            sf += len(mine); sa += len(theirs)
            kf += ev[t]["corners"]; ka += ev[opp]["corners"]
        g = tot["all"][0]
        if g >= 4:
            per = lambda k: round((tot[k][1] - tot[k][2]) / tot[k][0], 2) if tot[k][0] >= 3 else None
            out[t] = {"games": g, "red_card_games": reds, "npxg": round(tot["all"][1] / g, 2),
                      "npxga": round(tot["all"][2] / g, 2), "npxgd": per("all"),
                      "npxgd_home": per("home"), "npxgd_away": per("away"),
                      "chances": round(cf / g, 2), "chances_against": round(ca / g, 2),
                      "share": round((sf + kf) / max(sf + kf + sa + ka, 1), 3)}
    return out
