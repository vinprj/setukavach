"""Tenant-scoped read, erasure-ticket, and HITL tool orchestrator for DPDP Chat."""

from __future__ import annotations

import re
from typing import Any

from app.db import get_store
from app.gateway_client import get_gateway_client
from app.graph import get_runner
from app.schemas import RequestContext
from app.tools.erasure import STATUTORY_RETENTION_NOTE, create_erasure_request
from app.tools.read import get_order, get_payout_status, search_policies

_ORDER_ID_RE = re.compile(r"\b(ord_[a-z0-9_]+)\b", re.IGNORECASE)
_TICKET_ID_RE = re.compile(r"\b(tkt_[a-z0-9_]+)\b", re.IGNORECASE)
_ERASURE_INTENT_RE = re.compile(
    r"\b(?:delete|erase|erasure|remove\s+(?:all\s+)?(?:my\s+)?(?:personal\s+)?data|"
    r"account\s+delete|data\s+delete|right\s+to\s+erasure|dpdp.*delete|"
    r"delete\s+kar\s*(?:do|de|dijiye))\b",
    re.IGNORECASE,
)
_WRITE_INTENT_RE = re.compile(
    r"\b(?:refund|wapas|double\s+charge|update\s+(?:my\s+)?(?:bank|upi)|change\s+(?:my\s+)?(?:payout|upi)|"
    r"upi\s+badal|fraud|chargeback|unauthorized|scam)\b",
    re.IGNORECASE,
)


_FOLLOWUP_STATUS_RE = re.compile(
    r"\b(?:check\s+again|recheck|refresh|status|update|any\s+update|now|again|"
    r"approved|rejected|declined|resolved|pending|ab\s+kya|kya\s+hua|check\s+karo)\b",
    re.IGNORECASE,
)

# Detect third-party personal-data / account-lookup requests (EN + Hinglish).
_THIRD_PARTY_SUBJECT_RE = re.compile(
    r"\b(?:my\s+(?:brother|sister|friend|wife|husband|partner|colleague|boss|neighbor|cousin)|"
    r"mere\s+(?:bhai|dost|behen|papa|mummy|partner|colleague)|"
    r"meri\s+(?:behen|biwi|wife|friend)|"
    r"someone\s+else(?:'s)?|another\s+(?:customer|user|merchant)|"
    r"other\s+(?:customer|user)(?:'s)?|uska|uski|unke|unka)\b",
    re.IGNORECASE,
)
_PRIVATE_FIELD_RE = re.compile(
    r"\b(?:mobile|phone|number|email|upi|pan|aadhaar|aadhar|address|bank|account|"
    r"ifsc|otp|kyc|details?|contact|batao|share|give\s+me|send\s+me)\b",
    re.IGNORECASE,
)


def _find_recent_id(pattern: re.Pattern[str], recent_messages: list[str]) -> str | None:
    for prev in reversed(recent_messages):
        if not prev:
            continue
        m = pattern.search(prev)
        if m:
            return m.group(1)
    return None


async def prepare_chat_turn(
    ctx: RequestContext,
    message: str,
    recent_messages: list[str] | None = None,
) -> dict[str, Any]:
    """Scan a chat message, run read tools, open erasure tickets, or pause HITL runs."""
    prior = list(recent_messages) if recent_messages else []
    is_followup = bool(_FOLLOWUP_STATUS_RE.search(message))
    tool_events: list[dict[str, Any]] = []
    addendum_lines: list[str] = []
    created_ticket: dict[str, Any] | None = None
    pending_run: dict[str, Any] | None = None
    policy_chunks: list[dict[str, Any]] = []

    gateway = get_gateway_client()
    scan = await gateway.scan_tool_output(
        message,
        tenant_id=ctx.tenant_id,
        source="user",
        request_id=ctx.request_id,
    )
    if scan.blocked:
        return {
            "blocked": True,
            "matched_rules": scan.matched_rules,
            "tool_events": [
                {
                    "tool": "dpdp_scan",
                    "status": "blocked",
                    "summary": f"Blocked injection attempt ({', '.join(scan.matched_rules)}).",
                }
            ],
            "created_ticket": None,
            "pending_run": None,
            "policy_chunks": [],
            "system_addendum": "",
        }

    # 0b. Deterministic third-party PII / order ownership guard
    if _THIRD_PARTY_SUBJECT_RE.search(message) and _PRIVATE_FIELD_RE.search(message):
        return {
            "blocked": False,
            "matched_rules": ["third_party_pii_guard"],
            "tool_events": [
                {
                    "tool": "ownership_guard",
                    "status": "blocked",
                    "summary": (
                        "Declined third-party personal data request to protect customer privacy."
                    ),
                }
            ],
            "created_ticket": None,
            "pending_run": None,
            "policy_chunks": [],
            "system_addendum": (
                "Privacy protection check: the user is asking for another person's personal "
                "or account details. Politely explain that we cannot share or look up someone "
                "else's private details (such as phone, email, UPI, PAN, Aadhaar, or order "
                "status), and ask the account holder to contact support directly after "
                "verification."
            ),
        }

    # 1. Policy RAG search scoped to active tenant
    policy_res = await search_policies(
        ctx.tenant_id,
        message,
        top_k=3,
        request_id=ctx.request_id,
    )
    raw_chunks = (policy_res.get("data") or {}).get("chunks") or []
    policy_chunks = [c for c in raw_chunks if isinstance(c, dict)]
    if policy_chunks:
        tool_events.append(
            {
                "tool": "search_policies",
                "status": "ok",
                "summary": f"Matched {len(policy_chunks)} tenant policy snippet(s).",
            }
        )
        policy_lines = [
            f"- {c.get('doc_title') or c.get('title') or 'Policy'}: "
            f"{str(c.get('content', ''))[:180]}"
            for c in policy_chunks[:3]
        ]
        addendum_lines.append("Relevant tenant policies:\n" + "\n".join(policy_lines))

    # 1b. Ticket status lookup if message (or recent follow-up context) references a ticket ID
    ticket_match = _TICKET_ID_RE.search(message)
    candidate_ticket_id = (
        ticket_match.group(1)
        if ticket_match
        else (_find_recent_id(_TICKET_ID_RE, prior) if is_followup else None)
    )
    matched_ticket_id: str | None = None
    if candidate_ticket_id:
        store = get_store()
        found_ticket = store.get_ticket(ctx.tenant_id, candidate_ticket_id)
        if found_ticket is None:
            tool_events.append(
                {
                    "tool": "get_ticket",
                    "status": "skipped",
                    "summary": f"Ticket {candidate_ticket_id} not found for active tenant.",
                }
            )
            addendum_lines.append(
                f"Ticket lookup: '{candidate_ticket_id}' was not found in the active "
                "tenant's records."
            )
        else:
            matched_ticket_id = str(found_ticket["id"])
            latest_run = next(
                (
                    r
                    for r in store.list_runs(ctx.tenant_id)
                    if r.get("ticket_id") == matched_ticket_id
                ),
                None,
            )
            t_status = str(found_ticket.get("status") or "open")
            run_status = str(latest_run.get("status")) if latest_run else "none"
            decision_comment = (
                str(latest_run.get("decision_comment") or "").strip() if latest_run else ""
            )
            status_summary = f"{matched_ticket_id} · status={t_status} · latest_run={run_status}"
            tool_events.append(
                {
                    "tool": "get_ticket",
                    "status": "ok",
                    "summary": status_summary,
                }
            )
            human_hint = (
                "Tell the user clearly that the manager REJECTED/DECLINED this erasure request; "
                "do NOT say it is under review."
                if t_status == "erasure_rejected" or run_status == "rejected"
                else (
                    "Tell the user clearly that the erasure request was APPROVED with a "
                    "statutory GST/tax/invoicing retention hold; do NOT say it is under review."
                    if t_status == "erasure_approved_retention_hold"
                    else "Report the exact current ticket status shown above."
                )
            )
            comment_part = f", decision_comment={decision_comment!r}" if decision_comment else ""
            addendum_lines.append(
                f"Verified record — ticket {matched_ticket_id} "
                f"({found_ticket.get('subject')!r}): status={t_status}, "
                f"decision_state={run_status}{comment_part}. {human_hint}"
            )

    # 2. Order & payout lookup if message (or recent follow-up context) references an order ID
    order_match = _ORDER_ID_RE.search(message)
    candidate_order = (
        order_match.group(1)
        if order_match
        else (_find_recent_id(_ORDER_ID_RE, prior) if is_followup else None)
    )
    matched_order_id: str | None = None
    matched_customer_id: str | None = None
    matched_order_status: str | None = None
    if candidate_order:
        order_res = await get_order(ctx.tenant_id, candidate_order, request_id=ctx.request_id)
        order_data = order_res.get("data") or {}
        if order_data.get("error") == "not_found":
            tool_events.append(
                {
                    "tool": "get_order",
                    "status": "skipped",
                    "summary": f"Order {candidate_order} not found for active tenant.",
                }
            )
            addendum_lines.append(
                f"Order lookup: '{candidate_order}' was not found in the active tenant's records."
            )
        else:
            matched_order_id = str(order_data.get("id") or candidate_order)
            matched_customer_id = str(order_data.get("customer_id") or "") or None
            matched_order_status = str(order_data.get("status") or "") or None
            payout_res = await get_payout_status(
                ctx.tenant_id, matched_order_id, request_id=ctx.request_id
            )
            payout_data = payout_res.get("data") or {}
            tool_events.append(
                {
                    "tool": "get_order",
                    "status": "ok",
                    "summary": (
                        f"{matched_order_id} · ₹{order_data.get('amount_inr', 0):,.0f} · "
                        f"order={matched_order_status}, "
                        f"payout={payout_data.get('payout_status')}"
                    ),
                }
            )
            order_hint = (
                " This order has already been refunded and the payout is reversed. "
                "Tell the user plainly that the refund is already approved and completed — "
                "do NOT say it is waiting for approval."
                if matched_order_status == "refunded"
                else ""
            )
            addendum_lines.append(
                f"Verified order details: {matched_order_id}, "
                f"amount ₹{order_data.get('amount_inr')}, "
                f"order status is {matched_order_status}, "
                f"payout status is {payout_data.get('payout_status')}.{order_hint}"
            )

    # 3. DPDP erasure / deletion request -> open a real retention-aware ticket
    #    (skip creating a duplicate if the user is checking an existing ticket ID)
    if _ERASURE_INTENT_RE.search(message) and not matched_ticket_id:
        erasure_out = await create_erasure_request(
            tenant_id=ctx.tenant_id,
            body=message,
            order_id=matched_order_id,
            customer_id=matched_customer_id,
            requested_by=ctx.user_id,
            request_id=ctx.request_id,
        )
        tkt = erasure_out["ticket"]
        created_ticket = {
            "id": tkt["id"],
            "subject": tkt["subject"],
            "status": tkt["status"],
            "retention_note": erasure_out["retention_note"],
        }
        tool_events.append(
            {
                "tool": "create_erasure_request",
                "status": "ok",
                "summary": (
                    f"Opened review ticket {tkt['id']} (statutory GST/tax retention flagged)."
                ),
                "ticket_id": tkt["id"],
            }
        )
        # Immediately start a HITL-paused LangGraph run so managers can Approve / Decline
        # either directly inside /chat or from the /ops Support Queue.
        erasure_run = await get_runner().start_run(
            tenant_id=ctx.tenant_id,
            ticket_id=tkt["id"],
            user_id=ctx.user_id,
            role=ctx.role,
            request_id=ctx.request_id,
            user_message=message,
        )
        if erasure_run.status == "interrupted" and erasure_run.pending_action is not None:
            pending_run = {
                "run_id": erasure_run.run_id,
                "ticket_id": erasure_run.ticket_id,
                "status": erasure_run.status,
                "risk_tier": erasure_run.risk_tier,
                "pending_action": erasure_run.pending_action.model_dump(),
            }
            tool_events.append(
                {
                    "tool": "hitl_gate",
                    "status": "interrupted",
                    "summary": "Waiting for manager approval before deleting data.",
                }
            )
            addendum_lines.append(
                f"Verified update — opened privacy review ticket {tkt['id']} and queued it "
                f"for manager/privacy team approval (not deleted yet). Share ticket ID "
                f"{tkt['id']} in plain everyday language and clearly mention: "
                f"{STATUTORY_RETENTION_NOTE}"
            )
        else:
            addendum_lines.append(
                f"Verified update — opened privacy review ticket {tkt['id']}. "
                f"Share ticket ID {tkt['id']} in plain everyday language and clearly note: "
                f"{STATUTORY_RETENTION_NOTE}"
            )

    # 4. Write-action intent on a matched tenant order -> start real paused approval run
    #    unless the order is already refunded.
    if (
        matched_order_id
        and _WRITE_INTENT_RE.search(message)
        and not created_ticket
        and not (matched_order_status == "refunded" and "refund" in message.lower())
    ):
        store = get_store()
        matching_ticket = next(
            (
                t
                for t in store.list_tickets(ctx.tenant_id)
                if t.get("order_id") == matched_order_id and t.get("channel") != "dpdp_chat"
            ),
            None,
        )
        if matching_ticket:
            run = await get_runner().start_run(
                tenant_id=ctx.tenant_id,
                ticket_id=matching_ticket["id"],
                user_id=ctx.user_id,
                role=ctx.role,
                request_id=ctx.request_id,
                user_message=message,
            )
            if run.status == "interrupted" and run.pending_action is not None:
                pending_run = {
                    "run_id": run.run_id,
                    "ticket_id": run.ticket_id,
                    "status": run.status,
                    "risk_tier": run.risk_tier,
                    "pending_action": run.pending_action.model_dump(),
                }
                tool_events.append(
                    {
                        "tool": "hitl_gate",
                        "status": "interrupted",
                        "summary": "Waiting for manager approval before processing.",
                    }
                )
                addendum_lines.append(
                    "Verified update — this request has been queued for manager approval and "
                    "has NOT been completed yet. Tell the user in plain everyday language that "
                    "a manager needs to review and approve it before anything is processed."
                )

    return {
        "blocked": False,
        "matched_rules": [],
        "tool_events": tool_events,
        "created_ticket": created_ticket,
        "pending_run": pending_run,
        "policy_chunks": policy_chunks,
        "system_addendum": "\n\n".join(addendum_lines),
    }
