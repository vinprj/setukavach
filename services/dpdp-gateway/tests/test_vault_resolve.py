"""Tests for internal-only POST /v1/vault/resolve with tenant isolation & secret auth."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app

ORG_A = "11111111-1111-1111-1111-111111111111"
ORG_B = "22222222-2222-2222-2222-222222222222"
SECRET = "test-internal-secret-value"


def _make_client() -> TestClient:
    cfg = Settings(
        dpdp_env="test",
        llm_provider="mock",
        use_memory_vault=True,
        internal_vault_secret=SECRET,
    )
    return TestClient(create_app(cfg))


def test_vault_resolve_requires_internal_secret_and_isolates_tenants() -> None:
    with _make_client() as client:
        # 1. Redact and store token in Org A vault
        red = client.post(
            "/v1/redact",
            headers={"X-Tenant-Id": ORG_A, "X-Request-Id": "req_vault_1"},
            json={"text": "Update UPI to priya.new@okhdfcbank", "store_vault": True},
        )
        assert red.status_code == 200
        tok = red.json()["entities"][0]["token"]

        # 2. Missing or wrong secret -> 403
        missing = client.post(
            "/v1/vault/resolve",
            json={"tenant_id": ORG_A, "request_id": "req_vault_1", "tokens": [tok]},
        )
        assert missing.status_code == 403

        wrong = client.post(
            "/v1/vault/resolve",
            headers={"X-Internal-Service-Key": "wrong-key"},
            json={"tenant_id": ORG_A, "request_id": "req_vault_1", "tokens": [tok]},
        )
        assert wrong.status_code == 403

        # 3. Cross-tenant resolution returns null (cannot decrypt Org A token)
        cross = client.post(
            "/v1/vault/resolve",
            headers={"X-Internal-Service-Key": SECRET, "X-Tenant-Id": ORG_B},
            json={"tenant_id": ORG_B, "request_id": "req_vault_1", "tokens": [tok]},
        )
        assert cross.status_code == 200
        assert cross.json()["resolved"][tok] is None

        # 4. Header/body tenant mismatch -> 403
        mismatch = client.post(
            "/v1/vault/resolve",
            headers={"X-Internal-Service-Key": SECRET, "X-Tenant-Id": ORG_B},
            json={"tenant_id": ORG_A, "request_id": "req_vault_1", "tokens": [tok]},
        )
        assert mismatch.status_code == 403

        # 5. Legitimate Org A internal resolver succeeds
        ok = client.post(
            "/v1/vault/resolve",
            headers={"X-Internal-Service-Key": SECRET, "X-Tenant-Id": ORG_A},
            json={"tenant_id": ORG_A, "request_id": "req_vault_1", "tokens": [tok]},
        )
        assert ok.status_code == 200
        assert ok.json()["resolved"][tok] == "priya.new@okhdfcbank"

        # 6. Audit log NEVER contains resolved raw UPI or vault resolve payloads
        aud = client.get(f"/v1/audit?tenant_id={ORG_A}&limit=20").json()["events"]
        assert "priya.new@okhdfcbank" not in str(aud)
