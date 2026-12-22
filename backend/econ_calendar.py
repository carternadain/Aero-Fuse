"""Curated US macro calendar: the high-impact events a swing trader shouldn't trade into.

Free and dependency-free. The dates below are the published ones: rate decisions from the Fed, the jobs
report and CPI from the Bureau of Labor Statistics. Past the end of a list, the jobs report falls back to
the first Friday of the month and CPI to mid-month, both marked approximate.
"""

from __future__ import annotations

from datetime import date, timedelta

# Decision day (the second day of the meeting). federalreserve.gov/monetarypolicy/fomccalendars.htm
# October 26-27, 2027 is left out on purpose: that meeting is about strategy and sets no rate.
FOMC = ["2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
        "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-11-17"]
# bls.gov/schedule/news_release/empSit.htm and cpi.htm
JOBS = ["2026-11-06", "2026-12-04", "2027-01-08", "2027-02-05", "2027-03-05", "2027-04-02", "2027-05-07", "2027-06-04",
        "2027-07-02", "2027-08-06", "2027-09-03", "2027-10-08", "2027-11-05", "2027-12-03"]
CPI = ["2026-11-10", "2026-12-10", "2027-01-13", "2027-02-11", "2027-03-10", "2027-04-13", "2027-05-12", "2027-06-10",
       "2027-07-14", "2027-08-11", "2027-09-14", "2027-10-14", "2027-11-10", "2027-12-10"]


def _first_friday(year: int, month: int) -> date:
    d = date(year, month, 1)
    return d + timedelta(days=(4 - d.weekday()) % 7)


def upcoming(days_ahead: int = 45, today: date | None = None) -> list[dict]:
    today = today or date.today()
    horizon = today + timedelta(days=days_ahead)
    events: list[dict] = []

    for s in FOMC:
        d = date.fromisoformat(s)
        if today <= d <= horizon:
            events.append({"date": s, "event": "Fed rate decision", "impact": "high",
                           "approx": False, "note": "Interest rates and a press conference (2pm ET)"})

    y, m = today.year, today.month
    for _ in range(days_ahead // 28 + 2):
        month = f"{y}-{m:02d}"
        jobs = next((d for d in JOBS if d.startswith(month)), None)
        nfp = date.fromisoformat(jobs) if jobs else _first_friday(y, m)
        if today <= nfp <= horizon:
            events.append({"date": nfp.isoformat(), "event": "Jobs report", "impact": "high",
                           "approx": not jobs, "note": "New jobs and the unemployment rate (8:30am ET)"})
        known = next((d for d in CPI if d.startswith(month)), None)
        cpi = date.fromisoformat(known) if known else date(y, m, 13)
        if today <= cpi <= horizon:
            events.append({"date": cpi.isoformat(), "event": "CPI inflation", "impact": "high",
                           "approx": not known, "note": "How fast prices are rising (8:30am ET)"})
        m += 1
        if m > 12:
            m, y = 1, y + 1

    events.sort(key=lambda e: e["date"])
    return events
