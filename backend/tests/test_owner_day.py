"""Today follows the owner's time zone, not the server's. No network."""
import os
import subprocess
import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parent.parent
SHOW = ("import time; from datetime import datetime, timezone; import main, taxes, cashflow;"
        "now = datetime.now(timezone.utc); from zoneinfo import ZoneInfo;"
        "want = now.astimezone(ZoneInfo({zone!r})).date();"
        "print(taxes._today() == want and cashflow.today_local() == want, time.tzname[0])")


def run(zone: str, **env) -> str:
    clean = {k: v for k, v in os.environ.items() if k != "TZ_NAME"}
    out = subprocess.run([sys.executable, "-c", SHOW.format(zone=zone)], cwd=BACKEND, text=True, capture_output=True,
                         env={**clean, "TZ": "UTC", **env}, timeout=60)
    return out.stdout.strip().splitlines()[-1]


def test_phoenix_by_default_even_on_a_utc_server():
    assert run("America/Phoenix") == "True MST"


def test_tz_name_changes_it():
    assert run("Pacific/Kiritimati", TZ_NAME="Pacific/Kiritimati").startswith("True")
