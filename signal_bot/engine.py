"""Trade state machine. Pure logic, no network: the live bot, paper mode and the backtest
all run trades through here, so the numbers they report are worked out the same way.

How a trade is managed (matches how the signal cards are scored):
  - The entry fills first; DCA levels are resting limits that may fill later.
  - Each take-profit closes an equal slice of the position (5 targets = 1/5 each).
    With a swing runner, one extra slice is kept back for the swing target(s):
    5 scalp targets = 1/6 each, and the last 1/6 rides to the swing target or the stop.
  - The first target hit cancels any DCA that has not filled yet.
  - After a target hits, the stop trails (see TRAIL_MODES).
  - Whatever is left closes at the stop, at a manual close, or at the last target.

P&L is reported three ways, like the cards: price move % (weighted over every slice,
against the average entry), % on margin (move x leverage), and R (P&L / initial risk).
"""
from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import asdict, dataclass, field
from typing import Optional

TRAIL_MODES = ("off", "breakeven", "ladder")
# off       — stop only moves when a signal update says so
# breakeven — after TP1 the stop goes to the average entry
# ladder    — after TP1 to entry, after TP2 to TP1, after TP3 to TP2, ...


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@dataclass
class Level:
    """An entry or DCA order."""
    label: str              # ENTRY, DCA1, DCA2 ...
    price: float
    qty: float = 0.0        # planned base-coin quantity
    filled: bool = False
    fill_price: Optional[float] = None
    cancelled: bool = False


@dataclass
class Target:
    label: str              # TP1 ...
    price: float
    hit: bool = False
    hit_at: Optional[str] = None
    qty: float = 0.0        # quantity closed here
    share: float = 0.0      # fraction of the filled size closed here (0 = an equal slice)


@dataclass
class Trade:
    symbol: str
    direction: str                          # long | short
    entries: list[Level]
    stop: float
    targets: list[Target]
    leverage: float = 1.0
    mode: str = "PAPER"
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    status: str = "pending"                 # pending | open | closed | cancelled
    initial_stop: Optional[float] = None
    trail: str = "breakeven"
    timeframe: str = ""
    setup: str = ""
    confluence: str = ""
    source: str = ""                        # where the signal came from (channel name)
    notes: str = ""
    exit_price: Optional[float] = None
    exit_reason: str = ""                   # stop | targets | manual | exchange
    closed_qty: float = 0.0
    realized_usdt: float = 0.0
    opened_at: Optional[str] = None
    closed_at: Optional[str] = None
    created_at: str = field(default_factory=now_iso)
    updated_at: str = field(default_factory=now_iso)
    events: list[dict] = field(default_factory=list)
    orders: dict = field(default_factory=dict)  # exchange order ids (live mode)

    def __post_init__(self):
        if self.initial_stop is None:
            self.initial_stop = self.stop

    # ── derived numbers ───────────────────────────────────
    @property
    def sign(self) -> int:
        return 1 if self.direction == "long" else -1

    @property
    def filled_qty(self) -> float:
        return sum(e.qty for e in self.entries if e.filled)

    @property
    def open_qty(self) -> float:
        return max(0.0, self.filled_qty - self.closed_qty)

    @property
    def avg_entry(self) -> Optional[float]:
        q = self.filled_qty
        if q <= 0:
            return None
        return sum(e.qty * (e.fill_price or e.price) for e in self.entries if e.filled) / q

    @property
    def risk_usdt(self) -> float:
        """What a stop-out at the initial stop would have lost on the filled size."""
        avg = self.avg_entry
        return abs(avg - self.initial_stop) * self.filled_qty if avg else 0.0

    def unrealized_usdt(self, price: float) -> float:
        avg = self.avg_entry
        return (price - avg) * self.sign * self.open_qty if avg else 0.0

    def move_pct(self, mark: Optional[float] = None) -> float:
        """Weighted price move: realized slices plus the open rest marked at `mark`."""
        avg = self.avg_entry
        if not avg or not self.filled_qty:
            return 0.0
        pnl = self.realized_usdt + (self.unrealized_usdt(mark) if mark else 0.0)
        return pnl / (self.filled_qty * avg) * 100

    def r_multiple(self, mark: Optional[float] = None) -> float:
        risk = self.risk_usdt
        if not risk:
            return 0.0
        pnl = self.realized_usdt + (self.unrealized_usdt(mark) if mark else 0.0)
        return pnl / risk

    def summary(self, mark: Optional[float] = None) -> dict:
        """Snapshot sent to Aero-Fuse and shown in Telegram."""
        avg = self.avg_entry
        move = self.move_pct(mark)
        return {
            **{k: v for k, v in asdict(self).items() if k not in ("orders",)},
            "avg_entry": avg,
            "filled_qty": self.filled_qty,
            "open_qty": self.open_qty,
            "risk_usdt": round(self.risk_usdt, 4),
            "risk_pct": round(abs(avg - self.initial_stop) / avg * 100, 3) if avg else
                        round(abs(self.entries[0].price - self.initial_stop) / self.entries[0].price * 100, 3),
            "move_pct": round(move, 3),
            "margin_pct": round(move * self.leverage, 2),
            "r_multiple": round(self.r_multiple(mark), 2),
            "pnl_usdt": round(self.realized_usdt + (self.unrealized_usdt(mark) if mark else 0.0), 4),
            "mark": mark,
            "targets_hit": sum(t.hit for t in self.targets),
        }

    def log(self, kind: str, text: str, ts: Optional[str] = None):
        ts = ts or now_iso()
        self.events.append({"ts": ts, "kind": kind, "text": text})
        self.updated_at = ts


# ── building a trade ──────────────────────────────────────

def target_pct(entry: float, price: float, direction: str) -> float:
    return (price - entry) / entry * 100 * (1 if direction == "long" else -1)


def build_trade(symbol: str, direction: str, entry: float, stop: float, targets: list[float],
                dcas: list[float] | None = None, weights: list[float] | None = None,
                notional_usdt: float = 0.0, leverage: float = 1.0,
                swing: list[float] | None = None, runner: bool = False, **meta) -> Trade:
    """Lay out the orders. `notional_usdt` is the full size if every level fills;
    `weights` splits it across entry + DCAs (default: entry only). With `runner` and
    swing targets, one equal slice is kept for the swing target(s)."""
    prices = [entry] + list(dcas or [])
    w = list(weights or [1.0] + [0.0] * len(dcas or []))
    w = (w + [0.0] * len(prices))[:len(prices)]
    total_w = sum(w) or 1.0
    entries = [Level(label="ENTRY" if i == 0 else f"DCA{i}", price=p,
                     qty=notional_usdt * w[i] / total_w / p if p else 0.0,
                     cancelled=w[i] == 0 and i > 0)
               for i, p in enumerate(prices)]
    tps = [Target(label=f"TP{i + 1}", price=p) for i, p in enumerate(targets)]
    # A runner only makes sense for swing targets beyond the last scalp target; the swing
    # ladder overlaps the scalp one, so the nearer swing prices are dropped.
    if swing and targets:
        last = targets[-1]
        swing = [p for p in swing if (p > last if direction == "long" else p < last)]
    if runner and swing:
        part = 1 / (len(targets) + 1)
        for x in tps:
            x.share = part
        tps += [Target(label=f"SW{i + 1}", price=p, share=part / len(swing)) for i, p in enumerate(swing)]
    return Trade(symbol=symbol.upper(), direction=direction, entries=entries, stop=stop,
                 targets=tps, leverage=leverage, **meta)


def worst_case_avg(entry: float, dcas: list[float], weights: list[float]) -> float:
    """Average entry if every level fills, weighted by notional."""
    prices = [entry] + list(dcas)
    w = (list(weights) + [0.0] * len(prices))[:len(prices)]
    qtys = [wi / p for wi, p in zip(w, prices) if p]
    return sum(w) / sum(qtys) if sum(qtys) else entry


# ── moving a trade forward ────────────────────────────────

def fill_entry(t: Trade, price: float, ts: Optional[str] = None):
    """Market (or touched-limit) fill of the main entry."""
    e = t.entries[0]
    if e.filled:
        return
    e.filled, e.fill_price = True, price
    t.status = "open"
    t.opened_at = ts or now_iso()
    t.log("fill", f"Entry filled at {fmt(price)}", ts)


def _close_slice(t: Trade, qty: float, price: float):
    qty = min(qty, t.open_qty)
    t.realized_usdt += (price - t.avg_entry) * t.sign * qty
    t.closed_qty += qty
    return qty


def _finish(t: Trade, price: float, reason: str, ts: Optional[str]):
    if t.open_qty > 1e-12:
        _close_slice(t, t.open_qty, price)
    for e in t.entries:
        if not e.filled and not e.cancelled:
            e.cancelled = True
    t.status = "closed"
    t.exit_price = price
    t.exit_reason = reason
    t.closed_at = ts or now_iso()
    t.updated_at = t.closed_at


def trailed_stop(t: Trade) -> Optional[float]:
    """Where the trail rule wants the stop after the targets hit so far."""
    hits = sum(x.hit for x in t.targets)
    if not hits or t.trail == "off":
        return None
    if t.trail == "breakeven" or hits == 1:
        return t.avg_entry
    return t.targets[hits - 2].price


def _tighter(t: Trade, new: float) -> bool:
    return new > t.stop if t.direction == "long" else new < t.stop


def on_candle(t: Trade, high: float, low: float, ts: Optional[str] = None,
              entry_mode: str = "limit") -> list[str]:
    """Advance the trade through one candle (or one price tick with high == low).
    Returns plain-language events for anything that happened.

    Inside one candle the stop is checked before targets (the conservative read when a
    candle touches both). A stop that moved because of a target in this candle is only
    checked from the next candle on."""
    out: list[str] = []
    if t.status in ("closed", "cancelled"):
        return out
    long = t.direction == "long"

    if t.status == "pending":
        e = t.entries[0]
        if entry_mode == "limit" and low <= e.price <= high:
            fill_entry(t, e.price, ts)
            out.append(f"{t.symbol} entry filled at {fmt(e.price)}")
        else:
            return out

    # DCAs fill only while no target has hit
    if not any(x.hit for x in t.targets):
        for d in t.entries[1:]:
            if d.filled or d.cancelled:
                continue
            touched = low <= d.price if long else high >= d.price
            if touched:
                d.filled, d.fill_price = True, d.price
                msg = f"{t.symbol} {d.label} filled at {fmt(d.price)} · avg entry now {fmt(t.avg_entry)}"
                t.log("dca", msg, ts)
                out.append(msg)

    # stop first
    stop_hit = low <= t.stop if long else high >= t.stop
    if stop_hit:
        price = t.stop
        won = (price - t.avg_entry) * t.sign > 0
        _finish(t, price, "stop", ts)
        msg = (f"{t.symbol} stopped out at {fmt(price)} · "
               f"{t.move_pct():+.2f}% move · {t.r_multiple():+.2f}R"
               + (" (stop was in profit)" if won else ""))
        t.log("stop", msg, ts)
        out.append(msg)
        return out

    # then targets, nearest first
    n = len(t.targets)
    for i, tgt in enumerate(t.targets):
        if tgt.hit:
            continue
        reached = high >= tgt.price if long else low <= tgt.price
        if not reached:
            break
        if not any(x.hit for x in t.targets):
            cancelled = [d.label for d in t.entries[1:] if not d.filled and not d.cancelled]
            for d in t.entries[1:]:
                if not d.filled:
                    d.cancelled = True
            if cancelled:
                t.log("dca", f"{', '.join(cancelled)} cancelled after first target", ts)
        tgt.hit, tgt.hit_at = True, ts or now_iso()
        share = tgt.share or 1 / n
        chunk = t.filled_qty * share if i < n - 1 else t.open_qty
        tgt.qty = _close_slice(t, chunk, tgt.price)
        msg = (f"{t.symbol} {tgt.label} hit at {fmt(tgt.price)} "
               f"({target_pct(t.avg_entry, tgt.price, t.direction):+.2f}%) · "
               + (f"closed 1/{round(1 / share)}" if abs(1 / share - round(1 / share)) < 1e-6
                  else f"closed {tgt.qty / t.filled_qty:.0%}"))
        if i == n - 1:
            _finish(t, tgt.price, "targets", ts)
            msg += " · all targets hit, trade closed"
            t.log("tp", msg, ts)
            out.append(msg)
            return out
        new_stop = trailed_stop(t)
        if new_stop is not None and _tighter(t, new_stop):
            msg += f" · stop {fmt(t.stop)} → {fmt(new_stop)}"
            t.stop = new_stop
        t.log("tp", msg, ts)
        out.append(msg)
    return out


def apply_update(t: Trade, stop: Optional[float] = None, targets: Optional[list[float]] = None,
                 cancel_dcas: bool = False, ts: Optional[str] = None) -> list[str]:
    """Changes from a signal update card. Targets already hit stay as they are."""
    out = []
    if stop and stop != t.stop:
        out.append(f"stop {fmt(t.stop)} → {fmt(stop)}")
        t.stop = stop
    if targets:
        hit = [x for x in t.targets if x.hit]
        rest = [p for p in targets if all(abs(p - h.price) > 1e-12 for h in hit)]
        new = hit + [Target(label=f"TP{len(hit) + j + 1}", price=p) for j, p in enumerate(rest)]
        if [x.price for x in new] != [x.price for x in t.targets]:
            out.append("targets → " + ", ".join(fmt(x.price) for x in new))
            t.targets = new
    if cancel_dcas:
        c = [d.label for d in t.entries[1:] if not d.filled and not d.cancelled]
        for d in t.entries[1:]:
            if not d.filled:
                d.cancelled = True
        if c:
            out.append(f"{', '.join(c)} cancelled")
    if out:
        t.log("update", f"{t.symbol} update: " + "; ".join(out), ts)
    return out


def next_slice(t: Trade) -> float:
    """Size of one target slice (what the next target would close), capped at what is open."""
    nxt = next((x for x in t.targets if not x.hit), None)
    share = (nxt.share if nxt and nxt.share else 1 / max(1, len(t.targets)))
    return min(t.filled_qty * share, t.open_qty)


def take_profit(t: Trade, price: float, qty: float, ts: Optional[str] = None) -> str:
    """Close part of the position by hand. Unfilled DCAs are cancelled (as after a target),
    and the targets still ahead share what is left equally. Closing everything is a close."""
    if t.status != "open":
        return f"{t.symbol} is {t.status}, nothing to take"
    if qty >= t.open_qty - 1e-12:
        return close_manual(t, price, ts)
    avg = t.avg_entry
    qty = _close_slice(t, qty, price)
    for d in t.entries[1:]:
        if not d.filled:
            d.cancelled = True
    left = [x for x in t.targets if not x.hit]
    for x in left:
        x.share = t.open_qty / t.filled_qty / len(left)
    msg = (f"{t.symbol} took {qty / (qty + t.open_qty):.0%} of the open position at {fmt(price)} "
           f"({target_pct(avg, price, t.direction):+.2f}%) · {t.open_qty / t.filled_qty:.0%} of the trade still open")
    t.log("tp", msg, ts)
    return msg


def stop_problem(t: Trade, stop: float, price: float) -> Optional[str]:
    """Why a stop can't go there (it would be hit at once), or None."""
    if stop <= 0:
        return "The stop has to be above 0"
    if t.direction == "long" and stop >= price:
        return f"A long's stop must be below the price ({fmt(price)}) or it would close right away"
    if t.direction == "short" and stop <= price:
        return f"A short's stop must be above the price ({fmt(price)}) or it would close right away"
    return None


def move_stop(t: Trade, stop: float, why: str = "", ts: Optional[str] = None) -> str:
    """Move the stop by hand. The trail keeps working from here and only ever tightens it."""
    old = t.stop
    t.stop = stop
    avg = t.avg_entry or t.entries[0].price
    locked = (stop - avg) * t.sign
    where = ("breakeven" if abs(locked) < 1e-12 else
             f"locks {target_pct(avg, stop, t.direction):+.2f}%" if locked > 0 else
             f"risks {target_pct(avg, stop, t.direction):+.2f}%")
    msg = f"{t.symbol} stop {fmt(old)} → {fmt(stop)}{' (' + why + ')' if why and why != where else ''} · {where}"
    t.log("update", msg, ts)
    return msg


def close_manual(t: Trade, price: float, ts: Optional[str] = None, reason: str = "manual") -> str:
    if t.status in ("closed", "cancelled"):
        return f"{t.symbol} was already {t.status}"
    if t.status == "pending":
        t.status = "cancelled"
        t.closed_at = ts or now_iso()
        t.log("cancel", f"{t.symbol} cancelled before the entry filled", ts)
        return f"{t.symbol} cancelled (entry never filled)"
    _finish(t, price, reason, ts)
    msg = (f"{t.symbol} closed at {fmt(price)} · {t.move_pct():+.2f}% move · "
           f"{t.move_pct() * t.leverage:+.1f}% on margin at {t.leverage:g}x · {t.r_multiple():+.2f}R")
    t.log("close", msg, ts)
    return msg


def fmt(p: Optional[float]) -> str:
    if p is None:
        return "—"
    a = abs(p)
    if a >= 1000:
        return f"{p:,.1f}"
    if a >= 1:
        return f"{p:.4f}".rstrip("0").rstrip(".")
    return f"{p:.6g}"


# ── persistence helpers ───────────────────────────────────

def trade_from_dict(d: dict) -> Trade:
    d = dict(d)
    d["entries"] = [Level(**e) for e in d.get("entries", [])]
    d["targets"] = [Target(**x) for x in d.get("targets", [])]
    keep = Trade.__dataclass_fields__.keys()
    return Trade(**{k: v for k, v in d.items() if k in keep})


def trade_to_dict(t: Trade) -> dict:
    return asdict(t)
