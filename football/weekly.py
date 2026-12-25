"""Weekly parlay card pipeline.

The public results feed (openfootball) stopped updating on 20 Sept 2026, so results after that
live in a ledger (football/ledger/<LEAGUE>.csv) that grows each week from researched scores.

    python3 -m football.weekly gaps   --outdir DIR             # fixtures with no result yet
    python3 -m football.weekly ingest DIR                      # add DIR/<LEAGUE>_new_results.csv to ledger
    python3 -m football.weekly card   --outdir football/cards  # build card.json + parlay-card.html

`card` defaults to the 7 days starting today (league weekends plus midweek cup nights). Team news (<LEAGUE>_news.json, see
adjust.py) is applied when --news DIR is given.
"""

from __future__ import annotations

import argparse
import csv
import json
import shutil
import tempfile
from datetime import date, datetime, timedelta
from pathlib import Path

from . import data, weekend
from .leagues import season_start_year

ROOT = Path(__file__).parent
LEDGER = ROOT / "ledger"
TEMPLATE = ROOT / "templates" / "card.html"
LEAGUES = ["EPL", "LALIGA", "SERIEA", "BUNDESLIGA", "LIGUE1"]
HEADER = ["date", "home", "away", "home_goals", "away_goals", "league"]


def _d(s):
    return datetime.strptime(s, "%Y-%m-%d").date()


def next_friday(today: date) -> date:
    return today + timedelta(days=(4 - today.weekday()) % 7)


def _season_matches(lg: str, until: date):
    ms = data.load_league(lg, season_start_year(until), 1)
    if (LEDGER / f"{lg}.csv").exists():
        data.merge_results_csv(ms, str(LEDGER / f"{lg}.csv"), lg)
    return ms


def gaps(outdir: Path, until: date) -> dict[str, int]:
    outdir.mkdir(parents=True, exist_ok=True)
    counts = {}
    for lg in LEAGUES:
        ms = _season_matches(lg, until)
        miss = sorted((m for m in ms if not m.played and m.date < until), key=lambda m: m.date)
        with open(outdir / f"{lg}_gaps.csv", "w", newline="") as fh:
            w = csv.writer(fh)
            w.writerow(HEADER)
            for m in miss:
                w.writerow([m.date, m.home, m.away, "", "", lg])
        counts[lg] = len(miss)
    return counts


def ingest(src: Path) -> dict[str, int]:
    """Merge researched results into the ledger; a later row for the same pairing wins."""
    LEDGER.mkdir(exist_ok=True)
    added = {}
    for lg in LEAGUES:
        f = src / f"{lg}_new_results.csv"
        if not f.exists():
            continue
        path = LEDGER / f"{lg}.csv"
        rows = {}
        if path.exists():
            for r in csv.DictReader(open(path, encoding="utf-8-sig")):
                rows[(r["home"], r["away"], season_start_year(_d(r["date"])))] = r
        teams = {t for m in data.load_league(lg, season_start_year(date.today()), 1) for t in (m.home, m.away)}
        n = 0
        for r in csv.DictReader(open(f, encoding="utf-8-sig")):
            if not (r.get("home_goals", "").strip().isdigit() and r.get("away_goals", "").strip().isdigit()):
                continue
            if r["home"] not in teams or r["away"] not in teams:
                print(f"  skip {lg}: unknown team in {r['home']} v {r['away']}")
                continue
            key = (r["home"], r["away"], season_start_year(_d(r["date"])))
            rows[key] = {**{k: r[k] for k in HEADER[:5]}, "league": lg}
            n += 1
        with open(path, "w", newline="") as fh:
            w = csv.DictWriter(fh, HEADER)
            w.writeheader()
            for r in sorted(rows.values(), key=lambda r: (r["date"], r["home"])):
                w.writerow({k: r[k] for k in HEADER})
        added[lg] = n
    return added


def render(card: dict, out: Path) -> None:
    out.write_text(TEMPLATE.read_text().replace("__DATA__", json.dumps(slim(card), ensure_ascii=False,
                                                                       separators=(",", ":"))))


PAGE_PROBS = ("H", "D", "A", "O2.5")     # the only match probabilities the page shows


def slim(card: dict) -> dict:
    """The card as the page needs it: card.json keeps everything, the page drops what it never
    reads (most market probabilities, long decimals) so it loads quickly on a phone."""
    def clean(o):
        if isinstance(o, dict):
            return {k: clean(v) for k, v in o.items()}
        if isinstance(o, list):
            return [clean(v) for v in o]
        return round(o, 3) if isinstance(o, float) else o
    out = dict(card)
    out["matches"] = [{**m, "probs": {k: m["probs"][k] for k in PAGE_PROBS if k in m["probs"]}}
                      for m in card["matches"]]
    for m in out["matches"]:
        m.pop("base_xg", None)
    if out.get("record"):                       # the pick-by-pick detail is already in history.last
        out["record"] = {k: v for k, v in out["record"].items() if k != "last"}
    return clean(out)


LOOKAHEAD_DAYS = 28      # far enough to reach leagues on a winter break (Turkey resumes mid-January)


def add_record(card: dict, start: date, prev: Path | None, source: str) -> None:
    """Score earlier cards' picks and attach the track record (and the history that carries it
    forward) to this card."""
    from . import record
    state = record.load(prev)
    idx = {}
    if source == "espn":
        from . import espn
        keys = {x["l"] for s in state["open"] for x in s["picks"]} | \
               {l["l"] for s in state["open"] for sl in s["slips"] for l in sl["legs"]}
        keys &= set(espn.LEAGUES) | set(espn.CUPS)
        if keys:
            idx = record.results_index(espn.load_many(sorted(keys), start + timedelta(days=1), 12))
    # a newer build replaces an earlier card of the same week none of whose picks has been decided
    keep = []
    for s in state["open"]:
        row, _ = record._score(s, idx)
        decided = sum(row[k]["n"] for k in ("win", "value", "slips"))
        if s["start"] == start.isoformat() or (decided == 0 and (start - date.fromisoformat(s["start"])).days < 7):
            continue
        keep.append(s)
    state["open"] = keep
    state, rec = record.settle(state, idx, start)
    state["open"].append(record.snapshot(card))
    card["record"], card["history"] = rec, state
    record.save(state)


def card(start: date, days: int | None, outdir: Path, news: Path | None, source: str = "espn",
         leagues: list[str] | None = None, prev: Path | None = None) -> Path:
    """`days=None` (the default) puts each league's next round on the card, wherever it falls in
    the next three weeks; a number gives every match in that many days instead."""
    tmp = Path(tempfile.mkdtemp())
    for lg in LEAGUES:
        if (LEDGER / f"{lg}.csv").exists():
            shutil.copy(LEDGER / f"{lg}.csv", tmp / f"{lg}_results.csv")
        if news and (news / f"{lg}_news.json").exists():
            shutil.copy(news / f"{lg}_news.json", tmp / f"{lg}_news.json")
    outdir.mkdir(parents=True, exist_ok=True)
    js = outdir / "card.json"
    if leagues is None:
        from .espn import LEAGUES as ESPN_LEAGUES
        from .espn import CUPS
        leagues = (list(ESPN_LEAGUES) + list(CUPS)) if source == "espn" else LEAGUES
    weekend.main(["--research", str(tmp), "--start", start.isoformat(), "--days", str(days or LOOKAHEAD_DAYS),
                  "--out", str(js), "--source", source, "--leagues", ",".join(leagues)]
                 + ([] if days else ["--next-round"]))
    html = outdir / "parlay-card.html"
    data = json.loads(js.read_text())
    add_record(data, start, prev, source)
    js.write_text(json.dumps(data, ensure_ascii=False))
    render(data, html)
    return html


def main(argv=None):
    ap = argparse.ArgumentParser(prog="football.weekly", description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    g = sub.add_parser("gaps")
    g.add_argument("--outdir", type=Path, required=True)
    g.add_argument("--until", type=_d, default=date.today())
    i = sub.add_parser("ingest")
    i.add_argument("src", type=Path)
    c = sub.add_parser("card")
    c.add_argument("--start", type=_d)
    c.add_argument("--days", type=int, help="every match in this many days (default: each league's next round)")
    c.add_argument("--outdir", type=Path, default=ROOT / "cards")
    c.add_argument("--news", type=Path)
    c.add_argument("--source", choices=["espn", "openfootball"], default="espn")
    c.add_argument("--leagues", help="comma list of league keys (default: all for the source)")
    c.add_argument("--prev", type=Path, help="the previous card's HTML page, to carry its track record forward")
    a = ap.parse_args(argv)
    if a.cmd == "gaps":
        print(json.dumps(gaps(a.outdir, a.until)))
    elif a.cmd == "ingest":
        print(json.dumps(ingest(a.src)))
    else:
        start = a.start or date.today()   # each league's next round unless --days is given
        out = card(start, a.days, a.outdir / start.isoformat(), a.news, a.source,
                   a.leagues.split(",") if a.leagues else None, a.prev)
        print(f"card -> {out}")


if __name__ == "__main__":
    main()
