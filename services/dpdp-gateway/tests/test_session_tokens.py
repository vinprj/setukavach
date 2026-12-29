"""Tests for session-scoped stable PII tokenization across multi-turn requests."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

ORG_A = "11111111-1111-1111-1111-111111111111"
ORG_B = "22222222-2222-2222-2222-222222222222"


def _make_client() -> TestClient:
    cfg = Settings(dpdp_env="test", llm_provider="mock", use_memory_vault=True)
    return TestClient(create_app(cfg))


def test_same_session_and_tenant_produce_identical_tokens() -> None:
    with _make_client() as client:
        r1 = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_A, "X-Session-Id": "sess_alpha"},
            json={"text": "My UPI is priya.nair@ybl and phone 9820144512"},
        )
        r2 = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_A, "X-Session-Id": "sess_alpha"},
            json={"text": "Please check priya.nair@ybl again, thanks"},
        )
        assert r1.status_code == 200 and r2.status_code == 200
        tok1 = next(e["token"] for e in r1.json()["entities"] if e["type"] == "UPI")
        tok2 = next(e["token"] for e in r2.json()["entities"] if e["type"] == "UPI")
        assert tok1 == tok2


def test_different_session_or_tenant_produces_unlinkable_tokens() -> None:
    with _make_client() as client:
        a1 = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_A, "X-Session-Id": "sess_1"},
            json={"text": "UPI priya.nair@ybl"},
        ).json()["entities"][0]["token"]
        a2 = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_A, "X-Session-Id": "sess_2"},
            json={"text": "UPI priya.nair@ybl"},
        ).json()["entities"][0]["token"]
        b1 = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_B, "X-Session-Id": "sess_1"},
            json={"text": "UPI priya.nair@ybl"},
        ).json()["entities"][0]["token"]
        assert a1 != a2
        assert a1 != b1


def test_absent_session_uses_random_per_request_salt() -> None:
    with _make_client() as client:
        t1 = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_A},
            json={"text": "UPI priya.nair@ybl"},
        ).json()["entities"][0]["token"]
        t2 = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_A},
            json={"text": "UPI priya.nair@ybl"},
        ).json()["entities"][0]["token"]
        assert t1 != t2


def test_cross_format_canonicalization_produces_identical_tokens() -> None:
    from app.scrubbers.indian_pii import compute_verhoeff_check_digit

    base = "45678901234"
    aadhaar = f"{base}{compute_verhoeff_check_digit(base)}"
    spaced = f"{aadhaar[:4]} {aadhaar[4:8]} {aadhaar[8:]}"

    with _make_client() as client:
        headers = {"X-Tenant-Id": ORG_A, "X-Session-Id": "sess_canon"}

        def _tok(text: str, ent_type: str) -> str:
            r = client.post("/v1/redact", headers=headers, json={"text": text})
            assert r.status_code == 200
            return next(e["token"] for e in r.json()["entities"] if e["type"] == ent_type)

        # Phone formats
        p1 = _tok("Call +91 98201-44512", "PHONE")
        p2 = _tok("Call 9820144512", "PHONE")
        p3 = _tok("Call 098201 44512", "PHONE")
        assert p1 == p2 == p3

        # UPI case insensitivity
        u1 = _tok("UPI Priya.Nair@YBL", "UPI")
        u2 = _tok("UPI priya.nair@ybl", "UPI")
        assert u1 == u2

        # Aadhaar spaced vs compact
        a1 = _tok(f"Aadhaar {spaced}", "AADHAAR")
        a2 = _tok(f"Aadhaar {aadhaar}", "AADHAAR")
        assert a1 == a2


def test_session_salt_uses_unambiguous_framing() -> None:
    from app.main import _resolve_session_salt

    cfg = Settings(dpdp_env="test", llm_provider="mock", use_memory_vault=True)
    s1 = _resolve_session_salt(cfg, "tenant|a", "sess")
    s2 = _resolve_session_salt(cfg, "tenant", "a|sess")
    assert s1 != s2
