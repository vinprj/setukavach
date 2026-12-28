"""Validation and SSRF guardrails for user-supplied LLM endpoint URLs."""

from __future__ import annotations

import ipaddress
from urllib.parse import urlparse

from app.config import Settings
from app.providers.base import ProviderError

_BLOCKED_HOSTNAMES = frozenset(
    {
        "metadata.google.internal",
        "metadata.goog",
        "metadata",
    }
)


def _is_host_allowed(hostname: str, allowlist: list[str]) -> bool:
    if not allowlist:
        return True
    host_norm = hostname.lower().rstrip(".")
    for raw_entry in allowlist:
        entry = raw_entry.strip().lower().rstrip(".")
        if not entry:
            continue
        if entry == host_norm:
            return True
        if entry.startswith("*.") and host_norm.endswith(entry[1:]) and host_norm != entry[2:]:
            return True
    return False


def _is_link_local_metadata(hostname: str) -> bool:
    host_norm = hostname.lower().rstrip(".")
    if host_norm in _BLOCKED_HOSTNAMES:
        return True
    try:
        ip = ipaddress.ip_address(host_norm)
    except ValueError:
        return False
    # Block cloud metadata / link-local ranges (e.g. 169.254.169.254, fe80::/10)
    return ip.is_link_local or ip.is_multicast or ip.is_unspecified


def validate_custom_base_url(raw_url: str, settings: Settings) -> str:
    """Validate a per-request OpenAI-compatible base URL against gateway policy."""
    cleaned = raw_url.strip().rstrip("/")
    if not cleaned:
        raise ProviderError("Base URL cannot be empty.", status_code=400)

    # Always allow the exact server-configured local endpoint even if overrides are off.
    server_local = settings.local_llm_base_url.rstrip("/") if settings.local_llm_base_url else None
    if not settings.allow_custom_llm_endpoints and cleaned != server_local:
        raise ProviderError(
            "Custom LLM endpoints are disabled on this server. Set ALLOW_CUSTOM_LLM_ENDPOINTS=true to enable BYOK overrides.",
            status_code=403,
        )

    parsed = urlparse(cleaned)
    if parsed.scheme not in {"http", "https"}:
        raise ProviderError(
            f"Unsupported URL scheme {parsed.scheme!r}. Only http and https are allowed.",
            status_code=400,
        )
    if not parsed.hostname:
        raise ProviderError("Base URL must include a valid hostname.", status_code=400)
    if parsed.username or parsed.password:
        raise ProviderError(
            "Embedded credentials in Base URL are not allowed. Use the API key field instead.",
            status_code=400,
        )
    if parsed.query or parsed.fragment:
        raise ProviderError(
            "Base URL must not include query parameters or URL fragments.",
            status_code=400,
        )
    if _is_link_local_metadata(parsed.hostname):
        raise ProviderError(
            "Link-local and cloud metadata addresses are blocked for security.",
            status_code=403,
        )
    if cleaned != server_local and not _is_host_allowed(parsed.hostname, settings.custom_llm_allowed_hosts):
        raise ProviderError(
            f"Host {parsed.hostname!r} is not in CUSTOM_LLM_ALLOWED_HOSTS.",
            status_code=403,
        )

    return cleaned
