"""Your year and the monthly report end on the net worth Home shows, not on a save from an hour ago."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import db  # noqa: E402
import main  # noqa: E402


@pytest.fixture(autouse=True)
def fresh(tmp_path, monkeypatch):
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "t.db")
    db.init_db()


def _live(monkeypatch, value, holdings):
    monkeypatch.setattr(main, "valued_holdings", lambda: {"holdings": holdings, "value": value})


def test_today_is_live_and_the_saved_day_is_untouched(monkeypatch):
    db.take_snapshot(1000)
    _live(monkeypatch, 1250, [{"value": 1250}, {"value": None}])  # one holding without a price, like Home allows
    assert [d["net_worth"] for d in main._recorded_days()] == [1250]
    assert [d["net_worth"] for d in db.list_snapshots()] == [1000]


def test_no_prices_at_all_keeps_the_saved_day(monkeypatch):
    db.take_snapshot(1000)
    _live(monkeypatch, 0, [{"value": None}])
    assert [d["net_worth"] for d in main._recorded_days()] == [1000]


def test_nothing_recorded_stays_nothing(monkeypatch):
    _live(monkeypatch, 500, [{"value": 500}])
    assert main._recorded_days() == []
