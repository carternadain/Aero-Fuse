"""One month's net worth for the monthly report."""

from datetime import datetime, timezone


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
