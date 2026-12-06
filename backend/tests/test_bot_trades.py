"""Signal bot ingest: secret checked, snapshots upserted, older ones never win."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import auth  # noqa: E402

PW = "owner-password-123"
_HASH = auth.hash_password(PW)


def snap(**kw):
    d = {"id": "abc123", "symbol": "ONDO", "direction": "long", "status": "open", "mode": "PAPER",
         "created_at": "2026-12-05T15:40:00Z", "updated_at": "2026-12-05T15:40:00Z",
         "avg_entry": 0.2169, "stop": 0.2042, "leverage": 6, "targets": [], "pnl_usdt": 0,
         "r_multiple": 0, "targets_hit": 0}
    d.update(kw)
    return d


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("APP_PASSWORD_HASH", _HASH)
    monkeypatch.setenv("WEBHOOK_SECRET", "s3cret")
    monkeypatch.setenv("COOKIE_SECURE", "0")
    import db
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "terminal.db")
    monkeypatch.setattr(db, "DEMO_DB_PATH", tmp_path / "demo.db")
    db.init_db()
    from fastapi.testclient import TestClient
    import main
    return TestClient(main.app)


def test_ingest_needs_the_secret(client):
    assert client.post("/api/bot/ingest", json=snap()).status_code == 401
    assert client.post("/api/bot/ingest", json=snap(), headers={"X-Bot-Secret": "nope"}).status_code == 401
    assert client.post("/api/bot/ingest", json=snap(), headers={"X-Bot-Secret": "s3cret"}).status_code == 200


def test_reading_needs_a_session(client):
    assert client.get("/api/bot/trades").status_code == 401
    client.post("/api/auth/login", json={"password": PW})
    assert client.get("/api/bot/trades").status_code == 200


def test_upsert_and_stats(client):
    h = {"X-Bot-Secret": "s3cret"}
    client.post("/api/bot/ingest", json=snap(), headers=h)
    client.post("/api/bot/ingest", json=snap(status="closed", updated_at="2026-12-05T17:15:00Z",
                                             pnl_usdt=12.1, r_multiple=0.34, targets_hit=2), headers=h)
    # a late, older snapshot must not reopen it
    r = client.post("/api/bot/ingest", json=snap(updated_at="2026-12-05T16:00:00Z"), headers=h)
    assert r.json()["stale"] is True
    client.post("/api/bot/ingest", json=snap(id="def456", symbol="SOL"), headers=h)

    client.post("/api/auth/login", json={"password": PW})
    trades = client.get("/api/bot/trades").json()
    assert [t["id"] for t in trades] == ["def456", "abc123"]  # open first
    assert trades[1]["status"] == "closed" and trades[1]["avg_entry"] == 0.2169
    s = client.get("/api/bot/stats").json()
    assert (s["open"], s["closed"], s["wins"], s["total_r"]) == (1, 1, 1, 0.34)


def test_bad_values_rejected(client):
    h = {"X-Bot-Secret": "s3cret"}
    assert client.post("/api/bot/ingest", json=snap(direction="up"), headers=h).status_code == 400
    assert client.post("/api/bot/ingest", json=snap(status="weird"), headers=h).status_code == 400
