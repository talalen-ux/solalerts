"""Playing style from match stats: pressing intensity and pace.

  press (PPDA-like)  opponent passes per defensive action (tackles + interceptions + fouls),
                     averaged over a team's recent matches. LOWER = more intense pressing.
                     It uses all passes, not only those in the opponent's build-up zone, so it
                     is an approximation of the published PPDA.
  pace               shots per match in the team's games, both sides combined.

Both are turned into percentiles within the team's league (0-100; for press, 100 = most intense).
"""

from __future__ import annotations

WINDOW = 10


def match_style(stats: dict, team: str, opp: str) -> dict | None:
    a, b = stats.get(team), stats.get(opp)
    if not a or not b:
        return None
    actions = a.get("totalTackles", 0) + a.get("interceptions", 0) + a.get("foulsCommitted", 0)
    if actions <= 0 or "totalPasses" not in b or "totalShots" not in a or "totalShots" not in b:
        return None
    return {"ppda": b["totalPasses"] / actions, "pace": a["totalShots"] + b["totalShots"],
            "poss": a.get("possessionPct")}


def team_style(logs) -> dict | None:
    """logs: [{ppda, pace, poss}] for a team's recent matches, oldest first."""
    logs = [x for x in logs if x][-WINDOW:]
    if len(logs) < 5:
        return None
    n = len(logs)
    return {"ppda": sum(x["ppda"] for x in logs) / n, "pace": sum(x["pace"] for x in logs) / n, "n": n}


def percentiles(styles: dict) -> dict:
    """{team: style} -> adds press_pct (100 = most intense press) and pace_pct within the group."""
    teams = [t for t, s in styles.items() if s]
    if len(teams) < 4:
        return styles
    by_press = sorted(teams, key=lambda t: -styles[t]["ppda"])      # high ppda = low press first
    by_pace = sorted(teams, key=lambda t: styles[t]["pace"])
    k = len(teams) - 1
    for i, t in enumerate(by_press):
        styles[t]["press_pct"] = round(100 * i / k)
    for i, t in enumerate(by_pace):
        styles[t]["pace_pct"] = round(100 * i / k)
    for t in teams:
        s = styles[t]
        s["quadrant"] = ("High pace" if s["pace_pct"] >= 50 else "Low pace") + " · " + \
                        ("high press" if s["press_pct"] >= 50 else "low press")
    return styles
