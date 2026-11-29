"""Score a published card against the results, then look at what the misses had in common.

    PYTHONPATH=. python3 football/research/review.py CARD.json [OUT.json]
"""
import json, sys
from collections import defaultdict
from datetime import date, timedelta
from football import espn, players

card = json.load(open(sys.argv[1]))
start = date.fromisoformat(card["window"][0])
leagues = sorted({m["league"] for m in card["matches"]})
data = espn.load_many(leagues, start + timedelta(days=20), 12)   # loader works in whole years
res = {}
for lg, ms in data.items():
    for m in ms:
        if m.played:
            res[(lg, m.home, m.away, m.date.isoformat())] = m
def find(lg, home, away, d):
    d0 = date.fromisoformat(d)
    for k in (0, 1, -1):
        m = res.get((lg, home, away, (d0 + timedelta(days=k)).isoformat()))
        if m: return m

MASK = {"H": lambda h, a: h > a, "A": lambda h, a: a > h, "D": lambda h, a: h == a, "1X": lambda h, a: h >= a,
        "X2": lambda h, a: a >= h, "12": lambda h, a: h != a, "BTTS_Y": lambda h, a: h > 0 and a > 0,
        "BTTS_N": lambda h, a: h == 0 or a == 0, "H_WTN": lambda h, a: h > a and a == 0, "A_WTN": lambda h, a: a > h and h == 0}
def won(code, h, a):
    ok = True
    for c in code.split("+"):
        if c in MASK: ok &= MASK[c](h, a)
        elif c[0] in "OU" and c[1].isdigit(): ok &= (h + a > float(c[1:])) if c[0] == "O" else (h + a < float(c[1:]))
        elif c[:2] in ("HO", "HU", "AO", "AU"):
            g = h if c[0] == "H" else a; ok &= (g > float(c[2:])) if c[1] == "O" else (g < float(c[2:]))
    return ok

# ---- 1. slips ----
print("== SLIPS ==")
slip_rows = []
for group in ("world_tiers", "form_tiers", "tiers", "double_headers", "wildcards"):
    for t in card.get(group, []):
        if not t["options"]: continue
        o = t["options"][0]; legs = []
        for l in o["legs"]:
            m = find(l["league"], l["home"], l["away"], l["date"])
            legs.append((l, m, None if m is None else won(l["code"], m.home_goals, m.away_goals)))
        done = all(x[2] is not None for x in legs)
        lost = [f"{l['pick']} ({m.home} {m.home_goals}-{m.away_goals} {m.away})" for l, m, w in legs if w is False]
        status = "LOST" if lost else ("WON" if done else "open")
        slip_rows.append({"name": t["name"], "legs": len(legs), "prob": o["prob"], "fair": o["fair"], "status": status,
                          "legs_won": sum(1 for x in legs if x[2]), "lost": lost})
        print(f"{t['name']:<26} {len(legs):2} legs  p={o['prob']:.2f} fair {o['fair']:<5} {status:<5} {sum(1 for x in legs if x[2])}/{len(legs)}  {'; '.join(lost)}")

# ---- 2. every match: favourite call ----
rows = []
for m in card["matches"]:
    r = find(m["league"], m["home"], m["away"], m["date"])
    if not r: continue
    p = m["probs"]; code = "H" if p["H"] >= p["A"] else "A"
    fav, dog = (m["home"], m["away"]) if code == "H" else (m["away"], m["home"])
    gf, ga = (r.home_goals, r.away_goals) if code == "H" else (r.away_goals, r.home_goals)
    s = players.summary(m["league"], r.extra["espn_id"]) or {}
    def team(t):
        rs = s.get(t) or []
        return {"red": sum(x["redCards"] for x in rs), "shots": sum(x["totalShots"] for x in rs), "sot": sum(x["shotsOnTarget"] for x in rs),
                "starters": {x["name"] for x in rs if x["start"]}, "have": bool(rs)}
    tf, td = team(fav), team(dog)
    side = "home" if code == "H" else "away"; oside = "away" if code == "H" else "home"
    fp, fs = m.get(side + "_players") or {}, m.get(side + "_stats") or {}
    stars = [x["name"] for x in fp.get("stars", [])]
    rows.append({"league": m["league"], "date": m["date"], "fav": fav, "dog": dog, "p": p[code], "is_home": code == "H",
                 "score": f"{gf}-{ga}", "result": "W" if gf > ga else "D" if gf == ga else "L", "gf": gf, "ga": ga,
                 "xg_f": m["xg"][0 if code == "H" else 1], "xg_a": m["xg"][1 if code == "H" else 0],
                 "shape": fs.get("shape"), "opp_shape": (m.get(oside + "_stats") or {}).get("shape"),
                 "missed_last": bool(fp.get("missed_last")), "star_out": (tf["have"] and bool(stars) and any(n not in tf["starters"] for n in stars)) if stars else None,
                 "top_star_out": (stars[0] not in tf["starters"]) if (stars and tf["have"]) else None,
                 "red_f": tf["red"], "red_d": td["red"], "sot_f": tf["sot"], "sot_d": td["sot"], "shots_f": tf["shots"], "shots_d": td["shots"], "have": tf["have"]})
print(f"\n== ALL CALLS: {len(rows)} played matches of {len(card['matches'])} ==")
def line(label, rs):
    if not rs: return
    n = len(rs); pp = sum(r["p"] for r in rs) / n; w = sum(r["result"] == "W" for r in rs) / n
    d = sum(r["result"] == "D" for r in rs); l = sum(r["result"] == "L" for r in rs)
    print(f"  {label:<40} n={n:<4} predicted {pp:.0%}  won {w:.0%}  (draws {d}, losses {l})")
for lo, hi in ((0.33, 0.5), (0.5, 0.6), (0.6, 0.7), (0.7, 0.8), (0.8, 1.01)):
    line(f"favourite at {lo:.0%}-{min(hi,1):.0%}", [r for r in rows if lo <= r["p"] < hi])
fav = [r for r in rows if r["p"] >= 0.5]
line("ALL favourites (50%+)", fav)
print("\n== FACTORS among favourites (50%+) this week ==")
G = [("home favourite", lambda r: r["is_home"]), ("away favourite", lambda r: not r["is_home"]),
     ("solid shape", lambda r: r["shape"] == "solid"), ("shaky shape", lambda r: r["shape"] == "shaky"), ("average shape", lambda r: r["shape"] is None),
     ("a star did not start", lambda r: r["star_out"] is True), ("all stars started", lambda r: r["star_out"] is False),
     ("favourite had a red card", lambda r: r["red_f"] > 0), ("opponent had a red card", lambda r: r["red_d"] > 0),
     ("more shots on target than opp. by 3+", lambda r: r["have"] and r["sot_f"] - r["sot_d"] >= 3),
     ("shots on target about level", lambda r: r["have"] and -1 <= r["sot_f"] - r["sot_d"] <= 2),
     ("fewer shots on target than opponent", lambda r: r["have"] and r["sot_f"] < r["sot_d"] - 1),
     ("cup tie (UCL/UEL/UECL/ACLE)", lambda r: r["league"] in espn.CUPS), ("league match", lambda r: r["league"] not in espn.CUPS)]
for label, f in G: line(label, [r for r in fav if f(r)])
strong = sorted([r for r in rows if r["p"] >= 0.6 and r["result"] != "W"], key=lambda r: -r["p"])
print(f"\n== MISSES at 60%+ ({len(strong)}) ==")
for r in strong:
    why = []
    if r["red_f"]: why.append("red card")
    if r["top_star_out"]: why.append("top star did not start")
    elif r["star_out"]: why.append("a star did not start")
    if r["have"]:
        d = r["sot_f"] - r["sot_d"]
        why.append(f"shots on target {r['sot_f']}-{r['sot_d']}" + (" (dominated, did not convert)" if d >= 3 else " (outplayed)" if d < 0 else ""))
    if r["shape"] == "shaky": why.append("shaky shape flagged")
    if r["gf"] == 0: why.append("failed to score")
    print(f"  {r['p']:.0%} {r['fav']} {'v' if r['is_home'] else 'at'} {r['dog']} [{r['league']}] {r['score']} ({r['result']}): " + "; ".join(why))
if len(sys.argv) > 2:
    json.dump({"slips": slip_rows, "rows": rows}, open(sys.argv[2], "w"), indent=1, default=list)
