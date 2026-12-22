"""Option contracts are marked at the middle of bid and ask, then at the last mark seen, then at the last trade."""
import pandas as pd
import pytest

import market_data

OCC = "NFLX280121C00069000"


class Chain:
    def __init__(self, rows):
        self.calls = pd.DataFrame(rows, columns=["contractSymbol", "bid", "ask", "lastPrice"])
        self.puts = self.calls.iloc[0:0]


def fake_yf(fast, rows, asked):
    class Ticker:
        def __init__(self, sym):
            self.sym = sym

        @property
        def fast_info(self):
            if isinstance(fast, Exception):
                raise fast
            return fast

        def option_chain(self, expiry):
            asked.append((self.sym, expiry))
            if rows is None:
                raise ValueError("no chain")
            return Chain(rows)

    class YF:
        pass
    YF.Ticker = Ticker
    return YF


@pytest.fixture(autouse=True)
def clean():
    market_data.clear_cache()
    yield
    market_data.clear_cache()


def test_an_old_trade_loses_to_the_current_offers(monkeypatch):
    """The BE call that showed $90.25 in Aero and $109.85 at the broker."""
    rows = [[OCC, 108.0, 111.7, 90.25]]
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf({"last_price": 90.25, "previous_close": 90.25}, rows, []))
    assert market_data.live_quote(OCC, "option") == {"price": 109.85, "change_1d": None}


def test_a_fresh_trade_still_gives_todays_change(monkeypatch):
    rows = [[OCC, 10.8, 11.2, 11.1]]
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf({"last_price": 11.1, "previous_close": 10.0}, rows, []))
    assert market_data.live_quote(OCC, "option") == {"price": 11.0, "change_1d": 10.0}


def test_the_last_middle_stands_while_the_market_is_closed(monkeypatch):
    fast = {"last_price": 90.25, "previous_close": 90.25}
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf(fast, [[OCC, 108.0, 111.7, 90.25]], []))
    market_data.live_quote(OCC, "option")
    market_data._cache.pop(f"live:option:{OCC}")  # the 3 minute cache expires
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf(fast, [[OCC, 0.0, 0.0, 90.25]], []))
    assert market_data.live_quote(OCC, "option") == {"price": 109.85, "change_1d": None}


def test_no_offers_uses_the_last_trade(monkeypatch):
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf({"last_price": 12.5, "previous_close": 10.0}, [], []))
    assert market_data.live_quote(OCC, "option") == {"price": 12.5, "change_1d": 25.0}


def test_no_history_falls_back_to_chain_midpoint(monkeypatch):
    asked = []
    rows = [["NFLX280121C00070000", 1.0, 2.0, 1.5], [OCC, 40.0, 44.0, 39.0]]
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf({"last_price": None, "previous_close": None}, rows, asked))
    q = market_data.live_quote(OCC, "option")
    assert q == {"price": 42.0, "change_1d": None}
    assert asked == [("NFLX", "2028-01-21")]


def test_chain_without_a_two_sided_quote_uses_last_trade(monkeypatch):
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf(KeyError("last_price"), [[OCC, 0.0, float("nan"), 39.0]], []))
    assert market_data.live_quote(OCC, "option")["price"] == 39.0


def test_keeps_the_last_mark_when_nothing_answers(monkeypatch):
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf({"last_price": 12.5, "previous_close": 10.0}, [], []))
    market_data.live_quote(OCC, "option")
    market_data._cache.pop(f"live:option:{OCC}")  # the 3 minute cache expires
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf({"last_price": float("nan"), "previous_close": None}, None, []))
    assert market_data.live_quote(OCC, "option") == {"price": 12.5, "change_1d": None}


def test_unknown_contract_has_no_price(monkeypatch):
    monkeypatch.setattr(market_data, "_yf", lambda: fake_yf({"last_price": None, "previous_close": None}, [], []))
    assert market_data.live_quote(OCC, "option") == {"price": None, "change_1d": None}


def test_a_coin_is_never_priced_as_the_stock_with_the_same_ticker(monkeypatch):
    """LIT is Lighter for a crypto holding; Yahoo's LIT is a lithium ETF."""
    class Down:
        ok = False

    monkeypatch.setattr(market_data.requests, "get", lambda *a, **k: Down())
    monkeypatch.setattr(market_data, "stock_quote", lambda t: {"price": 52.0})
    assert market_data.live_quote("LIT", "crypto") == {"price": None, "change_1d": None}
    assert market_data.spot_price("LIT") == 52.0  # signals keep the stock fallback
