# Signal bot — handoff

Branch: `claude/lucid-lamport-bvi37y` (pushed, no PR yet). Everything below is committed.

## What it is
You screenshot a RuFiO trade card from Discord → send it to a **separate Telegram bot**
(`SIGNAL_BOT_TOKEN`, not the backend's `TELEGRAM_BOT_TOKEN`) → Claude (`VISION_MODEL`,
set to `claude-haiku-5-5`) reads the numbers → risk checks + sizing → you tap **Confirm** →
it trades on **Toobit** perps → every change goes to Telegram and to Aero-Fuse's
**Signal bot** panel (trade cards + P&L-over-time chart).

## Files (`signal_bot/`)
| File | Does |
|---|---|
| `bot.py` | Telegram: photos/albums, Confirm/Apply/Close buttons, `/status /tp /be /sl /close /help`, plain-word shortcuts (`tp 50`, `be`, `sl 0.221`, `close`), buttons under each trade card (tap → confirm), 30 s watcher |
| `reader.py` | Regex for pasted text; Claude with a JSON schema for screenshots. Handles several screenshots of one card, swing targets, and the new **chart-style forum cards** (Add rows = DCAs, tags like "Stop at BE" = update) |
| `risk.py` | Checks (numbers in order, stop distance, entry drift, ≥35 % to TP1 = too late, duplicate coin, max trades) and sizing to `ACCOUNT_RISK_PCT` |
| `engine.py` | Trade state machine shared by paper, live and backtest: equal slices per TP, DCAs, trail (`off` / `breakeven` / `ladder` — **ladder is default**), manual take-profit, stop moves, `apply_fills` + `adopt_stop` for LIVE |
| `exchange.py` | Toobit via ccxt's **raw** futures endpoints: sizes in contracts (`contractMultiplier`), stop = `type=STOP` + `stopPrice` (ccxt's unified create_order gets this wrong), reads userTrades / positions / stop orders |
| `live.py` | LIVE sync each check: real fills (bot's and yours in the Toobit app), real position, real stop. Adopts a stop you moved, re-places a deleted one, closes when flat, fees off $ P&L |
| `backtest.py` | Toobit candles (Binance is geo-blocked from US servers); market entry 2 min after the post with the same checks as the bot |
| `store.py` / `journal.py` | `state.json` + `trades.csv`; POST `/api/bot/ingest` (header `X-Bot-Secret` = `WEBHOOK_SECRET`) |
| `tests/` | 46 tests; `test_live_sync.py` runs LIVE against a fake Toobit (needs ccxt installed, else skipped) |

Backend: `bot_trades` table + `/api/bot/ingest`, `/api/bot/trades`, `/api/bot/stats`
(`backend/db.py`, `backend/main.py`, `backend/tests/test_bot_trades.py`).
Frontend: `frontend/components/SignalBot.tsx` (section `sec-signalbot` on the home page).
Deploy: `./deploy.sh` builds `signal_bot/.venv` and restarts the `signal-bot` systemd service if enabled.

## Status
- Mode: **PAPER**. Not yet run on the VPS with real keys (Carter was setting up the
  Telegram bot + Toobit API key — withdrawals OFF — in `signal_bot/.env`).
- LIVE order code is tested only against a fake Toobit. Before LIVE: one tiny trade
  (`MAX_POSITION_USDT=20`) and check in the Toobit app that the stop is a conditional
  (TP/SL) order, one TP limit per target, `be` replaces the stop, a partial close in the app
  shows up in `/status`.
- Reading of the chart-style cards is prompt-only, not yet tried on a real screenshot (no API
  key in the cloud session). First real read = first card sent to the bot.

## Findings from replaying Carter's 6 cards (Toobit data)
- 4 of 6 came out about the same as the cards. Ladder trail +0.16R total vs breakeven −0.22R
  vs off −1.42R (small sample) → ladder made default.
- BTC swing short: TP1 never hit, both DCAs filled, stopped −1R. The channel probably exited
  earlier → forward close cards to the bot.
- ONDO and ETH fired during a 1-minute flash crash; confirming a minute late changes the result.

## Open threads / ideas (not started)
1. **Automation without screenshots.** Channel is now a Discord **forum** (one post per trade,
   ID like `RuFiO-0141`, status as tags). Notifications carry only the title, numbers are in the
   chart image. iPhone can't read other apps' notifications. Options discussed:
   - Ask RuFiO for a Telegram mirror / webhook (clean, instant) — recommended first.
   - iPhone Back Tap shortcut: screenshot → POST to a new endpoint on the VPS → bot replies
     with the Confirm card (needs a small HTTP upload endpoint + shared secret).
   - Windows PC program: read Discord's toast notification, open the post, screenshot the
     window, send to the bot. Possible but fragile, PC must stay on, and clicking Discord for
     the user is a grey area with Discord's rules. Self-bots / scraping via the user's account
     were ruled out (ban risk).
   Carter was asked which to do; no answer yet.
2. Match updates by card ID (`RuFiO-0141`) instead of coin only.
3. Sizing shows 1x leverage on small positions (`risk.size_position`): fine, but worth a look.

## Run locally
```
cd signal_bot && python -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m pytest -q tests
cp .env.example .env   # SIGNAL_BOT_TOKEN, ALLOWED_USER_ID, ANTHROPIC_API_KEY, TOOBIT_*, MODE=PAPER
.venv/bin/python bot.py
```
