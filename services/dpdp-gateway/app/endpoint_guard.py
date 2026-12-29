"""Fail-closed validation and SSRF guardrails for user-supplied LLM endpoint URLs (B2-5)."""

from __future__ import annotations

import ipaddress
import socket
from urllib.parse import urlparse

from app.config import Settings
from app.providers.base import ProviderError

_BLOCKED_HOSTNAMES = frozenset(
    {
        "metadata.google.internal",
        "metadata.goog",
        "metadata",
        "localhost",
    }
)


def _is_host_allowed(hostname: str, allowlist: list[str]) -> bool:
    # Fail closed when CUSTOM_LLM_ALLOWED_HOSTS is empty (B2-5).
    if not allowlist:
        return False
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


def _is_blocked_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    # Block loopback, RFC1918 private, link-local (169.254.169.254), multicast,
    # unspecified, reserved, and CGNAT/Tailscale (100.64.0.0/10) — allow global IPs only.
    if not ip_obj.is_global:
        return True
    cgnat = ipaddress.ip_network("100.64.0.0/10")
    return isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in cgnat


def _resolve_and_validate_ips(hostname: str, port: int | None) -> list[str]:
    host_norm = hostname.lower().rstrip(".")
    if host_norm in _BLOCKED_HOSTNAMES:
        raise ProviderError(
            "Localhost and cloud metadata addresses are blocked for security.",
            status_code=403,
        )
    # Direct IP literal check first.
    try:
        ip_obj = ipaddress.ip_address(host_norm)
    except ValueError:
        ip_obj = None
    if ip_obj is not None:
        if _is_blocked_ip(ip_obj):
            raise ProviderError(
                "Non-global / private IP addresses are blocked for security.",
                status_code=403,
            )
        return [str(ip_obj)]

    try:
        infos = socket.getaddrinfo(host_norm, port or 443, type=socket.SOCK_STREAM)
    except OSError as exc:
        raise ProviderError(
            f"Could not resolve host {hostname!r}: {exc}",
            status_code=403,
        ) from exc

    resolved: list[str] = []
    for info in infos:
        addr = info[4][0]
        try:
            ip = ipaddress.ip_address(addr)
        except ValueError:
            continue
        if _is_blocked_ip(ip):
            raise ProviderError(
                f"Host {hostname!r} resolves to non-global IP {addr}, which is blocked.",
                status_code=403,
            )
        if addr not in resolved:
            resolved.append(addr)

    if not resolved:
        raise ProviderError(f"Host {hostname!r} did not resolve to any valid global IP.", status_code=403)
    return resolved


def validate_custom_base_url(raw_url: str, settings: Settings) -> str:
    """Validate a per-request OpenAI-compatible base URL against strict fail-closed SSRF policy."""
    cleaned = raw_url.strip().rstrip("/")
    if not cleaned:
        raise ProviderError("Base URL cannot be empty.", status_code=400)

    # Always allow the exact server-configured local endpoint even if overrides are off.
    server_local = settings.local_llm_base_url.rstrip("/") if settings.local_llm_base_url else None
    if cleaned == server_local:
        return cleaned

    if not settings.allow_custom_llm_endpoints:
        raise ProviderError(
            "Custom LLM endpoints are disabled on this server. "
            "Set ALLOW_CUSTOM_LLM_ENDPOINTS=true and CUSTOM_LLM_ALLOWED_HOSTS to enable BYOK overrides.",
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
    if not _is_host_allowed(parsed.hostname, settings.custom_llm_allowed_hosts):
        raise ProviderError(
            f"Host {parsed.hostname!r} is not in CUSTOM_LLM_ALLOWED_HOSTS.",
            status_code=403,
        )

    _resolve_and_validate_ips(parsed.hostname, parsed.port)
    return cleaned
