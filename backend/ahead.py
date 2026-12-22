"""What's coming in the next two weeks, from every corner of the app in one list: paydays, bills, transfers,
auto-invest buys, earnings for stocks you own, options that expire, expected dividends and the big
economic reports. Also walks your cash forward through it, so a tight day shows up before it arrives.
"""

from __future__ import annotations

from datetime import date, timedelta

import autoinvest
import cashflow
import db
import econ_calendar
import exits
import extras
import market_data
import recurring

DAYS = 14
MAX_DAYS = 35  # as far as the Cash page plans
ORDER = {"in": 0, "out": 1, "move": 2, "expiry": 3, "earnings": 4, "dividend": 5, "economy": 6}


def _cash_events(cash: dict, today: date, end: date) -> list[dict]:
    """Planned money from the Cash page, or bills spotted in your transactions if Cash isn't set up."""
    go = {"tab": "wealth", "anchor": "sec-cash"}
    if cash["setup"]["account_id"] and cash["items"]:
        return [{"date": u["date"], "kind": "in" if u["type"] == "income" else "out" if u["type"] in ("bill", "debt") else "move",
                 "title": u["name"], "amount": u["amount"], "signed": u["signed"], "go": go}
                for u in cash["upcoming"] if u["date"] <= end.isoformat()]
    found = recurring.detect(db.list_transactions_since(800), today, db.get_recurring_overrides())
    return [{"date": u["date"], "kind": "in" if u["kind"] == "income" else "out", "title": u["merchant"],
             "amount": u["amount"], "approx": True, "go": {"tab": "wealth", "anchor": "sec-bills"}}
            for u in found["upcoming"] if today.isoformat() <= u["date"] <= end.isoformat()]


def _buys(cash_id: int | None, today: date, end: date) -> list[dict]:
    out = []
    for r in autoinvest.list_rules(today):
        if r["paused"]:
            continue
        for d in autoinvest.schedule_dates(r, end):
            if d <= today:
                continue
            e = {"date": d.isoformat(), "kind": "move", "title": f"Auto-invest {r['symbol']}", "amount": r["amount"],
                 "go": {"tab": "wealth", "anchor": "sec-autoinvest"}}
            if cash_id and r.get("cash_account_id") == cash_id and r.get("cash_from") and d.isoformat() >= r["cash_from"]:
                e["signed"] = -r["amount"]
            out.append(e)
    return out


def _market(holdings: list[dict], today: date, end: date, days: int) -> list[dict]:
    lo, hi, out = today.isoformat(), end.isoformat(), []
    reports: set[str] = set()
    for h in holdings:
        if h["kind"] == "stock" and not h.get("note"):
            reports.add(h["symbol"])
        elif h["kind"] == "option" and (m := exits.OCC.match(h["symbol"])):
            sym, yy, mm, dd = m.group(1), m.group(2), m.group(3), m.group(4)
            reports.add(sym)
            d = f"20{yy}-{mm}-{dd}"
            if lo <= d <= hi:
                out.append({"date": d, "kind": "expiry", "title": f"{h.get('display') or sym} expires",
                            "go": {"tab": "markets", "sub": "mine", "anchor": "sec-exits"}})
    for sym in sorted(reports):
        d = (market_data.stock_earnings(sym) or {}).get("next_earnings")
        if d and lo <= d <= hi:
            out.append({"date": d, "kind": "earnings", "title": f"{sym} earnings", "ticker": {"symbol": sym, "kind": "stock"}})
    for p in extras.income(holdings)["holdings"]:
        d = p["next_est"]
        if d and lo <= d <= hi and p["freq"]:
            out.append({"date": d, "kind": "dividend", "title": f"{p['symbol']} dividend",
                        "amount": round(p["annual"] / p["freq"], 2), "approx": True,
                        "go": {"tab": "wealth", "anchor": "sec-income"}})
    for e in econ_calendar.upcoming(days - 1, today):
        out.append({"date": e["date"], "kind": "economy", "title": e["event"], "approx": e["approx"],
                    "go": {"tab": "news", "anchor": "sec-econ"}})
    return out


def _walk(balance: float, events: list[dict]) -> dict | None:
    """The lowest your cash gets if everything planned happens. Day-to-day spending isn't in it."""
    if not any(e.get("signed") for e in events):
        return None
    low, low_day, run = balance, None, balance
    for d in sorted({e["date"] for e in events}):
        run += sum(e.get("signed") or 0 for e in events if e["date"] == d)
        if run < low - 0.005:
            low, low_day = run, d
    return {"low": round(low, 2), "low_date": low_day, "end": round(run, 2)}


def build(holdings: list[dict] | None, today: date | None = None, days: int = DAYS) -> dict:
    """`holdings=None` leaves the market out: just money in and out (for "Can I afford it?")."""
    today = today or cashflow.today_local()
    days = max(1, min(days, MAX_DAYS))
    end = today + timedelta(days=days - 1)
    cash = cashflow.build(today)
    events = _cash_events(cash, today, end) + _buys(cash["setup"]["account_id"], today, end)
    if holdings is not None:
        events += _market(holdings, today, end, days)
    events.sort(key=lambda e: (e["date"], ORDER[e["kind"]], -(e.get("amount") or 0), e["title"]))
    c = cash["cash"]
    return {"start": today.isoformat(), "days": days, "events": events,
            "cash": {"name": c["name"], "balance": c["balance"], "walk": _walk(c["balance"], events)} if c else None,
            "spending": cash["month"]["spending"], "left": cash["month"]["left"],
            "savings": round(sum(a["balance"] for a in cash["accounts"]
                                 if a["category"] == "cash" and a["kind"] == "asset" and not (c and a["id"] == c["id"])), 2)}
