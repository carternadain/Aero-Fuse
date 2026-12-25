"""Futures tab: a daily direction read for Bitcoin, a plain market brief, research links,
and what carter's own Toobit trades say.

The direction read is a lean, not a forecast. Each input gives a score from -1 (down) to +1
(up) with a plain reason, and they are weighed together:

  * Trend: price against its 20 and 50 day averages (Coinbase daily closes).
  * Liquidation pull: which side holds more estimated liquidations nearby (liqmap.py).
    Price often gets drawn toward the bigger pile, because those stops feed the move.
  * Funding and the long/short account ratio (OKX BTC perpetual): when one side is crowded
    and paying to stay in, the move against it tends to come next. Read contrarian.
  * Open interest: new money arriving behind a move backs it.
  * Fear and greed: only counts at the extremes, contrarian.

Under a set score the answer is "no clear edge". One read is saved per UTC day and graded
24 hours later, so the tab can show how past calls did. All sources are free and keyless.
"""

from __future__ import annotations

import bisect
import threading
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

import requests
from fastapi import APIRouter

import charts
import db
import demo
import econ_calendar
import liqmap
import market_data
import toobit
from market_data import _get, _set

router = APIRouter()

OKX = "https://www.okx.com/api/v5"
UA = {"User-Agent": "swing-terminal/1.0"}

WEIGHTS = {"trend": 2.0, "liq": 1.5, "funding": 1.0, "crowd": 0.75, "flow": 0.75, "mood": 0.5}
LEAN_AT = 0.2      # below this |score|, there's no clear edge
CLEAR_AT = 0.45    # at or above, a clear lean rather than a slight one
FLAT_PCT = 0.25    # a 24h move smaller than this isn't graded right or wrong
READ_TTL = 300


def _clip(x: float, lo: float = -1.0, hi: float = 1.0) -> float:
    return max(lo, min(hi, x))


def _pct(a: float, b: float) -> float:
    return (a / b - 1) * 100 if b else 0.0


def init() -> None:
    with db.conn() as c:
        c.execute(
            """CREATE TABLE IF NOT EXISTS futures_reads (
                day TEXT PRIMARY KEY,      -- UTC date the read was taken
                ts INTEGER NOT NULL,       -- unix seconds
                price REAL NOT NULL,       -- BTC then
                lean TEXT NOT NULL,        -- up | down | none
                score REAL NOT NULL,
                later REAL,                -- BTC 24h later
                result TEXT                -- right | wrong | flat (none stays null)
            )"""
        )


# ── inputs ────────────────────────────────────────────────

def _okx(path: str, params: dict) -> list:
    r = requests.get(f"{OKX}{path}", params=params, headers=UA, timeout=10)
    r.raise_for_status()
    return r.json().get("data") or []


def _cached(key: str, ttl: float, fn):
    hit = _get(key, ttl)
    if hit is not None:
        return hit
    try:
        v = fn()
    except Exception as e:
        print(f"[futures] {key} error: {e}")
        return _get(f"{key}:stale", 6 * 3600)
    _set(key, v)
    _set(f"{key}:stale", v)
    return v


def daily_closes() -> list[float]:
    return _cached("fut:daily", 1800, lambda: [c for _, c in charts._coinbase("BTC", 86_400, 90 * 86_400)]) or []


def hourly() -> list[tuple[int, float]]:
    return _cached("fut:hourly", 900, lambda: charts._coinbase("BTC", 3600, 40 * 86_400)) or []


def funding() -> float | None:
    """Funding per 8 hours, as a percent (0.01 = 0.01%)."""
    d = _cached("fut:funding", 600, lambda: _okx("/public/funding-rate", {"instId": "BTC-USDT-SWAP"}))
    try:
        return float(d[0]["fundingRate"]) * 100
    except Exception:
        return None


def crowd() -> float | None:
    """Accounts long per account short on OKX's BTC perpetual, last hour."""
    d = _cached("fut:ls", 600, lambda: _okx("/rubik/stat/contracts/long-short-account-ratio", {"ccy": "BTC", "period": "1H"}))
    try:
        return float(d[0][1])
    except Exception:
        return None


def oi_change() -> float | None:
    """Open interest change over the last 24 hours, percent."""
    d = _cached("fut:oi", 900, lambda: _okx("/rubik/stat/contracts/open-interest-volume", {"ccy": "BTC", "period": "1H"}))
    try:
        now, then = float(d[0][1]), float(d[24][1])  # newest first, hourly
        return _pct(now, then)
    except Exception:
        return None


def fear_greed() -> tuple[int | None, str | None]:
    c = market_data.crypto_context()
    return c.get("fng_value"), c.get("fng_label")


def liq_levels() -> dict | None:
    try:
        m = liqmap.heatmap("3d", 1)  # high leverage: the levels that matter for the next day or two
    except Exception as e:
        print(f"[futures] liqmap error: {e}")
        return None
    return None if m.get("error") or not m.get("above") and not m.get("below") else m


# ── scoring ───────────────────────────────────────────────

def _sp(v: float) -> str:
    """Signed percent with a real minus sign: +1.8%, −5.3%."""
    return f"{v:+.1f}%".replace("-", "−")


def _fr(v: float) -> str:
    return f"{v:.3f}%".replace("-", "−")


def _money(v: float) -> str:
    return f"${v:,.0f}"


def _usd_short(v: float) -> str:
    return f"${v / 1e9:.1f}B" if v >= 1e9 else f"${v / 1e6:.0f}M" if v >= 1e6 else f"${v / 1e3:.0f}K"


def f_trend(closes: list[float]) -> dict | None:
    if len(closes) < 50:
        return None
    p = closes[-1]
    ma20 = sum(closes[-20:]) / 20
    ma50 = sum(closes[-50:]) / 50
    s = (0.5 if p > ma20 else -0.5) + (0.5 if ma20 > ma50 else -0.5)
    if s > 0.5:
        text = "Price is above its 20 and 50 day averages, and the shorter one is rising over the longer."
    elif s < -0.5:
        text = "Price is below its 20 and 50 day averages, and the shorter one is under the longer."
    elif p > ma20:
        text = "Price is back above its 20 day average, but the bigger trend is still down."
    else:
        text = "Price slipped under its 20 day average while the bigger trend is still up."
    return {"key": "trend", "label": "Trend", "score": s, "text": text}


def f_liq(m: dict | None) -> dict | None:
    if not m:
        return None
    near = lambda rows: sum(r["usd"] / (1 + abs(r["dist_pct"])) for r in rows if abs(r["dist_pct"]) <= 6)  # noqa: E731
    up, dn = near(m.get("above", [])), near(m.get("below", []))
    if up + dn <= 0:
        return None
    s = _clip((up - dn) / (up + dn) * 1.4)
    a = max(m.get("above", []), key=lambda r: r["usd"], default=None)
    b = max(m.get("below", []), key=lambda r: r["usd"], default=None)
    if abs(s) < 0.15:
        text = "Liquidations are stacked about evenly above and below, so they don't pull either way."
    elif s > 0:
        text = f"More is stacked above: about {_usd_short(a['usd'])} of shorts would be forced out near {_money(a['price'])}. Price often gets drawn toward the bigger pile."
    else:
        text = f"More is stacked below: about {_usd_short(b['usd'])} of longs would be forced out near {_money(b['price'])}. Price often gets drawn toward the bigger pile."
    return {"key": "liq", "label": "Liquidation pull", "score": s, "text": text}


def f_funding(r: float | None) -> dict | None:
    if r is None:
        return None
    d = r - 0.01  # 0.01% per 8h is the resting rate
    s = 0.0 if abs(d) < 0.005 else _clip(-d / 0.04)
    if r < 0:
        text = f"Funding is negative ({_fr(r)} every 8 hours): shorts are paying longs, so the crowd leans short. That often fuels a squeeze up."
    elif s <= -0.25:
        text = f"Funding is high ({_fr(r)} every 8 hours): longs are paying up to stay in, a crowded trade that tends to get flushed."
    else:
        text = f"Funding is normal ({_fr(r)} every 8 hours), so neither side is overcrowded."
    return {"key": "funding", "label": "Funding", "score": s, "text": text}


def f_crowd(ratio: float | None) -> dict | None:
    if ratio is None:
        return None
    if ratio > 2.2:
        s = _clip(-(ratio - 2.2) / 1.2 - 0.3)
        text = f"{ratio:.1f} accounts are long for every one short. When most are on one side, price tends to hunt them."
    elif ratio < 1.0:
        s = _clip((1.0 - ratio) / 0.5 + 0.3)
        text = f"Only {ratio:.1f} accounts are long per short: more people are betting down than usual."
    else:
        s = 0.0
        text = f"{ratio:.1f} accounts long per short, a normal mix."
    return {"key": "crowd", "label": "Crowd", "score": s, "text": text}


def f_flow(oi: float | None, move24: float | None) -> dict | None:
    if oi is None or move24 is None:
        return None
    if oi >= 2 and abs(move24) >= 0.5:
        s = 0.6 if move24 > 0 else -0.6
        text = f"Open interest is up {oi:.1f}% in a day while price moved {_sp(move24)}: new money is backing the move."
    elif oi <= -2 and abs(move24) >= 0.5:
        s = -0.25 if move24 > 0 else 0.25
        text = f"Open interest fell {abs(oi):.1f}% while price moved {_sp(move24)}: positions closing, not new conviction. Moves like that often fade."
    else:
        s = 0.0
        text = f"Open interest changed {_sp(oi)} in a day, nothing unusual."
    return {"key": "flow", "label": "Money in or out", "score": s, "text": text}


def f_mood(v: int | None, label: str | None) -> dict | None:
    if v is None:
        return None
    if v >= 75:
        return {"key": "mood", "label": "Mood", "score": -0.6, "text": f"Fear and greed is {v} ({label}). Extreme greed has often come before pullbacks."}
    if v <= 25:
        return {"key": "mood", "label": "Mood", "score": 0.6, "text": f"Fear and greed is {v} ({label}). Extreme fear has often come before bounces."}
    return {"key": "mood", "label": "Mood", "score": 0.0, "text": f"Fear and greed is {v} ({label}), not at an extreme."}


def combine(factors: list[dict]) -> dict:
    used = [f for f in factors if f]
    w = sum(WEIGHTS[f["key"]] for f in used)
    score = sum(WEIGHTS[f["key"]] * f["score"] for f in used) / w if w else 0.0
    lean = "up" if score >= LEAN_AT else "down" if score <= -LEAN_AT else "none"
    strength = "clear" if abs(score) >= CLEAR_AT else "slight" if lean != "none" else None
    ups = sum(1 for f in used if f["score"] > 0.1)
    downs = sum(1 for f in used if f["score"] < -0.1)
    flat = len(used) - ups - downs
    def n(k: int, what: str) -> str:
        return f"{k} {'signal points' if k == 1 else 'signals point'} {what}" if what != "neutral" else f"{k} neutral"
    parts = sorted(((ups, "up"), (downs, "down")), key=lambda x: -x[0]) + [(flat, "neutral")]
    tally = ", ".join(n(k, w) if i == 0 else n(k, w).replace(" signals", "").replace(" signal", "") for i, (k, w) in enumerate((p for p in parts if p[0])))
    top = max(used, key=lambda f: abs(f["score"]) * WEIGHTS[f["key"]], default=None)
    if lean == "none":
        headline = "No clear edge"
        why = f"{tally[0].upper() + tally[1:]}. They cancel out, and days like this are the easiest to lose money on." if used else "Not enough data yet."
    else:
        word = "up" if lean == "up" else "down"
        headline = f"{'Leaning' if strength == 'clear' else 'Slight lean'} {word}"
        why = tally[0].upper() + tally[1:] + "."
        if top and (top["score"] > 0) == (lean == "up"):
            why += f" {top['label']} counts most here."
    for f in used:
        f["weight"] = WEIGHTS[f["key"]]
        f["score"] = round(f["score"], 2)
    used.sort(key=lambda f: -abs(f["score"]) * f["weight"])
    return {"lean": lean, "strength": strength, "score": round(score, 2), "headline": headline, "why": why,
            "factors": used, "count": len(used)}


# ── the read, the brief, the record ───────────────────────

def read() -> dict:
    """The market part is shared and cached; the record comes from this request's database."""
    hit = _get("fut:read", READ_TTL)
    if hit is None:
        hit = market_data.fetch_once("fut:read", READ_TTL, _build)
    return {**hit, "record": track()}


def _build() -> dict:
    closes = daily_closes()
    hrs = hourly()
    price = hrs[-1][1] if hrs else closes[-1] if closes else None
    move24 = _pct(price, hrs[-25][1]) if price and len(hrs) > 25 else None
    move7 = _pct(price, hrs[-169][1]) if price and len(hrs) > 169 else None
    fr, ls, oi = funding(), crowd(), oi_change()
    fng, fng_label = fear_greed()
    m = liq_levels()
    factors = [f_trend(closes), f_liq(m), f_funding(fr), f_crowd(ls), f_flow(oi, move24), f_mood(fng, fng_label)]
    out = combine([f for f in factors if f])
    levels = []
    if m:
        for side, rows in (("above", m.get("above", [])), ("below", m.get("below", []))):
            for r in rows[:2]:
                levels.append({"side": side, "price": r["price"], "usd": r["usd"], "dist_pct": r["dist_pct"]})
    out.update({
        "coin": "BTC", "price": price, "move_24h": round(move24, 2) if move24 is not None else None,
        "move_7d": round(move7, 2) if move7 is not None else None, "levels": levels,
        "brief": brief(price, move24, move7, fr, fng, fng_label, levels),
        "updated": int(time.time()),
    })
    if price and out["count"] >= 3 and not demo.on():
        record(out["lean"], out["score"], price)
    _set("fut:read", out)
    return out


def brief(price, move24, move7, fr, fng, fng_label, levels) -> list[str]:
    """A few plain sentences: what happened, how traders are set, what's coming."""
    s: list[str] = []
    if price:
        t = f"Bitcoin is at {_money(price)}"
        if move24 is not None:
            t += f", {_sp(move24)} in 24 hours"
        if move7 is not None:
            t += f" and {_sp(move7)} this week"
        s.append(t + ".")
    if fr is not None:
        s.append(f"Funding is {_fr(fr)} every 8 hours" + (", so shorts are paying longs." if fr < 0 else ", longs are paying up." if fr > 0.03 else ", about normal."))
    if fng is not None:
        s.append(f"Fear and greed reads {fng}, {(fng_label or '').lower()}.")
    up = next((lv for lv in levels if lv["side"] == "above"), None)
    dn = next((lv for lv in levels if lv["side"] == "below"), None)
    if up and dn:
        s.append(f"Nearest big liquidation piles: {_money(up['price'])} above ({_sp(up['dist_pct'])}) and {_money(dn['price'])} below ({_sp(dn['dist_pct'])}).")
    soon = [e for e in econ_calendar.upcoming(2)]
    if soon:
        e = soon[0]
        d = datetime.fromisoformat(e["date"]).date()
        day = "today" if d == datetime.now(toobit.TZ).date() else "tomorrow" if d == datetime.now(toobit.TZ).date() + timedelta(days=1) else d.strftime("%A")
        s.append(f"{e['event']} {'is expected' if e.get('approx') else 'comes out'} {day}. Big US data often swings crypto, so expect wider moves.")
    return s


def record(lean: str, score: float, price: float, now: float | None = None) -> None:
    now = now or time.time()
    day = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
    with db.conn() as c:
        c.execute("INSERT OR IGNORE INTO futures_reads (day, ts, price, lean, score) VALUES (?,?,?,?,?)",
                  (day, int(now), price, lean, score))


def grade(hours: list[tuple[int, float]] | None = None, now: float | None = None) -> None:
    """Fill in the price 24 hours after each read and whether the lean was right."""
    now = now or time.time()
    hours = hours if hours is not None else hourly()
    if not hours:
        return
    with db.conn() as c:
        rows = c.execute("SELECT day, ts, price, lean FROM futures_reads WHERE later IS NULL AND ts <= ?",
                         (int(now) - 86_400,)).fetchall()
        for r in rows:
            target = r["ts"] + 86_400
            near = min(hours, key=lambda h: abs(h[0] - target))
            if abs(near[0] - target) > 2 * 3600:
                continue  # no candle close enough to the 24h mark
            later = near[1]
            move = _pct(later, r["price"])
            if r["lean"] == "none":
                result = None
            elif abs(move) < FLAT_PCT:
                result = "flat"
            else:
                result = "right" if (move > 0) == (r["lean"] == "up") else "wrong"
            c.execute("UPDATE futures_reads SET later=?, result=? WHERE day=?", (later, result, r["day"]))


def track(days: int = 30) -> dict:
    init()  # the demo database doesn't have the table yet
    grade()
    with db.conn() as c:
        rows = [dict(r) for r in c.execute("SELECT * FROM futures_reads ORDER BY day DESC LIMIT ?", (days,))]
    right = sum(1 for r in rows if r["result"] == "right")
    wrong = sum(1 for r in rows if r["result"] == "wrong")
    return {
        "right": right, "wrong": wrong,
        "flat": sum(1 for r in rows if r["result"] == "flat"),
        "no_edge": sum(1 for r in rows if r["lean"] == "none"),
        "days": [{"day": r["day"], "lean": r["lean"], "price": r["price"], "later": r["later"],
                  "move": round(_pct(r["later"], r["price"]), 2) if r["later"] else None, "result": r["result"]}
                 for r in rows[:14]],
    }


def read_loop():
    """Take the day's read soon after midnight UTC even if nobody opens the tab, and grade old ones."""
    time.sleep(120)
    while True:
        try:
            read()
        except Exception as e:  # never let the loop die
            print(f"[futures] read loop: {e!r}")
        time.sleep(3600)


# ── research links ────────────────────────────────────────

RESEARCH = [
    ('"Crypto Daybook Americas"', "CoinDesk Daybook"),
    ('coindesk "Asia Morning Briefing"', "CoinDesk Asia"),
]


def research() -> dict:
    """The latest free daily crypto briefs, newest first. Headlines and links only."""
    def fetch():
        items: list[dict] = []
        for q, label in RESEARCH:
            try:
                r = requests.get("https://news.google.com/rss/search",
                                 params={"q": f"{q} when:3d", "hl": "en-US", "gl": "US", "ceid": "US:en"},
                                 headers={"User-Agent": "Mozilla/5.0"}, timeout=10)
                r.raise_for_status()
                found = [it for it in ET.fromstring(r.content).iter("item") if "coindesk" in (it.findtext("source") or "").lower()]
                for it in found[:2]:
                    src = it.findtext("source") or ""
                    items.append({"title": (it.findtext("title") or "").removesuffix(f" - {src}"),
                                  "url": it.findtext("link") or "", "label": label,
                                  "published": it.findtext("pubDate") or ""})
            except Exception as e:
                print(f"[futures] research {label}: {e}")
        def ts(i):
            try:
                return datetime.strptime(i["published"], "%a, %d %b %Y %H:%M:%S %Z").timestamp()
            except Exception:
                return 0
        items.sort(key=ts, reverse=True)
        return items[:4]
    return {"items": _cached("fut:research", 1800, fetch) or []}


# ── your own trading ──────────────────────────────────────

def you(now: float | None = None) -> dict:
    """Today, this week and this month from the Toobit history, plus the habit that cost the most lately."""
    now = now or time.time()
    rows: list[dict] = []
    if not demo.on():  # Toobit is off in the demo
        with db.conn() as c:
            rows = [dict(r) for r in c.execute("SELECT * FROM toobit_positions WHERE close_ts >= ? ORDER BY open_ts",
                                               (int(now) - 90 * 86_400,))]
    today = datetime.fromtimestamp(now, toobit.TZ).date().isoformat()

    def span(rs):
        return {"net": round(sum(r["net"] for r in rs), 2), "count": len(rs),
                "wins": sum(1 for r in rs if r["net"] > 0), "losses": sum(1 for r in rs if r["net"] < 0)}
    day = [r for r in rows if toobit.local_day(r["close_ts"]) == today]
    week = [r for r in rows if r["close_ts"] >= now - 7 * 86_400]
    month = [r for r in rows if r["close_ts"] >= now - 30 * 86_400]

    # habits over the last 90 days
    loss_closes = sorted(r["close_ts"] for r in rows if r["net"] < 0)
    revenge = []
    for r in rows:
        i = bisect.bisect_right(loss_closes, r["open_ts"])  # the last loss closed at or before this open
        if i and r["open_ts"] - loss_closes[i - 1] <= 15 * 60:
            revenge.append(r)
    big = [r for r in rows if (r["qty"] or 0) * (r["open_avg"] or 0) > 2500]
    liq = [r for r in rows if r["liquidated"]]
    fees = sum(r["open_fee"] + r["close_fee"] for r in rows)
    habits = [
        {"key": "revenge", "label": "Trades opened within 15 minutes of a loss", "count": len(revenge), "net": round(sum(r["net"] for r in revenge), 2)},
        {"key": "big", "label": "Positions over $2,500", "count": len(big), "net": round(sum(r["net"] for r in big), 2)},
        {"key": "liq", "label": "Liquidations", "count": len(liq), "net": round(sum(r["net"] for r in liq), 2)},
        {"key": "fees", "label": "Fees paid", "count": len(rows), "net": round(fees, 2)},
    ]
    worst = min((h for h in habits if h["count"] and h["net"] < 0), key=lambda h: h["net"], default=None)
    return {"has_data": bool(rows), "today": span(day), "week": span(week), "month": span(month),
            "habits": habits, "worst": worst["key"] if worst else None}


# ── routes ────────────────────────────────────────────────

@router.get("/api/futures/read")
def get_read():
    return read()


@router.get("/api/futures/research")
def get_research():
    return research()


@router.get("/api/futures/you")
def get_you():
    return you()


def start() -> None:
    threading.Thread(target=read_loop, daemon=True).start()
