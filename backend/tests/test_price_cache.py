"""Pages never wait for a price they have seen, and prices survive a restart."""
import json
import threading
import time

import pytest

import charts
import market_data


@pytest.fixture(autouse=True)
def clean(tmp_path, monkeypatch):
    monkeypatch.setattr(market_data, "CACHE_FILE", tmp_path / "price_cache.json")
    market_data.clear_cache()
    yield
    market_data.clear_cache()


def age(key, seconds):
    t, v = market_data._cache[key]
    market_data._cache[key] = (t - seconds, v)


def wait_for(check):
    end = time.time() + 5
    while not check() and time.time() < end:
        time.sleep(0.01)
    assert check()


def coin(monkeypatch, prices, gate=None):
    calls = []

    class R:
        ok = True

        def json(self):
            return {"last": prices[min(len(calls), len(prices)) - 1], "open": 1}

    def get(url, **kw):
        calls.append(url)
        if gate:
            gate.wait(5)
        return R()
    monkeypatch.setattr(market_data.requests, "get", get)
    return calls


def test_a_page_gets_the_last_price_while_a_fresh_one_loads(monkeypatch):
    calls = coin(monkeypatch, [100, 110])
    assert market_data.live_quote("BTC", "crypto")["price"] == 100
    age("live:crypto:BTC", 600)
    assert market_data.live_quote("BTC", "crypto")["price"] == 100
    wait_for(lambda: market_data.live_quote("BTC", "crypto")["price"] == 110)
    assert len(calls) == 2


def test_the_warmer_and_very_old_prices_wait_for_the_fresh_one(monkeypatch):
    coin(monkeypatch, [100, 110, 120])
    market_data.live_quote("BTC", "crypto")
    age("live:crypto:BTC", 600)
    with market_data.refreshing(0.5):
        assert market_data.live_quote("BTC", "crypto")["price"] == 110
    age("live:crypto:BTC", 2 * 3600)
    assert market_data.live_quote("BTC", "crypto")["price"] == 120


def test_callers_at_the_same_moment_share_one_fetch(monkeypatch):
    gate = threading.Event()
    calls = coin(monkeypatch, [100], gate)
    got = []
    ts = [threading.Thread(target=lambda: got.append(market_data.live_quote("BTC", "crypto")["price"])) for _ in range(5)]
    for t in ts:
        t.start()
    gate.set()
    for t in ts:
        t.join()
    assert got == [100] * 5 and len(calls) == 1


def test_a_line_nobody_has_is_not_fetched_on_every_request(monkeypatch):
    calls = []
    monkeypatch.setattr(charts, "_coinbase", lambda *a: calls.append(a) or [])
    assert charts.series("crypto", "NOPE", "1D") == []
    assert charts.series("crypto", "NOPE", "1D") == []
    assert len(calls) == 1


def test_prices_survive_a_restart_with_their_age():
    market_data._set("live:crypto:BTC", {"price": 100.0, "change_1d": 1.0})
    market_data._set("chart:crypto:BTC:1D", [(1.0, 2.0), (3.0, 4.0)])
    market_data._set("brief:x", {"private": True})
    age("live:crypto:BTC", 600)
    market_data.save_cache()
    market_data.clear_cache()
    assert market_data.load_cache() == 2
    assert market_data._get("live:crypto:BTC", 180) is None      # still old
    assert market_data._get("live:crypto:BTC", 900)["price"] == 100.0
    assert market_data._get("chart:crypto:BTC:1D", 60) == [(1.0, 2.0), (3.0, 4.0)]


@pytest.mark.parametrize("text", ["", "[1]", '{"live:x": 5}', json.dumps({"live:x": ["a", 1]})])
def test_a_damaged_file_is_ignored(text):
    market_data.CACHE_FILE.write_text(text)
    assert market_data.load_cache() == 0
