from __future__ import annotations

import base64
import hashlib
import hmac
import json
import secrets
import time
import uuid
from dataclasses import dataclass
from typing import Any

from app.config import get_settings
from app.schemas import PendingAction, ProposedAction, RiskTier, UserRole

WRITE_TOOLS: frozenset[str] = frozenset(
    {
        "approve_refund",
        "update_bank_upi",
        "flag_fraud",
        "process_erasure_request",
        "reconcile_order_status",
    }
)
ALWAYS_SIGNOFF_TOOLS: frozenset[str] = frozenset(
    {"update_bank_upi", "flag_fraud", "process_erasure_request"}
)
AUTO_ALLOWED_ROLES: frozenset[str] = frozenset({"approver", "auto_low_risk"})
_NON_REFUNDABLE_STATUSES: frozenset[str] = frozenset(
    {"refunded", "refund_approved", "held", "frozen_fraud", "cancelled"}
)

# Single-use jti ledger is persisted via the active OpsStore (`policy_token_jti` table
# on Postgres, in-memory dict on MemoryDemoStore) for multi-worker replay protection (B2-6).
def reset_consumed_jtis() -> None:
    """Clear consumed approval token JTIs on MemoryDemoStore (for isolated unit tests)."""
    from app.db import get_store

    store = get_store()
    data = getattr(store, "_data", None)
    if isinstance(data, dict) and "policy_token_jti" in data:
        data["policy_token_jti"].clear()


def _consume_jti(tenant_id: str, jti: str, exp: int) -> None:
    from app.db import get_store

    if not get_store().consume_policy_jti(tenant_id, jti, exp):
        raise PolicyDeniedError(
            "Policy approval token has already been used (replay blocked).",
            details={"reason": "token_replay"},
        )


class PolicyDeniedError(Exception):
    """Raised when RBAC or policy rules reject a write tool execution or resume."""

    code: str = "policy_denied"

    def __init__(self, message: str, *, details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.details = details or {}


@dataclass(frozen=True, slots=True)
class PolicyEvaluation:
    tool: str
    risk_tier: RiskTier
    requires_hitl: bool
    requires_role: UserRole
    policy_reason: str
    auto_allowed: bool = False


def _effective_auto_limits(tenant_id: str | None) -> tuple[bool, float]:
    """Return (tiered_autonomy_enabled, auto_refund_limit_inr) for a tenant."""
    settings = get_settings()
    if not tenant_id:
        return settings.tiered_autonomy_enabled, settings.auto_refund_limit_inr
    try:
        from app.tenant_config import get_effective_tenant_config

        cfg = get_effective_tenant_config(tenant_id)
        return (
            bool(cfg.get("tiered_autonomy_enabled", settings.tiered_autonomy_enabled)),
            float(cfg.get("auto_resolve_limit_inr", settings.auto_refund_limit_inr)),
        )
    except Exception:
        return settings.tiered_autonomy_enabled, settings.auto_refund_limit_inr


def evaluate_action(
    action: ProposedAction,
    *,
    context_facts: dict[str, Any] | None = None,
    tenant_config: dict[str, Any] | None = None,
) -> PolicyEvaluation:
    """Deterministic tiered-autonomy policy check for write tools.

    Tiered Autonomy (Blueprint Phase 1 — Option A):
    - Low-risk `reconcile_order_status` -> auto-allowed (when tiered autonomy is enabled).
    - `approve_refund` <= `auto_refund_limit_inr` (tenant override or env default ₹500)
      with `risk_flag=False` and `kyc_status='verified'` -> `low` risk, `auto_allowed=True`.
    - `approve_refund` > `auto_refund_limit_inr` and <= high-risk limit -> `medium`, sign-off.
    - `approve_refund` > high-risk limit, or ANY flagged order refund -> `high`, sign-off.
    - `update_bank_upi`, `flag_fraud`, `process_erasure_request` -> ALWAYS `high`, sign-off.
    """
    settings = get_settings()
    tc = tenant_config or {}
    tiered_enabled = bool(tc.get("tiered_autonomy_enabled", settings.tiered_autonomy_enabled))
    auto_limit = float(tc.get("auto_resolve_limit_inr", settings.auto_refund_limit_inr))
    high_risk_limit = float(
        tc.get("refund_approval_limit_inr", settings.refund_high_risk_threshold_inr)
    )
    facts = context_facts or {}
    tool = action.tool

    if tool == "reconcile_order_status":
        if tiered_enabled and not facts.get("risk_flag"):
            return PolicyEvaluation(
                tool=tool,
                risk_tier="low",
                requires_hitl=False,
                requires_role="agent",
                auto_allowed=True,
                policy_reason=(
                    "Low-risk status reconciliation is completed automatically "
                    "without waiting for a manager."
                ),
            )
        return PolicyEvaluation(
            tool=tool,
            risk_tier="medium",
            requires_hitl=True,
            requires_role="approver",
            policy_reason=(
                "Order is flagged or auto-resolve is disabled, so a manager must "
                "review this status update."
            ),
        )

    if tool == "approve_refund":
        raw_amount = action.args.get("amount_inr", 0)
        try:
            amount_inr = float(raw_amount)
        except (TypeError, ValueError) as exc:
            raise PolicyDeniedError(
                f"Invalid refund amount: {raw_amount!r}",
                details={"tool": tool, "amount_inr": raw_amount},
            ) from exc

        if amount_inr <= 0:
            raise PolicyDeniedError(
                "Refund amount must be greater than ₹0.",
                details={"tool": tool, "amount_inr": amount_inr},
            )

        # P8: bind refund eligibility and cap to authoritative order state when provided.
        order_status = str(facts.get("order_status") or "").lower()
        if order_status in _NON_REFUNDABLE_STATUSES:
            raise PolicyDeniedError(
                f"Order cannot be refunded in status '{order_status}'.",
                details={"tool": tool, "order_status": order_status},
            )
        raw_order_amount = facts.get("order_amount_inr", facts.get("amount_inr"))
        if raw_order_amount is not None:
            try:
                order_amount = float(raw_order_amount)
            except (TypeError, ValueError):
                order_amount = 0.0
            if order_amount > 0 and amount_inr > order_amount:
                raise PolicyDeniedError(
                    f"Refund amount ₹{amount_inr:,.2f} exceeds authoritative order total "
                    f"₹{order_amount:,.2f}.",
                    details={
                        "tool": tool,
                        "amount_inr": amount_inr,
                        "order_amount_inr": order_amount,
                    },
                )

        risk_flag = bool(facts.get("risk_flag", False))
        kyc_status = str(facts.get("kyc_status") or "").lower()
        can_auto_refund = (
            tiered_enabled
            and not risk_flag
            and kyc_status == "verified"
            and amount_inr <= auto_limit
        )

        if can_auto_refund:
            return PolicyEvaluation(
                tool=tool,
                risk_tier="low",
                requires_hitl=False,
                requires_role="agent",
                auto_allowed=True,
                policy_reason=(
                    f"Verified low-risk refund up to ₹{auto_limit:,.0f} "
                    "was resolved automatically."
                ),
            )

        if amount_inr > high_risk_limit or risk_flag:
            return PolicyEvaluation(
                tool=tool,
                risk_tier="high",
                requires_hitl=True,
                requires_role="approver",
                policy_reason=(
                    f"Refunds above ₹{high_risk_limit:,.0f} "
                    "(or flagged orders) need a manager to approve before any money is sent."
                ),
            )
        return PolicyEvaluation(
            tool=tool,
            risk_tier="medium",
            requires_hitl=True,
            requires_role="approver",
            policy_reason=(
                f"Refunds between the auto-limit (₹{auto_limit:,.0f}) and "
                f"₹{high_risk_limit:,.0f} need a quick manager confirmation "
                "before any money is sent."
            ),
        )

    if tool == "update_bank_upi":
        return PolicyEvaluation(
            tool=tool,
            risk_tier="high",
            requires_hitl=True,
            requires_role="approver",
            policy_reason=(
                "To protect your account, changing a payout UPI or bank destination "
                "needs manager verification before it takes effect."
            ),
        )

    if tool == "flag_fraud":
        return PolicyEvaluation(
            tool=tool,
            risk_tier="high",
            requires_hitl=True,
            requires_role="approver",
            policy_reason=(
                "Pausing payouts for a potential security issue needs manager review "
                "before taking effect."
            ),
        )

    if tool == "process_erasure_request":
        return PolicyEvaluation(
            tool=tool,
            risk_tier="high",
            requires_hitl=True,
            requires_role="approver",
            policy_reason=(
                "Account and data deletion requests need privacy team review to verify "
                "identity and keep legally required GST, tax, and invoice records."
            ),
        )

    raise PolicyDeniedError(f"Unknown write tool: {tool}", details={"tool": tool})


def build_pending_action(action: ProposedAction, evaluation: PolicyEvaluation) -> PendingAction:
    return PendingAction(
        action_id=f"act_{uuid.uuid4().hex[:12]}",
        tool=action.tool,
        args=action.args,
        risk_tier=evaluation.risk_tier,
        requires_role=evaluation.requires_role,
        requires_hitl=evaluation.requires_hitl,
        policy_reason=evaluation.policy_reason,
        rationale=action.rationale,
    )


def assert_can_decide(role: str, decision: str, pending_action: PendingAction) -> None:
    """Enforce RBAC for resuming HITL interrupts."""
    if decision == "approve" and role != pending_action.requires_role:
        raise PolicyDeniedError(
            f"Role '{role}' is not permitted to approve '{pending_action.tool}'. "
            f"Required role: '{pending_action.requires_role}'.",
            details={
                "tool": pending_action.tool,
                "risk_tier": pending_action.risk_tier,
                "role": role,
                "required_role": pending_action.requires_role,
            },
        )
    if decision == "reject" and role not in {"agent", "approver"}:
        raise PolicyDeniedError(
            f"Role '{role}' is not permitted to reject actions.",
            details={"role": role},
        )


def _canonical_args(args: dict[str, Any]) -> str:
    return json.dumps(args, sort_keys=True, separators=(",", ":"), default=str)


def _b64url_encode(value: str) -> str:
    return base64.urlsafe_b64encode(value.encode("utf-8")).rstrip(b"=").decode("ascii")


def _b64url_decode(encoded: str) -> str:
    padding = "=" * (-len(encoded) % 4)
    return base64.urlsafe_b64decode(f"{encoded}{padding}".encode("ascii")).decode("utf-8")


def mint_approval_token(
    *,
    tenant_id: str,
    tool: str,
    args: dict[str, Any],
    approved_by: str,
    role: str,
    ttl_seconds: int = 120,
) -> str:
    """Mint an HMAC-signed short-lived token authorizing a single write tool invocation.

    `auto_low_risk` is strictly forbidden for `update_bank_upi`, `flag_fraud`,
    `process_erasure_request`, and `approve_refund` above `auto_refund_limit_inr`.
    """
    if tool not in WRITE_TOOLS:
        raise PolicyDeniedError(f"Tool '{tool}' is not a governed write tool.")

    if role == "auto_low_risk":
        tiered_enabled, auto_limit = _effective_auto_limits(tenant_id)
        if not tiered_enabled:
            raise PolicyDeniedError("Tiered autonomy is disabled; auto token denied.")
        if tool in ALWAYS_SIGNOFF_TOOLS:
            raise PolicyDeniedError(
                f"Auto-execution forbidden for high-risk tool '{tool}'; approver required."
            )
        if tool == "approve_refund":
            amt = float(args.get("amount_inr", 0))
            if amt <= 0 or amt > auto_limit:
                raise PolicyDeniedError(
                    f"Auto-refund token denied for ₹{amt:,.2f} "
                    f"(limit ₹{auto_limit:,.2f})."
                )
    elif role != "approver":
        raise PolicyDeniedError(
            f"Cannot mint approval token for role '{role}'; approver role required."
        )

    exp = int(time.time()) + ttl_seconds
    jti = secrets.token_hex(8)
    secret = get_settings().policy_token_secret.encode("utf-8")
    payload = f"{tenant_id}|{tool}|{_canonical_args(args)}|{approved_by}|{role}|{jti}|{exp}"
    sig = hmac.new(secret, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"pol.{exp}.{role}.{jti}.{_b64url_encode(approved_by)}.{sig}"


def verify_approval_token(
    token: str | None,
    *,
    tenant_id: str,
    tool: str,
    args: dict[str, Any],
    consume: bool = True,
) -> tuple[bool, str]:
    """Verify HMAC-signed single-use approval token bound to tenant_id, tool, and args."""
    if not token:
        raise PolicyDeniedError(
            f"Direct execution of write tool '{tool}' denied: missing HITL policy approval token.",
            details={"tool": tool, "reason": "missing_approval_token"},
        )
    parts = token.split(".")
    if len(parts) != 6 or parts[0] != "pol":
        raise PolicyDeniedError(
            "Invalid policy approval token format.",
            details={"tool": tool, "reason": "invalid_token_format"},
        )
    _, exp_raw, role, jti, approved_by_enc, provided_sig = parts
    try:
        approved_by = _b64url_decode(approved_by_enc)
    except Exception as exc:
        raise PolicyDeniedError(
            "Malformed approval token actor encoding.",
            details={"tool": tool, "reason": "invalid_actor_encoding"},
        ) from exc
    try:
        exp = int(exp_raw)
    except ValueError as exc:
        raise PolicyDeniedError("Malformed policy approval token expiry.") from exc

    if exp < int(time.time()):
        raise PolicyDeniedError("Policy approval token has expired.")

    if role not in AUTO_ALLOWED_ROLES:
        raise PolicyDeniedError(
            f"Approval token role '{role}' cannot authorize '{tool}'. Approver required."
        )
    if role == "auto_low_risk":
        _, auto_limit = _effective_auto_limits(tenant_id)
        if tool in ALWAYS_SIGNOFF_TOOLS:
            raise PolicyDeniedError(
                f"Auto token cannot authorize high-risk tool '{tool}'. Approver required."
            )
        if (
            tool == "approve_refund"
            and float(args.get("amount_inr", 0)) > auto_limit
        ):
            raise PolicyDeniedError(
                "Auto-refund token exceeds configured low-risk threshold."
            )

    secret = get_settings().policy_token_secret.encode("utf-8")
    payload = f"{tenant_id}|{tool}|{_canonical_args(args)}|{approved_by}|{role}|{jti}|{exp}"
    expected_sig = hmac.new(secret, payload.encode("utf-8"), hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected_sig, provided_sig):
        raise PolicyDeniedError(
            "Policy approval token signature mismatch or parameters altered.",
            details={"tool": tool, "reason": "signature_mismatch"},
        )
    if consume:
        _consume_jti(tenant_id, jti, exp)
    return True, approved_by
