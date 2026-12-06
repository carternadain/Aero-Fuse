"""Settings, read from signal_bot/.env (copy .env.example) and then the repo-root .env,
so ANTHROPIC_API_KEY and WEBHOOK_SECRET can be shared with the Aero-Fuse backend."""
import os
from pathlib import Path

from dotenv import load_dotenv

HERE = Path(__file__).parent
load_dotenv(HERE / ".env")
load_dotenv(HERE.parent / ".env")  # repo-root .env; values above win


def _f(name, default):
    return float(os.getenv(name, default))


# Telegram. Use a NEW bot from @BotFather: the Aero-Fuse backend already polls
# TELEGRAM_BOT_TOKEN, and two programs polling one bot steal each other's messages.
TELEGRAM_TOKEN = os.getenv("SIGNAL_BOT_TOKEN", "")
ALLOWED_USER_ID = int(os.getenv("ALLOWED_USER_ID", "0") or 0)

ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "")
VISION_MODEL = os.getenv("VISION_MODEL", "claude-haiku-5-5")

TOOBIT_API_KEY = os.getenv("TOOBIT_API_KEY", "")
TOOBIT_SECRET = os.getenv("TOOBIT_SECRET", "")

# PAPER = simulated fills on live prices. LIVE = real orders. Keep PAPER until you trust it.
MODE = os.getenv("MODE", "PAPER").upper()

# Risk
ACCOUNT_RISK_PCT = _f("ACCOUNT_RISK_PCT", "1.0")        # % of balance lost if the stop hits
MAX_LEVERAGE = int(os.getenv("MAX_LEVERAGE", "10"))
MAX_POSITION_USDT = _f("MAX_POSITION_USDT", "500")      # hard cap on notional size
MAX_ENTRY_DRIFT_PCT = _f("MAX_ENTRY_DRIFT_PCT", "1.0")  # skip if price moved this far from entry
MAX_STOP_PCT = _f("MAX_STOP_PCT", "15")                 # a stop farther than this is probably misread
MAX_OPEN_TRADES = int(os.getenv("MAX_OPEN_TRADES", "3"))
# Skip if price has already covered this share of the way from entry to TP1 (late entry).
MAX_TP1_PROGRESS = _f("MAX_TP1_PROGRESS", "0.35")
PAPER_BALANCE = _f("PAPER_BALANCE", "1000")

# Trade management
# Split of the position across entry, DCA1, DCA2 ... "1" = entry only, DCAs ignored.
# "1,1,1" = thirds. Sizing always assumes every listed level fills, so a full DCA
# stop-out still loses only ACCOUNT_RISK_PCT.
DCA_WEIGHTS = [float(x) for x in os.getenv("DCA_WEIGHTS", "1").split(",") if x.strip()]
TRAIL = os.getenv("TRAIL", "breakeven").lower()          # off | breakeven | ladder
# Keep one equal slice back for the swing target(s) when a card lists them (5 TPs = 1/6 each + runner).
SWING_RUNNER = os.getenv("SWING_RUNNER", "0").lower() in ("1", "true", "yes", "on")
WATCH_SECONDS = int(os.getenv("WATCH_SECONDS", "30"))

# Reporting to Aero-Fuse (the Bot tab). Leave AERO_FUSE_URL blank to skip.
AERO_FUSE_URL = os.getenv("AERO_FUSE_URL", "http://localhost:8000").rstrip("/")
WEBHOOK_SECRET = os.getenv("WEBHOOK_SECRET", "")

STATE_FILE = os.getenv("STATE_FILE", str(HERE / "state.json"))
TRADE_LOG = os.getenv("TRADE_LOG", str(HERE / "trades.csv"))
