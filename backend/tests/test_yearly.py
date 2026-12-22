"""Your year: facts only, and nothing when there isn't enough to say. No network."""
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import db  # noqa: E402
import yearly  # noqa: E402

NOW = datetime(2026, 12, 22, tzinfo=timezone.utc)
DAY = 86_400
JAN1 = datetime(2026, 1, 1, tzinfo=timezone.utc).timestamp()


@pytest.fixture(autouse=True)
def fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "t.db")
    db.init_db()


def snap(d, nw):
    with db.conn() as c:
        c.execute("INSERT INTO networth_snapshots (date, assets, liabilities, net_worth) VALUES (?,?,0,?)", (d.isoformat(), nw, nw))


def test_an_empty_account_has_no_facts():
    assert yearly.build(2026, {}, [], NOW)["facts"] == 0


def test_worth_uses_only_recorded_days_of_that_year():
    snap(date(2025, 12, 31), 1)
    for i in range(20):
        snap(date(2026, 8, 1) + timedelta(days=i), 1000 + (500 if i == 10 else i))
    w = yearly.build(2026, {}, [], NOW)["worth"]
    assert (w["since"], w["change"], w["pct"]) == ("2026-08-01", 19, 1.9)
    assert w["high"] == {"date": "2026-08-11", "value": 1500}
    assert w["line"][0] == 1000 and w["line"][-1] == 1019


def test_prices_skip_what_did_not_trade_all_year():
    full = [(JAN1 + i * DAY, 100 + i) for i in range(-3, 300)]
    late = [(JAN1 + i * DAY, 50 + i) for i in range(200, 300)]
    p = yearly.build(2026, {"OLD": full, "NEW": late}, [], NOW)["prices"]
    assert [r["symbol"] for r in p] == ["OLD"] and p[0]["pct"] == 299.0


def test_most_visited_place_ignores_rent_and_refunds():
    for i in range(12):
        db.create_transaction({"date": f"2026-{i % 12 + 1:02d}-01", "category": "rent", "amount": 1000, "kind": "expense", "merchant": "Landlord"})
    for i in range(9):
        db.create_transaction({"date": f"2026-05-{i + 1:02d}", "category": "food", "amount": 5, "kind": "expense", "merchant": "Starbucks"})
    s = yearly.build(2026, {}, [], NOW)["spending"]
    assert s["place"] == {"name": "Starbucks", "times": 9, "amount": 45}
    assert s["top"][0] == {"category": "rent", "amount": 12000}


def test_best_and_worst_day():
    line = [(JAN1 + i * DAY, v) for i, v in enumerate([100] * 10 + [150] + [150] * 5 + [90] + [90] * 5)]
    d = yearly.build(2026, {}, line, NOW)["days"]
    assert d["best"]["usd"] == 50 and d["worst"]["usd"] == -60


def test_month_never_mixes_recorded_and_estimated():
    dec1 = datetime(2026, 12, 1, tzinfo=timezone.utc).timestamp()
    line = [(dec1 + i * DAY, 9000 + i) for i in range(-5, 21)]
    snaps = [{"date": d, "net_worth": v} for d, v in [("2026-11-30", 100), ("2026-12-05", 120), ("2026-12-20", 110)]]
    m = yearly.month_worth(snaps, line, dec1, dec1 + 21 * DAY)
    assert (m["start"], m["end"], m["estimated"], m["since"]) == (100, 110, False, None)
    m = yearly.month_worth(snaps[1:], line, dec1, dec1 + 21 * DAY)
    assert (m["start"], m["since"]) == (120, "2026-12-05")
    m = yearly.month_worth([], line, dec1, dec1 + 21 * DAY)
    assert (m["start"], m["end"], m["estimated"]) == (8999, 9020, True)
    assert yearly.month_worth([], [], dec1, dec1 + DAY)["series"] == []
