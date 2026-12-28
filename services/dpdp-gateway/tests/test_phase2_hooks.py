"""Tests for Phase 2 pluggable hooks: Postgres audit persistence & local NER provider."""

from __future__ import annotations

import asyncio
from unittest.mock import patch

from app.audit import AuditStore
from app.scrubbers import TokenStreamBuffer, redact_text
from app.scrubbers.ner_pii import detect_ner_pii


def test_ner_provider_none_is_noop_and_missing_spacy_fails_gracefully() -> None:
    text = "Priya Sharma lives at flat 402, Andheri West, Mumbai."
    assert detect_ner_pii(text, provider="none") == []
    with patch("app.scrubbers.ner_pii._load_spacy_model", return_value=None):
        assert detect_ner_pii(text, provider="spacy") == []
        redacted, ents, _ = redact_text(text, ner_provider="spacy")
        assert redacted == text
        assert ents == []


def test_ner_spans_redact_person_and_location_and_stream_buffer_protects_tokens() -> None:
    class _FakeEnt:
        def __init__(self, text: str, label: str, start: int, end: int) -> None:
            self.text = text
            self.label_ = label
            self.start_char = start
            self.end_char = end

    class _FakeDoc:
        def __init__(self) -> None:
            self.ents = [
                _FakeEnt("Priya Sharma", "PERSON", 0, 12),
                _FakeEnt("Mumbai", "GPE", 22, 28),
            ]

    with patch("app.scrubbers.ner_pii._load_spacy_model", return_value=lambda _t: _FakeDoc()):
        out, ents, mapping = redact_text("Priya Sharma lives in Mumbai.", ner_provider="spacy")
        assert "Priya Sharma" not in out
        assert "Mumbai" not in out
        assert [e.type for e in ents] == ["PERSON", "LOCATION"]
        assert set(mapping.values()) == {"Priya Sharma", "Mumbai"}

    tok = "[PII_PERSON_abcdef]"
    buf = TokenStreamBuffer(rehydrate=True)
    emitted: list[str] = []
    for chunk in ["Name [PII_PER", "SON_abc", "def] ok"]:
        part = buf.feed(chunk, {tok: "Priya Sharma"}.get)
        assert "[PII_" not in part
        emitted.append(part)
    emitted.append(buf.flush({tok: "Priya Sharma"}.get))
    assert "".join(emitted) == "Name Priya Sharma ok"


def test_audit_store_calls_postgres_hook_when_configured() -> None:
    store = AuditStore(postgres_dsn="postgresql://demo:demo@127.0.0.1:5432/demo")
    with patch("app.audit._persist_audit_postgres", return_value=True) as mock_pg:
        ev = asyncio.run(
            store.record(
                tenant_id="11111111-1111-1111-1111-111111111111",
                request_id="req_phase2",
                endpoint="/v1/redact",
                entity_counts={"PAN": 1},
                injection_blocked=False,
                risk_score=0.0,
                provider="none",
                latency_ms=1.2,
                action="redacted",
            )
        )
        assert mock_pg.call_count == 1
        assert mock_pg.call_args[0][0] == "postgresql://demo:demo@127.0.0.1:5432/demo"
        assert mock_pg.call_args[0][1].id == ev.id
