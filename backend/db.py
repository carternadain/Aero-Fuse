"""SQLite persistence layer for the trading terminal.

Structured so the future Toobit bot can write trades/signals through the same
API the frontend uses — nothing here assumes a human is on the other end.
"""

import json
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path

import demo

DB_PATH = Path(__file__).parent / "terminal.db"
DEMO_DB_PATH = Path(__file__).parent / "demo.db"


def path() -> Path:
    """The database for this request: demo.db for a demo session, else the real one."""
    return DEMO_DB_PATH if demo.on() else DB_PATH


def utcnow() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


@contextmanager
def conn():
    c = sqlite3.connect(path())
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys = ON")
    try:
        yield c
        c.commit()
    finally:
        c.close()


def init_db():
    with conn() as c:
        c.executescript(
            """
            CREATE TABLE IF NOT EXISTS trades (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset TEXT NOT NULL,
                direction TEXT NOT NULL CHECK (direction IN ('long','short')),
                entry REAL NOT NULL,
                sl REAL NOT NULL,
                tp1 REAL,
                tp2 REAL,
                tp3 REAL,
                risk_pct REAL DEFAULT 1.0,
                signal_source TEXT DEFAULT 'manual',   -- neurowave | kryptonite | both | manual
                liquidity_sweep INTEGER DEFAULT 0,
                htf_aligned INTEGER DEFAULT 0,
                status TEXT DEFAULT 'open',            -- open | partial | closed
                outcome TEXT,                          -- win | loss | breakeven
                exit_price REAL,
                pnl_pct REAL,
                rr REAL,
                notes TEXT DEFAULT '',
                opened_at TEXT NOT NULL,
                closed_at TEXT
            );

            CREATE TABLE IF NOT EXISTS partials (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                trade_id INTEGER NOT NULL REFERENCES trades(id) ON DELETE CASCADE,
                pct REAL NOT NULL,                     -- % of position closed (e.g. 50)
                price REAL NOT NULL,
                level TEXT DEFAULT '',                 -- TP1 / TP2 / TP3 / manual
                closed_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS signals (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                ts TEXT NOT NULL,
                asset TEXT NOT NULL,
                indicator TEXT NOT NULL,               -- neurowave | kryptonite
                conviction TEXT DEFAULT 'unknown',     -- high | low
                direction TEXT NOT NULL,               -- buy | sell
                timeframe TEXT DEFAULT '',
                price REAL,
                taken INTEGER DEFAULT 0,
                skip_reason TEXT DEFAULT '',
                trade_id INTEGER REFERENCES trades(id) ON DELETE SET NULL,
                outcome TEXT DEFAULT '',               -- win | loss | '' (if taken)
                raw TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS levels (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset TEXT NOT NULL,
                price REAL NOT NULL,
                label TEXT DEFAULT '',
                kind TEXT DEFAULT 'liquidity',         -- liquidity | support | resistance | fib
                active INTEGER DEFAULT 1,
                created_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS accounts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                category TEXT DEFAULT 'cash',      -- cash | brokerage | crypto | retirement | real_estate | vehicle | other | credit_card | loan | mortgage
                kind TEXT DEFAULT 'asset' CHECK (kind IN ('asset','liability')),
                balance REAL NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS holdings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,              -- BTC, RDW, or OCC option symbol AMZN271217C00260000
                kind TEXT DEFAULT 'crypto' CHECK (kind IN ('crypto','stock','option')),
                qty REAL NOT NULL,                 -- units, shares, or contracts (x100 for options)
                cost_basis REAL,                   -- optional avg cost per unit
                label TEXT DEFAULT '',             -- where it's held (Toobit, Fidelity ...)
                updated_at TEXT NOT NULL,
                note TEXT DEFAULT ''               -- e.g. the real 401(k) fund a proxy ETF stands in for
            );

            CREATE TABLE IF NOT EXISTS contributions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account TEXT NOT NULL,             -- e.g. "Work 401(k)"
                bucket TEXT DEFAULT 'retirement',  -- retirement | brokerage | cash | crypto
                amount REAL NOT NULL,              -- what you put in, per period
                employer_match REAL DEFAULT 0,     -- free money added per period
                frequency TEXT DEFAULT 'monthly',  -- weekly | biweekly | semimonthly | monthly
                plan_type TEXT DEFAULT 'other',    -- 401k | ira | other (for IRS limit tracking)
                match_max REAL                     -- most the employer would match per period, if known
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT
            );

            CREATE TABLE IF NOT EXISTS networth_snapshots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL UNIQUE,         -- YYYY-MM-DD (one per day, upserted)
                assets REAL NOT NULL,
                liabilities REAL NOT NULL,
                net_worth REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS transactions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                date TEXT NOT NULL,                -- YYYY-MM-DD
                category TEXT NOT NULL,
                amount REAL NOT NULL,
                kind TEXT DEFAULT 'expense' CHECK (kind IN ('income','expense')),
                note TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS budgets (
                category TEXT PRIMARY KEY,
                monthly_limit REAL NOT NULL
            );

            CREATE TABLE IF NOT EXISTS positions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                asset TEXT NOT NULL,
                kind TEXT DEFAULT 'crypto',            -- crypto | leap
                qty REAL NOT NULL,
                entry REAL NOT NULL,                   -- per-unit cost (per contract for LEAPs)
                current REAL,                          -- manually updated mark (auto for crypto)
                strike REAL,                           -- LEAPs only
                expiry TEXT,                           -- LEAPs only, e.g. 2027-12-17
                notes TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS sim_trades (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                signal_id INTEGER REFERENCES signals(id) ON DELETE SET NULL,
                asset TEXT NOT NULL,
                direction TEXT NOT NULL,               -- long | short
                entry REAL NOT NULL,
                sl REAL NOT NULL,
                tp1 REAL NOT NULL,
                status TEXT DEFAULT 'open',            -- open | closed
                exit_price REAL,
                outcome TEXT,                          -- win | loss
                pnl_pct REAL,
                r_multiple REAL,
                opened_at TEXT NOT NULL,
                closed_at TEXT
            );
            """
        )
    migrate()


def migrate():
    """Additive, idempotent schema upgrades for existing terminal.db files."""
    with conn() as c:
        # holdings v1 only allowed crypto|stock — rebuild to allow options (SQLite can't ALTER a CHECK).
        row = c.execute("SELECT sql FROM sqlite_master WHERE name='holdings'").fetchone()
        if row and "'option'" not in row["sql"]:
            c.executescript("""
                ALTER TABLE holdings RENAME TO holdings_v1;
                CREATE TABLE holdings (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    symbol TEXT NOT NULL,
                    kind TEXT DEFAULT 'crypto' CHECK (kind IN ('crypto','stock','option')),
                    qty REAL NOT NULL,
                    cost_basis REAL,
                    label TEXT DEFAULT '',
                    updated_at TEXT NOT NULL
                );
                INSERT INTO holdings (id, symbol, kind, qty, cost_basis, label, updated_at)
                    SELECT id, symbol, kind, qty, cost_basis, label, updated_at FROM holdings_v1;
                DROP TABLE holdings_v1;
            """)
        cols = {r["name"] for r in c.execute("PRAGMA table_info(signals)").fetchall()}
        # Claude verdict stored alongside each signal (the edge test).
        adds = {
            "ai_take": "INTEGER",            # 1 take / 0 skip / NULL not-yet-evaluated
            "ai_score": "INTEGER",           # confluence_score 0-10
            "ai_confidence": "TEXT",         # high | medium | low
            "ai_reasons": "TEXT DEFAULT ''", # json array
            "ai_warnings": "TEXT DEFAULT ''",# json array
        }
        for name, decl in adds.items():
            if name not in cols:
                c.execute(f"ALTER TABLE signals ADD COLUMN {name} {decl}")

        hcols = {r["name"] for r in c.execute("PRAGMA table_info(holdings)").fetchall()}
        if hcols and "note" not in hcols:
            c.execute("ALTER TABLE holdings ADD COLUMN note TEXT DEFAULT ''")

        # contributions v2: plan type + max available match
        ccols = {r["name"] for r in c.execute("PRAGMA table_info(contributions)").fetchall()}
        if ccols and "plan_type" not in ccols:
            c.execute("ALTER TABLE contributions ADD COLUMN plan_type TEXT DEFAULT 'other'")
            # best guess for existing rows from the account name
            c.execute("UPDATE contributions SET plan_type='401k' WHERE lower(account) LIKE '%401%'")
            c.execute("UPDATE contributions SET plan_type='ira' WHERE lower(account) LIKE '%ira%'")
        if ccols and "match_max" not in ccols:
            c.execute("ALTER TABLE contributions ADD COLUMN match_max REAL")

        # net worth snapshots v2: bucket split + where the row came from
        ncols = {r["name"] for r in c.execute("PRAGMA table_info(networth_snapshots)").fetchall()}
        for name, decl in {"investments": "REAL", "cash": "REAL", "property": "REAL",
                           "source": "TEXT DEFAULT 'live'"}.items():
            if ncols and name not in ncols:
                c.execute(f"ALTER TABLE networth_snapshots ADD COLUMN {name} {decl}")

        # transactions v2: statement import (merchant, where it came from, dedupe hash)
        tcols = {r["name"] for r in c.execute("PRAGMA table_info(transactions)").fetchall()}
        # v3: budget_month (YYYY-MM) counts a row in another month than its date (card statements
        # paid the month after); import_batch groups one import so it can be moved or removed.
        for name, decl in {"merchant": "TEXT DEFAULT ''", "source": "TEXT DEFAULT 'manual'",
                           "import_hash": "TEXT", "budget_month": "TEXT", "import_batch": "TEXT"}.items():
            if tcols and name not in tcols:
                c.execute(f"ALTER TABLE transactions ADD COLUMN {name} {decl}")
        c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_import_hash "
                  "ON transactions(import_hash) WHERE import_hash IS NOT NULL")
        migrate_refunds(c)
        c.execute("""CREATE TABLE IF NOT EXISTS category_rules (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        pattern TEXT NOT NULL UNIQUE COLLATE NOCASE,
                        category TEXT NOT NULL,
                        kind TEXT,
                        created_at TEXT)""")
        # Signal bot (signal_bot/): one row per trade, the bot's latest snapshot in `data`.
        c.execute("""CREATE TABLE IF NOT EXISTS bot_trades (
                        id TEXT PRIMARY KEY,               -- the bot's own trade id
                        symbol TEXT NOT NULL,
                        direction TEXT NOT NULL,
                        mode TEXT NOT NULL DEFAULT 'PAPER',
                        status TEXT NOT NULL,              -- pending | open | closed | cancelled
                        data TEXT NOT NULL,
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL)""")
        c.execute("""CREATE TABLE IF NOT EXISTS recurring_overrides (
                        merchant TEXT PRIMARY KEY COLLATE NOCASE,
                        status TEXT NOT NULL CHECK (status IN ('ignored','confirmed')),
                        updated_at TEXT)""")
        # Auto-invest: recurring buys that add shares to a holding on schedule (autoinvest.py).
        c.execute("""CREATE TABLE IF NOT EXISTS autoinvest_rules (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        symbol TEXT NOT NULL,
                        kind TEXT NOT NULL DEFAULT 'stock' CHECK (kind IN ('crypto','stock')),
                        amount REAL NOT NULL,              -- $ per buy
                        frequency TEXT NOT NULL DEFAULT 'monthly'
                            CHECK (frequency IN ('weekly','biweekly','monthly')),
                        day INTEGER NOT NULL DEFAULT 1,    -- weekday 0=Mon..6 (weekly/biweekly) or day of month 1-31
                        start_date TEXT NOT NULL,          -- YYYY-MM-DD, first possible buy
                        end_date TEXT,                     -- optional last possible buy
                        paused INTEGER NOT NULL DEFAULT 0,
                        paused_at TEXT,                    -- YYYY-MM-DD the pause began
                        label TEXT DEFAULT '',             -- where it's held (matches holdings.label)
                        track_from TEXT,                   -- buys before this were already in the holding's qty
                        resume_from TEXT,                  -- schedule edited "from now on": earlier dates are history
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL)""")
        # One row per scheduled buy once it's settled: filled (shares added), existing (recorded
        # only, already counted in qty) or skipped (paused). Pending dates have no row yet.
        c.execute("""CREATE TABLE IF NOT EXISTS autoinvest_fills (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        rule_id INTEGER,                   -- NULL once the rule is deleted (shares kept)
                        symbol TEXT NOT NULL,
                        kind TEXT NOT NULL,
                        label TEXT DEFAULT '',
                        sched_date TEXT NOT NULL,          -- the scheduled day
                        trade_date TEXT,                   -- the trading day whose close was used
                        qty REAL NOT NULL DEFAULT 0,
                        price REAL,
                        amount REAL NOT NULL DEFAULT 0,
                        status TEXT NOT NULL DEFAULT 'filled' CHECK (status IN ('filled','existing','skipped')),
                        holding_id INTEGER,
                        created_at TEXT NOT NULL)""")
        c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_fill_rule_date "
                  "ON autoinvest_fills(rule_id, sched_date) WHERE rule_id IS NOT NULL")

        # Cash (cashflow.py): loan/card APR, cash-funded auto-invest, the plan, and its ledger.
        acols = {r["name"] for r in c.execute("PRAGMA table_info(accounts)").fetchall()}
        if acols and "rate" not in acols:
            c.execute("ALTER TABLE accounts ADD COLUMN rate REAL")
        rcols = {r["name"] for r in c.execute("PRAGMA table_info(autoinvest_rules)").fetchall()}
        for name, decl in {"cash_account_id": "INTEGER", "cash_from": "TEXT"}.items():
            if rcols and name not in rcols:
                c.execute(f"ALTER TABLE autoinvest_rules ADD COLUMN {name} {decl}")
        tcols2 = {r["name"] for r in c.execute("PRAGMA table_info(transactions)").fetchall()}
        if tcols2 and "cash_applied" not in tcols2:
            c.execute("ALTER TABLE transactions ADD COLUMN cash_applied REAL")  # signed $ applied to Cash; NULL = not
        c.execute("""CREATE TABLE IF NOT EXISTS cash_items (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        name TEXT NOT NULL,
                        type TEXT NOT NULL CHECK (type IN ('income','bill','debt','save','invest')),
                        amount REAL NOT NULL,
                        frequency TEXT NOT NULL CHECK (frequency IN
                            ('weekly','biweekly','semimonthly','monthly','every_n_months','once')),
                        interval INTEGER NOT NULL DEFAULT 1,
                        day INTEGER,
                        day2 INTEGER,
                        start_date TEXT NOT NULL,
                        end_date TEXT,
                        track_from TEXT,
                        category TEXT,
                        account_id INTEGER,
                        varies INTEGER NOT NULL DEFAULT 0,
                        paused INTEGER NOT NULL DEFAULT 0,
                        note TEXT DEFAULT '',
                        created_at TEXT NOT NULL,
                        updated_at TEXT NOT NULL)""")
        c.execute("""CREATE TABLE IF NOT EXISTS cash_moves (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        date TEXT NOT NULL,
                        kind TEXT NOT NULL CHECK (kind IN
                            ('income','bill','debt','transfer','invest','adjust','autoinvest')),
                        item_id INTEGER,
                        fill_id INTEGER,
                        from_account_id INTEGER,
                        to_account_id INTEGER,
                        amount REAL NOT NULL,
                        principal REAL,
                        interest REAL,
                        symbol TEXT,
                        kind_asset TEXT,
                        qty REAL,
                        price REAL,
                        holding_id INTEGER,
                        label TEXT,
                        tx_id INTEGER,
                        note TEXT DEFAULT '',
                        created_at TEXT NOT NULL)""")
        c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_move_item_date "
                  "ON cash_moves(item_id, date) WHERE item_id IS NOT NULL")
        c.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_move_fill "
                  "ON cash_moves(fill_id) WHERE fill_id IS NOT NULL")


def migrate_refunds(c) -> int:
    """Idempotent: imported 'income' rows that are really merchant refunds become negative
    expenses in their best-guess category (so they reduce Out instead of inflating In)."""
    import importer  # lazy: importer imports db
    n = 0
    for r in c.execute("SELECT id, amount, merchant, note FROM transactions WHERE source='import' "
                       "AND kind='income' AND category='income' AND amount>0").fetchall():
        text = f"{r['merchant'] or ''} {r['note'] or ''}"
        if importer.is_refund(text):
            c.execute("UPDATE transactions SET kind='expense', category=?, amount=? WHERE id=?",
                      (importer.guess_expense_category(text), -r["amount"], r["id"]))
            n += 1
    return n


def row_to_dict(row: sqlite3.Row) -> dict:
    return dict(row)


# ── Trades ────────────────────────────────────────────────

def compute_rr(direction: str, entry: float, sl: float, tp1: float | None) -> float | None:
    if not tp1:
        return None
    risk = abs(entry - sl)
    if risk == 0:
        return None
    reward = (tp1 - entry) if direction == "long" else (entry - tp1)
    return round(reward / risk, 2)


def create_trade(data: dict) -> dict:
    rr = compute_rr(data["direction"], data["entry"], data["sl"], data.get("tp1"))
    with conn() as c:
        cur = c.execute(
            """INSERT INTO trades (asset, direction, entry, sl, tp1, tp2, tp3, risk_pct,
                   signal_source, liquidity_sweep, htf_aligned, rr, notes, opened_at)
               VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                data["asset"].upper(), data["direction"], data["entry"], data["sl"],
                data.get("tp1"), data.get("tp2"), data.get("tp3"),
                data.get("risk_pct", 1.0), data.get("signal_source", "manual"),
                int(bool(data.get("liquidity_sweep"))), int(bool(data.get("htf_aligned"))),
                rr, data.get("notes", ""), utcnow(),
            ),
        )
        trade_id = cur.lastrowid
        if data.get("signal_id"):
            c.execute("UPDATE signals SET taken=1, trade_id=? WHERE id=?", (trade_id, data["signal_id"]))
        row = c.execute("SELECT * FROM trades WHERE id=?", (trade_id,)).fetchone()
        return row_to_dict(row)


def list_trades(filters: dict | None = None) -> list[dict]:
    q = "SELECT * FROM trades"
    clauses, params = [], []
    f = filters or {}
    if f.get("asset"):
        clauses.append("asset = ?"); params.append(f["asset"].upper())
    if f.get("status"):
        clauses.append("status = ?"); params.append(f["status"])
    if f.get("outcome"):
        clauses.append("outcome = ?"); params.append(f["outcome"])
    if f.get("signal_source"):
        clauses.append("signal_source = ?"); params.append(f["signal_source"])
    if clauses:
        q += " WHERE " + " AND ".join(clauses)
    q += " ORDER BY opened_at DESC"
    with conn() as c:
        trades = [row_to_dict(r) for r in c.execute(q, params).fetchall()]
        for t in trades:
            t["partials"] = [
                row_to_dict(r) for r in
                c.execute("SELECT * FROM partials WHERE trade_id=? ORDER BY closed_at", (t["id"],)).fetchall()
            ]
        return trades


def add_partial(trade_id: int, pct: float, price: float, level: str = "") -> dict | None:
    with conn() as c:
        t = c.execute("SELECT * FROM trades WHERE id=?", (trade_id,)).fetchone()
        if not t or t["status"] == "closed":
            return None
        c.execute(
            "INSERT INTO partials (trade_id, pct, price, level, closed_at) VALUES (?,?,?,?,?)",
            (trade_id, pct, price, level, utcnow()),
        )
        c.execute("UPDATE trades SET status='partial' WHERE id=?", (trade_id,))
        row = c.execute("SELECT * FROM trades WHERE id=?", (trade_id,)).fetchone()
        return row_to_dict(row)


def close_trade(trade_id: int, exit_price: float, notes: str = "") -> dict | None:
    with conn() as c:
        t = c.execute("SELECT * FROM trades WHERE id=?", (trade_id,)).fetchone()
        if not t or t["status"] == "closed":
            return None
        partials = c.execute("SELECT * FROM partials WHERE trade_id=?", (trade_id,)).fetchall()

        # Weighted average exit across partials + the final close of the remainder.
        closed_pct = sum(p["pct"] for p in partials)
        remainder = max(0.0, 100.0 - closed_pct)
        weighted_exit = sum(p["pct"] * p["price"] for p in partials) + remainder * exit_price
        avg_exit = weighted_exit / 100.0

        entry = t["entry"]
        sign = 1 if t["direction"] == "long" else -1
        pnl_pct = round(sign * (avg_exit - entry) / entry * 100, 3)
        outcome = "win" if pnl_pct > 0.05 else ("loss" if pnl_pct < -0.05 else "breakeven")

        new_notes = (t["notes"] + " | " + notes).strip(" |") if notes else t["notes"]
        c.execute(
            """UPDATE trades SET status='closed', exit_price=?, pnl_pct=?, outcome=?,
               closed_at=?, notes=? WHERE id=?""",
            (exit_price, pnl_pct, outcome, utcnow(), new_notes, trade_id),
        )
        c.execute("UPDATE signals SET outcome=? WHERE trade_id=?", (outcome, trade_id))
        row = c.execute("SELECT * FROM trades WHERE id=?", (trade_id,)).fetchone()
        return row_to_dict(row)


def delete_trade(trade_id: int) -> bool:
    with conn() as c:
        cur = c.execute("DELETE FROM trades WHERE id=?", (trade_id,))
        return cur.rowcount > 0


def trade_stats() -> dict:
    trades = list_trades()
    closed = [t for t in trades if t["status"] == "closed"]
    wins = [t for t in closed if t["outcome"] == "win"]
    losses = [t for t in closed if t["outcome"] == "loss"]
    total_pnl = round(sum(t["pnl_pct"] or 0 for t in closed), 2)
    rrs = [t["rr"] for t in closed if t["rr"]]

    def bucket(key):
        out = {}
        for t in closed:
            k = t.get(key) or "unknown"
            b = out.setdefault(k, {"wins": 0, "losses": 0, "pnl": 0.0})
            if t["outcome"] == "win":
                b["wins"] += 1
            elif t["outcome"] == "loss":
                b["losses"] += 1
            b["pnl"] = round(b["pnl"] + (t["pnl_pct"] or 0), 2)
        return out

    best = max(closed, key=lambda t: t["pnl_pct"] or 0, default=None)
    worst = min(closed, key=lambda t: t["pnl_pct"] or 0, default=None)
    return {
        "total_trades": len(trades),
        "open_trades": len([t for t in trades if t["status"] in ("open", "partial")]),
        "closed": len(closed),
        "wins": len(wins),
        "losses": len(losses),
        "win_rate": round(len(wins) / len(closed) * 100, 1) if closed else 0,
        "total_pnl_pct": total_pnl,
        "avg_rr": round(sum(rrs) / len(rrs), 2) if rrs else 0,
        "best_trade": row_summary(best),
        "worst_trade": row_summary(worst),
        "by_source": bucket("signal_source"),
    }


def row_summary(t: dict | None) -> dict | None:
    if not t:
        return None
    return {"id": t["id"], "asset": t["asset"], "pnl_pct": t["pnl_pct"], "direction": t["direction"]}


def _r_multiple(t: dict) -> float | None:
    """Trade result expressed in R (initial-risk units): pnl% ÷ stop-distance%."""
    if t.get("pnl_pct") is None or not t.get("entry") or not t.get("sl"):
        return None
    risk_pct_of_price = abs(t["entry"] - t["sl"]) / t["entry"] * 100
    if risk_pct_of_price == 0:
        return None
    return t["pnl_pct"] / risk_pct_of_price


def analytics() -> dict:
    """Edge metrics from closed trades: expectancy, R-multiples, profit factor, and
    win-rate breakdowns by signal source, asset, and entry hour."""
    closed = [t for t in list_trades() if t["status"] == "closed" and t["outcome"] in ("win", "loss", "breakeven")]
    rows = [(t, _r_multiple(t)) for t in closed]
    rows = [(t, r) for t, r in rows if r is not None]

    wins = [r for t, r in rows if t["outcome"] == "win"]
    losses = [r for t, r in rows if t["outcome"] == "loss"]
    rmults = [r for _, r in rows]

    gross_win = sum(t["pnl_pct"] for t, _ in rows if (t["pnl_pct"] or 0) > 0)
    gross_loss = abs(sum(t["pnl_pct"] for t, _ in rows if (t["pnl_pct"] or 0) < 0))

    def bucket(key_fn):
        out: dict[str, dict] = {}
        for t, r in rows:
            k = key_fn(t) or "?"
            b = out.setdefault(k, {"trades": 0, "wins": 0, "sum_r": 0.0})
            b["trades"] += 1
            b["wins"] += 1 if t["outcome"] == "win" else 0
            b["sum_r"] += r
        return [
            {"key": k, "trades": v["trades"],
             "win_rate": round(v["wins"] / v["trades"] * 100, 1),
             "expectancy_r": round(v["sum_r"] / v["trades"], 2)}
            for k, v in sorted(out.items(), key=lambda kv: kv[1]["sum_r"], reverse=True)
        ]

    n = len(rows)
    return {
        "sample": n,
        "expectancy_r": round(sum(rmults) / n, 2) if n else 0,
        "avg_win_r": round(sum(wins) / len(wins), 2) if wins else 0,
        "avg_loss_r": round(sum(losses) / len(losses), 2) if losses else 0,
        "profit_factor": round(gross_win / gross_loss, 2) if gross_loss else None,
        "best_r": round(max(rmults), 2) if rmults else 0,
        "worst_r": round(min(rmults), 2) if rmults else 0,
        "total_r": round(sum(rmults), 2),
        "by_source": bucket(lambda t: t.get("signal_source")),
        "by_asset": bucket(lambda t: t.get("asset")),
        "by_hour": bucket(lambda t: (t.get("opened_at") or "")[11:13] + ":00"),
    }


# ── Signals ───────────────────────────────────────────────

def log_signal(data: dict) -> dict:
    with conn() as c:
        cur = c.execute(
            """INSERT INTO signals (ts, asset, indicator, conviction, direction, timeframe, price, raw)
               VALUES (?,?,?,?,?,?,?,?)""",
            (
                utcnow(), data.get("symbol", data.get("asset", "UNKNOWN")).upper(),
                data.get("indicator", "unknown").lower(), data.get("conviction", "unknown").lower(),
                data.get("direction", "unknown").lower(), data.get("timeframe", ""),
                float(data["price"]) if data.get("price") else None,
                json.dumps(data),
            ),
        )
        row = c.execute("SELECT * FROM signals WHERE id=?", (cur.lastrowid,)).fetchone()
        return row_to_dict(row)


def list_signals(limit: int = 200) -> list[dict]:
    with conn() as c:
        rows = [row_to_dict(r) for r in
                c.execute("SELECT * FROM signals ORDER BY ts DESC LIMIT ?", (limit,)).fetchall()]
    for s in rows:
        for f in ("ai_reasons", "ai_warnings"):
            if isinstance(s.get(f), str) and s[f]:
                try:
                    s[f] = json.loads(s[f])
                except (json.JSONDecodeError, TypeError):
                    s[f] = []
            elif not s.get(f):
                s[f] = []
    return rows


def update_signal(signal_id: int, fields: dict) -> dict | None:
    allowed = {"taken", "skip_reason", "outcome", "trade_id"}
    sets, params = [], []
    for k, v in fields.items():
        if k in allowed:
            sets.append(f"{k}=?")
            params.append(int(v) if k == "taken" else v)
    if not sets:
        return None
    params.append(signal_id)
    with conn() as c:
        c.execute(f"UPDATE signals SET {', '.join(sets)} WHERE id=?", params)
        row = c.execute("SELECT * FROM signals WHERE id=?", (signal_id,)).fetchone()
        return row_to_dict(row) if row else None


def recent_confluence(asset: str, direction: str, window_minutes: int = 90) -> list[dict]:
    """Signals on the same asset+direction from the last N minutes (confluence check)."""
    with conn() as c:
        rows = c.execute(
            """SELECT * FROM signals WHERE asset=? AND direction=?
               AND ts >= datetime('now', ?) ORDER BY ts DESC""",
            (asset.upper(), direction.lower(), f"-{window_minutes} minutes"),
        ).fetchall()
        return [row_to_dict(r) for r in rows]


def set_signal_ai_verdict(signal_id: int, verdict: dict) -> None:
    """Store the Claude evaluate_signal result on a signal row (the edge test)."""
    with conn() as c:
        c.execute(
            """UPDATE signals SET ai_take=?, ai_score=?, ai_confidence=?,
               ai_reasons=?, ai_warnings=? WHERE id=?""",
            (
                int(bool(verdict.get("take_trade"))),
                verdict.get("confluence_score"),
                verdict.get("confidence"),
                json.dumps(verdict.get("reasons", [])),
                json.dumps(verdict.get("warnings", [])),
                signal_id,
            ),
        )


def edge_report() -> dict:
    """Win rate of taken trades split by what the AI said — the headline 'is this an edge' number.

    Compares outcomes of signals the AI approved (ai_take=1) vs skipped (ai_take=0),
    among signals that were actually taken and have a known win/loss outcome.
    """
    with conn() as c:
        rows = c.execute(
            "SELECT ai_take, outcome FROM signals WHERE taken=1 AND outcome IN ('win','loss')"
        ).fetchall()

    def tally(predicate):
        wins = sum(1 for r in rows if predicate(r) and r["outcome"] == "win")
        losses = sum(1 for r in rows if predicate(r) and r["outcome"] == "loss")
        total = wins + losses
        return {
            "wins": wins,
            "losses": losses,
            "total": total,
            "win_rate": round(wins / total * 100, 1) if total else None,
        }

    return {
        "ai_take": tally(lambda r: r["ai_take"] == 1),
        "ai_skip": tally(lambda r: r["ai_take"] == 0),
        "all_taken": tally(lambda r: True),
        "evaluated": sum(1 for r in rows if r["ai_take"] is not None),
    }


# ── Levels ────────────────────────────────────────────────

def create_level(data: dict) -> dict:
    with conn() as c:
        cur = c.execute(
            "INSERT INTO levels (asset, price, label, kind, created_at) VALUES (?,?,?,?,?)",
            (data["asset"].upper(), data["price"], data.get("label", ""),
             data.get("kind", "liquidity"), utcnow()),
        )
        row = c.execute("SELECT * FROM levels WHERE id=?", (cur.lastrowid,)).fetchone()
        return row_to_dict(row)


def list_levels() -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in
                c.execute("SELECT * FROM levels WHERE active=1 ORDER BY asset, price DESC").fetchall()]


def delete_level(level_id: int) -> bool:
    with conn() as c:
        cur = c.execute("UPDATE levels SET active=0 WHERE id=?", (level_id,))
        return cur.rowcount > 0


# ── Positions ─────────────────────────────────────────────

def create_position(data: dict) -> dict:
    with conn() as c:
        cur = c.execute(
            """INSERT INTO positions (asset, kind, qty, entry, current, strike, expiry, notes)
               VALUES (?,?,?,?,?,?,?,?)""",
            (data["asset"].upper(), data.get("kind", "crypto"), data["qty"], data["entry"],
             data.get("current"), data.get("strike"), data.get("expiry"), data.get("notes", "")),
        )
        row = c.execute("SELECT * FROM positions WHERE id=?", (cur.lastrowid,)).fetchone()
        return row_to_dict(row)


def list_positions() -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in c.execute("SELECT * FROM positions ORDER BY kind, asset").fetchall()]


def update_position(pos_id: int, fields: dict) -> dict | None:
    allowed = {"qty", "entry", "current", "strike", "expiry", "notes"}
    sets, params = [], []
    for k, v in fields.items():
        if k in allowed:
            sets.append(f"{k}=?"); params.append(v)
    if not sets:
        return None
    params.append(pos_id)
    with conn() as c:
        c.execute(f"UPDATE positions SET {', '.join(sets)} WHERE id=?", params)
        row = c.execute("SELECT * FROM positions WHERE id=?", (pos_id,)).fetchone()
        return row_to_dict(row) if row else None


def delete_position(pos_id: int) -> bool:
    with conn() as c:
        cur = c.execute("DELETE FROM positions WHERE id=?", (pos_id,))
        return cur.rowcount > 0


# ── Net worth: accounts + snapshots ───────────────────────

def create_account(data: dict) -> dict:
    with conn() as c:
        cur = c.execute(
            "INSERT INTO accounts (name, category, kind, balance, rate, updated_at) VALUES (?,?,?,?,?,?)",
            (data["name"], data.get("category", "cash"), data.get("kind", "asset"),
             data.get("balance", 0), data.get("rate"), utcnow()),
        )
        row = c.execute("SELECT * FROM accounts WHERE id=?", (cur.lastrowid,)).fetchone()
        return row_to_dict(row)


def list_accounts() -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in
                c.execute("SELECT * FROM accounts ORDER BY kind, category, name").fetchall()]


def update_account(acc_id: int, fields: dict) -> dict | None:
    allowed = {"name", "category", "kind", "balance", "rate"}
    sets, params = [], []
    for k, v in fields.items():
        if k in allowed:
            sets.append(f"{k}=?"); params.append(v)
    if not sets:
        return None
    sets.append("updated_at=?"); params.append(utcnow())
    params.append(acc_id)
    with conn() as c:
        c.execute(f"UPDATE accounts SET {', '.join(sets)} WHERE id=?", params)
        row = c.execute("SELECT * FROM accounts WHERE id=?", (acc_id,)).fetchone()
        return row_to_dict(row) if row else None


def delete_account(acc_id: int) -> bool:
    with conn() as c:
        cur = c.execute("DELETE FROM accounts WHERE id=?", (acc_id,))
        return cur.rowcount > 0


def create_holding(data: dict) -> dict:
    with conn() as c:
        cur = c.execute(
            "INSERT INTO holdings (symbol, kind, qty, cost_basis, label, updated_at, note) VALUES (?,?,?,?,?,?,?)",
            (data["symbol"].upper().strip(), data.get("kind", "crypto"), data["qty"],
             data.get("cost_basis"), data.get("label", ""), utcnow(), data.get("note", "") or ""),
        )
        return row_to_dict(c.execute("SELECT * FROM holdings WHERE id=?", (cur.lastrowid,)).fetchone())


def list_holdings() -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in
                c.execute("SELECT * FROM holdings ORDER BY kind, symbol").fetchall()]


def update_holding(h_id: int, fields: dict) -> dict | None:
    allowed = {"symbol", "kind", "qty", "cost_basis", "label", "note"}
    sets, params = [], []
    for k, v in fields.items():
        if k in allowed:
            sets.append(f"{k}=?"); params.append(v.upper().strip() if k == "symbol" else v)
    if not sets:
        return None
    sets.append("updated_at=?"); params.append(utcnow())
    params.append(h_id)
    with conn() as c:
        c.execute(f"UPDATE holdings SET {', '.join(sets)} WHERE id=?", params)
        row = c.execute("SELECT * FROM holdings WHERE id=?", (h_id,)).fetchone()
        return row_to_dict(row) if row else None


def delete_holding(h_id: int) -> bool:
    with conn() as c:
        return c.execute("DELETE FROM holdings WHERE id=?", (h_id,)).rowcount > 0


# ── Recurring contributions (the savings plan) ───────────

PERIODS_PER_MONTH = {"weekly": 52 / 12, "biweekly": 26 / 12, "semimonthly": 2, "monthly": 1}


def create_contribution(data: dict) -> dict:
    with conn() as c:
        cur = c.execute(
            "INSERT INTO contributions (account, bucket, amount, employer_match, frequency, plan_type, match_max)"
            " VALUES (?,?,?,?,?,?,?)",
            (data["account"], data.get("bucket", "retirement"), data["amount"],
             data.get("employer_match", 0) or 0, data.get("frequency", "monthly"),
             data.get("plan_type", "other"), data.get("match_max")),
        )
        return row_to_dict(c.execute("SELECT * FROM contributions WHERE id=?", (cur.lastrowid,)).fetchone())


def list_contributions() -> list[dict]:
    with conn() as c:
        rows = [row_to_dict(r) for r in c.execute("SELECT * FROM contributions ORDER BY bucket, account")]
    for r in rows:
        k = PERIODS_PER_MONTH.get(r["frequency"], 1)
        r["monthly"] = round(r["amount"] * k, 2)
        r["monthly_match"] = round((r["employer_match"] or 0) * k, 2)
        r["monthly_match_max"] = round(r["match_max"] * k, 2) if r.get("match_max") else None
    return rows


def update_contribution(c_id: int, fields: dict) -> dict | None:
    allowed = {"account", "bucket", "amount", "employer_match", "frequency", "plan_type", "match_max"}
    sets, params = [], []
    for k, v in fields.items():
        if k in allowed:
            sets.append(f"{k}=?"); params.append(v)
    if not sets:
        return None
    params.append(c_id)
    with conn() as c:
        c.execute(f"UPDATE contributions SET {', '.join(sets)} WHERE id=?", params)
        row = c.execute("SELECT * FROM contributions WHERE id=?", (c_id,)).fetchone()
        return row_to_dict(row) if row else None


def delete_contribution(c_id: int) -> bool:
    with conn() as c:
        return c.execute("DELETE FROM contributions WHERE id=?", (c_id,)).rowcount > 0


def get_setting(key: str) -> str | None:
    with conn() as c:
        row = c.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        return row["value"] if row else None


def set_setting(key: str, value: str | None) -> None:
    with conn() as c:
        if value is None:
            c.execute("DELETE FROM settings WHERE key=?", (key,))
        else:
            c.execute("INSERT INTO settings (key, value) VALUES (?, ?) "
                      "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))


def networth_totals(holdings_value: float = 0.0) -> dict:
    """Manual account balances plus the live value of tracked holdings."""
    accounts = list_accounts()
    assets = holdings_value + sum(a["balance"] for a in accounts if a["kind"] == "asset")
    liabilities = sum(a["balance"] for a in accounts if a["kind"] == "liability")
    return {"assets": round(assets, 2), "liabilities": round(liabilities, 2),
            "net_worth": round(assets - liabilities, 2)}


INVEST_CATS = ("brokerage", "crypto", "retirement")


def _buckets(accounts, holdings_value: float = 0.0) -> dict:
    """Pure: split account rows (+ holdings value) into assets/liabilities/net worth and buckets."""
    inv, cash, prop, liab = float(holdings_value or 0), 0.0, 0.0, 0.0
    for a in accounts:
        bal = a.get("balance") or 0
        if a.get("kind") == "liability":
            liab += bal
        elif a.get("category") in INVEST_CATS:
            inv += bal
        elif a.get("category") == "cash":
            cash += bal
        else:
            prop += bal
    assets = inv + cash + prop
    return {"assets": round(assets, 2), "liabilities": round(liab, 2),
            "net_worth": round(assets - liab, 2), "investments": round(inv, 2),
            "cash": round(cash, 2), "property": round(prop, 2)}


def networth_breakdown(holdings_value: float = 0.0) -> dict:
    return _buckets(list_accounts(), holdings_value)


def take_snapshot(holdings_value: float = 0.0) -> dict:
    """Record today's totals (upsert — re-snapshotting the same day overwrites)."""
    b = networth_breakdown(holdings_value)
    today = utcnow()[:10]
    with conn() as c:
        c.execute(
            """INSERT INTO networth_snapshots (date, assets, liabilities, net_worth,
                                               investments, cash, property, source)
               VALUES (?,?,?,?,?,?,?,'live')
               ON CONFLICT(date) DO UPDATE SET assets=excluded.assets,
                   liabilities=excluded.liabilities, net_worth=excluded.net_worth,
                   investments=excluded.investments, cash=excluded.cash,
                   property=excluded.property, source='live'""",
            (today, b["assets"], b["liabilities"], b["net_worth"], b["investments"], b["cash"], b["property"]),
        )
    return {"date": today, **b}


def list_snapshots() -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in
                c.execute("SELECT * FROM networth_snapshots ORDER BY date").fetchall()]


# ── Budget: transactions + limits ─────────────────────────

# The month a transaction counts in: its budget_month when set, else the month of its date.
BUDGET_MONTH = "COALESCE(NULLIF(budget_month, ''), substr(date,1,7))"


def create_transaction(data: dict) -> dict:
    with conn() as c:
        cur = c.execute(
            "INSERT INTO transactions (date, category, amount, kind, note, merchant, source, budget_month) "
            "VALUES (?,?,?,?,?,?,'manual',?)",
            (data.get("date") or datetime.now().strftime("%Y-%m-%d"), data["category"], data["amount"],
             data.get("kind", "expense"), data.get("note", ""), data.get("merchant", "") or "",
             data.get("budget_month") or None),
        )
        row = c.execute("SELECT * FROM transactions WHERE id=?", (cur.lastrowid,)).fetchone()
        return _tx_out(row)


def _tx_out(row) -> dict:
    """Row -> dict with a guaranteed readable merchant name and the month it counts in."""
    d = row_to_dict(row)
    from importer import display_name  # lazy: importer imports db
    d["merchant"] = display_name(d.get("merchant"), d.get("note"), d.get("category"))
    d["month"] = d.get("budget_month") or str(d.get("date") or "")[:7]
    return d


def list_transactions(month: str | None = None, limit: int = 2000) -> list[dict]:
    """Newest first. With `month`, the transactions that count in that budget month."""
    with conn() as c:
        if month:
            rows = c.execute(
                f"SELECT * FROM transactions WHERE {BUDGET_MONTH}=? ORDER BY date DESC, id DESC LIMIT ?",
                (month, limit)).fetchall()
        else:
            rows = c.execute(
                "SELECT * FROM transactions ORDER BY date DESC, id DESC LIMIT ?", (limit,)).fetchall()
        return [_tx_out(r) for r in rows]


def _scope(ids: list[int] | None, month: str | None, batch: str | None) -> tuple[str, list]:
    """WHERE clause for a bulk action on explicit ids, one budget month, or one import batch."""
    if ids:
        ids = [int(i) for i in ids][:5000]
        return f"id IN ({','.join('?' * len(ids))})", ids
    if month:
        return f"{BUDGET_MONTH}=?", [month]
    if batch:
        return "import_batch=?", [batch]
    raise ValueError("Say which transactions: ids, a month or an import batch.")


def delete_transactions(ids: list[int] | None = None, month: str | None = None,
                        batch: str | None = None) -> int:
    where, args = _scope(ids, month, batch)
    with conn() as c:
        return c.execute(f"DELETE FROM transactions WHERE {where}", args).rowcount


def move_transactions(budget_month: str | None, ids: list[int] | None = None,
                      month: str | None = None, batch: str | None = None) -> int:
    """Count these transactions in `budget_month` (None = back to the month of their date).
    A row whose date is already in that month just has its override cleared."""
    where, args = _scope(ids, month, batch)
    with conn() as c:
        return c.execute(
            f"UPDATE transactions SET budget_month = CASE WHEN ? IS NULL OR substr(date,1,7)=? "
            f"THEN NULL ELSE ? END WHERE {where}",
            [budget_month, budget_month, budget_month, *args]).rowcount


def update_transaction(tx_id: int, fields: dict) -> dict | None:
    """Edit date / amount / merchant / note / budget_month of one transaction."""
    allowed = {k: v for k, v in fields.items() if k in ("date", "amount", "merchant", "note", "budget_month")}
    with conn() as c:
        row = c.execute("SELECT * FROM transactions WHERE id=?", (tx_id,)).fetchone()
        if not row:
            return None
        if "budget_month" in allowed:
            bm = allowed["budget_month"] or None
            date_ = allowed.get("date") or row["date"]
            allowed["budget_month"] = None if bm == str(date_)[:7] else bm
        if allowed:
            sets = ", ".join(f"{k}=?" for k in allowed)
            c.execute(f"UPDATE transactions SET {sets} WHERE id=?", [*allowed.values(), tx_id])
        return _tx_out(c.execute("SELECT * FROM transactions WHERE id=?", (tx_id,)).fetchone())


def recent_income(days: int = 120, limit: int = 4) -> list[dict]:
    """Recent income sources (newest first, one per name) for one-tap re-entry of a paycheck."""
    cutoff = (datetime.now() - timedelta(days=days)).strftime("%Y-%m-%d")
    out, seen = [], set()
    with conn() as c:
        for r in c.execute("SELECT * FROM transactions WHERE kind='income' AND date >= ? "
                           "ORDER BY date DESC, id DESC LIMIT 200", (cutoff,)).fetchall():
            t = _tx_out(r)
            key = t["merchant"].strip().lower()
            if key in seen:
                continue
            seen.add(key)
            out.append({"name": t["merchant"], "amount": t["amount"], "date": t["date"]})
            if len(out) >= limit:
                break
    return out


def list_transactions_since(days: int = 800, limit: int = 20000) -> list[dict]:
    """Everything from the last `days` days, oldest first (for the recurring detector)."""
    cutoff = (datetime.now(timezone.utc) - timedelta(days=days)).strftime("%Y-%m-%d")
    with conn() as c:
        rows = c.execute("SELECT * FROM transactions WHERE date >= ? ORDER BY date, id LIMIT ?",
                         (cutoff, limit)).fetchall()
        return [_tx_out(r) for r in rows]


def get_recurring_overrides() -> dict[str, str]:
    with conn() as c:
        return {r["merchant"]: r["status"] for r in
                c.execute("SELECT merchant, status FROM recurring_overrides").fetchall()}


def set_recurring_override(merchant: str, status: str | None) -> None:
    with conn() as c:
        if status is None:
            c.execute("DELETE FROM recurring_overrides WHERE merchant=?", (merchant,))
        else:
            c.execute("""INSERT INTO recurring_overrides (merchant, status, updated_at) VALUES (?,?,?)
                         ON CONFLICT(merchant) DO UPDATE SET status=excluded.status,
                                                             updated_at=excluded.updated_at""",
                      (merchant, status, utcnow()))


def delete_transaction(tx_id: int) -> bool:
    with conn() as c:
        cur = c.execute("DELETE FROM transactions WHERE id=?", (tx_id,))
        return cur.rowcount > 0


def get_transaction(tx_id: int) -> dict | None:
    with conn() as c:
        row = c.execute("SELECT * FROM transactions WHERE id=?", (tx_id,)).fetchone()
        return _tx_out(row) if row else None


def existing_import_hashes(hashes: list[str]) -> set[str]:
    found: set[str] = set()
    hashes = [h for h in hashes if h]
    with conn() as c:
        for i in range(0, len(hashes), 500):  # stay under SQLite's variable limit
            chunk = hashes[i:i + 500]
            q = ",".join("?" * len(chunk))
            found.update(r[0] for r in c.execute(
                f"SELECT import_hash FROM transactions WHERE import_hash IN ({q})", chunk))
    return found


def find_similar_transactions(rows: list[dict]) -> set[int]:
    """Indexes of `rows` ({date, amount, transfer?}) that look like an existing expense transaction:
    same absolute amount to the cent and a date within one day. Sign-agnostic (refunds are stored
    negative). Each existing transaction matches at most one row; same-day matches win over +/-1 day."""
    from datetime import date as _d, timedelta
    cand = [(i, _d.fromisoformat(r["date"]), round(abs(r["amount"]) * 100))
            for i, r in enumerate(rows) if not r.get("transfer")]
    if not cand:
        return set()
    lo = min(d for _, d, _ in cand) - timedelta(days=1)
    hi = max(d for _, d, _ in cand) + timedelta(days=1)
    pool: dict[int, list[list]] = {}   # cents -> [[id, date], ...]
    with conn() as c:
        for tid, dt, amt in c.execute(
                "SELECT id, date, amount FROM transactions WHERE kind='expense' AND date BETWEEN ? AND ?",
                (lo.isoformat(), hi.isoformat())):
            pool.setdefault(round(abs(amt) * 100), []).append([tid, _d.fromisoformat(dt)])
    used: set[int] = set()
    matched: set[int] = set()
    for max_gap in (0, 1):  # exact-date pairs first so a +/-1 day match can't steal them
        for i, d, cents in cand:
            if i in matched:
                continue
            for tid, td in pool.get(cents, []):
                if tid not in used and abs((td - d).days) <= max_gap:
                    used.add(tid)
                    matched.add(i)
                    break
    return matched


def insert_imported_transactions(rows: list[dict], batch: str | None = None) -> dict:
    """Bulk insert statement rows; rows whose import_hash already exists are skipped.
    A row's optional budget_month counts it in another month than its date."""
    from importer import display_name  # lazy: importer imports db
    inserted = duplicates = 0
    with conn() as c:
        for r in rows:
            cur = c.execute(
                """INSERT OR IGNORE INTO transactions
                   (date, category, amount, kind, note, merchant, source, import_hash,
                    budget_month, import_batch)
                   VALUES (?,?,?,?,?,?,'import',?,?,?)""",
                (r["date"], r["category"], r["amount"], r.get("kind", "expense"),
                 r.get("note", ""),
                 display_name(r.get("merchant"), r.get("note"), r.get("category")),
                 r.get("hash") or None,
                 r.get("budget_month") if r.get("budget_month") and r["budget_month"] != r["date"][:7] else None,
                 batch))
            if cur.rowcount:
                inserted += 1
            else:
                duplicates += 1
    out = {"inserted": inserted, "duplicates": duplicates}
    if batch:
        out["batch"] = batch
    return out


def update_transaction_category(tx_id: int, category: str, kind: str | None = None) -> dict | None:
    kind = kind or ("income" if category == "income" else "expense")
    with conn() as c:
        cur = c.execute("UPDATE transactions SET category=?, kind=? WHERE id=?", (category, kind, tx_id))
        if not cur.rowcount:
            return None
        if kind == "income":  # a refund (negative expense) re-filed as income becomes plain income
            c.execute("UPDATE transactions SET amount=ABS(amount) WHERE id=? AND amount<0", (tx_id,))
        return _tx_out(c.execute("SELECT * FROM transactions WHERE id=?", (tx_id,)).fetchone())


def recategorize_by_pattern(pattern: str, category: str, kind: str | None = None) -> int:
    """Re-file existing transactions whose merchant contains `pattern` (case-insensitive)."""
    kind = kind or ("income" if category == "income" else "expense")
    like = "%" + pattern.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
    with conn() as c:
        cur = c.execute(
            "UPDATE transactions SET category=?, kind=? WHERE merchant LIKE ? ESCAPE '\\' "
            "AND (category != ? OR kind != ?)", (category, kind, like, category, kind))
        return cur.rowcount


def list_rules() -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in
                c.execute("SELECT * FROM category_rules ORDER BY pattern COLLATE NOCASE").fetchall()]


def create_rule(pattern: str, category: str, kind: str | None = None) -> dict:
    pattern = pattern.strip()
    kind = kind or ("income" if category == "income" else "expense")
    with conn() as c:
        c.execute(
            """INSERT INTO category_rules (pattern, category, kind, created_at) VALUES (?,?,?,?)
               ON CONFLICT(pattern) DO UPDATE SET category=excluded.category, kind=excluded.kind""",
            (pattern, category, kind, utcnow()))
        return row_to_dict(c.execute(
            "SELECT * FROM category_rules WHERE pattern=?", (pattern,)).fetchone())


def delete_rule(rule_id: int) -> bool:
    with conn() as c:
        return c.execute("DELETE FROM category_rules WHERE id=?", (rule_id,)).rowcount > 0


def get_budgets() -> dict[str, float]:
    with conn() as c:
        return {r["category"]: r["monthly_limit"]
                for r in c.execute("SELECT * FROM budgets").fetchall()}


def set_budget(category: str, monthly_limit: float):
    with conn() as c:
        c.execute(
            """INSERT INTO budgets (category, monthly_limit) VALUES (?,?)
               ON CONFLICT(category) DO UPDATE SET monthly_limit=excluded.monthly_limit""",
            (category, monthly_limit),
        )


def delete_budget(category: str) -> bool:
    with conn() as c:
        cur = c.execute("DELETE FROM budgets WHERE category=?", (category,))
        return cur.rowcount > 0


def spending_by_month(months: list[str]) -> dict[str, dict[str, float]]:
    """Expense totals as {month: {category: total}} for the given YYYY-MM months."""
    if not months:
        return {}
    marks = ",".join("?" * len(months))
    out: dict[str, dict[str, float]] = {}
    with conn() as c:
        rows = c.execute(
            f"""SELECT {BUDGET_MONTH} AS m, category, SUM(amount) AS total
                FROM transactions WHERE kind='expense' AND {BUDGET_MONTH} IN ({marks})
                GROUP BY m, category""", months).fetchall()
    for r in rows:
        # refunds are negative expenses; a category never shows below zero spent
        out.setdefault(r["m"], {})[r["category"]] = max(0.0, r["total"])
    return out


def spending_by_day(months: list[str]) -> dict[str, dict[str, dict[int, float]]]:
    """Raw expense sums as {month: {category: {day: total}}} (refunds can make a day negative)."""
    if not months:
        return {}
    marks = ",".join("?" * len(months))
    out: dict[str, dict[str, dict[int, float]]] = {}
    with conn() as c:
        rows = c.execute(
            # A row moved into another month (a card statement paid later) lands on the 1st.
            f"""SELECT {BUDGET_MONTH} AS m,
                       CASE WHEN {BUDGET_MONTH} = substr(date,1,7)
                            THEN CAST(substr(date,9,2) AS INTEGER) ELSE 1 END AS d,
                       category, SUM(amount) AS total
                FROM transactions WHERE kind='expense' AND {BUDGET_MONTH} IN ({marks})
                GROUP BY m, d, category""", months).fetchall()
    for r in rows:
        out.setdefault(r["m"], {}).setdefault(r["category"], {})[r["d"]] = r["total"]
    return out


def moved_spending(month: str) -> dict[str, float]:
    """Expense totals per category counted in `month` but bought in an earlier month."""
    with conn() as c:
        rows = c.execute(
            """SELECT category, SUM(amount) AS total FROM transactions
               WHERE kind='expense' AND budget_month=? AND substr(date,1,7) < ?
               GROUP BY category""", (month, month)).fetchall()
    return {r["category"]: r["total"] for r in rows}


def active_months(months: list[str]) -> set[str]:
    """Which of these months have any transaction at all (income or expense)."""
    if not months:
        return set()
    marks = ",".join("?" * len(months))
    with conn() as c:
        rows = c.execute(
            f"SELECT DISTINCT {BUDGET_MONTH} AS m FROM transactions "
            f"WHERE {BUDGET_MONTH} IN ({marks})", months).fetchall()
    return {r["m"] for r in rows}


# ── Signal bot (signal_bot/) ──────────────────────────────

BOT_STATUSES = ("pending", "open", "closed", "cancelled")


def upsert_bot_trade(snap: dict) -> dict:
    """Store the bot's latest snapshot of one trade. Older snapshots never overwrite newer ones."""
    tid = str(snap["id"])[:64]
    updated = str(snap.get("updated_at") or utcnow())
    with conn() as c:
        row = c.execute("SELECT updated_at FROM bot_trades WHERE id=?", (tid,)).fetchone()
        if row and row["updated_at"] > updated:
            return {"id": tid, "stale": True}
        c.execute(
            """INSERT INTO bot_trades (id, symbol, direction, mode, status, data, created_at, updated_at)
               VALUES (?,?,?,?,?,?,?,?)
               ON CONFLICT(id) DO UPDATE SET status=excluded.status, mode=excluded.mode,
                   data=excluded.data, updated_at=excluded.updated_at""",
            (tid, str(snap["symbol"]).upper()[:20], snap["direction"], str(snap.get("mode") or "PAPER")[:10],
             snap["status"], json.dumps(snap), str(snap.get("created_at") or updated), updated),
        )
    return {"id": tid, "stale": False}


def list_bot_trades(limit: int = 100) -> list[dict]:
    with conn() as c:
        rows = c.execute("""SELECT data FROM bot_trades
                            ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
                                     updated_at DESC LIMIT ?""", (limit,)).fetchall()
    return [json.loads(r["data"]) for r in rows]


def bot_trade_stats() -> dict:
    trades = list_bot_trades(1000)
    closed = [t for t in trades if t["status"] == "closed"]
    wins = [t for t in closed if (t.get("pnl_usdt") or 0) > 0]
    rs = [t.get("r_multiple") or 0 for t in closed]
    n = len(closed)
    return {
        "open": len([t for t in trades if t["status"] in ("open", "pending")]),
        "closed": n,
        "wins": len(wins),
        "losses": n - len(wins),
        "win_rate": round(len(wins) / n * 100, 1) if n else 0,
        "total_r": round(sum(rs), 2),
        "expectancy_r": round(sum(rs) / n, 2) if n else 0,
        "pnl_usdt": round(sum(t.get("pnl_usdt") or 0 for t in closed), 2),
        "avg_targets_hit": round(sum(t.get("targets_hit") or 0 for t in closed) / n, 1) if n else 0,
    }


# ── Paper-trade simulator ─────────────────────────────────

def create_sim_trade(signal_id: int | None, asset: str, direction: str,
                     entry: float, sl: float, tp1: float) -> dict | None:
    """Open a virtual trade (the AI-approved-signals bot). Skips invalid geometry."""
    if not entry or not sl or not tp1 or entry == sl:
        return None
    with conn() as c:
        # One sim per signal — don't double-open.
        if signal_id and c.execute("SELECT 1 FROM sim_trades WHERE signal_id=?", (signal_id,)).fetchone():
            return None
        cur = c.execute(
            """INSERT INTO sim_trades (signal_id, asset, direction, entry, sl, tp1, opened_at)
               VALUES (?,?,?,?,?,?,?)""",
            (signal_id, asset.upper(), direction, entry, sl, tp1, utcnow()),
        )
        row = c.execute("SELECT * FROM sim_trades WHERE id=?", (cur.lastrowid,)).fetchone()
        return row_to_dict(row)


def list_sim_trades(limit: int = 200) -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in
                c.execute("SELECT * FROM sim_trades ORDER BY opened_at DESC LIMIT ?", (limit,)).fetchall()]


def open_sim_trades() -> list[dict]:
    with conn() as c:
        return [row_to_dict(r) for r in
                c.execute("SELECT * FROM sim_trades WHERE status='open'").fetchall()]


def close_sim_trade(sim_id: int, exit_price: float, outcome: str) -> dict | None:
    with conn() as c:
        t = c.execute("SELECT * FROM sim_trades WHERE id=? AND status='open'", (sim_id,)).fetchone()
        if not t:
            return None
        sign = 1 if t["direction"] == "long" else -1
        pnl_pct = round(sign * (exit_price - t["entry"]) / t["entry"] * 100, 3)
        risk_pct = abs(t["entry"] - t["sl"]) / t["entry"] * 100
        r_mult = round(pnl_pct / risk_pct, 2) if risk_pct else None
        c.execute(
            """UPDATE sim_trades SET status='closed', exit_price=?, outcome=?, pnl_pct=?,
               r_multiple=?, closed_at=? WHERE id=?""",
            (exit_price, outcome, pnl_pct, r_mult, utcnow(), sim_id),
        )
        return row_to_dict(c.execute("SELECT * FROM sim_trades WHERE id=?", (sim_id,)).fetchone())


def sim_stats() -> dict:
    sims = list_sim_trades(1000)
    closed = [t for t in sims if t["status"] == "closed"]
    wins = [t for t in closed if t["outcome"] == "win"]
    rmults = [t["r_multiple"] for t in closed if t["r_multiple"] is not None]
    n = len(closed)
    return {
        "open": len([t for t in sims if t["status"] == "open"]),
        "closed": n,
        "wins": len(wins),
        "losses": n - len(wins),
        "win_rate": round(len(wins) / n * 100, 1) if n else 0,
        "total_r": round(sum(rmults), 2) if rmults else 0,
        "expectancy_r": round(sum(rmults) / len(rmults), 2) if rmults else 0,
        "total_pnl_pct": round(sum(t["pnl_pct"] or 0 for t in closed), 2),
    }


def budget_summary(month: str) -> dict:
    txs = list_transactions(month)
    income = round(sum(t["amount"] for t in txs if t["kind"] == "income"), 2)
    expenses = round(sum(t["amount"] for t in txs if t["kind"] == "expense"), 2)
    by_category: dict[str, float] = {}
    for t in txs:
        if t["kind"] == "expense":
            by_category[t["category"]] = round(by_category.get(t["category"], 0) + t["amount"], 2)
    limits = get_budgets()
    categories = [
        {"category": cat,
         "spent": max(0, by_category.get(cat, 0)),
         "limit": limits.get(cat)}
        for cat in sorted(set(by_category) | set(limits))
    ]
    return {
        "month": month,
        "income": income,
        "expenses": expenses,
        "net": round(income - expenses, 2),
        "savings_rate": round((income - expenses) / income * 100, 1) if income > 0 else 0,
        "categories": categories,
        "transactions": txs,
        "count": len(txs),
        "recent_income": recent_income(),
    }
