"""Checking every hand-entered balance at once, and the nudge when they get old. No network."""
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import brief  # noqa: E402
import cashflow  # noqa: E402
import db  # noqa: E402

TODAY = date(2026, 12, 22)


@pytest.fixture(autouse=True)
def fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "t.db")
    db.init_db()


def acct(name, balance, kind="asset", category="cash"):
    return db.create_account({"name": name, "category": category, "kind": kind, "balance": balance})["id"]


def balances():
    return {a["name"]: a["balance"] for a in db.list_accounts()}


def test_saves_changes_and_marks_the_rest_checked():
    cash, card = acct("Checking", 5000), acct("Margin", 8300, "liability", "other")
    cashflow.setup(cash, None, 5000, TODAY)
    with db.conn() as c:
        c.execute("UPDATE accounts SET updated_at='2026-01-01T00:00:00+00:00'")
    cashflow.check_balances([{"id": cash, "balance": 4800.5}, {"id": card, "balance": None}], TODAY)
    assert balances() == {"Checking": 4800.5, "Margin": 8300}
    assert brief.old_balances(db.list_accounts()) is None
    with db.conn() as c:
        moves = c.execute("SELECT amount FROM cash_moves WHERE kind='adjust'").fetchall()
    assert [m["amount"] for m in moves] == [-199.5]


def test_all_or_nothing():
    a, b = acct("A", 1), acct("B", 2)
    for bad in ({"id": 999, "balance": 5}, {"id": b, "balance": -5}):
        with pytest.raises(cashflow.Invalid):
            cashflow.check_balances([{"id": a, "balance": 50}, bad], TODAY)
        assert balances() == {"A": 1, "B": 2}


def test_old_balances_names_the_oldest():
    now = datetime(2026, 12, 22, tzinfo=timezone.utc)
    ago = lambda d: (now - timedelta(days=d)).isoformat()  # noqa: E731
    rows = [{"name": "A", "balance": 5, "updated_at": ago(31)}, {"name": "B", "balance": 5, "updated_at": ago(90)},
            {"name": "New", "balance": 5, "updated_at": ago(3)}, {"name": "Empty", "balance": 0, "updated_at": ago(300)}]
    out = brief.old_balances(rows, now)
    assert out["text"] == "B and 1 more may be out of date" and out["sub"] == "Last checked 90 days ago"
    assert brief.old_balances(rows[2:], now) is None
