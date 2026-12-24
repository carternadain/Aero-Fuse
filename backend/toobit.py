"""Toobit futures: every closed position, P&L by day / month / coin, and a tax file.

Two ways in, both landing in `toobit_positions` (one row per closed position, deduped on
market + symbol + open/close second):
- Import: a CSV of the position history read from the signed-in Toobit site. It reaches back
  further than the API does, so it fills the past once.
- Sync: a read-only API key (USER_DATA only, no trading) pulls new closes every 4 hours.
  Toobit keys expire 90 days after they're made, so the page warns before that.

Money is in USDT/USDC and counted as dollars. `net` is what Toobit calls realized P&L:
trading result + opening fee + closing fee + funding (all fees are negative numbers).
Days and tax years use carter's time zone (TZ_NAME, America/Phoenix by default).

The secret never goes to the browser and is left out of the JSON export.
"""

import csv
import hashlib
import hmac
import io
import json
import os
import threading
import time
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

import requests
from fastapi import APIRouter, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

import backup
import db
import demo

router = APIRouter()

API = "https://api.toobit.com"
KEY_DAYS = 90             # Toobit expires every key 90 days after it's made
SYNC_EVERY = 4 * 3600
MARKETS = ("USDT", "USDC")
TZ = ZoneInfo(os.getenv("TZ_NAME", "America/Phoenix"))

COLS = ("market", "symbol", "side", "leverage", "margin_type", "open_ts", "close_ts", "open_avg",
        "close_avg", "qty", "gross", "open_fee", "close_fee", "funding", "net", "liquidated")


def init():
    with db.conn() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS toobit_positions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                market TEXT NOT NULL,            -- USDT | USDC (which futures wallet)
                symbol TEXT NOT NULL,            -- BTCUSDT
                side TEXT NOT NULL,              -- long | short
                leverage REAL,
                margin_type TEXT DEFAULT '',     -- isolated | cross
                open_ts INTEGER NOT NULL,        -- unix seconds
                close_ts INTEGER NOT NULL,
                open_avg REAL,
                close_avg REAL,
                qty REAL,                        -- in coins (0.0739 BTC)
                gross REAL NOT NULL,             -- before fees and funding
                open_fee REAL DEFAULT 0,
                close_fee REAL DEFAULT 0,
                funding REAL DEFAULT 0,
                net REAL NOT NULL,               -- gross + fees + funding
                liquidated INTEGER DEFAULT 0,
                source TEXT DEFAULT 'import',    -- import | api
                UNIQUE (market, symbol, open_ts, close_ts)
            );
            CREATE INDEX IF NOT EXISTS toobit_close ON toobit_positions (close_ts);
            CREATE TABLE IF NOT EXISTS toobit_key (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                api_key TEXT NOT NULL,
                secret TEXT NOT NULL,
                created TEXT NOT NULL,           -- YYYY-MM-DD, for the 90-day warning
                last_sync TEXT,
                last_error TEXT
            );
            """
        )
        _fix_symbols(c)


# ── symbols ───────────────────────────────────────────────

def norm_symbol(s: str) -> str:
    """The site says BTCUSDT; the API can say BTC-SWAP-USDT. Keep one spelling so the same
    position from both isn't saved twice."""
    return str(s).upper().replace("-SWAP-", "").replace("-", "")


def _fix_symbols(c) -> None:
    """Rows saved under the API's spelling: drop the ones already saved the site's way,
    rename the rest."""
    for r in c.execute("SELECT id, market, symbol, open_ts, close_ts FROM toobit_positions "
                       "WHERE symbol LIKE '%-%'").fetchall():
        sym = norm_symbol(r["symbol"])
        if _twin(c, r["market"], sym, r["open_ts"], r["close_ts"]):
            c.execute("DELETE FROM toobit_positions WHERE id=?", (r["id"],))
        else:
            c.execute("UPDATE toobit_positions SET symbol=? WHERE id=?", (sym, r["id"]))


def _twin(c, market: str, symbol: str, open_ts: int, close_ts: int) -> bool:
    """Already saved? Within a second either way: the site's history rounds milliseconds,
    the API's is cut down."""
    return c.execute("SELECT 1 FROM toobit_positions WHERE market=? AND symbol=? AND open_ts BETWEEN ? AND ? "
                     "AND close_ts BETWEEN ? AND ? LIMIT 1",
                     (market, symbol, open_ts - 1, open_ts + 1, close_ts - 1, close_ts + 1)).fetchone() is not None


# ── time ──────────────────────────────────────────────────

def local_day(ts: int) -> str:
    return datetime.fromtimestamp(ts, TZ).date().isoformat()


def year_bounds(year: int) -> tuple[int, int]:
    a = datetime(year, 1, 1, tzinfo=TZ).timestamp()
    b = datetime(year + 1, 1, 1, tzinfo=TZ).timestamp()
    return int(a), int(b)


def _now() -> float:
    return time.time()


# ── saving ────────────────────────────────────────────────

def _f(v, default: float | None = 0.0) -> float | None:
    try:
        return float(v) if v not in (None, "") else default
    except (TypeError, ValueError):
        return default


def save(rows: list[dict], source: str) -> dict:
    """Insert new positions; ones already saved (same market/symbol/open/close) are skipped."""
    added = 0
    with db.conn() as c:
        for r in rows:
            if _twin(c, r["market"], r["symbol"], r["open_ts"], r["close_ts"]):
                continue
            cur = c.execute(
                f"INSERT OR IGNORE INTO toobit_positions ({', '.join(COLS)}, source) "
                f"VALUES ({', '.join('?' * len(COLS))}, ?)",
                (*[r[k] for k in COLS], source))
            added += cur.rowcount
    return {"added": added, "skipped": len(rows) - added}


# CSV written by the history read from Toobit's site (short headers to keep it small).
SHORT = {"m": "market", "sym": "symbol", "side": "side", "lev": "leverage", "mt": "margin_type",
         "open": "open_ts", "close": "close_ts", "oavg": "open_avg", "cavg": "close_avg", "qty": "qty",
         "gross": "gross", "ofee": "open_fee", "cfee": "close_fee", "fund": "funding", "net": "net",
         "liq": "liquidated"}


def parse_csv(text: str) -> list[dict]:
    reader = csv.DictReader(io.StringIO(text.strip().lstrip("\ufeff")))
    heads = [h.strip() for h in (reader.fieldnames or [])]
    names = {h: SHORT.get(h, h) for h in heads}
    missing = {"symbol", "open_ts", "close_ts", "net"} - set(names.values())
    if missing:
        raise ValueError(f"Missing columns: {', '.join(sorted(missing))}")
    out = []
    for i, raw in enumerate(reader, start=2):
        r = {names.get(k.strip(), k.strip()): (v or "").strip() for k, v in raw.items() if k}
        try:
            open_ts, close_ts = int(float(r["open_ts"])), int(float(r["close_ts"]))
        except ValueError:
            raise ValueError(f"Row {i}: open/close must be unix seconds")
        if open_ts > 10**11:  # milliseconds
            open_ts, close_ts = open_ts // 1000, close_ts // 1000
        m = r.get("market", "T").upper()
        market = "USDC" if m in ("C", "USDC") or r["symbol"].upper().endswith("USDC") else "USDT"
        side = r.get("side", "").upper()
        mt = r.get("margin_type", "")
        net = _f(r["net"])
        ofee, cfee, fund = _f(r.get("open_fee")), _f(r.get("close_fee")), _f(r.get("funding"))
        gross = _f(r.get("gross"), None)
        out.append({
            "market": market, "symbol": norm_symbol(r["symbol"]),
            "side": "short" if side in ("S", "SHORT") else "long",
            "leverage": _f(r.get("leverage"), None),
            "margin_type": {"0": "cross", "1": "isolated"}.get(mt, mt.lower()),
            "open_ts": open_ts, "close_ts": close_ts,
            "open_avg": _f(r.get("open_avg"), None), "close_avg": _f(r.get("close_avg"), None),
            "qty": _f(r.get("qty"), None),
            "gross": gross if gross is not None else net - ofee - cfee - fund,
            "open_fee": ofee, "close_fee": cfee, "funding": fund, "net": net,
            "liquidated": 1 if r.get("liquidated", "0") in ("1", "true", "True", "yes") else 0,
        })
    return out


# ── reading ───────────────────────────────────────────────

def _r2(x: float) -> float:
    return round(x + 0.0, 2)


def _positions(year: int | None) -> list[dict]:
    with db.conn() as c:
        if year is None:
            rows = c.execute("SELECT * FROM toobit_positions ORDER BY close_ts DESC").fetchall()
        else:
            a, b = year_bounds(year)
            rows = c.execute("SELECT * FROM toobit_positions WHERE close_ts >= ? AND close_ts < ? "
                             "ORDER BY close_ts DESC", (a, b)).fetchall()
    return [dict(r) for r in rows]


def years() -> list[int]:
    with db.conn() as c:
        ts = [r[0] for r in c.execute("SELECT close_ts FROM toobit_positions")]
    return sorted({int(local_day(t)[:4]) for t in ts}, reverse=True)


def summarize(rows: list[dict]) -> dict:
    wins = [r["net"] for r in rows if r["net"] > 0]
    losses = [r["net"] for r in rows if r["net"] < 0]
    liq = [r["net"] for r in rows if r["liquidated"]]
    fees = sum(r["open_fee"] + r["close_fee"] for r in rows)
    return {
        "count": len(rows), "wins": len(wins), "losses": len(losses),
        "win_rate": round(len(wins) / len(rows) * 100, 1) if rows else None,
        "gross": _r2(sum(r["gross"] for r in rows)), "fees": _r2(fees),
        "funding": _r2(sum(r["funding"] for r in rows)), "net": _r2(sum(r["net"] for r in rows)),
        "avg_win": _r2(sum(wins) / len(wins)) if wins else None,
        "avg_loss": _r2(sum(losses) / len(losses)) if losses else None,
        "best": _r2(max(wins)) if wins else None, "worst": _r2(min(losses)) if losses else None,
        "liquidations": len(liq), "liquidation_net": _r2(sum(liq)),
        "volume": _r2(sum((r["qty"] or 0) * (r["open_avg"] or 0) for r in rows)),
    }


def report(year: int | None = None, limit: int = 60) -> dict:
    ys = years()
    year = year or (ys[0] if ys else datetime.now(TZ).year)
    rows = _positions(year)
    months: dict[str, dict] = {f"{year}-{m:02d}": {"net": 0.0, "count": 0, "fees": 0.0} for m in range(1, 13)}
    days: dict[str, dict] = defaultdict(lambda: {"net": 0.0, "count": 0})
    coins: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        d = local_day(r["close_ts"])
        months[d[:7]]["net"] += r["net"]
        months[d[:7]]["count"] += 1
        months[d[:7]]["fees"] += r["open_fee"] + r["close_fee"]
        days[d]["net"] += r["net"]
        days[d]["count"] += 1
        coins[r["symbol"]].append(r)
    coin_rows = sorted(({"symbol": s, "count": len(v), "net": _r2(sum(x["net"] for x in v)),
                         "fees": _r2(sum(x["open_fee"] + x["close_fee"] for x in v)),
                         "win_rate": round(sum(1 for x in v if x["net"] > 0) / len(v) * 100)}
                        for s, v in coins.items()), key=lambda x: x["net"])
    return {
        "year": year, "years": ys or [year],
        "summary": summarize(rows),
        "months": [{"month": k, "net": _r2(v["net"]), "count": v["count"], "fees": _r2(v["fees"])}
                   for k, v in months.items()],
        "days": [{"date": k, "net": _r2(v["net"]), "count": v["count"]} for k, v in sorted(days.items())],
        "coins": coin_rows,
        "positions": [_out(r) for r in rows[:limit]],
        "total_positions": len(rows),
        "sync": sync_status(),
    }


def today() -> dict:
    """Positions closed so far today (Phoenix), for the sizer's stop-for-the-day warning."""
    a = int(datetime.now(TZ).replace(hour=0, minute=0, second=0, microsecond=0).timestamp())
    with db.conn() as c:
        nets = [r[0] for r in c.execute("SELECT net FROM toobit_positions WHERE close_ts >= ?", (a,))]
    return {"count": len(nets), "losses": sum(1 for n in nets if n < 0), "net": _r2(sum(nets))}


# ── account size for the trade sizer ──────────────────────

ACCOUNT_KEY = "toobit_account"


def account() -> dict | None:
    """What carter says is in the futures account, and the day they said it."""
    raw = db.get_setting(ACCOUNT_KEY)
    if not raw:
        return None
    try:
        v = json.loads(raw)
        return {"amount": float(v["amount"]), "set": str(v["set"])}
    except (ValueError, KeyError, TypeError):
        return None


def _out(r: dict) -> dict:
    return {**{k: r[k] for k in ("id", "market", "symbol", "side", "leverage", "margin_type", "qty",
                                  "open_avg", "close_avg", "liquidated")},
            "opened": datetime.fromtimestamp(r["open_ts"], TZ).isoformat(timespec="minutes"),
            "closed": datetime.fromtimestamp(r["close_ts"], TZ).isoformat(timespec="minutes"),
            "gross": _r2(r["gross"]), "fees": _r2(r["open_fee"] + r["close_fee"]),
            "funding": _r2(r["funding"]), "net": _r2(r["net"])}


# ── tax file ──────────────────────────────────────────────

def coin_of(symbol: str) -> str:
    for q in MARKETS:
        if symbol.endswith(q):
            return symbol[: -len(q)]
    return symbol


def tax_rows(year: int) -> list[dict]:
    """One line per closed position, laid out like Form 8949 (oldest first).

    A perpetual future has no cost basis of its own, so the result goes in one column: a gain
    as proceeds with $0 cost, a loss as cost with $0 proceeds. Fees and funding are already in
    the result. This is the usual way crypto tax tools file derivatives; a preparer may choose
    otherwise.
    """
    out = []
    for r in reversed(_positions(year)):
        opened, sold = local_day(r["open_ts"]), local_day(r["close_ts"])
        held = (date.fromisoformat(sold) - date.fromisoformat(opened)).days
        qty = f"{r['qty']:g} " if r["qty"] else ""
        lev = f" {r['leverage']:g}x" if r["leverage"] else ""
        # Each part rounded to cents first, so every line adds up and the lines add up to the summary.
        gross, fees, funding = _r2(r["gross"]), _r2(r["open_fee"] + r["close_fee"]), _r2(r["funding"])
        net = _r2(gross + fees + funding)
        out.append({
            "description": f"{qty}{coin_of(r['symbol'])} perpetual {r['side']}{lev} ({r['symbol']})",
            "acquired": opened, "sold": sold,
            "proceeds": net if net > 0 else 0.0, "cost": -net if net < 0 else 0.0,
            "gain": net, "term": "long" if held > 365 else "short",
            "gross": gross, "fees": fees, "funding": funding,
            "liquidated": bool(r["liquidated"]), "market": r["market"],
        })
    return out


def tax_csv(year: int) -> str:
    rows = tax_rows(year)
    total = lambda key, keep=lambda r: True: _r2(sum(r[key] for r in rows if keep(r)))
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([f"Toobit futures, tax year {year}. Amounts in USD (USDT/USDC counted 1:1). "
                f"Dates in {TZ.key} time. Made by Aero on {datetime.now(TZ).date().isoformat()}."])
    w.writerow(["Form 8949 has no box for a foreign exchange with no 1099: use Part I box C "
                "(short term) or Part II box F (long term), and ask your preparer to confirm."])
    w.writerow([])
    w.writerow(["Summary"])
    for label, v in (("Closed positions", len(rows)), ("Total gains", total("gain", lambda r: r["gain"] > 0)),
                     ("Total losses", total("gain", lambda r: r["gain"] < 0)),
                     ("Net gain or loss", total("gain")), ("  of which trading result", total("gross")),
                     ("  of which trading fees", total("fees")), ("  of which funding", total("funding")),
                     ("Short term net", total("gain", lambda r: r["term"] == "short")),
                     ("Long term net", total("gain", lambda r: r["term"] == "long")),
                     ("Liquidations (count)", sum(1 for r in rows if r["liquidated"]))):
        w.writerow([label, v])
    w.writerow([])
    w.writerow(["(a) Description", "(b) Date acquired", "(c) Date sold", "(d) Proceeds", "(e) Cost basis",
                "(h) Gain or loss", "Term", "Trading result", "Fees", "Funding", "Liquidated", "Wallet"])
    for r in rows:
        w.writerow([r["description"], r["acquired"], r["sold"], f"{r['proceeds']:.2f}", f"{r['cost']:.2f}",
                    f"{r['gain']:.2f}", r["term"], f"{r['gross']:.2f}", f"{r['fees']:.2f}",
                    f"{r['funding']:.2f}", "yes" if r["liquidated"] else "", r["market"]])
    return buf.getvalue()


def tax_totals(year: int) -> dict | None:
    """One line for Tax Center: the year's futures result, split short/long term."""
    rows = tax_rows(year)
    if not rows:
        return None
    by = {"short": [0.0, 0.0], "long": [0.0, 0.0]}  # [gains, losses]
    for r in rows:
        if r["gain"] > 0:
            by[r["term"]][0] += r["gain"]
        else:
            by[r["term"]][1] -= r["gain"]
    return {"count": len(rows), "first": rows[0]["acquired"], "last": rows[-1]["sold"],
            "st_gain": _r2(by["short"][0]), "st_loss": _r2(by["short"][1]),
            "lt_gain": _r2(by["long"][0]), "lt_loss": _r2(by["long"][1])}


# ── API sync ──────────────────────────────────────────────

class ToobitError(Exception):
    pass


def _key() -> dict | None:
    with db.conn() as c:
        r = c.execute("SELECT * FROM toobit_key WHERE id=1").fetchone()
    return dict(r) if r else None


def sync_status() -> dict:
    k = _key()
    if not k:
        return {"connected": False}
    expires = date.fromisoformat(k["created"]) + timedelta(days=KEY_DAYS)
    return {"connected": True, "key_hint": "…" + k["api_key"][-4:], "created": k["created"],
            "expires": expires.isoformat(), "days_left": (expires - datetime.now(TZ).date()).days,
            "last_sync": k["last_sync"], "last_error": k["last_error"]}


def signed_get(path: str, params: dict, api_key: str, secret: str) -> list | dict:
    q = urlencode({**params, "timestamp": int(_now() * 1000), "recvWindow": 10000})
    sig = hmac.new(secret.encode(), q.encode(), hashlib.sha256).hexdigest()
    try:
        r = requests.get(f"{API}{path}?{q}&signature={sig}", headers={"X-BB-APIKEY": api_key}, timeout=30)
    except requests.RequestException as e:
        raise ToobitError(f"Couldn't reach Toobit ({e.__class__.__name__})")
    try:
        body = r.json()
    except ValueError:
        raise ToobitError(f"Toobit answered {r.status_code} with no data")
    if isinstance(body, dict) and body.get("code") not in (None, 0, 200):
        raise ToobitError(f"Toobit said: {body.get('msg') or body.get('code')}")
    if r.status_code >= 400:
        raise ToobitError(f"Toobit answered {r.status_code}")
    return body


def from_api(p: dict, market: str) -> dict:
    """One closed position from GET /api/v1/futures/historyPositions."""
    gross, net = _f(p.get("realizedPnlWithoutFee")), _f(p.get("realizedPnL"))
    ofee, cfee = _f(p.get("openFee")), _f(p.get("closeFee"))
    funding = _f(p.get("fundingFee"), None)
    if funding is None:  # not in the API's answer: whatever's left after fees is funding
        funding = round(net - gross - ofee - cfee, 8)
    return {"market": market, "symbol": norm_symbol(p["symbol"]),
            "side": "short" if str(p.get("side", "")).upper() == "SHORT" else "long",
            "leverage": _f(p.get("leverage"), None), "margin_type": str(p.get("marginType", "")).lower(),
            "open_ts": int(_f(p["openTime"])) // 1000, "close_ts": int(_f(p["closeTime"])) // 1000,
            "open_avg": _f(p.get("openAvgPrice"), None), "close_avg": _f(p.get("closeAvgPrice"), None),
            "qty": _f(p.get("closeTotalQty"), None), "gross": gross, "open_fee": ofee, "close_fee": cfee,
            "funding": funding, "net": net, "liquidated": 0}


def pull(api_key: str, secret: str, since_ms: int) -> list[dict]:
    """Every position closed since `since_ms`, both wallets. Newest first per page, so walk
    endTime back until a page comes up short."""
    out = []
    for market in MARKETS:
        end = int(_now() * 1000)
        for _ in range(50):
            params = {"startTime": since_ms, "endTime": end, "limit": 1000}
            if market == "USDC":
                params["category"] = "USDC"
            page = signed_get("/api/v1/futures/historyPositions", params, api_key, secret)
            page = [p for p in (page if isinstance(page, list) else []) if str(p.get("status", "CLOSED")) == "CLOSED"
                    or p.get("status") == 2]
            out += [from_api(p, market) for p in page]
            if len(page) < 1000:
                break
            end = min(int(_f(p["closeTime"])) for p in page) - 1
    return out


def sync() -> dict:
    k = _key()
    if not k:
        raise ToobitError("No Toobit key saved")
    with db.conn() as c:
        last = c.execute("SELECT MAX(close_ts) FROM toobit_positions").fetchone()[0]
    since = (last - 3 * 86400) if last else int(_now()) - 89 * 86400  # overlap; dupes are skipped
    try:
        res = save(pull(k["api_key"], k["secret"], since * 1000), "api")
        err = None
    except ToobitError as e:
        res, err = None, str(e)
    with db.conn() as c:
        if err:
            c.execute("UPDATE toobit_key SET last_error=? WHERE id=1", (err,))
        else:
            c.execute("UPDATE toobit_key SET last_sync=?, last_error=NULL WHERE id=1", (db.utcnow(),))
    if err:
        raise ToobitError(err)
    return res


def sync_loop():
    time.sleep(90)  # let the app finish starting
    while True:
        if _key():
            try:
                r = sync()
                if r["added"]:
                    print(f"[toobit] {r['added']} new closed positions")
            except ToobitError as e:
                print(f"[toobit] sync failed: {e}")
            except Exception as e:  # never let the loop die
                print(f"[toobit] sync crashed: {e!r}")
        time.sleep(SYNC_EVERY)


# ── routes ────────────────────────────────────────────────

class ImportIn(BaseModel):
    csv: str


class KeyIn(BaseModel):
    api_key: str
    secret: str
    created: str | None = None  # YYYY-MM-DD the key was made; today if left out


class AccountIn(BaseModel):
    amount: float


def _year_arg(year: int | None) -> int:
    if year is not None and not 2000 <= year <= 2100:
        raise HTTPException(400, "year looks wrong")
    return year


@router.get("/api/toobit")
def get_toobit(year: int | None = None, limit: int = 60):
    return report(_year_arg(year), max(1, min(limit, 2000)))


@router.get("/api/toobit/sizer")
def get_sizer():
    """Everything the trade sizer needs, so it can sit on any page."""
    return {"account": account(), "today": today(), "last_sync": (_key() or {}).get("last_sync")}


@router.put("/api/toobit/account")
def put_account(body: AccountIn):
    if not 1 <= body.amount <= 10_000_000:
        raise HTTPException(400, "Enter what's in your Toobit account, in dollars")
    db.set_setting(ACCOUNT_KEY, json.dumps({"amount": round(body.amount, 2),
                                             "set": datetime.now(TZ).date().isoformat()}))
    return account()


@router.post("/api/toobit/import")
def post_import(body: ImportIn):
    try:
        rows = parse_csv(body.csv)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if not rows:
        raise HTTPException(400, "No positions in that file")
    if not demo.on():
        backup.before_holdings_update()
    return save(rows, "import")


@router.get("/api/toobit/tax.csv")
def get_tax_csv(year: int):
    _year_arg(year)
    return Response(tax_csv(year), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="toobit-taxes-{year}.csv"'})


@router.put("/api/toobit/key")
def put_key(body: KeyIn):
    if demo.on():
        raise HTTPException(403, "Toobit is off in the demo.")
    key, secret = body.api_key.strip(), body.secret.strip()
    if len(key) < 16 or len(secret) < 16:
        raise HTTPException(400, "That doesn't look like a Toobit API key and secret")
    try:
        created = date.fromisoformat(body.created).isoformat() if body.created else datetime.now(TZ).date().isoformat()
    except ValueError:
        raise HTTPException(400, "created must be YYYY-MM-DD")
    try:  # prove the key works before saving it
        signed_get("/api/v1/futures/historyPositions", {"limit": 1}, key, secret)
    except ToobitError as e:
        raise HTTPException(400, f"Toobit didn't accept that key. {e}")
    with db.conn() as c:
        c.execute("INSERT OR REPLACE INTO toobit_key (id, api_key, secret, created) VALUES (1, ?, ?, ?)",
                  (key, secret, created))
    threading.Thread(target=_quiet_sync, daemon=True).start()
    return sync_status()


def _quiet_sync():
    try:
        sync()
    except ToobitError as e:
        print(f"[toobit] first sync failed: {e}")


@router.delete("/api/toobit/key")
def delete_key():
    with db.conn() as c:
        c.execute("DELETE FROM toobit_key")
    return sync_status()


@router.post("/api/toobit/sync")
def post_sync():
    if demo.on():
        raise HTTPException(403, "Toobit is off in the demo.")
    try:
        res = sync()
    except ToobitError as e:
        raise HTTPException(502, str(e))
    return {**res, "sync": sync_status()}
