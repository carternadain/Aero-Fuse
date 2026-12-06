"""Toobit USDT-M perpetuals.

PAPER: real prices, simulated fills — nothing is sent to the exchange.
LIVE:  market entry, DCA limits, a STOP order (the stop-loss) and one reduce-only
       take-profit limit per target are placed on Toobit straight away, so the trade is
       protected even if this program stops. Toobit is then the source of truth: every check
       reads the real fills, position and stop order (see `fills`, `position`, `stops`).

Orders go through Toobit's own futures API (ccxt's raw endpoints), not ccxt's unified
create_order, because ccxt sends a stop-loss as an ordinary order instead of a STOP order.
What the API expects (Toobit API docs, cross-checked with the Toobit.Net client):
  - sides BUY_OPEN / SELL_OPEN to open, SELL_CLOSE / BUY_CLOSE to reduce
  - quantity in contracts; one contract = `contractMultiplier` coins (BTC 0.001, ONDO 0.1)
  - market order = type LIMIT + priceType MARKET; stop-loss = type STOP + stopPrice
    (triggers on the last traded price by default); open orders and cancels of a stop
    need type=STOP.

VERIFY ON A TINY POSITION before trusting LIVE.
"""
from __future__ import annotations

import datetime as dt
import logging
import math
import uuid

import ccxt

import config
from engine import Trade

log = logging.getLogger("exchange")


def market_symbol(coin: str) -> str:
    return f"{coin}/USDT:USDT"  # ccxt unified perp symbol


def _iso(ms) -> str:
    return dt.datetime.fromtimestamp(int(ms) / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _ms(iso: str) -> int:
    return int(dt.datetime.strptime(iso, "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=dt.timezone.utc).timestamp() * 1000)


class Exchange:
    def __init__(self, ex=None):
        self.paper = config.MODE != "LIVE"
        self.ex = ex or ccxt.toobit({
            "apiKey": config.TOOBIT_API_KEY,
            "secret": config.TOOBIT_SECRET,
            "options": {"defaultType": "swap"},
        })
        self.ex.load_markets()

    # ── market data ───────────────────────────────────────
    def price(self, coin: str) -> float:
        return float(self.ex.fetch_ticker(market_symbol(coin))["last"])

    def candles_since(self, coin: str, since_ms: int | None, limit: int = 30) -> list[list]:
        """1-minute candles, so wicks between checks are not missed (PAPER)."""
        return self.ex.fetch_ohlcv(market_symbol(coin), "1m", since=since_ms, limit=limit)

    def balance(self, paper_pnl: float = 0.0) -> float:
        if self.paper:
            return config.PAPER_BALANCE + paper_pnl
        bal = self.ex.fetch_balance({"type": "swap"})
        return float(bal["USDT"]["free"])

    # ── contracts ─────────────────────────────────────────
    def _market(self, coin: str) -> dict:
        return self.ex.market(market_symbol(coin))

    def _id(self, coin: str) -> str:
        return self._market(coin)["id"]  # e.g. BTC-SWAP-USDT

    def contract_size(self, coin: str) -> float:
        return float(self._market(coin).get("contractSize") or 1)

    def contracts(self, coin: str, qty: float) -> int:
        """Whole contracts for a base-coin amount (rounded down)."""
        return int(math.floor(qty / self.contract_size(coin) + 1e-9))

    def _price(self, coin: str, p: float) -> str:
        return self.ex.price_to_precision(market_symbol(coin), p)

    def _sides(self, t: Trade) -> tuple[str, str]:
        """(open side, close side) on Toobit."""
        return ("BUY_OPEN", "SELL_CLOSE") if t.direction == "long" else ("SELL_OPEN", "BUY_CLOSE")

    # ── raw orders (LIVE) ─────────────────────────────────
    def _order(self, t: Trade, side: str, n: int, kind: str, price: float | None = None) -> str:
        """kind: market | limit | stop. Returns the order id."""
        req = {"symbol": self._id(t.symbol), "side": side, "quantity": str(n),
               "newClientOrderId": uuid.uuid4().hex[:24]}
        if kind == "market":
            req.update(type="LIMIT", priceType="MARKET")
        elif kind == "limit":
            req.update(type="LIMIT", price=self._price(t.symbol, price))
        elif kind == "stop":
            req.update(type="STOP", stopPrice=self._price(t.symbol, price))
        r = self.ex.privatePostApiV1FuturesOrder(req)
        return str(r["orderId"])

    def _cancel(self, oid: str | None, stop: bool = False):
        if not oid:
            return
        try:
            self.ex.privateDeleteApiV1FuturesOrder({"orderId": oid, "type": "STOP" if stop else "LIMIT"})
        except (ccxt.OrderNotFound, ccxt.InvalidOrder, ccxt.BadRequest) as e:
            log.info("cancel %s: %s", oid, e)  # already filled or gone

    def _open_orders(self, coin: str, stop: bool) -> list[dict]:
        return self.ex.privateGetApiV1FuturesOpenOrders(
            {"symbol": self._id(coin), "type": "STOP" if stop else "LIMIT", "limit": 200}) or []

    # ── what is really on the exchange (LIVE) ─────────────
    def fills(self, t: Trade) -> list[dict]:
        """This coin's fills since the trade was opened, as engine.apply_fills wants them."""
        if self.paper:
            return []
        since = _ms(t.opened_at or t.created_at) - 120_000
        rows = self.ex.privateGetApiV1FuturesUserTrades(
            {"symbol": self._id(t.symbol), "startTime": since, "limit": 1000}) or []
        cs = self.contract_size(t.symbol)
        open_side, close_side = self._sides(t)
        out = []
        for r in rows:
            side = str(r.get("side", "")).upper()  # BUY_OPEN, SELL_CLOSE, ...
            if side not in (open_side, close_side):
                continue  # the other direction: not this trade
            out.append({"id": str(r["id"]), "order": str(r.get("orderId")), "open": side == open_side,
                        "qty": float(r["qty"]) * cs, "price": float(r["price"]),
                        "fee": abs(float(r.get("commission") or 0)), "ts": _iso(r["time"])})
        return out

    def position(self, t: Trade) -> float | None:
        """Open size in coins in the trade's direction (0 = flat); None in PAPER."""
        if self.paper:
            return None
        rows = self.ex.privateGetApiV1FuturesPositions({"symbol": self._id(t.symbol)}) or []
        want = "LONG" if t.direction == "long" else "SHORT"
        n = sum(float(p.get("position") or 0) for p in rows if str(p.get("side", "")).upper() == want)
        return n * self.contract_size(t.symbol)

    def stops(self, t: Trade) -> list[dict]:
        """Stop-loss orders on the exchange that would close this trade: [{id, price}]."""
        if self.paper:
            return []
        _o, close_side = self._sides(t)
        return [{"id": str(o["orderId"]), "price": float(o["stopPrice"])}
                for o in self._open_orders(t.symbol, stop=True)
                if str(o.get("side", "")).upper() == close_side and float(o.get("stopPrice") or 0) > 0]

    # ── placing and changing orders (LIVE; no-ops on paper) ──
    def open(self, t: Trade) -> str:
        if self.paper:
            return "PAPER: filled at the live price"
        open_side, _c = self._sides(t)
        n = self.contracts(t.symbol, t.entries[0].qty)
        if n < 1:
            raise ValueError(f"Size is under one {t.symbol} contract ({self.contract_size(t.symbol):g} {t.symbol})")
        self.ex.set_leverage(int(t.leverage), market_symbol(t.symbol))
        t.orders["entry"] = self._order(t, open_side, n, "market")
        t.orders["dcas"] = []
        for d in t.entries[1:]:
            k = self.contracts(t.symbol, d.qty)
            if d.cancelled or k < 1:
                d.cancelled = True
                continue
            t.orders["dcas"].append({"label": d.label, "id": self._order(t, open_side, k, "limit", d.price)})
        return f"LIVE: market order {t.orders['entry']} sent for {n} contracts"

    def place_exits(self, t: Trade, open_qty: float | None = None):
        """(Re)place the stop and the take-profits still ahead for what is open now."""
        if self.paper:
            return
        for d in t.orders.get("tps", []):
            self._cancel(d["id"])
        t.orders["tps"] = []
        old_stop = t.orders.get("stop")
        n = self.contracts(t.symbol, t.open_qty if open_qty is None else open_qty)
        if n < 1:
            self._cancel(old_stop, stop=True)
            t.orders["stop"] = None
            return
        _o, close_side = self._sides(t)
        t.orders["stop"] = self._order(t, close_side, n, "stop", t.stop)  # new stop first, then
        self._cancel(old_stop, stop=True)                                 # the old one: never unprotected
        left = [x for x in t.targets if not x.hit]
        filled = self.contracts(t.symbol, t.filled_qty)
        remaining = n
        for i, x in enumerate(left):
            k = remaining if i == len(left) - 1 else min(remaining, round(filled * (x.share or 1 / len(t.targets))))
            if k < 1:
                continue
            t.orders["tps"].append({"label": x.label, "id": self._order(t, close_side, k, "limit", x.price)})
            remaining -= k
            if remaining < 1:
                break

    def reduce(self, t: Trade, qty: float) -> str:
        """Market-close part of the position; the fill is booked by the next sync."""
        if self.paper:
            return "PAPER: filled at the live price"
        n = self.contracts(t.symbol, qty)
        if n < 1:
            raise ValueError(f"That is under one {t.symbol} contract ({self.contract_size(t.symbol):g} {t.symbol})")
        _o, close_side = self._sides(t)
        oid = self._order(t, close_side, n, "market")
        t.orders.setdefault("manual", []).append(oid)
        return f"LIVE: market order {oid} sent to close {n} contracts"

    def cancel_dcas(self, t: Trade):
        if self.paper:
            return
        for d in t.orders.get("dcas", []):
            self._cancel(d["id"])
        t.orders["dcas"] = []

    def close(self, t: Trade) -> str:
        """Cancel this trade's orders and close the whole position at market."""
        if self.paper:
            return "PAPER: closed at the live price"
        self._cancel(t.orders.get("stop"), stop=True)
        for d in t.orders.get("tps", []) + t.orders.get("dcas", []):
            self._cancel(d["id"])
        t.orders["stop"], t.orders["tps"], t.orders["dcas"] = None, [], []
        n = self.contracts(t.symbol, self.position(t) or 0)
        if n < 1:
            return "LIVE: no position left on Toobit"
        _o, close_side = self._sides(t)
        oid = self._order(t, close_side, n, "market")
        return f"LIVE: market order {oid} sent to close {n} contracts"
