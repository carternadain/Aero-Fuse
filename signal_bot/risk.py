"""Sanity checks and sizing. Every new trade passes through here before anything is sent."""
from __future__ import annotations

import config
from engine import worst_case_avg
from reader import Signal


def validate(sig: Signal, live_price: float, open_symbols: set[str] | None = None) -> list[str]:
    """Problems that stop the trade. Empty list = OK."""
    errs = []
    if sig.kind != "new":
        errs.append(f"Not a new trade (it reads as {sig.kind})")
    if not sig.symbol:
        errs.append("No coin")
    if sig.direction not in ("long", "short"):
        errs.append("No direction")
    if not sig.entry or not sig.stop:
        errs.append("Missing entry or stop — won't trade without a stop")
    if not sig.targets:
        errs.append("No take-profit")
    if errs:
        return errs

    long = sig.direction == "long"
    e, sl, tps = sig.entry, sig.stop, sig.targets
    if long and not (sl < e < tps[0]):
        errs.append("A long needs stop < entry < TP1 — numbers look misread")
    if not long and not (tps[0] < e < sl):
        errs.append("A short needs TP1 < entry < stop — numbers look misread")
    if tps != sorted(tps, reverse=not long):
        errs.append("Targets are out of order — numbers look misread")

    stop_dist = abs(e - sl) / e * 100
    if stop_dist > config.MAX_STOP_PCT:
        errs.append(f"Stop is {stop_dist:.1f}% away — suspicious")

    drift = abs(live_price - e) / e * 100
    if drift > config.MAX_ENTRY_DRIFT_PCT:
        errs.append(f"Price {live_price:g} is {drift:.2f}% from entry {e:g} — the move already happened")
    progress = (live_price - e) / (tps[0] - e)
    if 0 < progress < 1 and progress > config.MAX_TP1_PROGRESS:
        errs.append(f"Price is already {progress:.0%} of the way to TP1 — too late, the reward left is small")
    if long and (live_price <= sl or live_price >= tps[0]):
        errs.append("Price is already past the stop or TP1")
    if not long and (live_price >= sl or live_price <= tps[0]):
        errs.append("Price is already past the stop or TP1")

    if open_symbols is not None:
        if sig.symbol in open_symbols:
            errs.append(f"Already in a {sig.symbol} trade")
        elif len(open_symbols) >= config.MAX_OPEN_TRADES:
            errs.append(f"Already {len(open_symbols)} trades open (limit {config.MAX_OPEN_TRADES})")
    return errs


def usable_dcas(sig: Signal, price: float) -> tuple[list[float], list[float]]:
    """DCAs that sit between the fill price and the stop; the rest are dropped, not traded."""
    long = sig.direction == "long"
    ok = [d for d in sig.dcas if (sig.stop < d < price if long else price < d < sig.stop)]
    return ok, [d for d in sig.dcas if d not in ok]


def size_position(sig: Signal, balance: float, price: float) -> dict:
    """Full notional (every level filled) so a stop-out loses ACCOUNT_RISK_PCT of balance.
    The entry fills at the live price; DCAs at their own prices."""
    ok, dropped = usable_dcas(sig, price)
    weights = config.DCA_WEIGHTS[: 1 + len(ok)] or [1.0]
    dcas = ok[: len(weights) - 1]
    avg = worst_case_avg(price, dcas, weights)
    risk_usdt = balance * config.ACCOUNT_RISK_PCT / 100
    stop_frac = abs(avg - sig.stop) / avg
    notional = min(risk_usdt / stop_frac, config.MAX_POSITION_USDT)
    leverage = sig.leverage or 1
    leverage = int(min(config.MAX_LEVERAGE, max(leverage, notional / balance + 1)))
    first = abs(sig.targets[0] - price)
    last = abs(sig.targets[-1] - price)
    risk = abs(price - sig.stop)
    return {
        "notional_usdt": round(notional, 2),
        "margin_usdt": round(notional / leverage, 2),
        "leverage": leverage,
        "weights": weights,
        "dcas": dcas,
        "dropped_dcas": dropped if len(weights) > 1 else [],
        "avg_if_all_fill": avg,
        "risk_usdt": round(notional * stop_frac, 2),
        "risk_pct_price": round(stop_frac * 100, 2),
        "rr_first": round(first / risk, 2) if risk else 0,
        "rr_last": round(last / risk, 2) if risk else 0,
    }
