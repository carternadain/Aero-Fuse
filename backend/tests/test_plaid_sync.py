"""Plaid: link, review and save, with Plaid itself faked."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

SECS = [
    {"security_id": "s-aapl", "ticker_symbol": "AAPL", "type": "equity", "name": "Apple"},
    {"security_id": "s-voo", "ticker_symbol": "VOO", "type": "etf", "name": "Vanguard S&P 500"},
    {"security_id": "s-cash", "ticker_symbol": "CUR:USD", "type": "cash", "is_cash_equivalent": True, "name": "Cash"},
    {"security_id": "s-btc", "ticker_symbol": "CUR:BTC", "type": "cryptocurrency", "is_cash_equivalent": True, "name": "Bitcoin"},
    {"security_id": "s-opt", "ticker_symbol": None, "type": "derivative", "name": "AMZN call",
     "option_contract": {"contract_type": "call", "expiration_date": "2027-12-17", "strike_price": 260,
                         "underlying_security_ticker": "AMZN"}},
]
HOLD = [
    {"account_id": "rh", "security_id": "s-aapl", "quantity": 6, "cost_basis": 600, "institution_value": 1200},
    {"account_id": "rh", "security_id": "s-aapl", "quantity": 4, "cost_basis": 400, "institution_value": 800},
    {"account_id": "rh", "security_id": "s-cash", "quantity": 847, "institution_value": 847},
    {"account_id": "rh", "security_id": "s-opt", "quantity": 200, "cost_basis": 3000, "institution_value": 5000},
    {"account_id": "roth", "security_id": "s-voo", "quantity": 3, "cost_basis": 1500, "institution_value": 1800},
    {"account_id": "rh", "security_id": "s-btc", "quantity": 0.5, "cost_basis": 20000, "institution_value": 45000},
]


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_PASSWORD_HASH", raising=False)
    monkeypatch.setenv("PLAID_CLIENT_ID", "cid")
    monkeypatch.setenv("PLAID_SECRET", "sec")
    monkeypatch.setenv("PLAID_ENV", "production")
    import backup
    import db
    import plaid_sync
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "terminal.db")
    monkeypatch.setattr(backup, "BACKUP_DIR", tmp_path / "backups")
    db.init_db()
    calls = []

    def fake(path, body):
        calls.append(path)
        if path == "/link/token/create":
            return {"link_token": "link-1", "_req": body}
        if path == "/item/public_token/exchange":
            return {"item_id": "item-rh", "access_token": "access-secret"}
        if path in ("/accounts/get", "/accounts/balance/get"):
            return {"accounts": [
                {"account_id": "rh", "name": "Individual", "mask": "1111", "type": "investment", "subtype": "brokerage",
                 "balances": {"current": 9999}},
                {"account_id": "roth", "name": "Roth IRA", "mask": "2222", "type": "investment", "subtype": "roth",
                 "balances": {"current": 1800}},
                {"account_id": "chk", "name": "Checking", "mask": "3333", "type": "depository", "subtype": "checking",
                 "balances": {"current": 5123.45, "available": 5000}},
                {"account_id": "cc", "name": "Card", "mask": "4444", "type": "credit", "subtype": "credit card",
                 "balances": {"current": 250.5}},
            ]}
        if path == "/investments/holdings/get":
            return {"holdings": HOLD, "securities": SECS}
        if path == "/item/remove":
            return {}
        raise AssertionError(path)

    monkeypatch.setattr(plaid_sync, "call", fake)
    from fastapi.testclient import TestClient
    import main
    c = TestClient(main.app)
    c.calls = calls
    return c


def test_occ_symbol():
    import plaid_sync
    assert plaid_sync.occ_symbol({"contract_type": "put", "expiration_date": "2029-01-19", "strike_price": 7.5,
                                  "underlying_security_ticker": "SOFI"}) == "SOFI290119P00007500"


def test_positions_skip_cash_and_count_contracts():
    import plaid_sync
    rows = {r["symbol"]: r for r in plaid_sync.positions(HOLD, SECS)["rh"]["rows"]}
    assert rows["AAPL"]["qty"] == 10 and rows["AAPL"]["cost_basis"] == 100
    assert rows["AMZN271217C00260000"]["qty"] == 2 and rows["AMZN271217C00260000"]["kind"] == "option"
    assert rows["AMZN271217C00260000"]["cost_basis"] == 15  # per option share, like Aero stores it
    assert rows["BTC"]["kind"] == "crypto"
    assert "USD" not in rows
    assert plaid_sync.positions(HOLD, SECS)["rh"]["cash"] == 847


def test_status_hides_tokens_and_guesses_targets(client):
    import db
    db.create_holding({"symbol": "AAPL", "kind": "stock", "qty": 8, "cost_basis": 90, "label": "Robinhood Investing"})
    db.create_holding({"symbol": "VOO", "kind": "stock", "qty": 2, "cost_basis": None, "label": "Robinhood Roth IRA"})
    db.create_account({"name": "SoFi Banking", "kind": "asset", "balance": 5000})
    r = client.post("/api/plaid/exchange", json={"public_token": "pub", "institution": "Robinhood", "kind": "invest"})
    assert r.status_code == 200, r.text
    st = r.json()
    assert "access-secret" not in r.text
    assert st["used"] == 1
    accs = {a["account_id"]: a for a in st["items"][0]["accounts"]}
    assert accs["rh"]["label"] == "Robinhood Investing"
    assert accs["roth"]["label"] == "Robinhood Roth IRA"
    assert accs["chk"]["target"] == "balance" and accs["chk"]["aero_account_id"] is None  # "Robinhood" ≠ SoFi


def test_preview_then_apply(client):
    import db
    keep = db.create_holding({"symbol": "AAPL", "kind": "stock", "qty": 8, "cost_basis": 90, "label": "Robinhood Investing"})
    sold = db.create_holding({"symbol": "RDW", "kind": "stock", "qty": 50, "cost_basis": 9, "label": "Robinhood Investing"})
    db.create_holding({"symbol": "VOO", "kind": "stock", "qty": 3, "cost_basis": None, "label": "Robinhood Roth IRA"})
    client.post("/api/plaid/exchange", json={"public_token": "pub", "institution": "Robinhood"})
    pv = client.get("/api/plaid/preview").json()
    by = {a["label"]: a for a in pv["accounts"]}
    inv = by["Robinhood Investing"]
    rows = {r["symbol"]: r for r in inv["rows"]}
    assert rows["AAPL"]["status"] == "update" and rows["AAPL"]["cost_basis"] is None  # Aero's cost kept
    assert rows["BTC"]["status"] == "new"
    assert rows["AMZN271217C00260000"]["display"] == "AMZN $260C 12/17/27"
    assert inv["missing"] == [{"id": sold["id"], "symbol": "RDW", "kind": "stock", "display": "RDW", "qty": 50, "remove": True}]
    assert inv["cash_skipped"] == 847
    roth = {r["symbol"]: r for r in by["Robinhood Roth IRA"]["rows"]}
    assert roth["VOO"]["status"] == "update" and roth["VOO"]["cost_basis"] == 500  # Aero had none
    bal = {b["account_ids"][0]: b for b in pv["balances"]}
    assert bal["chk"]["new"] == 5123.45 and bal["cc"]["kind"] == "liability"
    assert "rh" not in bal  # a brokerage balance never becomes an account

    body = {"holdings": [{"label": a["label"],
                          "rows": [r for r in a["rows"] if r["status"] != "same"],
                          "remove": [m["id"] for m in a["missing"] if m["remove"]]} for a in pv["accounts"]],
            "balances": [{"account_ids": b["account_ids"], "balance": b["new"]} for b in pv["balances"]]}
    r = client.post("/api/plaid/apply", json=body)
    assert r.status_code == 200, r.text
    assert r.json() == {"updated": 2, "added": 2, "removed": 1, "balances": 2}
    held = {(h["symbol"], h["label"]): h for h in db.list_holdings()}
    assert held[("AAPL", "Robinhood Investing")]["qty"] == 10 and held[("AAPL", "Robinhood Investing")]["cost_basis"] == 90
    assert ("RDW", "Robinhood Investing") not in held
    names = {a["name"]: a for a in db.list_accounts()}
    assert names["Robinhood Checking"]["balance"] == 5123.45
    assert names["Robinhood Card"]["kind"] == "liability"
    # A second sync updates the same accounts instead of making new ones.
    client.post("/api/plaid/apply", json={"balances": [{"account_ids": ["chk"], "balance": 10}]})
    assert len([a for a in db.list_accounts() if a["name"] == "Robinhood Checking"]) == 1


def test_proxy_holdings_are_kept_by_default(client):
    import db
    db.create_holding({"symbol": "VTI", "kind": "stock", "qty": 1, "label": "Robinhood Investing", "note": "stands in for a 401k fund"})
    client.post("/api/plaid/exchange", json={"public_token": "pub", "institution": "Robinhood"})
    inv = {a["label"]: a for a in client.get("/api/plaid/preview").json()["accounts"]}["Robinhood Investing"]
    assert inv["missing"][0]["remove"] is False


def test_slots_run_out_and_remove_keeps_data(client):
    import db
    db.set_setting("plaid_links_made", "10")
    assert client.post("/api/plaid/link-token", json={"kind": "invest"}).status_code == 409
    db.set_setting("plaid_links_made", "0")
    client.post("/api/plaid/exchange", json={"public_token": "pub", "institution": "Robinhood"})
    assert client.delete("/api/plaid/items/item-rh").json()["items"] == []
    assert "/item/remove" in client.calls
    assert client.get("/api/plaid/status").json()["used"] == 1


def test_not_configured(client, monkeypatch):
    monkeypatch.delenv("PLAID_SECRET")
    assert client.get("/api/plaid/status").json()["configured"] is False
    assert client.post("/api/plaid/link-token", json={}).status_code == 400


def test_two_linked_accounts_add_up_in_one_aero_account(client):
    import db
    sofi = db.create_account({"name": "Robinhood Cash", "kind": "asset", "balance": 1})
    client.post("/api/plaid/exchange", json={"public_token": "pub", "institution": "Robinhood"})
    client.patch("/api/plaid/accounts/rh", json={"target": "balance", "aero_account_id": sofi["id"]})
    client.patch("/api/plaid/accounts/chk", json={"target": "balance", "aero_account_id": sofi["id"]})
    pv = client.get("/api/plaid/preview").json()
    one = [b for b in pv["balances"] if b["aero_account_id"] == sofi["id"]][0]
    assert sorted(one["account_ids"]) == ["chk", "rh"] and one["new"] == 5123.45 + 9999
    r = client.post("/api/plaid/apply", json={"balances": [{"account_ids": one["account_ids"], "balance": one["new"]}]})
    assert r.json()["balances"] == 1
    assert {a["name"]: a["balance"] for a in db.list_accounts()}["Robinhood Cash"] == 15122.45


def test_robinhood_sends_option_contracts_not_shares():
    import plaid_sync
    # What Robinhood really sent for the BE 1/19/29 $165 call: price and value per contract.
    holds = [{"account_id": "rh", "security_id": "s-opt", "quantity": 1, "institution_price": 11550,
              "institution_value": 11550, "cost_basis": 9025}]
    row = plaid_sync.positions(holds, SECS)["rh"]["rows"][0]
    assert row["qty"] == 1 and row["cost_basis"] == 90.25
    # Per-share price with contracts.
    holds = [{"account_id": "rh", "security_id": "s-opt", "quantity": 1, "institution_price": 51,
              "institution_value": 5100, "cost_basis": 4200}]
    row = plaid_sync.positions(holds, SECS)["rh"]["rows"][0]
    assert row["qty"] == 1 and row["cost_basis"] == 42
    # Plaid's documented form, contracts x 100, still works.
    holds = [{"account_id": "rh", "security_id": "s-opt", "quantity": 300, "institution_price": 51,
              "institution_value": 15300, "cost_basis": 12600}]
    row = plaid_sync.positions(holds, SECS)["rh"]["rows"][0]
    assert row["qty"] == 3 and row["cost_basis"] == 42


def test_option_cost_saved_per_contract_gets_fixed():
    import plaid_sync
    p = plaid_sync.plan([{"symbol": "HOOD270115C00150000", "kind": "option", "qty": 1, "cost_basis": 42, "value": 5100}],
                        [{"id": 1, "symbol": "HOOD270115C00150000", "kind": "option", "qty": 0.01, "cost_basis": 4200, "note": ""}], False)
    r = p["rows"][0]
    assert r["status"] == "update" and r["qty"] == 1 and r["cost_basis"] == 42


def test_negative_brokerage_cash_updates_the_margin_debt(client, monkeypatch):
    import db
    import plaid_sync
    debt = db.create_account({"name": "Robinhood Investing margin", "category": "loan", "kind": "liability", "balance": 8300})
    owed = [h for h in HOLD if h["security_id"] != "s-cash"] + [
        {"account_id": "rh", "security_id": "s-cash", "quantity": -8351.2, "institution_value": -8351.2}]
    real = plaid_sync.call
    monkeypatch.setattr(plaid_sync, "call", lambda path, body: {"holdings": owed, "securities": SECS}
                        if path == "/investments/holdings/get" else real(path, body))
    client.post("/api/plaid/exchange", json={"public_token": "pub", "institution": "Robinhood"})
    pv = client.get("/api/plaid/preview").json()
    m = [b for b in pv["balances"] if b["key"] == f"margin:{debt['id']}"][0]
    assert m["old"] == 8300 and m["new"] == 8351.2
    r = client.post("/api/plaid/apply", json={"balances": [{"margin_account_id": debt["id"], "balance": m["new"]}]})
    assert r.json()["balances"] == 1
    assert {a["name"]: a["balance"] for a in db.list_accounts()}["Robinhood Investing margin"] == 8351.2


def test_a_card_is_never_guessed_into_the_margin_debt():
    import plaid_sync
    aero = [{"id": 9, "name": "Robinhood Investing margin", "kind": "liability"}]
    assert plaid_sync.guess_balance_account("Robinhood", "liability", aero) is None


def test_card_saved_onto_margin_debt_is_unhooked(client):
    import db
    debt = db.create_account({"name": "Robinhood Investing margin", "category": "loan", "kind": "liability", "balance": 2135.15})
    client.post("/api/plaid/exchange", json={"public_token": "pub", "institution": "Robinhood"})
    with db.conn() as c:  # what the first version did
        c.execute("UPDATE plaid_accounts SET aero_account_id=? WHERE account_id='cc'", (debt["id"],))
    cc = [a for a in client.get("/api/plaid/status").json()["items"][0]["accounts"] if a["account_id"] == "cc"][0]
    assert cc["aero_account_id"] is None and cc["target"] == "balance"


def test_first_sync_option_rows_are_repaired():
    """The live rows after the first sync: 0.01 contracts with the whole contract cost."""
    import plaid_sync
    holds = [{"account_id": "rh", "security_id": "s-opt", "quantity": 1, "institution_price": 11550,
              "institution_value": 11550, "cost_basis": 9025}]
    rows = plaid_sync.positions(holds, SECS)["rh"]["rows"]
    p = plaid_sync.plan(rows, [{"id": 53, "symbol": rows[0]["symbol"], "kind": "option", "qty": 0.01,
                                "cost_basis": 9025.0, "note": ""}], False)
    r = p["rows"][0]
    assert r["status"] == "update" and r["qty"] == 1 and r["cost_basis"] == 90.25
