import pytest

import engine

# The ONDO long from the channel: avg entry 0.2169, stop 0.2042, five targets,
# TP1 + TP2 hit, rest closed by hand at 0.2211. The card says +2.02% move,
# +12.1% on margin at 6x, risk 5.86%.
ONDO_TPS = [0.2198, 0.2233, 0.2271, 0.2300, 0.2333]


def ondo(trail="off"):
    t = engine.build_trade("ONDO", "long", 0.2169, 0.2042, ONDO_TPS, dcas=[0.2123, 0.2104],
                           weights=[1], notional_usdt=600, leverage=6, trail=trail)
    engine.fill_entry(t, 0.2169)
    return t


def test_ondo_card_numbers():
    t = ondo()
    assert t.entries[1].cancelled and t.entries[2].cancelled  # weight 0 → not used
    engine.on_candle(t, high=0.2200, low=0.2170)               # TP1
    engine.on_candle(t, high=0.2240, low=0.2205)               # TP2
    assert [x.hit for x in t.targets] == [True, True, False, False, False]
    engine.close_manual(t, 0.2211)
    s = t.summary()
    assert s["move_pct"] == pytest.approx(2.02, abs=0.01)
    assert s["margin_pct"] == pytest.approx(12.1, abs=0.1)
    assert s["risk_pct"] == pytest.approx(5.86, abs=0.01)
    assert t.status == "closed" and t.exit_reason == "manual"
    assert t.open_qty == pytest.approx(0)


def test_each_target_closes_an_equal_slice():
    t = ondo()
    engine.on_candle(t, high=0.2199, low=0.2180)
    assert t.targets[0].qty == pytest.approx(t.filled_qty / 5)
    assert t.open_qty == pytest.approx(t.filled_qty * 4 / 5)


def test_all_targets_close_the_trade():
    t = ondo()
    engine.on_candle(t, high=0.2400, low=0.2170)
    assert t.status == "closed" and t.exit_reason == "targets"
    assert t.open_qty == pytest.approx(0)
    avg_tp = sum(ONDO_TPS) / 5
    assert t.move_pct() == pytest.approx((avg_tp - 0.2169) / 0.2169 * 100)


def test_stop_checked_before_targets_in_one_candle():
    t = ondo()
    engine.on_candle(t, high=0.2250, low=0.2000)
    assert t.exit_reason == "stop"
    assert t.r_multiple() == pytest.approx(-1)


def test_breakeven_trail_after_tp1_then_stopped_flat():
    t = ondo(trail="breakeven")
    engine.on_candle(t, high=0.2199, low=0.2175)
    assert t.stop == pytest.approx(0.2169)
    engine.on_candle(t, high=0.2180, low=0.2160)
    assert t.exit_reason == "stop"
    assert t.r_multiple() == pytest.approx((0.2198 - 0.2169) / 5 / (0.2169 - 0.2042))  # TP1 slice only


def test_ladder_trail_moves_to_previous_target():
    t = ondo(trail="ladder")
    engine.on_candle(t, high=0.2235, low=0.2175)  # TP1 + TP2
    assert t.stop == pytest.approx(0.2198)


def test_dca_fills_lower_the_average_and_cancel_after_first_target():
    t = engine.build_trade("ONDO", "long", 0.2169, 0.2042, ONDO_TPS, dcas=[0.2123, 0.2104],
                           weights=[1, 1, 1], notional_usdt=600, leverage=6)
    engine.fill_entry(t, 0.2169)
    engine.on_candle(t, high=0.2160, low=0.2120)  # DCA1 only
    assert t.entries[1].filled and not t.entries[2].filled
    assert 0.2123 < t.avg_entry < 0.2169
    engine.on_candle(t, high=0.2200, low=0.2150)  # TP1
    assert t.entries[2].cancelled


def test_worst_case_sizing_keeps_full_stop_out_at_risk():
    avg = engine.worst_case_avg(0.2169, [0.2123, 0.2104], [1, 1, 1])
    t = engine.build_trade("ONDO", "long", 0.2169, 0.2042, ONDO_TPS, dcas=[0.2123, 0.2104],
                           weights=[1, 1, 1], notional_usdt=300)
    engine.fill_entry(t, 0.2169)
    engine.on_candle(t, high=0.2170, low=0.2100)  # all DCAs fill
    assert t.avg_entry == pytest.approx(avg)
    engine.on_candle(t, high=0.2110, low=0.2000)
    assert t.realized_usdt == pytest.approx(-300 * (avg - 0.2042) / avg)


def test_short_mirrors_long():
    t = engine.build_trade("BTC", "short", 100, 105, [98, 96], notional_usdt=100, trail="breakeven")
    engine.fill_entry(t, 100)
    engine.on_candle(t, high=99, low=97.5)
    assert t.targets[0].hit and t.stop == 100
    engine.on_candle(t, high=99, low=95)
    assert t.exit_reason == "targets"
    assert t.move_pct() == pytest.approx(3.0)


def test_pending_limit_entry_and_cancel():
    t = engine.build_trade("SOL", "long", 150, 146, [154], notional_usdt=100)
    engine.on_candle(t, high=152, low=151)
    assert t.status == "pending"
    engine.on_candle(t, high=151, low=149.5)
    assert t.status == "open"
    t2 = engine.build_trade("SOL", "long", 150, 146, [154])
    assert "cancelled" in engine.close_manual(t2, 151)


def test_update_keeps_hit_targets_and_moves_stop():
    t = ondo()
    engine.on_candle(t, high=0.2199, low=0.2175)
    out = engine.apply_update(t, stop=0.2195, targets=[0.2198, 0.2240, 0.2280])
    assert t.stop == 0.2195
    assert [x.price for x in t.targets] == [0.2198, 0.2240, 0.2280] and t.targets[0].hit
    assert out


def test_round_trip_dict():
    t = ondo()
    engine.on_candle(t, high=0.2199, low=0.2175)
    t2 = engine.trade_from_dict(engine.trade_to_dict(t))
    assert t2.summary() == t.summary()


def test_manual_take_profit_then_targets_share_the_rest():
    t = engine.build_trade("ONDO", "long", 1.0, 0.9, [1.1, 1.2, 1.3, 1.4], notional_usdt=100,
                           dcas=[0.95], weights=[1, 1])
    engine.fill_entry(t, 1.0)
    q = engine.next_slice(t)
    assert q == pytest.approx(t.filled_qty / 4)
    msg = engine.take_profit(t, 1.05, q)
    assert "25% of the open" in msg and t.open_qty == pytest.approx(t.filled_qty * 0.75)
    assert all(d.cancelled for d in t.entries[1:])
    engine.on_candle(t, 1.1, 1.06)                      # 4 targets left share the 75%: 18.75% each
    assert t.open_qty == pytest.approx(t.filled_qty * 0.5625)
    engine.on_candle(t, 1.4, 1.2)                       # the rest at TP2..TP4
    assert t.status == "closed" and t.open_qty == pytest.approx(0)


def test_take_profit_of_everything_is_a_close():
    t = engine.build_trade("BTC", "short", 100, 110, [90, 80], notional_usdt=1000)
    engine.fill_entry(t, 100)
    engine.take_profit(t, 95, t.open_qty)
    assert t.status == "closed" and t.exit_reason == "manual" and t.exit_price == 95


def test_move_stop_by_hand_and_checks():
    t = engine.build_trade("BTC", "long", 100, 90, [110, 120, 130], notional_usdt=1000, trail="ladder")
    engine.fill_entry(t, 100)
    assert engine.stop_problem(t, 105, 104)            # above the price: would close at once
    assert engine.stop_problem(t, 100, 104) is None
    assert "breakeven" in engine.move_stop(t, 100)
    assert "locks +3.00%" in engine.move_stop(t, 103)
    engine.on_candle(t, 110, 104)                       # TP1: ladder wants entry, stop stays tighter
    assert t.stop == 103
    engine.on_candle(t, 120, 111)                       # TP2: ladder moves it to TP1
    assert t.stop == 110
    s = engine.trade_from_dict(engine.trade_to_dict(t))
    assert s.stop == 110 and s.events[-1]["kind"] == "tp"
