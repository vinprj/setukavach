"""Tests for Blueprint Phase 1: Supervisor + 4 Specialists, Tiered Autonomy & Zero-PII Proxy."""

from __future__ import annotations

import json

import pytest

from app.db import ORG_A_ID, get_store
from app.graph import get_runner
from app.policy import PolicyDeniedError, evaluate_action, mint_approval_token
from app.schemas import ProposedAction
from app.tools.pii_proxy import detect_raw_pii_types


@pytest.mark.asyncio
async def test_supervisor_routes_to_correct_specialists_with_zero_pii_handoffs():
    runner = get_runner()

    # 1. Refund -> Payments specialist
    r_pay = await runner.start_run(
        tenant_id=ORG_A_ID,
        ticket_id="tkt_acme_02",
        user_id="agent-1",
        role="agent",
    )
    assert r_pay.status == "interrupted"
    assert r_pay.autonomy_decision == "needs_signoff"
    assert any(
        h.from_agent == "intake_guard" and h.to_agent == "supervisor"
        for h in r_pay.handoffs
    )
    assert any(h.from_agent == "supervisor" and h.to_agent == "payments" for h in r_pay.handoffs)
    assert any(h.from_agent == "payments" and h.to_agent == "policy_gate" for h in r_pay.handoffs)

    # Zero raw Indian PII anywhere in handoffs, trace, or pending_action
    blob_pay = json.dumps(
        {
            "handoffs": [h.model_dump() for h in r_pay.handoffs],
            "trace": [t.model_dump() for t in r_pay.trace],
            "pending": r_pay.pending_action.model_dump() if r_pay.pending_action else None,
        }
    )
    assert detect_raw_pii_types(blob_pay) == []

    # 2. Bank/UPI change -> Risk & Fraud specialist; pending_action stores ONLY opaque token
    r_upi = await runner.start_run(
        tenant_id=ORG_A_ID,
        ticket_id="tkt_acme_03",
        user_id="agent-1",
        role="agent",
    )
    assert r_upi.status == "interrupted"
    assert any(h.to_agent == "risk_fraud" for h in r_upi.handoffs)
    upi_arg = str(r_upi.pending_action.args.get("new_upi_id"))
    assert upi_arg.startswith("[PII_UPI_")
    assert "rohan.verified@okhdfcbank" not in upi_arg

    blob_upi = json.dumps(
        {
            "handoffs": [h.model_dump() for h in r_upi.handoffs],
            "trace": [t.model_dump() for t in r_upi.trace],
            "pending": r_upi.pending_action.model_dump(),
        }
    )
    assert "rohan.verified@okhdfcbank" not in blob_upi
    assert detect_raw_pii_types(blob_upi) == []

    # Approving executes vault resolution strictly inside trusted executor
    resumed_upi = await runner.resume_run(
        tenant_id=ORG_A_ID,
        run_id=r_upi.run_id,
        decision="approve",
        user_id="approver-1",
        role="approver",
    )
    assert resumed_upi.status == "completed"
    # DB updated with real resolved UPI, while execution_result/trace stay masked
    assert get_store().get_customer(ORG_A_ID, "cust_acme_03")["upi_id"] == (
        "rohan.verified@okhdfcbank"
    )
    assert "rohan.verified@okhdfcbank" not in json.dumps(resumed_upi.execution_result)

    # 3. Fraud ticket -> Risk & Fraud specialist
    r_fraud = await runner.start_run(
        tenant_id=ORG_A_ID,
        ticket_id="tkt_acme_04",
        user_id="agent-1",
        role="agent",
    )
    assert r_fraud.status == "interrupted"
    assert any(h.to_agent == "risk_fraud" for h in r_fraud.handoffs)

    # 4. Erasure ticket -> DPDP Compliance specialist
    tkt = get_store().create_ticket(
        tenant_id=ORG_A_ID,
        subject="DPDP Erasure Request — Test",
        body="Please erase my account and phone +91 98201 44512 under DPDP.",
        channel="dpdp_chat",
    )
    r_dpdp = await runner.start_run(
        tenant_id=ORG_A_ID,
        ticket_id=tkt["id"],
        user_id="agent-1",
        role="agent",
    )
    assert r_dpdp.status == "interrupted"
    assert r_dpdp.pending_action.tool == "process_erasure_request"
    assert any(h.to_agent == "dpdp_compliance" for h in r_dpdp.handoffs)


def test_tiered_autonomy_auto_resolves_only_safe_low_risk_actions():
    # Safe small refund <= ₹500 + verified KYC + no risk flag -> auto_allowed
    safe_small = evaluate_action(
        ProposedAction(
            tool="approve_refund",
            args={"order_id": "ord_acme_101", "amount_inr": 450.0, "reason": "small adjust"},
        ),
        context_facts={"risk_flag": False, "kyc_status": "verified"},
    )
    assert safe_small.risk_tier == "low"
    assert safe_small.requires_hitl is False
    assert safe_small.auto_allowed is True

    # Same ₹450 refund on flagged order -> MUST require human sign-off (high risk)
    flagged_small = evaluate_action(
        ProposedAction(
            tool="approve_refund",
            args={"order_id": "ord_acme_104", "amount_inr": 450.0, "reason": "small flagged"},
        ),
        context_facts={"risk_flag": True, "kyc_status": "verified"},
    )
    assert flagged_small.risk_tier == "high"
    assert flagged_small.requires_hitl is True
    assert flagged_small.auto_allowed is False

    # Same ₹450 refund with unverified KYC -> MUST require human sign-off
    unverified_small = evaluate_action(
        ProposedAction(
            tool="approve_refund",
            args={"order_id": "ord_acme_101", "amount_inr": 450.0, "reason": "small unverified"},
        ),
        context_facts={"risk_flag": False, "kyc_status": "pending_reverify"},
    )
    assert unverified_small.requires_hitl is True
    assert unverified_small.auto_allowed is False

    # ₹501 refund -> medium, MUST require sign-off
    medium = evaluate_action(
        ProposedAction(
            tool="approve_refund",
            args={"order_id": "ord_acme_101", "amount_inr": 501.0, "reason": "above auto limit"},
        ),
        context_facts={"risk_flag": False, "kyc_status": "verified"},
    )
    assert medium.risk_tier == "medium"
    assert medium.requires_hitl is True
    assert medium.auto_allowed is False

    # Hard invariant: auto_low_risk token CANNOT be minted for high-risk tools or > ₹500
    for tool, args in (
        ("update_bank_upi", {"customer_id": "c", "new_upi_id": "a@okaxis", "reason": "x"}),
        ("flag_fraud", {"order_id": "o", "customer_id": "c", "reason": "x"}),
        ("process_erasure_request", {"ticket_id": "t", "reason": "x"}),
        ("approve_refund", {"order_id": "o", "amount_inr": 501.0, "reason": "x"}),
    ):
        with pytest.raises(PolicyDeniedError):
            mint_approval_token(
                tenant_id=ORG_A_ID,
                tool=tool,
                args=args,
                approved_by="auto",
                role="auto_low_risk",
            )

    # Low-risk reconcile_order_status CAN auto-resolve when not flagged
    rec = evaluate_action(
        ProposedAction(
            tool="reconcile_order_status",
            args={"order_id": "ord_acme_101", "reason": "sync status"},
        ),
        context_facts={"risk_flag": False},
    )
    assert rec.auto_allowed is True
    assert rec.requires_hitl is False
