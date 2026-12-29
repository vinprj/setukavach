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
