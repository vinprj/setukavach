from __future__ import annotations

from typing import Any

from app.db import get_store
from app.policy import PolicyDeniedError, verify_approval_token


def approve_refund(
    tenant_id: str,
    order_id: str,
    amount_inr: float,
    reason: str,
    *,
    approval_token: str | None = None,
) -> dict[str, Any]:
    """Execute a refund approval after verifying HMAC-signed HITL policy approval token."""
    args = {
        "order_id": order_id,
        "amount_inr": round(float(amount_inr), 2),
        "reason": reason,
    }
    _, approved_by = verify_approval_token(
        approval_token,
        tenant_id=tenant_id,
        tool="approve_refund",
        args=args,
    )
    store = get_store()
    order = store.get_order(tenant_id, order_id)
    if order is None:
        raise PolicyDeniedError(
            f"Tenant isolation check failed: order '{order_id}' "
            f"not accessible to tenant '{tenant_id}'.",
            details={"tenant_id": tenant_id, "order_id": order_id},
        )
    # P8: authoritative order status & amount check before mutating DB.
    order_status = str(order.get("status") or "").lower()
    if order_status in {"refunded", "refund_approved", "held", "frozen_fraud", "cancelled"}:
        raise PolicyDeniedError(
            f"Order '{order_id}' cannot be refunded in status '{order_status}'.",
            details={"tenant_id": tenant_id, "order_id": order_id, "order_status": order_status},
        )
    order_total = float(order.get("amount_inr") or 0)
    if order_total > 0 and args["amount_inr"] > order_total:
        raise PolicyDeniedError(
            f"Refund amount ₹{args['amount_inr']:,.2f} exceeds authoritative order total "
            f"₹{order_total:,.2f}.",
            details={
                "tenant_id": tenant_id,
                "order_id": order_id,
                "amount_inr": args["amount_inr"],
                "order_amount_inr": order_total,
            },
        )
    try:
        result = store.create_refund(
            tenant_id=tenant_id,
            order_id=order_id,
            amount_inr=args["amount_inr"],
            reason=reason,
            approved_by=approved_by,
        )
    except ValueError as exc:
        raise PolicyDeniedError(
            str(exc),
            details={"tenant_id": tenant_id, "order_id": order_id, "reason": "refund_conflict"},
        ) from exc
    store.record_audit(
        {
            "tenant_id": tenant_id,
            "endpoint": "tool:approve_refund",
            "entity_counts": {},
            "injection_blocked": False,
            "risk_score": 0.8 if args["amount_inr"] > 2000 else 0.5,
            "provider": "ops-agent",
            "latency_ms": 0.0,
            "action": "approved_refund",
        }
    )
    return result


def update_bank_upi(
    tenant_id: str,
    customer_id: str,
    new_upi_id: str,
    reason: str,
    *,
    approval_token: str | None = None,
    resolved_upi_id: str | None = None,
) -> dict[str, Any]:
    """Execute a customer payout UPI update after verifying HITL policy approval token.

    HMAC token is bound to `new_upi_id` (which may be an opaque `[PII_UPI_...]` token).
    When resolved strictly inside the trusted executor, `resolved_upi_id` carries the
    plaintext value for the DB write and is never echoed in the returned metadata.
    """
    args = {
        "customer_id": customer_id,
        "new_upi_id": new_upi_id,
        "reason": reason,
    }
    _, approved_by = verify_approval_token(
        approval_token,
        tenant_id=tenant_id,
        tool="update_bank_upi",
        args=args,
    )
    store = get_store()
    customer = store.get_customer(tenant_id, customer_id)
    if customer is None:
        raise PolicyDeniedError(
            f"Tenant isolation check failed: customer '{customer_id}' "
            f"not accessible to tenant '{tenant_id}'.",
            details={"tenant_id": tenant_id, "customer_id": customer_id},
        )
    target_upi = resolved_upi_id or new_upi_id
    if target_upi.startswith("[PII_UPI_"):
        raise PolicyDeniedError(
            "Cannot write unresolved vault token to customer UPI; vault resolution required.",
            details={"tool": "update_bank_upi", "reason": "unresolved_vault_token"},
        )
    result = store.update_customer_upi(
        tenant_id=tenant_id,
        customer_id=customer_id,
        new_upi_id=target_upi,
        reason=reason,
        approved_by=approved_by,
    )
    store.record_audit(
        {
            "tenant_id": tenant_id,
            "endpoint": "tool:update_bank_upi",
            "entity_counts": {"UPI": 1},
            "injection_blocked": False,
            "risk_score": 0.9,
            "provider": "ops-agent",
            "latency_ms": 0.0,
            "action": "updated_upi",
        }
    )
    # Strip any raw UPI from the returned execution metadata (Zero-PII proxy invariant).
    if isinstance(result, dict):
        safe = dict(result)
        for key in ("new_upi_id", "old_upi_id", "upi_id"):
            if key in safe and safe[key]:
                val = str(safe[key])
                if "@" in val:
                    local, handle = val.split("@", 1)
                    safe[key] = f"{local[:2] if len(local) >= 2 else '*'}***@{handle}"
        return safe
    return result


def flag_fraud(
    tenant_id: str,
    order_id: str,
    customer_id: str,
    reason: str,
    *,
    approval_token: str | None = None,
) -> dict[str, Any]:
    """Freeze payout and flag order/customer for fraud after HITL policy approval token check."""
    args = {
        "order_id": order_id,
        "customer_id": customer_id,
        "reason": reason,
    }
    _, approved_by = verify_approval_token(
        approval_token,
        tenant_id=tenant_id,
        tool="flag_fraud",
        args=args,
    )
    store = get_store()
    order = store.get_order(tenant_id, order_id)
    customer = store.get_customer(tenant_id, customer_id)
    if order is None or customer is None:
        raise PolicyDeniedError(
            "Tenant isolation check failed: order or customer not accessible to tenant.",
            details={"tenant_id": tenant_id, "order_id": order_id, "customer_id": customer_id},
        )
    result = store.flag_order_fraud(
        tenant_id=tenant_id,
        order_id=order_id,
        customer_id=customer_id,
        reason=reason,
        approved_by=approved_by,
    )
    store.record_audit(
        {
            "tenant_id": tenant_id,
            "endpoint": "tool:flag_fraud",
            "entity_counts": {},
            "injection_blocked": False,
            "risk_score": 0.95,
            "provider": "ops-agent",
            "latency_ms": 0.0,
            "action": "flagged_fraud",
        }
    )
    return result


def process_erasure_request(
    tenant_id: str,
    ticket_id: str,
    reason: str,
    *,
    approval_token: str | None = None,
) -> dict[str, Any]:
    """Approve a DPDP erasure request with statutory GST/tax retention hold."""
    args = {
        "ticket_id": ticket_id,
        "reason": reason,
    }
    _, approved_by = verify_approval_token(
        approval_token,
        tenant_id=tenant_id,
        tool="process_erasure_request",
        args=args,
    )
    store = get_store()
    ticket = store.get_ticket(tenant_id, ticket_id)
    if ticket is None:
        raise PolicyDeniedError(
            f"Tenant isolation check failed: ticket '{ticket_id}' "
            f"not accessible to tenant '{tenant_id}'.",
            details={"tenant_id": tenant_id, "ticket_id": ticket_id},
        )
    updated = store.update_ticket_status(
        tenant_id=tenant_id,
        ticket_id=ticket_id,
        status="erasure_approved_retention_hold",
    )
    store.record_audit(
        {
            "tenant_id": tenant_id,
            "endpoint": "tool:process_erasure_request",
            "entity_counts": {},
            "injection_blocked": False,
            "risk_score": 0.9,
            "provider": "ops-agent",
            "latency_ms": 0.0,
            "action": "hitl_approved",
        }
    )
    return {
        "ticket_id": updated["id"],
        "tenant_id": tenant_id,
        "status": updated["status"],
        "retention_hold": "GST, tax, invoicing, and accounting records retained per law.",
        "approved_by": approved_by,
        "reason": reason,
    }


def reconcile_order_status(
    tenant_id: str,
    order_id: str,
    reason: str,
    *,
    approval_token: str | None = None,
) -> dict[str, Any]:
    """Low-risk read-mostly order/payout reconciliation eligible for tiered auto-resolve."""
    args = {"order_id": order_id, "reason": reason}
    _, approved_by = verify_approval_token(
        approval_token,
        tenant_id=tenant_id,
        tool="reconcile_order_status",
        args=args,
    )
    store = get_store()
    order = store.get_order(tenant_id, order_id)
    if order is None:
        raise PolicyDeniedError(
            f"Tenant isolation check failed: order '{order_id}' not accessible to tenant.",
            details={"tenant_id": tenant_id, "order_id": order_id},
        )
    store.record_audit(
        {
            "tenant_id": tenant_id,
            "endpoint": "tool:reconcile_order_status",
            "entity_counts": {},
            "injection_blocked": False,
            "risk_score": 0.0,
            "provider": "ops-agent",
            "latency_ms": 0.0,
            "action": "forwarded",
        }
    )
    return {
        "order_id": order["id"],
        "tenant_id": tenant_id,
        "order_status": order.get("status"),
        "payout_status": order.get("payout_status"),
        "reconciled": True,
        "approved_by": approved_by,
        "reason": reason,
    }


WRITE_TOOL_DISPATCH = {
    "approve_refund": approve_refund,
    "update_bank_upi": update_bank_upi,
    "flag_fraud": flag_fraud,
    "process_erasure_request": process_erasure_request,
    "reconcile_order_status": reconcile_order_status,
}
