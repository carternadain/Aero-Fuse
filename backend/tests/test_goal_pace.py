"""When a goal gets reached: cash only grows by what's set aside, investments can grow. No network."""
import sys
from datetime import date
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import autoinvest  # noqa: E402
import cashflow  # noqa: E402
import db  # noqa: E402
import extras  # noqa: E402
import main  # noqa: E402

PLAN = {"monthly_you": 0, "monthly_match": 0, "by_bucket": {}}


def rule(amount, frequency="monthly", start="2026-01-05", **kw):
    return {"amount": amount, "frequency": frequency, "day": int(start[-2:]), "start_date": start, "end_date": None} | kw


@pytest.fixture(autouse=True)
def fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "t.db")
    db.init_db()
    monkeypatch.setattr(cashflow, "safe_sync", lambda *a, **k: None)
    monkeypatch.setattr(main, "_goal_values", lambda: {"net_worth": 50_000.0, "invested": 40_000.0, "cash": 10_000.0})
    monkeypatch.setattr(autoinvest, "list_rules", lambda: [rule(600)])
    monkeypatch.setattr(main, "get_contributions", lambda: PLAN)
    monkeypatch.setattr(db, "list_accounts", lambda: [
        {"id": 1, "kind": "asset", "category": "cash", "balance": 10_000.0},
        {"id": 2, "kind": "asset", "category": "retirement", "balance": 5_000.0}])


def goal(monkeypatch, monthly, **g):
    monkeypatch.setattr(cashflow, "account_monthly", lambda i: monthly if i == 1 else 0.0)
    monkeypatch.setattr(extras, "goals", lambda: [{"id": "a", "name": "x", "target": 12_000, "date": None, **g}])
    return main.get_goals()["goals"][0]


@pytest.mark.parametrize("which", [{"metric": "cash"}, {"account_id": 1}])
def test_cash_goal_counts_only_whats_set_aside(monkeypatch, which):
    g = goal(monkeypatch, 400.0, **which)
    assert g["eta_months"] == 5 and g["assumed_growth"] == 0


def test_cash_goal_with_nothing_set_aside_has_no_date(monkeypatch):
    assert goal(monkeypatch, 0.0, metric="cash")["eta_date"] is None


def test_savings_plan_cash_wins_over_cash_items(monkeypatch):
    monkeypatch.setattr(main, "get_contributions", lambda: {"monthly_you": 900, "monthly_match": 100, "by_bucket": {"cash": 200}})
    assert goal(monkeypatch, 400.0, metric="cash")["eta_months"] == 10
    assert main._goal_monthly("invested") == 800 and main._goal_monthly("net_worth") == 1000


def test_no_savings_plan_uses_auto_invest(monkeypatch):
    goal(monkeypatch, 400.0, metric="net_worth")
    assert main._goal_monthly("invested") == 600 and main._goal_monthly("net_worth") == 1000


def test_retirement_account_still_grows(monkeypatch):
    assert goal(monkeypatch, 0.0, account_id=2)["assumed_growth"] == 0.07


def test_auto_invest_counts_when_the_plan_misses_some(monkeypatch):
    """A $625 plan next to $1,275 of auto-invest (Roth and 401(k)) is $1,275, not $625 and not both."""
    monkeypatch.setattr(main, "get_contributions", lambda: {"monthly_you": 625, "monthly_match": 0, "by_bucket": {"roth": 625}})
    monkeypatch.setattr(autoinvest, "list_rules", lambda: [rule(325), rule(325, start="2026-01-20"), rule(625, start="2026-01-17")])
    goal(monkeypatch, 0.0, metric="net_worth")
    assert main._goal_monthly("invested") == 1275 and main._goal_monthly("net_worth") == 1275


def test_monthly_ahead_counts_real_dates():
    t = date(2026, 12, 24)
    once = rule(625, start="2027-01-17", end_date="2027-01-17")
    then = rule(625, start="2027-02-17")
    assert autoinvest.monthly_ahead(once, t) + autoinvest.monthly_ahead(then, t) == 625
    assert autoinvest.monthly_ahead(rule(325, start="2027-01-05"), t) == 325
    assert autoinvest.monthly_ahead(rule(60, "biweekly", "2026-12-25", day=4), t) == 135
    assert autoinvest.monthly_ahead(rule(100, end_date="2026-12-01"), t) == 0
    assert autoinvest.monthly_ahead(rule(100, paused=True), t) == 0
