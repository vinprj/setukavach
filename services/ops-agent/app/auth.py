"""Supabase JWT authentication, org membership lookup, and MCP ContextVar helpers (B2-1 / B2-3)."""

from __future__ import annotations

import uuid
from contextvars import ContextVar, Token
from functools import lru_cache
from typing import Any

import jwt
from fastapi import Header, HTTPException
from jwt import PyJWKClient

from app.config import get_settings
from app.db import get_store
from app.schemas import RequestContext

# Request-scoped identity ContextVars used by authenticated MCP tools (no caller tenant_id args).
_ctx_tenant_id: ContextVar[str | None] = ContextVar("ops_auth_tenant_id", default=None)
_ctx_user_id: ContextVar[str | None] = ContextVar("ops_auth_user_id", default=None)
_ctx_user_role: ContextVar[str | None] = ContextVar("ops_auth_user_role", default=None)


def bind_auth_context(
    tenant_id: str, user_id: str, role: str
) -> tuple[Token[str | None], Token[str | None], Token[str | None]]:
    return (
        _ctx_tenant_id.set(tenant_id),
        _ctx_user_id.set(user_id),
        _ctx_user_role.set(role),
    )


def reset_auth_context(
    tokens: tuple[Token[str | None], Token[str | None], Token[str | None]],
) -> None:
    t_tok, u_tok, r_tok = tokens
    _ctx_tenant_id.reset(t_tok)
    _ctx_user_id.reset(u_tok)
    _ctx_user_role.reset(r_tok)


def current_tenant_id() -> str:
    tid = _ctx_tenant_id.get()
    if not tid:
        raise PermissionError("Unauthenticated MCP invocation: missing tenant context.")
    return tid


def current_user_id() -> str:
    return _ctx_user_id.get() or "unknown"


def current_user_role() -> str:
    return _ctx_user_role.get() or "agent"


@lru_cache(maxsize=4)
def _get_jwk_client(jwks_url: str) -> PyJWKClient:
    return PyJWKClient(jwks_url, cache_keys=True, lifespan=300)


def verify_supabase_jwt(token: str) -> dict[str, Any]:
    """Verify a Supabase-issued Bearer JWT (ES256/RS256) against the project JWKS endpoint."""
    settings = get_settings()
    if not settings.supabase_url:
        raise HTTPException(
            status_code=500,
            detail="SUPABASE_URL must be configured when AUTH_MODE=supabase.",
        )
    jwks_url = settings.supabase_jwks_url or (
        f"{settings.supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json"
    )
    issuer = f"{settings.supabase_url.rstrip('/')}/auth/v1"
    try:
        jwk_client = _get_jwk_client(jwks_url)
        signing_key = jwk_client.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256", "ES256"],
            audience="authenticated",
            issuer=issuer,
            options={"require": ["exp", "sub", "iss", "aud"]},
        )
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=401,
            detail=f"Invalid or expired authentication token: {exc}",
        ) from exc
    return claims


def authenticate_headers(
    *,
    authorization: str | None = None,
    x_tenant_id: str | None = None,
    x_user_id: str | None = None,
    x_user_role: str | None = None,
    x_request_id: str | None = None,
) -> RequestContext:
    """Resolve a verified RequestContext according to AUTH_MODE."""
    settings = get_settings()
    request_id = (x_request_id or "").strip() or f"req_{uuid.uuid4().hex[:12]}"

    if settings.auth_mode == "dev_header":
        role = (x_user_role or "agent").strip().lower()
        if role not in {"agent", "approver"}:
            raise HTTPException(
                status_code=400,
                detail=f"Invalid X-User-Role '{role}'. Must be 'agent' or 'approver'.",
            )
        tenant_clean = (x_tenant_id or "").strip() or None
        return RequestContext(
            tenant_id=tenant_clean or settings.default_tenant_id,
            tenant_id_explicit=tenant_clean is not None,
            user_id=(x_user_id or "").strip() or f"demo-{role}",
            role=role,  # type: ignore[arg-type]
            request_id=request_id,
        )

    # Strict Supabase JWT + server-side membership lookup (B2-1).
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=401,
            detail="Missing Authorization: Bearer <token> header.",
        )
    raw_token = authorization.split(" ", 1)[1].strip()
    if not raw_token:
        raise HTTPException(status_code=401, detail="Empty Bearer token.")

    claims = verify_supabase_jwt(raw_token)
    user_id = str(claims.get("sub") or "").strip()
    if not user_id:
        raise HTTPException(status_code=401, detail="Token is missing subject (sub).")

    requested_tenant = (x_tenant_id or "").strip() or None
    membership = get_store().get_user_membership(user_id=user_id, tenant_id=requested_tenant)
    if membership is None:
        raise HTTPException(
            status_code=403,
            detail="Authenticated user does not belong to the requested organization.",
        )
    role = str(membership.get("role") or "agent").strip().lower()
    if role not in {"agent", "approver"}:
        raise HTTPException(
            status_code=403,
            detail=f"Unsupported membership role '{role}'.",
        )
    tenant_id = str(membership["tenant_id"])
    return RequestContext(
        tenant_id=tenant_id,
        tenant_id_explicit=True,
        user_id=user_id,
        role=role,  # type: ignore[arg-type]
        request_id=request_id,
    )


def get_request_context(
    authorization: str | None = Header(default=None, alias="Authorization"),
    x_tenant_id: str | None = Header(default=None, alias="X-Tenant-Id"),
    x_user_id: str | None = Header(default=None, alias="X-User-Id"),
    x_user_role: str | None = Header(default=None, alias="X-User-Role"),
    x_request_id: str | None = Header(default=None, alias="X-Request-Id"),
) -> RequestContext:
    """FastAPI dependency returning a verified RequestContext."""
    return authenticate_headers(
        authorization=authorization,
        x_tenant_id=x_tenant_id,
        x_user_id=x_user_id,
        x_user_role=x_user_role,
        x_request_id=x_request_id,
    )
