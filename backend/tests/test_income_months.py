"""The dividend bars cover the year they say they do."""
import sys
from datetime import date, datetime, timezone
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import extras  # noqa: E402

HELD = [{"kind": "stock", "symbol": "VOO", "qty": 10, "value": 6000, "label": "Roth"}]


def _at(monkeypatch, day, paid):
    class Now(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(day.year, day.month, day.day, 12, tzinfo=timezone.utc)
    monkeypatch.setattr(extras, "datetime", Now)
    monkeypatch.setattr(extras, "dividends", lambda sym: [(d, 2.0) for d in paid])
    return extras.income(HELD)


@pytest.mark.parametrize("day", [date(2026, 12, 22), date(2026, 12, 1), date(2027, 1, 31), date(2028, 2, 29)])
def test_quarterly_payer_shows_four_payments(monkeypatch, day):
    every = [f"{y}-{m:02d}-03" for y in range(day.year - 2, day.year + 1) for m in (3, 6, 9, 12)]
    paid = [d for d in every if d <= day.isoformat()][-4:]
    out = _at(monkeypatch, day, paid)
    bars = [m["amount"] for m in out["by_month"] if m["amount"]]
    assert len(out["by_month"]) in (12, 13)
    assert len(bars) == 4
    assert sum(bars) == pytest.approx(out["annual"])


def test_no_dividends_is_twelve_empty_months(monkeypatch):
    out = _at(monkeypatch, date(2026, 12, 22), [])
    assert len(out["by_month"]) == 12 and out["annual"] == 0
