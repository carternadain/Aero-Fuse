"""Telegram bot: send a signal screenshot (or paste its text), confirm, and it trades.

  photo / text  - new trade → size + Confirm button; update → Apply button; close → Close button
  /status       - mode, balance, open trades with live P&L (with buttons)
  /tp ONDO      - take one target's slice now · /tp ONDO 50 = half of what's open
  /be ONDO      - move the stop to breakeven (your average entry)
  /sl ONDO 0.2210 - move the stop to a price · /sl ONDO tp1 = to TP1's price
  /close ONDO   - close the whole trade now
  /help
The coin can be left out when only one trade is open, and the slash too: "be", "tp 50".

Every 30 s it checks open trades. PAPER walks them through the latest 1-minute candles.
LIVE reads Toobit itself: real fills (the bot's orders and anything you do in the Toobit
app), the real position and the real stop order, so P&L matches your account. Each change
is sent to you and to Aero-Fuse, the stop trailing behind as targets fill.
"""
from __future__ import annotations

import logging
import time

import re

from telegram import BotCommand, InlineKeyboardButton, InlineKeyboardMarkup, Update
from telegram.ext import (Application, CallbackQueryHandler, CommandHandler, ContextTypes,
                          MessageHandler, filters)

import config
import engine
import journal
import live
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
    if t.fees_usdt:
        lines.append(f"Fees {t.fees_usdt:.2f} USDT (taken off the $ P&L)")
    if t.closed_qty and t.status == "open":
        lines.append(f"Closed so far {t.closed_qty / t.filled_qty:.0%} · open {t.open_qty / t.filled_qty:.0%}")
    lines.append(f"P&L {s['move_pct']:+.2f}% move · {s['margin_pct']:+.1f}% on margin at {t.leverage:g}x · "
                 f"{s['r_multiple']:+.2f}R")
    return "\n".join(lines)


def slice_pct(t: engine.Trade) -> float:
    """One target's slice as a share of what is open now."""
    return engine.next_slice(t) / t.open_qty if t.open_qty else 0


def manage_buttons(t: engine.Trade) -> InlineKeyboardMarkup | None:
    """Buttons under a trade card: take a slice, tighten the stop, close."""
    if t.status != "open":
        return None
    avg = t.avg_entry or t.entries[0].price
    hit = [x for x in t.targets if x.hit and (x.price - t.stop) * t.sign > 1e-12]
    if (t.stop - avg) * t.sign < -1e-12:
        stop_btn = InlineKeyboardButton("🛡 Stop → breakeven", callback_data=f"m|be|{t.id}")
    elif hit:
        stop_btn = InlineKeyboardButton(f"🛡 Stop → {hit[-1].label}", callback_data=f"m|{hit[-1].label.lower()}|{t.id}")
    else:
        stop_btn = None
    row = [InlineKeyboardButton(f"💰 Take {slice_pct(t):.0%}", callback_data=f"m|tp|{t.id}")]
    if stop_btn:
        row.append(stop_btn)
    return InlineKeyboardMarkup([row, [InlineKeyboardButton(f"✖️ Close {t.symbol}", callback_data=f"m|close|{t.id}")]])


# ── managing an open trade by hand ────────────────────────

NOT_COINS = {"be", "breakeven", "entry"}


def pick(args: list[str]) -> tuple[engine.Trade | None, list[str], str]:
    """The trade a command is about: the coin named first, or the only open trade."""
    open_ = [t for t in store.active() if t.status == "open"]
    if args and args[0].isalpha() and args[0].lower() not in NOT_COINS:
        t = next((t for t in open_ if t.symbol == args[0].upper()), None)
        return t, args[1:], "" if t else f"No open {args[0].upper()} trade."
    if len(open_) == 1:
        return open_[0], args, ""
    if not open_:
        return None, args, "No open trades."
    return None, args, "Which coin? Open: " + ", ".join(t.symbol for t in open_)


def take_profit(t: engine.Trade, pct: float | None = None) -> str:
    """Close one target's slice (or `pct`% of what is open) at market."""
    if pct is not None and not 0 < pct <= 100:
        return "Give a percent between 1 and 100, e.g. /tp 50"
    qty = engine.next_slice(t) if pct is None else t.open_qty * pct / 100
    if qty >= t.open_qty - 1e-12:
        return close_trade(t.symbol)
    price = ex.price(t.symbol)
    result = ex.reduce(t, qty)
    ex.cancel_dcas(t)
    if ex.paper:
        msg = engine.take_profit(t, price, qty)
    else:  # book what really filled
        engine._cancel_unfilled_dcas(t, None)
        msg = "\n".join(live.sync(ex, t, settle=True)) or "Sent — the fill will show at the next check."
    record(t, "take profit", price)
    return f"{result}\n{msg}\n\n{trade_card(t, price)}"


def stop_price(t: engine.Trade, what: str) -> tuple[float | None, str]:
    """'be' → average entry, 'tp2' → TP2's price, or a number."""
    w = what.lower()
    if w in NOT_COINS:
        return t.avg_entry, "breakeven"
    m = re.fullmatch(r"(tp|sw)(\d+)", w)
    if m:
        x = next((x for x in t.targets if x.label.lower() == w), None)
        return (x.price, x.label) if x else (None, f"This trade has no {w.upper()}")
    try:
        return float(w.replace(",", "")), ""
    except ValueError:
        return None, f"Couldn't read a price from '{what}'"


def set_stop(t: engine.Trade, what: str) -> str:
    stop, why = stop_price(t, what)
    if stop is None:
        return why
    price = ex.price(t.symbol)
    problem = engine.stop_problem(t, stop, price)
    if problem:
        return f"⚠️ {problem}. Stop left at {engine.fmt(t.stop)}."
    if abs(stop - t.stop) < 1e-12:
        return f"The stop is already at {engine.fmt(stop)}."
    msg = engine.move_stop(t, stop, why)
    ex.place_exits(t)
    record(t, "move stop", price)
    return f"{msg}\n\n{trade_card(t, price)}"


async def reply(update: Update, text: str, t: engine.Trade | None = None):
    await update.effective_message.reply_text(text, reply_markup=manage_buttons(t) if t else None)


async def tp_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    t, rest, err = pick(ctx.args or [])
    if not t:
        return await reply(update, err)
    try:
        pct = float(rest[0].rstrip("%")) if rest else None
    except ValueError:
        return await reply(update, "Give a percent, e.g. /tp 50 — or nothing for one target's slice.")
    await reply(update, take_profit(t, pct), t)


async def be_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    t, _rest, err = pick(ctx.args or [])
    await reply(update, set_stop(t, "be") if t else err, t)


async def sl_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    t, rest, err = pick(ctx.args or [])
    if not t:
        return await reply(update, err)
    if not rest:
        return await reply(update, f"Stop is {engine.fmt(t.stop)}. Where to? e.g. /sl {t.symbol} "
                                   f"{engine.fmt(t.avg_entry)} · /sl {t.symbol} be · /sl {t.symbol} tp1", t)
    await reply(update, set_stop(t, rest[0]), t)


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


SHORTCUTS = {"tp": "tp", "be": "be", "sl": "sl", "stop": "sl", "close": "close"}


async def on_text(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    words = update.message.text.split()
    if words and len(words) <= 3 and words[0].lower().lstrip("/") in SHORTCUTS:
        ctx.args = words[1:]  # "be ondo", "tp 50", "sl 0.221" work like the commands
        cmd = SHORTCUTS[words[0].lower().lstrip("/")]
        return await {"tp": tp_cmd, "be": be_cmd, "sl": sl_cmd, "close": close_cmd}[cmd](update, ctx)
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
    if q.data[:2] in ("m|", "y|", "x|"):
        return await on_manage(q)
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
    t = store.find(sig.symbol) if action in ("open", "update") and q.data != "no" else None
    await q.edit_message_text(q.message.text + f"\n\n{result}", reply_markup=manage_buttons(t) if t else None)


async def on_manage(q):
    """Card buttons: the first tap asks to confirm, the second does it."""
    step, action, tid = q.data.split("|")
    t = store.trades.get(tid)
    if not t or t.status != "open":
        await q.edit_message_reply_markup(None)
        await q.message.reply_text("That trade is no longer open.")
        return
    if step == "x":
        await q.edit_message_reply_markup(manage_buttons(t))
        return
    if step == "m":
        if action == "tp":
            what = f"take {slice_pct(t):.0%} of {t.symbol} at market"
        elif action == "close":
            what = f"close all of {t.symbol} at market"
        else:
            stop, why = stop_price(t, action)
            what = f"move {t.symbol} stop to {engine.fmt(stop)} ({why})"
        await q.edit_message_reply_markup(InlineKeyboardMarkup([[
            InlineKeyboardButton(f"✅ Yes, {what}", callback_data=f"y|{action}|{tid}")],
            [InlineKeyboardButton("↩️ Cancel", callback_data=f"x|{action}|{tid}")]]))
        return
    try:
        if action == "tp":
            result = take_profit(t)
        elif action == "close":
            result = close_trade(t.symbol)
        else:
            result = set_stop(t, action)
    except Exception as e:  # report, don't crash the bot
        log.exception("manage")
        result = f"❌ Error: {e}"
    await q.edit_message_reply_markup(None)
    await q.message.reply_text(result, reply_markup=manage_buttons(t))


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
    if ex.paper:
        engine.fill_entry(t, price)
    else:  # the real fill price and size come from Toobit; the stop and TPs go on once it fills
        store.put(t)
        events = live.sync(ex, t, settle=True)
        if t.status == "pending":
            result += "\nThe fill hasn't shown yet: stop and targets go on at the next check."
        elif events:
            result += "\n" + events[0]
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
    if ex.paper:
        msg = engine.close_manual(t, price)
    else:
        msg = "\n".join(live.sync(ex, t, settle=True))
        if t.status == "open" and (ex.position(t) or 0) <= 0:
            msg += "\n" + engine.close_manual(t, price) + " (fill not reported yet: price estimated)"
        elif t.status == "open":
            msg += "\n⚠️ Still open on Toobit — check the app."
    record(t, "close")
    return f"{result}\n{msg}"


# ── watcher ───────────────────────────────────────────────

async def watch(ctx: ContextTypes.DEFAULT_TYPE):
    for t in store.active():
        if not ex.paper:
            try:
                events = live.sync(ex, t)
                if events:
                    mark = ex.price(t.symbol) if t.status == "open" else None
                    record(t, "event", mark)
                    await ctx.bot.send_message(config.ALLOWED_USER_ID, "\n".join(events) + "\n\n" + trade_card(t, mark),
                                               reply_markup=manage_buttons(t))
                elif t.status == "open":
                    store.put(t)  # keep the seen-fill list
            except Exception as e:
                log.warning("sync %s: %s", t.symbol, e)
            continue
        try:
            since = last_seen.get(t.id) or int(time.time() * 1000) - 5 * 60_000
            candles = ex.candles_since(t.symbol, since)
            events: list[str] = []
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

            if not events:
                continue
            mark = candles[-1][4] if candles else None
            record(t, "event", mark if t.status == "open" else None)
            await ctx.bot.send_message(config.ALLOWED_USER_ID, "\n".join(events) + "\n\n" + trade_card(t, mark),
                                       reply_markup=manage_buttons(t))
        except Exception as e:
            log.warning("watch %s: %s", t.symbol, e)


# ── commands ──────────────────────────────────────────────

async def status(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if not allowed(update):
        return
    trades = store.active()
    await update.message.reply_text(f"Mode {config.MODE} · balance {ex.balance(store.realized()):.2f} USDT"
                                    + ("" if trades else "\nNo open trades."))
    for t in trades:  # one message each, so each card has its own buttons
        await reply(update, trade_card(t, ex.price(t.symbol)), t)


async def close_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if allowed(update):
        t, _rest, err = pick(ctx.args or [])
        await reply(update, close_trade(t.symbol) if t else err)


async def help_cmd(update: Update, ctx: ContextTypes.DEFAULT_TYPE):
    if allowed(update):
        await update.message.reply_text(__doc__)


def main():
    if not config.TELEGRAM_TOKEN or not config.ALLOWED_USER_ID:
        raise SystemExit("Set SIGNAL_BOT_TOKEN and ALLOWED_USER_ID in signal_bot/.env")
    async def menu(app: Application):  # the commands Telegram lists when you type /
        await app.bot.set_my_commands([
            BotCommand("status", "Open trades with buttons"),
            BotCommand("tp", "Take profit now: /tp ONDO or /tp ONDO 50"),
            BotCommand("be", "Stop to breakeven: /be ONDO"),
            BotCommand("sl", "Move stop: /sl ONDO 0.221 or /sl ONDO tp1"),
            BotCommand("close", "Close a trade: /close ONDO"),
            BotCommand("help", "How to use the bot"),
        ])

    app = Application.builder().token(config.TELEGRAM_TOKEN).post_init(menu).build()
    app.add_handler(MessageHandler(filters.PHOTO, on_photo))
    app.add_handler(MessageHandler(filters.TEXT & ~filters.COMMAND, on_text))
    app.add_handler(CallbackQueryHandler(on_button))
    app.add_handler(CommandHandler("status", status))
    app.add_handler(CommandHandler("close", close_cmd))
    app.add_handler(CommandHandler("tp", tp_cmd))
    app.add_handler(CommandHandler("be", be_cmd))
    app.add_handler(CommandHandler("sl", sl_cmd))
    app.add_handler(CommandHandler(["help", "start"], help_cmd))
    app.job_queue.run_repeating(watch, interval=config.WATCH_SECONDS, first=5)
    log.info("signal bot running in %s mode", config.MODE)
    app.run_polling()


if __name__ == "__main__":
    main()
