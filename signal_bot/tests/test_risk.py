import pytest

import config
import risk
from reader import Signal


def ondo(**kw):
    d = dict(kind="new", symbol="ONDO", direction="long", entry=0.2169, stop=0.2042,
             targets=[0.2198, 0.2233, 0.2271, 0.2300, 0.2333], dcas=[0.2123, 0.2104], leverage=6)
    d.update(kw)
    return Signal(**d)


def test_clean_signal_passes():
    assert risk.validate(ondo(), 0.2170, set()) == []


def test_misread_numbers_rejected():
    assert risk.validate(ondo(stop=0.2242), 0.2170)
    assert risk.validate(ondo(targets=[0.2233, 0.2198]), 0.2170)
    assert risk.validate(ondo(dcas=[0.2000]), 0.2170) == []  # a stray DCA is dropped at sizing, not fatal


def test_late_and_duplicate_rejected():
    assert any("already happened" in p for p in risk.validate(ondo(), 0.2195))
    assert any("Already in" in p for p in risk.validate(ondo(), 0.2170, {"ONDO"}))


def test_sizing_risks_one_percent(monkeypatch):
    monkeypatch.setattr(config, "DCA_WEIGHTS", [1.0])
    monkeypatch.setattr(config, "MAX_POSITION_USDT", 1e9)
    p = risk.size_position(ondo(), 1000, 0.2169)
    assert p["risk_usdt"] == pytest.approx(10, abs=0.01)
    assert p["dcas"] == []
    assert p["leverage"] >= 6


def test_sizing_with_dcas_uses_worst_case_average(monkeypatch):
    monkeypatch.setattr(config, "DCA_WEIGHTS", [1.0, 1.0, 1.0])
    monkeypatch.setattr(config, "MAX_POSITION_USDT", 1e9)
    p = risk.size_position(ondo(), 1000, 0.2169)
    assert p["dcas"] == [0.2123, 0.2104]
    assert p["avg_if_all_fill"] < 0.2169
    assert p["risk_usdt"] == pytest.approx(10, abs=0.01)
