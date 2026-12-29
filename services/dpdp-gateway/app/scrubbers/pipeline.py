"""Orchestrates structured + Hinglish/OCR Indian PII detection and tokenization."""

from __future__ import annotations

import hashlib
import re
import secrets
import struct
from collections.abc import Iterable
from dataclasses import dataclass

from app.schemas import DetectedEntity, DetectorType, EntityType
from app.scrubbers.email_pii import detect_email_pii
from app.scrubbers.hinglish import detect_hinglish_ocr_pii
from app.scrubbers.indian_pii import RawMatch, detect_structured_pii
from app.scrubbers.ner_pii import detect_ner_pii

PII_TOKEN_PATTERN = re.compile(
    r"\[PII_(?:AADHAAR|PAN|UPI|PHONE|IFSC|BANK_ACCOUNT|GSTIN|UTR|EMAIL|PERSON|LOCATION)_[0-9a-f]{6}\]"
)

_TYPE_PRIORITY: dict[EntityType, int] = {
    "AADHAAR": 11,
    "GSTIN": 10,
    "PAN": 9,
    "IFSC": 8,
    "UTR": 7,
    "UPI": 6,
    "BANK_ACCOUNT": 5,
    "PHONE": 4,
    "EMAIL": 3,
    "PERSON": 2,
    "LOCATION": 1,
}


@dataclass(frozen=True)
class RedactionCandidate:
    entity_type: EntityType
    start: int
    end: int
    confidence: float
    detector: DetectorType
    raw_value: str
    canonical_value: str


def _resolve_overlaps(matches: list[RawMatch]) -> list[RawMatch]:
    """Greedily pick non-overlapping spans preferring confidence, priority, and length."""
    if not matches:
        return []

    ranked = sorted(
        matches,
        key=lambda m: (
            m.confidence,
            _TYPE_PRIORITY[m.entity_type],
            m.end - m.start,
            -m.start,
        ),
        reverse=True,
    )

    chosen: list[RawMatch] = []
    for cand in ranked:
        if any(not (cand.end <= ex.start or cand.start >= ex.end) for ex in chosen):
            continue
        chosen.append(cand)

    chosen.sort(key=lambda m: m.start)
    return chosen


def _mint_token(entity_type: EntityType, canonical_value: str, salt: bytes) -> str:
    type_bytes = entity_type.encode("utf-8")
    value_bytes = canonical_value.encode("utf-8")
    # Length-prefixed framing prevents delimiter collisions across type/value boundaries.
    framed = (
        struct.pack(">I", len(salt))
        + salt
        + struct.pack(">I", len(type_bytes))
        + type_bytes
        + struct.pack(">I", len(value_bytes))
        + value_bytes
    )
    digest = hashlib.sha256(framed)
    hex6 = digest.hexdigest()[:6]
    return f"[PII_{entity_type}_{hex6}]"


def redact_text(
    text: str,
    *,
    salt: bytes | None = None,
    existing_map: dict[tuple[EntityType, str], str] | None = None,
    redact_emails: bool = False,
    email_allowlist_domains: Iterable[str] | None = None,
    ner_provider: str = "none",
    ner_spacy_model: str = "en_core_web_sm",
) -> tuple[str, list[DetectedEntity], dict[str, str]]:
    """Detect and replace Indian PII with `[PII_<TYPE>_<6-hex>]` placeholders.

    Returns:
        (redacted_text, entities, token_to_raw_map)
    """
    if not text:
        return text, [], {}

    raw_matches = detect_structured_pii(text)
    raw_matches.extend(detect_hinglish_ocr_pii(text))
    if redact_emails:
        raw_matches.extend(detect_email_pii(text, allowlist_domains=email_allowlist_domains))
    if ner_provider and ner_provider.lower() != "none":
        raw_matches.extend(
            detect_ner_pii(text, provider=ner_provider, model_name=ner_spacy_model)
        )
    selected = _resolve_overlaps(raw_matches)

    if not selected:
        return text, [], {}

    token_salt = salt if salt is not None else secrets.token_bytes(16)
    canonical_to_token = existing_map if existing_map is not None else {}
    token_map: dict[str, str] = {}
    used_tokens: set[str] = set(canonical_to_token.values())

    parts: list[str] = []
    entities: list[DetectedEntity] = []
    cursor = 0

    for match in selected:
        parts.append(text[cursor : match.start])
        key = (match.entity_type, match.canonical_value)
        token = canonical_to_token.get(key)
        if token is None:
            token = _mint_token(match.entity_type, match.canonical_value, token_salt)
            # Avoid rare 6-hex collision within the same request.
            attempt = 0
            while token in used_tokens:
                attempt += 1
                token = _mint_token(
                    match.entity_type,
                    f"{match.canonical_value}#{attempt}",
                    token_salt,
                )
            canonical_to_token[key] = token
            used_tokens.add(token)

        token_map.setdefault(token, match.raw_value)
        parts.append(token)
        entities.append(
            DetectedEntity(
                type=match.entity_type,
                token=token,
                start=match.start,
                end=match.end,
                confidence=round(match.confidence, 3),
                detector=match.detector,
            )
        )
        cursor = match.end

    parts.append(text[cursor:])
    return "".join(parts), entities, token_map
