"""DPDP erasure request escalation tool (creates retention-aware review tickets)."""

from __future__ import annotations

from typing import Any

from app.db import get_store
from app.gateway_client import get_gateway_client

STATUTORY_RETENTION_NOTE = (
    "Statutory retention review required: GST, tax, invoicing, and accounting records "
    "must be retained where required by Indian law even when non-essential personal data is erased."
)


async def create_erasure_request(
    *,
    tenant_id: str,
    body: str,
    order_id: str | None = None,
    customer_id: str | None = None,
    requested_by: str = "chat-user",
    request_id: str | None = None,
) -> dict[str, Any]:
    """Redact incoming text via dpdp-gateway and open a DPDP erasure review ticket."""
    gateway = get_gateway_client()
    redacted = await gateway.redact(
        body,
        tenant_id=tenant_id,
        request_id=request_id,
        store_vault=False,
    )

    subject_suffix = f" (Order {order_id})" if order_id else ""
    subject = f"Data Deletion Request — Retention Review{subject_suffix}"
    ticket_body = (
        f"Source: Privacy Chat ({requested_by})\n"
        f"Redacted request: {redacted.redacted_text}\n\n"
        f"Compliance note: {STATUTORY_RETENTION_NOTE}\n"
        "Next step: Verify caller identity before erasing eligible data or sharing invoices."
    )

    ticket = get_store().create_ticket(
        tenant_id=tenant_id,
        subject=subject,
        body=ticket_body,
        channel="dpdp_chat",
        order_id=order_id,
        customer_id=customer_id,
        status="open",
        tags=["dpdp-erasure", "statutory-retention-review"],
    )

    return {
        "ticket": ticket,
        "retention_note": STATUTORY_RETENTION_NOTE,
        "redacted_count": len(redacted.entities),
    }
