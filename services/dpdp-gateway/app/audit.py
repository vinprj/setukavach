"""Audit log ring buffer (with optional Redis list persistence).

Stores metadata (counts, flags, timings, actions) and, only when explicitly
opted in via AUDIT_STORE_REDACTED_PROMPTS, a truncated already-redacted prompt preview.
NEVER stores raw detected PII, API keys, or responses.
"""

from __future__ import annotations

import json
import logging
import re
import uuid
from collections import deque
from datetime import UTC, datetime
from typing import Any

from redis.asyncio import Redis

from app.schemas import AuditAction, AuditEvent

logger = logging.getLogger(__name__)
_AUDIT_REDIS_KEY = "dpdp:audit:events"
_VAULT_TOKEN_RE = re.compile(r"\[PII_[A-Z_]+_[a-fA-F0-9]+\]")


def _persist_audit_postgres(dsn: str, event: AuditEvent) -> bool:
    """Persist metadata-only audit event to Postgres when psycopg is installed."""
    try:
        import psycopg  # type: ignore[import-not-found]
    except ImportError:
        logger.debug("AUDIT_DATABASE_URL set but psycopg is not installed; skipping PG audit write.")
        return False
    try:
        with psycopg.connect(dsn, connect_timeout=3) as conn, conn.cursor() as cur:
            cur.execute(
                "INSERT INTO audit_events "
                "(id, ts, tenant_id, request_id, endpoint, entity_counts, "
                "injection_blocked, risk_score, provider, latency_ms, action) "
                "VALUES (%s, %s, %s, %s, %s, %s::jsonb, %s, %s, %s, %s, %s) "
                "ON CONFLICT (id) DO NOTHING",
                (
                    event.id,
                    event.ts,
                    event.tenant_id,
                    event.request_id,
                    event.endpoint,
                    json.dumps(event.entity_counts),
                    event.injection_blocked,
                    event.risk_score,
                    event.provider,
                    event.latency_ms,
                    event.action,
                ),
            )
            conn.commit()
        return True
    except Exception as exc:
        logger.warning("Postgres audit write failed (falling back to Redis/memory): %s", exc)
        return False


class AuditStore:
    def __init__(
        self,
        max_events: int = 500,
        redis_client: Redis[Any] | None = None,
        *,
        store_redacted_prompts: bool = False,
        max_prompt_chars: int = 500,
        postgres_dsn: str | None = None,
    ) -> None:
        self.max_events = max_events
        self._buffer: deque[AuditEvent] = deque(maxlen=max_events)
        self._redis = redis_client
        self.store_redacted_prompts = store_redacted_prompts
        self.max_prompt_chars = max(64, max_prompt_chars)
        self.postgres_dsn = (postgres_dsn or "").strip() or None

    def _sanitize_preview(self, text: str | None) -> str | None:
        if not self.store_redacted_prompts or not text:
            return None
        # B2-4: strip vault token identifiers before persisting any dev preview.
        stripped = _VAULT_TOKEN_RE.sub("[REDACTED]", text)
        cleaned = " ".join(stripped.strip().split())
        if not cleaned:
            return None
        if len(cleaned) <= self.max_prompt_chars:
            return cleaned
        return cleaned[: self.max_prompt_chars - 1].rstrip() + "…"

    def record_sync(
        self,
        *,
        tenant_id: str,
        request_id: str,
        endpoint: str,
        entity_counts: dict[str, int],
        injection_blocked: bool,
        risk_score: float,
        provider: str,
        latency_ms: float,
        action: AuditAction,
        redacted_prompt: str | None = None,
        redacted_response: str | None = None,
        matched_rules: list[str] | None = None,
    ) -> AuditEvent:
        """Create and append an AuditEvent to the ring buffer."""
        event = AuditEvent(
            id=f"aud_{uuid.uuid4().hex[:12]}",
            ts=datetime.now(UTC).isoformat(),
            tenant_id=tenant_id,
            request_id=request_id,
            endpoint=endpoint,
            entity_counts={k: int(v) for k, v in entity_counts.items() if int(v) > 0},
            injection_blocked=bool(injection_blocked),
            risk_score=round(float(risk_score), 3),
            provider=provider,
            latency_ms=round(float(latency_ms), 3),
            action=action,
            redacted_prompt=self._sanitize_preview(redacted_prompt),
            redacted_response=self._sanitize_preview(redacted_response),
            matched_rules=list(matched_rules) if matched_rules else [],
        )
        self._buffer.appendleft(event)
        return event

    async def record(
        self,
        *,
        tenant_id: str,
        request_id: str,
        endpoint: str,
        entity_counts: dict[str, int],
        injection_blocked: bool,
        risk_score: float,
        provider: str,
        latency_ms: float,
        action: AuditAction,
        redacted_prompt: str | None = None,
        redacted_response: str | None = None,
        matched_rules: list[str] | None = None,
    ) -> AuditEvent:
        event = self.record_sync(
            tenant_id=tenant_id,
            request_id=request_id,
            endpoint=endpoint,
            entity_counts=entity_counts,
            injection_blocked=injection_blocked,
            risk_score=risk_score,
            provider=provider,
            latency_ms=latency_ms,
            action=action,
            redacted_prompt=redacted_prompt,
            redacted_response=redacted_response,
            matched_rules=matched_rules,
        )
        if self._redis is not None:
            try:
                pipe = self._redis.pipeline()
                pipe.lpush(_AUDIT_REDIS_KEY, event.model_dump_json())
                pipe.ltrim(_AUDIT_REDIS_KEY, 0, self.max_events - 1)
                await pipe.execute()
            except Exception:
                # Audit persistence must never fail the request path if Redis blips.
                pass
        if self.postgres_dsn:
            import asyncio

            await asyncio.to_thread(_persist_audit_postgres, self.postgres_dsn, event)
        return event

    async def list_events(self, *, tenant_id: str | None = None, limit: int = 50) -> list[AuditEvent]:
        capped = max(1, min(limit, self.max_events))
        events: list[AuditEvent] = []

        if self._redis is not None:
            try:
                raw_items = await self._redis.lrange(_AUDIT_REDIS_KEY, 0, self.max_events - 1)
                for raw in raw_items:
                    text = raw.decode("utf-8") if isinstance(raw, bytes) else str(raw)
                    ev = AuditEvent.model_validate(json.loads(text))
                    if tenant_id is None or ev.tenant_id == tenant_id:
                        events.append(ev)
                    if len(events) >= capped:
                        return events
                if events:
                    return events
            except Exception:
                events = []

        for ev in self._buffer:
            if tenant_id is None or ev.tenant_id == tenant_id:
                events.append(ev)
            if len(events) >= capped:
                break
        return events
