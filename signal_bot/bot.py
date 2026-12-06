"""Telegram bot: send a signal screenshot (or paste its text), confirm, and it trades.

  photo / text  - new trade → size + Confirm button; update → Apply button; close → Close button
  /status       - mode, balance, open trades with live P&L
  /close ONDO   - close a trade now
  /help

Every 30 s it walks open trades through the latest 1-minute candles: entry and DCA
fills, each target (closing 1/N), the stop trailing behind, and stop-outs. Each change
is sent to you and to Aero-Fuse.
"""
from __future__ import annotations

import logging
import time

from telegram import InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import (Application, CallbackQueryHandler, CommandHandler, ContextTypes,
                          MessageHandler, filters)

import config
import engine
import journal
import risk
from exchange import Exchange
from reader import Signal, read_signal
from store import Store, log_csv

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(name)s %(message)s")
log = logging.getLogger("bot")

ex = Exchange()
store = Store()
pending: dict[int, tuple[str, Signal, dict | None]] = {}  # message id -> (action, signal, plan)
albums: dict[str, dict] = {}         # Telegram album id -> screenshots arriving together
partial: dict = {}                   # the last screenshot that showed only part of a card
PARTIAL_SECONDS = 180
last_seen: dict[str, int] = {}                             # trade id -> last candle ms


def allowed(update: Update) -> bool:
    return bool(update.effective_user) and update.effective_user.id == config.ALLOWED_USER_ID


def buttons(yes: str, data: str) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup([[InlineKeyboardButton(f"✅ {yes}", callback_data=data),
                                  InlineKeyboardButton("❌ Skip", callback_data="no")]])


def record(t: engine.Trade, action: str, mark: float | None = None):
    store.put(t)
    log_csv(t, action)
    journal.push(t, mark)


def trade_card(t: engine.Trade, mark: float | None = None) -> str:
    s = t.summary(mark)
    head = f"{'🟢' if t.direction == 'long' else '🔴'} {t.symbol} {t.direction.upper()} · {t.status.upper()} [{t.mode}]"
    lines = [head, f"Avg entry {engine.fmt(s['avg_entry'] or t.entries[0].price)} · stop {engine.fmt(t.stop)}"
             + (f" (from {engine.fmt(t.initial_stop)})" if t.stop != t.initial_stop else "")]
    for x in t.targets:
        lines.append(f"{'✅' if x.hit else '▫️'} {x.label} {engine.fmt(x.price)}")
    lines.append(f"P&L {s['move_pct']:+.2f}% move · {s['margin_pct']:+.1f}% on margin at {t.leverage:g}x · "
                 f"{s['r_multiple']:+.2f}R")
    return "\n".join(lines)


# ── incoming signals ──────────────────────────────────────

async def on_photo(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    photo = await update.message.photo[-1].get_file()
    img = bytes(await photo.download_as_bytearray())
    gid = update.message.media_group_id
    if gid:  # several screenshots sent together: read them as one card
        a = albums.setdefault(gid, {"update": update, "imgs": [], "caption": None})
        a["imgs"].append((update.message.message_id, img))
        a["caption"] = a["caption"] or update.message.caption
        if len(a["imgs"]) == 1:
            ctx.job_queue.run_once(finish_album, 2.0, data=gid)
        return
    await read_and_handle(update, [img], update.message.caption)


async def finish_album(ctx: ContextTypes.DEFAULT_TYPE):
    a = albums.pop(ctx.job.data, None)
    if a:
        await read_and_handle(a["update"], [img for _, img in sorted(a["imgs"])], a["caption"])


async def read_and_handle(update: Update, imgs: list[bytes], caption: str | None):
    # A screenshot that arrives soon after one that showed only part of a card is read
    # together with it, so the card can be sent in two goes.
    prev = partial.pop("imgs", None) if time.time() - partial.get("at", 0) < PARTIAL_SECONDS else None
    if prev:
        imgs = prev + imgs
    await update.message.reply_text("Reading…" if len(imgs) == 1 else f"Reading {len(imgs)} screenshots as one card…")
    sig = read_signal(imgs=imgs, text=caption)
    if not sig.complete and sig.kind in ("new", "update"):
        partial.update(imgs=imgs, at=time.time())
        await update.message.reply_text(
            f"I can only see part of this card{': ' + sig.notes if sig.notes else ''}.\n\n"
            "Send a screenshot of the rest within 3 minutes and I'll read them together "
            "(or send both screenshots at once next time).")
        return
    await handle(update, sig)


async def on_text(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    await handle(update, read_signal(text=update.message.text))


async def handle(update: Update, sig: Signal):
    if sig.kind == "unclear" or not sig.symbol:
        await update.message.reply_text(f"Couldn't read a trade from that.\n\n{sig.summary()}")
        return

    if sig.kind in ("update", "close"):
        t = store.find(sig.symbol)
        if not t:
            await update.message.reply_text(f"{sig.summary()}\n\nNo open {sig.symbol} trade to apply this to.")
            return
        if sig.kind == "close":
            msg = await update.message.reply_text(f"{sig.summary()}\n\nClose {sig.symbol} now?",
                                                  reply_markup=buttons("Close it", "close"))
        else:
            msg = await update.message.reply_text(f"{sig.summary()}\n\nApply to the open {sig.symbol} trade?",
                                                  reply_markup=buttons("Apply", "update"))
        pending[msg.message_id] = (sig.kind, sig, None)
        return

    price = ex.price(sig.symbol)
    problems = risk.validate(sig, price, {t.symbol for t in store.active()})
    if problems:
        await update.message.reply_text(f"{sig.summary()}\nLive price {price:g}\n\n⚠️ Not trading:\n- "
                                        + "\n- ".join(problems))
        return
    plan = risk.size_position(sig, ex.balance(store.realized()), price)
    dca_note = (f"\nDCAs {', '.join(f'{d:g}' for d in plan['dcas'])} · split {plan['weights']}"
                if plan["dcas"] else "\nDCAs ignored (DCA_WEIGHTS=1)" if sig.dcas else "")
    if plan["dropped_dcas"]:
        dca_note += (f"\n⚠️ Skipping DCA {', '.join(f'{d:g}' for d in plan['dropped_dcas'])}: "
                     "not between the fill price and the stop")
    if sig.swing_targets:
        dca_note += (f"\nSwing {', '.join(f'{x:g}' for x in sig.swing_targets)}: "
                     + ("runner slice kept for it" if config.SWING_RUNNER else "not traded (SWING_RUNNER off)"))
    text = (f"[{config.MODE}] {sig.summary()}\nLive price {price:g}\n\n"
            f"Size ${plan['notional_usdt']} at {plan['leverage']}x (margin ${plan['margin_usdt']}){dca_note}\n"
            f"Risk if stopped ${plan['risk_usdt']} ({plan['risk_pct_price']}% move)\n"
            f"R:R 1:{plan['rr_first']} → 1:{plan['rr_last']} · {len(sig.targets)} targets, "
            f"1/{len(sig.targets) + (1 if config.SWING_RUNNER and sig.swing_targets else 0)} each\n"
            f"Stop trail: {config.TRAIL}")
    msg = await update.message.reply_text(text, reply_markup=buttons("Confirm", "open"))
    pending[msg.message_id] = ("open", sig, plan)


async def on_button(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    q = update.callback_query
    await q.answer()
    if not allowed(update):
        return
    item = pending.pop(q.message.message_id, None)
    if not item:
        await q.edit_message_text(q.message.text + "\n\n(expired)")
        return
    action, sig, plan = item
    try:
        if q.data == "no":
            result = "Skipped."
        elif action == "open":
            result = open_trade(sig, plan)
        elif action == "update":
            result = update_trade(sig)
        elif action == "close":
            result = close_trade(sig.symbol)
        else:
            result = "Unknown action."
    except Exception as e:  # report, don't crash the bot
        log.exception("button")
        result = f"❌ Error: {e}"
    await q.edit_message_text(q.message.text + f"\n\n{result}")


def open_trade(sig: Signal, plan: dict) -> str:
    price = ex.price(sig.symbol)  # time passed since the screenshot: check again
    problems = risk.validate(sig, price, {t.symbol for t in store.active()})
    if problems:
        return "⚠️ Price moved, not trading:\n- " + "\n- ".join(problems)
    t = engine.build_trade(sig.symbol, sig.direction, price, sig.stop, sig.targets,
                           dcas=plan["dcas"], weights=plan["weights"],
                           swing=sig.swing_targets, runner=config.SWING_RUNNER,
                           notional_usdt=plan["notional_usdt"], leverage=plan["leverage"],
                           mode=config.MODE, trail=config.TRAIL, timeframe=sig.timeframe,
                           setup=sig.setup, confluence=sig.confluence,
                           notes=f"signal entry {sig.entry:g}")
    t.initial_stop = sig.stop
    result = ex.open(t)
    engine.fill_entry(t, t.entries[0].fill_price or price)
    last_seen[t.id] = (int(time.time() * 1000) // 60_000 + 1) * 60_000  # from the next full minute
    record(t, "open", price)
    return f"{result}\n\n{trade_card(t, price)}"


def update_trade(sig: Signal) -> str:
    t = store.find(sig.symbol)
    if not t:
        return f"No open {sig.symbol} trade."
    changes = engine.apply_update(t, stop=sig.stop, targets=sig.targets or None,
                                  cancel_dcas=sig.dcas_cancelled)
    if not changes:
        return "Nothing to change — the trade already matches."
    if sig.dcas_cancelled:
        ex.cancel_dcas(t)
    ex.place_exits(t)
    record(t, "update")
    return "Applied: " + "; ".join(changes)


def close_trade(symbol: str) -> str:
    t = store.find(symbol)
    if not t:
        return f"No open {symbol.upper()} trade."
    price = ex.price(t.symbol)
    result = ex.close(t)
    msg = engine.close_manual(t, price)
    record(t, "close")
    return f"{result}\n{msg}"


# ── watcher ───────────────────────────────────────────────

async def watch(ctx: ContextTypes.DEFAULT_TYPE):
    for t in store.active():
        try:
            since = last_seen.get(t.id) or int(time.time() * 1000) - 5 * 60_000
            candles = ex.candles_since(t.symbol, since)
            events: list[str] = []
            dcas_before = sum(d.filled for d in t.entries)
            stop_before, hits_before = t.stop, sum(x.hit for x in t.targets)
            for ts, _o, h, low, _c, _v in candles:
                if ts < since:
                    continue
                iso = engine.dt.datetime.fromtimestamp(ts / 1000, engine.dt.timezone.utc).strftime(
                    "%Y-%m-%dT%H:%M:%SZ")
                events += engine.on_candle(t, h, low, iso)
                if t.status == "closed":
                    break
            if candles:
                last_seen[t.id] = candles[-1][0]  # the last candle is still forming: re-read it next time

            if not ex.paper and t.status == "open" and ex.position_size(t) <= 0:
                events.append(engine.close_manual(t, ex.price(t.symbol), reason="exchange"))

            if not events:
                continue
            if not ex.paper and t.status == "open":
                hits = sum(x.hit for x in t.targets)
                if hits and not hits_before:
                    ex.cancel_dcas(t)
                if t.stop != stop_before or sum(d.filled for d in t.entries) != dcas_before:
                    ex.place_exits(t)
            mark = candles[-1][4] if candles else None
            record(t, "event", mark if t.status == "open" else None)
            await ctx.bot.send_message(config.ALLOWED_USER_ID, "\n".join(events) + "\n\n" + trade_card(t, mark))
        except Exception as e:
            log.warning("watch %s: %s", t.symbol, e)


# ── commands ──────────────────────────────────────────────

async def status(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    lines = [f"Mode {config.MODE} · balance {ex.balance(store.realized()):.2f} USDT"]
    for t in store.active():
        lines.append("\n" + trade_card(t, ex.price(t.symbol)))
    if len(lines) == 1:
        lines.append("No open trades.")
    await update.message.reply_text("\n".join(lines))


async def close_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if allowed(update):
        if not ctx.args:
            await update.message.reply_text("Which coin? e.g. /close ONDO")
            return
        await update.message.reply_text(close_trade(ctx.args[0]))


async def help_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if allowed(update):
        await update.message.reply_text(__doc__)


def main():
    if not config.TELEGRAM_TOKEN or not config.ALLOWED_USER_ID:
        raise SystemExit("Set SIGNAL_BOT_TOKEN and ALLOWED_USER_ID in signal_bot/.env")
    app = Application.builder().token(config.TELEGRAM_TOKEN).build()
    app.add_handler(MessageHandler(filters.PHOTO, on_photo))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, on_text))
    app.add_handler(CallbackQueryHandler(on_button))
    app.add_handler(CommandHandler("status", status))
    app.add_handler(CommandHandler("close", close_cmd))
    app.add_handler(CommandHandler(["help", "start"], help_cmd))
    app.job_queue.run_repeating(watch, interval=config.WATCH_SECONDS, first=5)
    log.info("signal bot running in %s mode", config.MODE)
    app.run_polling()


if __name__ == "__main__":
    main()
