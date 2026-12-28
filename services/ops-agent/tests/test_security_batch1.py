"""Regression tests for Security Audit Batch 1 (P3, P5, P6, P8)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.db import ORG_A_ID, get_store
from app.main import app
from app.policy import (
    PolicyDeniedError,
    evaluate_action,
    mint_approval_token,
    verify_approval_token,
)
from app.schemas import ProposedAction
from app.tools import read as read_tools
from app.tools import write as write_tools
from app.tools.pii_proxy import detect_raw_pii_types


def test_p5_tickets_api_and_mcp_read_mask_raw_pii() -> None:
    with TestClient(app) as client:
        resp = client.get("/v1/tickets", headers={"X-Tenant-Id": ORG_A_ID})
        assert resp.status_code == 200
        for t in resp.json()["tickets"]:
            assert detect_raw_pii_types(t.get("body", "")) == []
            assert detect_raw_pii_types(t.get("subject", "")) == []

    @pytest.mark.asyncio
    async def _check() -> None:
        res = await read_tools.list_tickets(ORG_A_ID)
        for t in res["data"]["tickets"]:
            assert detect_raw_pii_types(t.get("body", "")) == []

    import asyncio

    asyncio.run(_check())


def test_p6_approval_token_is_single_use_jti() -> None:
    args = {"order_id": "ord_acme_101", "amount_inr": 250.0, "reason": "test"}
    token = mint_approval_token(
        tenant_id=ORG_A_ID,
        tool="approve_refund",
        args=args,
        approved_by="approver_1",
        role="approver",
    )
    ok, actor = verify_approval_token(
        token,
        tenant_id=ORG_A_ID,
        tool="approve_refund",
        args=args,
    )
    assert ok is True
    assert actor == "approver_1"

    # Second use of exact same token MUST be rejected as replay
    with pytest.raises(PolicyDeniedError, match="already been used"):
        verify_approval_token(
            token,
            tenant_id=ORG_A_ID,
            tool="approve_refund",
            args=args,
        )


def test_p6_and_p8_refund_amount_cap_status_and_idempotency() -> None:
    # Cannot refund more than authoritative order total
    with pytest.raises(PolicyDeniedError, match="exceeds authoritative order total"):
        evaluate_action(
            ProposedAction(
                tool="approve_refund",
                args={"order_id": "ord_acme_101", "amount_inr": 1999.0, "reason": "over"},
            ),
            context_facts={"order_status": "delivered", "order_amount_inr": 1450.0},
        )

    # Cannot refund an already-refunded or fraud-frozen order
    with pytest.raises(PolicyDeniedError, match="cannot be refunded"):
        evaluate_action(
            ProposedAction(
                tool="approve_refund",
                args={"order_id": "ord_acme_101", "amount_inr": 200.0, "reason": "dup"},
            ),
            context_facts={"order_status": "refunded", "order_amount_inr": 1450.0},
        )

    # Write-tool layer rejects duplicate active refund and excessive amount
    bad_args = {"order_id": "ord_acme_101", "amount_inr": 5000.0, "reason": "too much"}
    bad_tok = mint_approval_token(
        tenant_id=ORG_A_ID,
        tool="approve_refund",
        args=bad_args,
        approved_by="approver_1",
        role="approver",
    )
    with pytest.raises(PolicyDeniedError, match="exceeds authoritative order total"):
        write_tools.approve_refund(tenant_id=ORG_A_ID, approval_token=bad_tok, **bad_args)

    # First valid refund succeeds; second refund on same order fails closed
    valid_args = {"order_id": "ord_acme_101", "amount_inr": 1450.0, "reason": "damaged"}
    tok1 = mint_approval_token(
        tenant_id=ORG_A_ID,
        tool="approve_refund",
        args=valid_args,
        approved_by="approver_1",
        role="approver",
    )
    write_tools.approve_refund(tenant_id=ORG_A_ID, approval_token=tok1, **valid_args)

    tok2 = mint_approval_token(
        tenant_id=ORG_A_ID,
        tool="approve_refund",
        args=valid_args,
        approved_by="approver_1",
        role="approver",
    )
    with pytest.raises(PolicyDeniedError, match="cannot be refunded"):
        write_tools.approve_refund(tenant_id=ORG_A_ID, approval_token=tok2, **valid_args)


def test_p6_claim_run_for_resume_is_atomic() -> None:
    store = get_store()
    run_id = "run_atomic_test"
    store.save_run(
        {
            "run_id": run_id,
            "tenant_id": ORG_A_ID,
            "ticket_id": "tkt_acme_01",
            "status": "interrupted",
            "pending_action": {"tool": "approve_refund", "args": {}},
        }
    )
    first = store.claim_run_for_resume(ORG_A_ID, run_id)
    second = store.claim_run_for_resume(ORG_A_ID, run_id)
    assert first is not None and first["status"] == "running"
    assert second is None
