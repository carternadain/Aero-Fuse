"""LIVE mode: keep each trade in line with what is really on Toobit."""
from __future__ import annotations

import time

import engine


def sync(ex, t: engine.Trade, settle: bool = False, sleep=time.sleep) -> list[str]:
    """LIVE: bring the trade in line with Toobit — real fills (the bot's and yours),
    the real position, the real stop order. `settle` waits a moment for fresh orders to show."""
    before_stop, before_qty, before_hits = t.stop, t.open_qty, sum(x.hit for x in t.targets)
    tol = ex.contract_size(t.symbol) * 0.5
    events: list[str] = []
    for attempt in range(4 if settle else 1):
        if attempt:
            sleep(1)
        events += engine.apply_fills(t, ex.fills(t))
        pos = ex.position(t)
        if t.status != "open" or abs(pos - t.open_qty) <= tol:
            break
    if t.status != "open":
        return events
    if pos <= tol:  # flat on Toobit, but the closing fills were not reported
        events.append(engine.close_manual(t, ex.price(t.symbol), reason="exchange")
                      + " — position gone on Toobit (price estimated)")
        return events
    qty_changed = abs(t.open_qty - before_qty) > tol
    trail_moved = t.stop != before_stop
    missing = False
    if not trail_moved:  # a stop you moved on Toobit becomes the trade's stop
        msg, missing = engine.adopt_stop(t, ex.stops(t))
        if msg:
            events.append(msg)
    if sum(x.hit for x in t.targets) and not before_hits:
        ex.cancel_dcas(t)
    if trail_moved or qty_changed or missing:
        ex.place_exits(t, open_qty=pos)
        if missing and not qty_changed and not trail_moved and before_qty > tol:
            events.append(f"⚠️ No stop-loss was on Toobit for {t.symbol} — put it back at {engine.fmt(t.stop)}. "
                          f"Use /sl to move it, not delete it.")
    if abs(pos - t.open_qty) > tol:
        events.append(f"⚠️ Toobit shows {pos:g} {t.symbol} open, the bot has {t.open_qty:g}. "
                      "Orders use Toobit's size.")
    return events
