"""Funds have no earnings report, so Aero never shows one for them (Yahoo or a stub may still return dates)."""
import market_data


class _Ticker:
    def __init__(self, sym):
        self.sym = sym

    def get_earnings_dates(self, limit=12):
        raise AssertionError(f"asked Yahoo for {self.sym} earnings")


class _YF:
    Ticker = _Ticker


def test_fund_has_no_earnings_date(monkeypatch):
    monkeypatch.setattr(market_data, "_yf", lambda: _YF())
    monkeypatch.setattr(market_data, "_get", lambda *a, **k: None)
    monkeypatch.setattr(market_data, "_set", lambda *a, **k: None)
    monkeypatch.setattr(market_data, "stock_quote", lambda t: {})
    for sym in ("VOO", "IVV", "IBIT", "voo"):
        assert market_data.stock_earnings(sym)["next_earnings"] is None
