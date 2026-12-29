"""Supervisor + 4 Specialist Agent nodes with strict Zero-PII boundaries."""

from __future__ import annotations

import json
from typing import Any

from app.agents.state import OpsGraphState, append_handoff, append_trace
from app.db import get_store
from app.gateway_client import (
    PromptInjectionBlockedError,
    _mock_plan_response,
    get_gateway_client,
)
from app.tenant_config import get_effective_tenant_config
from app.tools import read as read_tools
from app.tools.pii_proxy import extract_upi_token, mask_upi_preview, scrub_text_for_handoff
from app.tools.write import WRITE_TOOL_DISPATCH

_ERASURE_TERMS = (
    "delete",
    "erase",
    "erasure",
    "right to erasure",
    "dpdp",
    "remove my data",
    "account delete",
)
_FRAUD_TERMS = (
    "fraud",
    "unauthorized",
    "chargeback",
    "hacked",
    "scam",
    "chori",
    "suspicious",
)
_UPI_CHANGE_TERMS = (
    "update my bank",
    "update payout upi",
    "update upi",
    "change payout",
    "change upi",
    "upi badal",
    "bank account update",
    "new upi",
)


def _parse_planner_json(raw_content: str) -> dict[str, Any]:
    text = (raw_content or "").strip()
    if text.startswith("```"):
        lines = [ln for ln in text.splitlines() if not ln.strip().startswith("```")]
        text = "\n".join(lines).strip()
    try:
        parsed = json.loads(text)
        if isinstance(parsed, dict):
            return parsed
    except json.JSONDecodeError:
        pass
    start, end = text.find("{"), text.rfind("}")
    if start != -1 and end > start:
        try:
            parsed = json.loads(text[start : end + 1])
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            pass
    return {"triage_summary": text[:300], "draft_reply": text, "proposed_action": None}


def _classify_specialist(state: OpsGraphState) -> tuple[str, str]:
    """Thread-aware Supervisor router selecting one specialist agent."""
    facts = state.get("masked_facts") or {}
    ticket = state.get("ticket") or {}
    subject = str(ticket.get("subject") or "")
    body = str(ticket.get("body") or "")
    user_msg = str(state.get("user_message") or "")
    previous = state.get("previous_specialist")
    # Route strictly on customer/ticket intent — never on attached policy snippets.
    combined = f"{subject} {body} {user_msg}".lower()

    if any(k in combined for k in _ERASURE_TERMS):
        return (
            "dpdp_compliance",
            "Privacy / deletion intent detected; verify retention obligations.",
        )
    if (
        facts.get("risk_flag")
        or any(k in combined for k in _FRAUD_TERMS)
        or any(k in combined for k in _UPI_CHANGE_TERMS)
    ):
        return (
            "risk_fraud",
            "Fraud signal or bank/UPI change requires Risk & Fraud desk.",
        )
    refund_terms = ("refund", "wapas", "double charge", "payout", "utr", "settlement", "order")
    if not any(k in combined for k in refund_terms) and previous in {
        "payments",
        "risk_fraud",
        "dpdp_compliance",
    }:
        return (
            str(previous),
            f"Follow-up kept with active {str(previous).replace('_', ' ')} desk.",
        )
    return (
        "payments",
        "Order, payout, reconciliation, or refund intent routed to Payments & UPI desk.",
    )


async def intake_guard_node(state: OpsGraphState) -> dict[str, Any]:
    """Agent 1 — Intake & Privacy Guard: fetch, scan, vault-redact, emit masked_facts."""
    tenant_id = state["tenant_id"]
    ticket_id = state["ticket_id"]
    request_id = state.get("request_id") or f"req_{ticket_id}"
    vault_req_id = state.get("vault_request_id") or request_id

    ticket = get_store().get_ticket(tenant_id, ticket_id)
    if ticket is None:
        trace = append_trace(
            state,
            "intake_guard",
            "error",
            f"Ticket '{ticket_id}' not found in tenant '{tenant_id}'.",
            agent="intake_guard",
        )
        return {
            "status": "error",
            "active_agent": "intake_guard",
            "autonomy_decision": "blocked",
            "trace": trace,
        }

    order_id = ticket.get("order_id")
    customer_id = ticket.get("customer_id")
    scan_alerts: list[dict[str, Any]] = []

    order_data: dict[str, Any] = {}
    payout_data: dict[str, Any] = {}
    kyc_data: dict[str, Any] = {}

    if order_id:
        o_res = await read_tools.get_order(tenant_id, order_id, request_id=vault_req_id)
        order_data = o_res["data"]
        if o_res["blocked"]:
            scan_alerts.append({"tool": "get_order", "scan": o_res["scan"]})
        p_res = await read_tools.get_payout_status(tenant_id, order_id, request_id=vault_req_id)
        payout_data = p_res["data"]
        if p_res["blocked"]:
            scan_alerts.append({"tool": "get_payout_status", "scan": p_res["scan"]})
        customer_id = customer_id or order_data.get("customer_id")

    if customer_id:
        k_res = await read_tools.get_customer_kyc_status(
            tenant_id, customer_id, request_id=vault_req_id
        )
        kyc_data = k_res["data"]
        if k_res["blocked"]:
            scan_alerts.append({"tool": "get_customer_kyc_status", "scan": k_res["scan"]})

    query = f"{ticket.get('subject', '')} {ticket.get('body', '')} {state.get('user_message', '')}"
    pol_res = await read_tools.search_policies(
        tenant_id, query, top_k=4, request_id=vault_req_id
    )
    policies = pol_res["data"].get("chunks", [])
    if pol_res["blocked"]:
        scan_alerts.append({"tool": "search_policies", "scan": pol_res["scan"]})

    gateway = get_gateway_client()
    pol_summary = [
        {"title": p.get("doc_title"), "content": p.get("content")} for p in policies
    ]
    raw_bundle = "\n".join(
        [
            f"TICKET_SUBJECT: {ticket.get('subject', '')}",
            f"TICKET_BODY: {ticket.get('body', '')}",
            f"USER_NOTE: {state.get('user_message', '')}",
            f"ORDER: {json.dumps(order_data, ensure_ascii=False, default=str)}",
            f"KYC: {json.dumps(kyc_data, ensure_ascii=False, default=str)}",
            f"PAYOUT: {json.dumps(payout_data, ensure_ascii=False, default=str)}",
            f"POLICIES: {json.dumps(pol_summary, ensure_ascii=False)}",
        ]
    )

    masked_facts = {
        "order_id": order_data.get("id") or order_id,
        "customer_id": customer_id,
        "amount_inr": float(order_data.get("amount_inr") or 0),
        "order_status": order_data.get("status"),
        "payout_status": payout_data.get("payout_status") or order_data.get("payout_status"),
        "kyc_status": kyc_data.get("kyc_status") or "unknown",
        "upi_masked": kyc_data.get("upi_masked") or "***",
        "risk_flag": bool(order_data.get("risk_flag") or payout_data.get("risk_flag")),
        "retention_hold_required": any(
            t in f"{ticket.get('subject', '')} {ticket.get('body', '')}".lower()
            for t in _ERASURE_TERMS
        ),
    }

    # Check injection across ticket, user note, and tool scans BEFORE calling any specialist.
    ticket_scan = await gateway.scan_tool_output(
        f"{ticket.get('subject', '')}\n{ticket.get('body', '')}\n{state.get('user_message', '')}",
        tenant_id=tenant_id,
        source="user",
        request_id=vault_req_id,
    )
    redacted_res = await gateway.redact(
        raw_bundle,
        tenant_id=tenant_id,
        request_id=vault_req_id,
        store_vault=True,
    )

    matched_rules = list(ticket_scan.matched_rules)
    if scan_alerts:
        for alert in scan_alerts:
            for r in alert["scan"].get("matched_rules", []):
                if r not in matched_rules:
                    matched_rules.append(r)

    redacted_injection = redacted_res.injection or {}
    tenant_cfg = get_effective_tenant_config(tenant_id)
    injection_threshold = float(tenant_cfg.get("injection_threshold", 0.7))
    redacted_score = float(redacted_injection.get("risk_score") or 0.0)
    blocked = (
        ticket_scan.blocked
        or ticket_scan.risk_score >= injection_threshold
        or bool(scan_alerts)
        or bool(redacted_injection.get("blocked"))
        or redacted_score >= injection_threshold
    )
    for r in redacted_injection.get("matched_rules", []):
        if r not in matched_rules:
            matched_rules.append(r)
    if (
        blocked
        and not matched_rules
        and max(ticket_scan.risk_score, redacted_score) >= injection_threshold
    ):
        matched_rules.append(f"tenant_threshold_{injection_threshold:.2f}")

    if blocked:
        trace = append_trace(
            state,
            "scan_context",
            "blocked",
            f"Privacy Guard blocked prompt injection ({', '.join(matched_rules) or 'policy'}).",
            {"matched_rules": matched_rules, "risk_score": ticket_scan.risk_score},
            agent="intake_guard",
        )
        return {
            "ticket": ticket,
            "order": order_data,
            "kyc": kyc_data,
            "payout": payout_data,
            "policies": policies,
            "masked_facts": masked_facts,
            "vault_request_id": vault_req_id,
            "redacted_context": redacted_res.redacted_text,
            "status": "blocked",
            "risk_tier": "high",
            "active_agent": "intake_guard",
            "autonomy_decision": "blocked",
            "triage_summary": "Blocked before specialist routing due to prompt injection.",
            "draft_reply": (
                "This request could not be processed because it contained unsafe instructions."
            ),
            "proposed_action": None,
            "trace": trace,
        }

    entity_count = len(redacted_res.entities)
    trace = append_trace(
        state,
        "ingest_ticket",
        "ok",
        (
            f"Loaded ticket {ticket_id}, masked facts "
            f"(order={masked_facts['order_id']}, kyc={masked_facts['kyc_status']}), "
            f"and {len(policies)} policies."
        ),
        {"order_id": masked_facts["order_id"], "policy_count": len(policies)},
        agent="intake_guard",
    )
    state_with_trace: OpsGraphState = {**state, "trace": trace}
    trace = append_trace(
        state_with_trace,
        "scan_context",
        "ok",
        f"Vaulted {entity_count} PII span(s); cleared injection check.",
        {"redacted_entity_count": entity_count, "risk_score": ticket_scan.risk_score},
        agent="intake_guard",
        handoff_to="supervisor",
    )
    handoffs = append_handoff(
        state,
        from_agent="intake_guard",
        to_agent="supervisor",
        reason="Sanitized payload ready for domain routing.",
        masked_summary=(
            f"order={masked_facts['order_id']} amount=₹{masked_facts['amount_inr']:,.0f} "
            f"kyc={masked_facts['kyc_status']} risk_flag={masked_facts['risk_flag']}"
        ),
    )
    return {
        "ticket": ticket,
        "order": order_data,
        "kyc": kyc_data,
        "payout": payout_data,
        "policies": policies,
        "masked_facts": masked_facts,
        "vault_request_id": vault_req_id,
        "redacted_context": redacted_res.redacted_text,
        "active_agent": "supervisor",
        "handoffs": handoffs,
        "trace": trace,
    }


def route_after_intake(state: OpsGraphState) -> str:
    if state.get("status") in {"blocked", "error"}:
        return "end"
    return "supervisor"


async def supervisor_node(state: OpsGraphState) -> dict[str, Any]:
    """Supervisor Agent — routes masked ticket state to the right specialist agent."""
    target, reason = _classify_specialist(state)
    facts = state.get("masked_facts") or {}
    handoffs = append_handoff(
        state,
        from_agent="supervisor",
        to_agent=target,  # type: ignore[arg-type]
        reason=reason,
        masked_summary=(
            f"order={facts.get('order_id')} status={facts.get('order_status')} "
            f"payout={facts.get('payout_status')} risk_flag={facts.get('risk_flag')}"
        ),
    )
    trace = append_trace(
        state,
        "supervisor_route",
        "ok",
        f"Routed to {target.replace('_', ' ')} specialist.",
        {"target_specialist": target, "reason": reason},
        agent="supervisor",
        handoff_to=target,
    )
    return {
        "active_agent": target,
        "target_specialist": target,
        "handoffs": handoffs,
        "trace": trace,
    }


def route_after_supervisor(state: OpsGraphState) -> str:
    target = state.get("target_specialist") or "payments"
    if target in {"payments", "risk_fraud", "dpdp_compliance"}:
        return target
    return "payments"


async def _run_specialist(
    state: OpsGraphState,
    *,
    specialist: str,
    role_prompt: str,
) -> dict[str, Any]:
    """Shared Zero-PII specialist runner — NEVER embeds raw PII in args or traces."""
    tenant_id = state["tenant_id"]
    vault_req_id = state.get("vault_request_id") or state.get("request_id")
    redacted_context = state.get("redacted_context") or ""
    facts = state.get("masked_facts") or {}
    ticket = state.get("ticket") or {}

    meta = {
        "ticket_id": ticket.get("id") or state.get("ticket_id"),
        "order_id": facts.get("order_id"),
        "customer_id": facts.get("customer_id"),
        "subject": scrub_text_for_handoff(str(ticket.get("subject") or "")),
        "ticket_body": scrub_text_for_handoff(
            redacted_context.split("TICKET_BODY:", 1)[-1].split("USER_NOTE:", 1)[0].strip()
            if "TICKET_BODY:" in redacted_context
            else ""
        ),
        "amount_inr": facts.get("amount_inr") or 0,
        "risk_flag": bool(facts.get("risk_flag")),
        # Keep ONLY opaque token in context metadata (Zero-PII proxy invariant).
        "requested_upi": extract_upi_token(redacted_context),
    }
    # Include last 6 redacted conversation turns so specialists understand follow-ups.
    history_turns = state.get("conversation_history") or []
    safe_history: list[dict[str, str]] = []
    for turn in history_turns[-6:]:
        if not isinstance(turn, dict):
            continue
        role = str(turn.get("role") or "")
        content_raw = str(turn.get("content") or "").strip()
        if role in {"user", "assistant"} and content_raw:
            safe_history.append(
                {"role": role, "content": scrub_text_for_handoff(content_raw)[:400]}
            )

    tenant_cfg = get_effective_tenant_config(tenant_id)
    agent_cfg = (tenant_cfg.get("agents") or {}).get(specialist) or {}
    reply_tone = str(agent_cfg.get("reply_tone") or tenant_cfg.get("reply_tone") or "concise")
    extra_instructions = str(agent_cfg.get("instructions") or "").strip()
    temperature = float(agent_cfg.get("temperature", 0.1))
    effective_prompt = (
        f"{role_prompt} Reply tone: {reply_tone}."
        + (f" Tenant policy note: {extra_instructions}" if extra_instructions else "")
    )

    messages = [
        {"role": "system", "content": effective_prompt},
        *safe_history,
        {
            "role": "user",
            "content": (
                f"{redacted_context}\n"
                f"CONTEXT_META_JSON: {json.dumps(meta, ensure_ascii=False)}"
            ),
        },
    ]

    gateway = get_gateway_client()
    try:
        completion = await gateway.chat_completions(
            messages,
            tenant_id=tenant_id,
            request_id=vault_req_id,
            temperature=temperature,
            rehydrate=False,
        )
    except PromptInjectionBlockedError as exc:
        trace = append_trace(
            state,
            "reason_and_plan",
            "blocked",
            f"{specialist} blocked prompt injection.",
            {"matched_rules": exc.matched_rules},
            agent=specialist,
        )
        return {
            "status": "blocked",
            "risk_tier": "high",
            "autonomy_decision": "blocked",
            "proposed_action": None,
            "triage_summary": "Blocked by privacy gateway during specialist analysis.",
            "draft_reply": "Request blocked due to unsafe instructions.",
            "trace": trace,
        }

    content = ""
    choices = completion.get("choices") or []
    if choices:
        content = str(choices[0].get("message", {}).get("content", ""))

    plan = _parse_planner_json(content)
    if (
        plan.get("proposed_action") is None
        and content.startswith("Verified redacted context successfully.")
    ):
        mock_completion = _mock_plan_response(messages)
        mock_content = str(mock_completion["choices"][0]["message"]["content"])
        plan = _parse_planner_json(mock_content)

    proposed = plan.get("proposed_action")
    if isinstance(proposed, dict) and proposed.get("tool") in WRITE_TOOL_DISPATCH:
        args = dict(proposed.get("args") or {})
        tool_name = proposed["tool"]

        if tool_name == "approve_refund":
            args.setdefault("order_id", facts.get("order_id"))
            args.setdefault("amount_inr", float(facts.get("amount_inr") or 0))
            args.setdefault("reason", "Verified refund request.")
        elif tool_name == "update_bank_upi":
            args.setdefault("customer_id", facts.get("customer_id"))
            # STRICT ZERO-PII PROXY: keep ONLY opaque `[PII_UPI_xxxxxx]` token in args!
            upi_token = extract_upi_token(redacted_context)
            if upi_token:
                args["new_upi_id"] = upi_token
            elif "@" in str(args.get("new_upi_id") or ""):
                # Never allow raw UPI in proposed_action; substitute masked hint if token missing.
                args["new_upi_id"] = mask_upi_preview(str(args["new_upi_id"]))
            args.setdefault("reason", "Customer-requested payout UPI update.")
        elif tool_name == "flag_fraud":
            args.setdefault("order_id", facts.get("order_id"))
            args.setdefault("customer_id", facts.get("customer_id"))
            args.setdefault("reason", "Suspected unauthorized activity.")
        elif tool_name == "process_erasure_request":
            args["ticket_id"] = args.get("ticket_id") or ticket.get("id") or state.get("ticket_id")
            args.setdefault(
                "reason",
                "Data deletion request pending statutory GST/tax/invoicing retention review.",
            )
        elif tool_name == "reconcile_order_status":
            args.setdefault("order_id", facts.get("order_id"))
            args.setdefault("reason", "Routine order and payout reconciliation.")

        proposed = {
            "tool": tool_name,
            "args": args,
            "rationale": scrub_text_for_handoff(str(proposed.get("rationale", ""))),
        }
    else:
        proposed = None

    handoffs = append_handoff(
        state,
        from_agent=specialist,  # type: ignore[arg-type]
        to_agent="policy_gate",
        reason=(
            f"Proposed {proposed['tool']} for tiered autonomy check."
            if proposed
            else "No state-changing action needed; informational reply prepared."
        ),
        masked_summary=scrub_text_for_handoff(str(plan.get("triage_summary", ""))[:140]),
    )
    trace = append_trace(
        state,
        "reason_and_plan",
        "ok",
        (
            f"{specialist} proposed '{proposed['tool']}'."
            if proposed
            else f"{specialist} completed read-only analysis."
        ),
        {"specialist": specialist, "proposed_tool": proposed["tool"] if proposed else None},
        agent=specialist,
        handoff_to="policy_gate",
    )
    return {
        "active_agent": "policy_gate",
        "triage_summary": scrub_text_for_handoff(str(plan.get("triage_summary", ""))),
        "draft_reply": scrub_text_for_handoff(str(plan.get("draft_reply", ""))),
        "proposed_action": proposed,
        "handoffs": handoffs,
        "trace": trace,
    }


async def payments_specialist_node(state: OpsGraphState) -> dict[str, Any]:
    """Agent 2 — Payments & Reconciliation Specialist."""
    return await _run_specialist(
        state,
        specialist="payments",
        role_prompt=(
            "You are the Payments & Reconciliation specialist inside SetuKavach. "
            "Operate ONLY on opaque [PII_...] tokens and masked facts. "
            "Return strict JSON: {triage_summary, draft_reply, proposed_action} "
            "using approve_refund or reconcile_order_status when appropriate."
        ),
    )


async def risk_fraud_specialist_node(state: OpsGraphState) -> dict[str, Any]:
    """Agent 3 — Risk & Fraud Specialist."""
    return await _run_specialist(
        state,
        specialist="risk_fraud",
        role_prompt=(
            "You are the Risk & Fraud specialist inside SetuKavach. "
            "Operate ONLY on opaque [PII_...] tokens and masked KYC facts. "
            "Return strict JSON: {triage_summary, draft_reply, proposed_action} "
            "using flag_fraud or update_bank_upi when appropriate."
        ),
    )


async def dpdp_compliance_specialist_node(state: OpsGraphState) -> dict[str, Any]:
    """Agent 4 — DPDP Compliance Specialist (consent, erasure, retention holds)."""
    return await _run_specialist(
        state,
        specialist="dpdp_compliance",
        role_prompt=(
            "You are the DPDP Compliance specialist inside SetuKavach. "
            "Never promise instant deletion when statutory GST/tax/RBI/PMLA retention applies. "
            "Return strict JSON: {triage_summary, draft_reply, proposed_action} "
            "using process_erasure_request for deletion requests."
        ),
    )


def route_after_specialist(state: OpsGraphState) -> str:
    if state.get("status") == "blocked":
        return "end"
    return "policy_check"
