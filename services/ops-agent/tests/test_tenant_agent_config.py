"""Tests for tenant-scoped runtime agent configuration & policy enforcement."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import DEFAULT_ORG_A_ID, DEFAULT_ORG_B_ID
from app.db import reset_store
from app.main import create_app
from app.policy import (
    PolicyDeniedError,
    evaluate_action,
    mint_approval_token,
    reset_consumed_jtis,
    verify_approval_token,
)
from app.schemas import ProposedAction
from app.tenant_config import get_effective_tenant_config


def test_tenant_config_api_isolation_and_reset(monkeypatch):
    monkeypatch.setenv("AGENT_INLINE_MOCK", "true")
    monkeypatch.delenv("SUPABASE_DB_URL", raising=False)
    reset_store()
    reset_consumed_jtis()

    app = create_app()
    with TestClient(app) as client:
        # Update Acme FinOps to strict limits
        r_put = client.put(
            "/v1/agents/config",
            headers={"X-Tenant-Id": DEFAULT_ORG_A_ID, "X-User-Role": "approver"},
            json={
                "tenant_id": DEFAULT_ORG_A_ID,
                "config": {
                    "auto_resolve_limit_inr": 0,
                    "refund_approval_limit_inr": 500,
                    "injection_threshold": 0.45,
                    "pause_bank_changes": False,
                    "pause_fraud_flags": False,
                    "agents": {
                        "payments": {
                            "enabled": True,
                            "reply_tone": "formal",
                            "temperature": 0.05,
                            "instructions": "Escalate every refund.",
                        }
                    },
                },
            },
        )
        assert r_put.status_code == 200
        acme = r_put.json()
        assert acme["has_override"] is True
        assert acme["config"]["auto_resolve_limit_inr"] == 0.0
        assert acme["config"]["refund_approval_limit_inr"] == 500.0
        # Mandatory server-side safety locks stay True
        assert acme["config"]["pause_bank_changes"] is True
        assert acme["config"]["pause_fraud_flags"] is True
        assert acme["config"]["agents"]["payments"]["reply_tone"] == "formal"

        # Kaveri Retail remains untouched on defaults
        r_kaveri = client.get(
            f"/v1/agents/config?tenant_id={DEFAULT_ORG_B_ID}",
            headers={"X-Tenant-Id": DEFAULT_ORG_B_ID},
        )
        assert r_kaveri.status_code == 200
        kaveri = r_kaveri.json()
        assert kaveri["has_override"] is False
        assert kaveri["config"]["auto_resolve_limit_inr"] == 500.0

        # Cross-tenant mismatch rejected
        r_mismatch = client.get(
            f"/v1/agents/config?tenant_id={DEFAULT_ORG_B_ID}",
            headers={"X-Tenant-Id": DEFAULT_ORG_A_ID},
        )
        assert r_mismatch.status_code == 403

        # B2-7: agent role may NOT update or reset tenant agent configuration
        r_agent_put = client.put(
            "/v1/agents/config",
            headers={"X-Tenant-Id": DEFAULT_ORG_A_ID, "X-User-Role": "agent"},
            json={"tenant_id": DEFAULT_ORG_A_ID, "config": {"auto_resolve_limit_inr": 9999}},
        )
        assert r_agent_put.status_code == 403

        r_agent_del = client.delete(
            f"/v1/agents/config?tenant_id={DEFAULT_ORG_A_ID}",
            headers={"X-Tenant-Id": DEFAULT_ORG_A_ID, "X-User-Role": "agent"},
        )
        assert r_agent_del.status_code == 403

        # Reset Acme back to env defaults (approver only)
        r_del = client.delete(
            f"/v1/agents/config?tenant_id={DEFAULT_ORG_A_ID}",
            headers={"X-Tenant-Id": DEFAULT_ORG_A_ID, "X-User-Role": "approver"},
        )
        assert r_del.status_code == 200
        assert r_del.json()["has_override"] is False
        assert r_del.json()["config"]["auto_resolve_limit_inr"] == 500.0


def test_policy_and_auto_token_honor_tenant_config(monkeypatch):
    monkeypatch.setenv("AGENT_INLINE_MOCK", "true")
    monkeypatch.delenv("SUPABASE_DB_URL", raising=False)
    reset_store()
    reset_consumed_jtis()

    app = create_app()
    with TestClient(app) as client:
        # Raise Kaveri auto-resolve cap to 1000
        client.put(
            "/v1/agents/config",
            headers={"X-Tenant-Id": DEFAULT_ORG_B_ID, "X-User-Role": "approver"},
            json={
                "tenant_id": DEFAULT_ORG_B_ID,
                "config": {
                    "auto_resolve_limit_inr": 1000,
                    "refund_approval_limit_inr": 3000,
                },
            },
        )

    action = ProposedAction(
        tool="approve_refund",
        args={"order_id": "ord_kaveri_201", "amount_inr": 800, "reason": "ok"},
    )
    facts = {"order_amount_inr": 1500, "kyc_status": "verified", "risk_flag": False}

    # Kaveri auto-resolves ₹800
    kaveri_cfg = get_effective_tenant_config(DEFAULT_ORG_B_ID)
    k_eval = evaluate_action(action, context_facts=facts, tenant_config=kaveri_cfg)
    assert k_eval.auto_allowed is True
    assert k_eval.requires_hitl is False

    token = mint_approval_token(
        tenant_id=DEFAULT_ORG_B_ID,
        tool="approve_refund",
        args=action.args,
        approved_by="auto",
        role="auto_low_risk",
    )
    ok, _ = verify_approval_token(
        token,
        tenant_id=DEFAULT_ORG_B_ID,
        tool="approve_refund",
        args=action.args,
    )
    assert ok is True

    # Acme (default ₹500 cap) rejects ₹800 auto-token and pauses for manager
    acme_cfg = get_effective_tenant_config(DEFAULT_ORG_A_ID)
    a_eval = evaluate_action(action, context_facts=facts, tenant_config=acme_cfg)
    assert a_eval.auto_allowed is False
    assert a_eval.requires_hitl is True

    try:
        mint_approval_token(
            tenant_id=DEFAULT_ORG_A_ID,
            tool="approve_refund",
            args=action.args,
            approved_by="auto",
            role="auto_low_risk",
        )
        raise AssertionError("Expected PolicyDeniedError for Acme ₹800 auto token")
    except PolicyDeniedError:
        pass
