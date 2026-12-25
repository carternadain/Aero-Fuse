"""Toobit futures: import, P&L report, tax file, Tax Center line and the API sync (Toobit faked)."""
import csv
import io
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

# 2026-01-01 00:30 Phoenix = 07:30 UTC; 2025-12-31 23:00 Phoenix = 2026-01-01 06:00 UTC.
CSV = """m,sym,side,lev,mt,open,close,oavg,cavg,qty,gross,ofee,cfee,fund,net,liq
T,BTCUSDT,L,30,1,1767244000,1767252600,48578.6,48977.5,0.0739,29.47871,-1.79497927,-1.80971862,0,25.8740121,0
T,NIGHTUSDT,L,10,1,1767244000,1767252700,0.03609,0.03639,30200,9.30067,-0.54498073,-0.54963107,-0.22084795,7.98521024,0
T,ETHUSDT,S,50,0,1767244000,1767254000,1500,1530,1,-30,-0.5,-0.5,0,-31,1
C,BTCUSDC,L,45,1,1767240000,1767243600,48639.8,47628.8,0.145,-146.6,-3.5,-3.48,0,-153.58,0
"""


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_PASSWORD_HASH", raising=False)
    import backup
    import db
    import taxes
    import toobit
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "terminal.db")
    monkeypatch.setattr(backup, "BACKUP_DIR", tmp_path / "backups")
    db.init_db()
    taxes.init()
    from fastapi.testclient import TestClient
    import main
    return TestClient(main.app)


def test_import_dedupes_and_reads_columns(client):
    r = client.post("/api/toobit/import", json={"csv": CSV})
    assert r.json() == {"added": 4, "skipped": 0}
    assert client.post("/api/toobit/import", json={"csv": CSV}).json() == {"added": 0, "skipped": 4}
    rep = client.get("/api/toobit", params={"year": 2026}).json()
    # The USDC close was 2025-12-31 23:00 in Phoenix, so it belongs to 2025.
    assert rep["summary"]["count"] == 3
    assert rep["years"] == [2026, 2025]
    s = rep["summary"]
    assert s["net"] == round(25.8740121 + 7.98521024 - 31, 2)
    assert s["fees"] == round(-1.79497927 - 1.80971862 - 0.54498073 - 0.54963107 - 1, 2)
    assert s["funding"] == -0.22
    assert s["liquidations"] == 1 and s["wins"] == 2 and s["losses"] == 1
    assert rep["months"][0] == {"month": "2026-01", "net": s["net"], "count": 3, "fees": s["fees"]}
    assert len(rep["months"]) == 12
    assert rep["days"] == [{"date": "2026-01-01", "net": s["net"], "count": 3}]
    assert rep["coins"][0]["symbol"] == "ETHUSDT"  # worst first
    eth = next(p for p in rep["positions"] if p["symbol"] == "ETHUSDT")
    assert eth["side"] == "short" and eth["margin_type"] == "cross" and eth["liquidated"] == 1
    assert client.get("/api/toobit", params={"year": 2025}).json()["positions"][0]["market"] == "USDC"


def test_bad_csv_is_refused(client):
    assert client.post("/api/toobit/import", json={"csv": "a,b\n1,2"}).status_code == 400
    assert client.post("/api/toobit/import", json={"csv": CSV.splitlines()[0]}).status_code == 400


def test_tax_csv_and_tax_center(client):
    client.post("/api/toobit/import", json={"csv": CSV})
    r = client.get("/api/toobit/tax.csv", params={"year": 2026})
    assert r.headers["content-disposition"].endswith('toobit-taxes-2026.csv"')
    rows = list(csv.reader(io.StringIO(r.text)))
    head = next(i for i, x in enumerate(rows) if x and x[0] == "(a) Description")
    lines = rows[head + 1:]
    assert len(lines) == 3
    btc = next(x for x in lines if "BTCUSDT" in x[0])
    assert btc[0] == "0.0739 BTC perpetual long 30x (BTCUSDT)"
    # Parts are rounded to cents first (29.48 - 1.79 - 1.81), so lines always add up to the summary.
    assert btc[1:6] == ["2025-12-31", "2026-01-01", "25.88", "0.00", "25.88"]
    net = next(x for x in rows if x and x[0] == "Net gain or loss")[1]
    assert float(net) == round(sum(float(x[5]) for x in lines), 2)
    eth = next(x for x in lines if "ETHUSDT" in x[0])
    assert eth[3:6] == ["0.00", "31.00", "-31.00"] and eth[10] == "yes"

    tax = client.get("/api/taxes", params={"year": 2026}).json()
    line = [x for x in tax["realized"] if x["source"] == "toobit"]
    assert len(line) == 1 and line[0]["term"] == "short" and line[0]["qty"] == 3
    assert line[0]["gain"] == round(25.88 + 7.99 - 31, 2)
    assert tax["summary"]["st_loss"] == 31.0
    assert 2025 in tax["years"]


def test_key_and_sync(client, monkeypatch):
    import toobit
    calls = []
    page = [{"symbol": "SOLUSDT", "side": "SHORT", "leverage": "5", "marginType": "ISOLATED",
             "realizedPnL": "9.5", "realizedPnlWithoutFee": "10", "openFee": "-0.2", "closeFee": "-0.2",
             "status": "CLOSED", "openAvgPrice": "60", "closeAvgPrice": "59", "closeTotalQty": "10",
             "openTime": 1798000000000, "closeTime": 1798003600000, "id": "9"}]

    def fake_get(path, params, key, secret):
        calls.append(params)
        return page if params.get("category") != "USDC" else []

    monkeypatch.setattr(toobit, "signed_get", fake_get)
    monkeypatch.setattr(toobit.threading, "Thread", lambda **kw: type("T", (), {"start": lambda self: None})())
    assert client.put("/api/toobit/key", json={"api_key": "short", "secret": "x"}).status_code == 400
    st = client.put("/api/toobit/key", json={"api_key": "k" * 20 + "ABCD", "secret": "s" * 30,
                                             "created": "2026-12-24"}).json()
    assert st["connected"] and st["key_hint"] == "…ABCD" and st["expires"] == "2027-03-24"
    assert "secret" not in str(st)
    r = client.post("/api/toobit/sync").json()
    assert r["added"] == 1 and r["sync"]["last_sync"]
    sol = client.get("/api/toobit", params={"year": 2026}).json()["positions"][0]
    assert sol["symbol"] == "SOLUSDT" and sol["side"] == "short" and sol["funding"] == -0.1
    assert client.post("/api/toobit/sync").json()["added"] == 0
    # The secret stays out of the JSON download.
    assert "toobit_key" not in client.get("/api/export/json").json()["tables"]
    assert client.delete("/api/toobit/key").json() == {"connected": False}


def test_sync_error_is_kept(client, monkeypatch):
    import toobit

    def boom(*a):
        raise toobit.ToobitError("Toobit said: API key expired")

    with __import__("db").conn() as c:
        c.execute("INSERT INTO toobit_key (id, api_key, secret, created) VALUES (1,'k','s','2026-09-01')")
    monkeypatch.setattr(toobit, "signed_get", boom)
    r = client.post("/api/toobit/sync")
    assert r.status_code == 502
    st = client.get("/api/toobit").json()["sync"]
    assert st["last_error"] == "Toobit said: API key expired" and st["days_left"] < 0


def test_api_spelling_and_rounding_do_not_double_count(client, monkeypatch):
    """The API says BTC-SWAP-USDT and cuts milliseconds; the imported history says BTCUSDT and rounds them."""
    import db
    import toobit
    client.post("/api/toobit/import", json={"csv": CSV})
    # The CSV's first BTC position; cut down to whole seconds, the API's times land a second earlier.
    page = [{"symbol": "BTC-SWAP-USDT", "side": "LONG", "leverage": "30", "marginType": "ISOLATED",
             "realizedPnL": "25.8740121", "realizedPnlWithoutFee": "29.47871", "openFee": "-1.79497927",
             "closeFee": "-1.80971862", "status": "CLOSED", "closeTotalQty": "0.0739",
             "openTime": 1767243999600, "closeTime": 1767252599700, "id": "1"}]
    monkeypatch.setattr(toobit, "signed_get", lambda path, params, k, s: page if params.get("category") != "USDC" else [])
    with db.conn() as c:
        c.execute("INSERT INTO toobit_key (id, api_key, secret, created) VALUES (1,'k','s','2026-12-24')")
    assert client.post("/api/toobit/sync").json()["added"] == 0

    # Rows an earlier version saved under the API's spelling get cleaned up on start.
    with db.conn() as c:
        c.execute("INSERT INTO toobit_positions (market, symbol, side, open_ts, close_ts, gross, net) "
                  "VALUES ('USDT','BTC-SWAP-USDT','long',1767243999,1767252599,29.48,25.87)")
        c.execute("INSERT INTO toobit_positions (market, symbol, side, open_ts, close_ts, gross, net) "
                  "VALUES ('USDT','SOL-SWAP-USDT','short',1767300000,1767303600,10,9.5)")
    toobit.init()
    with db.conn() as c:
        syms = [r[0] for r in c.execute("SELECT symbol FROM toobit_positions ORDER BY symbol")]
    assert syms.count("BTCUSDT") == 1 and "SOLUSDT" in syms and not any("-" in x for x in syms)



def test_today_and_account_for_the_sizer(client, monkeypatch):
    import time as _t
    import toobit
    now = int(_t.time())
    rows = [
        {"market": "USDT", "symbol": "BTCUSDT", "side": "long", "leverage": 10, "margin_type": "isolated",
         "open_ts": now - 900 - 60 * i, "close_ts": now - 30 - 60 * i, "open_avg": 1, "close_avg": 1, "qty": 1,
         "gross": n, "open_fee": 0, "close_fee": 0, "funding": 0, "net": n, "liquidated": 0}
        for i, n in enumerate((-6.4, -6.1, 11.0))
    ]
    rows.append({**rows[0], "open_ts": now - 3 * 86400, "close_ts": now - 2 * 86400, "net": -50.0, "gross": -50.0})
    toobit.save(rows, "api")
    rep = client.get("/api/toobit/sizer").json()
    assert rep["last_sync"] is None
    assert rep["today"]["losses"] == 2 and rep["today"]["count"] == 3
    assert rep["today"]["net"] == round(-6.4 - 6.1 + 11.0, 2)
    assert rep["account"] is None
    assert client.put("/api/toobit/account", json={"amount": 0}).status_code == 400
    a = client.put("/api/toobit/account", json={"amount": 640}).json()
    assert a["amount"] == 640 and len(a["set"]) == 10
    assert client.get("/api/toobit/sizer").json()["account"]["amount"] == 640
