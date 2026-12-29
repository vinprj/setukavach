"""Batch 2 security hardening tests (B2-1, B2-2, B2-3, B2-6, B2-7)."""

from __future__ import annotations

import inspect

import pytest
from fastapi.testclient import TestClient

from app.config import DEFAULT_ORG_A_ID, DEFAULT_ORG_B_ID, reload_settings
from app.db import get_store, reset_store
from app.main import create_app
from app.mcp_server import create_mcp_server
from app.policy import (
    PolicyDeniedError,
    mint_approval_token,
    reset_consumed_jtis,
    verify_approval_token,
)


def test_prod_rejects_dev_header_and_missing_policy_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPS_AGENT_ENV", "prod")
    monkeypatch.setenv("AUTH_MODE", "dev_header")
    monkeypatch.setenv("POLICY_TOKEN_SECRET", "a" * 32)
    with pytest.raises(ValueError, match="dev_header"):
        reload_settings()

    monkeypatch.setenv("AUTH_MODE", "supabase")
    monkeypatch.delenv("POLICY_TOKEN_SECRET", raising=False)
    with pytest.raises(ValueError, match="POLICY_TOKEN_SECRET"):
        reload_settings()

    # Restore safe test settings
    monkeypatch.setenv("OPS_AGENT_ENV", "test")
    monkeypatch.setenv("AUTH_MODE", "dev_header")
    monkeypatch.setenv("POLICY_TOKEN_SECRET", "test-secret-key")
    reload_settings()


def test_supabase_auth_mode_returns_401_without_bearer(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPS_AGENT_ENV", "test")
    monkeypatch.setenv("AUTH_MODE", "supabase")
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    monkeypatch.setenv("AGENT_INLINE_MOCK", "true")
    monkeypatch.delenv("SUPABASE_DB_URL", raising=False)
    reload_settings()
    reset_store()

    try:
        app = create_app()
        with TestClient(app) as client:
            assert client.get("/v1/tickets").status_code == 401
            assert client.post("/v1/runs", json={"ticket_id": "tkt_acme_01"}).status_code == 401
            assert client.put("/v1/agents/config", json={"config": {}}).status_code == 401
            assert client.get("/v1/agents/config").status_code == 401
            # MCP mount also requires authentication (B2-3)
            assert client.post("/mcp/", json={}).status_code == 401
    finally:
        monkeypatch.setenv("AUTH_MODE", "dev_header")
        reload_settings()


def test_resolve_tenant_id_blocks_mismatch_even_without_explicit_header(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("OPS_AGENT_ENV", "test")
    monkeypatch.setenv("AUTH_MODE", "dev_header")
    monkeypatch.setenv("AGENT_INLINE_MOCK", "true")
    monkeypatch.delenv("SUPABASE_DB_URL", raising=False)
    reload_settings()
    reset_store()

    app = create_app()
    with TestClient(app) as client:
        # No X-Tenant-Id header -> ctx.tenant_id defaults to ORG_A.
        # Supplying tenant_id=ORG_B must return 403 (B2-2).
        r = client.get(f"/v1/tickets?tenant_id={DEFAULT_ORG_B_ID}")
        assert r.status_code == 403
        r_cfg = client.get(f"/v1/agents/config?tenant_id={DEFAULT_ORG_B_ID}")
        assert r_cfg.status_code == 403
        assert DEFAULT_ORG_A_ID != DEFAULT_ORG_B_ID


def test_persistent_jti_blocks_replay(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPS_AGENT_ENV", "test")
    monkeypatch.setenv("AGENT_INLINE_MOCK", "true")
    monkeypatch.delenv("SUPABASE_DB_URL", raising=False)
    reload_settings()
    reset_store()
    reset_consumed_jtis()

    args = {"order_id": "ord_acme_101", "amount_inr": 400, "reason": "damaged"}
    token = mint_approval_token(
        tenant_id=DEFAULT_ORG_A_ID,
        tool="approve_refund",
        args=args,
        approved_by="mgr-1",
        role="approver",
    )
    ok, actor = verify_approval_token(
        token,
        tenant_id=DEFAULT_ORG_A_ID,
        tool="approve_refund",
        args=args,
    )
    assert ok is True
    assert actor == "mgr-1"

    # Second use must fail with replay error
    with pytest.raises(PolicyDeniedError, match="replay"):
        verify_approval_token(
            token,
            tenant_id=DEFAULT_ORG_A_ID,
            tool="approve_refund",
            args=args,
        )

    # Confirm ledger lives on OpsStore (not a hidden module dict)
    assert len(getattr(get_store(), "_data", {}).get("policy_token_jti", {})) == 1


@pytest.mark.asyncio
async def test_mcp_tools_omit_caller_tenant_id() -> None:
    server = create_mcp_server()
    tools = await server.list_tools()
    assert len(tools) == 8
    for tool in tools:
        schema = getattr(tool, "input_schema", None) or getattr(tool, "parameters", {}) or {}
        params = schema.get("properties", {}) if isinstance(schema, dict) else {}
        assert "tenant_id" not in params, f"MCP tool {tool.name} still exposes tenant_id"
    _ = inspect.signature
