"""Does playing style (pressing, pace) predict anything the goal model does not? 11 leagues, one year."""
import math
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from football import espn, markets, players, style
from football.model import DixonColes

LEAGUES = ["EPL", "LALIGA", "SERIEA", "BUNDESLIGA", "LIGUE1", "EREDIVISIE", "PRIMEIRA", "BELGIUM", "TURKEY",
           "CHAMPIONSHIP", "BRAZIL"]            # Saudi feed has no interceptions
START, END = date(2025, 11, 24), date(2026, 11, 23)
G = defaultdict(lambda: [0, 0.0, 0.0, 0.0, 0])      # n, expected total goals, actual goals, p(over2.5), overs
F = defaultdict(lambda: [0, 0.0, 0])                # n, p(win), wins
stats_seen = 0
for key in LEAGUES:
    ms = espn.load_league(key, date(2026, 12, 31), 37)
    played = sorted((m for m in ms if m.played and m.extra.get("espn_id")), key=lambda m: m.date)
    need = [m for m in played if START - timedelta(days=120) <= m.date < END]
    with ThreadPoolExecutor(12) as ex:
        sums = dict(zip((m.extra["espn_id"] for m in need), ex.map(lambda m: players.summary(key, m.extra["espn_id"]), need)))
    hist, models = defaultdict(list), {}
    for m in need:
        ts = (sums.get(m.extra["espn_id"]) or {}).get("_team") or {}
        if m.date >= START:
            w = m.date - timedelta(days=m.date.weekday())
            if w not in models:
                try: models[w] = DixonColes().fit(ms, w, key)
                except ValueError: models[w] = None
            mod = models[w]
            cur = {t: style.team_style(h) for t, h in hist.items()}
            cur = style.percentiles({t: s for t, s in cur.items() if s})
            sh, sa = cur.get(m.home), cur.get(m.away)
            if mod and sh and sa and "press_pct" in sh and "press_pct" in sa:
                lam, mu = mod.expected_goals(m.home, m.away)
                p = markets.all_probs(mod.matrix_from_rates(lam, mu))
                tot = m.home_goals + m.away_goals
                def g(k):
                    x = G[k]; x[0] += 1; x[1] += lam + mu; x[2] += tot; x[3] += p["O2.5"]; x[4] += tot > 2
                pace = (sh["pace_pct"] + sa["pace_pct"]) / 2; press = (sh["press_pct"] + sa["press_pct"]) / 2
                g("pace: both teams high (avg 67+)" if pace >= 67 else "pace: both low (avg under 33)" if pace < 33 else "pace: middle")
                g("press: both teams press hard (67+)" if press >= 67 else "press: both sit off (under 33)" if press < 33 else "press: middle")
                if sh["pace_pct"] >= 50 and sa["pace_pct"] >= 50 and sh["press_pct"] >= 50 and sa["press_pct"] >= 50: g("quadrant: both high pace + high press")
                if sh["pace_pct"] < 50 and sa["pace_pct"] < 50 and sh["press_pct"] < 50 and sa["press_pct"] < 50: g("quadrant: both low pace + low press")
                code = "H" if p["H"] >= p["A"] else "A"
                if p[code] >= 0.5:
                    fs, ds = (sh, sa) if code == "H" else (sa, sh)
                    won = (m.home_goals > m.away_goals) if code == "H" else (m.away_goals > m.home_goals)
                    def f(k):
                        x = F[k]; x[0] += 1; x[1] += p[code]; x[2] += won
                    f("favourite presses hard (67+)" if fs["press_pct"] >= 67 else "favourite sits off (under 33)" if fs["press_pct"] < 33 else "favourite press: middle")
                    f("underdog presses hard (67+)" if ds["press_pct"] >= 67 else "underdog sits off (under 33)" if ds["press_pct"] < 33 else "underdog press: middle")
                    f("favourite plays fast (67+)" if fs["pace_pct"] >= 67 else "favourite plays slow (under 33)" if fs["pace_pct"] < 33 else "favourite pace: middle")
        for t, o in ((m.home, m.away), (m.away, m.home)):
            x = style.match_style(ts, t, o)
            if x: hist[t].append(x); stats_seen += 1
print(stats_seen, "team-match style rows")
print(f"\n{'matches':<40} {'n':>5}  goals: expected  actual   over 2.5: predicted  actual")
for k in sorted(G):
    n, e, a, po, o = G[k]; se = (po / n * (1 - po / n) / n) ** .5
    print(f"{k:<40} {n:5}        {e / n:.2f}     {a / n:.2f}            {po / n:6.1%}   {o / n:6.1%} (±{196 * se:.1f})")
print(f"\n{'favourites':<40} {'n':>5}  win: predicted  actual   gap")
for k in sorted(F):
    n, pw, w = F[k]; se = (pw / n * (1 - pw / n) / n) ** .5
    print(f"{k:<40} {n:5}       {pw / n:6.1%}  {w / n:6.1%}  {(w - pw) / n * 100:+5.1f} (±{196 * se:.1f})")
