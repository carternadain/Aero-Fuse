"""Tax estimates use the rates of the year they're about."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import taxes  # noqa: E402

BASE = {"filing": "single", "income": 107_000.0, "state_rate": 0.0, "carryover": 0.0}


def test_same_income_can_sit_in_a_different_bracket_next_year():
    assert taxes.rates_for(BASE, year=2026)["ordinary"] == .24
    assert taxes.rates_for(BASE, year=2027)["ordinary"] == .22


def test_long_term_zero_rate_moves_with_the_year():
    s = {**BASE, "income": 50_000.0}
    assert taxes.rates_for(s, year=2026)["ltcg"] == .15
    assert taxes.rates_for(s, year=2027)["ltcg"] == 0.0


def test_years_without_published_rates_use_the_closest():
    assert [taxes.rules_year(y) for y in (2019, 2026, 2027, 2031)] == [2026, 2026, 2027, 2027]


def test_every_year_has_both_tables_in_order():
    assert taxes.BRACKETS.keys() == taxes.LTCG_BREAKS.keys()
    for y in taxes.BRACKETS.values():
        for f in taxes.FILINGS:
            tops = [t for t, _ in y[f]]
            assert tops == sorted(tops) and tops[-1] == taxes.INF
