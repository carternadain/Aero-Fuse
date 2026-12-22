"""The ticker page says things in plain words, and its headlines never spend an AI key."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import extras  # noqa: E402
import main  # noqa: E402
import market_data  # noqa: E402
import news  # noqa: E402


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


def test_headlines_newest_first_without_ai(monkeypatch):
    asked = {}

    def fake(queries, per_symbol=4):
        asked.update(queries)
        return [{"id": "a", "title": "Old", "published": "Mon, 21 Dec 2026 09:00:00 GMT"},
                {"id": "b", "title": "New", "published": "Tue, 22 Dec 2026 09:00:00 GMT"}]
    monkeypatch.setattr(news, "get_news_queries", fake)
    monkeypatch.setattr(main.claude_ai, "score_headlines", lambda items: (_ for _ in ()).throw(AssertionError("spent a key")))
    out = main.get_ticker_news("sol", "crypto")
    assert [i["title"] for i in out["items"]] == ["New", "Old"]
    assert asked == {"SOL": "Solana crypto"}
