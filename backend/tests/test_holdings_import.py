"""Importing a reviewed list of holdings: one account, all or nothing, copied first."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.delenv("APP_PASSWORD_HASH", raising=False)
    import backup
    import db
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "terminal.db")
    monkeypatch.setattr(backup, "BACKUP_DIR", tmp_path / "backups")
    monkeypatch.setattr(backup, "BACKUP_KEEP", 2)
    db.init_db()
    from fastapi.testclient import TestClient
    import main
    return TestClient(main.app)


def add(symbol, qty, cost, label):
    import db
    return db.create_holding({"symbol": symbol, "kind": "stock", "qty": qty, "cost_basis": cost, "label": label, "note": "n"})["id"]


def held():
    import db
    return {(h["symbol"], h["label"]): (h["qty"], h["cost_basis"]) for h in db.list_holdings()}


def test_updates_adds_and_removes_only_in_that_account(client, tmp_path):
    a, b = add("AAPL", 10, 100, "Robinhood"), add("SOFI", 5, 9, "Robinhood")
    add("AAPL", 3, 50, "Fidelity")
    r = client.post("/api/holdings/import", json={"label": "Robinhood", "remove": [b], "rows": [
        {"id": a, "symbol": "AAPL", "qty": 12}, {"symbol": "voo", "qty": 2, "cost_basis": 400}]})
    assert r.json() == {"updated": 1, "added": 1, "removed": 1}
    assert held() == {("AAPL", "Robinhood"): (12, 100), ("VOO", "Robinhood"): (2, 400), ("AAPL", "Fidelity"): (3, 50)}
    assert len(list((tmp_path / "backups").glob("before-holdings-*.db"))) == 1


def test_a_stale_review_saves_nothing(client):
    a, other = add("AAPL", 10, 100, "Robinhood"), add("SOFI", 5, 9, "Fidelity")
    before = held()
    for body in ({"rows": [{"id": a, "symbol": "AAPL", "qty": 99}], "remove": [other]},   # another account's
                 {"rows": [{"id": a, "symbol": "AAPL", "qty": 99}], "remove": [9999]},    # already gone
                 {"rows": [{"symbol": "NEW", "qty": 1}, {"symbol": "AAPL", "qty": 99}]}):  # already there
        assert client.post("/api/holdings/import", json={"label": "Robinhood", **body}).status_code == 409
        assert held() == before


def test_rejects_bad_amounts(client):
    for row in ({"symbol": "AAPL", "qty": 0}, {"symbol": "AAPL", "qty": -1}, {"symbol": "A B", "qty": 1},
                {"symbol": "AAPL", "qty": 1, "cost_basis": 0}):
        assert client.post("/api/holdings/import", json={"label": "", "rows": [row]}).status_code == 422


def test_nothing_is_saved_without_a_backup(client, monkeypatch):
    import backup
    a = add("AAPL", 10, 100, "")
    monkeypatch.setattr(backup, "snapshot_to", lambda dest: (_ for _ in ()).throw(OSError("disk full")))
    r = client.post("/api/holdings/import", json={"label": "", "rows": [{"id": a, "symbol": "AAPL", "qty": 1}]})
    assert r.status_code == 500 and held()[("AAPL", "")] == (10, 100)


def test_keeps_only_the_newest_copies(client, tmp_path):
    for _ in range(4):
        assert client.post("/api/holdings/import", json={"label": ""}).status_code == 200
    assert len(list((tmp_path / "backups").glob("before-holdings-*.db"))) == 2
