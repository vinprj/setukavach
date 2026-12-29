"""Environment-driven configuration for dpdp-gateway."""

from __future__ import annotations

import base64
import hashlib
import os
from dataclasses import dataclass, field
from functools import lru_cache
from typing import Literal

ProviderName = Literal["sarvam", "openrouter", "local", "mock"]

_VALID_PROVIDERS: set[str] = {"sarvam", "openrouter", "local", "mock"}
DEFAULT_TENANT_ID = "11111111-1111-1111-1111-111111111111"


def _parse_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _parse_origins(raw: str | None) -> list[str]:
    if not raw or not raw.strip():
        return ["http://localhost:3000", "http://127.0.0.1:3000"]
    return [origin.strip() for origin in raw.split(",") if origin.strip()]


def resolve_vault_key(raw_key: str | None, dpdp_env: str) -> bytes:
    """Decode base64 32-byte AES-256-GCM master key.

    Deterministic dev/test fallback is strictly restricted to DPDP_ENV in ('dev', 'test').
    """
    env_norm = dpdp_env.strip().lower()
    if raw_key and raw_key.strip():
        try:
            decoded = base64.b64decode(raw_key.strip(), validate=True)
        except Exception as exc:
            raise ValueError("VAULT_MASTER_KEY must be valid base64 encoding of 32 bytes") from exc
        if len(decoded) != 32:
            raise ValueError(
                f"VAULT_MASTER_KEY must decode to exactly 32 bytes (got {len(decoded)})"
            )
        return decoded

    if env_norm in {"dev", "test"}:
        # Deterministic key for local dev / automated tests only.
        return hashlib.sha256(b"setukavach-dpdp-dev-vault-key-do-not-use-in-prod").digest()

    raise ValueError("VAULT_MASTER_KEY is required when DPDP_ENV is not 'dev' or 'test'")


def _parse_hosts(raw: str | None) -> list[str]:
    if not raw or not raw.strip():
        return []
    return [host.strip() for host in raw.split(",") if host.strip()]


def _resolve_provider(
    raw: str | None,
    sarvam_key: str | None,
    openrouter_key: str | None,
    local_base_url: str | None = None,
) -> ProviderName:
    if raw and raw.strip():
        normalized = raw.strip().lower()
        if normalized in _VALID_PROVIDERS:
            return normalized  # type: ignore[return-value]
        raise ValueError(
            f"Unsupported LLM_PROVIDER: {raw!r}. Expected sarvam, openrouter, local, or mock."
        )
    if sarvam_key:
        return "sarvam"
    if openrouter_key:
        return "openrouter"
    if local_base_url:
        return "local"
    return "mock"


@dataclass(frozen=True)
class Settings:
    dpdp_env: str = "dev"
    auth_mode: str = "dev_header"
    supabase_url: str | None = None
    supabase_jwks_url: str | None = None
    llm_provider: ProviderName = "mock"
    sarvam_api_key: str | None = None
    sarvam_base_url: str = "https://api.sarvam.ai/v1"
    sarvam_default_model: str = "sarvam-105b"
    openrouter_api_key: str | None = None
    openrouter_base_url: str = "https://openrouter.ai/api/v1"
    openrouter_default_model: str = "openai/gpt-4o-mini"
    local_llm_base_url: str | None = None
    local_llm_api_key: str | None = None
    local_llm_default_model: str = ""
    allow_custom_llm_endpoints: bool = True
    custom_llm_allowed_hosts: list[str] = field(default_factory=list)
    redis_url: str = "redis://localhost:6379/0"
    vault_master_key: bytes = field(default_factory=lambda: resolve_vault_key(None, "dev"))
    vault_ttl_seconds: int = 300
    use_memory_vault: bool = False
    default_tenant_id: str = DEFAULT_TENANT_ID
    allowed_origins: list[str] = field(
        default_factory=lambda: ["http://localhost:3000", "http://127.0.0.1:3000"]
    )
    audit_max_events: int = 500
    audit_store_redacted_prompts: bool = False
    audit_prompt_preview_max_chars: int = 500
    injection_block_threshold: float = 0.7
    redact_personal_emails: bool = False
    email_allowlist_domains: list[str] = field(default_factory=list)
    audit_database_url: str | None = None
    ner_provider: str = "none"
    ner_spacy_model: str = "en_core_web_sm"
    internal_vault_secret: str | None = None
    ocr_max_file_bytes: int = 10 * 1024 * 1024
    ocr_poll_interval_seconds: float = 2.0
    ocr_max_poll_attempts: int = 60

    @classmethod
    def from_env(cls) -> Settings:
        dpdp_env = os.getenv("DPDP_ENV", "dev").strip().lower()
        sarvam_key = os.getenv("SARVAM_API_KEY") or None
        openrouter_key = os.getenv("OPENROUTER_API_KEY") or None
        local_base_raw = os.getenv("LOCAL_LLM_BASE_URL", "").strip()
        local_base_url = local_base_raw.rstrip("/") if local_base_raw else None
        local_api_key = os.getenv("LOCAL_LLM_API_KEY") or None
        llm_provider = _resolve_provider(
            os.getenv("LLM_PROVIDER"), sarvam_key, openrouter_key, local_base_url
        )
        default_allow_custom = False
        default_store_redacted = False
        raw_auth_mode = os.getenv("AUTH_MODE", "").strip().lower()
        if raw_auth_mode:
            if raw_auth_mode not in {"supabase", "dev_header"}:
                raise ValueError(
                    f"Unsupported AUTH_MODE: {raw_auth_mode!r}. Expected 'supabase' or 'dev_header'."
                )
            if raw_auth_mode == "dev_header" and dpdp_env == "prod":
                raise ValueError("AUTH_MODE=dev_header is forbidden when DPDP_ENV=prod.")
            auth_mode = raw_auth_mode
        else:
            auth_mode = "dev_header" if dpdp_env in {"dev", "test"} else "supabase"
        vault_key = resolve_vault_key(os.getenv("VAULT_MASTER_KEY"), dpdp_env)
        return cls(
            dpdp_env=dpdp_env,
            auth_mode=auth_mode,
            supabase_url=os.getenv("SUPABASE_URL", "").strip() or None,
            supabase_jwks_url=os.getenv("SUPABASE_JWKS_URL", "").strip() or None,
            llm_provider=llm_provider,
            sarvam_api_key=sarvam_key,
            sarvam_base_url=os.getenv("SARVAM_BASE_URL", "https://api.sarvam.ai/v1").rstrip("/"),
            sarvam_default_model=os.getenv("SARVAM_DEFAULT_MODEL", "sarvam-105b"),
            openrouter_api_key=openrouter_key,
            openrouter_base_url=os.getenv(
                "OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1"
            ).rstrip("/"),
            openrouter_default_model=os.getenv("OPENROUTER_DEFAULT_MODEL", "openai/gpt-4o-mini"),
            local_llm_base_url=local_base_url,
            local_llm_api_key=local_api_key,
            local_llm_default_model=os.getenv("LOCAL_LLM_DEFAULT_MODEL", "").strip(),
            allow_custom_llm_endpoints=_parse_bool(
                os.getenv("ALLOW_CUSTOM_LLM_ENDPOINTS"), default=default_allow_custom
            ),
            custom_llm_allowed_hosts=_parse_hosts(os.getenv("CUSTOM_LLM_ALLOWED_HOSTS")),
            redis_url=os.getenv("REDIS_URL", "redis://localhost:6379/0"),
            vault_master_key=vault_key,
            vault_ttl_seconds=int(os.getenv("VAULT_TTL_SECONDS", "300")),
            use_memory_vault=_parse_bool(os.getenv("DPDP_USE_MEMORY_VAULT"), default=False),
            default_tenant_id=os.getenv("DEFAULT_TENANT_ID", DEFAULT_TENANT_ID),
            allowed_origins=_parse_origins(os.getenv("ALLOWED_ORIGINS")),
            audit_max_events=int(os.getenv("AUDIT_MAX_EVENTS", "500")),
            audit_store_redacted_prompts=_parse_bool(
                os.getenv("AUDIT_STORE_REDACTED_PROMPTS"), default=default_store_redacted
            ),
            audit_prompt_preview_max_chars=max(
                64, int(os.getenv("AUDIT_PROMPT_PREVIEW_MAX_CHARS", "500"))
            ),
            injection_block_threshold=float(os.getenv("INJECTION_BLOCK_THRESHOLD", "0.7")),
            redact_personal_emails=_parse_bool(
                os.getenv("REDACT_PERSONAL_EMAILS"), default=False
            ),
            email_allowlist_domains=_parse_hosts(os.getenv("EMAIL_ALLOWLIST_DOMAINS")),
            audit_database_url=os.getenv("AUDIT_DATABASE_URL", "").strip() or None,
            ner_provider=os.getenv("NER_PROVIDER", "none").strip().lower(),
            ner_spacy_model=os.getenv("NER_SPACY_MODEL", "en_core_web_sm").strip(),
            internal_vault_secret=os.getenv("INTERNAL_VAULT_SECRET", "").strip() or None,
            ocr_max_file_bytes=int(os.getenv("OCR_MAX_FILE_BYTES", str(10 * 1024 * 1024))),
            ocr_poll_interval_seconds=float(os.getenv("OCR_POLL_INTERVAL_SECONDS", "2.0")),
            ocr_max_poll_attempts=int(os.getenv("OCR_MAX_POLL_ATTEMPTS", "60")),
        )


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings.from_env()
