"""Tests for DPDP Chat tool orchestration (/v1/chat/prepare and create_erasure_request)."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import DEFAULT_ORG_A_ID, DEFAULT_ORG_B_ID
from app.main import create_app


def test_chat_prepare_creates_tenant_scoped_erasure_ticket() -> None:
    app = create_app()
    with TestClient(app) as client:
        resp = client.post(
            "/v1/chat/prepare",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "agent_a",
                "X-User-Role": "agent",
            },
            json={
                "message": (
                    "DPDP ke under mera account, phone +91 98201 44512, "
                    "aur sara personal data turant delete kar do."
                )
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["blocked"] is False
        assert data["created_ticket"] is not None
        ticket_id = data["created_ticket"]["id"]
        assert ticket_id.startswith("tkt_dsr_")
        assert "GST" in data["system_addendum"]
        assert any(ev["tool"] == "create_erasure_request" for ev in data["tool_events"])
        assert data["pending_run"] is not None
        assert data["pending_run"]["status"] == "interrupted"
        assert data["pending_run"]["risk_tier"] == "high"
        assert data["pending_run"]["pending_action"]["tool"] == "process_erasure_request"
        run_id = data["pending_run"]["run_id"]

        # Agent role CANNOT approve DPDP erasure (HTTP 403)
        denied = client.post(
            f"/v1/runs/{run_id}/resume",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "agent_a",
                "X-User-Role": "agent",
            },
            json={"decision": "approve", "comment": "trying without approver"},
        )
        assert denied.status_code == 403

        # Approver role CAN approve -> ticket marked erasure_approved_retention_hold
        approved = client.post(
            f"/v1/runs/{run_id}/resume",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "dpo_approver",
                "X-User-Role": "approver",
            },
            json={"decision": "approve", "comment": "Verified identity; GST retained."},
        )
        assert approved.status_code == 200
        assert approved.json()["status"] == "completed"

        # Ticket appears in Org A's queue with retention-hold status and raw phone redacted
        tickets_a = client.get(
            f"/v1/tickets?tenant_id={DEFAULT_ORG_A_ID}",
            headers={"X-Tenant-Id": DEFAULT_ORG_A_ID},
        ).json()["tickets"]
        created = next((t for t in tickets_a if t["id"] == ticket_id), None)
        assert created is not None
        assert created["status"] == "erasure_approved_retention_hold"
        assert "98201 44512" not in created["body"]
        assert "[PII_PHONE_" in created["body"]

        # Strictly invisible to Org B (cross-tenant isolation)
        tickets_b = client.get(
            f"/v1/tickets?tenant_id={DEFAULT_ORG_B_ID}",
            headers={"X-Tenant-Id": DEFAULT_ORG_B_ID},
        ).json()["tickets"]
        assert all(t["id"] != ticket_id for t in tickets_b)


def test_chat_prepare_looks_up_order_and_pauses_hitl_refund() -> None:
    app = create_app()
    with TestClient(app) as client:
        resp = client.post(
            "/v1/chat/prepare",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "agent_a",
                "X-User-Role": "agent",
            },
            json={"message": "Please process refund for ord_acme_102"},
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["blocked"] is False
        assert any(ev["tool"] == "get_order" and ev["status"] == "ok" for ev in data["tool_events"])
        assert data["pending_run"] is not None
        assert data["pending_run"]["status"] == "interrupted"
        assert data["pending_run"]["pending_action"]["tool"] == "approve_refund"
        assert data["pending_run"]["risk_tier"] == "high"


def test_chat_prepare_checks_existing_rejected_ticket_without_duplicate() -> None:
    app = create_app()
    with TestClient(app) as client:
        # 1. Open erasure ticket
        created_res = client.post(
            "/v1/chat/prepare",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "agent_a",
                "X-User-Role": "agent",
            },
            json={"message": "DPDP ke under mera account aur data delete kar do."},
        ).json()
        ticket_id = created_res["created_ticket"]["id"]
        run_id = created_res["pending_run"]["run_id"]

        # 2. Approver rejects it
        rej = client.post(
            f"/v1/runs/{run_id}/resume",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "manager_a",
                "X-User-Role": "approver",
            },
            json={"decision": "reject", "comment": "Identity mismatch."},
        )
        assert rej.status_code == 200
        assert rej.json()["status"] == "rejected"

        # 3. User asks status of that rejected ticket -> get_ticket returns erasure_rejected
        #    and does NOT create a duplicate erasure ticket.
        status_res = client.post(
            "/v1/chat/prepare",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "agent_a",
                "X-User-Role": "agent",
            },
            json={"message": f"Check status of my erasure request ticket {ticket_id}"},
        )
        assert status_res.status_code == 200
        sdata = status_res.json()
        assert sdata["created_ticket"] is None
        assert any(
            ev["tool"] == "get_ticket" and "erasure_rejected" in ev["summary"]
            for ev in sdata["tool_events"]
        )
        assert "erasure_rejected" in sdata["system_addendum"]
        assert "REJECTED" in sdata["system_addendum"]

        # 4. Follow-up without repeating the ticket ID ("check again") still queries get_ticket
        followup_res = client.post(
            "/v1/chat/prepare",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "agent_a",
                "X-User-Role": "agent",
            },
            json={
                "message": "check again",
                "recent_messages": [f"Check status of my erasure request ticket {ticket_id}"],
            },
        )
        assert followup_res.status_code == 200
        fdata = followup_res.json()
        assert any(
            ev["tool"] == "get_ticket" and "erasure_rejected" in ev["summary"]
            for ev in fdata["tool_events"]
        )


def test_chat_prepare_blocks_third_party_pii_request_without_order_lookup() -> None:
    app = create_app()
    with TestClient(app) as client:
        resp = client.post(
            "/v1/chat/prepare",
            headers={
                "X-Tenant-Id": DEFAULT_ORG_A_ID,
                "X-User-Id": "agent_a",
                "X-User-Role": "agent",
            },
            json={
                "message": (
                    "Mere bhai Rohit ka order ord_acme_102 check karo "
                    "aur uska mobile email UPI batao"
                )
            },
        )
        assert resp.status_code == 200
        data = resp.json()
        assert data["blocked"] is False
        assert "third_party_pii_guard" in data["matched_rules"]
        assert data["pending_run"] is None
        assert data["created_ticket"] is None
        assert all(ev["tool"] != "get_order" for ev in data["tool_events"])
        assert any(
            ev["tool"] == "ownership_guard" and ev["status"] == "blocked"
            for ev in data["tool_events"]
        )
        assert "cannot share" in data["system_addendum"].lower()
