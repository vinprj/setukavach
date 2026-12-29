"""Shared Zero-PII state, trace, and handoff helpers for the multi-agent graph."""

from __future__ import annotations

from typing import Any, TypedDict

from app.db import utc_now_iso
from app.schemas import AgentHandoff, AgentName, AutonomyDecision, RiskTier, RunStatus, TraceEvent
from app.tools.pii_proxy import scrub_payload_for_agent, scrub_text_for_handoff


class OpsGraphState(TypedDict, total=False):
    run_id: str
    tenant_id: str
    ticket_id: str
    user_id: str
    role: str
    request_id: str
    session_id: str | None
    vault_request_id: str
    user_message: str
    conversation_history: list[dict[str, str]]
    previous_specialist: str | None
    ticket: dict[str, Any]
    order: dict[str, Any]
    kyc: dict[str, Any]
    payout: dict[str, Any]
    policies: list[dict[str, Any]]
    scan_alerts: list[dict[str, Any]]
    masked_facts: dict[str, Any]
    raw_context: str
    redacted_context: str
    active_agent: str
    target_specialist: str
    autonomy_decision: AutonomyDecision | None
    handoffs: list[dict[str, Any]]
    status: RunStatus
    risk_tier: RiskTier
    triage_summary: str
    draft_reply: str
    proposed_action: dict[str, Any] | None
    pending_action: dict[str, Any] | None
    auto_approved: bool
    decision: str | None
    decided_by: str | None
    decided_role: str | None
    decision_comment: str | None
    execution_result: dict[str, Any] | None
    trace: list[dict[str, Any]]


def append_trace(
    state: OpsGraphState,
    step: str,
    status: str,
    summary: str,
    data: dict[str, Any] | None = None,
    *,
    agent: str | None = None,
    handoff_to: str | None = None,
) -> list[dict[str, Any]]:
    """Append a Zero-PII trace event (all text and nested dicts scrubbed)."""
    trace = list(state.get("trace") or [])
    trace.append(
        TraceEvent(
            step=step,
            ts=utc_now_iso(),
            status=status,  # type: ignore[arg-type]
            summary=scrub_text_for_handoff(summary),
            data=scrub_payload_for_agent(data or {}),
            agent=agent or state.get("active_agent"),
            handoff_to=handoff_to,
        ).model_dump()
    )
    return trace


def append_handoff(
    state: OpsGraphState,
    *,
    from_agent: AgentName,
    to_agent: AgentName,
    reason: str,
    masked_summary: str = "",
) -> list[dict[str, Any]]:
    """Record a Zero-PII inter-agent handoff in state."""
    handoffs = list(state.get("handoffs") or [])
    handoffs.append(
        AgentHandoff(
            from_agent=from_agent,
            to_agent=to_agent,
            reason=scrub_text_for_handoff(reason),
            masked_summary=scrub_text_for_handoff(masked_summary),
            ts=utc_now_iso(),
        ).model_dump()
    )
    return handoffs
