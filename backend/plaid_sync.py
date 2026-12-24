"""Plaid: link a brokerage, bank or card once, then pull its holdings and balances on demand.

Nothing is saved straight from Plaid. `/api/plaid/preview` lists what would change, the app shows
it for review, and `/api/plaid/apply` saves only what was kept, after copying the database (the
same path as a pasted holdings list).

Keys come from `.env`: PLAID_CLIENT_ID, PLAID_SECRET and PLAID_ENV (production by default, which
is what Plaid's free Trial plan uses; `sandbox` for test logins). Access tokens stay in the
database and are never sent to the browser.

Rules carried over from how Aero is used:
- Cash inside a brokerage is skipped (Robinhood cash there is margin, not your money). When it
  is negative (margin owed) and Aero has a debt named like "<account> margin", that debt is updated.
- A brokerage's balance never becomes an Aero account; its holdings are what count.
- Cost basis already in Aero is kept. Plaid's fills in only where Aero has none.
"""

import os
import re
from collections import defaultdict
from datetime import date

import requests
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

import backup
import db
import demo

router = APIRouter()

HOSTS = {"production": "https://production.plaid.com", "sandbox": "https://sandbox.plaid.com"}
TRIAL_LIMIT = 10  # Trial plan: 10 logins in total; removing one doesn't give its slot back
LINK_JS = "https://cdn.plaid.com/link/v2/stable/link-initialize.js"


class PlaidError(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code, self.message = code, message


def env() -> str:
    e = os.getenv("PLAID_ENV", "production").strip().lower()
    return e if e in HOSTS else "production"


def configured() -> bool:
    return bool(os.getenv("PLAID_CLIENT_ID", "").strip() and os.getenv("PLAID_SECRET", "").strip())


def call(path: str, body: dict) -> dict:
    """POST to Plaid. Raises PlaidError with Plaid's own code (e.g. ITEM_LOGIN_REQUIRED)."""
    payload = {"client_id": os.getenv("PLAID_CLIENT_ID", "").strip(),
               "secret": os.getenv("PLAID_SECRET", "").strip(), **body}
    try:
        r = requests.post(HOSTS[env()] + path, json=payload, timeout=45)
    except requests.RequestException as e:
        raise PlaidError("NETWORK", f"Couldn't reach Plaid: {e.__class__.__name__}")
    data = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    if r.status_code != 200:
        raise PlaidError(data.get("error_code") or str(r.status_code),
                         data.get("display_message") or data.get("error_message") or r.reason)
    return data


# ── Storage ───────────────────────────────────────────────

def ensure_tables() -> None:
    with db.conn() as c:
        c.execute("""CREATE TABLE IF NOT EXISTS plaid_items (
                        item_id TEXT PRIMARY KEY,
                        access_token TEXT NOT NULL,
                        institution TEXT DEFAULT '',
                        institution_id TEXT DEFAULT '',
                        kind TEXT DEFAULT 'invest',        -- invest | bank (which Link was opened)
                        created_at TEXT NOT NULL,
                        last_sync TEXT,
                        error TEXT)""")
        c.execute("""CREATE TABLE IF NOT EXISTS plaid_accounts (
                        account_id TEXT PRIMARY KEY,
                        item_id TEXT NOT NULL,
                        name TEXT DEFAULT '',
                        mask TEXT DEFAULT '',
                        type TEXT DEFAULT '',              -- investment | depository | credit | loan | other
                        subtype TEXT DEFAULT '',
                        target TEXT DEFAULT 'skip' CHECK (target IN ('holdings','balance','skip')),
                        label TEXT DEFAULT '',             -- holdings: the Aero account label
                        aero_account_id INTEGER)           -- balance: the Aero account (NULL = make one)""")
        # A margin debt is fed only by its brokerage's negative cash. Undo any card or loan that an
        # earlier version pointed at one, so it gets its own account on the next sync.
        c.execute("""UPDATE plaid_accounts SET aero_account_id=NULL
                     WHERE type IN ('credit','loan') AND aero_account_id IN
                       (SELECT id FROM accounts WHERE lower(name) LIKE '%margin%')""")


def items() -> list[dict]:
    ensure_tables()
    with db.conn() as c:
        its = [db.row_to_dict(r) for r in c.execute("SELECT * FROM plaid_items ORDER BY created_at")]
        accs = [db.row_to_dict(r) for r in c.execute("SELECT * FROM plaid_accounts ORDER BY name")]
    for it in its:
        it["accounts"] = [a for a in accs if a["item_id"] == it["item_id"]]
    return its


def used_slots() -> int:
    """Logins ever linked here. Removing one doesn't give the slot back on the Trial plan."""
    return int(db.get_setting("plaid_links_made") or 0)


# ── Guessing where a Plaid account goes ───────────────────

LIABILITY_TYPES = {"credit": "credit_card", "loan": "loan"}


def guess_label(institution: str, name: str, subtype: str, labels: list[str]) -> str:
    """Pick the Aero holdings account that is most likely this one, else make up a name."""
    inst = (institution or "").split()[0].lower() if institution else ""
    want = ("roth" if "roth" in (subtype + " " + name).lower()
            else "crypto" if "crypto" in (subtype + " " + name).lower()
            else "401" if "401" in (subtype + " " + name).lower() else "")
    mine = [l for l in labels if inst and inst in l.lower()]
    if want:
        hit = [l for l in mine if want in l.lower()]
        if hit:
            return hit[0]
    else:
        plain = [l for l in mine if not any(w in l.lower() for w in ("roth", "ira", "crypto", "401"))]
        if plain:
            return plain[0]
    base = institution or "Linked"
    tail = {"roth": "Roth IRA", "crypto": "Crypto", "401": "401(k)"}.get(want) or (name or "Investing")
    return f"{base} {tail}".strip()


def guess_balance_account(institution: str, kind: str, aero_accounts: list[dict]) -> int | None:
    inst = (institution or "").split()[0].lower() if institution else ""
    # A margin debt is fed by the brokerage's own cash, never by a card or a loan.
    hits = [a for a in aero_accounts if inst and inst in a["name"].lower() and a["kind"] == kind
            and "margin" not in a["name"].lower()]
    return hits[0]["id"] if len(hits) == 1 else None


def default_target(acc: dict, institution: str, labels: list[str], aero_accounts: list[dict]) -> dict:
    t = acc.get("type") or ""
    if t == "investment":
        return {"target": "holdings", "label": guess_label(institution, acc.get("name", ""), acc.get("subtype") or "", labels),
                "aero_account_id": None}
    if t in ("depository", "credit", "loan"):
        kind = "asset" if t == "depository" else "liability"
        return {"target": "balance", "label": "", "aero_account_id": guess_balance_account(institution, kind, aero_accounts)}
    return {"target": "skip", "label": "", "aero_account_id": None}


# ── Turning Plaid holdings into Aero positions ────────────

def _clean_ticker(t: str | None) -> str:
    s = (t or "").strip().upper()
    s = re.sub(r"^CUR:", "", s)
    return re.sub(r"-USD$", "", s)


def occ_symbol(oc: dict) -> str | None:
    """Plaid's option_contract -> Aero's OCC symbol, e.g. AMZN271217C00260000."""
    try:
        under = _clean_ticker(oc.get("underlying_security_ticker"))
        exp = date.fromisoformat(oc["expiration_date"])
        cp = "C" if (oc.get("contract_type") or "").lower() == "call" else "P"
        strike = round(float(oc["strike_price"]) * 1000)
    except (KeyError, TypeError, ValueError):
        return None
    if not re.fullmatch(r"[A-Z.]{1,6}", under):
        return None
    return f"{under}{exp:%y%m%d}{cp}{strike:08d}"


def display(symbol: str) -> str:
    """AMZN271217C00260000 -> 'AMZN $260C 12/17/27'."""
    m = re.fullmatch(r"([A-Z.]{1,6})(\d{2})(\d{2})(\d{2})([CP])(\d{8})", symbol)
    if not m:
        return symbol
    root, yy, mm, dd, cp, k = m.groups()
    return f"{root} ${int(k) / 1000:g}{cp} {int(mm)}/{int(dd)}/{yy}"


def contracts(qty: float, price: float | None, value: float | None) -> float:
    """How many contracts a Plaid option row is. Plaid's docs say quantity is "typically contracts
    x 100" with a per-share price, but Robinhood sends contracts with a per-contract price (1 contract,
    price 11550, value 11550). A value of qty x price x 100 means the quantity is contracts; otherwise
    only a whole number of hundreds reads as shares."""
    if price and value and qty and abs(value - qty * price * 100) < abs(value - qty * price):
        return qty
    whole_hundreds = abs(qty) >= 100 and abs(qty / 100 - round(qty / 100)) < 1e-9
    return qty / 100 if whole_hundreds else qty


def positions(holdings: list[dict], securities: list[dict]) -> dict[str, dict]:
    """Per Plaid account: {"rows": [{symbol, kind, qty, cost_basis, value}], "unmatched": [...],
    "cash": total skipped}. Lots of one security in one account are added together."""
    secs = {s["security_id"]: s for s in securities}
    sums: dict[tuple, dict] = {}
    for h in holdings:
        k = (h["account_id"], h["security_id"])
        s = sums.setdefault(k, {"qty": 0.0, "cost": 0.0, "cost_known": True, "value": 0.0, "price": None})
        s["qty"] += h.get("quantity") or 0
        if h.get("institution_price"):
            s["price"] = h["institution_price"]
        s["value"] += h.get("institution_value") or 0
        if h.get("cost_basis") is None:
            s["cost_known"] = False
        else:
            s["cost"] += h["cost_basis"]
    out: dict[str, dict] = defaultdict(lambda: {"rows": [], "unmatched": [], "cash": 0.0})
    for (acc, sid), s in sums.items():
        sec = secs.get(sid) or {}
        typ = (sec.get("type") or "").lower()
        bucket = out[acc]
        if typ == "cash" or (sec.get("is_cash_equivalent") and typ not in ("cryptocurrency", "equity", "etf")):
            bucket["cash"] += s["value"]
            continue
        if abs(s["qty"]) < 1e-9:
            continue
        per = s["cost"] / s["qty"] if s["cost_known"] and s["cost"] > 0 else None
        if typ == "derivative" and sec.get("option_contract"):
            sym, kind, qty = occ_symbol(sec["option_contract"]), "option", contracts(s["qty"], s["price"], s["value"])
            per = s["cost"] / (qty * 100) if s["cost_known"] and s["cost"] > 0 else None  # per share, like Aero
        elif typ == "cryptocurrency":
            sym, kind, qty = _clean_ticker(sec.get("ticker_symbol")), "crypto", s["qty"]
        else:
            sym, kind, qty = _clean_ticker(sec.get("ticker_symbol")), "stock", s["qty"]
        if not sym or not re.fullmatch(r"[A-Z0-9.\-]{1,25}", sym):
            bucket["unmatched"].append({"name": sec.get("name") or "Unnamed", "value": round(s["value"], 2)})
            continue
        bucket["rows"].append({"symbol": sym, "kind": kind, "qty": round(qty, 8),
                               "cost_basis": round(per, 6) if per else None, "value": round(s["value"], 2)})
    return out


def plan(rows: list[dict], held: list[dict], unmatched: bool) -> dict:
    """Compare Plaid's list for one Aero account with what Aero holds there."""
    have = {(h["symbol"].upper(), h["kind"]): h for h in held}
    changes, seen = [], set()
    for p in rows:
        key = (p["symbol"], p["kind"])
        if key in seen:
            continue
        seen.add(key)
        h = have.get(key)
        cost = p["cost_basis"] if (h is None or h.get("cost_basis") is None) else None
        if (h and p["kind"] == "option" and p["cost_basis"] and h.get("cost_basis")
                and 95 <= h["cost_basis"] / p["cost_basis"] <= 105):
            cost = p["cost_basis"]  # saved per contract by an earlier sync; Aero keeps it per share
        if h is None:
            status = "new"
        elif abs(h["qty"] - p["qty"]) > 1e-6 or cost is not None:
            status = "update"
        else:
            status = "same"
        changes.append({"id": h["id"] if h else None, "symbol": p["symbol"], "kind": p["kind"], "display": display(p["symbol"]),
                        "qty": p["qty"], "old_qty": h["qty"] if h else None, "cost_basis": cost,
                        "value": p.get("value"), "status": status})
    missing = [{"id": h["id"], "symbol": h["symbol"], "kind": h["kind"], "display": display(h["symbol"]), "qty": h["qty"],
                # A proxy (it has a note) or a list with unnamed funds can't prove a sale.
                "remove": not unmatched and not (h.get("note") or "").strip()}
               for k, h in have.items() if k not in seen]
    return {"rows": changes, "missing": missing}


# ── Routes ────────────────────────────────────────────────

def _guard():
    if demo.on():
        raise HTTPException(403, "Plaid is off in the demo.")
    if not configured():
        raise HTTPException(400, "Add PLAID_CLIENT_ID and PLAID_SECRET to the server's .env, then restart it.")


def _plaid_fail(e: PlaidError):
    raise HTTPException(502, {"code": e.code, "message": e.message})


@router.get("/api/plaid/status")
def status():
    if demo.on():
        return {"configured": False, "demo": True, "items": []}
    its = items() if configured() else []
    for it in its:
        it.pop("access_token", None)
    labels = sorted({h["label"] for h in db.list_holdings() if h.get("label")})
    return {"configured": configured(), "env": env(), "used": used_slots(),
            "limit": TRIAL_LIMIT if env() == "production" else None,
            "items": its, "labels": labels, "link_js": LINK_JS,
            "aero_accounts": [{"id": a["id"], "name": a["name"], "kind": a["kind"]} for a in db.list_accounts()]}


class LinkIn(BaseModel):
    kind: str = "invest"          # invest | bank
    item_id: str | None = None    # sign in again to this one (update mode, uses no new slot)


@router.post("/api/plaid/link-token")
def link_token(body: LinkIn):
    _guard()
    req = {"client_name": "Aero", "language": "en", "country_codes": ["US"],
           "user": {"client_user_id": "aero-owner"}}
    if body.item_id:
        tok = _token(body.item_id)
        req["access_token"] = tok
    else:
        limit = TRIAL_LIMIT if env() == "production" else None
        if limit and used_slots() >= limit:
            raise HTTPException(409, "All 10 free Plaid connections are used.")
        if body.kind == "bank":
            req["products"] = ["transactions"]
            req["optional_products"] = ["liabilities"]
        else:
            req["products"] = ["investments"]
    if os.getenv("PLAID_REDIRECT_URI", "").strip():
        req["redirect_uri"] = os.getenv("PLAID_REDIRECT_URI").strip()
    try:
        return {"link_token": call("/link/token/create", req)["link_token"]}
    except PlaidError as e:
        _plaid_fail(e)


def _token(item_id: str) -> str:
    ensure_tables()
    with db.conn() as c:
        row = c.execute("SELECT access_token FROM plaid_items WHERE item_id=?", (item_id,)).fetchone()
    if not row:
        raise HTTPException(404, "That connection isn't here any more.")
    return row["access_token"]


class ExchangeIn(BaseModel):
    public_token: str
    kind: str = "invest"
    institution: str = ""
    institution_id: str = ""


@router.post("/api/plaid/exchange")
def exchange(body: ExchangeIn):
    _guard()
    try:
        ex = call("/item/public_token/exchange", {"public_token": body.public_token})
        accs = call("/accounts/get", {"access_token": ex["access_token"]})["accounts"]
    except PlaidError as e:
        _plaid_fail(e)
    ensure_tables()
    db.set_setting("plaid_links_made", str(used_slots() + 1))
    labels = sorted({h["label"] for h in db.list_holdings() if h.get("label")})
    aero = db.list_accounts()
    with db.conn() as c:
        c.execute("INSERT OR REPLACE INTO plaid_items (item_id, access_token, institution, institution_id, kind, created_at)"
                  " VALUES (?,?,?,?,?,?)", (ex["item_id"], ex["access_token"], body.institution.strip()[:80],
                                            body.institution_id[:80], "bank" if body.kind == "bank" else "invest", db.utcnow()))
        for a in accs:
            t = default_target(a, body.institution, labels, aero)
            c.execute("INSERT OR REPLACE INTO plaid_accounts (account_id, item_id, name, mask, type, subtype, target, label, aero_account_id)"
                      " VALUES (?,?,?,?,?,?,?,?,?)",
                      (a["account_id"], ex["item_id"], a.get("official_name") or a.get("name") or "", a.get("mask") or "",
                       a.get("type") or "", a.get("subtype") or "", t["target"], t["label"], t["aero_account_id"]))
    return status()


@router.post("/api/plaid/items/{item_id}/relinked")
def relinked(item_id: str):
    """After signing in again: clear the error and pick up any new accounts."""
    _guard()
    try:
        accs = call("/accounts/get", {"access_token": _token(item_id)})["accounts"]
    except PlaidError as e:
        _plaid_fail(e)
    have = {a["account_id"] for it in items() for a in it["accounts"]}
    inst = next((it["institution"] for it in items() if it["item_id"] == item_id), "")
    labels = sorted({h["label"] for h in db.list_holdings() if h.get("label")})
    with db.conn() as c:
        c.execute("UPDATE plaid_items SET error=NULL WHERE item_id=?", (item_id,))
        for a in accs:
            if a["account_id"] in have:
                continue
            t = default_target(a, inst, labels, db.list_accounts())
            c.execute("INSERT INTO plaid_accounts (account_id, item_id, name, mask, type, subtype, target, label, aero_account_id)"
                      " VALUES (?,?,?,?,?,?,?,?,?)",
                      (a["account_id"], item_id, a.get("official_name") or a.get("name") or "", a.get("mask") or "",
                       a.get("type") or "", a.get("subtype") or "", t["target"], t["label"], t["aero_account_id"]))
    return status()


class TargetIn(BaseModel):
    target: str
    label: str = ""
    aero_account_id: int | None = None


@router.patch("/api/plaid/accounts/{account_id}")
def set_target(account_id: str, body: TargetIn):
    _guard()
    if body.target not in ("holdings", "balance", "skip"):
        raise HTTPException(400, "target is holdings, balance or skip")
    if body.target == "holdings" and not body.label.strip():
        raise HTTPException(400, "Name the Aero account these holdings go in.")
    ensure_tables()
    with db.conn() as c:
        n = c.execute("UPDATE plaid_accounts SET target=?, label=?, aero_account_id=? WHERE account_id=?",
                      (body.target, body.label.strip()[:80], body.aero_account_id, account_id)).rowcount
    if not n:
        raise HTTPException(404, "That account isn't linked.")
    return status()


@router.delete("/api/plaid/items/{item_id}")
def remove_item(item_id: str):
    """Disconnect at Plaid and forget it here. Holdings and balances already saved stay."""
    _guard()
    tok = _token(item_id)
    try:
        call("/item/remove", {"access_token": tok})
    except PlaidError as e:
        if e.code not in ("ITEM_NOT_FOUND", "INVALID_ACCESS_TOKEN"):
            _plaid_fail(e)
    with db.conn() as c:
        c.execute("DELETE FROM plaid_accounts WHERE item_id=?", (item_id,))
        c.execute("DELETE FROM plaid_items WHERE item_id=?", (item_id,))
    return status()


def _fetch(item: dict) -> dict:
    """Live data for one login: accounts with balances, and holdings when it has any."""
    tok = item["access_token"]
    wants_balance = any(a["target"] == "balance" for a in item["accounts"])
    wants_holdings = any(a["target"] == "holdings" for a in item["accounts"])
    out = {"accounts": [], "holdings": [], "securities": []}
    if wants_balance:
        out["accounts"] = call("/accounts/balance/get", {"access_token": tok})["accounts"]
    if wants_holdings:
        inv = call("/investments/holdings/get", {"access_token": tok})
        out["holdings"], out["securities"] = inv["holdings"], inv["securities"]
    return out


def _set_error(item_id: str, msg: str | None):
    with db.conn() as c:
        c.execute("UPDATE plaid_items SET error=? WHERE item_id=?", (msg, item_id))


@router.get("/api/plaid/preview")
def preview():
    """Everything a sync would change, for review. Saves nothing."""
    _guard()
    held = db.list_holdings()
    aero = {a["id"]: a for a in db.list_accounts()}
    groups: dict[str, dict] = {}
    balances: dict[str, dict] = {}
    errors = []
    for it in items():
        try:
            live = _fetch(it)
        except PlaidError as e:
            _set_error(it["item_id"], e.code)
            errors.append({"item_id": it["item_id"], "institution": it["institution"], "code": e.code, "message": e.message})
            continue
        _set_error(it["item_id"], None)
        per = positions(live["holdings"], live["securities"])
        bal = {a["account_id"]: a for a in live["accounts"]}
        for a in it["accounts"]:
            if a["target"] == "holdings":
                g = groups.setdefault(a["label"], {"label": a["label"], "sources": [], "rows": [], "unmatched": [], "cash": 0.0})
                g["sources"].append(f"{it['institution']} {a['name']}".strip() + (f" ••{a['mask']}" if a["mask"] else ""))
                p = per.get(a["account_id"], {"rows": [], "unmatched": [], "cash": 0.0})
                g["rows"] += p["rows"]; g["unmatched"] += p["unmatched"]; g["cash"] += p["cash"]
            elif a["target"] == "balance" and a["account_id"] in bal:
                b = bal[a["account_id"]]["balances"]
                new = b.get("current") if b.get("current") is not None else b.get("available")
                if new is None:
                    continue
                kind = "asset" if a["type"] == "depository" else "liability"
                cur = aero.get(a["aero_account_id"]) if a["aero_account_id"] else None
                # Several linked accounts can feed one Aero account (checking + savings): they add up.
                key = f"aero:{cur['id']}" if cur else f"new:{a['account_id']}"
                e = balances.setdefault(key, {"key": key, "account_ids": [], "aero_account_id": cur["id"] if cur else None,
                                              "name": cur["name"] if cur else f"{it['institution']} {a['name']}".strip(),
                                              "kind": kind, "old": cur["balance"] if cur else None, "new": 0.0, "parts": []})
                e["account_ids"].append(a["account_id"])
                e["new"] = round(e["new"] + abs(new), 2)
                e["parts"].append(f"{a['name']}" + (f" ••{a['mask']}" if a["mask"] else ""))
    accounts = []
    for label, g in groups.items():
        # The same symbol from two Plaid accounts feeding one Aero account adds up.
        merged: dict[tuple, dict] = {}
        for r in g["rows"]:
            m = merged.get((r["symbol"], r["kind"]))
            if m:
                tot = (m["cost_basis"] or 0) * m["qty"] + (r["cost_basis"] or 0) * r["qty"]
                m["qty"] += r["qty"]; m["value"] = (m["value"] or 0) + (r["value"] or 0)
                m["cost_basis"] = tot / m["qty"] if m["cost_basis"] and r["cost_basis"] else None
            else:
                merged[(r["symbol"], r["kind"])] = dict(r)
        p = plan(list(merged.values()), [h for h in held if (h.get("label") or "") == label], bool(g["unmatched"]))
        margin = margin_account(label, list(aero.values())) if g["cash"] < -0.5 else None
        if margin:
            balances[f"margin:{margin['id']}"] = {
                "key": f"margin:{margin['id']}", "account_ids": [], "margin_account_id": margin["id"],
                "aero_account_id": margin["id"], "name": margin["name"], "kind": "liability",
                "old": margin["balance"], "new": round(-g["cash"], 2), "parts": [f"Margin in {label}"]}
        accounts.append({"label": label, "sources": g["sources"], "unmatched": g["unmatched"],
                         "cash_skipped": round(g["cash"], 2), "margin_tracked": bool(margin), **p})
    return {"accounts": accounts, "balances": list(balances.values()), "errors": errors}


def margin_account(label: str, aero_accounts: list[dict]) -> dict | None:
    """The Aero debt that tracks this brokerage account's margin, e.g. "Robinhood Investing margin"."""
    debts = [a for a in aero_accounts if a["kind"] == "liability" and "margin" in a["name"].lower()]
    exact = [a for a in debts if label.lower() in a["name"].lower()]
    if len(exact) == 1:
        return exact[0]
    first = label.split()[0].lower() if label else ""
    loose = [a for a in debts if first and first in a["name"].lower()]
    return loose[0] if len(loose) == 1 else None


class HoldRow(BaseModel):
    id: int | None = None
    symbol: str
    kind: str = "stock"
    qty: float
    cost_basis: float | None = None


class HoldGroup(BaseModel):
    label: str
    rows: list[HoldRow] = []
    remove: list[int] = []


class BalanceRow(BaseModel):
    account_ids: list[str] = []
    margin_account_id: int | None = None   # margin owed in a brokerage, from its negative cash
    balance: float


class ApplyIn(BaseModel):
    holdings: list[HoldGroup] = []
    balances: list[BalanceRow] = []


@router.post("/api/plaid/apply")
def apply(body: ApplyIn):
    """Save what was kept from the review. Copies the database first."""
    _guard()
    for g in body.holdings:
        for r in g.rows:
            if r.kind not in ("crypto", "stock", "option") or r.qty <= 0:
                raise HTTPException(400, f"{r.symbol}: bad row")
    try:
        backup.before_holdings_update()
    except Exception as e:  # noqa: BLE001
        raise HTTPException(500, f"backup failed, nothing was saved: {e}")
    counts = {"updated": 0, "added": 0, "removed": 0, "balances": 0}
    try:
        for g in body.holdings:
            got = db.import_holdings(g.label, [r.model_dump() for r in g.rows], g.remove)
            for k in ("updated", "added", "removed"):
                counts[k] += got[k]
    except LookupError:
        raise HTTPException(409, "Your holdings changed since the review opened. Nothing more was saved.")
    linked = {a["account_id"]: (a, it) for it in items() for a in it["accounts"]}
    debts = {a["id"]: a for a in db.list_accounts() if a["kind"] == "liability" and "margin" in a["name"].lower()}
    for b in body.balances:
        if b.margin_account_id is not None:
            if b.margin_account_id in debts and b.balance >= 0:
                db.update_account(b.margin_account_id, {"balance": round(b.balance, 2)})
                counts["balances"] += 1
            continue
        found = [linked[i] for i in b.account_ids if i in linked and linked[i][0]["target"] == "balance"]
        if not found:
            continue
        ids = {a["aero_account_id"] for a, _ in found}
        if len(ids) != 1:
            raise HTTPException(409, "Where your linked accounts go changed since the review opened. Open Sync again.")
        aero_id = ids.pop()
        if aero_id and db.update_account(aero_id, {"balance": round(b.balance, 2)}):
            counts["balances"] += 1
            continue
        a, it = found[0]
        kind = "asset" if a["type"] == "depository" else "liability"
        made = db.create_account({"name": f"{it['institution']} {a['name']}".strip()[:80],
                                  "category": LIABILITY_TYPES.get(a["type"], "cash"), "kind": kind,
                                  "balance": round(b.balance, 2)})
        with db.conn() as c:
            c.execute("UPDATE plaid_accounts SET aero_account_id=? WHERE account_id=?", (made["id"], a["account_id"]))
        counts["balances"] += 1
    with db.conn() as c:
        c.execute("UPDATE plaid_items SET last_sync=? WHERE error IS NULL", (db.utcnow(),))
    return counts
