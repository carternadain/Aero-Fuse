"""Turns a signal (screenshot or pasted text) into structured data.

Two readers:
  - parse_text: a plain regex reader for the card layout (Entry / Stop / DCAs / TP1..TP5).
    Free and instant; used first whenever text is available.
  - parse_with_claude: Claude vision (or text) with a fixed JSON schema. Unreadable
    numbers come back as null, never guesses.
"""
from __future__ import annotations

import base64
import json
import re
from dataclasses import dataclass, field
from typing import Optional

import config

KINDS = ("new", "update", "close", "unclear")


@dataclass
class Signal:
    kind: str                                # new | update | close | unclear
    symbol: Optional[str] = None             # base coin, e.g. ONDO
    direction: Optional[str] = None          # long | short
    entry: Optional[float] = None
    dcas: list[float] = field(default_factory=list)
    stop: Optional[float] = None
    targets: list[float] = field(default_factory=list)          # scalp targets
    swing_targets: list[float] = field(default_factory=list)    # longer targets listed after them
    targets_hit: list[int] = field(default_factory=list)   # 1-based, from an update card
    dcas_cancelled: bool = False
    leverage: Optional[float] = None         # low end of "6x-8x"
    timeframe: str = ""
    setup: str = ""                          # e.g. "W3 Long"
    confluence: str = ""                     # e.g. "5/6"
    exit_price: Optional[float] = None       # on a close card
    notes: str = ""
    complete: bool = True                    # False when the screenshot cuts off part of the card

    def summary(self) -> str:
        lines = [f"{self.kind.upper()} · {self.symbol or '?'} {(self.direction or '?').upper()}"]
        if self.setup or self.confluence:
            lines.append(" · ".join(x for x in (self.setup, f"confluence {self.confluence}"
                                                if self.confluence else "") if x))
        lines.append(f"Entry {num(self.entry)}" + (f" · DCAs {', '.join(num(d) for d in self.dcas)}"
                                                    if self.dcas else ""))
        lines.append(f"Stop {num(self.stop)}")
        if self.targets:
            lines.append("Targets " + ", ".join(
                num(t) + (" ✓" if i + 1 in self.targets_hit else "") for i, t in enumerate(self.targets)))
        if self.swing_targets:
            lines.append("Swing " + ", ".join(num(t) for t in self.swing_targets))
        if self.leverage:
            lines.append(f"Leverage {self.leverage:g}x")
        if self.timeframe:
            lines.append(f"Timeframe {self.timeframe}")
        if self.exit_price:
            lines.append(f"Exit {num(self.exit_price)}")
        if self.notes:
            lines.append(f"Notes: {self.notes}")
        return "\n".join(lines)


def num(v) -> str:
    return "?" if v is None else f"{v:g}"


def clean_symbol(raw: str | None) -> Optional[str]:
    """ONDOUSDT.P, ONDO-SWAP-USDT, ONDO/USDT, $ondo → ONDO"""
    if not raw:
        return None
    s = raw.upper().strip().lstrip("$#")
    s = re.sub(r"\.P$|PERP$|-SWAP", "", s)
    s = re.split(r"[/\-:_ ]", s)[0]
    s = re.sub(r"(USDT|USDC|USD)$", "", s)
    return s or None


# ── plain-text reader ─────────────────────────────────────

_NUM = r"(\d+(?:[.,]\d+)?)"


def _f(s: str) -> float:
    return float(s.replace(",", ""))


def _after(label: str, text: str) -> Optional[float]:
    """First number after a heading like 'Current Stop' (same line or the next)."""
    m = re.search(label + r"[^\d\n]*\n?[^\d\n]*?" + _NUM, text, re.I)
    return _f(m.group(1)) if m else None


def parse_text(text: str) -> Signal:
    t = text.replace("\r", "")
    # Swing targets come in their own block after the scalp targets. Split them off so
    # their numbers can never be read as TP1..TP5.
    parts = re.split(r"Swing Targets", t, maxsplit=1, flags=re.I)
    t, swing_block = parts[0], (parts[1] if len(parts) > 1 else "")
    head = re.search(r"([A-Z0-9]{2,20}(?:USDT|USDC|USD)?(?:\.P)?)\s+(LONG|SHORT)\b", t, re.I)
    kind = "new"
    if re.search(r"\bCLOSED\b|\bclose (it|now|all)\b|\bexit(ed)?\b", t, re.I):
        kind = "close"
    elif re.search(r"\bUPDATE\b|\bhit\b|stop (moved|to)|moved from|move (the )?stop", t, re.I):
        kind = "update"

    sig = Signal(kind=kind)
    if head:
        sig.symbol = clean_symbol(head.group(1))
        sig.direction = head.group(2).lower()

    avg = re.search(r"Average Entry\s*~?\s*" + _NUM, t, re.I)
    sig.entry = _f(avg.group(1)) if avg else _after(r"\bEntry\b", t)

    sig.stop = (_after(r"Current Stop", t) or _after(r"Stop[\s-]*Loss", t) or _after(r"\bSL\b", t)
                or _after(r"\bStop\b", t))

    for m in re.finditer(r"DCA\s*(\d)\s*[:\-]?\s*" + _NUM + r"([^\n]*)", t, re.I):
        sig.dcas.append(_f(m.group(2)))
        if "cancel" in m.group(3).lower():
            sig.dcas_cancelled = True

    tps = {}
    for m in re.finditer(r"(✅)?\s*TP\s*(\d)\s*[:\-]?\s*" + _NUM + r"([^\n]*)", t, re.I):
        i = int(m.group(2))
        tps[i] = _f(m.group(3))
        if m.group(1) or re.search(r"\bhit\b|✅", m.group(4), re.I):
            sig.targets_hit.append(i)
    sig.targets = [tps[k] for k in sorted(tps)]
    for line in swing_block.splitlines():
        m = re.search(r"\b(?:TP|SW|S)\s*\d\s*[:\-]?\s+" + _NUM, line, re.I)
        if m:
            sig.swing_targets.append(_f(m.group(1)))

    lev = (re.search(r"Leverage\s*\n?\s*(\d+(?:\.\d+)?)\s*x", t, re.I)
           or re.search(r"(\d+(?:\.\d+)?)\s*x\s*[-–]\s*\d+\s*x", t, re.I))
    if lev:
        sig.leverage = float(lev.group(1))
    tf = re.search(r"Timeframe\s*\n?\s*([^\n]+)", t, re.I)
    if tf:
        sig.timeframe = tf.group(1).strip()
    conf = re.search(r"Confluence\s*(\d+\s*/\s*\d+)", t, re.I)
    if conf:
        sig.confluence = conf.group(1).replace(" ", "")
    setup = re.search(r"\b(W\d+\s+(?:Long|Short))\b", t, re.I)
    if setup:
        sig.setup = setup.group(1)
    ex = re.search(r"Exited at\s*" + _NUM, t, re.I)
    if ex:
        sig.exit_price = _f(ex.group(1))

    if not sig.symbol or (kind == "new" and not (sig.entry and sig.stop and sig.targets)):
        sig.kind = "unclear" if kind == "new" else kind
    return sig


# ── Claude reader ─────────────────────────────────────────

PROMPT = """This is a crypto perpetual-futures trade signal from a Discord channel (a screenshot or its copied text).
Read it into the JSON schema.

kind: "new" = a fresh trade to open (an ACTIVE card with no targets hit yet). "update" = changes to a trade
already running (a target hit, the stop moved, DCAs cancelled). "close" = the trade is over: CLOSED,
STOPPED OUT, STOPPED IN PROFIT, STOPPED AT BREAKEVEN, or "exit now". "unclear" = not a signal.
symbol: the base coin only, e.g. ONDOUSDT.P -> ONDO.
entry: the entry price (if it says Average Entry, use that number). If a range, the midpoint.
dcas: DCA / re-entry limit prices in listed order. dcas_cancelled: true if they are crossed out or marked cancelled.
stop: the CURRENT stop loss. If it says "moved from X", use the new value, not X.
targets: the take-profit prices under "Scalp Targets" (TP1, TP2 ...) in order, nearest first. targets_hit:
1-based numbers of those marked hit. swing_targets: the prices under the separate "Swing Targets" heading,
which is a second ladder that also uses the labels TP1..TP5 and can overlap the scalp prices; never put
them in targets. Ignore the percentage and R columns.
There may be several screenshots of the same card, scrolled to different parts: combine them into one card.
Chart cards: some cards are a price chart with labelled boxes on the right (TP5 ... TP1, Entry, Add, Stop)
under a title like "RuFiO-0141 · TAO Long · Scalp". Read the prices from the boxes. "Add" rows are DCAs:
in "Add 1.236 144.56" the 1.236 is a Fibonacci level, not a price; the price is 144.56. Tags under the chart
are status: "Stop at BE" means the stop has been moved to the entry (stop = entry, kind = "update");
"TP1 hit" etc. mark targets hit (kind = "update"). If tags are collapsed ("+2"), say in notes that some tags
are hidden.
Several different cards in one screenshot (e.g. a channel's list of posts): read only the topmost card that
is fully visible, ignore the others, and say in notes which card you read.
complete: false if any part the trade needs is not visible in the screenshots: the header (coin and
direction), the entry, the stop, or any scalp target row (including a last row hidden behind the app's
bottom bar). Say in notes what is missing.
leverage: the lowest number of a range like 6x-8x.
exit_price: the exit price on a closed card.

If a number is cut off, blurry or missing, use null and say so in notes. Never guess a number."""

_NUM_OR_NULL = {"anyOf": [{"type": "number"}, {"type": "null"}]}
_STR_OR_NULL = {"anyOf": [{"type": "string"}, {"type": "null"}]}
SCHEMA = {
    "type": "object",
    "properties": {
        "kind": {"type": "string", "enum": list(KINDS)},
        "symbol": _STR_OR_NULL,
        "direction": {"anyOf": [{"type": "string", "enum": ["long", "short"]}, {"type": "null"}]},
        "entry": _NUM_OR_NULL,
        "dcas": {"type": "array", "items": {"type": "number"}},
        "dcas_cancelled": {"type": "boolean"},
        "stop": _NUM_OR_NULL,
        "targets": {"type": "array", "items": {"type": "number"}},
        "swing_targets": {"type": "array", "items": {"type": "number"}},
        "targets_hit": {"type": "array", "items": {"type": "integer"}},
        "leverage": _NUM_OR_NULL,
        "timeframe": {"type": "string"},
        "setup": {"type": "string"},
        "confluence": {"type": "string"},
        "exit_price": _NUM_OR_NULL,
        "notes": {"type": "string"},
        "complete": {"type": "boolean"},
    },
    "required": ["kind", "symbol", "direction", "entry", "dcas", "dcas_cancelled", "stop", "targets",
                 "swing_targets", "targets_hit", "leverage", "timeframe", "setup", "confluence", "exit_price", "notes", "complete"],
    "additionalProperties": False,
}


def _media_type(img: bytes) -> str:
    if img[:8] == b"\x89PNG\r\n\x1a\n":
        return "image/png"
    if img[:4] == b"RIFF" and img[8:12] == b"WEBP":
        return "image/webp"
    return "image/jpeg"


def signal_from_dict(d: dict) -> Signal:
    kind = d.get("kind") if d.get("kind") in KINDS else "unclear"
    return Signal(
        kind=kind,
        symbol=clean_symbol(d.get("symbol")),
        direction=d.get("direction") if d.get("direction") in ("long", "short") else None,
        entry=d.get("entry"),
        dcas=[float(x) for x in d.get("dcas") or []],
        dcas_cancelled=bool(d.get("dcas_cancelled")),
        stop=d.get("stop"),
        targets=[float(x) for x in d.get("targets") or []],
        swing_targets=[float(x) for x in d.get("swing_targets") or []],
        targets_hit=[int(x) for x in d.get("targets_hit") or []],
        leverage=d.get("leverage"),
        timeframe=d.get("timeframe") or "",
        setup=d.get("setup") or "",
        confluence=d.get("confluence") or "",
        exit_price=d.get("exit_price"),
        notes=d.get("notes") or "",
        complete=d.get("complete", True) is not False,
    )


def parse_with_claude(imgs: list[bytes] | None = None, text: str | None = None) -> Signal:
    import anthropic

    client = anthropic.Anthropic(api_key=config.ANTHROPIC_API_KEY or None)
    content: list[dict] = []
    for img in imgs or []:
        content.append({"type": "image", "source": {"type": "base64", "media_type": _media_type(img),
                                                    "data": base64.standard_b64encode(img).decode()}})
    if text:
        content.append({"type": "text", "text": f"<signal>\n{text}\n</signal>"})
    content.append({"type": "text", "text": PROMPT})
    resp = client.messages.create(
        model=config.VISION_MODEL,
        max_tokens=4000,
        output_config={"format": {"type": "json_schema", "schema": SCHEMA}},
        messages=[{"role": "user", "content": content}],
    )
    if resp.stop_reason == "refusal":
        return Signal(kind="unclear", notes="The model declined to read this one.")
    out = next((b.text for b in resp.content if b.type == "text"), "")
    try:
        return signal_from_dict(json.loads(out))
    except (json.JSONDecodeError, TypeError, ValueError):
        return Signal(kind="unclear", notes=f"Could not read the reply: {out[:200]}")


def read_signal(imgs: list[bytes] | None = None, text: str | None = None) -> Signal:
    """Text first (free, exact). Claude for screenshots (one card, any number of
    screenshots), or text the regex can't place."""
    if text and not imgs:
        sig = parse_text(text)
        if sig.kind != "unclear" or not config.ANTHROPIC_API_KEY:
            return sig
    return parse_with_claude(imgs=imgs, text=text)
