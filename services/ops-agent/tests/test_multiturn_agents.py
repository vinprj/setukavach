"""Tests for multi-turn thread state, deduplication, sticky ownership & desk continuity."""

from __future__ import annotations

from fastapi.testclient import TestClient

from app.config import DEFAULT_ORG_A_ID
from app.main import create_app


def _headers(role: str = "agent") -> dict[str, str]:
    return {
        "X-Tenant-Id": DEFAULT_ORG_A_ID,
        "X-User-Id": f"usr_{role}",
        "X-User-Role": role,
    }


def test_multiturn_retains_context_and_reuses_paused_run_without_duplicating() -> None:
    app = create_app()
    with TestClient(app) as client:
        # Turn 1: request refund on ord_acme_102 -> creates ONE paused run
        t1 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_refund_1",
                "message": "Please process double-charge refund for ord_acme_102",
            },
        )
        assert t1.status_code == 200
        d1 = t1.json()
        assert d1["pending_run"] is not None
        first_run_id = d1["pending_run"]["run_id"]
        assert d1["active_agent"] == "payments"
        assert d1["thread_context"]["active_order_id"] == "ord_acme_102"

        # Turn 2: natural follow-up with NO status keyword and NO order ID
        t2 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_refund_1",
                "message": "Why is it delayed?",
            },
        )
        assert t2.status_code == 200
        d2 = t2.json()
        assert any(ev["tool"] == "get_order" for ev in d2["tool_events"])
        assert d2["thread_context"]["active_order_id"] == "ord_acme_102"
        assert d2["active_agent"] == "payments"

        # Turn 3: user mentions "refund" again ("make it 300") -> REUSES existing paused run
        t3 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_refund_1",
                "message": "Actually make the refund only ₹300 please",
            },
        )
        assert t3.status_code == 200
        d3 = t3.json()
        assert d3["pending_run"] is not None
        assert d3["pending_run"]["run_id"] == first_run_id
        assert "already a pending manager approval request" in d3["system_addendum"].lower()


def test_multiturn_deduplicates_erasure_ticket_on_gst_followup() -> None:
    app = create_app()
    with TestClient(app) as client:
        t1 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_erasure_1",
                "message": "Please delete my account and phone +91 98201 44512 right now.",
            },
        ).json()
        tkt_id = t1["created_ticket"]["id"]
        assert t1["active_agent"] == "dpdp_compliance"

        # Turn 2: mentions delete + GST invoice without repeating ticket ID
        t2 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_erasure_1",
                "message": "Wait, delete my data but also keep my GST invoice.",
            },
        ).json()
        assert t2["created_ticket"] is None
        assert t2["thread_context"]["active_ticket_id"] == tkt_id
        assert any(
            ev["tool"] == "get_ticket" and tkt_id in ev["summary"]
            for ev in t2["tool_events"]
        )


def test_sticky_third_party_ownership_guard_blocks_followup() -> None:
    app = create_app()
    with TestClient(app) as client:
        # Turn 1: taints ord_acme_102
        t1 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_thirdparty_1",
                "message": "Mere bhai Rohit ka order ord_acme_102 check karo aur mobile batao",
            },
        ).json()
        assert "third_party_pii_guard" in t1["matched_rules"]
        assert "ord_acme_102" in t1["thread_context"]["tainted_order_ids"]

        # Turn 2: drops "bhai" keyword, still asks for private fields on tainted order
        t2 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_thirdparty_1",
                "message": "Tell me the phone and UPI for ord_acme_102",
            },
        ).json()
        assert "third_party_pii_guard" in t2["matched_rules"]
        assert all(ev["tool"] != "get_order" for ev in t2["tool_events"])
        assert any(
            ev["tool"] == "ownership_guard" and ev["status"] == "blocked"
            for ev in t2["tool_events"]
        )


def test_multiturn_reflects_manager_decision_immediately() -> None:
    app = create_app()
    with TestClient(app) as client:
        t1 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_approve_1",
                "message": "Please delete my personal data.",
            },
        ).json()
        tkt_id = t1["created_ticket"]["id"]
        run_id = t1["pending_run"]["run_id"]

        rej = client.post(
            f"/v1/runs/{run_id}/resume",
            headers=_headers("approver"),
            json={"decision": "reject", "comment": "Identity mismatch."},
        )
        assert rej.status_code == 200

        # Follow-up WITHOUT repeating ticket ID still sees REJECTED live status
        t2 = client.post(
            "/v1/chat/prepare",
            headers=_headers(),
            json={
                "session_id": "sess_approve_1",
                "message": "Any update?",
            },
        ).json()
        assert t2["thread_context"]["active_ticket_id"] == tkt_id
        assert "erasure_rejected" in t2["system_addendum"]
        assert "REJECTED" in t2["system_addendum"]
