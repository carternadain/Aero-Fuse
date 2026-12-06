"""Backtest signals against real Toobit price history (1-minute where Toobit has it), managed the same way the bot
manages them (engine.py): equal slices at each target, DCAs, trailing stop, updates.

Usage:
  python backtest.py signals.csv
  python backtest.py signals.csv --delay 3          # you confirm 3 minutes after the post (default 2)
  python backtest.py signals.csv --trail ladder     # off | breakeven | ladder
  python backtest.py signals.csv --dca 1,1,1        # split across entry, DCA1, DCA2
  python backtest.py signals.csv --follow           # also apply the channel's updates and manual closes

signals.csv columns (times in --tz, default America/Phoenix). Leave unused columns blank:
  time,symbol,direction,entry,stop,tp1,tp2,tp3,tp4,tp5,dca1,dca2,dca3,sw1,sw2,leverage,
  updated_stop,update_time,closed_price,close_time
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
from zoneinfo import ZoneInfo

import engine
import risk
from reader import Signal


def num(v):
    return float(v) if v not in (None, "", "-") else None


def to_ms(s: str, tz) -> int | None:
    if not s:
        return None
    return int(dt.datetime.strptime(s.strip(), "%Y-%m-%d %H:%M").replace(tzinfo=tz).timestamp() * 1000)


class Candles:
    """Toobit perp candles (public, no key): the exchange the cards are charted on.
    Toobit serves about 3 days of 1-minute history; older stretches fall back to
    15-minute candles, where a candle touching both the stop and a target counts as the stop."""

    def __init__(self):
        import os
        import ccxt
        self.ex = ccxt.toobit({"enableRateLimit": True})
        if os.getenv("HTTPS_PROXY"):  # ccxt ignores proxy settings from the environment
            self.ex.https_proxy = os.environ["HTTPS_PROXY"]
            self.ex.verify = os.getenv("REQUESTS_CA_BUNDLE") or os.getenv("SSL_CERT_FILE") or True

    def _back(self, sym: str, tf: str, start: int, end: int) -> list[list]:
        rows: dict[int, list] = {}
        while end > start:
            batch = [r for r in self.ex.fetch_ohlcv(sym, tf, limit=1000, params={"endTime": end}) if r[0] < end]
            if not batch:
                break
            rows.update({r[0]: r for r in batch})
            end = batch[0][0]
        return [rows[k] for k in sorted(rows) if k >= start]

    def get(self, symbol: str, start_ms: int, hours: int) -> list[list]:
        sym = f"{symbol}/USDT:USDT"
        end = min(start_ms + hours * 3_600_000, self.ex.milliseconds())
        m1 = self._back(sym, "1m", start_ms, end)
        if m1 and m1[0][0] <= start_ms + 60_000:
            return m1
        cut = m1[0][0] if m1 else end
        return self._back(sym, "15m", start_ms - 900_000, cut) + m1


def iso(ms: int) -> str:
    return dt.datetime.fromtimestamp(ms / 1000, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def simulate(row: dict, candles: list[list], a, tz) -> engine.Trade | str | None:
    """Enter the way the bot does: at market when you confirm (`--delay` minutes after the
    post), after the same checks risk.validate runs. Returns the reason if it would skip."""
    t0 = to_ms(row["time"], tz) + a.delay * 60_000
    start = next((k for k, c in enumerate(candles) if c[0] + 60_000 > t0), None)
    if start is None:
        return None
    price = candles[start][1] if candles[start][0] >= t0 else candles[start][4]
    sig = Signal(kind="new", symbol=row["symbol"].upper(), direction=row["direction"].lower(),
                 entry=num(row["entry"]), stop=num(row["stop"]),
                 targets=[x for x in (num(row.get(f"tp{i}")) for i in range(1, 6)) if x],
                 dcas=[d for d in (num(row.get(f"dca{i}")) for i in (1, 2, 3)) if d],
                 swing_targets=[x for x in (num(row.get("sw1")), num(row.get("sw2"))) if x],
                 leverage=num(row.get("leverage")))
    problems = risk.validate(sig, price)
    if problems:
        return "; ".join(problems)
    ok, _ = risk.usable_dcas(sig, price)
    weights = a.dca[: 1 + len(ok)]
    t = engine.build_trade(sig.symbol, sig.direction, price, sig.stop, sig.targets,
                           dcas=ok[: len(weights) - 1], weights=weights, notional_usdt=1000.0,
                           leverage=sig.leverage or 1, trail=a.trail, swing=sig.swing_targets,
                           runner=a.runner, mode="BACKTEST")
    t.initial_stop = sig.stop
    engine.fill_entry(t, price, iso(candles[start][0]))
    upd_t, upd_stop = to_ms(row.get("update_time", ""), tz), num(row.get("updated_stop"))
    close_t, close_px = to_ms(row.get("close_time", ""), tz), num(row.get("closed_price"))

    for ts, _o, h, low, c, _v in candles[start + 1:]:
        if a.follow and upd_t and ts >= upd_t and upd_stop:
            engine.apply_update(t, stop=upd_stop, ts=iso(ts))
            upd_t = None
        if a.follow and close_t and ts >= close_t and t.status == "open":
            engine.close_manual(t, close_px or c, iso(ts))
            return t
        engine.on_candle(t, h, low, iso(ts))
        if t.status == "closed":
            return t
    return t


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("file")
    ap.add_argument("--delay", type=int, default=2, help="minutes after the post before you could act")
    ap.add_argument("--hours", type=int, default=48, help="how long to follow each trade")
    ap.add_argument("--trail", default="ladder", choices=engine.TRAIL_MODES)
    ap.add_argument("--dca", default="1", help="weights for entry,DCA1,DCA2 e.g. 1,1,1")
    ap.add_argument("--runner", action="store_true", help="keep one slice for the swing target(s)")
    ap.add_argument("--follow", action="store_true", help="apply the channel's stop updates and manual closes")
    ap.add_argument("--risk", type=float, default=1.0, help="%% of balance risked per trade")
    ap.add_argument("--balance", type=float, default=1000)
    ap.add_argument("--tz", default="America/Phoenix")
    a = ap.parse_args()
    a.dca = [float(x) for x in a.dca.split(",")]
    tz = ZoneInfo(a.tz)

    src = Candles()
    rows = list(csv.DictReader(open(a.file)))
    bal, taken = a.balance, []
    print(f"{'time':<16} {'coin':>6} {'dir':<5} {'result':<10} {'TPs':>4} {'move':>8} {'R':>7}")
    for row in rows:
        cs = src.get(row["symbol"].upper(), to_ms(row["time"], tz), a.hours)
        t = simulate(row, cs, a, tz) if cs else None
        if not isinstance(t, engine.Trade):
            print(f"{row['time']:<16} {row['symbol']:>6} {row['direction']:<5} "
                  f"{'no data' if not t else 'skipped — ' + t}")
            continue
        mark = cs[-1][4] if t.status == "open" else None
        r = t.r_multiple(mark)
        bal += bal * a.risk / 100 * r
        taken.append(r)
        result = t.exit_reason if t.status == "closed" else "still open"
        print(f"{row['time']:<16} {t.symbol:>6} {t.direction:<5} {result:<10} "
              f"{sum(x.hit for x in t.targets)}/{len(t.targets)} {t.move_pct(mark):+7.2f}% {r:+6.2f}R")

    print("\n--- Summary ---")
    print(f"Signals {len(rows)} · filled {len(taken)} · skipped {len(rows) - len(taken)}")
    if taken:
        wins = [r for r in taken if r > 0]
        print(f"Win rate {len(wins) / len(taken) * 100:.0f}% · total {sum(taken):+.2f}R · "
              f"avg {sum(taken) / len(taken):+.2f}R per trade")
        print(f"Balance ${a.balance:.0f} → ${bal:.2f} at {a.risk}% risk per trade")


if __name__ == "__main__":
    main()
