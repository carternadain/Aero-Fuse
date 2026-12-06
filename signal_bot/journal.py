"""Sends each trade's latest state to Aero-Fuse, which shows it in the Bot tab.
Never raises: if Aero-Fuse is down the bot keeps trading and logs the miss."""
from __future__ import annotations

import logging

import requests

import config
from engine import Trade

log = logging.getLogger("journal")


def push(t: Trade, mark: float | None = None) -> bool:
    if not config.AERO_FUSE_URL:
        return False
    try:
        r = requests.post(f"{config.AERO_FUSE_URL}/api/bot/ingest", json=t.summary(mark),
                          headers={"X-Bot-Secret": config.WEBHOOK_SECRET}, timeout=8)
        if r.status_code >= 300:
            log.warning("Aero-Fuse refused trade %s: %s %s", t.id, r.status_code, r.text[:200])
            return False
        return True
    except requests.RequestException as e:
        log.warning("Aero-Fuse unreachable: %s", e)
        return False
