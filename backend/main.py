"""Trading Terminal API — FastAPI backend.

Run:  uvicorn main:app --reload --port 8000   (from the backend/ directory)

Brings together:
  - Trade tracker, signal log, key levels, portfolio (SQLite)
  - News + Claude sentiment (claude-sonnet-5-5)
  - TradingView webhook (POST /webhook) for direct alerts
  - Telegram poller (background thread) for TFlab-forwarded alerts + close commands
  - POST /api/evaluate — Claude confluence check (the future Toobit bot calls this)
"""

import json
import os
import threading
from datetime import date as _date
from datetime import datetime as _dt
import secrets as _secrets
import contextvars
import time
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

import requests
from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, JSONResponse
from starlette.background import BackgroundTask
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# Load the repo-root .env regardless of where uvicorn is launched from
load_dotenv(Path(__file__).parent.parent / ".env")
load_dotenv()  # also pick up a local backend/.env if present

import auth
import ahead
import autoinvest
import backup
import budget
import spend_alerts
import charts
import claude_ai
import db
import demo
import econ_calendar
import extras
import importer
import recurring
import leaps
import liqmap
import exits
import brief
import cashflow
import market_data
import news
import passkeys
import nw_history
import nw_backfill
import risk
import scoring
import seed_demo
import taxes
import universe
import yearly
import zones

WATCHLIST_FILE = Path(__file__).parent / "watchlist.json"
DEFAULT_WATCHLIST = ["BTC", "SOL", "SOFI", "MSFT", "RDW"]

# Editable market-screener lists (gitignored JSON, same pattern as the watchlist).
STOCKS_FILE = Path(__file__).parent / "screener_stocks.json"
OPTIONS_FILE = Path(__file__).parent / "options_stocks.json"
SCORE_ALERTS_FILE = Path(__file__).parent / "score_alerts.json"
DEFAULT_STOCKS = ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "AMD",
                  "AVGO", "CRM", "NFLX", "ADBE", "ORCL", "QCOM", "INTC"]
DEFAULT_OPTIONS = ["SOFI", "RDW", "MSFT", "NVDA", "AMD", "PLTR", "HOOD", "COIN"]


def _load_list(path: Path, default: list[str]) -> list[str]:
    if path.exists():
        try:
            return json.loads(path.read_text())
        except (json.JSONDecodeError, OSError):
            pass
    return default[:]


def _save_list(path: Path, symbols: list[str]) -> list[str]:
    cleaned = [s.upper().strip() for s in symbols if s.strip()]
    path.write_text(json.dumps(cleaned))
    return cleaned

TELEGRAM_BOT_TOKEN = os.getenv("TELEGRAM_BOT_TOKEN", "")
TELEGRAM_CHAT_ID = os.getenv("TELEGRAM_CHAT_ID", "")


# ── Watchlist ─────────────────────────────────────────────

def load_watchlist() -> list[str]:
    return _load_list(WATCHLIST_FILE, DEFAULT_WATCHLIST)  # falls back if the file is corrupt


def save_watchlist(symbols: list[str]):
    WATCHLIST_FILE.write_text(json.dumps(symbols))


# ── Telegram ──────────────────────────────────────────────

def tg_send(text: str):
    if not TELEGRAM_BOT_TOKEN or not TELEGRAM_CHAT_ID:
        return
    try:
        requests.post(
            f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/sendMessage",
            json={"chat_id": TELEGRAM_CHAT_ID, "text": text, "parse_mode": "Markdown"},
            timeout=5,
        )
    except Exception as e:
        print(f"[telegram] send error: {e}")


def evaluate_signal_async(signal_id: int):
    """Run Claude's confluence check on a signal and store the verdict (the edge test).

    Runs in a background thread so the webhook/Telegram path stays fast. Pings the
    verdict to Telegram once it's ready.
    """
    try:
        sig = next((s for s in db.list_signals(50) if s["id"] == signal_id), None)
        if not sig:
            return
        recent = db.recent_confluence(sig["asset"], sig["direction"])
        verdict = claude_ai.evaluate_signal(sig, recent, db.list_levels())
        db.set_signal_ai_verdict(signal_id, verdict)

        # Paper-trade simulator: auto-open a virtual trade on every AI-approved signal.
        if verdict.get("take_trade") and verdict.get("suggested_sl") and verdict.get("suggested_tp1") and sig.get("price"):
            direction = "long" if sig["direction"] == "buy" else "short"
            sim = db.create_sim_trade(signal_id, sig["asset"], direction,
                                      sig["price"], verdict["suggested_sl"], verdict["suggested_tp1"])
            if sim:
                tg_send(f"🧪 *Sim bot opened #{sim['id']}* — {sig['asset']} {direction.upper()} @ "
                        f"`{sig['price']}` (SL `{sim['sl']}` / TP `{sim['tp1']}`)")

        if claude_ai.get_client() is not None:
            mark = "✅ TAKE" if verdict.get("take_trade") else "⏭ SKIP"
            reasons = verdict.get("reasons") or verdict.get("warnings") or []
            tg_send(
                f"🤖 *AI verdict — Signal #{signal_id}*: {mark} "
                f"(score {verdict.get('confluence_score')}/10, {verdict.get('confidence')})\n"
                + ("\n".join(f"• {r}" for r in reasons[:3]) if reasons else "")
            )
    except Exception as e:
        print(f"[evaluate] signal {signal_id} error: {e}")


def handle_incoming_signal(data: dict, source: str):
    """Shared path for TradingView webhook + Telegram-forwarded alerts."""
    sig = db.log_signal(data)
    confluence = db.recent_confluence(sig["asset"], sig["direction"])
    other_indicators = {s["indicator"] for s in confluence if s["id"] != sig["id"]}
    has_confluence = len(other_indicators - {sig["indicator"]}) > 0

    flag = "🔥 *CONFLUENCE* — both indicators agree!" if has_confluence else "Single indicator — watch for confluence."
    tg_send(
        f"📡 *Signal #{sig['id']}* ({source})\n"
        f"{'🟢' if sig['direction'] == 'buy' else '🔴'} *{sig['direction'].upper()}* {sig['asset']} `{sig['timeframe']}`\n"
        f"Indicator: *{sig['indicator'].capitalize()}* | Conviction: *{sig['conviction']}*\n"
        f"Price: `{sig['price']}`\n{flag}\n\n"
        f"Open the dashboard to take it or log a skip reason."
    )
    # Fire the AI confluence check in the background (the edge test).
    threading.Thread(target=evaluate_signal_async, args=(sig["id"],), daemon=True).start()
    return sig


def telegram_poll_loop():
    last_update_id = 0
    print("[telegram] poller started")
    while True:
        try:
            resp = requests.get(
                f"https://api.telegram.org/bot{TELEGRAM_BOT_TOKEN}/getUpdates",
                params={"offset": last_update_id + 1, "timeout": 20},
                timeout=30,
            )
            for update in resp.json().get("result", []):
                last_update_id = update["update_id"]
                text = (update.get("message", {}).get("text") or "").strip()
                if not text:
                    continue
                print(f"[telegram] {text[:80]}")
                handle_telegram_message(text)
        except Exception as e:
            print(f"[telegram] poll error: {e}")
            time.sleep(10)
        time.sleep(2)


def handle_telegram_message(text: str):
    # TradingView JSON forwarded into the chat by the TFlab bot
    if text.startswith("{"):
        try:
            handle_incoming_signal(json.loads(text), source="telegram")
        except json.JSONDecodeError:
            tg_send("⚠️ Couldn't parse signal JSON — check the TradingView alert message format.")
        return

    parts = text.lower().split()
    if parts and parts[0] == "close" and len(parts) >= 3:
        # close <trade_id> <exit_price> [notes...]
        try:
            trade = db.close_trade(int(parts[1]), float(parts[2]), " ".join(parts[3:]))
        except ValueError:
            trade = None
        if trade:
            stats = db.trade_stats()
            emoji = "✅" if trade["outcome"] == "win" else ("❌" if trade["outcome"] == "loss" else "➖")
            tg_send(
                f"{emoji} *Trade #{trade['id']} closed — {trade['outcome'].upper()}*\n"
                f"{trade['asset']} {trade['direction'].upper()} | P&L: `{trade['pnl_pct']}%`\n\n"
                f"📊 Record: {stats['wins']}W/{stats['losses']}L — {stats['win_rate']}% | "
                f"Total P&L: {stats['total_pnl_pct']}%"
            )
        else:
            tg_send("❌ Trade not found or already closed. Format: `close <id> <exit_price> [notes]`")
        return

    if parts and parts[0] == "status":
        s = db.trade_stats()
        tg_send(
            f"📊 *Terminal Status*\n"
            f"Open: {s['open_trades']} | Closed: {s['closed']}\n"
            f"Record: {s['wins']}W/{s['losses']}L — {s['win_rate']}%\n"
            f"Total P&L: {s['total_pnl_pct']}% | Avg RR: {s['avg_rr']}"
        )
        return

    tg_send(
        "📖 *Commands:*\n"
        "`status` — current record\n"
        "`close <trade_id> <exit_price> [notes]` — close a trade\n"
        "TradingView JSON alerts are logged automatically."
    )


# ── Score alerts ──────────────────────────────────────────

ALERT_BANDS = {"accumulate", "overbought"}
ALERT_INTERVAL = 30 * 60  # seconds between score sweeps


def _band_message(item: dict) -> str:
    icon = "🟢" if item["band"] == "accumulate" else "🔴"
    verb = "entered ACCUMULATE zone" if item["band"] == "accumulate" else "is now EXTREMELY OVERBOUGHT"
    return (f"{icon} *{item['symbol']}* {verb}\n"
            f"Long-term score: *{item['score']}* ({item['label']}) · {item['kind']}")


def score_alert_loop():
    """Ping Telegram when a watched asset newly crosses into Accumulate / Overbought.

    First run with no saved state seeds silently (no startup spam); thereafter only
    band *transitions* into a noteworthy band alert.
    """
    print("[alerts] score-alert sweeper started")
    seeding = not SCORE_ALERTS_FILE.exists()
    while True:
        try:
            saved = json.loads(SCORE_ALERTS_FILE.read_text()) if SCORE_ALERTS_FILE.exists() else {}
            current: dict[str, str] = {}
            for a in gather_scored_assets():
                if a["score"] is None:
                    continue
                b = scoring.band(a["score"])
                current[a["symbol"]] = b
                if seeding:
                    continue
                if b in ALERT_BANDS and saved.get(a["symbol"]) != b:
                    tg_send(_band_message({**a, "band": b}))
            # Preserve bands for symbols we couldn't score this cycle.
            merged = {**saved, **current}
            SCORE_ALERTS_FILE.write_text(json.dumps(merged))
            seeding = False
        except Exception as e:
            print(f"[alerts] sweep error: {e}")
        time.sleep(ALERT_INTERVAL)


# ── Paper-trade simulator marking ─────────────────────────

SIM_INTERVAL = 5 * 60  # seconds between price marks


def sim_mark_loop():
    """Close virtual trades when price hits their SL or TP1 (the emotionless bot, on paper)."""
    print("[sim] paper-trade marker started")
    while True:
        try:
            for t in db.open_sim_trades():
                price = market_data.spot_price(t["asset"])
                if price is None:
                    continue
                hit = None
                if t["direction"] == "long":
                    if price <= t["sl"]:
                        hit = (t["sl"], "loss")
                    elif price >= t["tp1"]:
                        hit = (t["tp1"], "win")
                else:  # short
                    if price >= t["sl"]:
                        hit = (t["sl"], "loss")
                    elif price <= t["tp1"]:
                        hit = (t["tp1"], "win")
                if hit:
                    closed = db.close_sim_trade(t["id"], hit[0], hit[1])
                    if closed:
                        emoji = "✅" if hit[1] == "win" else "❌"
                        tg_send(f"🧪 {emoji} *Sim #{closed['id']} closed — {hit[1].upper()}* "
                                f"{closed['asset']} | {closed['r_multiple']}R ({closed['pnl_pct']}%)")
        except Exception as e:
            print(f"[sim] mark error: {e}")
        time.sleep(SIM_INTERVAL)


# ── Net worth auto-snapshot ───────────────────────────────

NETWORTH_INTERVAL = 60 * 60  # seconds


def networth_snapshot_loop():
    """Hourly upsert of today's snapshot so live-priced holdings draw the chart on their own."""
    print("[networth] auto-snapshot started")
    while True:
        autoinvest.safe_apply()  # settle due recurring buys first so the snapshot includes them
        try:
            # Anything tracked → keep today's point current (also corrects it after deletions).
            if db.list_holdings() or db.list_accounts():
                db.take_snapshot(valued_holdings()["value"])
        except Exception as e:
            print(f"[networth] snapshot error: {e}")
        time.sleep(NETWORTH_INTERVAL)


# ── Price alerts ──────────────────────────────────────────

PRICE_ALERT_INTERVAL = 60  # seconds


def price_alert_loop():
    """Checks every active price alert once a minute; fired alerts go out as push + Telegram."""
    print("[alerts] price-alert checker started")
    while True:
        try:
            if any(not a["triggered_at"] for a in extras.alerts()):
                extras.check_alerts(tg_send if TELEGRAM_BOT_TOKEN else None)
        except Exception as e:
            print(f"[alerts] price check error: {e}")
        time.sleep(PRICE_ALERT_INTERVAL)


EXIT_RULE_INTERVAL = 10 * 60


def exit_rule_loop():
    """Exit Desk rules (take-profit tiers, stops, trailing, heat line) -> one push per new hit."""
    print("[exits] rule checker started")
    time.sleep(90)  # let the warmers fill caches first
    while True:
        try:
            if exits.rules():
                def notify(title, body, tag):
                    extras.send_push(title, body, url="/#trading", tag=f"exit-{tag}")
                    if TELEGRAM_BOT_TOKEN:
                        tg_send(f"🎯 *{title}*")
                exits.check_rules(valued_holdings()["holdings"], notify)
        except Exception as e:
            print(f"[exits] rule check error: {e}")
        time.sleep(EXIT_RULE_INTERVAL)


SPEND_ALERT_INTERVAL = 60 * 60


def spend_alert_loop():
    """Hourly check for categories running above their normal pace -> one push per new level."""
    print("[spend] above-normal checker started")
    time.sleep(120)
    while True:
        try:
            from datetime import datetime
            now = datetime.now()
            if 8 <= now.hour <= 21:
                def notify(title, body, tag):
                    extras.send_push(title, body, url="/#wealth/budget", tag=tag)
                    if TELEGRAM_BOT_TOKEN:
                        tg_send(f"💸 *{title}*\n{body}")
                spend_alerts.check_and_notify(now.date(), notify)
        except Exception as e:
            print(f"[spend] alert check error: {e}")
        time.sleep(SPEND_ALERT_INTERVAL)


# ── Cache warmer ──────────────────────────────────────────
# Refreshes every dataset before its cache expires, so page loads never wait on
# Yahoo / CoinGecko / news feeds. (Cold, Swing Ideas took ~14s and earnings ~18s.)

# Each tier runs in its own thread. A tier refreshes entries older than factor×TTL every
# `every` seconds, so the oldest a user ever sees is about factor×TTL + every + job time.
# That has to stay under the shortest TTL in the tier:
#   holdings  : quotes TTL 180s  -> 0.5×180 + 60  + ~5s  ≈ 155s
#   markets   : min TTL 300s     -> 0.4×300 + 120 + ~10s ≈ 250s
#   screeners : min TTL 3600s    -> 0.5×3600 + 900 + ~35s ≈ 2735s
WARM_TIERS = [
    # (label, every seconds, ttl factor, jobs)
    ("holdings", 60, 0.5, [lambda: valued_holdings()]),
    ("markets", 120, 0.4, [lambda: markets_crypto(), lambda: markets_top_buys(), lambda: markets_narratives(),
                           lambda: context_crypto(), lambda: get_news(refresh=False)]),
    ("screeners", 900, 0.5, [lambda: markets_discover(), lambda: markets_stocks(),
                             lambda: markets_options_watch(), lambda: markets_earnings(),
                             lambda: get_portfolio_chart("3M"), lambda: get_portfolio_chart("1Y"),
                             lambda: get_portfolio_chart("5Y"), lambda: get_income(),
                             lambda: get_holdings_news(), lambda: get_exit_desk(), lambda: get_zones()]),
    # brief: TTL 180s -> 0.5×180 + 60 ≈ 150s
    ("brief", 60, 0.5, [lambda: get_brief(), lambda: get_ahead()]),
    # live: LIVE TTL 90s -> 0.4×90 + 40 + ~3s ≈ 79s
    ("live", 40, 0.4, [lambda: get_portfolio_chart("LIVE")]),
    # liquidation heatmap: 24h TTL 120s -> 0.5×120 + 60 ≈ 120s; 3d/1w have longer TTLs
    # (only ranges someone opened in the last half hour: it is the heaviest job and rarely looked at)
    ("liqmap", 60, 0.5, [lambda: warm_liqmap()]),
    # charts: 1D TTL 300s -> 0.4×300 + 120 + ~15s ≈ 255s; 1W/1M (TTL ≥ 1800s) ride along
    ("charts", 120, 0.4, [lambda: get_portfolio_sparks(), lambda: get_account_sparks(), lambda: get_portfolio_chart("1D"),
                          lambda: get_portfolio_chart("1W"), lambda: get_portfolio_chart("1M")]),
]


PRICE_SAVE_INTERVAL = 180


def price_save_loop():
    while True:
        time.sleep(PRICE_SAVE_INTERVAL)
        market_data.save_cache()


# The server has one CPU. Starting every tier at once after a restart made Home wait behind
# screeners nobody had opened, so what Home shows goes first and the rest follow (seconds).
WARM_AFTER = {"markets": 20, "brief": 20, "liqmap": 30, "screeners": 45}

LIQMAP_WATCHED = 30 * 60
_liqmap_asked: dict[tuple[str, int], float] = {}


def warm_liqmap():
    for (rng, model), t in list(_liqmap_asked.items()):
        if time.time() - t < LIQMAP_WATCHED:
            liqmap.heatmap(rng, model)


def cache_warmer_loop(label: str, every: int, factor: float, jobs: list):
    time.sleep(WARM_AFTER.get(label, 0))
    print(f"[warm] {label} warmer started (every {every}s)")
    while True:
        t0 = time.time()
        with market_data.refreshing(factor):
            for job in jobs:
                try:
                    job()
                except Exception as e:
                    print(f"[warm] {label} job error: {e}")
        took = time.time() - t0
        if took > 2:
            print(f"[warm] {label} refreshed in {took:.1f}s")
        time.sleep(max(5.0, every - took))


# ── App setup ─────────────────────────────────────────────

@asynccontextmanager
async def lifespan(app: FastAPI):
    db.init_db()
    taxes.init()
    passkeys.init()
    if not auth.enabled():
        print("[auth] " + "!" * 60)
        print("[auth] APP_PASSWORD_HASH not set — LOGIN DISABLED. Fine on localhost,")
        print("[auth] never expose this server. Generate one: python auth.py hash-password")
        print("[auth] " + "!" * 60)
    elif not auth.webhook_secret():
        print("[auth] WEBHOOK_SECRET not set — /webhook will reject all alerts")
    print(f"[warm] {market_data.load_cache()} saved prices and charts loaded")  # before anything asks for a price
    threading.Thread(target=backup.backup_loop, daemon=True).start()
    threading.Thread(target=sim_mark_loop, daemon=True).start()
    threading.Thread(target=networth_snapshot_loop, daemon=True).start()
    threading.Thread(target=_backfill_once, daemon=True).start()
    threading.Thread(target=price_alert_loop, daemon=True).start()
    threading.Thread(target=exit_rule_loop, daemon=True).start()
    threading.Thread(target=spend_alert_loop, daemon=True).start()
    threading.Thread(target=price_save_loop, daemon=True).start()
    for label, every, factor, jobs in WARM_TIERS:
        threading.Thread(target=cache_warmer_loop, args=(label, every, factor, jobs), daemon=True).start()
    if TELEGRAM_BOT_TOKEN:
        threading.Thread(target=telegram_poll_loop, daemon=True).start()
        threading.Thread(target=score_alert_loop, daemon=True).start()
    else:
        print("[telegram] TELEGRAM_BOT_TOKEN not set — poller + alerts disabled")
    yield
    market_data.save_cache()  # so the next start opens on these prices


app = FastAPI(title="Trading Terminal API", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

# Routes reachable without a session: the login flow itself. /webhook has its own secret.
AUTH_OPEN = {"/api/auth/login", "/api/auth/logout", "/api/auth/check",
             "/api/auth/passkey/status", "/api/auth/passkey/login/options", "/api/auth/passkey/login/verify"}


@app.middleware("http")
async def require_session(request: Request, call_next):
    path = request.url.path
    if not (auth.enabled() and path.startswith("/api/") and path not in AUTH_OPEN):
        return await call_next(request)
    kind = auth.token_kind(request.cookies.get(auth.COOKIE_NAME))
    if kind is None:
        return JSONResponse({"detail": "Not signed in"}, status_code=401)
    if kind == "owner":
        return await call_next(request)
    if demo.blocked(request.method, path):
        return JSONResponse({"detail": "Not available in the demo"}, status_code=403)
    tok = demo.active.set(True)  # the endpoint (and its threadpool) runs on demo.db
    try:
        return await call_next(request)
    finally:
        demo.active.reset(tok)


class LoginIn(BaseModel):
    password: str


@app.post("/api/auth/login")
def auth_login(body: LoginIn, request: Request, response: Response):
    if not auth.enabled():
        return {"ok": True, "auth": False}
    ip = auth.client_ip(request.headers, request.client.host if request.client else "?")
    if auth.locked_out(ip):
        raise HTTPException(429, "Too many attempts — wait 15 minutes")
    is_demo = False
    if not auth.verify_password(body.password, auth.password_hash()):
        if not (auth.demo_hash() and auth.verify_password(body.password, auth.demo_hash())):
            auth.record_failure(ip)
            raise HTTPException(401, "Wrong password")
        is_demo = True
        seed_demo.rebuild()  # every demo sign-in starts from the same fresh fake data
    auth.clear_failures(ip)
    response.set_cookie(
        auth.COOKIE_NAME, auth.issue_token(demo=is_demo), max_age=auth.SESSION_TTL,
        httponly=True, secure=auth.cookie_secure(), samesite="lax", path="/",
    )
    return {"ok": True, "auth": True}


# ── Passkeys (Face ID / Touch ID sign-in) ─────────────────
# Sign-in routes are open (they are how you get a session). Adding, listing and removing
# passkeys need the owner's session: the middleware lets a demo session through to /api/*,
# so these check the session kind themselves and demo.py blocks them as well.

def _owner_only(request: Request):
    if auth.enabled() and auth.token_kind(request.cookies.get(auth.COOKIE_NAME)) != "owner":
        raise HTTPException(403, "Only the owner can manage passkeys")


def _passkey_call(fn, *args):
    try:
        return fn(*args)
    except passkeys.PasskeyError as e:
        raise HTTPException(400, str(e))


class PasskeyIn(BaseModel):
    credential: dict
    name: str = ""


@app.get("/api/auth/passkey/status")
def passkey_status(request: Request):
    """Whether to offer "Sign in with Face ID" on this site. Says nothing else."""
    if not passkeys.available():
        return {"available": False, "registered": False}
    host = passkeys.host_of(request.headers)
    return {"available": True, "registered": bool(host) and passkeys.registered(host)}


@app.post("/api/auth/passkey/login/options")
def passkey_login_options(request: Request):
    if not passkeys.available():
        raise HTTPException(400, "Passkeys are off")
    ip = auth.client_ip(request.headers, request.client.host if request.client else "?")
    if auth.locked_out(ip):
        raise HTTPException(429, "Too many attempts — wait 15 minutes")
    return _passkey_call(passkeys.login_options, request.headers)


@app.post("/api/auth/passkey/login/verify")
def passkey_login_verify(body: PasskeyIn, request: Request, response: Response):
    if not passkeys.available():
        raise HTTPException(400, "Passkeys are off")
    ip = auth.client_ip(request.headers, request.client.host if request.client else "?")
    if auth.locked_out(ip):
        raise HTTPException(429, "Too many attempts — wait 15 minutes")
    if not _passkey_call(passkeys.login_verify, request.headers, body.credential):
        auth.record_failure(ip)
        raise HTTPException(401, "That passkey didn't work")
    auth.clear_failures(ip)
    response.set_cookie(
        auth.COOKIE_NAME, auth.issue_token(), max_age=auth.SESSION_TTL,
        httponly=True, secure=auth.cookie_secure(), samesite="lax", path="/",
    )
    return {"ok": True, "auth": True}


@app.post("/api/auth/passkey/register/options")
def passkey_register_options(request: Request):
    _owner_only(request)
    if not passkeys.available():
        raise HTTPException(400, "Passkeys need login switched on (APP_PASSWORD_HASH) and the webauthn package")
    return _passkey_call(passkeys.register_options, request.headers)


@app.post("/api/auth/passkey/register/verify")
def passkey_register_verify(body: PasskeyIn, request: Request):
    _owner_only(request)
    if not passkeys.available():
        raise HTTPException(400, "Passkeys are off")
    return _passkey_call(passkeys.register_verify, request.headers, body.credential, body.name)


@app.get("/api/auth/passkeys")
def passkey_list(request: Request):
    _owner_only(request)
    return {"available": passkeys.available(), "passkeys": passkeys.list_public() if passkeys.available() else []}


@app.delete("/api/auth/passkeys/{pk_id}")
def passkey_delete(pk_id: int, request: Request):
    _owner_only(request)
    if not passkeys.delete(pk_id):
        raise HTTPException(404, "Passkey not found")
    return {"ok": True, "passkeys": passkeys.list_public()}


@app.post("/api/auth/logout")
def auth_logout(response: Response):
    response.delete_cookie(auth.COOKIE_NAME, path="/")
    return {"ok": True}


@app.get("/api/auth/check")
def auth_check(request: Request):
    """200 when signed in (or auth is off); 401 otherwise. Used by the Next middleware."""
    kind = auth.token_kind(request.cookies.get(auth.COOKIE_NAME)) if auth.enabled() else "owner"
    if kind is None:
        raise HTTPException(401, "Not signed in")
    return {"ok": True, "auth": auth.enabled(), "demo": kind == "demo"}


# ── Models ────────────────────────────────────────────────

class TradeIn(BaseModel):
    asset: str
    direction: str
    entry: float
    sl: float
    tp1: float | None = None
    tp2: float | None = None
    tp3: float | None = None
    risk_pct: float = 1.0
    signal_source: str = "manual"
    liquidity_sweep: bool = False
    htf_aligned: bool = False
    notes: str = ""
    signal_id: int | None = None


class CloseIn(BaseModel):
    exit_price: float
    notes: str = ""


class PartialIn(BaseModel):
    pct: float
    price: float
    level: str = ""


class SignalPatch(BaseModel):
    taken: bool | None = None
    skip_reason: str | None = None
    outcome: str | None = None


class LevelIn(BaseModel):
    asset: str
    price: float
    label: str = ""
    kind: str = "liquidity"


class PositionIn(BaseModel):
    asset: str
    kind: str = "crypto"
    qty: float
    entry: float
    current: float | None = None
    strike: float | None = None
    expiry: str | None = None
    notes: str = ""


class PositionPatch(BaseModel):
    qty: float | None = None
    entry: float | None = None
    current: float | None = None
    strike: float | None = None
    expiry: str | None = None
    notes: str | None = None


class WatchlistIn(BaseModel):
    symbols: list[str]


class AccountIn(BaseModel):
    name: str
    category: str = "cash"
    kind: str = "asset"
    balance: float = 0
    rate: float | None = None        # APR % for loans / cards


class HoldingIn(BaseModel):
    symbol: str
    kind: str = "crypto"
    qty: float
    cost_basis: float | None = None
    label: str = ""
    note: str = ""


class ImportRow(BaseModel):
    id: int | None = None            # the holding to update; empty adds a new one
    symbol: str = Field(pattern=r"^[A-Za-z][A-Za-z0-9.\-]{0,9}$")
    kind: Literal["stock", "crypto"] = "stock"
    qty: float = Field(gt=0, allow_inf_nan=False)
    cost_basis: float | None = Field(None, gt=0, allow_inf_nan=False)


class HoldingsImportIn(BaseModel):
    label: str = Field("", max_length=80)
    rows: list[ImportRow] = Field(default_factory=list, max_length=500)
    remove: list[int] = Field(default_factory=list, max_length=500)


class ContributionIn(BaseModel):
    account: str
    bucket: str = "retirement"
    amount: float
    employer_match: float = 0
    frequency: str = "monthly"
    plan_type: str = "other"
    match_max: float | None = None


class ContributionPatch(BaseModel):
    account: str | None = None
    bucket: str | None = None
    amount: float | None = None
    employer_match: float | None = None
    frequency: str | None = None
    plan_type: str | None = None
    match_max: float | None = None


class SettingsIn(BaseModel):
    monthly_expenses: float | None = None
    birth_year: int | None = None
    rebalance_targets: dict[str, float] | None = None


REBALANCE_GROUPS = ("investing", "retirement", "crypto", "cash")


def _rebalance_targets() -> dict[str, float] | None:
    """The saved target mix (percent per group), or None when none is set."""
    raw = db.get_setting("rebalance_targets")
    if not raw:
        return None
    try:
        t = json.loads(raw)
        return {g: float(t.get(g, 0)) for g in REBALANCE_GROUPS}
    except (ValueError, TypeError, AttributeError):
        return None


# Age is stored as a birth year so it stays right as the years pass.
DEFAULT_BIRTH_YEAR = 1996


class HoldingPatch(BaseModel):
    symbol: str | None = None
    kind: str | None = None
    qty: float | None = None
    cost_basis: float | None = None
    label: str | None = None
    note: str | None = None


class BalanceIn(BaseModel):
    id: int
    balance: float | None = None  # None: checked, still right


class BalancesIn(BaseModel):
    accounts: list[BalanceIn]


class AccountPatch(BaseModel):
    name: str | None = None
    category: str | None = None
    kind: str | None = None
    balance: float | None = None
    rate: float | None = None


class TransactionIn(BaseModel):
    date: str | None = None          # YYYY-MM-DD, the browser's local day; defaults to today
    category: str
    amount: float
    kind: str = "expense"
    note: str = ""
    merchant: str = ""
    refund: bool = False             # money back from a store: lowers spending in `category`
    budget_month: str | None = None  # YYYY-MM to count it in another month than its date


class BudgetIn(BaseModel):
    category: str
    monthly_limit: float


class BudgetTargetIn(BaseModel):
    category: str
    monthly_limit: float | None = None


class BudgetBulkIn(BaseModel):
    targets: list[BudgetTargetIn]


class ImportPreviewIn(BaseModel):
    filename: str = ""
    content: str                 # file text; base64 for a .pdf
    flip_sign: bool | None = None  # None: guess from the file (card statements list charges as positive)
    today: str | None = None     # YYYY-MM-DD from the browser, for dates printed without a year


class ScreenshotPreviewIn(BaseModel):
    text: str
    today: str | None = None  # YYYY-MM-DD from the browser; defaults to the server date


class ImportRowIn(BaseModel):
    date: str
    merchant: str = ""
    description: str = ""
    amount: float
    kind: str = "expense"
    category: str
    hash: str | None = None
    refund: bool | None = None  # None: work it out from the statement text


class RuleIn(BaseModel):
    pattern: str
    category: str
    kind: str | None = None


class ImportCommitIn(BaseModel):
    rows: list[ImportRowIn]
    remember: list[RuleIn] = []
    budget_month: str | None = None  # YYYY-MM: count the whole import in this month (card paid later)


class TransactionsBulkIn(BaseModel):
    action: str                      # "delete" or "move"
    ids: list[int] | None = None
    month: str | None = None         # every transaction counted in this YYYY-MM
    batch: str | None = None         # one import
    budget_month: str | None = None  # move target; None = back to each one's own date


class RecurringIn(BaseModel):
    status: str | None = None


class TransactionPatch(BaseModel):
    category: str | None = None
    kind: str | None = None
    remember: bool = False
    apply_to_existing: bool = False
    date: str | None = None
    amount: float | None = None
    merchant: str | None = None
    note: str | None = None
    budget_month: str | None = None  # send null to count it in the month of its date again


# ── Trades ────────────────────────────────────────────────

@app.get("/api/trades")
def get_trades(asset: str | None = None, status: str | None = None,
               outcome: str | None = None, signal_source: str | None = None):
    return db.list_trades({"asset": asset, "status": status,
                           "outcome": outcome, "signal_source": signal_source})


@app.post("/api/trades")
def post_trade(trade: TradeIn):
    return db.create_trade(trade.model_dump())


@app.post("/api/trades/{trade_id}/close")
def post_close(trade_id: int, body: CloseIn):
    trade = db.close_trade(trade_id, body.exit_price, body.notes)
    if not trade:
        raise HTTPException(404, "Trade not found or already closed")
    return trade


@app.post("/api/trades/{trade_id}/partial")
def post_partial(trade_id: int, body: PartialIn):
    trade = db.add_partial(trade_id, body.pct, body.price, body.level)
    if not trade:
        raise HTTPException(404, "Trade not found or already closed")
    return trade


@app.delete("/api/trades/{trade_id}")
def remove_trade(trade_id: int):
    if not db.delete_trade(trade_id):
        raise HTTPException(404, "Trade not found")
    return {"ok": True}


@app.get("/api/stats")
def get_stats():
    return db.trade_stats()


@app.get("/api/analytics")
def get_analytics():
    return db.analytics()


# ── Signals ───────────────────────────────────────────────

@app.get("/api/signals")
def get_signals(limit: int = 200):
    return db.list_signals(limit)


@app.patch("/api/signals/{signal_id}")
def patch_signal(signal_id: int, body: SignalPatch):
    sig = db.update_signal(signal_id, {k: v for k, v in body.model_dump().items() if v is not None})
    if not sig:
        raise HTTPException(404, "Signal not found")
    return sig


# ── Levels ────────────────────────────────────────────────

@app.get("/api/levels")
def get_levels():
    return db.list_levels()


@app.post("/api/levels")
def post_level(level: LevelIn):
    return db.create_level(level.model_dump())


@app.delete("/api/levels/{level_id}")
def remove_level(level_id: int):
    if not db.delete_level(level_id):
        raise HTTPException(404, "Level not found")
    return {"ok": True}


# ── Positions ─────────────────────────────────────────────

@app.get("/api/positions")
def get_positions():
    return db.list_positions()


@app.post("/api/positions")
def post_position(pos: PositionIn):
    return db.create_position(pos.model_dump())


@app.patch("/api/positions/{pos_id}")
def patch_position(pos_id: int, body: PositionPatch):
    pos = db.update_position(pos_id, {k: v for k, v in body.model_dump().items() if v is not None})
    if not pos:
        raise HTTPException(404, "Position not found")
    return pos


@app.delete("/api/positions/{pos_id}")
def remove_position(pos_id: int):
    if not db.delete_position(pos_id):
        raise HTTPException(404, "Position not found")
    return {"ok": True}


# ── Net worth ─────────────────────────────────────────────

@app.get("/api/accounts")
def get_accounts():
    cashflow.safe_sync()  # post paychecks / bills / transfers that have come due
    return {"accounts": db.list_accounts(), "totals": db.networth_breakdown(valued_holdings()["value"])}


OPTION_MULTIPLIER = 100


def option_display(occ: str) -> str:
    """AMZN271217C00260000 -> 'AMZN $260C 12/17/27' (falls back to the raw symbol)."""
    import re
    m = re.fullmatch(r"([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})", occ.upper())
    if not m:
        return occ
    root, yy, mm, dd, cp, strike = m.groups()
    k = int(strike) / 1000
    return f"{root} ${k:g}{cp} {int(mm)}/{int(dd)}/{yy}"


def valued_holdings() -> dict:
    """Every holding marked to live prices, plus portfolio-level totals."""
    rows = db.list_holdings()
    ctxs = [contextvars.copy_context() for _ in rows]  # carry the warmer's TTL factor into workers
    with ThreadPoolExecutor(max_workers=8) as pool:
        quotes = list(pool.map(lambda pair: pair[0].run(market_data.live_quote, pair[1]["symbol"], pair[1]["kind"]),
                               zip(ctxs, rows)))
    out, value, prev_value, cost = [], 0.0, 0.0, 0.0
    for h, q in zip(rows, quotes):
        price = q["price"]
        mult = OPTION_MULTIPLIER if h["kind"] == "option" else 1
        val = h["qty"] * price * mult if price is not None else None
        pnl = (val - h["qty"] * h["cost_basis"] * mult) if val is not None and h["cost_basis"] else None
        if val is not None:
            value += val
            chg = q["change_1d"]
            prev_value += val / (1 + chg / 100) if chg is not None else val
            if h["cost_basis"]:
                cost += h["qty"] * h["cost_basis"] * mult
        out.append({**h, "price": price, "change_1d": q["change_1d"], "multiplier": mult,
                    "display": option_display(h["symbol"]) if h["kind"] == "option" else h["symbol"],
                    "value": round(val, 2) if val is not None else None,
                    "pnl": round(pnl, 2) if pnl is not None else None})
    out.sort(key=lambda r: r["value"] or 0, reverse=True)
    return {
        "holdings": out,
        "value": round(value, 2),
        "change_1d": round(value - prev_value, 2),
        "change_1d_pct": round((value / prev_value - 1) * 100, 2) if prev_value else None,
    }


@app.get("/api/holdings")
def get_holdings():
    return valued_holdings()


taxes.holdings_provider = valued_holdings
app.include_router(taxes.router)


CHART_RANGES = tuple(charts.RANGES)


@app.get("/api/chart/{kind}/{symbol}")
def get_asset_chart(kind: str, symbol: str, range: str = "1D", candles: bool = False):
    """Price line for one asset. `candles=1` adds open/high/low/close bars. When you hold it,
    the reply also carries your average cost and the buys recorded inside the range."""
    if kind not in ("crypto", "stock", "option") or range not in CHART_RANGES:
        raise HTTPException(400, f"kind crypto|stock|option, range one of {CHART_RANGES}")
    sym = symbol.upper()
    lots = [h for h in db.list_holdings() if h["kind"] == kind and h["symbol"].upper() == sym]
    return charts.asset_chart(kind, sym, range, candles=candles, lots=lots,
                              buys=autoinvest.buys(kind, sym) if lots else None)


@app.get("/api/benchmark")
def get_benchmark(days: int = Query(365, ge=7, le=1830)):
    """S&P 500 (SPY) daily closes for the last `days` days. The net worth chart indexes it to
    its own first point, so the two lines share one scale."""
    return {"symbol": "SPY", "name": "S&P 500", "points": charts.benchmark(days)}


@app.get("/api/portfolio/chart")
def get_portfolio_chart(range: str = "1D"):
    if range not in CHART_RANGES:
        raise HTTPException(400, f"range one of {CHART_RANGES}")
    return charts.portfolio_chart(valued_holdings()["holdings"], range)


NW_RANGES = {"LIVE": "LIVE", "1D": "1D", "1W": "1W", "1M": "1M", "1Y": "1Y", "ALL": "5Y"}


@app.get("/api/networth/chart")
def get_networth_chart(range: str = "1D"):
    """Net worth over time = live holdings priced over the range + manual balances − debts.
    1Y/ALL are back-calculated from today's holdings (recorded history is short)."""
    if range not in NW_RANGES:
        raise HTTPException(400, f"range one of {list(NW_RANGES)}")
    accounts = db.list_accounts()
    manual = sum(a["balance"] for a in accounts if a["kind"] == "asset") -         sum(a["balance"] for a in accounts if a["kind"] == "liability")
    out = charts.portfolio_chart(valued_holdings()["holdings"], NW_RANGES[range], offset=manual,
                                 fills=autoinvest.ledger())
    snaps = db.list_snapshots()
    out["backfilled"] = range in ("1Y", "ALL")
    out["history_since"] = snaps[0]["date"] if snaps else None
    return out


@app.get("/api/recap/week")
def get_week_recap():
    """This week at a glance: net worth move, best/worst holding by $ and %, money added via the plan."""
    hs = valued_holdings()["holdings"]
    live = [h for h in hs if h["kind"] in ("crypto", "stock") and h.get("value")]
    ctxs = [contextvars.copy_context() for _ in live]
    with ThreadPoolExecutor(max_workers=8) as pool:
        series = list(pool.map(lambda p: p[0].run(charts.series, p[1]["kind"], p[1]["symbol"], "1W"), zip(ctxs, live)))
    movers: dict[str, dict] = {}
    for h, s in zip(live, series):
        if len(s) < 2 or not s[0][1]:
            continue
        pct = (h["price"] / s[0][1] - 1) * 100
        usd = h["value"] - h["value"] / (1 + pct / 100)
        m = movers.setdefault(h["symbol"], {"symbol": h["symbol"], "display": h.get("display", h["symbol"]),
                                            "pct": round(pct, 2), "usd": 0.0, "kind": h["kind"]})
        m["usd"] = round(m["usd"] + usd, 2)  # same symbol in several accounts adds up
    ranked = sorted(movers.values(), key=lambda m: m["usd"])  # by $ impact on your net worth
    by_pct = sorted(movers.values(), key=lambda m: m["pct"])
    nw = get_networth_chart("1W")
    plan = get_contributions()
    return {
        "nw_change": nw.get("change"), "nw_change_pct": nw.get("change_pct"),
        "best": ranked[-1] if ranked else None, "worst": ranked[0] if ranked else None,
        "hottest": by_pct[-1] if by_pct else None,
        "up_count": sum(1 for m in ranked if m["pct"] > 0), "down_count": sum(1 for m in ranked if m["pct"] < 0),
        "saved_week": round((plan["monthly_you"] + plan["monthly_match"]) * 7 / 30.44, 2),
    }


@app.get("/api/accounts/sparks")
def get_account_sparks():
    """1D value line per live account (holdings grouped by their account label)."""
    by: dict[str, list[dict]] = {}
    for h in valued_holdings()["holdings"]:
        by.setdefault(h.get("label") or "Other holdings", []).append(h)
    out = {}
    for label, hs in by.items():
        c = charts.portfolio_chart(hs, "1D")
        pts = charts._downsample([(p["t"], p["p"]) for p in c["points"]], 48)
        out[label] = {"points": [round(v, 2) for _, v in pts], "change": c.get("change"), "change_pct": c.get("change_pct")}
    return out


@app.get("/api/portfolio/sparks")
def get_portfolio_sparks():
    return charts.sparks(valued_holdings()["holdings"])


@app.post("/api/holdings")
def post_holding(h: HoldingIn):
    if h.kind not in ("crypto", "stock", "option"):
        raise HTTPException(400, "kind must be 'crypto', 'stock' or 'option'")
    return db.create_holding(h.model_dump())


@app.post("/api/holdings/import")
def import_holdings(body: HoldingsImportIn):
    """Save a reviewed list for one account in one go, after copying the database."""
    if not demo.on():
        try:
            backup.before_holdings_update()
        except Exception as e:  # noqa: BLE001
            raise HTTPException(500, f"backup failed, nothing was saved: {e}")
    try:
        return db.import_holdings(body.label, [r.model_dump() for r in body.rows], body.remove)
    except LookupError:
        raise HTTPException(409, "Your holdings changed since you opened this. Nothing was saved.")


@app.patch("/api/holdings/{h_id}")
def patch_holding(h_id: int, body: HoldingPatch):
    h = db.update_holding(h_id, {k: v for k, v in body.model_dump().items() if v is not None})
    if not h:
        raise HTTPException(404, "Holding not found")
    return h


@app.delete("/api/holdings/{h_id}")
def remove_holding(h_id: int):
    if not db.delete_holding(h_id):
        raise HTTPException(404, "Holding not found")
    return {"ok": True}


@app.post("/api/accounts")
def post_account(acc: AccountIn):
    return db.create_account(acc.model_dump())


@app.post("/api/accounts/check")
def post_accounts_check(body: BalancesIn):
    _cash_call(cashflow.check_balances, [r.model_dump() for r in body.accounts])
    return get_accounts()


@app.patch("/api/accounts/{acc_id}")
def patch_account(acc_id: int, body: AccountPatch):
    # an empty rate that was sent on purpose clears it
    acc = db.update_account(acc_id, {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None or k == "rate"})
    if not acc:
        raise HTTPException(404, "Account not found")
    return acc


@app.delete("/api/accounts/{acc_id}")
def remove_account(acc_id: int):
    if not db.delete_account(acc_id):
        raise HTTPException(404, "Account not found")
    return {"ok": True}


@app.get("/api/contributions")
def get_contributions():
    rows = db.list_contributions()
    by_bucket: dict[str, float] = {}
    for r in rows:
        by_bucket[r["bucket"]] = round(by_bucket.get(r["bucket"], 0) + r["monthly"] + r["monthly_match"], 2)
    return {
        "contributions": rows,
        "monthly_you": round(sum(r["monthly"] for r in rows), 2),
        "monthly_match": round(sum(r["monthly_match"] for r in rows), 2),
        "by_bucket": by_bucket,
    }


@app.post("/api/contributions")
def post_contribution(body: ContributionIn):
    if body.frequency not in db.PERIODS_PER_MONTH:
        raise HTTPException(400, f"frequency must be one of {list(db.PERIODS_PER_MONTH)}")
    return db.create_contribution(body.model_dump())


@app.patch("/api/contributions/{c_id}")
def patch_contribution(c_id: int, body: ContributionPatch):
    fields = {k: v for k, v in body.model_dump().items() if v is not None}
    if fields.get("match_max") == 0:
        fields["match_max"] = None
    row = db.update_contribution(c_id, fields)
    if not row:
        raise HTTPException(404, "Contribution not found")
    return row


@app.delete("/api/contributions/{c_id}")
def remove_contribution(c_id: int):
    if not db.delete_contribution(c_id):
        raise HTTPException(404, "Contribution not found")
    return {"ok": True}


# ── Auto-invest (recurring buys that grow holdings) ──────

class AutoInvestIn(BaseModel):
    symbol: str
    kind: str = "stock"
    amount: float
    frequency: str = "monthly"
    day: int = 1
    start_date: str
    end_date: str | None = None
    label: str = ""
    add_past: bool = True          # False: past buys are already in the holding's qty
    cash_account_id: int | None = None  # paid from this account (fills from today on)


class AutoInvestPatch(BaseModel):
    symbol: str | None = None
    kind: str | None = None
    amount: float | None = None
    frequency: str | None = None
    day: int | None = None
    start_date: str | None = None
    end_date: str | None = None
    label: str | None = None
    paused: bool | None = None
    cash_account_id: int | None = None   # null: no longer paid from an account
    apply_to: str = "future"       # future | all: whether schedule edits rewrite past buys


def _check_rule(r: dict):
    if not (r.get("symbol") or "").strip() or len(r["symbol"].strip()) > 15:
        raise HTTPException(400, "symbol required")
    if r.get("kind") not in ("crypto", "stock"):
        raise HTTPException(400, "kind must be 'crypto' or 'stock'")
    if not (0 < (r.get("amount") or 0) <= 10_000_000):
        raise HTTPException(400, "amount must be more than 0")
    if r.get("frequency") not in autoinvest.FREQS:
        raise HTTPException(400, f"frequency must be one of {list(autoinvest.FREQS)}")
    lo, hi = (1, 31) if r["frequency"] == "monthly" else (0, 6)
    if not (lo <= int(r.get("day", -1)) <= hi):
        raise HTTPException(400, "day must be 1-31 (monthly) or 0-6, Monday first (weekly)")
    _check_day(r.get("start_date"), "start_date")
    if r.get("end_date"):
        _check_day(r["end_date"], "end_date")
        if r["end_date"] < r["start_date"]:
            raise HTTPException(400, "end_date is before start_date")


def _check_cash_account(acc_id: int | None):
    if acc_id is not None and not any(a["id"] == acc_id for a in db.list_accounts()):
        raise HTTPException(400, "That account doesn't exist")


@app.get("/api/autoinvest")
def get_autoinvest():
    return autoinvest.list_rules()


@app.get("/api/autoinvest/{rule_id}")
def get_autoinvest_rule(rule_id: int):
    r = autoinvest.get_rule(rule_id)
    if not r:
        raise HTTPException(404, "Rule not found")
    return r


@app.post("/api/autoinvest")
def post_autoinvest(body: AutoInvestIn):
    data = body.model_dump()
    data["symbol"] = data["symbol"].upper().strip()
    _check_rule(data)
    _check_cash_account(data.get("cash_account_id"))
    rid = autoinvest.create_rule(data, add_past=body.add_past)
    autoinvest.safe_apply(rule_ids=[rid])  # backfill past buys from price history
    return autoinvest.get_rule(rid)


@app.post("/api/autoinvest/apply")
def post_autoinvest_apply():
    return autoinvest.safe_apply()


@app.patch("/api/autoinvest/{rule_id}")
def patch_autoinvest(rule_id: int, body: AutoInvestPatch):
    cur = autoinvest.get_rule(rule_id, fills=0)
    if not cur:
        raise HTTPException(404, "Rule not found")
    if body.apply_to not in ("future", "all"):
        raise HTTPException(400, "apply_to must be 'future' or 'all'")
    raw = body.model_dump(exclude={"apply_to"}, exclude_unset=True)
    fields = {k: v for k, v in raw.items() if v is not None or k in ("end_date", "cash_account_id")}
    _check_cash_account(fields.get("cash_account_id"))
    _check_rule({**cur, **{k: v for k, v in fields.items() if k not in ("paused", "cash_account_id")},
                 "symbol": (fields.get("symbol") or cur["symbol"])})
    autoinvest.update_rule(rule_id, fields, apply_to=body.apply_to)
    autoinvest.safe_apply(rule_ids=[rule_id])
    return autoinvest.get_rule(rule_id)


@app.delete("/api/autoinvest/{rule_id}")
def remove_autoinvest(rule_id: int, keep_shares: bool = True):
    """keep_shares=false takes the shares this rule added back out of the holding."""
    if not autoinvest.delete_rule(rule_id, keep_shares=keep_shares):
        raise HTTPException(404, "Rule not found")
    return {"ok": True}


@app.get("/api/networth/risk")
def get_networth_risk():
    """Risk rating over everything tracked, with the cash cushion measured in months of usual spending."""
    expenses = cashflow.typical_spending()["amount"]
    return risk.rate(valued_holdings()["holdings"], db.list_accounts(), expenses)


def _putting_away() -> float:
    """Dollars a month going into savings and investments: the Savings plan, or auto-invest when there isn't one."""
    from datetime import date
    plan = get_contributions()
    total = plan["monthly_you"] + plan["monthly_match"]
    if not total:
        today = date.today().isoformat()
        total = sum(cashflow.rule_monthly(r) for r in autoinvest.list_rules()
                    if not r.get("paused") and not (r.get("end_date") and r["end_date"] < today))
    return round(total, 2)


@app.get("/api/settings")
def get_settings():
    from datetime import date
    est = db.get_setting("monthly_expenses")
    by = int(db.get_setting("birth_year") or DEFAULT_BIRTH_YEAR)
    return {"monthly_expenses": float(est) if est else None,
            "spending": cashflow.typical_spending(),
            "putting_away": _putting_away(),
            "birth_year": by, "age": date.today().year - by,
            "rebalance_targets": _rebalance_targets()}


@app.put("/api/settings")
def put_settings(body: SettingsIn):
    from datetime import date
    # Only touch the fields that were sent, so saving one setting never clears another
    sent = body.model_fields_set
    if "monthly_expenses" in sent:
        v = body.monthly_expenses
        db.set_setting("monthly_expenses", str(v) if v and v > 0 else None)
    if "birth_year" in sent:
        by = body.birth_year
        ok = by is not None and 1900 < by <= date.today().year
        db.set_setting("birth_year", str(by) if ok else None)
    if "rebalance_targets" in sent:
        t = body.rebalance_targets
        if not t:
            db.set_setting("rebalance_targets", None)
        else:
            clean = {g: float(t.get(g, 0)) for g in REBALANCE_GROUPS}
            if any(not (0 <= v <= 100) for v in clean.values()) or abs(sum(clean.values()) - 100) > 0.01:
                raise HTTPException(422, "Targets must be between 0 and 100 and add up to 100.")
            db.set_setting("rebalance_targets", json.dumps(clean))
    return get_settings()


@app.post("/api/networth/snapshot")
def post_snapshot():
    return db.take_snapshot(valued_holdings()["value"])


def price_at(kind: str, symbol: str, date_str: str):
    """Last close on/before date_str (UTC day) from the 1Y series, else None."""
    from datetime import datetime, timezone
    end = datetime.strptime(date_str, "%Y-%m-%d").replace(tzinfo=timezone.utc).timestamp() + 86400
    pts = [p for t, p in charts.series(kind, symbol, "1Y") if t < end]
    return pts[-1] if pts else None


@app.post("/api/networth/backfill")
def post_networth_backfill():
    return nw_history.backfill(price_at)


def _backfill_once():
    time.sleep(45)
    try:
        print(f"[networth] backfill {nw_history.backfill(price_at)}")
    except Exception as e:
        print(f"[networth] backfill error: {e}")
    _nw_estimate(db.list_snapshots())  # warm the estimate so the first chart load is quick


def _nw_estimate(snaps: list[dict]) -> list[dict]:
    """Estimated rows before the first snapshot; [] when prices can't be had."""
    try:
        hv = valued_holdings()
        return nw_backfill.build(hv["holdings"], snaps, db.networth_breakdown(hv["value"]),
                                 fills=autoinvest.ledger())
    except Exception as e:  # noqa: BLE001 - the chart falls back to recorded days
        print(f"[networth] estimate error: {e}")
        return []


@app.get("/api/networth/history")
def get_networth_history(estimate: bool = False):
    """Recorded daily snapshots. With estimate=true, days before the first one are
    prepended, estimated from today's holdings at each day's close (source='estimate')."""
    snaps = db.list_snapshots()
    return (_nw_estimate(snaps) + snaps) if estimate else snaps


# ── Budget ────────────────────────────────────────────────

@app.get("/api/budget/summary")
def get_budget_summary(month: str | None = None):
    from datetime import datetime, timezone
    if not month:
        month = datetime.now(timezone.utc).strftime("%Y-%m")
    return db.budget_summary(month)


@app.get("/api/spending/alerts")
def get_spending_alerts():
    return spend_alerts.alerts()  # local date, like /api/budget/plan


@app.get("/api/budget/plan")
def get_budget_plan(month: str | None = None):
    from datetime import date, datetime
    # Local date, matching budget.plan's idea of "today".
    month = month or date.today().strftime("%Y-%m")
    try:
        datetime.strptime(month, "%Y-%m")
    except ValueError:
        raise HTTPException(400, "month must be YYYY-MM")
    return budget.plan(month)


def _check_month(m: str | None, field: str = "month"):
    if m is None:
        return
    try:
        _dt.strptime(m, "%Y-%m")
    except (ValueError, TypeError):
        raise HTTPException(400, f"{field} must look like 2026-10")


def _check_day(d: str | None, field: str = "date"):
    if d is None:
        return
    try:
        _date.fromisoformat(d)
    except (ValueError, TypeError):
        raise HTTPException(400, f"{field} must look like 2026-10-08")


@app.post("/api/transactions")
def post_transaction(tx: TransactionIn):
    _check_day(tx.date)
    _check_month(tx.budget_month, "budget_month")
    if tx.kind not in ("income", "expense"):
        raise HTTPException(400, "kind must be income or expense")
    if not (tx.amount > 0):
        raise HTTPException(400, "Enter an amount above zero")
    category = "income" if tx.kind == "income" else tx.category
    _check_category(category, tx.kind)
    if tx.kind == "expense" and category == "income":
        raise HTTPException(400, "Pick a spending category")
    data = tx.model_dump()
    data["category"] = category
    data["amount"] = round(-tx.amount if (tx.refund and tx.kind == "expense") else tx.amount, 2)
    out = db.create_transaction(data)
    cashflow.apply_new_tx(out["id"])  # typed-in spending / income moves Cash too
    return out


@app.post("/api/transactions/bulk")
def bulk_transactions(body: TransactionsBulkIn):
    """Delete or move many at once: explicit ids, every transaction in a budget month, or one import."""
    _check_month(body.month)
    _check_month(body.budget_month, "budget_month")
    if not (body.ids or body.month or body.batch):
        raise HTTPException(400, "Say which transactions: ids, a month or an import batch.")
    if body.action == "delete":
        return {"deleted": cashflow.delete_transactions(body.ids, body.month, body.batch)}
    if body.action == "move":
        return {"moved": db.move_transactions(body.budget_month, body.ids, body.month, body.batch)}
    raise HTTPException(400, "action must be delete or move")


def _check_category(category: str, kind: str | None):
    valid = set(importer.EXPENSE_CATEGORIES) | {"income"}
    if category not in valid:
        raise HTTPException(400, f"Unknown category '{category}'")
    if kind not in (None, "income", "expense"):
        raise HTTPException(400, "kind must be income or expense")


IMPORT_MAX_BYTES = 5 * 1024 * 1024
IMPORT_MAX_ROWS = 5000


@app.post("/api/import/preview")
def import_preview(body: ImportPreviewIn):
    if len(body.content) > IMPORT_MAX_BYTES:
        raise HTTPException(413, "That file is too big (5 MB max). Try exporting a shorter date range.")
    try:
        today = _date.fromisoformat(body.today) if body.today else _date.today()
    except ValueError:
        raise HTTPException(400, "today must look like 2026-10-08")
    try:
        parsed = importer.parse(body.filename, body.content, today)
    except ValueError as e:
        raise HTTPException(400, str(e))
    if len(parsed) > IMPORT_MAX_ROWS:
        raise HTTPException(413, f"That file has more than {IMPORT_MAX_ROWS} transactions. "
                                 "Try exporting a shorter date range.")
    flip = importer.suggest_flip(parsed) if body.flip_sign is None else body.flip_sign
    rows = importer.build_preview(parsed, db.list_rules(), flip)
    dupes = db.existing_import_hashes([r["hash"] for r in rows])
    for r in rows:
        r["duplicate"] = r["hash"] in dupes
    return {**_preview_response(rows), "flip_sign": flip}


SCREENSHOT_MAX_BYTES = 200 * 1024


def _preview_response(rows: list[dict]) -> dict:
    return {
        "rows": rows,
        "counts": {
            "total": len(rows),
            "new": sum(1 for r in rows if not r["duplicate"] and not r["transfer"]),
            "duplicates": sum(1 for r in rows if r["duplicate"]),
            "transfers": sum(1 for r in rows if r["transfer"] and not r["duplicate"]),
        },
    }


@app.post("/api/import/screenshot-preview")
def import_screenshot_preview(body: ScreenshotPreviewIn):
    if len(body.text.encode("utf-8", "ignore")) > SCREENSHOT_MAX_BYTES:
        raise HTTPException(413, "That screenshot has too much text (200 KB max). Try a closer crop.")
    try:
        today = _date.fromisoformat(body.today) if body.today else _date.today()
    except ValueError:
        raise HTTPException(400, "today must look like 2026-10-08")
    parsed = importer.parse_screenshot_text(body.text, today)
    if not parsed:
        raise HTTPException(400, "I couldn't find any charges in that screenshot. "
                                 "Try a closer crop of the transaction list.")
    rows = importer.build_preview(parsed, db.list_rules())
    dupes = db.existing_import_hashes([r["hash"] for r in rows])
    similar = db.find_similar_transactions(rows)
    for i, r in enumerate(rows):
        r["duplicate"] = r["hash"] in dupes or i in similar
    return _preview_response(rows)


@app.post("/api/import/commit")
def import_commit(body: ImportCommitIn):
    if len(body.rows) > IMPORT_MAX_ROWS:
        raise HTTPException(413, "Too many rows in one import.")
    _check_month(body.budget_month, "budget_month")
    for r in body.rows:
        _check_day(r.date)
        _check_category(r.category, r.kind)
        if r.amount <= 0:
            raise HTTPException(400, "Amounts must be positive")
    for rule in body.remember:
        _check_category(rule.category, rule.kind)
        if not rule.pattern.strip():
            raise HTTPException(400, "Rule pattern can't be empty")
    for rule in body.remember:
        db.create_rule(rule.pattern, rule.category, rule.kind)
    # Edited screenshot rows arrive without a hash: make one so a later re-import dedupes.
    missing = [r for r in body.rows if not r.hash]
    if missing:
        fresh = importer.row_hashes([{"date": r.date, "amount": r.amount,
                                      "description": r.description or r.merchant} for r in missing])
        for r, h in zip(missing, fresh):
            r.hash = h
    rows = []
    for r in body.rows:
        kind = r.kind or ("income" if r.category == "income" else "expense")
        refund = r.refund if r.refund is not None else importer.is_refund(f"{r.merchant} {r.description}")
        # A refund is negative spending: store it signed so every Out total nets it off.
        amount = -r.amount if (refund and kind == "expense" and r.category != "income") else r.amount
        rows.append({"date": r.date, "merchant": r.merchant, "note": r.description, "amount": amount,
                     "kind": kind, "category": r.category, "hash": r.hash,
                     "budget_month": body.budget_month})
    return db.insert_imported_transactions(rows, batch=_secrets.token_hex(6))


@app.get("/api/rules")
def get_rules():
    return db.list_rules()


@app.post("/api/rules")
def post_rule(body: RuleIn):
    _check_category(body.category, body.kind)
    if not body.pattern.strip():
        raise HTTPException(400, "Rule pattern can't be empty")
    return db.create_rule(body.pattern, body.category, body.kind)


@app.delete("/api/rules/{rule_id}")
def remove_rule(rule_id: int):
    if not db.delete_rule(rule_id):
        raise HTTPException(404, "Rule not found")
    return {"ok": True}


@app.patch("/api/transactions/{tx_id}")
def patch_transaction(tx_id: int, body: TransactionPatch):
    sent = body.model_fields_set
    _check_day(body.date)
    _check_month(body.budget_month, "budget_month")
    if body.amount is not None and body.amount == 0:
        raise HTTPException(400, "Amount can't be zero")
    fields = {k: getattr(body, k) for k in ("date", "amount", "merchant", "note", "budget_month")
              if k in sent and (getattr(body, k) is not None or k == "budget_month")}
    tx = db.get_transaction(tx_id)
    if not tx:
        raise HTTPException(404, "Transaction not found")
    if "amount" in fields:
        # keep the stored sign convention: a refund (negative expense) stays negative
        fields["amount"] = round(-abs(fields["amount"]) if tx["amount"] < 0 else abs(fields["amount"]), 2)
    if fields:
        tx = db.update_transaction(tx_id, fields)
        cashflow.reapply_tx(tx_id)
    if body.category is None:
        return {"transaction": tx, "rule": None, "updated": 0}
    _check_category(body.category, body.kind)
    tx = db.update_transaction_category(tx_id, body.category, body.kind)
    cashflow.reapply_tx(tx_id)  # the kind may have flipped between spending and income
    updated = 0
    rule = None
    if body.remember and tx.get("merchant"):
        rule = db.create_rule(tx["merchant"], body.category, tx["kind"])
        if body.apply_to_existing:
            updated = db.recategorize_by_pattern(tx["merchant"], body.category, tx["kind"])
    return {"transaction": tx, "rule": rule, "updated": updated}


@app.get("/api/recurring")
def get_recurring():
    from datetime import date
    return recurring.detect(db.list_transactions_since(800), date.today(), db.get_recurring_overrides())


@app.put("/api/recurring/{merchant:path}")
def put_recurring(merchant: str, body: RecurringIn):
    if body.status not in (None, "ignored", "confirmed"):
        raise HTTPException(400, "status must be ignored, confirmed or null")
    merchant = merchant.strip()
    if not merchant:
        raise HTTPException(400, "Merchant can't be empty")
    db.set_recurring_override(merchant, body.status)
    return {"merchant": merchant, "status": body.status}


@app.delete("/api/transactions/{tx_id}")
def remove_transaction(tx_id: int):
    if not cashflow.delete_transaction(tx_id):
        raise HTTPException(404, "Transaction not found")
    return {"ok": True}


@app.put("/api/budgets")
def put_budget(body: BudgetIn):
    if body.monthly_limit < 0:
        raise HTTPException(400, "monthly_limit can't be negative")
    db.set_budget(body.category, body.monthly_limit)
    return {"ok": True}


@app.put("/api/budgets/bulk")
def put_budgets_bulk(body: BudgetBulkIn):
    # Validate everything first so a bad row doesn't leave a half-saved batch.
    for t in body.targets:
        if not t.category.strip() or t.category == "income":
            raise HTTPException(400, f"Can't set a target for '{t.category}'")
    saved = removed = 0
    for t in body.targets:
        if t.monthly_limit is None or t.monthly_limit < 0:
            removed += db.delete_budget(t.category)
        else:
            db.set_budget(t.category, t.monthly_limit)
            saved += 1
    return {"saved": saved, "removed": removed}


@app.delete("/api/budgets/{category}")
def remove_budget(category: str):
    db.delete_budget(category)
    return {"ok": True}


# ── Watchlist ─────────────────────────────────────────────

@app.get("/api/watchlist")
def get_watchlist():
    return {"symbols": load_watchlist()}


@app.put("/api/watchlist")
def put_watchlist(body: WatchlistIn):
    symbols = [s.upper().strip() for s in body.symbols if s.strip()]
    save_watchlist(symbols)
    news.clear_cache()
    return {"symbols": symbols}


# Editable screener lists (stocks + options watch)

@app.get("/api/watchlist/stocks")
def get_stocks_watchlist():
    return {"symbols": _load_list(STOCKS_FILE, DEFAULT_STOCKS)}


@app.put("/api/watchlist/stocks")
def put_stocks_watchlist(body: WatchlistIn):
    return {"symbols": _save_list(STOCKS_FILE, body.symbols)}


@app.get("/api/watchlist/options")
def get_options_watchlist():
    return {"symbols": _load_list(OPTIONS_FILE, DEFAULT_OPTIONS)}


@app.put("/api/watchlist/options")
def put_options_watchlist(body: WatchlistIn):
    return {"symbols": _save_list(OPTIONS_FILE, body.symbols)}


# ── Market intelligence (free data) ───────────────────────

@app.get("/api/markets/crypto")
def markets_crypto():
    return {"coins": market_data.crypto_markets(15)}


@app.get("/api/markets/narratives")
def markets_narratives():
    return {"narratives": market_data.crypto_categories(12)}


@app.get("/api/markets/stocks")
def markets_stocks():
    symbols = _load_list(STOCKS_FILE, DEFAULT_STOCKS)
    return {"stocks": [market_data.stock_score(s) for s in symbols]}


@app.get("/api/markets/options-watch")
def markets_options_watch():
    symbols = _load_list(OPTIONS_FILE, DEFAULT_OPTIONS)
    out = []
    for sym in symbols:
        score = market_data.stock_score(sym)
        signals = [s for s in db.list_signals(200) if s["asset"] == sym][:6]
        indicators = {s["indicator"] for s in signals}
        out.append({
            **score,
            "signals": signals,
            "has_confluence": len(indicators & {"neurowave", "kryptonite"}) >= 2,
        })
    return {"stocks": out}


@app.get("/api/markets/earnings")
def markets_earnings():
    # Earnings for both the tech screener and the options watch (deduped).
    symbols = list(dict.fromkeys(
        _load_list(OPTIONS_FILE, DEFAULT_OPTIONS) + _load_list(STOCKS_FILE, DEFAULT_STOCKS)
    ))
    rows = [market_data.stock_earnings(s) for s in symbols]
    rows = [r for r in rows if r]
    # Soonest dated first; undated last.
    rows.sort(key=lambda r: (r.get("next_earnings") is None, r.get("next_earnings") or ""))
    return {"earnings": rows}


def gather_scored_assets() -> list[dict]:
    """Unified scored list across crypto + watched stocks (for Top Buys + alerts).

    Each item: {kind, id, symbol, price, score, label}. `id` is what the history
    chart needs (CoinGecko coin id for crypto, ticker for stocks).
    """
    assets: list[dict] = []
    for c in market_data.crypto_markets(15):
        sc = c.get("score")
        assets.append({
            "kind": "crypto", "id": c["id"], "symbol": c["symbol"], "price": c.get("price"),
            "score": sc["score"] if sc else None, "label": sc["label"] if sc else None,
        })
    stock_syms = list(dict.fromkeys(
        _load_list(STOCKS_FILE, DEFAULT_STOCKS) + _load_list(OPTIONS_FILE, DEFAULT_OPTIONS)
    ))
    for sym in stock_syms:
        s = market_data.stock_score(sym)
        sc = s.get("score")
        assets.append({
            "kind": "stock", "id": sym, "symbol": sym, "price": s.get("price"),
            "score": sc["score"] if sc else None, "label": sc["label"] if sc else None,
        })
    return assets


@app.get("/api/context/crypto")
def context_crypto():
    return market_data.crypto_context()


@app.get("/api/context/calendar")
def context_calendar():
    return {"events": econ_calendar.upcoming(45)}


@app.get("/api/markets/top-buys")
def markets_top_buys(min_score: float = 0):
    scored = [a for a in gather_scored_assets() if a["score"] is not None and a["score"] >= min_score]
    scored.sort(key=lambda a: a["score"], reverse=True)
    return {"assets": scored}


@app.get("/api/markets/discover")
def markets_discover():
    """Swing Ideas: the curated sector universe, scored + momentum, best score first."""
    market_data.prefetch_stock_histories(universe.all_tickers())
    watched = set(_load_list(OPTIONS_FILE, DEFAULT_OPTIONS))
    rows = []
    for sector, names in universe.SECTORS.items():
        for sym, name in names:
            s = market_data.stock_score(sym)
            sc = s.get("score") if s else None
            rows.append({
                "kind": "stock", "id": sym, "symbol": sym, "name": name, "sector": sector,
                "price": s.get("price") if s else None,
                "score": sc["score"] if sc else None, "label": sc["label"] if sc else None,
                "watched": sym in watched,
                **market_data.stock_momentum(sym),
            })
    rows.sort(key=lambda r: (r["score"] is None, -(r["score"] or 0)))
    return {"sectors": list(universe.SECTORS), "stocks": rows}


@app.get("/api/markets/history/{kind}/{key_id}")
def markets_history(kind: str, key_id: str):
    if kind not in ("crypto", "stock"):
        raise HTTPException(400, "kind must be 'crypto' or 'stock'")
    return market_data.history_with_scores(kind, key_id)


@app.get("/api/zones")
def get_zones():
    """Risk zones: held assets with 0-100 risk per horizon (long/mid/short), plus a watchlist."""
    return zones.build_zones(valued_holdings(), gather_scored_assets())


@app.get("/api/zones/chart/{kind}/{symbol}")
def get_zones_chart(kind: str, symbol: str, range: str = "1Y", horizon: str = "long"):
    if kind not in ("crypto", "stock"):
        raise HTTPException(400, "kind must be 'crypto' or 'stock'")
    if range not in ("1Y", "3Y", "5Y", "MAX"):
        raise HTTPException(400, "range must be one of 1Y, 3Y, 5Y, MAX")
    if horizon not in zones.HORIZONS:
        raise HTTPException(400, "horizon must be one of long, mid, short")
    return zones.zone_chart(kind, symbol, range, horizon)


@app.get("/api/signals/edge-report")
def signals_edge_report():
    return db.edge_report()


# ── Paper-trade simulator ─────────────────────────────────

@app.get("/api/sim/trades")
def sim_trades():
    return db.list_sim_trades()


@app.get("/api/sim/stats")
def sim_stats():
    return db.sim_stats()


# ── News + sentiment ──────────────────────────────────────

_sentiment_cache: dict[str, dict] = {}


@app.get("/api/news")
def get_news(refresh: bool = Query(False)):
    if refresh:
        news.clear_cache()
    watchlist = load_watchlist()
    items = news.get_news(watchlist)
    macro = news.get_macro_news()

    enrich = _enrich_news(items + macro)
    return {
        "watchlist": [enrich(h) for h in items],
        "macro": [enrich(h) for h in macro],
        "ai_enabled": claude_ai.get_client() is not None,
    }


def _enrich_news(all_items: list[dict]):
    unscored = [h for h in all_items if h["id"] not in _sentiment_cache]
    if unscored:
        scores = claude_ai.score_headlines(unscored)
        _sentiment_cache.update(scores)
        # Anything Claude didn't return (or no API key) gets a neutral placeholder
        for h in unscored:
            _sentiment_cache.setdefault(
                h["id"],
                {"sentiment": "neutral", "summary": ""},
            )

    def enrich(h):
        return {**h, **_sentiment_cache.get(h["id"], {"sentiment": "neutral", "summary": ""})}

    return enrich


def _news_symbols() -> dict[str, dict]:
    """Holdings worth searching news for: real tickers (not 401k proxy funds), options by
    their underlying, biggest positions first."""
    out: dict[str, dict] = {}
    for h in valued_holdings()["holdings"]:
        if h.get("note"):  # proxy fund standing in for a 401(k) option
            continue
        sym = h["symbol"].upper()
        if h["kind"] == "option":
            import re
            m = re.match(r"([A-Z.]{1,6})\d{6}[CP]", sym)
            sym = m.group(1) if m else sym
        r = out.setdefault(sym, {"symbol": sym, "kind": "crypto" if h["kind"] == "crypto" else "stock",
                                 "value": 0.0, "change_1d": h["change_1d"] if h["kind"] != "option" else None})
        r["value"] += h.get("value") or 0
    return dict(sorted(out.items(), key=lambda kv: kv[1]["value"], reverse=True)[:12])


CRYPTO_NAMES = {"BTC": "Bitcoin", "ETH": "Ethereum", "SOL": "Solana", "ADA": "Cardano", "XRP": "XRP",
                "DOGE": "Dogecoin", "AVAX": "Avalanche", "LINK": "Chainlink", "SHIB": "Shiba Inu"}


def _news_query(sym: str, kind: str) -> str:
    return f"{CRYPTO_NAMES.get(sym, sym)} crypto" if kind == "crypto" else f"{sym} stock"


@app.get("/api/news/holdings")
def get_holdings_news():
    """Headlines for what you actually own, each tagged with that ticker's move today."""
    syms = _news_symbols()
    queries = {s: _news_query(s, r["kind"]) for s, r in syms.items()}
    items = news.get_news_queries(queries)
    enrich = _enrich_news(items)
    moves = {s: r["change_1d"] for s, r in syms.items()}
    out = [{**enrich(h), "moves": {s: moves.get(s) for s in h["symbols"]}} for h in items]
    out.sort(key=lambda h: news.published_ts(h["published"]), reverse=True)
    return {"items": out, "symbols": list(syms), "ai_enabled": claude_ai.get_client() is not None}


# ── Live crypto prices (Coinbase public API, no key) ──────

@app.get("/api/prices")
def get_prices():
    out = {}
    for sym in load_watchlist():
        if sym not in ("BTC", "SOL", "ETH", "XRP", "DOGE", "ADA", "AVAX", "LINK"):
            continue
        try:
            r = requests.get(f"https://api.coinbase.com/v2/prices/{sym}-USD/spot", timeout=5)
            out[sym] = float(r.json()["data"]["amount"])
        except Exception:
            pass
    return out


# ── TradingView webhook ───────────────────────────────────

@app.post("/webhook")
async def tradingview_webhook(request: Request, token: str | None = Query(None)):
    """TradingView alert webhook. Message body should be the JSON template from RUNBOOK.md §6.

    With WEBHOOK_SECRET set, the alert must carry it — either as ?token=... on the
    webhook URL or as a "secret" field in the JSON message.
    """
    try:
        data = await request.json()
    except Exception:
        body = (await request.body()).decode(errors="replace")
        try:
            data = json.loads(body)
        except json.JSONDecodeError:
            raise HTTPException(400, "Body must be JSON — check your TradingView alert message")
    if not isinstance(data, dict):
        raise HTTPException(400, "Body must be a JSON object")
    provided = token or data.pop("secret", None)
    if auth.webhook_secret():
        if not auth.webhook_ok(provided if isinstance(provided, str) else None):
            raise HTTPException(401, "Bad or missing webhook secret")
    elif auth.enabled():
        # Hosted (login on) but no secret configured: refuse rather than accept anyone's alerts.
        raise HTTPException(503, "Set WEBHOOK_SECRET in .env to accept webhooks")
    sig = handle_incoming_signal(data, source="tradingview")
    return {"ok": True, "signal_id": sig["id"]}


# ── Claude trade evaluation (future bot entry point) ──────

@app.post("/api/evaluate/{signal_id}")
def evaluate(signal_id: int):
    signals = {s["id"]: s for s in db.list_signals(500)}
    sig = signals.get(signal_id)
    if not sig:
        raise HTTPException(404, "Signal not found")
    recent = db.recent_confluence(sig["asset"], sig["direction"])
    verdict = claude_ai.evaluate_signal(sig, recent, db.list_levels())
    return {"signal": sig, "verdict": verdict}


# ── Starred watchlist ─────────────────────────────────────

class StarIn(BaseModel):
    symbol: str
    kind: str | None = None


def _kind(sym: str, kind: str | None) -> str:
    if kind in ("crypto", "stock"):
        return kind
    return extras.guess_kind(sym, db.list_holdings())


@app.get("/api/starred")
def get_starred():
    return {"items": extras.starred_view()}


@app.post("/api/starred")
def post_star(body: StarIn):
    extras.star(body.symbol.strip().upper(), _kind(body.symbol, body.kind))
    return get_starred()


@app.delete("/api/starred/{kind}/{symbol}")
def delete_star(kind: str, symbol: str):
    extras.unstar(symbol, kind)
    return {"ok": True}


# ── Price alerts + push ───────────────────────────────────

class AlertIn(BaseModel):
    symbol: str
    kind: str | None = None
    op: str
    price: float
    note: str = ""


class PushSubIn(BaseModel):
    endpoint: str
    keys: dict


@app.get("/api/alerts")
def get_alerts():
    return {"alerts": extras.alerts_view(), "devices": extras.push_count()}


@app.post("/api/alerts")
def post_alert(body: AlertIn):
    if body.op not in ("above", "below") or body.price <= 0:
        raise HTTPException(400, "op must be above|below and price > 0")
    return extras.add_alert(body.symbol.strip().upper(), _kind(body.symbol, body.kind), body.op, body.price, body.note[:120])


@app.delete("/api/alerts/{alert_id}")
def delete_alert(alert_id: str):
    if not extras.remove_alert(alert_id):
        raise HTTPException(404, "Alert not found")
    return {"ok": True}


@app.get("/api/push/key")
def get_push_key():
    return {"key": extras.push_public_key(), "devices": extras.push_count()}


@app.post("/api/push/subscribe")
def post_push_subscribe(body: PushSubIn, request: Request):
    host = request.headers.get("x-forwarded-host") or request.headers.get("host")
    proto = request.headers.get("x-forwarded-proto") or "https"
    origin = f"{proto}://{host}" if host and "localhost" not in host and "127.0.0.1" not in host else None
    return {"devices": extras.push_subscribe(body.model_dump(), origin)}


@app.post("/api/push/unsubscribe")
def post_push_unsubscribe(body: PushSubIn):
    return {"devices": extras.push_unsubscribe(body.endpoint)}


@app.post("/api/push/test")
def post_push_test():
    sent = extras.send_push("Alerts are on 🔔", "This is how price alerts will show up.", url="/#home", tag="test")
    return {"sent": sent}


# ── Goals ─────────────────────────────────────────────────

class GoalIn(BaseModel):
    id: str | None = None
    name: str
    target: float
    date: str | None = None
    metric: str = "net_worth"  # net_worth | invested | cash
    account_id: int | None = None  # track one account's balance instead of a metric


def _goal_values() -> dict[str, float]:
    hv = valued_holdings()
    accounts = db.list_accounts()
    cash = sum(a["balance"] for a in accounts if a["kind"] == "asset" and a["category"] == "cash")
    invested = hv["value"] + sum(a["balance"] for a in accounts if a["kind"] == "asset" and a["category"] != "cash")
    return {"net_worth": db.networth_totals(hv["value"])["net_worth"], "invested": invested, "cash": cash}


def _goal_monthly(metric: str) -> float:
    plan = get_contributions()
    total = plan["monthly_you"] + plan["monthly_match"]
    if metric == "net_worth":
        return total
    cash = plan["by_bucket"].get("cash", 0) + plan["by_bucket"].get("savings", 0)
    return cash if metric == "cash" else max(0.0, total - cash)


@app.get("/api/goals")
def get_goals():
    cashflow.safe_sync()
    vals = _goal_values()
    accts = {a["id"]: a for a in db.list_accounts()}
    out = []
    for g in extras.goals():
        g = {**g, "account_id": g.get("account_id")}
        if g["account_id"] is not None:
            a = accts.get(g["account_id"])
            out.append(extras.goal_progress(g, a["balance"] if a else 0.0, cashflow.account_monthly(g["account_id"])))
        else:
            out.append(extras.goal_progress(g, vals.get(g.get("metric", "net_worth"), 0.0),
                                            _goal_monthly(g.get("metric", "net_worth"))))
    return {"goals": out}


@app.post("/api/goals")
def post_goal(body: GoalIn):
    if body.target <= 0 or body.metric not in ("net_worth", "invested", "cash"):
        raise HTTPException(400, "target > 0, metric net_worth|invested|cash")
    if body.account_id is not None and not any(a["id"] == body.account_id for a in db.list_accounts()):
        raise HTTPException(400, "That account doesn't exist")
    extras.save_goal(body.model_dump())
    return get_goals()


@app.delete("/api/goals/{goal_id}")
def delete_goal(goal_id: str):
    extras.delete_goal(goal_id)
    return get_goals()


# ── Cash (checking balance that keeps itself up to date) ──

class CashSetupIn(BaseModel):
    account_id: int | None = None
    new_account_name: str | None = None
    balance: float | None = None


class CashBalanceIn(BaseModel):
    account_id: int
    balance: float


class CashItemIn(BaseModel):
    name: str
    type: str
    amount: float
    frequency: str
    day: int | None = None
    day2: int | None = None
    interval: int | None = None
    start_date: str
    end_date: str | None = None
    category: str | None = None
    account_id: int | None = None
    varies: bool = False
    note: str = ""
    track_from: str | None = None


class CashItemPatch(BaseModel):
    name: str | None = None
    type: str | None = None
    amount: float | None = None
    frequency: str | None = None
    day: int | None = None
    day2: int | None = None
    interval: int | None = None
    start_date: str | None = None
    end_date: str | None = None
    category: str | None = None
    account_id: int | None = None
    varies: bool | None = None
    paused: bool | None = None
    note: str | None = None
    track_from: str | None = None


class CashMoveIn(BaseModel):
    from_account_id: int
    to_account_id: int
    amount: float
    date: str | None = None
    note: str = ""


class CashInvestIn(BaseModel):
    account_id: int
    symbol: str
    kind: str = "stock"
    amount: float
    date: str | None = None
    price: float | None = None
    label: str | None = None


class CashSnoozeIn(BaseModel):
    account_id: int


class CashPlanIn(BaseModel):
    plan: dict
    skip: list[str] = []


def _cash_call(fn, *a, **kw):
    try:
        return fn(*a, **kw)
    except cashflow.Invalid as e:
        raise HTTPException(400, str(e))


@app.get("/api/cash")
def get_cash():
    return cashflow.payload()


@app.put("/api/cash/setup")
def put_cash_setup(body: CashSetupIn):
    _cash_call(cashflow.setup, body.account_id, body.new_account_name, body.balance)
    return cashflow.payload()


@app.post("/api/cash/balance")
def post_cash_balance(body: CashBalanceIn):
    _cash_call(cashflow.set_balance, body.account_id, body.balance)
    return cashflow.payload()


@app.post("/api/cash/items")
def post_cash_item(body: CashItemIn):
    _cash_call(cashflow.create_item, body.model_dump())
    return cashflow.payload()


@app.patch("/api/cash/items/{item_id}")
def patch_cash_item(item_id: int, body: CashItemPatch):
    sent = body.model_fields_set
    patch = {k: getattr(body, k) for k in sent if k != "paused" or body.paused is not None}
    if not _cash_call(cashflow.update_item, item_id, patch):
        raise HTTPException(404, "Item not found")
    return cashflow.payload()


@app.delete("/api/cash/items/{item_id}")
def delete_cash_item(item_id: int):
    if not cashflow.delete_item(item_id):
        raise HTTPException(404, "Item not found")
    return cashflow.payload()


@app.post("/api/cash/move")
def post_cash_move(body: CashMoveIn):
    _cash_call(cashflow.move_money, body.from_account_id, body.to_account_id, body.amount, body.date, body.note)
    return cashflow.payload()


@app.post("/api/cash/invest")
def post_cash_invest(body: CashInvestIn):
    logged = _cash_call(cashflow.log_invest, body.account_id, body.symbol, body.kind, body.amount, body.date,
                        body.price, body.label)
    return {**cashflow.payload(), "logged": logged}


@app.delete("/api/cash/moves/{move_id}")
def delete_cash_move(move_id: int):
    if not _cash_call(cashflow.undo_move, move_id):
        raise HTTPException(404, "That entry wasn't found")
    return cashflow.payload()


@app.post("/api/cash/snooze")
def post_cash_snooze(body: CashSnoozeIn):
    cashflow.snooze(body.account_id)
    return cashflow.payload()


@app.get("/api/cash/plan-template")
def get_cash_plan_template():
    return cashflow.plan_template()


def _plan_rule_check(data: dict):
    _check_rule({**data, "kind": data.get("kind")})


@app.post("/api/cash/import/preview")
def post_cash_import_preview(body: CashPlanIn):
    rows, errors, _ = cashflow.analyze(body.plan, (), _plan_rule_check)
    return {"rows": rows, "errors": errors}


@app.post("/api/cash/import")
def post_cash_import(body: CashPlanIn):
    res = _cash_call(cashflow.import_plan, body.plan, body.skip, _plan_rule_check)
    if res["new_rule_ids"]:
        autoinvest.safe_apply(rule_ids=res["new_rule_ids"])
    return {"created": res["created"], "updated": res["updated"], "cash": cashflow.payload()}


# ── Income, ticker insight, compare ───────────────────────

@app.get("/api/liqmap")
def get_liqmap(range: str = "24h", model: int = liqmap.DEFAULT_MODEL):
    if range not in liqmap.RANGES:
        raise HTTPException(400, f"range one of {list(liqmap.RANGES)}")
    if model not in liqmap.MODELS:
        raise HTTPException(400, f"model one of {list(liqmap.MODELS)}")
    _liqmap_asked[(range, model)] = time.time()
    return liqmap.heatmap(range, model)


class ExitRuleIn(BaseModel):
    key: str
    rule: dict | None = None


@app.get("/api/exits")
def get_exit_desk(kind: str | None = None):
    return exits.desk(valued_holdings()["holdings"], kind=kind)


@app.get("/api/exits/rules")
def get_exit_rules():
    return {"rules": exits.rules()}


@app.put("/api/exits/rule")
def put_exit_rule(body: ExitRuleIn):
    r = body.rule
    if r is not None:
        tp = [{"pct": float(t["pct"]), "trim": float(t.get("trim") or 0)} for t in (r.get("tp") or [])
              if isinstance(t, dict) and float(t.get("pct", 0)) > 0][:6]
        clean = {"tp": tp}
        for k in ("stop", "trail", "heat"):
            if r.get(k) not in (None, ""):
                clean[k] = float(r[k])
        if "stop" in clean:
            clean["stop"] = -abs(clean["stop"])
        r = clean if (tp or len(clean) > 1) else None
    exits.set_rule(body.key, r)
    return {"rules": exits.rules()}


@app.get("/api/brief")
def get_brief():
    out = brief.build(valued_holdings()["holdings"], get_goals()["goals"])
    old = brief.old_balances(db.list_accounts())  # outside the brief's cache, so it goes away as soon as you check them
    return {**out, "items": [*out["items"][:5], old]} if old else out


@app.get("/api/ahead")
def get_ahead(today: str | None = None, days: int = ahead.DAYS, money: bool = False):
    """The next two weeks in one list (`money` leaves the market out). `today` is the reader's own date, which can differ from the server's."""
    from datetime import date
    here = date.today()
    try:
        asked = date.fromisoformat(today) if today else here
    except ValueError:
        raise HTTPException(400, "today must be YYYY-MM-DD")
    return ahead.build(None if money else valued_holdings()["holdings"], asked if abs((asked - here).days) <= 1 else here, days)


@app.get("/api/income")
def get_income():
    return extras.income(valued_holdings()["holdings"])


@app.get("/api/ticker/{symbol}/why")
def get_ticker_why(symbol: str, kind: str | None = None):
    return extras.why(_kind(symbol, kind), symbol.upper())


@app.get("/api/ticker/{symbol}/news")
def get_ticker_news(symbol: str, kind: str | None = None):
    """A few fresh headlines for one ticker, newest first. Plain headlines only, so it never spends an AI key."""
    sym = symbol.upper()
    items = news.get_news_queries({sym: _news_query(sym, _kind(symbol, kind))})
    return {"items": sorted(items, key=lambda h: news.published_ts(h["published"]), reverse=True)}


@app.get("/api/leaps/{symbol}")
def get_leaps(symbol: str, expiry: str | None = None):
    """LEAP checker: long-dated calls for a stock/ETF. Always 200; {"available": false} when data is missing."""
    return leaps.leap_check(symbol, expiry)


@app.get("/api/compare")
def get_compare(symbols: str, range: str = "1M"):
    syms = [s.strip().upper() for s in symbols.split(",") if s.strip()][:4]
    if not syms:
        raise HTTPException(400, "symbols=AAA,BBB")
    hs = db.list_holdings()
    return extras.compare([(s, extras.guess_kind(s, hs)) for s in syms], range)


@app.get("/api/search/index")
def get_search_index():
    """Everything the ⌘K search can jump to that lives on the server."""
    hs = valued_holdings()["holdings"]
    tickers: dict[str, dict] = {}
    for h in hs:
        if h["kind"] != "option":
            tickers.setdefault(h["symbol"], {"symbol": h["symbol"], "kind": h["kind"], "name": h.get("note") or None,
                                             "owned": True})
    for sector, names in universe.SECTORS.items():
        for sym, name in names:
            tickers.setdefault(sym, {"symbol": sym, "kind": "stock", "name": name, "sector": sector, "owned": False})
            tickers[sym].setdefault("sector", sector)
            tickers[sym]["name"] = tickers[sym]["name"] or name
    for c in market_data.crypto_markets(15):
        sym = c["symbol"].upper()
        tickers.setdefault(sym, {"symbol": sym, "kind": "crypto", "name": c.get("name"), "owned": False})
    for sym, name, _cg, _y in universe.COINS:  # always-searchable coins (e.g. NIGHT), even offline
        t = tickers.setdefault(sym, {"symbol": sym, "kind": "crypto", "name": name, "owned": False})
        if t["kind"] == "crypto":
            t["name"] = t.get("name") or name
    for sym in _load_list(OPTIONS_FILE, DEFAULT_OPTIONS) + _load_list(STOCKS_FILE, DEFAULT_STOCKS):
        tickers.setdefault(sym, {"symbol": sym, "kind": "stock", "name": None, "owned": False})
    labels = sorted({h.get("label") for h in hs if h.get("label")})
    return {"tickers": list(tickers.values()), "accounts": labels + [a["name"] for a in db.list_accounts()]}


def _recorded_days() -> list[dict]:
    """The recorded days, with today as it is right now. The saved one can be an hour old, and these pages
    should end on the same net worth Home shows."""
    vh, snaps = valued_holdings(), db.list_snapshots()
    if not snaps or (vh["holdings"] and not vh["value"]):  # no prices at all would look like losing everything
        return snaps
    today = db.utcnow()[:10]
    return [s for s in snaps if s["date"] < today] + [{"date": today, **db.networth_breakdown(vh["value"])}]


# ── Monthly report ────────────────────────────────────────

@app.get("/api/recap/month")
def get_month_recap(month: str | None = None):
    """One month on one page: net worth start→end, best/worst day, movers, money in, spending."""
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc)
    if month:
        try:
            start = datetime.strptime(month + "-01", "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except ValueError:
            raise HTTPException(400, "month=YYYY-MM")
    else:
        start = now.replace(day=1, hour=0, minute=0, second=0, microsecond=0)
    nxt = (start.replace(day=28) + __import__("datetime").timedelta(days=4)).replace(day=1)
    t0, t1 = start.timestamp(), min(nxt.timestamp(), now.timestamp())
    if t0 > now.timestamp():
        raise HTTPException(400, "That month hasn't started yet")

    pts = [(p["t"], p["p"]) for p in get_networth_chart("1Y")["points"]]
    worth = yearly.month_worth(_recorded_days(), pts, t0, t1)
    nw_start, nw_end = worth["start"], worth["end"]

    days = [(tt, p) for tt, p in pts if t0 <= tt <= t1]
    diffs = [(days[i][0], days[i][1] - days[i - 1][1]) for i in range(1, len(days))]
    best_day = max(diffs, key=lambda d: d[1]) if diffs else None
    worst_day = min(diffs, key=lambda d: d[1]) if diffs else None

    hs = valued_holdings()["holdings"]
    live = [h for h in hs if h["kind"] in ("crypto", "stock") and h.get("value")]
    ctxs = [contextvars.copy_context() for _ in live]
    with ThreadPoolExecutor(max_workers=8) as pool:
        series = list(pool.map(lambda p: p[0].run(charts.series, p[1]["kind"], p[1]["symbol"], "1Y"), zip(ctxs, live)))
    movers: dict[str, dict] = {}
    for h, s in zip(live, series):
        a = [p for tt, p in s if tt <= t0] or [p for _, p in s[:1]]
        b = [p for tt, p in s if tt <= t1]
        if not a or not b or not a[-1]:
            continue
        ps, pe = a[-1], b[-1]
        m = movers.setdefault(h["symbol"], {"symbol": h["symbol"], "pct": round((pe / ps - 1) * 100, 2), "usd": 0.0})
        m["usd"] = round(m["usd"] + h["qty"] * h.get("multiplier", 1) * (pe - ps), 2)
    ranked = sorted(movers.values(), key=lambda m: m["usd"], reverse=True)

    plan = get_contributions()
    budget = db.budget_summary(start.strftime("%Y-%m"))
    return {
        "month": start.strftime("%Y-%m"), "label": start.strftime("%B %Y"), "complete": nxt <= now,
        "nw_start": round(nw_start, 2) if nw_start is not None else None,
        "nw_end": round(nw_end, 2) if nw_end is not None else None,
        "change": round(nw_end - nw_start, 2) if nw_start is not None and nw_end is not None else None,
        "change_pct": round((nw_end / nw_start - 1) * 100, 2) if nw_start and nw_end is not None else None,
        "estimated": worth["estimated"], "since": worth["since"],
        "best_day": {"t": int(best_day[0]), "usd": round(best_day[1], 2)} if best_day else None,
        "worst_day": {"t": int(worst_day[0]), "usd": round(worst_day[1], 2)} if worst_day else None,
        "top": ranked[:3], "bottom": [m for m in ranked[::-1][:3] if m["usd"] < 0],
        "planned_in": round(plan["monthly_you"] + plan["monthly_match"], 2),
        "match_in": round(plan["monthly_match"], 2),
        "spent": budget["expenses"] or None, "earned": budget["income"] or None,
        "series": [{"t": int(tt), "p": round(p, 2)} for tt, p in worth["series"]],
    }


@app.get("/api/recap/year")
def get_year_recap(year: int | None = None):
    """The year in a few facts. In January "the year" is still the one that just ended."""
    from datetime import datetime, timedelta, timezone
    now = datetime.now(timezone.utc)
    year = year or (now - timedelta(days=31)).year
    if not 2000 <= year <= now.year:
        raise HTTPException(400, "That year hasn't started yet")
    live = {h["symbol"]: h["kind"] for h in valued_holdings()["holdings"] if h["kind"] in ("crypto", "stock") and h.get("value")}
    ctxs = [contextvars.copy_context() for _ in live]
    with ThreadPoolExecutor(max_workers=8) as pool:
        got = list(pool.map(lambda p: p[0].run(charts.series, p[1][1], p[1][0], "1Y"), zip(ctxs, live.items())))
    line = [(p["t"], p["p"]) for p in get_networth_chart("1Y")["points"]] if live else []
    return yearly.build(year, dict(zip(live, got)), line, now, _recorded_days())


@app.get("/")
def root():
    return {"service": "trading-terminal-api", "docs": "/docs"}


# ── Backup and export ─────────────────────────────────────

def _attach(name: str) -> dict:
    return {"Content-Disposition": f'attachment; filename="{name}"'}


@app.get("/api/export/json")
def export_json():
    body = json.dumps(backup.export_json(), indent=1, default=str)
    return Response(body, media_type="application/json",
                    headers=_attach(f"aero-fuse-{backup._today()}.json"))


@app.get("/api/export/transactions.csv")
def export_transactions_csv(month: str | None = None):
    try:
        body = backup.export_transactions_csv(month)
    except ValueError as e:
        raise HTTPException(400, str(e))
    name = f"aero-fuse-transactions-{month or backup._today()}.csv"
    return Response(body, media_type="text/csv", headers=_attach(name))


@app.get("/api/export/db")
def export_db():
    tmp = backup.temp_snapshot()
    return FileResponse(tmp, media_type="application/x-sqlite3",
                        filename=f"aero-fuse-{backup._today()}.db",
                        background=BackgroundTask(lambda: tmp.unlink(missing_ok=True)))


@app.get("/api/backups")
def backups_list():
    return backup.status()


@app.post("/api/backups/run")
def backups_run():
    try:
        return {"ok": True, "backup": backup.run_backup(), **backup.status()}
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"backup failed: {e}")
