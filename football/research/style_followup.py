"""Follow-up: is the pressing effect for favourites stable, and separate from recent shape? Plus goals-market calibration."""
from collections import defaultdict
from datetime import date, timedelta
from football import espn, markets, players, style, teamstats
from football.model import DixonColes
LEAGUES = ["EPL", "LALIGA", "SERIEA", "BUNDESLIGA", "LIGUE1", "EREDIVISIE", "PRIMEIRA", "BELGIUM", "TURKEY", "CHAMPIONSHIP", "BRAZIL"]
START, MID, END = date(2025, 11, 24), date(2026, 5, 24), date(2026, 11, 23)
F = defaultdict(lambda: [0, 0.0, 0]); C = defaultdict(lambda: [0, 0.0, 0])
for key in LEAGUES:
    ms = espn.load_league(key, date(2026, 12, 31), 37)
    idx = teamstats.index_by_team(ms)
    played = sorted((m for m in ms if m.played and m.extra.get("espn_id")), key=lambda m: m.date)
    need = [m for m in played if START - timedelta(days=120) <= m.date < END]
    hist, models = defaultdict(list), {}
    for m in need:
        ts = (players.summary(key, m.extra["espn_id"]) or {}).get("_team") or {}
        if m.date >= START:
            w = m.date - timedelta(days=m.date.weekday())
            if w not in models:
                try: models[w] = DixonColes().fit(ms, w, key)
                except ValueError: models[w] = None
            mod = models[w]
            if mod:
                p = markets.all_probs(mod.score_matrix(m.home, m.away)); tot = m.home_goals + m.away_goals
                for code, hit in (("O1.5", tot > 1), ("O2.5", tot > 2), ("O3.5", tot > 3), ("U2.5", tot < 3), ("U3.5", tot < 4),
                                  ("BTTS_Y", m.home_goals > 0 and m.away_goals > 0)):
                    c = C[code]; c[0] += 1; c[1] += p[code]; c[2] += hit
                    if p[code] >= 0.7:
                        c = C[code + " when 70%+"]; c[0] += 1; c[1] += p[code]; c[2] += hit
                cur = style.percentiles({t: s for t, s in ((t, style.team_style(h)) for t, h in hist.items()) if s})
                code = "H" if p["H"] >= p["A"] else "A"
                fav = m.home if code == "H" else m.away
                fs = cur.get(fav)
                if p[code] >= 0.5 and fs and "press_pct" in fs:
                    won = (m.home_goals > m.away_goals) if code == "H" else (m.away_goals > m.home_goals)
                    pr = "press hard" if fs["press_pct"] >= 67 else "sit off" if fs["press_pct"] < 33 else "middle"
                    half = "1st half-year" if m.date < MID else "2nd half-year"
                    sh = teamstats.shape(teamstats.last_n(idx[fav], fav, m.date)) or "average"
                    for k in ((half, pr), ("shape " + sh, pr), ("strength " + ("70%+" if p[code] >= .7 else "50-70%"), pr)):
                        x = F[k]; x[0] += 1; x[1] += p[code]; x[2] += won
        for t, o in ((m.home, m.away), (m.away, m.home)):
            x = style.match_style(ts, t, o)
            if x: hist[t].append(x)
print("favourites by pressing level:")
for k in sorted(F):
    n, pw, w = F[k]; se = (pw / n * (1 - pw / n) / n) ** .5
    print(f"  {k[0]:<16} {k[1]:<11} n={n:<4} predicted {pw / n:.1%} won {w / n:.1%} gap {(w - pw) / n * 100:+5.1f} (±{196 * se:.1f})")
print("goals markets:")
for k in sorted(C):
    n, pp, w = C[k]; se = (pp / n * (1 - pp / n) / n) ** .5
    print(f"  {k:<18} n={n:<5} predicted {pp / n:.1%} actual {w / n:.1%} gap {(w - pp) / n * 100:+5.1f} (±{196 * se:.1f})")
