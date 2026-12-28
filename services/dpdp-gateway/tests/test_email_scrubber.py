"""Tests for opt-in personal email scrubbing (standard + obfuscated + allowlist + SSE)."""

from __future__ import annotations

from app.scrubbers import TokenStreamBuffer, redact_text


def test_emails_untouched_by_default() -> None:
    text = "Send receipt to priya.verma.demo@gmail.com or neha.ops at gmail dot com."
    out, ents, _ = redact_text(text)
    assert out == text
    assert ents == []


def test_opt_in_email_redacts_standard_and_obfuscated_respecting_allowlist() -> None:
    text = (
        "CC support@acmefinops.example, reply to priya.verma.demo@gmail.com, "
        "and forward invoice to neha.ops at gmail dot com."
    )
    out, ents, mapping = redact_text(
        text,
        redact_emails=True,
        email_allowlist_domains=["acmefinops.example"],
    )
    assert "support@acmefinops.example" in out
    assert "priya.verma.demo@gmail.com" not in out
    assert "neha.ops at gmail dot com" not in out
    assert [e.type for e in ents] == ["EMAIL", "EMAIL"]
    assert set(mapping.values()) == {"priya.verma.demo@gmail.com", "neha.ops at gmail dot com"}


def test_opt_in_email_does_not_steal_upi_handles() -> None:
    out, ents, _ = redact_text(
        "Pay arjun@okaxis and email arjun@gmail.com",
        redact_emails=True,
    )
    assert "arjun@okaxis" not in out
    assert "arjun@gmail.com" not in out
    assert {e.type for e in ents} == {"UPI", "EMAIL"}


def test_stream_buffer_protects_split_email_token() -> None:
    tok = "[PII_EMAIL_12ab34]"
    buf = TokenStreamBuffer(rehydrate=True)
    emitted: list[str] = []
    for chunk in ["Email [PII_EM", "AIL_12a", "b34] ok"]:
        out = buf.feed(chunk, {tok: "priya@gmail.com"}.get)
        assert "[PII_" not in out
        emitted.append(out)
    emitted.append(buf.flush({tok: "priya@gmail.com"}.get))
    assert "".join(emitted) == "Email priya@gmail.com ok"
