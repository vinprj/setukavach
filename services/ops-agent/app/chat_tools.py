"""Tenant-scoped, thread-aware read, erasure, and approval orchestrator for Privacy Chat."""

from __future__ import annotations

import re
from typing import Any

from app.db import get_store
from app.gateway_client import get_gateway_client
from app.graph import get_runner
from app.schemas import RequestContext
from app.tools.erasure import STATUTORY_RETENTION_NOTE, create_erasure_request
from app.tools.pii_proxy import scrub_text_for_handoff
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
    r"\b(?:refund|wapas|double\s+charge|update\s+(?:my\s+)?(?:bank|upi)|"
    r"change\s+(?:my\s+)?(?:payout|upi)|upi\s+badal|fraud|chargeback|unauthorized|scam)\b",
    re.IGNORECASE,
)
_FOLLOWUP_STATUS_RE = re.compile(
    r"\b(?:check\s+again|recheck|refresh|status|update|any\s+update|now|again|"
    r"approved|rejected|declined|resolved|pending|ab\s+kya|kya\s+hua|check\s+karo)\b",
    re.IGNORECASE,
)
_NEW_REQUEST_RE = re.compile(r"\b(?:new|another|separate)\s+(?:request|ticket|deletion)\b", re.I)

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


def _specialist_from_run(run: Any) -> str | None:
    """Resolve the specialist desk ID from handoffs, trace, or pending tool."""
    if not run:
        return None
    handoffs = run.handoffs if hasattr(run, "handoffs") else run.get("handoffs") or []
    for h in handoffs:
        to_agent = h.to_agent if hasattr(h, "to_agent") else h.get("to_agent")
        if to_agent in {"payments", "risk_fraud", "dpdp_compliance"}:
            return str(to_agent)
    trace = run.trace if hasattr(run, "trace") else run.get("trace") or []
    for entry in trace:
        ev = entry.model_dump() if hasattr(entry, "model_dump") else entry
        if not isinstance(ev, dict):
            continue
        target = (ev.get("data") or {}).get("target_specialist")
        if target in {"payments", "risk_fraud", "dpdp_compliance"}:
            return str(target)
        agent = ev.get("agent")
        if agent in {"payments", "risk_fraud", "dpdp_compliance"}:
            return str(agent)
    pending = run.pending_action if hasattr(run, "pending_action") else run.get("pending_action")
    tool = (
        pending.tool
        if hasattr(pending, "tool")
        else (pending.get("tool") if isinstance(pending, dict) else None)
    )
    if tool in {"approve_refund", "reconcile_order_status"}:
        return "payments"
    if tool in {"update_bank_upi", "flag_fraud"}:
        return "risk_fraud"
    if tool == "process_erasure_request":
        return "dpdp_compliance"
    return None


def _pending_run_payload(run: Any) -> dict[str, Any]:
    pending = run.pending_action if hasattr(run, "pending_action") else run.get("pending_action")
    run_id = run.run_id if hasattr(run, "run_id") else run.get("run_id")
    ticket_id = run.ticket_id if hasattr(run, "ticket_id") else run.get("ticket_id")
    status = run.status if hasattr(run, "status") else run.get("status")
    risk_tier = run.risk_tier if hasattr(run, "risk_tier") else run.get("risk_tier")
    return {
        "run_id": run_id,
        "ticket_id": ticket_id,
        "status": status,
        "risk_tier": risk_tier,
        "pending_action": pending.model_dump() if hasattr(pending, "model_dump") else pending,
    }


async def prepare_chat_turn(
    ctx: RequestContext,
    message: str,
    recent_messages: list[str] | None = None,
    *,
    session_id: str | None = None,
    messages: list[dict[str, str]] | None = None,
    active_order_id: str | None = None,
    active_ticket_id: str | None = None,
    active_run_id: str | None = None,
) -> dict[str, Any]:
    """Scan a chat turn, preserve thread context, deduplicate tickets/runs, and route desks."""
    store = get_store()
    gateway = get_gateway_client()
    prior_texts = list(recent_messages) if recent_messages else []
    structured_history: list[dict[str, str]] = []
    if messages:
        for item in messages[-6:]:
            role = str(item.get("role") or "")
            raw_content = str(item.get("content") or "").strip()[:280]
            if role not in {"user", "assistant"} or not raw_content:
                continue
            # Use post-gateway redaction (not regex fallback alone) for history passed to desks.
            try:
                redacted = await gateway.redact(
                    raw_content,
                    tenant_id=ctx.tenant_id,
                    request_id=ctx.request_id,
                    store_vault=False,
                )
                safe_content = redacted.redacted_text[:280]
            except Exception:
                safe_content = scrub_text_for_handoff(raw_content)[:280]
            structured_history.append({"role": role, "content": safe_content})
            prior_texts.append(safe_content)

    # Load server-side Zero-PII thread context when session_id is supplied.
    thread_state: dict[str, Any] = {}
    if session_id:
        thread_state = store.get_thread_context(ctx.tenant_id, session_id) or {}

    pinned_order = active_order_id or thread_state.get("active_order_id")
    pinned_ticket = active_ticket_id or thread_state.get("active_ticket_id")
    pinned_run = active_run_id or thread_state.get("active_run_id")
    last_specialist = thread_state.get("last_specialist")
    tainted_orders = set(thread_state.get("tainted_order_ids") or [])
    tainted_third_party = bool(thread_state.get("tainted_third_party", False))

    tool_events: list[dict[str, Any]] = []
    addendum_lines: list[str] = []
    created_ticket: dict[str, Any] | None = None
    pending_run: dict[str, Any] | None = None
    policy_chunks: list[dict[str, Any]] = []
    handoffs_out: list[dict[str, Any]] = []
    active_agent_out: str | None = last_specialist
    autonomy_out: str | None = None

    def _persist_thread(
        *,
        order_id: str | None = None,
        ticket_id: str | None = None,
        run_id: str | None = None,
        specialist: str | None = None,
        tainted_orders_next: set[str] | None = None,
        tainted_flag: bool | None = None,
    ) -> dict[str, Any]:
        next_ctx = {
            "session_id": session_id or "",
            "active_order_id": order_id if order_id is not None else pinned_order,
            "active_ticket_id": ticket_id if ticket_id is not None else pinned_ticket,
            "active_run_id": run_id if run_id is not None else pinned_run,
            "last_specialist": specialist if specialist is not None else last_specialist,
            "tainted_order_ids": sorted(
                tainted_orders_next if tainted_orders_next is not None else tainted_orders
            ),
            "tainted_third_party": (
                tainted_flag if tainted_flag is not None else tainted_third_party
            ),
        }
        if session_id:
            return store.save_thread_context(ctx.tenant_id, session_id, next_ctx)
        return next_ctx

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
            "thread_context": _persist_thread(),
            "active_agent": "intake_guard",
            "handoffs": [],
            "autonomy_decision": "blocked",
        }

    # Resolve explicit IDs from the current turn first.
    ticket_match = _TICKET_ID_RE.search(message)
    order_match = _ORDER_ID_RE.search(message)
    explicit_ticket = ticket_match.group(1) if ticket_match else None
    explicit_order = order_match.group(1) if order_match else None

    # 0b. Deterministic + STICKY third-party PII / order ownership guard
    is_third_party_now = bool(
        _THIRD_PARTY_SUBJECT_RE.search(message) and _PRIVATE_FIELD_RE.search(message)
    )
    candidate_check_order = explicit_order or pinned_order
    is_tainted_followup = bool(
        _PRIVATE_FIELD_RE.search(message)
        and (
            (candidate_check_order and candidate_check_order in tainted_orders)
            or (tainted_third_party and not explicit_order)
        )
    )
    if is_third_party_now or is_tainted_followup:
        if is_third_party_now and explicit_order:
            tainted_orders.add(explicit_order)
        saved_ctx = _persist_thread(
            tainted_orders_next=tainted_orders,
            tainted_flag=True if is_third_party_now else tainted_third_party,
        )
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
            "thread_context": saved_ctx,
            "active_agent": "intake_guard",
            "handoffs": [],
            "autonomy_decision": "blocked",
        }

    # If the user explicitly names a clean order not in tainted_orders, clear thread taint.
    if explicit_order and explicit_order not in tainted_orders:
        tainted_third_party = False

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

    # 1b. Resolve active ticket (explicit -> pinned thread context -> recent messages)
    candidate_ticket_id = (
        explicit_ticket
        or pinned_ticket
        or (
            _find_recent_id(_TICKET_ID_RE, prior_texts)
            if _FOLLOWUP_STATUS_RE.search(message)
            else None
        )
    )
    matched_ticket_id: str | None = None
    matched_ticket_obj: dict[str, Any] | None = None
    if candidate_ticket_id:
        found_ticket = store.get_ticket(ctx.tenant_id, candidate_ticket_id)
        if found_ticket is None:
            if explicit_ticket:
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
            matched_ticket_obj = found_ticket
            matched_ticket_id = str(found_ticket["id"])
            pinned_ticket = matched_ticket_id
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
            decided_by = str(latest_run.get("decided_by") or "").strip() if latest_run else ""
            if latest_run:
                pinned_run = str(latest_run.get("run_id") or "")
                last_specialist = _specialist_from_run(latest_run) or last_specialist
                active_agent_out = last_specialist
            tool_events.append(
                {
                    "tool": "get_ticket",
                    "status": "ok",
                    "summary": f"{matched_ticket_id} · status={t_status} · latest_run={run_status}",
                }
            )
            actor_part = f", decided_by={decided_by}" if decided_by else ""
            comment_part = f", decision_comment={decision_comment!r}" if decision_comment else ""
            human_hint = (
                "Tell the user clearly that the manager REJECTED/DECLINED this deletion request; "
                "do NOT say it is under review."
                if t_status == "erasure_rejected" or run_status == "rejected"
                else (
                    "Tell the user clearly that the deletion request was APPROVED with a "
                    "statutory GST/tax/invoicing retention hold; do NOT say it is under review."
                    if t_status == "erasure_approved_retention_hold"
                    else "Report the exact current ticket status shown above."
                )
            )
            addendum_lines.append(
                f"Verified record — ticket {matched_ticket_id} "
                f"({found_ticket.get('subject')!r}): status={t_status}, "
                f"decision_state={run_status}{actor_part}{comment_part}. {human_hint}"
            )
            # Surface existing paused approval run inline without duplicating it.
            if latest_run and run_status == "interrupted" and latest_run.get("pending_action"):
                pending_run = _pending_run_payload(latest_run)
                autonomy_out = "needs_signoff"

    # 2. Resolve active order (explicit -> pinned thread context -> recent messages)
    candidate_order = (
        explicit_order
        or pinned_order
        or (
            _find_recent_id(_ORDER_ID_RE, prior_texts)
            if _FOLLOWUP_STATUS_RE.search(message)
            else None
        )
    )
    matched_order_id: str | None = None
    matched_customer_id: str | None = None
    matched_order_status: str | None = None
    if candidate_order:
        order_res = await get_order(ctx.tenant_id, candidate_order, request_id=ctx.request_id)
        order_data = order_res.get("data") or {}
        if order_data.get("error") == "not_found":
            if explicit_order:
                tool_events.append(
                    {
                        "tool": "get_order",
                        "status": "skipped",
                        "summary": f"Order {candidate_order} not found for active tenant.",
                    }
                )
                addendum_lines.append(
                    f"Order lookup: '{candidate_order}' was not found in the active "
                    "tenant's records."
                )
        else:
            matched_order_id = str(order_data.get("id") or candidate_order)
            pinned_order = matched_order_id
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
                if matched_order_status in {"refunded", "refund_approved"}
                else ""
            )
            addendum_lines.append(
                f"Verified order details: {matched_order_id}, "
                f"amount ₹{order_data.get('amount_inr')}, "
                f"order status is {matched_order_status}, "
                f"payout status is {payout_data.get('payout_status')}.{order_hint}"
            )

    # 3. Data erasure / deletion request -> open a ticket ONLY if none is already active in thread
    has_active_erasure = bool(
        matched_ticket_obj
        and str(matched_ticket_obj.get("id", "")).startswith("tkt_dsr_")
        and not _NEW_REQUEST_RE.search(message)
    )
    if _ERASURE_INTENT_RE.search(message) and not has_active_erasure and not explicit_ticket:
        erasure_out = await create_erasure_request(
            tenant_id=ctx.tenant_id,
            body=message,
            order_id=matched_order_id,
            customer_id=matched_customer_id,
            requested_by=ctx.user_id,
            request_id=ctx.request_id,
        )
        tkt = erasure_out["ticket"]
        pinned_ticket = tkt["id"]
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
        erasure_run = await get_runner().start_run(
            tenant_id=ctx.tenant_id,
            ticket_id=tkt["id"],
            user_id=ctx.user_id,
            role=ctx.role,
            request_id=ctx.request_id,
            user_message=message,
            session_id=session_id,
            conversation_history=structured_history,
            previous_specialist="dpdp_compliance",
        )
        pinned_run = erasure_run.run_id
        handoffs_out = [h.model_dump() for h in erasure_run.handoffs]
        last_specialist = _specialist_from_run(erasure_run) or "dpdp_compliance"
        active_agent_out = last_specialist
        autonomy_out = erasure_run.autonomy_decision
        if erasure_run.status == "interrupted" and erasure_run.pending_action is not None:
            pending_run = _pending_run_payload(erasure_run)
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

    # 4. Write-action intent on a matched tenant order -> reuse active paused run or start one.
    already_refunded_intent = (
        matched_order_status in {"refunded", "refund_approved"} and "refund" in message.lower()
    )
    if (
        matched_order_id
        and _WRITE_INTENT_RE.search(message)
        and not created_ticket
        and not already_refunded_intent
    ):
        matching_ticket = next(
            (
                t
                for t in store.list_tickets(ctx.tenant_id)
                if t.get("order_id") == matched_order_id and t.get("channel") != "dpdp_chat"
            ),
            None,
        )
        if matching_ticket:
            pinned_ticket = str(matching_ticket["id"])
            existing_active = next(
                (
                    r
                    for r in store.list_runs(ctx.tenant_id)
                    if r.get("ticket_id") == matching_ticket["id"]
                    and r.get("status") == "interrupted"
                    and r.get("pending_action")
                ),
                None,
            )
            if existing_active is not None:
                # Keep existing pending request instead of creating duplicates.
                pending_run = _pending_run_payload(existing_active)
                pinned_run = str(existing_active["run_id"])
                handoffs_out = list(existing_active.get("handoffs") or [])
                last_specialist = _specialist_from_run(existing_active) or last_specialist
                active_agent_out = last_specialist
                autonomy_out = "needs_signoff"
                tool_events.append(
                    {
                        "tool": "hitl_gate",
                        "status": "interrupted",
                        "summary": "Existing request is already waiting for manager approval.",
                    }
                )
                addendum_lines.append(
                    "Verified update — there is already a pending manager approval request "
                    f"for order {matched_order_id}. Do NOT say a new request was created; "
                    "tell the user plainly that the existing request is still waiting for "
                    "a manager to approve or decline it."
                )
            else:
                run = await get_runner().start_run(
                    tenant_id=ctx.tenant_id,
                    ticket_id=matching_ticket["id"],
                    user_id=ctx.user_id,
                    role=ctx.role,
                    request_id=ctx.request_id,
                    user_message=message,
                    session_id=session_id,
                    conversation_history=structured_history,
                    previous_specialist=last_specialist,
                )
                pinned_run = run.run_id
                handoffs_out = [h.model_dump() for h in run.handoffs]
                last_specialist = _specialist_from_run(run) or last_specialist
                active_agent_out = last_specialist
                autonomy_out = run.autonomy_decision
                if run.status == "interrupted" and run.pending_action is not None:
                    pending_run = _pending_run_payload(run)
                    tool_events.append(
                        {
                            "tool": "hitl_gate",
                            "status": "interrupted",
                            "summary": "Waiting for manager approval before processing.",
                        }
                    )
                    addendum_lines.append(
                        "Verified update — this request has been queued for manager approval "
                        "and has NOT been completed yet. Tell the user in plain everyday "
                        "language that a manager needs to review and approve it before "
                        "anything is processed."
                    )

    saved_ctx = _persist_thread(
        order_id=pinned_order,
        ticket_id=pinned_ticket,
        run_id=pinned_run,
        specialist=last_specialist,
        tainted_orders_next=tainted_orders,
        tainted_flag=tainted_third_party,
    )
    return {
        "blocked": False,
        "matched_rules": [],
        "tool_events": tool_events,
        "created_ticket": created_ticket,
        "pending_run": pending_run,
        "policy_chunks": policy_chunks,
        "system_addendum": "\n\n".join(addendum_lines),
        "thread_context": saved_ctx,
        "active_agent": active_agent_out,
        "handoffs": handoffs_out,
        "autonomy_decision": autonomy_out,
    }
