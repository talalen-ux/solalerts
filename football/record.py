"""Track record: what earlier cards picked, and how those picks turned out.

Each build stores a compact snapshot of the card's picks and slips in `history.json` (and inside
the page itself, so a build that only has the previous page can carry the record forward).
`settle` scores the open snapshots against ESPN results and files finished cards as tallies. Stakes are one unit per pick or slip, and
profit is only counted where a real bookmaker price was recorded.
"""
from __future__ import annotations

import json
import re
from datetime import date, timedelta
from pathlib import Path

HISTORY = Path(__file__).parent / "history.json"
KEEP = 16                      # snapshots kept (about four months of weekly cards)
SLIP_GROUPS = ("sevens", "world_tiers", "form_tiers", "tiers", "double_headers", "wildcards", "value_tiers")

MASK = {"H": lambda h, a: h > a, "A": lambda h, a: a > h, "D": lambda h, a: h == a, "1X": lambda h, a: h >= a,
        "X2": lambda h, a: a >= h, "12": lambda h, a: h != a, "BTTS_Y": lambda h, a: h > 0 and a > 0,
        "BTTS_N": lambda h, a: h == 0 or a == 0, "H_WTN": lambda h, a: h > a and a == 0,
        "A_WTN": lambda h, a: a > h and h == 0}


def won(code: str, h: int, a: int) -> bool:
    ok = True
    for c in code.split("+"):
        if c in MASK:
            ok &= MASK[c](h, a)
        elif c[0] in "OU" and c[1].isdigit():
            ok &= (h + a > float(c[1:])) if c[0] == "O" else (h + a < float(c[1:]))
        else:
            g = h if c[0] == "H" else a
            ok &= (g > float(c[2:])) if c[1] == "O" else (g < float(c[2:]))
    return bool(ok)


def describe(code: str, home: str, away: str) -> str:
    """A leg in words, from its market code."""
    def one(c):
        fixed = {"H": f"{home} win", "A": f"{away} win", "D": "Draw", "1X": f"{home} or draw", "X2": f"{away} or draw",
                 "12": "No draw", "BTTS_Y": "Both teams to score", "BTTS_N": "Both teams not to score",
                 "H_WTN": f"{home} win to nil", "A_WTN": f"{away} win to nil"}
        if c in fixed:
            return fixed[c]
        if c[0] in "OU" and c[1].isdigit():
            return f"{'Over' if c[0] == 'O' else 'Under'} {c[1:]} goals"
        return f"{home if c[0] == 'H' else away} {'over' if c[1] == 'O' else 'under'} {c[2:]} goals"
    return " + ".join(one(c) for c in code.split("+"))


def _leg(r: dict) -> dict:
    if "code" not in r:                      # winners rows name team/opponent instead of home/away
        home, away = (r["team"], r["opponent"]) if r["home"] else (r["opponent"], r["team"])
        r = {**r, "home": home, "away": away, "code": "H" if r["home"] else "A", "pick": f"{r['team']} win"}
    out = {"l": r["league"], "d": r["date"], "h": r["home"], "a": r["away"], "c": r["code"],
           "t": r.get("pick", r["code"]), "p": round(r["prob"], 3)}
    if r.get("odds"):
        out["o"] = round(r["odds"], 2)
    return out


def snapshot(card: dict) -> dict:
    """The parts of a card worth scoring later: win picks, value picks and each slip's first option."""
    tp = card.get("top_picks") or {}
    picks, seen = [], set()
    for kind, rows in (("value", tp.get("value") or []), ("win", (tp.get("wins") or []) + (card.get("league_best") or []))):
        for r in rows:
            leg = _leg(r)
            key = (leg["l"], leg["d"], leg["h"], leg["a"], leg["c"], kind)
            if key not in seen:
                seen.add(key)
                picks.append({**leg, "k": kind})
    slips = []
    for g in SLIP_GROUPS:
        for t in card.get(g) or []:
            if t.get("options"):
                o = t["options"][0]
                legs = [{k: v for k, v in _leg(l).items() if k in "ldhac"} for l in o["legs"]]
                s = {"n": t["name"], "g": g, "p": round(o["prob"], 4), "f": o["fair"], "legs": legs}
                if o.get("odds"):
                    s["o"] = o["odds"]
                elif all(l.get("odds") for l in o["legs"]):
                    prod = 1.0
                    for l in o["legs"]:
                        prod *= l["odds"]
                    s["o"] = round(prod, 2)
                slips.append(s)
    return {"start": card["window"][0], "days": card["window"][1], "picks": picks, "slips": slips}


def _empty():
    return {"settled": [], "open": [], "last": None, "slips": [], "values": []}


def load(prev_html: Path | None = None) -> dict:
    """The record so far: `settled` holds finished cards as tallies, `open` holds snapshots still
    waiting on results. Read from the repository file, merged with the copy inside a previous page."""
    state = json.loads(HISTORY.read_text()) if HISTORY.exists() else _empty()
    if prev_html and Path(prev_html).exists():
        text = Path(prev_html).read_text(errors="replace")
        i = text.find("const DATA = ")
        if i >= 0:
            try:
                data, _ = json.JSONDecoder().raw_decode(text[i + 13:])
                page = data.get("history") or _empty()
                if data.get("top_picks") and data.get("window"):     # the previous card itself
                    page["open"] = list(page.get("open") or []) + [snapshot(data)]
                state = merge(state, page)
            except (ValueError, KeyError, TypeError):
                pass
    return state


def merge(a: dict, b: dict) -> dict:
    settled = {r["start"]: r for r in (a.get("settled") or []) + (b.get("settled") or [])}
    opened = {s["start"]: s for s in (a.get("open") or []) + (b.get("open") or []) if s["start"] not in settled}
    lasts = [x for x in (a.get("last"), b.get("last")) if x]
    sl = {(w["start"], w["n"]): w for w in (a.get("slips") or []) + (b.get("slips") or [])}
    va = {(v["start"], v["m"], v["t"]): v for v in (a.get("values") or []) + (b.get("values") or [])}
    return {"slips": _newest(sl.values()), "values": _newest(va.values()),
            "settled": [settled[k] for k in sorted(settled)][-KEEP:], "open": [opened[k] for k in sorted(opened)],
            "last": max(lasts, key=lambda x: x["start"]) if lasts else None}


def save(state: dict) -> None:
    HISTORY.write_text(json.dumps(state, ensure_ascii=False, separators=(",", ":")))


def results_index(matches_by_league: dict) -> dict:
    idx = {}
    for lg, ms in matches_by_league.items():
        for m in ms:
            if m.played:
                idx[(lg, m.home, m.away, m.date.isoformat())] = (m.home_goals, m.away_goals)
    return idx


def _find(idx, leg):
    d0 = date.fromisoformat(leg["d"])
    for k in (0, 1, -1):
        r = idx.get((leg["l"], leg["h"], leg["a"], (d0 + timedelta(days=k)).isoformat()))
        if r:
            return r
    return None


def _tally():
    return {"n": 0, "w": 0, "pred": 0.0, "priced": 0, "pl": 0.0, "open": 0}


def _add(t, ok, prob, odds):
    t["n"] += 1
    t["w"] += ok
    t["pred"] += prob
    if odds:
        t["priced"] += 1
        t["pl"] += (odds if ok else 0) - 1


def _score(snap: dict, idx: dict):
    row = {"start": snap["start"], "days": snap.get("days", 7), "win": _tally(), "value": _tally(), "slips": _tally()}
    plist, slist = [], []
    for pk in snap["picks"]:
        r = _find(idx, pk)
        if r is None:
            row[pk["k"]]["open"] += 1
            continue
        ok = won(pk["c"], *r)
        _add(row[pk["k"]], ok, pk["p"], pk.get("o"))
        plist.append({"t": pk["t"], "m": f"{pk['h']} v {pk['a']}", "l": pk["l"], "d": pk["d"], "k": pk["k"],
                      "p": pk["p"], "o": pk.get("o"), "s": f"{r[0]}-{r[1]}", "w": ok})
    pending = []
    for sl in snap["slips"]:
        rs = [_find(idx, l) for l in sl["legs"]]
        lost = any(r is not None and not won(l["c"], *r) for l, r in zip(sl["legs"], rs))
        if not lost and any(r is None for r in rs):
            row["slips"]["open"] += 1
            pending.append({"start": snap["start"], "n": sl["n"], "g": sl["g"], "f": sl["f"], "o": sl.get("o"),
                            "p": sl["p"], "w": None,
                            "legs": [{"t": describe(l["c"], l["h"], l["a"]), "m": f"{l['h']} v {l['a']}", "d": l["d"],
                                      **({"s": f"{r[0]}-{r[1]}", "w": True} if r is not None else {})}
                                     for l, r in zip(sl["legs"], rs)]})
            continue
        _add(row["slips"], not lost, sl["p"], sl.get("o"))
        slist.append({"n": sl["n"], "g": sl["g"], "legs": len(sl["legs"]), "f": sl["f"], "o": sl.get("o"), "w": not lost,
                      "hit": sum(1 for l, r in zip(sl["legs"], rs) if r is not None and won(l["c"], *r))})
        # every decided slip is kept leg by leg: what was picked, the score, and whether it came in
        slist[-1]["all_legs"] = [{"t": describe(l["c"], l["h"], l["a"]), "m": f"{l['h']} v {l['a']}",
                                  **({"s": f"{r[0]}-{r[1]}", "w": won(l["c"], *r)} if r is not None else {})}
                                 for l, r in zip(sl["legs"], rs)]
    for t in (row["win"], row["value"], row["slips"]):
        t["pred"], t["pl"] = round(t["pred"], 2), round(t["pl"], 2)
    detail = {"start": snap["start"], "picks": sorted(plist, key=lambda x: (x["d"], x["l"])), "slips": slist,
              "pending": pending}
    return row, detail


LATEST = 25         # most recent decided picks shown at the top of Results
MAX_KEPT = 160      # decided slips, and value picks, kept in full (newest first)


def _newest(rows):
    return sorted(rows, key=lambda w: w["start"], reverse=True)[:MAX_KEPT]

STALE_DAYS = 35     # an open card older than this is closed with whatever has settled


def settle(state: dict, idx: dict, today: date) -> tuple[dict, dict]:
    """Score the open snapshots against results. Returns (new state, record for the page).

    A card whose picks and slips have all been decided moves to `settled` as tallies; the rest
    stay open and show as partial rows. A slip with a losing leg is lost even if other legs are
    still to play. Stakes are one unit; profit counts only picks with a recorded bookmaker price."""
    settled, still_open, rows, last = list(state.get("settled") or []), [], [], state.get("last")
    slips = {(w["start"], w["n"]): w for w in state.get("slips") or []}
    values = {(v["start"], v["m"], v["t"]): v for v in state.get("values") or []}
    in_play = []                      # the newest scored card's slips that are still alive
    recent = [{**pk, "start": (state.get("last") or {}).get("start")} for pk in (state.get("last") or {}).get("picks", [])]
    for snap in state.get("open") or []:
        start = date.fromisoformat(snap["start"])
        if start >= today:
            still_open.append(snap)
            continue
        row, detail = _score(snap, idx)
        if detail["pending"] and detail["start"] >= (in_play[0]["start"] if in_play else ""):
            in_play = detail["pending"]
        recent += [{**pk, "start": snap["start"]} for pk in detail["picks"]]
        for sl in detail["slips"]:
            slips[(snap["start"], sl["n"])] = {"start": snap["start"], "n": sl["n"], "g": sl["g"], "f": sl["f"],
                                               "o": sl.get("o"), "w": sl["w"], "p": next((x["p"] for x in snap["slips"] if x["n"] == sl["n"]), None),
                                               "legs": sl.pop("all_legs")}
        for pk in detail["picks"]:
            if pk["k"] == "value":
                values[(snap["start"], pk["m"], pk["t"])] = {**pk, "start": snap["start"]}
        pending = sum(row[k]["open"] for k in ("win", "value", "slips"))
        if detail["picks"] and (not last or detail["start"] >= last["start"]):
            last = {k: v for k, v in detail.items() if k != "pending"}
        if pending == 0 or (today - start).days > STALE_DAYS:
            settled.append(row)
        else:
            still_open.append(snap)
            rows.append({**row, "partial": True})
    settled = sorted({r["start"]: r for r in settled}.values(), key=lambda r: r["start"])[-KEEP:]
    cards = sorted(settled + rows, key=lambda r: r["start"])
    total = {"win": _tally(), "value": _tally(), "slips": _tally()}
    for r in cards:
        for k in total:
            for f in ("n", "w", "pred", "priced", "pl", "open"):
                total[k][f] = round(total[k][f] + r[k][f], 2)
    new_state = {"settled": settled, "open": still_open, "last": last,
                 "slips": _newest(slips.values()), "values": _newest(values.values())}
    seen, latest = set(), []
    for pk in sorted(recent, key=lambda x: (x["d"], x.get("start") or ""), reverse=True):     # newest matches first
        if (pk["m"], pk["t"]) not in seen:
            seen.add((pk["m"], pk["t"]))
            latest.append(pk)
    return new_state, {"cards": cards[-8:], "total": total, "last": last, "n_cards": len(cards),
                       "latest": latest[:LATEST], "in_play": in_play}
