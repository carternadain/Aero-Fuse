"""The next two weeks on Home: one list from cash, auto-invest, holdings and the economic calendar. No network."""
import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import ahead  # noqa: E402
import cashflow  # noqa: E402
import db  # noqa: E402
import econ_calendar  # noqa: E402
import extras  # noqa: E402
import market_data  # noqa: E402

TODAY = date(2026, 12, 28)


@pytest.fixture(autouse=True)
def quiet(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "t.db")
    db.init_db()
    market_data.clear_cache()
    monkeypatch.setattr(market_data, "stock_earnings",
                        lambda s: {"next_earnings": {"NVDA": "2026-12-30", "AAPL": "2027-01-28"}.get(s)})
    monkeypatch.setattr(extras, "dividends", lambda s: [])
    yield
    market_data.clear_cache()


def plan(balance, *items):
    a = db.create_account({"name": "Checking", "balance": balance, "kind": "asset", "category": "cash"})["id"]
    cashflow.setup(a, None, None, today=TODAY)
    for i in items:
        cashflow.create_item({"frequency": "monthly", "start_date": "2026-12-28", **i}, today=TODAY)


def test_empty_account_still_gets_the_economic_dates():
    r = ahead.build([], TODAY)
    assert r["cash"] is None
    assert [(e["date"], e["title"]) for e in r["events"]] == [("2027-01-08", "Jobs report")]


def test_everything_lands_in_one_sorted_list():
    plan(2000, {"name": "Rent", "type": "bill", "amount": 1500, "day": 1, "category": "rent"},
         {"name": "Paycheck", "type": "income", "amount": 900, "day": 5})
    r = ahead.build([{"kind": "stock", "symbol": "NVDA", "qty": 1, "value": 1}, {"kind": "stock", "symbol": "AAPL", "qty": 1, "value": 1},
                     {"kind": "option", "symbol": "SOFI270108C00030000", "display": "SOFI $30 call", "qty": 1}], TODAY)
    assert [(e["date"], e["kind"]) for e in r["events"]] == [
        ("2026-12-30", "earnings"), ("2027-01-01", "out"), ("2027-01-05", "in"), ("2027-01-08", "expiry"), ("2027-01-08", "economy")]


def test_cash_walk_finds_the_tight_day():
    plan(2000, {"name": "Rent", "type": "bill", "amount": 1500, "day": 1, "category": "rent"},
         {"name": "Paycheck", "type": "income", "amount": 900, "day": 5})
    assert ahead.build([], TODAY)["cash"]["walk"] == {"low": 500, "low_date": "2027-01-01", "end": 1400}


def test_money_only_skips_the_market_and_looks_further_out():
    plan(2000, {"name": "Rent", "type": "bill", "amount": 1500, "day": 1, "category": "rent"})
    db.create_account({"name": "Savings", "balance": 800, "kind": "asset", "category": "cash"})
    r = ahead.build(None, TODAY, 90)
    assert r["days"] == 35 and [e["title"] for e in r["events"]] == ["Rent", "Rent"][:len(r["events"])]
    assert r["savings"] == 800


def test_published_dates_run_through_2027_and_skip_the_strategy_meeting():
    days = {e["date"]: e for e in econ_calendar.upcoming(365, date(2027, 1, 1))}
    assert days["2027-01-27"]["event"] == "Fed rate decision"
    assert "2027-01-01" not in days          # a holiday: the jobs report moves to the 8th
    assert not days["2027-01-08"]["approx"]
    assert not any(d.startswith("2027-10") and e["event"] == "Fed rate decision" for d, e in days.items())


def test_dates_past_the_published_lists_are_marked_approximate():
    later = econ_calendar.upcoming(40, date(2028, 2, 1))
    assert later and all(e["approx"] for e in later)
