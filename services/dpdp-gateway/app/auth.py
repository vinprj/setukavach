"""Supabase JWT authentication for dpdp-gateway (B2-1 / B2-2 / B2-4)."""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from typing import Any

import jwt
from fastapi import Header, HTTPException
from jwt import PyJWKClient

from app.config import get_settings


@dataclass(frozen=True, slots=True)
class GatewayPrincipal:
    tenant_id: str
    user_id: str


@lru_cache(maxsize=4)
def _get_jwk_client(jwks_url: str) -> PyJWKClient:
    return PyJWKClient(jwks_url, cache_keys=True, lifespan=300)


def _verify_supabase_jwt(token: str) -> dict[str, Any]:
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
        signing_key = _get_jwk_client(jwks_url).get_signing_key_from_jwt(token)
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


def resolve_principal(
    authorization: str | None = Header(default=None, alias="Authorization"),
    x_tenant_id: str | None = Header(default=None, alias="X-Tenant-Id"),
) -> GatewayPrincipal:
    """Resolve authenticated tenant/user identity according to AUTH_MODE."""
    settings = get_settings()
    if settings.auth_mode == "dev_header":
        return GatewayPrincipal(
            tenant_id=(x_tenant_id or "").strip() or settings.default_tenant_id,
            user_id="dev-caller",
        )

    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=401,
            detail="Missing Authorization: Bearer <token> header.",
        )
    raw_token = authorization.split(" ", 1)[1].strip()
    if not raw_token:
        raise HTTPException(status_code=401, detail="Empty Bearer token.")

    claims = _verify_supabase_jwt(raw_token)
    user_id = str(claims.get("sub") or "").strip()
    if not user_id:
        raise HTTPException(status_code=401, detail="Token is missing subject (sub).")

    # Derive tenant_id from signed JWT app_metadata/user_metadata claim; never trust raw header alone.
    app_meta = claims.get("app_metadata") or {}
    claim_tenant = str(app_meta.get("tenant_id") or claims.get("tenant_id") or "").strip()
    if not claim_tenant:
        raise HTTPException(
            status_code=403,
            detail="Authenticated token is missing a server-issued tenant_id claim.",
        )
    if x_tenant_id and x_tenant_id.strip() != claim_tenant:
        raise HTTPException(
            status_code=403,
            detail="X-Tenant-Id header does not match authenticated tenant.",
        )
    return GatewayPrincipal(tenant_id=claim_tenant, user_id=user_id)
