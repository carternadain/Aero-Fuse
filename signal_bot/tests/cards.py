"""Real rufio-trades cards, transcribed from screenshots (Dec 2026)."""

BTC_BREAKEVEN = """🟢 STOPPED AT BREAKEVEN · BTCUSDT LONG
Result: Exited at 51448 (+0.00% from entry) · Stopped at breakeven after TP4
Profit: +3.33% price move · +13.3% on margin at 4x (equal parts at each target hit and at the exit)
BTC 15m wave C long
Entry
✅ Average Entry ~51448
Current Stop
51448 (breakeven)
Leverage
4x-6x
Risk
Risk-free (was 6.28%)
Reward
+2.62% → +7.67%
Swing → +12.73%
Risk : Reward
1 : 0.4 → 1 : 1.2
Swing → 1 : 2.0
DCAs
❌ DCA1   50819.9 (cancelled)
❌ DCA2   49826.5 (cancelled)
Timeframe
15m Scalp
Scalp Targets
✅ TP1   52794.2   +2.62%   0.4R (hit)
✅ TP2   53290.9   +3.58%   0.6R (hit)
✅ TP3   53787.6   +4.55%   0.7R (hit)
✅ TP4   54494.7   +5.92%   0.9R (hit)
❌ TP5   55395.5   +7.67%   1.2R
"""

ZEC_TP2 = """🟢 STOPPED IN PROFIT · ZECUSDT.P SHORT
Result: Exited at 908.63 (+1.83% from entry) · Stopped in profit after TP2
Profit: +2.16% price move · +10.8% on margin at 5x (1/5 closed at each target hit, the rest at the exit)
W3 of C short (deep W2) · Confluence 5/6 take
Entry
✅ Average Entry ~925.59
Current Stop
908.63 (moved from 969.27)
Leverage
5x-6x
Risk
Risk-free (was 4.72%)
Reward
+2.06% → +6.71%
Risk : Reward
1 : 0.4 → 1 : 1.4
DCAs
✅ DCA1   931.19 (filled)
❌ DCA2   937.30 (cancelled)
❌ DCA3   957.06 (cancelled)
Timeframe
15m Scalp
Scalp Targets
✅ TP1   906.52   +2.06%   0.4R (hit)
✅ TP2   895.45   +3.26%   0.7R (hit)
❌ TP3   883.24   +4.58%   1.0R
❌ TP4   874.03   +5.57%   1.2R
❌ TP5   863.47   +6.71%   1.4R
"""

# The swing block layout is a guess: the screenshot cuts off at that heading.
ZEC_TP5 = """🟢 STOPPED IN PROFIT · ZECUSDT.P SHORT
Result: Exited at 935.40 (+3.25% from entry) · Stopped in profit after TP5
Profit: +5.49% price move · +22.0% on margin at 4x (equal parts at each target hit and at the exit)
C-short · Confluence 5/6 take
Entry
✅ Average Entry ~966.86
Current Stop
935.40 (moved from 1047.71)
Leverage
4x-9x
Risk
Risk-free (was 8.36%)
Reward
+2.78% → +9.87%
Swing → +18.61%
Risk : Reward
1 : 0.3 → 1 : 1.2
Swing → 1 : 2.2
DCAs
✅ DCA1    979.19 (filled)
❌ DCA2   1005.36 (cancelled)
Timeframe
15m Scalp
Scalp Targets
✅ TP1   939.99   +2.78%   0.3R (hit)
✅ TP2   926.91   +4.13%   0.5R (hit)
✅ TP3   913.83   +5.48%   0.7R (hit)
✅ TP4   895.20   +7.41%   0.9R (hit)
✅ TP5   871.47   +9.87%   1.2R (hit)
Swing Targets
❌ TP1   786.92   +18.61%   2.2R
"""

BTC_ACTIVE = """🔵 ACTIVE · BTCUSDT.P SHORT
C-short · Confluence 5/6 take
Entry
✅ Average Entry ~46671.9
Current Stop
48267.4
Leverage
8x-11x
Risk
3.42%
Reward
+1.97% → +4.80%
Risk : Reward
1 : 0.6 → 1 : 1.4
DCAs
⬜ DCA1   46684.0
⬜ DCA2   47288.9
⬜ DCA3   47662.6
Timeframe
15m Scalp
Scalp Targets
⬜ TP1   45750.3   +1.97%   0.6R
⬜ TP2   45411.5   +2.70%   0.8R
⬜ TP3   45037.8   +3.50%   1.0R
⬜ TP4   44756.0   +4.11%   1.2R
⬜ TP5   44433.0   +4.80%   1.4R
"""

ETH_STOPPED = """🔴 STOPPED OUT · ETHUSDT.P SHORT
Result: Exited at 1397.88 (-2.71% from entry) · SL hit
Loss: -2.71% price move · -13.6% on margin at 5x
W3 of C short · Confluence 6/6 take
Entry
✅ Average Entry ~1360.98
Current Stop
1397.88
Leverage
5x-6x
Risk
2.71%
Reward
+5.43% → +10.31%
Risk : Reward
1 : 2.0 → 1 : 3.8
DCAs
✅ DCA1   1339.13 (filled)
✅ DCA2   1348.54 (filled)
✅ DCA3   1379.04 (filled)
Timeframe
15m Scalp
Scalp Targets
❌ TP1   1287.04    +5.43%   2.0R
❌ TP2   1269.96    +6.69%   2.5R
❌ TP3   1251.12    +8.07%   3.0R
❌ TP4   1236.91    +9.12%   3.4R
❌ TP5   1220.63   +10.31%   3.8R
"""

# Bottom half of a BTC short card (IMG_7009) with the real Swing Targets block; the header is
# off-screen in that screenshot, so the top here is filled in from its percentages.
BTC_SWING = """🔵 ACTIVE · BTCUSDT.P SHORT
Entry
✅ Average Entry ~43721.0
Current Stop
46728.9
Leverage
5x-8x
Swing → 1 : 2.1
DCAs
❌ DCA1   44463.9 (cancelled)
❌ DCA2   45396.6 (cancelled)
Timeframe
10m Scalp
Scalp Targets
❌ TP1   42204.0   +3.47%   0.5R
❌ TP2   41715.2   +4.59%   0.7R
❌ TP3   41176.2   +5.82%   0.8R
❌ TP4   40769.6   +6.75%   1.0R
❌ TP5   40303.6   +7.82%   1.1R
Swing Targets
❌ TP1   41375.4    +5.36%   0.8R
❌ TP2   40391.5    +7.61%   1.1R
❌ TP3   39306.4   +10.10%   1.5R
❌ TP4   38488.0   +11.97%   1.7R
❌ TP5   37550.1   +14.11%   2.1R
RuFiO-0119 · Educational trade idea, not financial advice | Yesterday at 6:25 PM
"""
