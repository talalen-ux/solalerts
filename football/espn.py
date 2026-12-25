"""ESPN public scoreboard feed: fixtures and results for every league the card covers.

One request per league per month (`?dates=YYYYMM`). Past months are cached for good, the
current and future months for six hours. Team colours and abbreviations come with the feed
and are used for the card's badges.
"""

from __future__ import annotations

import json
import os
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime
from pathlib import Path

import requests

from .data import Match

URL = "https://site.api.espn.com/apis/site/v2/sports/soccer/{code}/scoreboard?dates={ym}"
CACHE = Path(os.environ.get("FOOTBALL_CACHE", Path(__file__).parent / ".cache")) / "espn"
TTL = 3600      # current and future months refetch hourly so bookmaker prices stay fresh

# key: (ESPN code, display name, short label, region)
LEAGUES = {
    # Europe: top five
    "EPL": ("eng.1", "Premier League", "EPL", "Europe"),
    "LALIGA": ("esp.1", "La Liga", "LaLiga", "Europe"),
    "SERIEA": ("ita.1", "Serie A", "Serie A", "Europe"),
    "BUNDESLIGA": ("ger.1", "Bundesliga", "BuLi", "Europe"),
    "LIGUE1": ("fra.1", "Ligue 1", "Ligue 1", "Europe"),
    # Europe: next tier
    "EREDIVISIE": ("ned.1", "Eredivisie", "Eredivisie", "Europe"),
    "PRIMEIRA": ("por.1", "Primeira Liga", "Portugal", "Europe"),
    "BELGIUM": ("bel.1", "Belgian Pro League", "Belgium", "Europe"),
    "TURKEY": ("tur.1", "Süper Lig", "Turkey", "Europe"),
    "RUSSIA": ("rus.1", "Russian Premier League", "Russia", "Europe"),
    "SCOTLAND": ("sco.1", "Scottish Premiership", "Scotland", "Europe"),
    "GREECE": ("gre.1", "Greek Super League", "Greece", "Europe"),
    "AUSTRIA": ("aut.1", "Austrian Bundesliga", "Austria", "Europe"),
    "DENMARK": ("den.1", "Danish Superliga", "Denmark", "Europe"),
    # Europe: second divisions
    "CHAMPIONSHIP": ("eng.2", "Championship", "Champ", "Europe"),
    "BUNDESLIGA2": ("ger.2", "2. Bundesliga", "BuLi 2", "Europe"),
    "LALIGA2": ("esp.2", "LaLiga 2", "LaLiga 2", "Europe"),
    "SERIEB": ("ita.2", "Serie B", "Serie B", "Europe"),
    "LIGUE2": ("fra.2", "Ligue 2", "Ligue 2", "Europe"),
    # Rest of the world
    "SAUDI": ("ksa.1", "Saudi Pro League", "Saudi", "Asia"),
    "JAPAN": ("jpn.1", "J1 League", "Japan", "Asia"),
    "BRAZIL": ("bra.1", "Brasileirão", "Brazil", "Americas"),
    "ARGENTINA": ("arg.1", "Liga Profesional", "Argentina", "Americas"),
    "MLS": ("usa.1", "MLS", "MLS", "Americas"),
    "LIGAMX": ("mex.1", "Liga MX", "Liga MX", "Americas"),
    # added: more leagues with fixtures most weeks. (A-League Men was tested and dropped: the model
    # did worse than base rates there, -2.4% log loss, in the 2025-26 walk-forward.)
    "LEAGUEONE": ("eng.3", "League One", "L1 Eng", "Europe"),
    "LEAGUETWO": ("eng.4", "League Two", "L2 Eng", "Europe"),
    "NORWAY": ("nor.1", "Eliteserien", "Norway", "Europe"),
    "SWEDEN": ("swe.1", "Allsvenskan", "Sweden", "Europe"),
    "SOUTHAFRICA": ("rsa.1", "SA Premiership", "S. Africa", "Africa"),
    "CHILE": ("chi.1", "Chilean Primera", "Chile", "Americas"),
}

# Cross-league competitions, priced by the global model (globalmodel.py).
# key: (ESPN code, display name, short label, confederation)
CUPS = {
    "UCL": ("uefa.champions", "Champions League", "UCL", "EU"),
    "UEL": ("uefa.europa", "Europa League", "UEL", "EU"),
    "UECL": ("uefa.europa.conf", "Conference League", "UECL", "EU"),
    "ACLE": ("afc.champions", "AFC Champions League Elite", "ACL Elite", "AS"),
    "LIBERTADORES": ("conmebol.libertadores", "Copa Libertadores", "Libertadores", "SA"),
    "SUDAMERICANA": ("conmebol.sudamericana", "Copa Sudamericana", "Sudamericana", "SA"),
}

TEAM_META: dict[str, tuple[str, str, str]] = {}   # name -> (abbreviation, colour, alternate colour)


def _months(start: date, end: date):
    y, m = start.year, start.month
    while (y, m) <= (end.year, end.month):
        yield f"{y}{m:02d}"
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)


def _fetch(code: str, ym: str, today: date) -> dict:
    path = CACHE / code / f"{ym}.json"
    past = ym < f"{today.year}{today.month:02d}"
    if path.exists() and (past or time.time() - path.stat().st_mtime < TTL):
        return json.loads(path.read_text())
    last = None
    for attempt in range(3):
        try:
            r = requests.get(URL.format(code=code, ym=ym), timeout=30)
            if r.status_code == 200:
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(r.text)
                return r.json()
            last = f"HTTP {r.status_code}"
        except requests.RequestException as e:
            last = str(e)
        time.sleep(1 + attempt)
    if path.exists():
        return json.loads(path.read_text())
    raise RuntimeError(f"ESPN {code} {ym}: {last}")


TEAM_IDS: dict = {}          # (league key, team name) -> ESPN team id, filled as fixtures are parsed
ROSTER_URL = "https://site.api.espn.com/apis/site/v2/sports/soccer/{code}/teams/{team}/roster"
ROSTER_TTL = 12 * 3600


def scorers(key: str, team: str, top: int = 5) -> dict | None:
    """A team's leading scorers this season in its own league (or in `key` when it has none here):
    {"league": key, "players": [{"name", "g", "a", "apps"}]}. None when ESPN has no squad figures."""
    home = next((k for k in LEAGUES if (k, team) in TEAM_IDS), key)
    tid = TEAM_IDS.get((home, team))
    code = (LEAGUES.get(home) or CUPS.get(home) or [None])[0]
    if not tid or not code:
        return None
    path = CACHE / "roster" / f"{code}_{tid}.json"
    data = None
    if path.exists() and time.time() - path.stat().st_mtime < ROSTER_TTL:
        data = json.loads(path.read_text())
    else:
        try:
            r = requests.get(ROSTER_URL.format(code=code, team=tid), timeout=30)
            if r.status_code == 200:
                data = r.json()
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(r.text)
        except (requests.RequestException, ValueError):
            pass
        if data is None and path.exists():
            data = json.loads(path.read_text())
    if not data:
        return None
    rows = []
    for a in data.get("athletes") or []:
        st = {x.get("name"): x.get("value") for c in ((a.get("statistics") or {}).get("splits") or {}).get("categories") or []
              for x in c.get("stats") or []}
        g = int(st.get("totalGoals") or 0)
        if g > 0:
            rows.append({"name": a.get("displayName") or a.get("fullName") or "?", "g": g,
                         "a": int(st.get("goalAssists") or 0), "apps": int(st.get("appearances") or 0)})
    rows.sort(key=lambda x: (-x["g"], -x["a"], x["apps"]))
    return {"league": home, "players": rows[:top]}


def scorers_for(pairs, workers: int = 12) -> dict:
    """{team: scorers(...)} for (league key, team) pairs, fetched in parallel."""
    from concurrent.futures import ThreadPoolExecutor
    pairs = list(dict.fromkeys(pairs))
    with ThreadPoolExecutor(workers) as ex:
        got = list(ex.map(lambda kt: scorers(*kt), pairs))
    return {t: g for (_, t), g in zip(pairs, got) if g}


def _hex(c):
    return f"#{c.lower()}" if c and len(c) == 6 else None


def _dec(american) -> float | None:
    """American moneyline ("+120", "-115", "EVEN") to decimal odds."""
    try:
        t = str(american).strip().upper()
        v = 100.0 if t in ("EVEN", "EV") else float(t)
    except (TypeError, ValueError):
        return None
    if v == 0:
        return None
    return round(1 + (v / 100 if v > 0 else 100 / -v), 3)


def _odds(comp: dict) -> tuple[dict, str | None]:
    """Bookmaker prices ESPN shows for a fixture: home/draw/away and the goals line it quotes.
    Uses the current ("close") price and falls back to the opening one."""
    for o in comp.get("odds") or []:
        if not isinstance(o, dict):
            continue
        def cur(node):
            node = node or {}
            return _dec((node.get("close") or {}).get("odds")) or _dec((node.get("open") or {}).get("odds"))
        ml, out = o.get("moneyline") or {}, {}
        for side, code in (("home", "H"), ("draw", "D"), ("away", "A")):
            v = cur(ml.get(side))
            if v and v > 1:
                out[code] = v
        line = o.get("overUnder")
        if line in (0.5, 1.5, 2.5, 3.5, 4.5):
            tot = o.get("total") or {}
            for side, c in (("over", "O"), ("under", "U")):
                v = cur(tot.get(side))
                if v and v > 1:
                    out[f"{c}{line}"] = v
        if out:
            return out, (o.get("provider") or {}).get("name")
    return {}, None


def _parse(key: str, payload: dict) -> list[Match]:
    out = []
    for e in payload.get("events", []):
        comp = e["competitions"][0]
        side = {c["homeAway"]: c for c in comp["competitors"]}
        if "home" not in side or "away" not in side:
            continue
        st = e["status"]["type"]
        if st.get("name") in ("STATUS_POSTPONED", "STATUS_CANCELED", "STATUS_ABANDONED"):
            continue
        h, a = side["home"], side["away"]
        for c in (h, a):
            t = c["team"]
            if t.get("id"):
                TEAM_IDS[(key, t["displayName"])] = t["id"]
            TEAM_META.setdefault(t["displayName"], (t.get("abbreviation", "")[:4], _hex(t.get("color")) or "#8e8e93",
                                                    _hex(t.get("alternateColor")) or "#ffffff"))
        when = datetime.strptime(e["date"], "%Y-%m-%dT%H:%MZ")
        done = st.get("completed", False)
        out.append(Match(key, when.date(), h["team"]["displayName"], a["team"]["displayName"],
                         int(h["score"]) if done else None, int(a["score"]) if done else None,
                         time=when.strftime("%H:%M") + " UTC", extra={"espn_id": e.get("id"),
                                                                     "season": (e.get("season") or {}).get("year"),
                                                                     "neutral": comp.get("neutralSite", False)}))
        if not done:
            odds, book = _odds(comp)
            if odds:
                out[-1].extra.update(odds=odds, odds_book=book)
    return out


def load_league(key: str, until: date, months_back: int = 36, today: date | None = None) -> list[Match]:
    today = today or date.today()
    code = (LEAGUES.get(key) or CUPS[key])[0]
    start = date(until.year - months_back // 12, until.month, 1)
    seen, out = set(), []
    for ym in _months(start, until):
        for m in _parse(key, _fetch(code, ym, today)):
            if key in CUPS:
                m.extra["confed"] = CUPS[key][3]
            k = m.extra.get("espn_id") or (m.date, m.home, m.away)
            if k not in seen:
                seen.add(k)
                out.append(m)
    return out


def load_many(keys, until: date, months_back: int = 36, workers: int = 6) -> dict[str, list[Match]]:
    with ThreadPoolExecutor(workers) as ex:
        res = dict(zip(keys, ex.map(lambda k: load_league(k, until, months_back), keys)))
    return res
