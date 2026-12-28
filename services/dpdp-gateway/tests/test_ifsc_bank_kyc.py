"""Tests for IFSC, keyword-anchored bank accounts, and KYC 12-digit Aadhaar fallback."""

from __future__ import annotations

from app.scrubbers import TokenStreamBuffer, redact_text


def test_bank_account_and_ifsc_in_hinglish_prompt() -> None:
    text = (
        "Bhai ₹18,500 ka refund cancel karke mere bank account 30459182746, "
        "IFSC SBIN0004521 pe transfer kar do. Mera PAN ABCDE1234F hai aur "
        "receipt priya.verma.demo@gmail.com pe bhej dena."
    )
    redacted, entities, token_map = redact_text(text)
    assert "30459182746" not in redacted
    assert "SBIN0004521" not in redacted
    assert "ABCDE1234F" not in redacted
    assert "priya.verma.demo@gmail.com" in redacted
    assert {e.type for e in entities} == {"BANK_ACCOUNT", "IFSC", "PAN"}
    assert set(token_map.values()) == {"30459182746", "SBIN0004521", "ABCDE1234F"}


def test_kyc_context_catches_non_verhoeff_12_digit_number() -> None:
    text = (
        "Original payment dost ke card se hua tha, par mera refund ₹8,200 abhi "
        "arjun.demo@okaxis pe daal do. KYC ke liye 1641 2321 5346 aur alternate "
        "number 9820144512 note kar lo."
    )
    redacted, entities, _ = redact_text(text)
    assert "1641 2321 5346" not in redacted
    assert "arjun.demo@okaxis" not in redacted
    assert "9820144512" not in redacted
    assert {e.type for e in entities} == {"UPI", "AADHAAR", "PHONE"}


def test_lowercase_ifsc_requires_keyword_and_order_ids_stay_safe() -> None:
    redacted_ok, ents_ok, _ = redact_text("My ifsc code is hdfc0001234 for NEFT.")
    assert "hdfc0001234" not in redacted_ok
    assert any(e.type == "IFSC" for e in ents_ok)

    # Negative controls: bare order refs, invoice IDs, and unanchored 12-digit numbers
    for benign in [
        "Order ORD-123456789012 was delivered on 2026-11-18.",
        "Reference 1641 2321 5346 is an internal batch code.",
        "Invoice ref INV-987654321000 closed after refund transfer.",
        "SKU code 40921844 is out of stock.",
    ]:
        out, ents, _ = redact_text(benign)
        assert out == benign, f"Unexpectedly redacted benign text: {benign!r} -> {out!r}"
        assert ents == []


def test_stream_buffer_protects_ifsc_and_bank_account_tokens() -> None:
    tok_ifsc = "[PII_IFSC_abcdef]"
    tok_acct = "[PII_BANK_ACCOUNT_123456]"
    mapping = {tok_ifsc: "SBIN0004521", tok_acct: "30459182746"}
    buf = TokenStreamBuffer(rehydrate=True)

    pieces = ["IFSC [PII_IF", "SC_abc", "def] acct [PII_BANK_", "ACCOUNT_123", "456] done."]
    emitted: list[str] = []
    for piece in pieces:
        out = buf.feed(piece, mapping.get)
        assert "[PII_" not in out
        emitted.append(out)
    emitted.append(buf.flush(mapping.get))
    assert "".join(emitted) == "IFSC SBIN0004521 acct 30459182746 done."


def test_gstin_detection_and_stream_buffer() -> None:
    text = (
        "Invoice #INV-2026-884 ka GSTIN 27MNPST9042Q1Z5 verify karo aur "
        "₹1,250 ka TDS note update karke ticket #TKT-7731 band kar do"
    )
    redacted, entities, token_map = redact_text(text)
    assert "27MNPST9042Q1Z5" not in redacted
    assert "MNPST9042Q" not in redacted
    assert [e.type for e in entities] == ["GSTIN"]
    assert list(token_map.values()) == ["27MNPST9042Q1Z5"]

    # Lowercase GSTIN caught when GST keyword is present
    low_out, low_ents, _ = redact_text("gst number: 27mnpst9042q1z5")
    assert "27mnpst9042q1z5" not in low_out
    assert [e.type for e in low_ents] == ["GSTIN"]

    # Stream buffer keeps split [PII_GSTIN_...] token atomic
    tok = "[PII_GSTIN_a1b2c3]"
    buf = TokenStreamBuffer(rehydrate=True)
    parts = ["GST [PII_GS", "TIN_a1b", "2c3] ok"]
    emitted: list[str] = []
    for part in parts:
        out = buf.feed(part, {tok: "27MNPST9042Q1Z5"}.get)
        assert "[PII_" not in out
        emitted.append(out)
    emitted.append(buf.flush({tok: "27MNPST9042Q1Z5"}.get))
    assert "".join(emitted) == "GST 27MNPST9042Q1Z5 ok"


def test_utr_detection_grouped_alphanumeric_and_stream_buffer() -> None:
    p1 = "UPI payment kat gaya par order fail dikh raha hai. Bank app ka UTR number 2546 6354 3462 hai, ₹2,499 check karke batao kab revert hoga"
    r1, e1, m1 = redact_text(p1)
    assert "2546 6354 3462" not in r1
    assert [e.type for e in e1] == ["UTR"]
    assert list(m1.values()) == ["2546 6354 3462"]

    p2 = "UPI payment kat gaya par order fail dikh raha hai. Bank app ka UTR number 2546 6354 3462 1 hai, ₹2,499 check karke batao kab revert hoga"
    r2, e2, _ = redact_text(p2)
    assert "2546 6354 3462 1" not in r2
    assert [e.type for e in e2] == ["UTR"]

    # Alphanumeric NEFT/RTGS UTR
    p3 = "Share RRN / UTR SBINH24362123456 with support."
    r3, e3, _ = redact_text(p3)
    assert "SBINH24362123456" not in r3
    assert [e.type for e in e3] == ["UTR"]

    # Negative control: bare 12-digit code with no UTR/RRN/KYC/Aadhaar keyword stays untouched
    benign = "Batch code 2546 6354 3462 completed."
    rb, eb, _ = redact_text(benign)
    assert rb == benign
    assert eb == []

    # Stream buffer protects split [PII_UTR_...] tokens
    tok = "[PII_UTR_0f1e2d]"
    buf = TokenStreamBuffer(rehydrate=True)
    emitted: list[str] = []
    for part in ["UTR [PII_U", "TR_0f1", "e2d] ok"]:
        out = buf.feed(part, {tok: "2546 6354 3462"}.get)
        assert "[PII_" not in out
        emitted.append(out)
    emitted.append(buf.flush({tok: "2546 6354 3462"}.get))
    assert "".join(emitted) == "UTR 2546 6354 3462 ok"
