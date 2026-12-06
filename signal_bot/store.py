"""Open and recent trades, kept in a JSON file so a restart picks up where it left off."""
from __future__ import annotations

import csv
import json
import os
from pathlib import Path

import config
from engine import Trade, trade_from_dict, trade_to_dict


class Store:
    def __init__(self, path: str = config.STATE_FILE):
        self.path = Path(path)
        self.trades: dict[str, Trade] = {}
        if self.path.exists():
            data = json.loads(self.path.read_text() or "{}")
            self.trades = {d["id"]: trade_from_dict(d) for d in data.get("trades", [])}

    def save(self):
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"trades": [trade_to_dict(t) for t in self.trades.values()]}, indent=1))
        os.replace(tmp, self.path)

    def put(self, t: Trade):
        self.trades[t.id] = t
        self.save()

    def active(self) -> list[Trade]:
        return [t for t in self.trades.values() if t.status in ("pending", "open")]

    def find(self, symbol: str) -> Trade | None:
        return next((t for t in self.active() if t.symbol == symbol.upper()), None)

    def realized(self) -> float:
        return sum(t.realized_usdt for t in self.trades.values())


def log_csv(t: Trade, action: str, path: str = config.TRADE_LOG):
    """Flat log for spreadsheets: one row per open / update / close."""
    s = t.summary()
    new = not os.path.exists(path)
    with open(path, "a", newline="") as f:
        w = csv.writer(f)
        if new:
            w.writerow(["time", "mode", "action", "id", "symbol", "direction", "avg_entry", "stop",
                        "targets", "targets_hit", "leverage", "exit", "move_pct", "margin_pct", "r", "pnl_usdt"])
        w.writerow([t.updated_at, t.mode, action, t.id, t.symbol, t.direction, s["avg_entry"], t.stop,
                    "|".join(f"{x.price:g}" for x in t.targets), s["targets_hit"], t.leverage,
                    t.exit_price, s["move_pct"], s["margin_pct"], s["r_multiple"], s["pnl_usdt"]])
