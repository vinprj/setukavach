from __future__ import annotations

import os
import secrets
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

load_dotenv()

DEFAULT_ORG_A_ID = "11111111-1111-1111-1111-111111111111"
DEFAULT_ORG_B_ID = "22222222-2222-2222-2222-222222222222"


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _parse_origins(value: str | None) -> list[str]:
    if not value or not value.strip():
        return ["http://localhost:3000", "http://127.0.0.1:3000"]
    origins = [item.strip() for item in value.split(",") if item.strip()]
    return origins or ["http://localhost:3000", "http://127.0.0.1:3000"]


def _parse_hosts(value: str | None) -> list[str]:
    if not value or not value.strip():
        return ["ops-agent:8002", "127.0.0.1:8002", "localhost:8002", "testserver"]
    return [item.strip() for item in value.split(",") if item.strip()]


def _resolve_auth_mode(env: str) -> str:
    raw = os.getenv("AUTH_MODE", "").strip().lower()
    if raw:
        if raw not in {"supabase", "dev_header"}:
            raise ValueError(f"Unsupported AUTH_MODE: {raw!r}. Expected 'supabase' or 'dev_header'.")
        if raw == "dev_header" and env.strip().lower() == "prod":
            raise ValueError("AUTH_MODE=dev_header is forbidden when OPS_AGENT_ENV=prod.")
        return raw
    return "dev_header" if env.strip().lower() in {"dev", "test"} else "supabase"


def _resolve_policy_secret(env: str) -> str:
    raw = os.getenv("POLICY_TOKEN_SECRET", "").strip()
    if raw:
        return raw
    if env.strip().lower() == "prod":
        raise ValueError("POLICY_TOKEN_SECRET is required when OPS_AGENT_ENV=prod.")
    return secrets.token_hex(32)


def _default_eval_report_path() -> Path:
    # services/ops-agent/app/config.py -> repo root is 3 levels up
    return Path(__file__).resolve().parents[3] / "evals" / "reports" / "latest.json"


@dataclass(slots=True)
class Settings:
    env: str = field(default_factory=lambda: os.getenv("OPS_AGENT_ENV", "dev").strip().lower())
    auth_mode: str = field(default_factory=lambda: _resolve_auth_mode(os.getenv("OPS_AGENT_ENV", "dev")))
    dpdp_gateway_url: str = field(
        default_factory=lambda: os.getenv("DPDP_GATEWAY_URL", "http://localhost:8001").rstrip("/")
    )
    gateway_timeout_seconds: float = field(
        default_factory=lambda: float(os.getenv("GATEWAY_TIMEOUT_SECONDS", "20"))
    )
    agent_inline_mock: bool = field(
        default_factory=lambda: _parse_bool(os.getenv("AGENT_INLINE_MOCK"), default=False)
    )
    llm_model: str | None = field(default_factory=lambda: os.getenv("OPS_AGENT_MODEL") or None)
    supabase_db_url: str | None = field(
        default_factory=lambda: os.getenv("SUPABASE_DB_URL") or None
    )
    supabase_url: str | None = field(default_factory=lambda: os.getenv("SUPABASE_URL") or None)
    supabase_jwks_url: str | None = field(
        default_factory=lambda: os.getenv("SUPABASE_JWKS_URL") or None
    )
    policy_token_secret: str = field(
        default_factory=lambda: _resolve_policy_secret(os.getenv("OPS_AGENT_ENV", "dev"))
    )
    allowed_origins: list[str] = field(
        default_factory=lambda: _parse_origins(os.getenv("ALLOWED_ORIGINS"))
    )
    mcp_allowed_hosts: list[str] = field(
        default_factory=lambda: _parse_hosts(os.getenv("MCP_ALLOWED_HOSTS"))
    )
    eval_report_path: Path = field(
        default_factory=lambda: (
            Path(os.getenv("EVAL_REPORT_PATH"))
            if os.getenv("EVAL_REPORT_PATH")
            else _default_eval_report_path()
        )
    )
    default_tenant_id: str = DEFAULT_ORG_A_ID
    refund_high_risk_threshold_inr: float = field(
        default_factory=lambda: float(os.getenv("REFUND_HIGH_RISK_THRESHOLD_INR", "2000"))
    )
    tiered_autonomy_enabled: bool = field(
        default_factory=lambda: _parse_bool(os.getenv("TIERED_AUTONOMY_ENABLED"), default=True)
    )
    auto_refund_limit_inr: float = field(
        default_factory=lambda: float(os.getenv("AUTO_REFUND_LIMIT_INR", "500"))
    )
    thread_state_ttl_seconds: int = field(
        default_factory=lambda: max(60, int(os.getenv("THREAD_STATE_TTL_SECONDS", "86400")))
    )
    internal_vault_secret: str | None = field(
        default_factory=lambda: os.getenv("INTERNAL_VAULT_SECRET", "").strip() or None
    )
    max_tool_context_chars: int = 12000


_settings: Settings | None = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings


def reload_settings() -> Settings:
    global _settings
    _settings = Settings()
    return _settings
