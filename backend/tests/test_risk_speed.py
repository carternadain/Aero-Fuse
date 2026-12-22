"""The fast risk history gives the same numbers as the worded signals, and a flat price has no spread."""
import math
import random
import statistics
import sys
from datetime import date, timedelta
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import exits  # noqa: E402
import market_data  # noqa: E402
import zones  # noqa: E402


def _walk(n, seed=3):
    r, p, out = random.Random(seed), 50.0, []
    for _ in range(n):
        p *= math.exp(r.gauss(0, .03))
        out.append(round(p, 4))
    return out


@pytest.mark.parametrize("kind", ["stock", "crypto"])
def test_without_wording_the_heats_are_the_same(kind):
    closes = _walk(400)
    for n in (40, 100, 400):
        c = closes[:n]
        full, bare = exits.horizon_signals(kind, c, c[-1]), exits.horizon_signals(kind, c, c[-1], text=False)
        assert {h: [s["heat"] for s in full[h]] for h in full} == {h: [s["heat"] for s in bare[h]] for h in bare}


def test_spread_matches_the_exact_one():
    xs = _walk(60)
    m, sd = exits._spread(xs)
    assert m == pytest.approx(statistics.mean(xs), rel=1e-12) and sd == pytest.approx(statistics.pstdev(xs), rel=1e-12)
    assert exits._spread([1.1] * 20)[1] == 0


def test_flat_price_does_not_break_the_history():
    d = [(date(2024, 1, 1) + timedelta(i)).isoformat() for i in range(500)]
    rows = zones.compute_rows("stock", "CASH", d, [1.1] * 500, None)
    assert rows[-1]["short"] is not None


def test_warmer_refreshes_before_it_goes_stale(monkeypatch):
    asked = []
    monkeypatch.setattr(zones, "_fetch", lambda kind, sym: asked.append(sym) or [(1.7e9 + i * 86_400, p) for i, p in enumerate(_walk(300))])
    monkeypatch.setattr(zones, "_cache", {})
    held = {"value": 1, "holdings": [{"kind": "stock", "symbol": "AAA", "qty": 1, "value": 1, "price": 1, "cost_basis": 1, "multiplier": 1, "label": ""}]}
    zones.build_zones(held, [])
    zones.build_zones(held, [])
    assert asked == ["AAA"]
    t, rows = zones._cache["stock:AAA"]
    zones._cache["stock:AAA"] = (t - zones.CACHE_TTL * .6, rows)
    zones.build_zones(held, [])
    assert asked == ["AAA"]
    with market_data.refreshing(.5):
        zones.build_zones(held, [])
    assert asked == ["AAA", "AAA"]
