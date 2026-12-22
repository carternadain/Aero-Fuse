"""Headlines are shortened and calmed by rules, and never say more than the original did."""
import pytest

import news


@pytest.mark.parametrize("raw,source,plain", [
    ("NVIDIA (NASDAQ:NVDA) Stock Skyrockets After Earnings - Barron's", "Barron's", "NVIDIA Stock jumps After Earnings"),
    ("BREAKING: Bitcoin plunges below $90,000. Here's what to do now", "", "Bitcoin falls below $90,000"),
    ("SoFi raises its 2027 forecast: Here's why it matters", "", "SoFi raises its 2027 forecast"),
    ("Fed holds rates steady as expected", "Reuters", "Fed holds rates steady as expected"),
    ("Bloom Energy signs power deal with a data center builder amid a wild scramble for electricity across the country", "",
     "Bloom Energy signs power deal with a data center builder"),
    ("Nvidia: what analysts expect heading into 2027", "", "Nvidia: what analysts expect heading into 2027"),
    ("Is Nvidia stock a buy?", "", "Is Nvidia stock a buy?"),
])
def test_plain_title(raw, source, plain):
    assert news.plain_title(raw, source) == plain


def test_too_little_left_keeps_the_original():
    assert news.plain_title("Why? Up") == "Why? Up"


def test_fund_filings_are_skipped_but_company_news_is_not():
    assert news.is_filing("Smith Advisors LLC Sells 1,204 Shares of NVIDIA Corporation")
    assert news.is_filing("NVIDIA Shares Sold by Acme Capital Management")
    assert not news.is_filing("Nvidia shares jump after earnings")
