"""The risk rating names its groups after what is really in them, and says what that is."""
import risk


def hold(symbol, kind, value, **kw):
    return {"symbol": symbol, "kind": kind, "value": value, **kw}


def groups(holdings, accounts=()):
    return {b["key"]: b for b in risk.rate(holdings, list(accounts), None)["buckets"]}


def test_a_bitcoin_fund_alone_is_not_called_ethereum():
    g = groups([hold("IBIT", "stock", 100)])
    assert g["crypto_major"]["label"] == "Bitcoin fund"
    assert g["crypto_major"]["items"] == [{"name": "IBIT", "value": 100}]


def test_labels_follow_what_is_held():
    g = groups([hold("IBIT", "stock", 100), hold("ETH", "crypto", 50), hold("USDC", "crypto", 5)],
               [{"name": "SoFi", "category": "cash", "kind": "asset", "balance": 5000}])
    assert g["crypto_major"]["label"] == "Bitcoin fund & Ethereum"
    assert g["cash"]["label"] == "Cash & USDC"
    assert [i["name"] for i in g["cash"]["items"]] == ["SoFi", "USDC"]


def test_plain_cash_and_tiers():
    g = groups([hold("NVDA", "stock", 10), hold("ADA", "crypto", 10)],
               [{"name": "SoFi", "category": "cash", "kind": "asset", "balance": 100}])
    assert g["cash"]["label"] == "Cash"
    assert (g["cash"]["tier"], g["stocks"]["tier"], g["crypto_alt"]["tier"]) == (1, 2, 3)


def test_the_same_symbol_in_two_accounts_is_one_item():
    g = groups([hold("NVDA", "stock", 10, label="A"), hold("NVDA", "stock", 15, label="B")])
    assert g["stocks"]["items"] == [{"name": "NVDA", "value": 25}]


def test_a_fraction_of_a_cent_does_not_name_a_group():
    g = groups([hold("USDC", "crypto", 0.0023), hold("NVDA", "stock", 100)])
    assert g["cash"]["label"] == "Cash"
