"""What separates favourites that win from those that do not? One year, 12 leagues, walk-forward.
Uses the line-up summaries: red cards, whether the stars started, shots on target."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from football import espn, markets, players
from football.model import DixonColes

LEAGUES = ["EPL", "LALIGA", "SERIEA", "BUNDESLIGA", "LIGUE1", "EREDIVISIE", "PRIMEIRA", "BELGIUM", "TURKEY",
           "SAUDI", "CHAMPIONSHIP", "BRAZIL"]
START, END = date(2025, 11, 24), date(2026, 11, 23)
G = defaultdict(lambda: [0, 0.0, 0, 0.0, 0])     # n, sum p(win), wins, sum p(draw), draws
def add(k, pw, w, pd, d):
    g = G[k]; g[0] += 1; g[1] += pw; g[2] += w; g[3] += pd; g[4] += d
for key in LEAGUES:
    ms = espn.load_league(key, date(2026, 12, 31), 37)
    played = sorted((m for m in ms if m.played and m.extra.get("espn_id")), key=lambda m: m.date)
    need = [m for m in played if START - timedelta(days=120) <= m.date < END]
    with ThreadPoolExecutor(12) as ex:
        sums = dict(zip((m.extra["espn_id"] for m in need), ex.map(lambda m: players.summary(key, m.extra["espn_id"]), need)))
    hist, models = defaultdict(list), {}
    for m in need:
        s = sums.get(m.extra["espn_id"]) or {}
        if m.date >= START and m.home in s and m.away in s:
            w = m.date - timedelta(days=m.date.weekday())
            if w not in models:
                try: models[w] = DixonColes().fit(ms, w, key)
                except ValueError: models[w] = None
            mod = models[w]
            if mod:
                p = markets.all_probs(mod.score_matrix(m.home, m.away))
                code = "H" if p["H"] >= p["A"] else "A"
                if p[code] >= 0.5:
                    fav, dog = (m.home, m.away) if code == "H" else (m.away, m.home)
                    gf, ga = (m.home_goals, m.away_goals) if code == "H" else (m.away_goals, m.home_goals)
                    a = lambda k: add(k, p[code], gf > ga, p["D"], gf == ga)
                    tot = lambda t, f: sum(x[f] for x in s[t])
                    a("ALL favourites")
                    a("venue: home favourite" if code == "H" else "venue: away favourite")
                    a("strength: 50-60%" if p[code] < .6 else "strength: 60-70%" if p[code] < .7 else "strength: 70%+")
                    rf, rd = tot(fav, "redCards"), tot(dog, "redCards")
                    a("red card: favourite only" if rf and not rd else "red card: opponent only" if rd and not rf else "red card: both" if rf else "red card: none")
                    d = tot(fav, "shotsOnTarget") - tot(dog, "shotsOnTarget")
                    a("shots on target: favourite +3 or more" if d >= 3 else "shots on target: favourite behind" if d < 0 else "shots on target: level to +2")
                    logs = hist[fav][-8:]
                    if len(logs) >= 6:
                        prof = players.profile(logs); st = prof["stars"]
                        if st:
                            starters = {r["id"] for r in s[fav] if r["start"]}
                            out = sum(x["id"] not in starters for x in st)
                            a("stars: all started" if not out else "stars: one did not start" if out == 1 else "stars: two or more did not start")
                        reg = [x for x in prof["players"] if x["tier"] in ("star", "regular")]
                        if len(reg) >= 6:
                            starters = {r["id"] for r in s[fav] if r["start"]}
                            miss = sum(x["id"] not in starters for x in reg)
                            a("rotation: 0-1 regulars rested" if miss <= 1 else "rotation: 2-3 regulars rested" if miss <= 3 else "rotation: 4+ regulars rested")
        for team in (m.home, m.away):
            if team in s and s[team]: hist[team].append((m, s[team]))
print(f"{'group':<40} {'n':>5}  win: predicted  actual  gap      draw: predicted  actual")
for k in sorted(G):
    n, pw, w, pd, d = G[k]; se = ((pw / n) * (1 - pw / n) / n) ** .5
    print(f"{k:<40} {n:5}       {pw / n:6.1%}  {w / n:6.1%}  {(w - pw) / n * 100:+5.1f} (±{196 * se:.1f})     {pd / n:6.1%}  {d / n:6.1%}")
