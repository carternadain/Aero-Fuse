"""The five cards from the channel: read correctly, judged correctly, and the bot's P&L
lands on the card's own Profit line."""
import pytest

import config
import engine
import reader
import risk
from tests.cards import BTC_ACTIVE, BTC_BREAKEVEN, ETH_STOPPED, ZEC_TP2, ZEC_TP5


def replay(sig, avg, hits, exit_price, runner=False):
    """Fill at the card's average entry, hit the listed targets, exit at the card's price."""
    t = engine.build_trade(sig.symbol, sig.direction, avg, 1e9 if sig.direction == "short" else 1e-9,
                           sig.targets, swing=sig.swing_targets, runner=runner,
                           notional_usdt=1000, leverage=sig.leverage, trail="off")
    engine.fill_entry(t, avg)
    for i in range(hits):
        p = t.targets[i].price
        engine.on_candle(t, p, p)
    engine.close_manual(t, exit_price)
    return t


def test_every_card_reads():
    kinds = {c: reader.parse_text(c) for c in (BTC_BREAKEVEN, ZEC_TP2, ZEC_TP5, BTC_ACTIVE, ETH_STOPPED)}
    assert [s.kind for s in kinds.values()] == ["close", "close", "close", "new", "close"]
    assert [s.symbol for s in kinds.values()] == ["BTC", "ZEC", "ZEC", "BTC", "ETH"]
    assert [s.direction for s in kinds.values()] == ["long", "short", "short", "short", "short"]
    assert [s.leverage for s in kinds.values()] == [4, 5, 4, 8, 5]
    assert all(len(s.targets) == 5 for s in kinds.values())


def test_btc_breakeven_card():
    s = reader.parse_text(BTC_BREAKEVEN)
    assert (s.entry, s.stop) == (51448, 51448)
    assert s.targets_hit == [1, 2, 3, 4] and s.dcas == [50819.9, 49826.5] and s.dcas_cancelled
    t = replay(s, 51448, 4, 51448)
    assert t.move_pct() == pytest.approx(3.33, abs=0.01)
    assert t.move_pct() * 4 == pytest.approx(13.3, abs=0.05)


def test_zec_tp2_card_three_dcas():
    s = reader.parse_text(ZEC_TP2)
    assert s.dcas == [931.19, 937.30, 957.06]
    assert s.stop == 908.63 and s.targets_hit == [1, 2]
    t = replay(s, 925.59, 2, 908.63)
    assert t.move_pct() == pytest.approx(2.16, abs=0.01)
    assert t.move_pct() * 5 == pytest.approx(10.8, abs=0.05)


def test_zec_swing_targets_stay_out_of_tp1_to_tp5():
    s = reader.parse_text(ZEC_TP5)
    assert s.targets == [939.99, 926.91, 913.83, 895.20, 871.47]
    assert s.swing_targets == [786.92]
    # with a runner slice: 1/6 at each TP and 1/6 at the exit, as the card scores it
    t = replay(s, 966.86, 5, 935.40, runner=True)
    assert t.move_pct() == pytest.approx(5.49, abs=0.01)
    assert t.move_pct() * 4 == pytest.approx(22.0, abs=0.05)
    # without: everything is out at TP5
    t = replay(s, 966.86, 5, 935.40)
    assert t.status == "closed" and t.exit_reason == "targets"


def test_eth_stopped_out_card():
    s = reader.parse_text(ETH_STOPPED)
    t = replay(s, 1360.98, 0, 1397.88)
    assert t.move_pct() == pytest.approx(-2.71, abs=0.01)
    assert t.move_pct() * 5 == pytest.approx(-13.6, abs=0.05)


def test_btc_active_card_is_a_new_trade():
    s = reader.parse_text(BTC_ACTIVE)
    assert (s.entry, s.stop) == (46671.9, 48267.4)
    assert s.dcas == [46684.0, 47288.9, 47662.6] and not s.dcas_cancelled
    assert s.targets_hit == []
    # risk on the card: 3.42% from entry to stop
    assert (s.stop - s.entry) / s.entry * 100 == pytest.approx(3.42, abs=0.01)


def test_btc_active_entry_timing(monkeypatch):
    s = reader.parse_text(BTC_ACTIVE)
    assert risk.validate(s, 46620, set()) == []           # right at entry
    late = risk.validate(s, 46300, set())                 # 40% of the way to TP1
    assert any("of the way to TP1" in p for p in late)
    assert risk.validate(s, 46390, set()) == []           # price on the screenshot: 31%, still OK


def test_dca_on_the_wrong_side_is_dropped_not_fatal(monkeypatch):
    monkeypatch.setattr(config, "DCA_WEIGHTS", [1.0, 1.0, 1.0, 1.0])
    s = reader.parse_text(BTC_ACTIVE)
    # filling short at 46700 puts DCA1 (46684) below the fill: it can't add to a short there
    plan = risk.size_position(s, 1000, 46700)
    assert plan["dcas"] == [47288.9, 47662.6]
    assert plan["dropped_dcas"] == [46684.0]


def test_swing_ladder_uses_tp_labels_and_stays_separate():
    from tests.cards import BTC_SWING
    s = reader.parse_text(BTC_SWING)
    assert s.targets == [42204.0, 41715.2, 41176.2, 40769.6, 40303.6]
    assert s.swing_targets == [41375.4, 40391.5, 39306.4, 38488.0, 37550.1]
    assert s.timeframe == "10m Scalp"


def test_runner_only_rides_to_swing_targets_beyond_tp5():
    from tests.cards import BTC_SWING
    s = reader.parse_text(BTC_SWING)
    t = engine.build_trade("BTC", "short", 43721.0, 46728.9, s.targets, swing=s.swing_targets,
                           runner=True, notional_usdt=1000)
    assert [x.label for x in t.targets] == ["TP1", "TP2", "TP3", "TP4", "TP5", "SW1", "SW2", "SW3"]
    assert [x.price for x in t.targets[5:]] == [39306.4, 38488.0, 37550.1]
    assert sum(x.share for x in t.targets) == pytest.approx(1)


def test_claude_reply_with_part_of_the_card_is_incomplete():
    s = reader.signal_from_dict({"kind": "new", "symbol": None, "complete": False,
                                 "notes": "header and stop are above the screenshot"})
    assert s.complete is False
    assert reader.signal_from_dict({"kind": "new"}).complete is True
