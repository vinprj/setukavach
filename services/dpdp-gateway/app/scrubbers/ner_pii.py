"""Pluggable opt-in local NER detector (e.g., spaCy) for free-form names & addresses.

Disabled by default (`NER_PROVIDER=none`) so the gateway stays lightweight and zero-bloat.
When `NER_PROVIDER=spacy` is set and spaCy + a model are installed, PERSON and GPE/LOC/FAC
spans are emitted as `[PII_PERSON_...]` / `[PII_LOCATION_...]`.
"""

from __future__ import annotations

import logging
from functools import lru_cache
from typing import Any

from app.scrubbers.indian_pii import RawMatch

logger = logging.getLogger(__name__)

_LABEL_MAP = {
    "PERSON": "PERSON",
    "GPE": "LOCATION",
    "LOC": "LOCATION",
    "FAC": "LOCATION",
}


@lru_cache(maxsize=2)
def _load_spacy_model(model_name: str) -> Any | None:
    try:
        import spacy  # type: ignore[import-not-found]
    except ImportError:
        logger.warning(
            "NER_PROVIDER=spacy requested, but spaCy is not installed. "
            "Install optional dependencies: uv pip install spacy && "
            "python -m spacy download %s",
            model_name,
        )
        return None
    try:
        return spacy.load(model_name)
    except Exception as exc:
        logger.warning("Failed to load spaCy model %r: %s", model_name, exc)
        return None


def detect_ner_pii(
    text: str,
    *,
    provider: str = "none",
    model_name: str = "en_core_web_sm",
) -> list[RawMatch]:
    """Run optional local NER for free-form person names and locations."""
    mode = (provider or "none").strip().lower()
    if not text or mode in {"none", "off", "false", "0"}:
        return []
    if mode != "spacy":
        logger.debug("Unsupported NER_PROVIDER=%r; skipping local NER pass.", provider)
        return []

    nlp = _load_spacy_model(model_name)
    if nlp is None:
        return []

    doc = nlp(text)
    matches: list[RawMatch] = []
    for ent in getattr(doc, "ents", ()):
        mapped = _LABEL_MAP.get(getattr(ent, "label_", ""))
        if not mapped:
            continue
        raw = str(ent.text)
        if len(raw.strip()) < 2:
            continue
        matches.append(
            RawMatch(
                entity_type=mapped,  # type: ignore[arg-type]
                start=int(ent.start_char),
                end=int(ent.end_char),
                confidence=0.80,
                detector="ner",
                raw_value=raw,
                canonical_value=" ".join(raw.lower().split()),
            )
        )
    return matches
