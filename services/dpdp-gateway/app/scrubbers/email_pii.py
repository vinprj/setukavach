"""Opt-in personal email detector (including obfuscated `at ... dot ...` forms)."""

from __future__ import annotations

import re
from collections.abc import Iterable

from app.scrubbers.indian_pii import RawMatch

_STANDARD_EMAIL_RE = re.compile(
    r"(?<![A-Za-z0-9._%+\-])"
    r"([A-Za-z0-9][A-Za-z0-9._%+\-]{0,63})"
    r"@"
    r"([A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9\-]+)*\.[A-Za-z]{2,24})"
    r"(?![A-Za-z0-9\-])"
)

_OBFUSCATED_EMAIL_RE = re.compile(
    r"(?<![A-Za-z0-9._%+\-])"
    r"([A-Za-z0-9][A-Za-z0-9._%+\-]{1,63})"
    r"\s*(?:\[at\]|\(at\)|\bat\b)\s*"
    r"([A-Za-z0-9][A-Za-z0-9\-]{1,61})"
    r"(?:\s*(?:\[dot\]|\(dot\)|\bdot\b|\.)\s*([A-Za-z]{2,24})){1,2}"
    r"(?![A-Za-z0-9\-])",
    re.IGNORECASE,
)


def _normalize_allowlist(domains: Iterable[str] | None) -> frozenset[str]:
    if not domains:
        return frozenset()
    return frozenset(d.strip().lower().lstrip("@.") for d in domains if d and d.strip())


def _is_allowlisted(domain: str, allowlist: frozenset[str]) -> bool:
    if not allowlist:
        return False
    dom = domain.lower().strip(".")
    return any(dom == allowed or dom.endswith(f".{allowed}") for allowed in allowlist)


def detect_email_pii(
    text: str,
    *,
    allowlist_domains: Iterable[str] | None = None,
) -> list[RawMatch]:
    """Detect standard and obfuscated email addresses outside allowlisted domains."""
    if not text:
        return []
    allowlist = _normalize_allowlist(allowlist_domains)
    matches: list[RawMatch] = []

    for m in _STANDARD_EMAIL_RE.finditer(text):
        local, domain = m.group(1), m.group(2)
        if _is_allowlisted(domain, allowlist):
            continue
        raw = m.group(0)
        matches.append(
            RawMatch(
                entity_type="EMAIL",
                start=m.start(),
                end=m.end(),
                confidence=0.96,
                detector="regex",
                raw_value=raw,
                canonical_value=f"{local.lower()}@{domain.lower()}",
            )
        )

    for m in _OBFUSCATED_EMAIL_RE.finditer(text):
        raw = m.group(0)
        normalized = re.sub(r"\s*(?:\[at\]|\(at\)|\bat\b)\s*", "@", raw, flags=re.IGNORECASE)
        normalized = re.sub(
            r"\s*(?:\[dot\]|\(dot\)|\bdot\b)\s*", ".", normalized, flags=re.IGNORECASE
        )
        normalized = re.sub(r"\s*\.\s*", ".", normalized).lower()
        if "@" not in normalized:
            continue
        domain = normalized.rsplit("@", 1)[1]
        if "." not in domain or _is_allowlisted(domain, allowlist):
            continue
        matches.append(
            RawMatch(
                entity_type="EMAIL",
                start=m.start(),
                end=m.end(),
                confidence=0.88,
                detector="hinglish",
                raw_value=raw,
                canonical_value=normalized,
            )
        )

    return matches
