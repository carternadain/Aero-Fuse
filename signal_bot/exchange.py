"""Toobit perpetuals via ccxt.

PAPER: real prices, simulated fills — nothing is sent to the exchange.
LIVE:  market entry, DCA limits, a reduce-only stop and one reduce-only take-profit
       per target (equal slices) are all placed on the exchange straight away, so the
       trade is protected even if this program stops.

VERIFY ON A TINY POSITION before trusting LIVE: the stop / take-profit params below
(`stopPrice`, `reduceOnly`) are ccxt's unified ones; Toobit may want them differently.
"""
from __future__ import annotations

import logging

import ccxt

import config
from engine import Trade

log = logging.getLogger("exchange")


def market_symbol(coin: str) -> str:
    return f"{coin}/USDT:USDT"  # ccxt unified perp symbol


class Exchange:
    def __init__(self):
        self.paper = config.MODE != "LIVE"
        self.ex = ccxt.toobit({
            "apiKey": config.TOOBIT_API_KEY,
            "secret": config.TOOBIT_SECRET,
            "options": {"defaultType": "swap"},
        })
        self.ex.load_markets()

    # ── market data ───────────────────────────────────────
    def price(self, coin: str) -> float:
        return float(self.ex.fetch_ticker(market_symbol(coin))["last"])

    def candles_since(self, coin: str, since_ms: int | None, limit: int = 30) -> list[list]:
        """1-minute candles, so wicks between checks are not missed."""
        return self.ex.fetch_ohlcv(market_symbol(coin), "1m", since=since_ms, limit=limit)

    def balance(self, paper_pnl: float = 0.0) -> float:
        if self.paper:
            return config.PAPER_BALANCE + paper_pnl
        bal = self.ex.fetch_balance({"type": "swap"})
        return float(bal["USDT"]["free"])

    def qty(self, coin: str, q: float) -> float:
        return float(self.ex.amount_to_precision(market_symbol(coin), q))

    # ── orders (LIVE only; every method is a no-op on paper) ──
    def _exit_side(self, t: Trade) -> str:
        return "sell" if t.direction == "long" else "buy"

    def open(self, t: Trade) -> str:
        if self.paper:
            return "PAPER: filled at the live price"
        sym = market_symbol(t.symbol)
        side = "buy" if t.direction == "long" else "sell"
        self.ex.set_leverage(int(t.leverage), sym)
        e = t.entries[0]
        e.qty = self.qty(t.symbol, e.qty)
        order = self.ex.create_order(sym, "market", side, e.qty)
        e.fill_price = float(order.get("average") or e.price)
        t.orders["dcas"] = []
        for d in t.entries[1:]:
            if d.cancelled or not d.qty:
                continue
            d.qty = self.qty(t.symbol, d.qty)
            o = self.ex.create_order(sym, "limit", side, d.qty, d.price)
            t.orders["dcas"].append({"label": d.label, "id": o["id"]})
        self.place_exits(t)
        return f"LIVE: order {order.get('id')} filled ~{e.fill_price:g}"

    def place_exits(self, t: Trade):
        """(Re)place the stop and the remaining take-profits for what is open now."""
        if self.paper:
            return
        sym = market_symbol(t.symbol)
        for oid in [t.orders.get("stop")] + list(t.orders.get("tps", [])):
            if oid:
                try:
                    self.ex.cancel_order(oid, sym)
                except ccxt.OrderNotFound:
                    pass
        side = self._exit_side(t)
        qty = self.qty(t.symbol, t.open_qty)
        if qty <= 0:
            return
        stop = self.ex.create_order(sym, "market", side, qty, None,
                                    {"stopPrice": t.stop, "reduceOnly": True})
        t.orders["stop"] = stop["id"]
        left = [x for x in t.targets if not x.hit]
        tps, remaining = [], qty
        for i, x in enumerate(left):
            q = remaining if i == len(left) - 1 else self.qty(t.symbol, t.filled_qty * (x.share or 1 / len(t.targets)))
            q = min(q, remaining)
            if q <= 0:
                break
            o = self.ex.create_order(sym, "limit", side, q, x.price, {"reduceOnly": True})
            tps.append(o["id"])
            remaining -= q
        t.orders["tps"] = tps

    def reduce(self, t: Trade, qty: float) -> tuple[str, float | None]:
        """Market-close part of the position. Returns (message, fill price or None)."""
        if self.paper:
            return "PAPER: filled at the live price", None
        sym = market_symbol(t.symbol)
        q = self.qty(t.symbol, qty)
        if q <= 0:
            raise ValueError("That is smaller than the exchange's minimum order size")
        o = self.ex.create_order(sym, "market", self._exit_side(t), q, None, {"reduceOnly": True})
        avg = o.get("average")
        return f"LIVE: order {o.get('id')} closed {q:g}", float(avg) if avg else None

    def cancel_dcas(self, t: Trade):
        if self.paper:
            return
        sym = market_symbol(t.symbol)
        for d in t.orders.get("dcas", []):
            try:
                self.ex.cancel_order(d["id"], sym)
            except ccxt.OrderNotFound:
                pass
        t.orders["dcas"] = []

    def position_size(self, t: Trade) -> float:
        if self.paper:
            return t.open_qty
        sym = market_symbol(t.symbol)
        return sum(float(p.get("contracts") or 0) for p in self.ex.fetch_positions([sym]))

    def close(self, t: Trade) -> str:
        if self.paper:
            return "PAPER: closed at the live price"
        sym = market_symbol(t.symbol)
        for o in self.ex.fetch_open_orders(sym):
            self.ex.cancel_order(o["id"], sym)
        for p in self.ex.fetch_positions([sym]):
            q = float(p.get("contracts") or 0)
            if q > 0:
                side = "sell" if p["side"] == "long" else "buy"
                self.ex.create_order(sym, "market", side, q, None, {"reduceOnly": True})
        return "LIVE: position closed"
