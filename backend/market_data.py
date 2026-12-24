"""Free market data — CoinGecko (crypto) + yfinance (stocks).

No API keys. Everything is TTL-cached (same pattern as news.py) to stay well
inside CoinGecko's free rate limit and to avoid hammering Yahoo. Every fetch is
wrapped so a single upstream failure degrades to empty/None instead of 500ing
the whole screen.
"""

from __future__ import annotations

import contextvars
import json
import math
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path

import requests

import scoring

# ── tiny TTL cache (key → (stored_at, value)) ─────────────
_cache: dict[str, tuple[float, object]] = {}

# The background warmer (main.cache_warmer_loop) runs with a factor < 1, so it treats
# entries as stale *before* users would and refetches them first. Users then always
# read a warm cache instead of waiting on Yahoo/CoinGecko themselves.
ttl_factor: contextvars.ContextVar[float] = contextvars.ContextVar("ttl_factor", default=1.0)


@contextmanager
def refreshing(factor: float = 0.75):
    tok = ttl_factor.set(factor)
    try:
        yield
    finally:
        ttl_factor.reset(tok)


def _get(key: str, ttl: float):
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < ttl * ttl_factor.get():
        return hit[1]
    return None


def _set(key: str, value):
    _cache[key] = (time.time(), value)


def clear_cache():
    _cache.clear()


# ── Never make a page wait for a price it has seen ────────
# A page gets the last value straight away while a fresh one is fetched behind it. The warmer
# (ttl_factor < 1) is the one caller that always waits for the fresh value.
STALE_OK = 3600          # how far past its TTL a value may still be shown while it refreshes
MISS_TTL = 60            # a price nobody has is not asked for again on every request
_locks: dict[str, threading.Lock] = {}
_locks_guard = threading.Lock()
_pending: set[str] = set()
_refresher = ThreadPoolExecutor(max_workers=6, thread_name_prefix="refresh")


def page_is_waiting() -> bool:
    return ttl_factor.get() >= 1


def fetch_once(key: str, ttl: float, fetch):
    """Run `fetch` unless another thread is already on the same key: then wait and share its result."""
    with _locks_guard:
        lock = _locks.setdefault(key, threading.Lock())
    with lock:
        hit = _get(key, ttl)
        return hit if hit is not None else fetch()


def refresh_soon(key: str, fetch) -> None:
    """Fetch in the background, once per key at a time."""
    with _locks_guard:
        if key in _pending:
            return
        _pending.add(key)

    def run():
        try:
            fetch()
        except Exception as e:  # noqa: BLE001 - the last value stays until the next try
            print(f"[market_data] refresh {key} error: {e}")
        finally:
            with _locks_guard:
                _pending.discard(key)
    _refresher.submit(run)


# Prices and price lines survive a restart, so the first page after a deploy isn't built from nothing.
CACHE_FILE = Path(__file__).parent / "price_cache.json"
_KEEP = ("live:", "option-mid:", "chart:")
_KEEP_FOR = 86_400


def save_cache() -> None:
    now = time.time()
    keep = {k: v for k, v in list(_cache.items())
            if k.startswith(_KEEP) and not k.endswith(":miss") and now - v[0] < _KEEP_FOR}
    if not keep:
        return
    tmp = CACHE_FILE.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(keep))
        os.replace(tmp, CACHE_FILE)
    except (OSError, TypeError, ValueError) as e:
        print(f"[market_data] price cache not saved: {e}")


def load_cache() -> int:
    """Bring back saved prices with their original times, so old ones still count as old."""
    try:
        saved = json.loads(CACHE_FILE.read_text())
        now = time.time()
        rows = {k: (float(t), [tuple(p) for p in v] if k.startswith("chart:") else v)
                for k, (t, v) in saved.items() if k.startswith(_KEEP) and 0 <= now - t < _KEEP_FOR}
    except FileNotFoundError:
        return 0
    except (OSError, TypeError, ValueError, AttributeError) as e:
        print(f"[market_data] price cache not read: {e}")
        return 0
    for k, v in rows.items():
        _cache.setdefault(k, v)
    return len(rows)


# Stablecoins we never want in a "what's a good buy" screener.
STABLES = {
    "USDT", "USDC", "DAI", "BUSD", "TUSD", "USDP", "USDD", "FDUSD",
    "PYUSD", "GUSD", "FRAX", "LUSD", "USDE", "USDS", "EURT",
}

CG_BASE = "https://api.coingecko.com/api/v3"
UA = {"User-Agent": "Mozilla/5.0 (SwingTerminal)"}


# ── Crypto: CoinGecko ─────────────────────────────────────

def crypto_markets(limit: int = 15) -> list[dict]:
    """Top non-stablecoin coins by market cap, with sparkline + % changes + score."""
    cached = _get("cg_markets", 300)
    if cached is not None:
        return cached  # type: ignore[return-value]

    try:
        r = requests.get(
            f"{CG_BASE}/coins/markets",
            params={
                "vs_currency": "usd",
                "order": "market_cap_desc",
                "per_page": 40,
                "page": 1,
                "sparkline": "true",
                "price_change_percentage": "24h,7d,30d,1y",
            },
            headers=UA,
            timeout=15,
        )
        r.raise_for_status()
        raw = r.json()
    except Exception as e:
        print(f"[market_data] crypto_markets error: {e}")
        return _get("cg_markets_stale", 86400) or []  # last good, up to a day old

    coins: list[dict] = []
    for c in raw:
        sym = (c.get("symbol") or "").upper()
        if sym in STABLES or "_" in sym:  # "_" = tokenized RWAs (e.g. FIGR_HELOC), not crypto
            continue
        spark = (c.get("sparkline_in_7d") or {}).get("price") or []
        coins.append({
            "id": c.get("id"),
            "symbol": sym,
            "name": c.get("name"),
            "image": c.get("image"),
            "price": c.get("current_price"),
            "market_cap": c.get("market_cap"),
            "change_24h": c.get("price_change_percentage_24h_in_currency"),
            "change_7d": c.get("price_change_percentage_7d_in_currency"),
            "change_30d": c.get("price_change_percentage_30d_in_currency"),
            "change_1y": c.get("price_change_percentage_1y_in_currency"),
            "sparkline": [round(p, 4) for p in spark][-56:],  # ~last 7d hourly, trimmed
        })
        if len(coins) >= limit:
            break

    # Attach the long-term score using daily history (cached per coin).
    for coin in coins:
        hist = crypto_history(coin["id"], coin["symbol"])
        coin["score"] = scoring.long_term_score(hist) if hist else None

    _set("cg_markets", coins)
    _set("cg_markets_stale", coins)
    return coins


def _coinbase_daily(symbol: str | None) -> list[tuple[float, float]]:
    """~1y of Coinbase daily closes [(unix_s, close)], or [] if the coin isn't listed there."""
    if not symbol:
        return []
    try:
        import charts  # local import: charts imports this module
        return charts._coinbase(symbol.upper(), 86_400, 365 * 86_400)
    except Exception as e:
        print(f"[market_data] coinbase daily {symbol} error: {e}")
        return []


_cg_cooldown_until = 0.0  # CoinGecko said 429: skip it until this time and use the fallbacks


def _cg_get(path: str, params: dict, timeout: float = 15):
    """GET a CoinGecko endpoint, or None while rate-limited or on any failure.

    The free tier allows only a handful of calls a minute. After one 429 every caller
    backs off for a minute instead of each coin in a loop earning its own 429.
    """
    global _cg_cooldown_until
    if time.time() < _cg_cooldown_until:
        return None
    try:
        r = requests.get(f"{CG_BASE}{path}", params=params, headers=UA, timeout=timeout)
        if r.status_code == 429:
            _cg_cooldown_until = time.time() + 60
            print(f"[market_data] coingecko rate limited on {path}; using fallbacks for 60s")
            return None
        r.raise_for_status()
        return r.json()
    except Exception as e:
        print(f"[market_data] coingecko {path} error: {e}")
        return None


def _crypto_daily(coin_id: str, symbol: str | None = None) -> list[tuple[float, float]]:
    """~1y of daily (unix_s, close) for one coin. One fetch feeds scoring and the chart. Cached 6h."""
    key = f"cg_daily:{coin_id}"
    cached = _get(key, 6 * 3600)
    if cached is not None:
        return cached  # type: ignore[return-value]
    raw = _cg_get(f"/coins/{coin_id}/market_chart", {"vs_currency": "usd", "days": 365, "interval": "daily"})
    pts = [(ms / 1000, float(p)) for ms, p in (raw or {}).get("prices", []) if p]
    if not pts:  # rate-limited or unknown to CoinGecko: try Coinbase, then last good
        pts = _coinbase_daily(symbol) or (_get(f"{key}:stale", 86400) or [])
    if pts:
        _set(key, pts)
        _set(f"{key}:stale", pts)
    return pts  # an empty result is NOT cached, so the next request retries


def crypto_history(coin_id: str, symbol: str | None = None) -> list[float]:
    """~1y of daily closes for one coin (for scoring)."""
    return [c for _, c in _crypto_daily(coin_id, symbol)]


def crypto_history_dated(coin_id: str, symbol: str | None = None) -> list[dict]:
    """~1y of daily {date, price} for charting."""
    from datetime import datetime, timezone
    return [{"date": datetime.fromtimestamp(t, tz=timezone.utc).strftime("%Y-%m-%d"), "price": round(c, 6)}
            for t, c in _crypto_daily(coin_id, symbol)]


def stock_history_dated(ticker: str) -> list[dict]:
    """~2y of daily {date, price} for charting (extra history => mature 200DMA). Cached 6h."""
    key = f"yf_histd:{ticker}"
    cached = _get(key, 6 * 3600)
    if cached is not None:
        return cached  # type: ignore[return-value]
    yf = _yf()
    points: list[dict] = []
    if yf is not None:
        try:
            hist = yf.Ticker(ticker).history(period="2y")
            for idx, close in zip(hist.index, hist["Close"].tolist()):
                points.append({"date": idx.strftime("%Y-%m-%d"), "price": round(float(close), 4)})
        except Exception as e:
            print(f"[market_data] stock_history_dated {ticker} error: {e}")
            points = _get(f"{key}:stale", 86400) or []
    _set(key, points)
    if points:
        _set(f"{key}:stale", points)
    return points


def history_with_scores(kind: str, key_id: str) -> dict:
    """Dated price + point-in-time score series for the detail chart."""
    if kind == "crypto":
        sym = next((c["symbol"] for c in (_get("cg_markets", 86400) or []) if c.get("id") == key_id), None)
        points = crypto_history_dated(key_id, sym)
    else:
        points = stock_history_dated(key_id)
    prices = [p["price"] for p in points]
    scores = scoring.score_series(prices)
    rows = [{"date": p["date"], "price": p["price"], "score": s}
            for p, s in zip(points, scores)]
    # For stocks we pulled 2y so scores are mature; show the last ~year.
    if kind == "stock":
        rows = rows[-365:]
    return {"symbol": key_id, "kind": kind, "points": rows}


def crypto_categories(limit: int = 12, min_market_cap: float = 5e8) -> list[dict]:
    """Crypto narratives sorted by 24h market-cap move (real ones only)."""
    cached = _get("cg_cats", 900)
    if cached is not None:
        return cached  # type: ignore[return-value]
    try:
        r = requests.get(f"{CG_BASE}/coins/categories", headers=UA, timeout=15)
        r.raise_for_status()
        raw = r.json()
    except Exception as e:
        print(f"[market_data] crypto_categories error: {e}")
        return _get("cg_cats_stale", 86400) or []

    cats = []
    for c in raw:
        mc = c.get("market_cap") or 0
        change = c.get("market_cap_change_24h")
        if mc < min_market_cap or change is None:
            continue
        cats.append({
            "name": c.get("name"),
            "market_cap": mc,
            "change_24h": change,
            "volume_24h": c.get("volume_24h"),
            "top_coins": [t for t in (c.get("top_3_coins") or [])][:3],
        })
    cats.sort(key=lambda x: x["change_24h"], reverse=True)
    cats = cats[:limit]
    _set("cg_cats", cats)
    _set("cg_cats_stale", cats)
    return cats


# ── Market context (Fear & Greed, BTC dominance) ──────────

def crypto_context() -> dict:
    """Crypto-wide regime: Fear & Greed (alternative.me) + BTC dominance / total mcap (CoinGecko)."""
    cached = _get("crypto_context", 600)
    if cached is not None:
        return cached  # type: ignore[return-value]

    out: dict = {"fng_value": None, "fng_label": None, "btc_dominance": None,
                 "total_mcap": None, "mcap_change_24h": None}
    try:
        r = requests.get("https://api.alternative.me/fng/", timeout=10)
        r.raise_for_status()
        d = r.json()["data"][0]
        out["fng_value"] = int(d["value"])
        out["fng_label"] = d["value_classification"]
    except Exception as e:
        print(f"[market_data] fear&greed error: {e}")
    try:
        r = requests.get(f"{CG_BASE}/global", headers=UA, timeout=10)
        r.raise_for_status()
        g = r.json()["data"]
        out["btc_dominance"] = round(g["market_cap_percentage"].get("btc", 0), 1)
        out["eth_dominance"] = round(g["market_cap_percentage"].get("eth", 0), 1)
        out["total_mcap"] = g["total_market_cap"].get("usd")
        out["mcap_change_24h"] = round(g.get("market_cap_change_percentage_24h_usd", 0), 2)
    except Exception as e:
        print(f"[market_data] global error: {e}")

    # Simple alt-strength read: lower BTC dominance + green market = alts leading.
    dom = out.get("btc_dominance")
    if dom is not None:
        out["alt_read"] = "Alts leading" if dom < 50 else "BTC leading" if dom > 58 else "Mixed"
    _set("crypto_context", out)
    return out


# ── Stocks: yfinance ──────────────────────────────────────

def _yf():
    """Import yfinance lazily so the rest of the app runs even if it's missing."""
    try:
        import yfinance as yf
        return yf
    except Exception as e:
        print(f"[market_data] yfinance unavailable: {e}")
        return None


def stock_history(ticker: str) -> list[float]:
    """~1y of daily closes for a stock (for scoring). Cached 6h."""
    key = f"yf_hist:{ticker}"
    cached = _get(key, 6 * 3600)
    if cached is not None:
        return cached  # type: ignore[return-value]
    yf = _yf()
    closes: list[float] = []
    if yf is not None:
        try:
            hist = yf.Ticker(ticker).history(period="1y")
            closes = [float(x) for x in hist["Close"].dropna().tolist()]
        except Exception as e:
            print(f"[market_data] stock_history {ticker} error: {e}")
            closes = _get(f"{key}:stale", 86400) or []
    _set(key, closes)
    if closes:
        _set(f"{key}:stale", closes)
    return closes


def prefetch_stock_histories(tickers: list[str]) -> None:
    """Warm the stock_history cache for many tickers with one batched yfinance call."""
    missing = [t for t in tickers if _get(f"yf_hist:{t}", 6 * 3600) is None]
    yf = _yf()
    if not missing or yf is None:
        return
    try:
        df = yf.download(missing, period="1y", group_by="ticker", threads=True,
                         progress=False, auto_adjust=True)
    except Exception as e:
        print(f"[market_data] bulk download error: {e}")
        return
    for t in missing:
        try:
            closes = [float(x) for x in df[t]["Close"].dropna().tolist()]
        except Exception:
            continue  # leave uncached; stock_history() will retry it individually
        if closes:
            _set(f"yf_hist:{t}", closes)
            _set(f"yf_hist:{t}:stale", closes)


def _pct(closes: list[float], days: int) -> float | None:
    if len(closes) <= days or not closes[-days - 1]:
        return None
    return round((closes[-1] / closes[-days - 1] - 1) * 100, 2)


def stock_momentum(ticker: str) -> dict:
    """1D / 1W / 1M / 3M % change + distance from the 52-week high."""
    closes = stock_history(ticker)
    if not closes:
        return {"chg_1d": None, "chg_1w": None, "chg_1m": None, "chg_3m": None, "off_high": None}
    hi = max(closes)
    return {
        "chg_1d": _pct(closes, 1), "chg_1w": _pct(closes, 5),
        "chg_1m": _pct(closes, 21), "chg_3m": _pct(closes, 63),
        "off_high": round((closes[-1] / hi - 1) * 100, 2) if hi else None,
    }


def stock_score(ticker: str) -> dict | None:
    """Long-term score for a single stock."""
    closes = stock_history(ticker)
    score = scoring.long_term_score(closes) if closes else None
    if score is None:
        return {"symbol": ticker, "price": closes[-1] if closes else None, "score": None}
    return {"symbol": ticker, "price": round(closes[-1], 2), "score": score}


def stock_quote(ticker: str) -> dict:
    """Price + analyst context for the earnings projection. Cached 1h."""
    key = f"yf_quote:{ticker}"
    cached = _get(key, 3600)
    if cached is not None:
        return cached  # type: ignore[return-value]
    yf = _yf()
    out = {"symbol": ticker, "price": None, "target_mean": None, "recommendation": None}
    if yf is not None:
        try:
            info = yf.Ticker(ticker).info
            out["price"] = info.get("currentPrice") or info.get("regularMarketPrice")
            out["target_mean"] = info.get("targetMeanPrice")
            out["recommendation"] = info.get("recommendationKey")
        except Exception as e:
            print(f"[market_data] stock_quote {ticker} error: {e}")
    _set(key, out)
    return out


def stock_earnings(ticker: str) -> dict | None:
    """Next earnings date + a simple analyst-derived projection. Cached 12h."""
    key = f"yf_earn:{ticker}"
    cached = _get(key, 12 * 3600)
    if cached is not None:
        return cached  # type: ignore[return-value]

    from risk import BROAD_FUNDS, LEVERAGED, MAJOR_CRYPTO
    # Funds have no earnings report of their own; never show one for VOO, IVV, IBIT and the like.
    is_fund = ticker.upper() in BROAD_FUNDS | LEVERAGED | MAJOR_CRYPTO
    yf = _yf()
    next_date = None
    if yf is not None and not is_fund:
        try:
            from datetime import datetime, timezone
            today = datetime.now(timezone.utc).date()
            df = yf.Ticker(ticker).get_earnings_dates(limit=12)
            if df is not None and not df.empty:
                # Index is a DatetimeIndex of earnings dates. Pick the soonest one
                # that's today or later; fall back to the most recent past date.
                dates = sorted(d.date() for d in df.index.to_pydatetime())
                upcoming = [d for d in dates if d >= today]
                pick = upcoming[0] if upcoming else (dates[-1] if dates else None)
                next_date = str(pick) if pick else None
        except Exception as e:
            print(f"[market_data] stock_earnings {ticker} error: {e}")

    quote = stock_quote(ticker)
    projection, bias = _project(quote)
    out = {
        "symbol": ticker,
        "next_earnings": next_date,
        "price": quote.get("price"),
        "target_mean": quote.get("target_mean"),
        "recommendation": quote.get("recommendation"),
        "bias": bias,
        "projection": projection,
    }
    _set(key, out)
    return out


def spot_price(symbol: str, stock_fallback: bool = True) -> float | None:
    """Best-effort current price for any signal symbol (crypto via Coinbase, else stock).

    Cached 60s. Tries Coinbase spot on the base ticker first (handles SOLUSD/SOL/BTCUSDT),
    then falls back to a Yahoo stock quote.
    """
    key = f"spot:{symbol}:{int(stock_fallback)}"
    cached = _get(key, 60)
    if cached is not None:
        return cached  # type: ignore[return-value]

    base = symbol.upper()
    for suffix in ("USDT", "USDC", "USD", "PERP", "-PERP"):
        if base.endswith(suffix):
            base = base[: -len(suffix)]
            break

    price = None
    try:
        r = requests.get(f"https://api.coinbase.com/v2/prices/{base}-USD/spot", headers=UA, timeout=8)
        if r.ok:
            price = float(r.json()["data"]["amount"])
    except Exception:
        price = None

    if price is None and stock_fallback:
        q = stock_quote(symbol.upper())
        price = q.get("price")

    if price is not None:
        _set(key, price)
    return price


def _coingecko_quote(sym: str) -> tuple[float | None, float | None]:
    """(price, price 24h ago) for a coin in universe.COINS, from CoinGecko's free simple-price."""
    import universe  # local import: keeps this module free of app imports at load time
    c = universe.coin(sym)
    if not c:
        return None, None
    try:
        r = requests.get(f"{CG_BASE}/simple/price", params={"ids": c["id"], "vs_currencies": "usd",
                         "include_24hr_change": "true"}, headers=UA, timeout=8)
        if r.ok:
            j = r.json().get(c["id"]) or {}
            p, ch = j.get("usd"), j.get("usd_24h_change")
            if p:
                return float(p), (float(p) / (1 + ch / 100) if ch is not None else None)
    except Exception as e:
        print(f"[market_data] coingecko quote {sym} error: {e}")
    return None, None


_OCC = re.compile(r"([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})")


def _pos(x) -> float | None:
    """A usable price: a finite number above zero, else None."""
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and v > 0 else None


def _option_chain_quote(yf, occ: str) -> dict | None:
    """What an OCC contract's row in its underlying's option chain says, per share:
    {"bid", "ask", "last"}, each None when it isn't quoted. None when the chain can't be read."""
    m = _OCC.fullmatch(occ)
    if not m:
        return None
    root, yy, mm, dd, cp, _ = m.groups()
    try:
        chain = yf.Ticker(root).option_chain(f"20{yy}-{mm}-{dd}")
        table = chain.calls if cp == "C" else chain.puts
        row = table[table["contractSymbol"] == occ]
        if row.empty:
            return None
        r = row.iloc[0]
        return {"bid": _pos(r.get("bid")), "ask": _pos(r.get("ask")), "last": _pos(r.get("lastPrice"))}
    except Exception as e:
        print(f"[market_data] option chain {occ} error: {e}")
        return None


def _option_quote(yf, occ: str) -> tuple[float | None, float | None]:
    """(price, previous close) per share for an option contract, marked the way brokers do.

    The middle of bid and ask comes first: a long-dated contract can go days without a trade, so
    its last trade may be far from what it is worth. Offers disappear while the market is closed;
    then the last middle we saw stands, and only without one do we use the last trade.
    The previous close is a trade too, so it is only compared when the last trade is inside today's
    offers. Otherwise the "change today" would mostly be the old trade catching up.
    """
    trade = prev = None
    try:
        fi = yf.Ticker(occ).fast_info
        trade, prev = _pos(fi["last_price"]), _pos(fi["previous_close"])
    except Exception as e:
        print(f"[market_data] live_quote option {occ} error: {e}")
    q = _option_chain_quote(yf, occ) or {"bid": None, "ask": None, "last": None}
    bid, ask = q["bid"], q["ask"]
    if bid and ask and ask >= bid:
        mid = (bid + ask) / 2
        _set(f"option-mid:{occ}", mid)
        return mid, prev if trade is not None and bid <= trade <= ask else None
    mid = _get(f"option-mid:{occ}", 5 * 86400)  # long enough for a holiday weekend
    if mid is not None:
        return mid, None
    return (trade, prev) if trade is not None else (q["last"], None)


QUOTE_TTL = 180


def live_quote(symbol: str, kind: str) -> dict:
    """Live price + 24h/1D % change for a holding. Cached 3 min (kept warm in the background).

    Crypto: Coinbase Exchange 24h stats (last vs 24h open). Stocks: yfinance
    fast_info (last vs previous close).
    """
    sym = symbol.upper()
    key = f"live:{kind}:{sym}"
    cached = _get(key, QUOTE_TTL)
    if cached is not None:
        return cached  # type: ignore[return-value]
    fetch = lambda: fetch_once(key, QUOTE_TTL, lambda: _fetch_quote(sym, kind, key))  # noqa: E731
    if page_is_waiting():
        old = _get(key, QUOTE_TTL + STALE_OK)
        if old is not None:
            refresh_soon(key, fetch)
            return old  # type: ignore[return-value]
    return fetch()


def _fetch_quote(sym: str, kind: str, key: str) -> dict:
    if _get(f"{key}:miss", MISS_TTL):
        return {"price": None, "change_1d": None}

    price = prev = None
    if kind == "crypto":
        try:
            r = requests.get(f"https://api.exchange.coinbase.com/products/{sym}-USD/stats",
                             headers=UA, timeout=8)
            if r.ok:
                j = r.json()
                price, prev = float(j["last"]), float(j["open"])
        except Exception as e:
            print(f"[market_data] live_quote {sym} error: {e}")
        if price is None:  # not on Coinbase (e.g. NIGHT): CoinGecko by id, then generic spot
            price, prev = _coingecko_quote(sym)
        if price is None:
            # Coinbase spot only: a coin that shares a ticker with a stock or ETF (LIT, UNI) must show
            # no price instead of the wrong one.
            price = spot_price(sym, stock_fallback=False)
    elif kind == "option":
        # OCC symbol (e.g. AMZN271217C00260000) — per-share premium; caller applies the x100.
        yf = _yf()
        if yf is not None:
            price, prev = _option_quote(yf, sym)
        if price is None:  # keep the last mark we saw instead of dropping the position from the totals
            last = _get(f"{key}:last", 7 * 86400)
            if last is not None:
                _set(key, last)  # don't re-ask the feed on every request while it has nothing
                return last  # type: ignore[return-value]
    else:
        yf = _yf()
        if yf is not None:
            try:
                fi = yf.Ticker(sym).fast_info
                price, prev = fi["last_price"], fi["previous_close"]
            except Exception as e:
                print(f"[market_data] live_quote {sym} error: {e}")
        if price is None:
            closes = stock_history(sym)
            if closes:
                price, prev = closes[-1], closes[-2] if len(closes) > 1 else None

    out = {
        "price": round(float(price), 6) if price is not None else None,
        "change_1d": round((price / prev - 1) * 100, 2) if price and prev else None,
    }
    if price is not None:
        _set(key, out)
        if kind == "option":
            _set(f"{key}:last", {**out, "change_1d": None})
    else:
        _set(f"{key}:miss", True)
    return out


def _project(quote: dict) -> tuple[str, str]:
    """Bullish/bearish lean from analyst target vs price (no AI needed)."""
    price = quote.get("price")
    target = quote.get("target_mean")
    rec = (quote.get("recommendation") or "").replace("_", " ")
    rec = "" if rec == "none" else rec
    if price and target:
        upside = (target - price) / price * 100
        if upside >= 8:
            return (f"Analysts target ${target:.0f} (+{upside:.0f}% upside){' · ' + rec if rec else ''}", "bullish")
        if upside <= -8:
            return (f"Analysts target ${target:.0f} ({upside:.0f}% downside){' · ' + rec if rec else ''}", "bearish")
        return (f"Analysts target ${target:.0f} ({upside:+.0f}%){' · ' + rec if rec else ''}", "neutral")
    if rec:
        bias = "bullish" if "buy" in rec else "bearish" if "sell" in rec else "neutral"
        return (f"Analyst consensus: {rec}", bias)
    return ("No analyst data available", "neutral")
