from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

UserRole = Literal["agent", "approver"]
RiskTier = Literal["low", "medium", "high"]
RunStatus = Literal["running", "interrupted", "completed", "blocked", "rejected", "error"]
AgentName = Literal[
    "intake_guard",
    "supervisor",
    "payments",
    "risk_fraud",
    "dpdp_compliance",
    "policy_gate",
    "executor",
]
AutonomyDecision = Literal["auto_resolved", "needs_signoff", "blocked", "read_only"]
WriteToolName = Literal[
    "approve_refund",
    "update_bank_upi",
    "flag_fraud",
    "process_erasure_request",
    "reconcile_order_status",
]
Decision = Literal["approve", "reject"]


class RequestContext(BaseModel):
    tenant_id: str
    tenant_id_explicit: bool = False
    user_id: str = "demo-user"
    role: UserRole = "agent"
    request_id: str


class ProposedAction(BaseModel):
    tool: WriteToolName
    args: dict[str, Any] = Field(default_factory=dict)
    rationale: str = ""


class PendingAction(BaseModel):
    action_id: str
    tool: WriteToolName
    args: dict[str, Any] = Field(default_factory=dict)
    risk_tier: RiskTier
    requires_role: UserRole = "approver"
    requires_hitl: bool = True
    policy_reason: str
    rationale: str = ""


class AgentHandoff(BaseModel):
    from_agent: AgentName
    to_agent: AgentName
    reason: str
    masked_summary: str = ""
    ts: str


class TraceEvent(BaseModel):
    step: str
    ts: str
    status: Literal["ok", "blocked", "interrupted", "denied", "skipped", "error"] = "ok"
    summary: str
    data: dict[str, Any] = Field(default_factory=dict)
    agent: str | None = None
    handoff_to: str | None = None


class ScanResult(BaseModel):
    blocked: bool = False
    risk_score: float = 0.0
    severity: Literal["none", "low", "medium", "high"] = "none"
    matched_rules: list[str] = Field(default_factory=list)
    sanitized_text: str = ""
    latency_ms: float = 0.0


class RedactResult(BaseModel):
    request_id: str
    redacted_text: str
    entities: list[dict[str, Any]] = Field(default_factory=list)
    injection: dict[str, Any] = Field(default_factory=dict)
    latency_ms: float = 0.0


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"] = "ok"
    gateway: Literal["ok", "error"] = "ok"
    db: Literal["supabase", "sqlite_demo"] = "sqlite_demo"
    mcp: Literal["mounted", "unmounted"] = "mounted"


class CreateRunRequest(BaseModel):
    ticket_id: str
    tenant_id: str | None = None
    user_message: str | None = None


class ResumeRunRequest(BaseModel):
    decision: Decision
    comment: str | None = None
    tenant_id: str | None = None


class RunResponse(BaseModel):
    run_id: str
    tenant_id: str
    ticket_id: str
    status: RunStatus
    risk_tier: RiskTier = "low"
    pending_action: PendingAction | None = None
    trace: list[TraceEvent] = Field(default_factory=list)
    draft_reply: str = ""
    redacted_context: str = ""
    triage_summary: str = ""
    execution_result: dict[str, Any] | None = None
    created_at: str
    updated_at: str
    created_by: str = "demo-user"
    decided_by: str | None = None
    decision: Decision | None = None
    decision_comment: str | None = None
    active_agent: str = "supervisor"
    autonomy_decision: AutonomyDecision | None = None
    handoffs: list[AgentHandoff] = Field(default_factory=list)


class ChatTurnMessage(BaseModel):
    role: Literal["user", "assistant"]
    content: str


class ThreadContext(BaseModel):
    session_id: str
    active_order_id: str | None = None
    active_ticket_id: str | None = None
    active_run_id: str | None = None
    last_specialist: str | None = None
    tainted_order_ids: list[str] = Field(default_factory=list)
    tainted_third_party: bool = False
    updated_at: str | None = None


class ChatPrepareRequest(BaseModel):
    message: str
    tenant_id: str | None = None
    session_id: str | None = None
    messages: list[ChatTurnMessage] = Field(default_factory=list)
    recent_messages: list[str] = Field(default_factory=list)
    active_order_id: str | None = None
    active_ticket_id: str | None = None
    active_run_id: str | None = None


class ChatPrepareResponse(BaseModel):
    blocked: bool = False
    matched_rules: list[str] = Field(default_factory=list)
    tool_events: list[dict[str, Any]] = Field(default_factory=list)
    created_ticket: dict[str, Any] | None = None
    pending_run: dict[str, Any] | None = None
    policy_chunks: list[dict[str, Any]] = Field(default_factory=list)
    system_addendum: str = ""
    thread_context: dict[str, Any] | None = None
    active_agent: str | None = None
    handoffs: list[dict[str, Any]] = Field(default_factory=list)
    autonomy_decision: str | None = None


class TenantAgentConfigUpdateRequest(BaseModel):
    tenant_id: str | None = None
    config: dict[str, Any] = Field(default_factory=dict)


class TenantAgentConfigResponse(BaseModel):
    tenant_id: str
    config: dict[str, Any]
    has_override: bool = False
    updated_at: str | None = None
