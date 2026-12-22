"""Price-history series for the Robinhood-style Home: per-asset charts, a combined
portfolio chart, and 1-day sparklines.

Crypto: Coinbase Exchange candles (real-time, 5-minute resolution at 1D).
Stocks/ETFs: Yahoo via yfinance (near real-time intraday bars in market hours).
Options: no free intraday history, so they're held flat at their current mark.

Everything is TTL-cached through market_data's cache, so the background warmer
keeps the short ranges fresh.
"""

from __future__ import annotations

import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone

import contextvars
import requests

import market_data
from market_data import _get, _set

CB = "https://api.exchange.coinbase.com"
UA = {"User-Agent": "swing-terminal/1.0"}

# range -> (coinbase granularity s, span s, yfinance period, yfinance interval, cache ttl s, grid step s)
RANGES: dict[str, tuple[int, int, str, str, int, int]] = {
    "LIVE": (60, 3_600, "1d", "1m", 90, 60),          # last hour, 1-minute bars
    "1D": (300, 86_400, "1d", "5m", 300, 300),
    "1W": (3_600, 7 * 86_400, "5d", "15m", 1_800, 3_600),
    "1M": (21_600, 30 * 86_400, "1mo", "60m", 3_600, 21_600),
    "3M": (86_400, 90 * 86_400, "3mo", "1d", 21_600, 86_400),
    "1Y": (86_400, 365 * 86_400, "1y", "1d", 21_600, 86_400),
    "5Y": (86_400, 5 * 365 * 86_400, "5y", "1wk", 21_600, 7 * 86_400),
}

Series = list[tuple[float, float]]  # (unix seconds, price), ascending


def _downsample(s: Series, n: int) -> Series:
    if len(s) <= n:
        return s
    step = len(s) / n
    out = [s[int(i * step)] for i in range(n)]
    out[-1] = s[-1]
    return out


def _coinbase(sym: str, gran: int, span: int) -> Series:
    end = int(time.time())
    start = end - span
    pts: dict[int, float] = {}
    chunk = gran * 300  # Coinbase returns at most 300 candles per request
    t = start
    while t < end:
        t2 = min(end, t + chunk)
        params = {"granularity": gran,
                  "start": datetime.fromtimestamp(t, timezone.utc).isoformat(),
                  "end": datetime.fromtimestamp(t2, timezone.utc).isoformat()}
        r = requests.get(f"{CB}/products/{sym}-USD/candles", params=params, headers=UA, timeout=12)
        if r.status_code == 429:  # public rate limit, so back off once
            time.sleep(1.5)
            r = requests.get(f"{CB}/products/{sym}-USD/candles", params=params, headers=UA, timeout=12)
        if not r.ok:
            break
        for c in r.json():  # [time, low, high, open, close, volume]
            pts[int(c[0])] = float(c[4])
        t = t2
    return sorted(pts.items())


INTRADAY = {"1m", "5m", "15m", "60m"}
# Intraday period -> the daily period shown instead for assets priced once a day.
DAILY_PERIOD = {"1d": "1mo", "5d": "1mo", "1mo": "1mo"}
# Symbols Yahoo has no intraday bars for (mutual funds such as VTTSX publish one NAV a day).
# Asking for them fails inside yfinance on a missing "tradingPeriods" field, so remember and skip.
_daily_only: set[str] = set()


def _yahoo_hist(sym: str, period: str, interval: str):
    """Yahoo history frame, falling back to daily bars when the asset has no intraday data."""
    yf = market_data._yf()
    if yf is None:
        return None
    if interval in INTRADAY and sym not in _daily_only:
        try:
            # An empty frame is normal (a stock before the open), so only an error marks the symbol.
            return yf.Ticker(sym).history(period=period, interval=interval, prepost=False)
        except Exception as e:
            print(f"[charts] {sym} has no {interval} bars ({e!r}); using daily from now on")
            _daily_only.add(sym)
    if interval in INTRADAY:
        period, interval = DAILY_PERIOD.get(period, period), "1d"
    return yf.Ticker(sym).history(period=period, interval=interval, prepost=False)


def _yahoo(sym: str, period: str, interval: str) -> Series:
    hist = _yahoo_hist(sym, period, interval)
    if hist is None or not len(hist):
        return []
    return [(ts.timestamp(), float(p)) for ts, p in hist["Close"].dropna().items()]


def crypto_daily_fallback(sym: str, span_days: int) -> Series:
    """Daily closes for a coin Coinbase doesn't list (e.g. NIGHT): Yahoo, then CoinGecko.

    CoinGecko's free tier only serves about a year of history, so Yahoo goes first for depth.
    """
    import universe  # local import keeps this module's import graph unchanged
    c = universe.coin(sym) or {}
    ysym = c["yahoo"] if c else f"{sym.upper()}-USD"
    if ysym:
        period = "max" if span_days > 1825 else "5y" if span_days > 730 else "2y" if span_days > 365 else "1y"
        try:
            s = _yahoo(ysym, period, "1d")
            cutoff = time.time() - span_days * 86_400
            s = [pt for pt in s if pt[0] >= cutoff]
            if len(s) >= 30:
                return s
        except Exception as e:
            print(f"[charts] yahoo fallback {ysym} error: {e}")
    cg = c.get("id")
    if cg:
        try:
            r = requests.get(f"{market_data.CG_BASE}/coins/{cg}/market_chart",
                             params={"vs_currency": "usd", "days": min(365, span_days), "interval": "daily"},
                             headers=UA, timeout=15)
            if r.ok:
                return [(ms / 1000, float(p)) for ms, p in r.json().get("prices", []) if p]
        except Exception as e:
            print(f"[charts] coingecko fallback {cg} error: {e}")
    return []


OHLC = list[tuple[float, float, float, float, float]]  # (unix seconds, open, high, low, close), ascending


def _coinbase_ohlc(sym: str, gran: int, span: int) -> OHLC:
    end = int(time.time())
    out: dict[int, tuple[float, float, float, float, float]] = {}
    t = end - span
    while t < end:
        t2 = min(end, t + gran * 300)  # Coinbase returns at most 300 candles per request
        params = {"granularity": gran,
                  "start": datetime.fromtimestamp(t, timezone.utc).isoformat(),
                  "end": datetime.fromtimestamp(t2, timezone.utc).isoformat()}
        r = requests.get(f"{CB}/products/{sym}-USD/candles", params=params, headers=UA, timeout=12)
        if not r.ok:
            break
        for c in r.json():  # [time, low, high, open, close, volume]
            out[int(c[0])] = (float(c[0]), float(c[3]), float(c[2]), float(c[1]), float(c[4]))
        t = t2
    return [out[k] for k in sorted(out)]


def _yahoo_ohlc(sym: str, period: str, interval: str) -> OHLC:
    hist = _yahoo_hist(sym, period, interval)
    if hist is None or not len(hist):
        return []
    hist = hist.dropna(subset=["Open", "High", "Low", "Close"])
    return [(ts.timestamp(), float(r["Open"]), float(r["High"]), float(r["Low"]), float(r["Close"]))
            for ts, r in hist.iterrows()]


def bucket_ohlc(bars: OHLC, n: int) -> OHLC:
    """Merge bars into at most `n` candles: first open, highest high, lowest low, last close."""
    if len(bars) <= n:
        return bars
    size = -(-len(bars) // n)  # ceil
    out: OHLC = []
    for i in range(0, len(bars), size):
        chunk = bars[i:i + size]
        out.append((chunk[0][0], chunk[0][1], max(b[2] for b in chunk), min(b[3] for b in chunk), chunk[-1][4]))
    return out


def ohlc(kind: str, sym: str, rng: str) -> OHLC:
    """Cached open/high/low/close bars for one asset (the candlestick view)."""
    if rng not in RANGES or kind == "option":
        return []
    gran, span, period, interval, ttl, _ = RANGES[rng]
    key = f"ohlc:{kind}:{sym}:{rng}"
    hit = _get(key, ttl)
    if hit is not None:
        return hit  # type: ignore[return-value]
    try:
        bars = _coinbase_ohlc(sym, gran, span) if kind == "crypto" else _yahoo_ohlc(sym, period, interval)
        if rng == "LIVE" and sym not in _daily_only:
            cutoff = time.time() - span
            bars = [b for b in bars if b[0] >= cutoff]
    except Exception as e:
        print(f"[charts] ohlc {kind} {sym} {rng} error: {e}")
        bars = _get(f"{key}:stale", 86_400) or []  # type: ignore[assignment]
    if bars:
        _set(key, bars)
        _set(f"{key}:stale", bars)
    return bars


def series(kind: str, sym: str, rng: str) -> Series:
    """Cached price series for one asset."""
    if rng not in RANGES or kind == "option":
        return []
    gran, span, period, interval, ttl, _ = RANGES[rng]
    key = f"chart:{kind}:{sym}:{rng}"
    hit = _get(key, ttl)
    if hit is not None:
        return hit  # type: ignore[return-value]
    fetch = lambda: market_data.fetch_once(key, ttl, lambda: _fetch_series(kind, sym, rng, key))  # noqa: E731
    if market_data.page_is_waiting():  # the last line now, the fresh one behind it
        old = _get(key, ttl + market_data.STALE_OK)
        if old is not None:
            market_data.refresh_soon(key, fetch)
            return old  # type: ignore[return-value]
    return fetch()


def _fetch_series(kind: str, sym: str, rng: str, key: str) -> Series:
    gran, span, period, interval, ttl, _ = RANGES[rng]
    if _get(f"{key}:miss", min(ttl, 300)):  # e.g. a coin Coinbase doesn't list, or LIVE after the close
        return []
    fresh = True
    try:
        s = _coinbase(sym, gran, span) if kind == "crypto" else _yahoo(sym, period, interval)
        if kind == "crypto" and not s and gran >= 86_400:  # not on Coinbase: daily bars elsewhere
            s = crypto_daily_fallback(sym, span // 86_400)
        if rng == "LIVE" and sym not in _daily_only:  # Yahoo returns the whole session at 1m; keep the last hour
            cutoff = time.time() - span
            s = [pt for pt in s if pt[0] >= cutoff]
    except Exception as e:
        print(f"[charts] {kind} {sym} {rng} error: {e}")
        s, fresh = _get(f"{key}:stale", 86_400) or [], False  # type: ignore[assignment]
    if s:
        _set(key, s)
        if fresh:
            _set(f"{key}:stale", s)
    else:
        _set(f"{key}:miss", True)
    return s


MAX_CANDLES = 72  # about 5px each on a phone


def position_overlay(start: float, lots: list[dict], buys: list[dict]) -> dict:
    """What you own, for drawing on a price chart: average cost per unit across your lots
    (None when no lot has a cost basis) and the recorded buys that fall inside the range."""
    costed = [h for h in lots if h.get("cost_basis") and h.get("qty")]
    qty = sum(h["qty"] for h in costed)
    out = []
    for b in buys:
        if not b.get("price") or not b.get("date"):
            continue
        try:
            # noon UTC: a daily fill has no time of day, and noon lands inside its bar
            t = datetime.fromisoformat(b["date"][:10]).replace(tzinfo=timezone.utc).timestamp() + 43_200
        except ValueError:
            continue
        if t >= start:
            out.append({"t": int(t), "price": round(b["price"], 6), "qty": b["qty"], "amount": b.get("amount")})
    return {"avg_cost": round(sum(h["qty"] * h["cost_basis"] for h in costed) / qty, 6) if qty else None,
            "buys": out}


def asset_chart(kind: str, sym: str, rng: str, candles: bool = False,
                lots: list[dict] | None = None, buys: list[dict] | None = None) -> dict:
    out = _asset_line(kind, sym, rng)
    if candles:
        out["candles"] = [{"t": int(t), "o": round(o, 6), "h": round(h, 6), "l": round(lo, 6), "c": round(c, 6)}
                          for t, o, h, lo, c in bucket_ohlc(ohlc(kind, sym, rng), MAX_CANDLES)]
    if lots or buys:
        start = out["points"][0]["t"] if out["points"] else time.time() - RANGES[rng][1]
        out.update(position_overlay(start, lots or [], buys or []))
    return out


def benchmark(days: int, sym: str = "SPY") -> list[dict]:
    """Daily closes of the S&P 500 ETF covering the last `days` days, for an indexed comparison line."""
    rng = "3M" if days <= 85 else "1Y" if days <= 360 else "5Y"
    return [{"t": int(t), "p": round(p, 4)} for t, p in series("stock", sym, rng)]


def _asset_line(kind: str, sym: str, rng: str) -> dict:
    s = series(kind, sym, rng)
    q = market_data.live_quote(sym, kind)
    pts = _downsample(s, 240)
    if q.get("price") is not None and pts:
        pts = pts + [(time.time(), q["price"])]  # end on the live quote
    base = pts[0][1] if pts else None
    if rng == "1D" and q.get("price") and q.get("change_1d") is not None:
        base = q["price"] / (1 + q["change_1d"] / 100)  # vs previous close / 24h open
    last = pts[-1][1] if pts else q.get("price")
    return {
        "symbol": sym, "kind": kind, "range": rng,
        "points": [{"t": int(t), "p": round(p, 6)} for t, p in pts],
        "baseline": round(base, 6) if base else None,
        "change": round(last - base, 6) if last and base else None,
        "change_pct": round((last / base - 1) * 100, 2) if last and base else None,
    }


def _ffill(s: Series, grid: list[float]) -> list[float | None]:
    out: list[float | None] = []
    i, last = 0, (s[0][1] if s else None)  # back-fill before the first point
    for g in grid:
        while i < len(s) and s[i][0] <= g:
            last = s[i][1]
            i += 1
        out.append(last)
    return out


def portfolio_chart(holdings: list[dict], rng: str, offset: float = 0.0,
                    fills: list[dict] | None = None) -> dict:
    """Sum of qty × price over time for every live holding (options held flat).

    `offset` adds a constant (manual account balances minus debts) so the same
    curve can be drawn as total net worth. `fills` (auto-invest buys) shrink a
    holding's qty before each buy date instead of assuming today's qty all along.
    """
    from nw_backfill import _fills_by_holding, qty_on  # lazy: nw_backfill imports this module
    if rng not in RANGES:
        return {"range": rng, "points": []}
    _, span, *_rest, step = RANGES[rng]
    live = [h for h in holdings if h["kind"] in ("crypto", "stock") and h.get("value") is not None]
    flat = offset + sum(h["value"] or 0 for h in holdings if h not in live)
    ctxs = [contextvars.copy_context() for _ in live]  # keep the warmer's TTL factor in workers
    with ThreadPoolExecutor(max_workers=8) as pool:
        all_s = list(pool.map(lambda p: p[0].run(series, p[1]["kind"], p[1]["symbol"], rng), zip(ctxs, live)))

    now = time.time()
    grid = [now - span + i * step for i in range(int(span // step) + 1)]
    total = [flat] * len(grid)
    days = [datetime.fromtimestamp(t, timezone.utc).date().isoformat() for t in grid]
    for h, s, buys in zip(live, all_s, _fills_by_holding(live, fills)):
        mult = h.get("multiplier", 1)
        vals = _ffill(s, grid) if s else [h["price"]] * len(grid)
        for i, v in enumerate(vals):
            q = qty_on(h["qty"], buys, days[i]) if buys else h["qty"]
            total[i] += q * mult * (v if v is not None else h["price"])
    current = flat + sum(h["value"] for h in live)
    pts = [(t, v) for t, v in zip(grid, total)] + [(now, current)]
    base = pts[0][1]
    return {
        "range": rng,
        "points": [{"t": int(t), "p": round(v, 2)} for t, v in pts],
        "baseline": round(base, 2),
        "change": round(current - base, 2),
        "change_pct": round((current / base - 1) * 100, 2) if base else None,
    }


def sparks(holdings: list[dict]) -> dict[int, list[float]]:
    """~48-point 1D sparkline per live holding id."""
    live = [h for h in holdings if h["kind"] in ("crypto", "stock")]
    ctxs = [contextvars.copy_context() for _ in live]
    with ThreadPoolExecutor(max_workers=8) as pool:
        all_s = list(pool.map(lambda p: p[0].run(series, p[1]["kind"], p[1]["symbol"], "1D"), zip(ctxs, live)))
    return {h["id"]: [round(p, 6) for _, p in _downsample(s, 48)] for h, s in zip(live, all_s) if s}
