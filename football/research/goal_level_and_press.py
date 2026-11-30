"""Out-of-sample test of two corrections to the goal model.

A. goal level: k = (goals actually scored in the league's last 180 days) / (what the current model
   expects for those same matches); both rates are multiplied by 1 + shrink * (k - 1).
B. pressing tilt: rate_home *= exp(b * d), rate_away *= exp(-b * d), d = (press_pct_home - press_pct_away) / 100,
   b fitted on one half-year and tested on the other.
"""
import math
from collections import defaultdict
from datetime import date, timedelta
import numpy as np
from football import espn, markets, players, style
from football.model import DixonColes
LEAGUES = ["EPL", "LALIGA", "SERIEA", "BUNDESLIGA", "LIGUE1", "EREDIVISIE", "PRIMEIRA", "BELGIUM", "TURKEY", "CHAMPIONSHIP", "BRAZIL"]
START, MID, END = date(2025, 11, 24), date(2026, 5, 24), date(2026, 11, 23)
rows = []
for key in LEAGUES:
    ms = espn.load_league(key, date(2026, 12, 31), 37)
    played = sorted((m for m in ms if m.played and m.extra.get("espn_id")), key=lambda m: m.date)
    need = [m for m in played if START - timedelta(days=120) <= m.date < END]
    hist, models = defaultdict(list), {}
    for m in need:
        ts = (players.summary(key, m.extra["espn_id"]) or {}).get("_team") or {}
        if m.date >= START:
            w = m.date - timedelta(days=m.date.weekday())
            if w not in models:
                try:
                    mod = DixonColes().fit(ms, w, key)
                    recent = [x for x in played if w - timedelta(days=180) <= x.date < w]
                    exp = sum(sum(mod.expected_goals(x.home, x.away)) for x in recent)
                    act = sum(x.home_goals + x.away_goals for x in recent)
                    models[w] = (mod, act / exp if exp > 0 and len(recent) >= 40 else 1.0)
                except ValueError: models[w] = None
            if models[w]:
                mod, k = models[w]
                cur = style.percentiles({t: s for t, s in ((t, style.team_style(h)) for t, h in hist.items()) if s})
                sh, sa = cur.get(m.home), cur.get(m.away)
                d = (sh["press_pct"] - sa["press_pct"]) / 100 if sh and sa and "press_pct" in sh and "press_pct" in sa else None
                lam, mu = mod.expected_goals(m.home, m.away)
                rows.append((m.date >= MID, lam, mu, m.home_goals, m.away_goals, k, d, mod.rho))
        for t, o in ((m.home, m.away), (m.away, m.home)):
            x = style.match_style(ts, t, o)
            if x: hist[t].append(x)
print(len(rows), "matches; mean k", round(float(np.mean([r[5] for r in rows])), 3))
dc = DixonColes()
def evaluate(rs, shrink, b):
    ll1 = llo = 0.0; cal = defaultdict(lambda: [0, 0.0, 0]); n = 0
    for half, lam, mu, hg, ag, k, d, rho in rs:
        f = 1 + shrink * (k - 1); e = b * d if (d is not None) else 0.0
        dc.rho = rho
        p = markets.all_probs(dc.matrix_from_rates(lam * f * math.exp(e), mu * f * math.exp(-e)))
        o = "H" if hg > ag else "D" if hg == ag else "A"; tot = hg + ag
        ll1 -= math.log(p[o]); llo -= math.log(p["O2.5"] if tot > 2 else 1 - p["O2.5"]); n += 1
        for code, hit in (("O2.5", tot > 2), ("U3.5", tot < 4), ("O1.5", tot > 1)):
            c = cal[code]; c[0] += 1; c[1] += p[code]; c[2] += hit
            if p[code] >= 0.7: c = cal[code + "@70+"]; c[0] += 1; c[1] += p[code]; c[2] += hit
        code = "H" if p["H"] >= p["A"] else "A"
        if p[code] >= 0.5:
            c = cal["fav"]; c[0] += 1; c[1] += p[code]; c[2] += (hg > ag) if code == "H" else (ag > hg)
    g = lambda k: f"{(cal[k][2] - cal[k][1]) / cal[k][0] * 100:+.1f}"
    return f"1X2 {ll1 / n:.4f}  O2.5 {llo / n:.4f} | gaps: O2.5 {g('O2.5')}  O1.5@70+ {g('O1.5@70+')}  U3.5@70+ {g('U3.5@70+')} (n={cal['U3.5@70+'][0]})  fav {g('fav')}"
def fit_b(rs, shrink):
    b = 0.0
    for _ in range(40):
        g = h = 0.0
        for half, lam, mu, hg, ag, k, d, rho in rs:
            if d is None: continue
            f = 1 + shrink * (k - 1); lh, la = lam * f * math.exp(b * d), mu * f * math.exp(-b * d)
            g += d * ((hg - lh) - (ag - la)); h += d * d * (lh + la)
        b += g / h
    return b
print("baseline            ", evaluate(rows, 0, 0))
for s in (0.5, 0.75, 1.0):
    print(f"A goal level x{s:<4}  ", evaluate(rows, s, 0))
A, B = [r for r in rows if not r[0]], [r for r in rows if r[0]]
for name, tr, te in (("fit 1st half, test 2nd", A, B), ("fit 2nd half, test 1st", B, A)):
    b = fit_b(tr, 0.75)
    print(f"{name}: b={b:+.3f}\n   test, A only   ", evaluate(te, 0.75, 0), "\n   test, A + press", evaluate(te, 0.75, b))
print("b on all data:", round(fit_b(rows, 0.75), 3))

# ---- C. total-goals reweighting: multiply score-matrix cells by w[total], renormalise ----
print("\nC. total-goals reweighting")
BUCKETS = 6    # totals 0,1,2,3,4,5+
def bucket(t): return min(t, BUCKETS - 1)
I, J = np.indices((11, 11)); TB = np.minimum(I + J, BUCKETS - 1)
def fit_w(rs, b):
    model = np.zeros(BUCKETS); actual = np.zeros(BUCKETS)
    for half, lam, mu, hg, ag, k, d, rho in rs:
        e = b * d if d is not None else 0.0; dc.rho = rho
        M = dc.matrix_from_rates(lam * math.exp(e), mu * math.exp(-e))
        for t in range(BUCKETS): model[t] += M[TB == t].sum()
        actual[bucket(hg + ag)] += 1
    return actual / model
def evaluate_w(rs, b, w):
    ll1 = llo = 0.0; cal = defaultdict(lambda: [0, 0.0, 0]); n = 0
    for half, lam, mu, hg, ag, k, d, rho in rs:
        e = b * d if d is not None else 0.0; dc.rho = rho
        M = dc.matrix_from_rates(lam * math.exp(e), mu * math.exp(-e)) * w[TB]; M /= M.sum()
        p = markets.all_probs(M); o = "H" if hg > ag else "D" if hg == ag else "A"; tot = hg + ag
        ll1 -= math.log(p[o]); llo -= math.log(p["O2.5"] if tot > 2 else 1 - p["O2.5"]); n += 1
        for code, hit in (("O2.5", tot > 2), ("U3.5", tot < 4), ("O1.5", tot > 1), ("BTTS_Y", hg > 0 and ag > 0), ("D", hg == ag)):
            c = cal[code]; c[0] += 1; c[1] += p[code]; c[2] += hit
            if p[code] >= 0.7: c = cal[code + "@70+"]; c[0] += 1; c[1] += p[code]; c[2] += hit
        code = "H" if p["H"] >= p["A"] else "A"
        if p[code] >= 0.5:
            c = cal["fav"]; c[0] += 1; c[1] += p[code]; c[2] += (hg > ag) if code == "H" else (ag > hg)
    g = lambda k: f"{(cal[k][2] - cal[k][1]) / cal[k][0] * 100:+.1f}"
    return f"1X2 {ll1 / n:.4f}  O2.5 {llo / n:.4f} | gaps: O2.5 {g('O2.5')}  O1.5@70+ {g('O1.5@70+')}  U3.5@70+ {g('U3.5@70+')}  BTTS {g('BTTS_Y')}  draw {g('D')}  fav {g('fav')}"
one = np.ones(BUCKETS)
for name, tr, te in (("fit 1st half, test 2nd", A, B), ("fit 2nd half, test 1st", B, A)):
    b = fit_b(tr, 0); w = fit_w(tr, b)
    print(f"{name}: b={b:+.3f} w={np.round(w, 3)}")
    print("   test baseline        ", evaluate_w(te, 0, one))
    print("   test press only      ", evaluate_w(te, b, one))
    print("   test press + reweight", evaluate_w(te, b, w))
b = fit_b(rows, 0); print("ALL DATA: b =", round(b, 3), " w =", np.round(fit_w(rows, b), 3))
