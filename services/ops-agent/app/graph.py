"""Multi-agent LangGraph compiler: Supervisor + 4 Specialists + Tiered Autonomy + Zero-PII Proxy."""

from __future__ import annotations

import contextlib
import uuid
from typing import Any

from langgraph.checkpoint.memory import MemorySaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt

from app.agents import (
    OpsGraphState,
    append_handoff,
    append_trace,
    dpdp_compliance_specialist_node,
    intake_guard_node,
    payments_specialist_node,
    risk_fraud_specialist_node,
    route_after_intake,
    route_after_specialist,
    route_after_supervisor,
    supervisor_node,
)
from app.config import get_settings
from app.db import get_store, utc_now_iso
from app.gateway_client import get_gateway_client
from app.policy import (
    PolicyDeniedError,
    assert_can_decide,
    build_pending_action,
    evaluate_action,
    mint_approval_token,
)
from app.schemas import PendingAction, ProposedAction, RunResponse
from app.tenant_config import get_effective_tenant_config
from app.tools.pii_proxy import PII_TOKEN_RE, scrub_payload_for_agent
from app.tools.write import WRITE_TOOL_DISPATCH


def _build_checkpointer():
    settings = get_settings()
    if settings.supabase_db_url:
        try:
            from langgraph.checkpoint.postgres import PostgresSaver  # type: ignore[import-not-found]

            saver = PostgresSaver.from_conn_string(settings.supabase_db_url)
            saver.setup()
            return saver
        except Exception:
            return MemorySaver()
    return MemorySaver()


async def policy_check_node(state: OpsGraphState) -> dict[str, Any]:
    """Tiered Autonomy Policy Engine: auto-resolve low-risk or interrupt for sign-off."""
    raw_action = state.get("proposed_action")
    if not raw_action:
        trace = append_trace(
            state,
            "policy_check",
            "ok",
            "Read-only triage completed; no write tool to gate.",
            agent="policy_gate",
        )
        return {
            "status": "completed",
            "risk_tier": "low",
            "active_agent": "policy_gate",
            "autonomy_decision": "read_only",
            "pending_action": None,
            "auto_approved": False,
            "trace": trace,
        }

    proposed = ProposedAction.model_validate(raw_action)
    tenant_cfg = get_effective_tenant_config(state["tenant_id"])
    evaluation = evaluate_action(
        proposed,
        context_facts=state.get("masked_facts") or {},
        tenant_config=tenant_cfg,
    )
    pending = build_pending_action(proposed, evaluation)

    if evaluation.auto_allowed and not pending.requires_hitl:
        handoffs = append_handoff(
            state,
            from_agent="policy_gate",
            to_agent="executor",
            reason=f"Low-risk '{pending.tool}' cleared for automatic resolution.",
            masked_summary=pending.policy_reason,
        )
        trace = append_trace(
            state,
            "policy_check",
            "ok",
            f"Tiered autonomy auto-resolved low-risk '{pending.tool}'.",
            {
                "tool": pending.tool,
                "risk_tier": pending.risk_tier,
                "requires_hitl": False,
                "auto_allowed": True,
            },
            agent="policy_gate",
            handoff_to="executor",
        )
        return {
            "status": "running",
            "risk_tier": pending.risk_tier,
            "active_agent": "executor",
            "autonomy_decision": "auto_resolved",
            "pending_action": pending.model_dump(),
            "auto_approved": True,
            "handoffs": handoffs,
            "trace": trace,
        }

    trace = append_trace(
        state,
        "policy_check",
        "interrupted",
        f"Policy paused '{pending.tool}' (risk_tier='{pending.risk_tier}') for human sign-off.",
        {
            "tool": pending.tool,
            "risk_tier": pending.risk_tier,
            "requires_hitl": True,
            "requires_role": pending.requires_role,
        },
        agent="policy_gate",
    )
    return {
        "status": "interrupted",
        "risk_tier": pending.risk_tier,
        "active_agent": "policy_gate",
        "autonomy_decision": "needs_signoff",
        "pending_action": pending.model_dump(),
        "auto_approved": False,
        "trace": trace,
    }


def _route_after_policy(state: OpsGraphState) -> str:
    pending_raw = state.get("pending_action")
    if not pending_raw:
        return END
    if state.get("auto_approved"):
        return "execute_write"
    return "hitl_gate"


async def hitl_gate_node(state: OpsGraphState) -> dict[str, Any]:
    """Pause execution via LangGraph interrupt() until an authorized manager decides."""
    pending_raw = state.get("pending_action") or {}
    decision_payload = interrupt(
        {
            "kind": "hitl_approval_required",
            "run_id": state.get("run_id"),
            "tenant_id": state.get("tenant_id"),
            "ticket_id": state.get("ticket_id"),
            "pending_action": pending_raw,
            "message": (
                f"Manager approval required for {pending_raw.get('tool')} "
                f"(risk_tier={pending_raw.get('risk_tier')})."
            ),
        }
    )
    decision = str(decision_payload.get("decision", "reject"))
    decided_by = str(decision_payload.get("user_id", "demo-approver"))
    decided_role = str(decision_payload.get("role", "agent"))
    comment = decision_payload.get("comment")

    trace = append_trace(
        state,
        "hitl_gate",
        "ok" if decision == "approve" else "skipped",
        f"HITL decision='{decision}' received from '{decided_by}' (role='{decided_role}').",
        {"decision": decision, "role": decided_role, "comment": comment or ""},
        agent="policy_gate",
        handoff_to="executor" if decision == "approve" else None,
    )
    return {
        "decision": decision,
        "decided_by": decided_by,
        "decided_role": decided_role,
        "decision_comment": comment,
        "active_agent": "executor" if decision == "approve" else "policy_gate",
        "trace": trace,
    }


async def execute_write_node(state: OpsGraphState) -> dict[str, Any]:
    """Trusted Write Executor: verifies HMAC scope token & resolves vault tokens last-mile."""
    pending_raw = state.get("pending_action")
    if not pending_raw:
        return {"status": "completed"}

    pending = PendingAction.model_validate(pending_raw)
    is_auto = bool(state.get("auto_approved"))
    decision = "approve" if is_auto else str(state.get("decision", "reject"))
    decided_by = "setukavach-auto-low-risk" if is_auto else (state.get("decided_by") or "approver")
    decided_role = "auto_low_risk" if is_auto else (state.get("decided_role") or "agent")

    if decision != "approve":
        if pending.tool == "process_erasure_request" and pending.args.get("ticket_id"):
            with contextlib.suppress(KeyError):
                get_store().update_ticket_status(
                    tenant_id=state["tenant_id"],
                    ticket_id=str(pending.args["ticket_id"]),
                    status="erasure_rejected",
                )
        trace = append_trace(
            state,
            "execute_write",
            "skipped",
            f"Write tool '{pending.tool}' rejected by {decided_by}; no state changed.",
            agent="executor",
        )
        return {
            "status": "rejected",
            "pending_action": None,
            "execution_result": {"status": "rejected", "tool": pending.tool},
            "trace": trace,
        }

    # Defense-in-depth RBAC check for human-approved actions.
    if not is_auto:
        assert_can_decide(decided_role, decision, pending)

    tenant_id = state["tenant_id"]
    args = dict(pending.args)
    if pending.tool == "approve_refund":
        args["amount_inr"] = round(float(args["amount_inr"]), 2)

    token = mint_approval_token(
        tenant_id=tenant_id,
        tool=pending.tool,
        args=args,
        approved_by=decided_by,
        role=decided_role,
    )

    extra_kwargs: dict[str, Any] = {}
    if pending.tool == "update_bank_upi":
        raw_arg = str(args.get("new_upi_id") or "")
        if PII_TOKEN_RE.fullmatch(raw_arg):
            vault_req_id = state.get("vault_request_id") or state.get("request_id") or ""
            resolved = await get_gateway_client().resolve_vault_tokens(
                tenant_id=tenant_id,
                request_id=vault_req_id,
                tokens=[raw_arg],
            )
            plaintext_upi = resolved.get(raw_arg)
            if not plaintext_upi:
                raise PolicyDeniedError(
                    "Vault token expired or unavailable; please retry the request.",
                    details={"tool": pending.tool, "reason": "vault_token_missing"},
                )
            # Last-mile resolution passed directly into DB write; never stored in state/trace.
            extra_kwargs["resolved_upi_id"] = plaintext_upi

    fn = WRITE_TOOL_DISPATCH[pending.tool]
    result = fn(tenant_id=tenant_id, **args, approval_token=token, **extra_kwargs)
    safe_result = scrub_payload_for_agent(result)

    trace = append_trace(
        state,
        "execute_write",
        "ok",
        (
            f"Auto-executed low-risk '{pending.tool}' for tenant '{tenant_id}'."
            if is_auto
            else f"Executed approved write tool '{pending.tool}' for tenant '{tenant_id}'."
        ),
        {"tool": pending.tool, "approved_by": decided_by, "auto_approved": is_auto},
        agent="executor",
    )
    return {
        "status": "completed",
        "pending_action": None,
        "execution_result": safe_result,
        "decided_by": decided_by,
        "decision": "approve",
        "active_agent": "executor",
        "trace": trace,
    }


class OpsAgentRunner:
    """Compiles and manages the Supervisor + 4 Specialist LangGraph lifecycle."""

    def __init__(self) -> None:
        self.checkpointer = _build_checkpointer()
        builder = StateGraph(OpsGraphState)
        builder.add_node("intake_guard", intake_guard_node)
        builder.add_node("supervisor", supervisor_node)
        builder.add_node("payments", payments_specialist_node)
        builder.add_node("risk_fraud", risk_fraud_specialist_node)
        builder.add_node("dpdp_compliance", dpdp_compliance_specialist_node)
        builder.add_node("policy_check", policy_check_node)
        builder.add_node("hitl_gate", hitl_gate_node)
        builder.add_node("execute_write", execute_write_node)

        builder.add_edge(START, "intake_guard")
        builder.add_conditional_edges(
            "intake_guard",
            route_after_intake,
            {"supervisor": "supervisor", "end": END},
        )
        builder.add_conditional_edges(
            "supervisor",
            route_after_supervisor,
            {
                "payments": "payments",
                "risk_fraud": "risk_fraud",
                "dpdp_compliance": "dpdp_compliance",
            },
        )
        for specialist in ("payments", "risk_fraud", "dpdp_compliance"):
            builder.add_conditional_edges(
                specialist,
                route_after_specialist,
                {"policy_check": "policy_check", "end": END},
            )
        builder.add_conditional_edges(
            "policy_check",
            _route_after_policy,
            {
                "hitl_gate": "hitl_gate",
                "execute_write": "execute_write",
                END: END,
            },
        )
        builder.add_edge("hitl_gate", "execute_write")
        builder.add_edge("execute_write", END)
        self.graph = builder.compile(checkpointer=self.checkpointer)

    @staticmethod
    def _config(tenant_id: str, run_id: str) -> dict[str, Any]:
        return {"configurable": {"thread_id": f"{tenant_id}:{run_id}"}}

    @staticmethod
    def _to_record(state: dict[str, Any], *, created_at: str | None = None) -> dict[str, Any]:
        now = utc_now_iso()
        return {
            "run_id": state["run_id"],
            "tenant_id": state["tenant_id"],
            "ticket_id": state["ticket_id"],
            "status": state.get("status", "completed"),
            "risk_tier": state.get("risk_tier", "low"),
            "pending_action": state.get("pending_action"),
            "trace": state.get("trace", []),
            "draft_reply": state.get("draft_reply", ""),
            "redacted_context": state.get("redacted_context", ""),
            "triage_summary": state.get("triage_summary", ""),
            "execution_result": state.get("execution_result"),
            "created_at": created_at or now,
            "updated_at": now,
            "created_by": state.get("user_id", "demo-user"),
            "decided_by": state.get("decided_by"),
            "decision": state.get("decision"),
            "decision_comment": state.get("decision_comment"),
            "active_agent": state.get("active_agent", "supervisor"),
            "autonomy_decision": state.get("autonomy_decision"),
            "handoffs": state.get("handoffs", []),
        }

    async def start_run(
        self,
        *,
        tenant_id: str,
        ticket_id: str,
        user_id: str = "demo-user",
        role: str = "agent",
        request_id: str | None = None,
        user_message: str | None = None,
        session_id: str | None = None,
        conversation_history: list[dict[str, str]] | None = None,
        previous_specialist: str | None = None,
    ) -> RunResponse:
        store = get_store()
        if store.get_ticket(tenant_id, ticket_id) is None:
            raise KeyError(f"Ticket '{ticket_id}' not found for tenant '{tenant_id}'.")

        run_id = f"run_{uuid.uuid4().hex[:12]}"
        req_id = request_id or f"req_{uuid.uuid4().hex[:12]}"
        created_at = utc_now_iso()
        initial_state: OpsGraphState = {
            "run_id": run_id,
            "tenant_id": tenant_id,
            "ticket_id": ticket_id,
            "user_id": user_id,
            "role": role,
            "request_id": req_id,
            "session_id": session_id,
            "vault_request_id": req_id,
            "user_message": user_message or "",
            "conversation_history": list(conversation_history or [])[-6:],
            "previous_specialist": previous_specialist,
            "trace": [],
            "handoffs": [],
            "active_agent": "intake_guard",
            "status": "running",
            "risk_tier": "low",
        }
        config = self._config(tenant_id, run_id)
        result = await self.graph.ainvoke(initial_state, config=config)

        snapshot = self.graph.get_state(config)
        if snapshot.next and result.get("pending_action"):
            result["status"] = "interrupted"

        record = self._to_record(result, created_at=created_at)
        store.save_run(record)
        return RunResponse.model_validate(record)

    async def resume_run(
        self,
        *,
        tenant_id: str,
        run_id: str,
        decision: str,
        user_id: str = "demo-approver",
        role: str = "agent",
        comment: str | None = None,
    ) -> RunResponse:
        store = get_store()
        existing = store.get_run(tenant_id, run_id)
        if existing is None:
            raise KeyError(f"Run '{run_id}' not found for tenant '{tenant_id}'.")
        if existing.get("status") != "interrupted" or not existing.get("pending_action"):
            raise PolicyDeniedError(
                f"Run '{run_id}' is not awaiting HITL approval (status={existing.get('status')}).",
                details={"run_id": run_id, "status": existing.get("status")},
            )

        pending = PendingAction.model_validate(existing["pending_action"])
        assert_can_decide(role, decision, pending)

        # P6: atomically claim the interrupted run so concurrent resumes cannot double-execute.
        claimed = store.claim_run_for_resume(tenant_id, run_id)
        if claimed is None:
            raise PolicyDeniedError(
                f"Run '{run_id}' is already being processed or decided.",
                details={"run_id": run_id, "reason": "concurrent_resume_conflict"},
            )

        config = self._config(tenant_id, run_id)
        try:
            resumed = await self.graph.ainvoke(
                Command(
                    resume={
                        "decision": decision,
                        "user_id": user_id,
                        "role": role,
                        "comment": comment,
                    }
                ),
                config=config,
            )
        except Exception:
            # Release claim back to interrupted on failure so an authorized user can retry safely.
            existing["status"] = "interrupted"
            store.save_run(existing)
            raise
        record = self._to_record(resumed, created_at=existing.get("created_at"))
        store.save_run(record)
        return RunResponse.model_validate(record)

    def get_run(self, *, tenant_id: str, run_id: str) -> RunResponse | None:
        record = get_store().get_run(tenant_id, run_id)
        return RunResponse.model_validate(record) if record else None

    def list_runs(self, *, tenant_id: str) -> list[RunResponse]:
        return [RunResponse.model_validate(r) for r in get_store().list_runs(tenant_id)]


_runner: OpsAgentRunner | None = None


def get_runner() -> OpsAgentRunner:
    global _runner
    if _runner is None:
        _runner = OpsAgentRunner()
    return _runner


def reset_runner() -> None:
    global _runner
    _runner = None
