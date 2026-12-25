"""Every test runs on the owner's clock, as the app does (see the top of main.py)."""
import os
import time

os.environ["TZ"] = os.getenv("TZ_NAME") or "America/Phoenix"
if hasattr(time, "tzset"):
    time.tzset()
