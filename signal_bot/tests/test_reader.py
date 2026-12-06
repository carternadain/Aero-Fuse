import reader

ONDO_CARD = """🟢 CLOSED · ONDOUSDT.P LONG
Result: Exited at 0.2211 (+1.94% from entry) · Closed manually after TP2
Profit: +2.02% price move · +12.1% on margin at 6x (1/5 closed at each target hit, the rest at the exit)
W3 Long · Confluence 5/6 take
Entry
✅ Average Entry ~0.2169
Current Stop
0.2195 (moved from 0.2042)
Leverage
6x-8x
Risk
Risk-free (was 5.86%)
DCAs
❌ DCA1   0.2123 (cancelled)
❌ DCA2   0.2104 (cancelled)
Timeframe
15m Scalp
Scalp Targets
✅ TP1   0.2198   +1.34%   0.2R (hit)
✅ TP2   0.2233   +2.95%   0.5R (hit)
❌ TP3   0.2271   +4.70%   0.8R
❌ TP4   0.2300   +6.04%   1.0R
❌ TP5   0.2333   +7.56%   1.3R
"""

NEW_CARD = """🟢 NEW · ONDOUSDT.P LONG
W3 Long · Confluence 5/6 take
Entry
0.2169
Stop Loss
0.2042
Leverage
6x-8x
DCAs
DCA1   0.2123
DCA2   0.2104
Timeframe
15m Scalp
Scalp Targets
TP1   0.2198   +1.34%   0.2R
TP2   0.2233   +2.95%   0.5R
TP3   0.2271   +4.70%   0.8R
TP4   0.2300   +6.04%   1.0R
TP5   0.2333   +7.56%   1.3R
"""


def test_closed_card():
    s = reader.parse_text(ONDO_CARD)
    assert s.kind == "close"
    assert (s.symbol, s.direction) == ("ONDO", "long")
    assert s.entry == 0.2169
    assert s.stop == 0.2195
    assert s.dcas == [0.2123, 0.2104] and s.dcas_cancelled
    assert s.targets == [0.2198, 0.2233, 0.2271, 0.2300, 0.2333]
    assert s.targets_hit == [1, 2]
    assert s.leverage == 6
    assert s.exit_price == 0.2211
    assert s.confluence == "5/6" and s.setup == "W3 Long"
    assert s.timeframe == "15m Scalp"


def test_new_card():
    s = reader.parse_text(NEW_CARD)
    assert s.kind == "new"
    assert (s.entry, s.stop) == (0.2169, 0.2042)
    assert len(s.targets) == 5 and not s.targets_hit
    assert not s.dcas_cancelled


def test_symbol_cleanup():
    for raw in ("ONDOUSDT.P", "ONDO-SWAP-USDT", "ondo/usdt", "$ONDO", "ONDOUSDT"):
        assert reader.clean_symbol(raw) == "ONDO"


def test_garbage_is_unclear():
    assert reader.parse_text("gm everyone, big week ahead").kind == "unclear"


def test_claude_reply_mapping():
    s = reader.signal_from_dict({"kind": "new", "symbol": "ONDOUSDT.P", "direction": "long",
                                 "entry": 0.2169, "dcas": [0.2123], "dcas_cancelled": False,
                                 "stop": 0.2042, "targets": [0.2198], "targets_hit": [],
                                 "leverage": 6, "timeframe": "", "setup": "", "confluence": "",
                                 "exit_price": None, "notes": ""})
    assert s.symbol == "ONDO" and s.stop == 0.2042
    assert reader.signal_from_dict({"kind": "weird"}).kind == "unclear"
