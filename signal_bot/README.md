# Signal Bot — Discord signal → Telegram → Toobit, reported to Aero-Fuse

Screenshot a signal card (or paste its text) into your own Telegram bot, check the plan it
replies with, tap **Confirm**, and it trades on Toobit. It manages the trade the way the
cards are scored and reports every change to the **Bot tab → Signal bot** panel in Aero-Fuse.

## What it does with a card like the ONDO one

| Card | Bot |
|---|---|
| Entry / Average Entry | Market entry at the live price, if it is still within `MAX_ENTRY_DRIFT_PCT` of the signal entry |
| DCA1, DCA2 | Resting limit orders, if `DCA_WEIGHTS` gives them a share (default: ignored) |
| Stop | Reduce-only stop on the exchange straight away |
| TP1…TP5 | One reduce-only take-profit per target, an equal slice each (5 targets = 1/5) |
| Swing Targets | A second ladder, also labelled TP1…TP5, overlapping the scalp one. Kept apart and ignored by default; `SWING_RUNNER=1` keeps one slice back for the swing targets beyond scalp TP5 (1/6 each + a runner) |
| ACTIVE card | Treated as a new trade. Skipped if price is already 35% of the way to TP1 (`MAX_TP1_PROGRESS`) |
| STOPPED OUT / IN PROFIT / AT BREAKEVEN | Same as CLOSED: closes whatever is still open |
| First target hit | Unfilled DCAs cancelled |
| "Current Stop … moved from" | Send the update card → **Apply** moves the stop. `TRAIL=ladder` (default) also moves it by itself: to entry after TP1, then to the previous target after each new one |
| CLOSED card | Send it → **Close it** closes what is left at market |
| Profit line | Same maths: price move weighted over the slices, × leverage for margin %, ÷ initial risk for R |

The ONDO card's own numbers are a unit test (`tests/test_engine.py`): avg 0.2169, TP1 + TP2
hit, rest closed at 0.2211 → **+2.02% move, +12.1% on margin at 6x**, risk 5.86%. Five more real cards (BTC x2, ZEC x2,
ETH) are in `tests/cards.py`, each checked against its own Profit line.

Cards that say *"equal parts at each target hit and at the exit"* score the trade as if it were
split into (targets hit + 1) parts. Nobody knows that split in advance, so no bot can trade it
exactly; with 5 targets the bot's result matches when 4 targets hit, or all 5 with `SWING_RUNNER=1`.

## Set up
1. `cd signal_bot && python -m venv .venv && .venv/bin/pip install -r requirements.txt`
2. Make a **new** bot with @BotFather. Don't reuse `TELEGRAM_BOT_TOKEN`: the Aero-Fuse backend
   already polls that one, and two programs polling one bot steal each other's messages.
3. `cp .env.example .env` and fill in `SIGNAL_BOT_TOKEN`, `ALLOWED_USER_ID` (from @userinfobot),
   `ANTHROPIC_API_KEY` (for screenshots), and the Toobit keys. Leave `MODE=PAPER`.
4. For the Bot tab: set `AERO_FUSE_URL` to the backend (`http://localhost:8000` on the same
   machine) and `WEBHOOK_SECRET` to the same value as the backend's `.env`. If Aero-Fuse is
   down the bot keeps trading; it only logs that the report failed.
5. `.venv/bin/python bot.py`, then send it a few old screenshots and check what it reads.

On the server, run it as a second systemd service next to the backend (same pattern as
RUNBOOK §7.6, `ExecStart=/path/to/signal_bot/.venv/bin/python bot.py`, `WorkingDirectory=…/signal_bot`).

## Before going live
1. **Backtest.** Fill `signals.csv` from `signals_template.csv` (times in Phoenix time), then
   - `python backtest.py signals.csv` — enters at market 2 minutes after the post, with the same checks as the bot (it skips a card when the price already ran)
   - `python backtest.py signals.csv --delay 5` — a slower reaction
   - `python backtest.py signals.csv --trail breakeven` / `--trail off` — compare stop handling
   - `python backtest.py signals.csv --dca 1,1,1` — with the DCAs
   - `python backtest.py signals.csv --follow` — also apply the channel's own stop moves and manual closes
2. **Paper trade** for a few days (`MODE=PAPER`: real prices, simulated fills). Watch the Bot tab.
3. **One tiny live trade** (`MODE=LIVE`, `MAX_POSITION_USDT=20`). In the Toobit app check:
   - the stop shows under **Stop / TP-SL orders** (a conditional order), not as a filled close
   - one take-profit limit per target under **Open orders**
   - `be` in Telegram moves that stop (a new one appears, the old one goes)
   - closing part in the app, then `/status`, shows the right size

## LIVE: Toobit is the source of truth
Every 30 s the bot reads Toobit itself: the fills (its own orders and yours), the position and
the stop order. So you can also manage a trade in the Toobit app:

| You do on Toobit | The bot |
|---|---|
| Close part | Books it at your real fill price; the targets ahead split what's left; stop resized |
| Close all | Marks the trade closed at your fill price |
| Move or replace the stop | Uses your stop from then on (the trail still tightens it after a target) |
| Delete the stop | Puts it back and tells you — use `/sl` to move a stop, not delete it |
| Add to the position | Books it as an add; the average entry and the stop size follow |

P&L comes from the real fills and is shown after Toobit's fees, so Aero-Fuse matches your
account. Don't run a separate trade of your own in a coin the bot is trading: on Toobit it is
the same position.

## Telegram
- photo or pasted card → read, checked, sized, **Confirm / Skip**
- **A card longer than the screen:** select both screenshots and send them together (top and
  bottom), or send the second within 3 minutes of the first. The bot won't trade a card it can
  only partly see: it asks for the rest instead.
- `/status` — mode, balance, and each open trade as a card with buttons
- **Managing a trade yourself** (each works as a command, a plain word, or a card button; card
  buttons ask once more before doing anything). Leave the coin out when only one trade is open.

  | Say | Does |
  |---|---|
  | `/tp ONDO` or `tp` | Take one target's slice now at market |
  | `/tp ONDO 50` or `tp 50` | Take 50% of what's open now |
  | `/be ONDO` or `be` | Stop to breakeven (your average entry) |
  | `/sl ONDO 0.2210` or `sl 0.2210` | Stop to a price, e.g. into profit |
  | `/sl ONDO tp1` | Stop to TP1's price |
  | `/close ONDO` or `close` | Close everything now |

  After a manual take-profit, the targets still ahead split what's left equally and unfilled
  DCAs are cancelled. A stop the price has already passed is refused. The auto-trail keeps
  running after you move the stop, but it only ever tightens it.
- Every 30 s it reads the last 1-minute candles: fills, targets, stop moves and stop-outs come
  to you as messages and go to Aero-Fuse.

## Safety checks (`risk.py`)
Won't trade without a stop; rejects numbers in the wrong order (stop/entry/targets),
price already 35% of the way to TP1,
a stop more than `MAX_STOP_PCT` away, price already past the entry by `MAX_ENTRY_DRIFT_PCT`
or past the stop / TP1, a second trade on the same coin, or more than `MAX_OPEN_TRADES`.
A DCA on the wrong side of the fill price is dropped (and you're told), not fatal.
Sizing: a stop-out loses `ACCOUNT_RISK_PCT` of balance even if every DCA filled, capped at
`MAX_POSITION_USDT`. Price is re-checked when you tap Confirm.

## Files
- `reader.py` — card text → regex reader (free); screenshots → Claude with a fixed JSON schema. Unreadable numbers stay empty, never guessed.
- `engine.py` — the trade state machine shared by the bot, paper mode and the backtest
- `risk.py` — checks and sizing · `exchange.py` — Toobit's futures API (via ccxt's raw endpoints) · `live.py` — the LIVE sync · `store.py` — `state.json` + `trades.csv`
- `journal.py` — posts each trade to `POST /api/bot/ingest` on the backend
- `bot.py` — Telegram · `backtest.py` — Toobit candles (free, no key)
- Tests: `python -m pytest tests`

## Still to verify
- The order format in `exchange.py` follows Toobit's API docs and the Toobit.Net client
  (stop = `type=STOP` + `stopPrice`, sizes in contracts) and is tested against a fake Toobit
  (`tests/test_live_sync.py`), not the real one yet — prove it on a tiny position.
- Changes are picked up at the next check (≤ 30 s): a fill between checks re-sizes the stop and
  take-profits then.
- Toobit keeps about 3 days of 1-minute candles; older signals use 15-minute candles, where a candle that touches both the stop and a target counts as the stop.
