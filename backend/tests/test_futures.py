"""Futures tab: the direction read's scoring, the daily record and its grading, and the habits."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import futures  # noqa: E402


@pytest.fixture()
def fresh_db(tmp_path, monkeypatch):
    import db
    import toobit
    monkeypatch.setattr(db, "DB_PATH", tmp_path / "terminal.db")
    db.init_db()
    toobit.init()
    futures.init()
    return db


def test_trend_scores_both_averages():
    up = [100 + i for i in range(60)]
    down = list(reversed(up))
    assert futures.f_trend(up)["score"] == 1.0
    assert futures.f_trend(down)["score"] == -1.0
    assert futures.f_trend(up[:30]) is None  # too little history


def test_crowding_reads_contrarian():
    assert futures.f_funding(0.06)["score"] < 0     # longs paying a lot
    assert futures.f_funding(-0.02)["score"] > 0    # shorts paying
    assert futures.f_funding(0.01)["score"] == 0    # resting rate
    assert futures.f_crowd(3.0)["score"] < 0
    assert futures.f_crowd(0.8)["score"] > 0
    assert futures.f_crowd(1.6)["score"] == 0
    assert futures.f_mood(80, "Extreme Greed")["score"] < 0
    assert futures.f_mood(50, "Neutral")["score"] == 0


def test_liquidation_pull_follows_bigger_pile():
    m = {"above": [{"price": 102000, "usd": 900e6, "dist_pct": 2.0}],
         "below": [{"price": 98000, "usd": 200e6, "dist_pct": -2.0}]}
    f = futures.f_liq(m)
    assert f["score"] > 0.5 and "$102,000" in f["text"]
    far = {"above": [{"price": 120000, "usd": 900e6, "dist_pct": 20.0}], "below": []}
    assert futures.f_liq(far) is None  # nothing within reach


def test_combine_says_no_edge_when_split():
    split = futures.combine([{"key": "trend", "label": "", "score": 1.0, "text": ""},
                             {"key": "liq", "label": "", "score": -1.0, "text": ""},
                             {"key": "funding", "label": "", "score": -0.5, "text": ""}])
    assert split["lean"] == "none" and split["headline"] == "No clear edge"
    up = futures.combine([{"key": "trend", "label": "Trend", "score": 1.0, "text": ""},
                          {"key": "liq", "label": "", "score": 0.6, "text": ""},
                          {"key": "mood", "label": "", "score": -0.6, "text": ""}])
    assert up["lean"] == "up" and up["strength"] == "clear"
    assert up["why"] == "Trend points up and counts most, while 1 points the other way."


def test_record_once_a_day_and_grade(fresh_db):
    t0 = 1_800_000_000
    futures.record("up", 0.4, 100_000, now=t0)
    futures.record("down", -0.4, 90_000, now=t0 + 60)  # same UTC day: ignored
    futures.record("none", 0.0, 100_000, now=t0 + 86_400)
    hours = [(t0 + 86_400, 101_000), (t0 + 2 * 86_400, 99_000)]
    futures.grade(hours, now=t0 + 3 * 86_400)
    import db
    with db.conn() as c:
        rows = {r["lean"]: dict(r) for r in c.execute("SELECT * FROM futures_reads")}
    assert len(rows) == 2
    assert rows["up"]["result"] == "right" and rows["up"]["later"] == 101_000
    assert rows["none"]["result"] is None and rows["none"]["later"] == 99_000


def test_flat_move_isnt_graded(fresh_db):
    t0 = 1_800_000_000
    futures.record("down", -0.3, 100_000, now=t0)
    futures.grade([(t0 + 86_400, 100_100)], now=t0 + 2 * 86_400)
    import db
    with db.conn() as c:
        assert c.execute("SELECT result FROM futures_reads").fetchone()[0] == "flat"


def test_you_finds_trades_right_after_a_loss(fresh_db):
    now = 1_800_000_000
    import db
    rows = [  # (open, close, net, qty, price, liq)
        (now - 7200, now - 3600, -50.0, 0.01, 100_000, 0),   # loss closes at -3600
        (now - 3000, now - 2000, -30.0, 0.05, 100_000, 1),   # opened 10 min later, $5,000, liquidated
        (now - 600, now - 60, 20.0, 0.01, 100_000, 0),       # opened 23 min after the last loss
    ]
    with db.conn() as c:
        for o, cl, net, q, p, liq in rows:
            c.execute("INSERT INTO toobit_positions (market, symbol, side, open_ts, close_ts, open_avg, qty, gross, "
                      "open_fee, close_fee, net, liquidated) VALUES ('USDT','BTCUSDT','long',?,?,?,?,?,-0.5,-0.5,?,?)",
                      (o, cl, p, q, net + 1, net, liq))
    y = futures.you(now=now)
    h = {x["key"]: x for x in y["habits"]}
    assert h["revenge"]["count"] == 1 and h["revenge"]["net"] == -30.0
    assert h["big"]["count"] == 1
    assert h["liq"]["net"] == -30.0
    assert y["month"]["count"] == 3 and y["month"]["net"] == -60.0
    assert y["worst"] in ("revenge", "big", "liq")
