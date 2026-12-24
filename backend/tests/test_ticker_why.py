"""The ticker page says things in plain words."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import extras  # noqa: E402
import market_data  # noqa: E402


def _why(monkeypatch, closes, earn=None):
    monkeypatch.setattr(extras, "_closes", lambda kind, sym: closes)
    monkeypatch.setattr(market_data, "live_quote", lambda sym, kind: {"price": closes[-1] if closes else None})
    monkeypatch.setattr(market_data, "stock_earnings", lambda sym: earn)
    monkeypatch.setattr(extras.db, "list_levels", lambda: [])
    return extras.why("stock", "NVDA")


def _text(w):
    return " ".join(r["text"] for r in w["reasons"])


def test_steady_climb_reads_as_trending_up(monkeypatch):
    t = _text(_why(monkeypatch, [100 + i * 0.5 for i in range(252)]))
    assert "Trending up:" in t and "above its average price of the last 200 days" in t
    assert "At or near its highest price in a year." in t


def test_drop_after_a_strong_stretch(monkeypatch):
    t = _text(_why(monkeypatch, [100 + i for i in range(240)] + [150.0] * 5))
    assert "Losing ground:" in t and "below its average" in t


def test_no_jargon(monkeypatch):
    w = _why(monkeypatch, [100 + i * 0.5 for i in range(252)], {"target_mean": 270.0, "bias": "bullish"})
    for word in ("RSI", "golden", "death", "overbought", "oversold", "52-week", "±"):
        assert word not in _text(w)
    assert "Analysts expect about" in _text(w) and "above today" in _text(w)


def test_no_history_is_not_an_error(monkeypatch):
    w = _why(monkeypatch, [])
    assert w["reasons"] == [] and w["score"] is None
