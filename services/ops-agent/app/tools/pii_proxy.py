"""Zero-PII Tool Proxy helpers for inter-agent handoffs, traces, and vaulted tokens."""

from __future__ import annotations

import re
from typing import Any

# Matches canonical `[PII_<TYPE>_<6-hex>]` tokens issued by dpdp-gateway.
PII_TOKEN_RE = re.compile(
    r"\[PII_(?:AADHAAR|PAN|UPI|PHONE|IFSC|BANK_ACCOUNT|GSTIN|UTR|EMAIL|PERSON|LOCATION)_[0-9a-f]{6}\]"
)

# Defense-in-depth detectors to catch accidental raw Indian PII in handoffs/traces.
_RAW_AADHAAR_RE = re.compile(r"(?<!\d)\d{4}[\s\-]\d{4}[\s\-]\d{4}(?!\d)")
_RAW_PAN_RE = re.compile(r"\b[A-Z]{5}\d{4}[A-Z]\b")
_RAW_GSTIN_RE = re.compile(
    r"\b(?:0[1-9]|[1-2][0-9]|3[0-8]|97|99)[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b"
)
_RAW_IFSC_RE = re.compile(r"\b[A-Z]{4}0[A-Z0-9]{6}\b")
_RAW_UPI_RE = re.compile(
    r"\b[a-zA-Z0-9][a-zA-Z0-9._\-]{1,63}@"
    r"(?:okaxis|okicici|oksbi|okhdfcbank|ybl|paytm|ibl|axl|upi|apl|fam|freecharge)\b",
    re.IGNORECASE,
)
_RAW_PHONE_RE = re.compile(r"(?<!\d)(?:\+91[\s\-]?|0)?[6-9]\d{4}[\s\-]?\d{5}(?!\d)")

_RAW_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("AADHAAR", _RAW_AADHAAR_RE),
    ("GSTIN", _RAW_GSTIN_RE),
    ("PAN", _RAW_PAN_RE),
    ("IFSC", _RAW_IFSC_RE),
    ("UPI", _RAW_UPI_RE),
    ("PHONE", _RAW_PHONE_RE),
)


def mask_upi_preview(upi: str | None) -> str:
    """Return a non-sensitive masked display string like `ro***@okhdfcbank`."""
    if not upi:
        return "***"
    if PII_TOKEN_RE.fullmatch(upi.strip()):
        return upi.strip()
    if "@" not in upi:
        return "***"
    local, handle = upi.split("@", 1)
    prefix = local[:2] if len(local) >= 2 else "*"
    return f"{prefix}***@{handle}"


def detect_raw_pii_types(text: str) -> list[str]:
    """Return list of raw Indian PII entity types found in text (empty when clean)."""
    if not text:
        return []
    found: list[str] = []
    for label, pattern in _RAW_PATTERNS:
        if pattern.search(text):
            found.append(label)
    return found


def scrub_text_for_handoff(text: str) -> str:
    """Replace any accidentally leaked raw Indian PII with opaque category placeholders."""
    if not text:
        return ""
    cleaned = text
    for label, pattern in _RAW_PATTERNS:
        cleaned = pattern.sub(f"[REDACTED_{label}]", cleaned)
    return cleaned


def scrub_payload_for_agent(value: Any) -> Any:
    """Recursively sanitize dicts/lists/strings so inter-agent messages stay Zero-PII."""
    if isinstance(value, str):
        return scrub_text_for_handoff(value)
    if isinstance(value, list):
        return [scrub_payload_for_agent(item) for item in value]
    if isinstance(value, dict):
        return {k: scrub_payload_for_agent(v) for k, v in value.items()}
    return value


def extract_upi_token(redacted_text: str) -> str | None:
    """Extract the most recently mentioned `[PII_UPI_xxxxxx]` token from redacted text."""
    matches = re.findall(r"\[PII_UPI_[0-9a-f]{6}\]", redacted_text or "")
    return matches[-1] if matches else None
