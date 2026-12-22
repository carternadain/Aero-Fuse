"""Your year: the handful of facts worth telling from everything Aero already recorded.

Only facts. Net worth comes from recorded days (never the estimated ones), a holding's year is its price,
and anything there isn't enough data for is left out rather than guessed.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from datetime import datetime, timezone

import db
import recurring

ROUTINE = {"rent", "subscriptions", "savings", "transfer", "debt", "utilities"}  # not somewhere you "went"
MIN_DAYS = 14


def _worth(year: str, snaps: list[dict]) -> dict | None:
    rows = [s for s in snaps if s["date"].startswith(year)]
    if len(rows) < MIN_DAYS:
        return None
    first, last, high = rows[0], rows[-1], max(rows, key=lambda r: r["net_worth"])
    a, b = first["net_worth"], last["net_worth"]
    step = max(1, len(rows) // 120)
    keep = sorted({*range(0, len(rows), step), rows.index(high), len(rows) - 1})
    line = [rows[i] for i in keep]
    return {"since": first["date"], "start": round(a, 2), "end": round(b, 2), "change": round(b - a, 2),
            "pct": round((b / a - 1) * 100, 1) if a > 0 else None,
            "high": {"date": high["date"], "value": round(high["net_worth"], 2)},
            "line": [round(r["net_worth"], 2) for r in line]}


def _days(points: list[tuple[float, float]], t0: float, t1: float) -> dict | None:
    """Best and worst day of what you hold now, from its daily line."""
    days = [(t, p) for t, p in points if t0 <= t < t1]
    if len(days) < MIN_DAYS:
        return None
    moves = [(days[i][0], days[i][1] - days[i - 1][1]) for i in range(1, len(days))]
    best, worst = max(moves, key=lambda m: m[1]), min(moves, key=lambda m: m[1])
    day = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%Y-%m-%d")  # noqa: E731
    return {"best": {"date": day(best[0]), "usd": round(best[1], 2)}, "worst": {"date": day(worst[0]), "usd": round(worst[1], 2)}}


def _prices(series: dict[str, list[tuple[float, float]]], t0: float, t1: float) -> list[dict]:
    """How each thing you own did this year, by price alone. Skips anything that didn't trade all year."""
    out = []
    for sym, pts in series.items():
        inside = [(t, p) for t, p in pts if t0 - 7 * 86_400 <= t < t1]
        if len(inside) < 2 or inside[0][0] > t0 + 14 * 86_400 or not inside[0][1]:
            continue
        before = [p for t, p in inside if t <= t0]
        start = before[-1] if before else inside[0][1]
        out.append({"symbol": sym, "pct": round((inside[-1][1] / start - 1) * 100, 1)})
    return sorted(out, key=lambda r: -r["pct"])


def _spending(year: str) -> dict | None:
    tx = [t for t in db.list_transactions_since(800) if t["date"].startswith(year) and t["kind"] == "expense"]
    if len(tx) < 20:
        return None
    by_cat: dict[str, float] = defaultdict(float)
    visits: Counter = Counter()
    paid: dict[str, float] = defaultdict(float)
    for t in tx:
        by_cat[t["category"]] += t["amount"]
        name = recurring.merchant_of(t)
        if name and t["amount"] > 0 and t["category"] not in ROUTINE:
            visits[name] += 1
            paid[name] += t["amount"]
    top = sorted(by_cat.items(), key=lambda kv: -kv[1])
    place = max(visits, key=lambda k: (visits[k], paid[k])) if visits else None
    return {"total": round(sum(by_cat.values()), 2), "months": len({t["date"][:7] for t in tx}), "since": min(t["date"] for t in tx),
            "top": [{"category": k, "amount": round(v, 2)} for k, v in top[:4] if v > 0],
            "place": {"name": place, "times": visits[place], "amount": round(paid[place], 2)} if place and visits[place] >= 5 else None}


def _auto(year: str) -> dict | None:
    with db.conn() as c:
        r = c.execute("SELECT count(*) n, count(DISTINCT sched_date) d, coalesce(sum(amount),0) amt FROM autoinvest_fills "
                      "WHERE status IN ('filled','existing') AND sched_date LIKE ?", (f"{year}-%",)).fetchone()
    return {"buys": r["n"], "days": r["d"], "amount": round(r["amt"], 2)} if r["n"] >= 3 else None


def month_worth(snaps: list[dict], line: list[tuple[float, float]], t0: float, t1: float) -> dict:
    """A month's net worth from one source only. Recorded days when there are enough of them; otherwise the line
    estimated from today's holdings. Mixing the two makes jumps that never happened."""
    at = lambda d: datetime.strptime(d, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp()  # noqa: E731
    days = [(at(s["date"]), s["net_worth"]) for s in snaps if t0 - 4 * 86_400 <= at(s["date"]) < t1]
    before = [d for d in days if d[0] <= t0]
    days = before[-1:] + [d for d in days if d[0] > t0]
    estimated = len(days) < 2
    if estimated:
        inside = [p for p in line if t0 <= p[0] < t1]
        days = [p for p in line if p[0] < t0][-1:] + inside if inside else []
    if len(days) < 2:
        return {"start": None, "end": None, "since": None, "estimated": False, "series": []}
    late = not estimated and not before and days[0][0] > t0 + 86_400
    return {"start": days[0][1], "end": days[-1][1], "estimated": estimated, "series": days,
            "since": datetime.fromtimestamp(days[0][0], timezone.utc).strftime("%Y-%m-%d") if late else None}


def build(year: int, series: dict[str, list[tuple[float, float]]], line: list[tuple[float, float]],
          now: datetime | None = None, snaps: list[dict] | None = None) -> dict:
    """`series`: daily prices by symbol for what's owned. `line`: the daily value of today's holdings.
    `snaps`: the recorded days, when the caller has a fresher today than the saved one."""
    now = now or datetime.now(timezone.utc)
    t0 = datetime(year, 1, 1, tzinfo=timezone.utc).timestamp()
    t1 = min(datetime(year + 1, 1, 1, tzinfo=timezone.utc).timestamp(), now.timestamp())
    y = str(year)
    out = {"year": year, "complete": now.year > year, "worth": _worth(y, db.list_snapshots() if snaps is None else snaps), "days": _days(line, t0, t1),
           "prices": _prices(series, t0, t1), "spending": _spending(y), "auto": _auto(y)}
    out["facts"] = sum(bool(out[k]) for k in ("worth", "days", "prices", "spending", "auto"))
    return out
