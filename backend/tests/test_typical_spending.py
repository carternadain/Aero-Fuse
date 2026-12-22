"""One answer to "what does a month cost", used by risk, the emergency fund and FIRE. No network."""
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import cashflow  # noqa: E402
import db  # noqa: E402


@pytest.fixture(autouse=True)
def fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "t.db")
    db.init_db()


def spend(d, amount):
    db.create_transaction({"date": d.isoformat(), "category": "food", "amount": amount, "kind": "expense", "merchant": "x"})


def test_nothing_recorded_is_none():
    assert cashflow.typical_spending()["amount"] is None


def test_average_of_full_months_only():
    this = date.today().replace(day=1)
    one = (this - timedelta(days=1)).replace(day=1)
    two = (one - timedelta(days=1)).replace(day=1)
    three = (two - timedelta(days=1)).replace(day=20)  # started partway through: left out
    spend(three, 10), spend(two, 2000), spend(one, 3000), spend(this, 9999)
    assert cashflow.typical_spending() == {"amount": 2500, "from": "recorded", "months": 2}


def test_your_own_number_wins():
    spend((date.today().replace(day=1) - timedelta(days=1)).replace(day=1), 3000)
    db.set_setting("monthly_expenses", "1800")
    assert cashflow.typical_spending()["amount"] == 1800
