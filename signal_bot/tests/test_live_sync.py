"""LIVE mode against a fake Toobit that speaks the raw futures API (contracts, STOP orders,
BUY_OPEN/SELL_CLOSE sides, userTrades). Checks that the bot books what really filled."""
import itertools

import pytest

ccxt = pytest.importorskip("ccxt")

import config  # noqa: E402
import engine  # noqa: E402
import exchange  # noqa: E402
import live  # noqa: E402


class FakeToobit:
    """Fills market orders at once, limits and stops when the price crosses them."""
    FEE = 0.0006

    def __init__(self, price, cs=0.001):
        self.px, self.cs = price, cs
        self.ids = itertools.count(1000)
        self.orders: dict[str, dict] = {}
        self.trades: list[dict] = []
        self.t = 1_765_000_000_000

    # ccxt bits the bot uses
    def load_markets(self): pass
    def market(self, sym): return {"id": sym.split("/")[0] + "-SWAP-USDT", "contractSize": self.cs}
    def price_to_precision(self, sym, p): return f"{p:.4f}"
    def fetch_ticker(self, sym): return {"last": self.px}
    def set_leverage(self, *a): pass

    # raw endpoints
    def privatePostApiV1FuturesOrder(self, r):
        oid = str(next(self.ids))
        o = dict(r, orderId=oid, quantity=float(r["quantity"]))
        self.orders[oid] = o
        if o.get("priceType") == "MARKET":
            self._fill(o, self.px)
        return {"orderId": oid}

    def privateDeleteApiV1FuturesOrder(self, r):
        o = self.orders.get(r["orderId"])
        if not o or (o["type"] == "STOP") != (r["type"] == "STOP"):
            raise ccxt.OrderNotFound("no such order")
        del self.orders[r["orderId"]]

    def privateGetApiV1FuturesOpenOrders(self, r):
        return [o for o in self.orders.values() if (o["type"] == "STOP") == (r["type"] == "STOP")]

    def privateGetApiV1FuturesUserTrades(self, r):
        return [x for x in self.trades if int(x["time"]) >= r["startTime"]]

    def privateGetApiV1FuturesPositions(self, r):
        out = {}
        for x in self.trades:
            long = x["side"] in ("BUY_OPEN", "SELL_CLOSE")
            sign = 1 if x["side"].endswith("OPEN") else -1
            out["LONG" if long else "SHORT"] = out.get("LONG" if long else "SHORT", 0) + sign * float(x["qty"])
        return [{"side": k, "position": str(v)} for k, v in out.items()]

    # simulation
    def _fill(self, o, price, qty=None):
        self.t += 1000
        q = qty or o["quantity"]
        self.trades.append({"id": str(next(self.ids)), "orderId": o["orderId"], "side": o["side"],
                            "price": str(price), "qty": str(q), "time": str(self.t),
                            "commission": str(q * self.cs * price * self.FEE)})
        self.orders.pop(o["orderId"], None)

    def move(self, price):
        """Price goes to `price`; resting orders it crosses fill (stops at their trigger)."""
        lo, hi = sorted((self.px, price))
        self.px = price
        for o in list(self.orders.values()):
            level = float(o.get("stopPrice") or o.get("price") or 0)
            if lo <= level <= hi:
                self._fill(o, level)

    def manual(self, side, contracts, kind="market", price=None, stop=None):
        """You, in the Toobit app."""
        r = {"side": side, "quantity": str(contracts), "type": "STOP" if stop else "LIMIT"}
        if kind == "market":
            r["priceType"] = "MARKET"
        if stop:
            r["stopPrice"] = str(stop)
        return self.privatePostApiV1FuturesOrder(r)["orderId"]


@pytest.fixture
def setup(monkeypatch):
    monkeypatch.setattr(config, "MODE", "LIVE")

    def make(price=100.0, direction="long", stop=90.0, tps=(110, 120, 130, 140, 150), notional=1000, **kw):
        fake = FakeToobit(price, **kw)
        ex = exchange.Exchange(fake)
        t = engine.build_trade("BTC", direction, price, stop, list(tps), notional_usdt=notional,
                               leverage=5, trail="ladder", mode="LIVE")
        t.created_at = engine.dt.datetime.fromtimestamp(fake.t / 1000, engine.dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        ex.open(t)
        live.sync(ex, t, settle=True, sleep=lambda s: None)
        return fake, ex, t
    return make


def sync(ex, t):
    return live.sync(ex, t, sleep=lambda s: None)


def stops_on(fake):
    return [(o["side"], float(o["stopPrice"]), o["quantity"]) for o in fake.orders.values() if o["type"] == "STOP"]


def test_entry_fill_places_a_real_stop_and_tps(setup):
    fake, ex, t = setup()
    assert t.status == "open" and t.entries[0].fill_price == 100.0
    assert t.open_qty == pytest.approx(10.0)                 # 1000 USDT / 100 = 10 BTC = 10000 contracts
    assert stops_on(fake) == [("SELL_CLOSE", 90.0, 10000.0)]  # a STOP order, not a market order
    tps = sorted(float(o["price"]) for o in fake.orders.values() if o["type"] == "LIMIT")
    assert tps == [110, 120, 130, 140, 150]


def test_tp_fills_trail_the_stop_on_toobit(setup):
    fake, ex, t = setup()
    fake.move(111)
    ev = sync(ex, t)
    assert any("TP1 hit at 110" in e for e in ev)
    assert t.stop == pytest.approx(100.0)                     # ladder: stop to entry
    assert stops_on(fake) == [("SELL_CLOSE", 100.0, 8000.0)]  # re-placed for what is open
    fake.move(121)
    sync(ex, t)
    assert stops_on(fake)[0][1] == 110.0


def test_stop_fill_closes_with_real_price_and_fees(setup):
    fake, ex, t = setup()
    fake.move(89)
    ev = sync(ex, t)
    assert t.status == "closed" and t.exit_reason == "stop" and t.exit_price == 90.0
    assert "stopped out" in ev[-1]
    assert t.fees_usdt == pytest.approx(1000 * 0.0006 + 900 * 0.0006)
    assert t.summary()["pnl_usdt"] == pytest.approx(-100 - t.fees_usdt)


def test_you_close_part_on_toobit(setup):
    fake, ex, t = setup()
    fake.px = 105
    fake.manual("SELL_CLOSE", 5000)                           # half, in the app
    ev = sync(ex, t)
    assert any("closed 50% of the open position at 105" in e for e in ev)
    assert t.open_qty == pytest.approx(5.0) and t.realized_usdt == pytest.approx(25.0)
    assert stops_on(fake) == [("SELL_CLOSE", 90.0, 5000.0)]  # stop resized to what is left


def test_you_move_the_stop_on_toobit(setup):
    fake, ex, t = setup()
    old = next(o for o in fake.orders.values() if o["type"] == "STOP")["orderId"]
    fake.privateDeleteApiV1FuturesOrder({"orderId": old, "type": "STOP"})
    fake.manual("SELL_CLOSE", 10000, kind="stop", stop=97)   # your own stop, in the app
    ev = sync(ex, t)
    assert t.stop == 97 and any("stop moved on Toobit" in e for e in ev)
    assert len(stops_on(fake)) == 1                           # the bot did not put its own back
    fake.move(111)
    sync(ex, t)                                               # TP1 → ladder wants 100 > 97
    assert stops_on(fake)[0][1] == 100.0


def test_stop_deleted_on_toobit_is_put_back(setup):
    fake, ex, t = setup()
    old = next(o for o in fake.orders.values() if o["type"] == "STOP")["orderId"]
    fake.privateDeleteApiV1FuturesOrder({"orderId": old, "type": "STOP"})
    ev = sync(ex, t)
    assert any("No stop-loss was on Toobit" in e for e in ev)
    assert stops_on(fake) == [("SELL_CLOSE", 90.0, 10000.0)]


def test_you_close_everything_on_toobit(setup):
    fake, ex, t = setup()
    fake.px = 104
    fake.manual("SELL_CLOSE", 10000)
    ev = sync(ex, t)
    assert t.status == "closed" and t.exit_reason == "manual" and t.exit_price == 104
    assert "closed at 104" in ev[-1]


def test_you_add_to_the_position_on_toobit(setup):
    fake, ex, t = setup()
    fake.px = 95
    fake.manual("BUY_OPEN", 10000)
    ev = sync(ex, t)
    assert any("you added" in e for e in ev)
    assert t.avg_entry == pytest.approx(97.5) and t.open_qty == pytest.approx(20.0)
    assert stops_on(fake) == [("SELL_CLOSE", 90.0, 20000.0)]


def test_short_mirrors_and_bot_take_profit_books_the_real_fill(setup):
    fake, ex, t = setup(price=100.0, direction="short", stop=110.0, tps=(90, 80))
    assert stops_on(fake) == [("BUY_CLOSE", 110.0, 10000.0)]
    fake.px = 95
    ex.reduce(t, t.open_qty / 2)
    ev = live.sync(ex, t, settle=True, sleep=lambda s: None)
    assert any("closed 50%" in e for e in ev) and t.realized_usdt == pytest.approx(25.0)
    fake.move(89)                                             # TP1: the two targets share the half left
    sync(ex, t)
    assert t.targets[0].hit and t.open_qty == pytest.approx(2.5)
    assert stops_on(fake) == [("BUY_CLOSE", 100.0, 2500.0)]
    fake.move(79)
    sync(ex, t)
    assert t.status == "closed" and t.exit_reason == "targets"
    assert t.realized_usdt == pytest.approx(25 + 25 + 50)


def test_position_gone_without_fills_closes_at_market(setup):
    fake, ex, t = setup()
    fake.trades.clear()                                       # e.g. liquidated / not reported
    fake.px = 93
    ev = sync(ex, t)
    assert t.status == "closed" and "position gone on Toobit" in ev[-1]
