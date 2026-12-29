"""Unit and API tests for local/custom OpenAI-compatible providers and endpoint guardrails."""

from __future__ import annotations

import json

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, resolve_vault_key
from app.endpoint_guard import validate_custom_base_url
from app.main import create_app
from app.providers.base import ProviderError
from app.providers.openai_compat import OpenAICompatibleLLMProvider
from app.scrubbers.indian_pii import compute_verhoeff_check_digit

TENANT_A = "11111111-1111-1111-1111-111111111111"


def _make_settings(**overrides: object) -> Settings:
    base: dict[str, object] = {
        "dpdp_env": "test",
        "llm_provider": "mock",
        "vault_master_key": resolve_vault_key(None, "test"),
        "vault_ttl_seconds": 300,
        "use_memory_vault": True,
        "allow_custom_llm_endpoints": True,
    }
    base.update(overrides)
    return Settings(**base)  # type: ignore[arg-type]


def _sample_aadhaar() -> str:
    base = "45678901234"
    return f"{base}{compute_verhoeff_check_digit(base)}"


def test_endpoint_guard_blocks_disabled_and_unsafe_urls() -> None:
    disabled_cfg = _make_settings(allow_custom_llm_endpoints=False)
    with pytest.raises(ProviderError) as exc_info:
        validate_custom_base_url("http://127.0.0.1:11434/v1", disabled_cfg)
    assert exc_info.value.status_code == 403

    # Exact server-configured local_llm_base_url is still permitted even when overrides are off
    pinned_cfg = _make_settings(
        allow_custom_llm_endpoints=False,
        local_llm_base_url="http://127.0.0.1:11434/v1",
    )
    assert validate_custom_base_url("http://127.0.0.1:11434/v1/", pinned_cfg) == "http://127.0.0.1:11434/v1"

    # B2-5: Empty allowlist fails closed even when allow_custom_llm_endpoints=True
    empty_allowlist_cfg = _make_settings(allow_custom_llm_endpoints=True, custom_llm_allowed_hosts=[])
    with pytest.raises(ProviderError) as exc_info:
        validate_custom_base_url("https://openrouter.ai/api/v1", empty_allowlist_cfg)
    assert exc_info.value.status_code == 403

    enabled_cfg = _make_settings(
        allow_custom_llm_endpoints=True,
        custom_llm_allowed_hosts=["127.0.0.1", "10.0.0.5", "172.17.0.1", "100.116.197.0", "localhost"],
    )
    for bad_url in [
        "file:///etc/passwd",
        "ftp://127.0.0.1:11434/v1",
        "http://user:pass@127.0.0.1:11434/v1",
        "http://127.0.0.1:11434/v1?debug=1",
        "http://127.0.0.1:11434/v1",
        "http://localhost:11434/v1",
        "http://10.0.0.5:8000/v1",
        "http://172.17.0.1:8000/v1",
        "http://100.116.197.0:1234/v1",
        "http://169.254.169.254/latest/meta-data",
        "http://metadata.google.internal/computeMetadata/v1",
    ]:
        with pytest.raises(ProviderError):
            validate_custom_base_url(bad_url, enabled_cfg)


def test_endpoint_guard_enforces_host_allowlist(monkeypatch: pytest.MonkeyPatch) -> None:
    import socket

    # Stub DNS resolution to a public global IP for test determinism
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, type=0: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))],
    )
    cfg = _make_settings(custom_llm_allowed_hosts=["openrouter.ai", "*.example.org"])
    assert validate_custom_base_url("https://openrouter.ai/api/v1", cfg) == "https://openrouter.ai/api/v1"
    assert validate_custom_base_url("https://api.example.org/v1", cfg) == "https://api.example.org/v1"
    with pytest.raises(ProviderError) as exc_info:
        validate_custom_base_url("http://evil.example.com/v1", cfg)
    assert exc_info.value.status_code == 403


@pytest.mark.anyio
async def test_openai_compat_list_models_and_optional_auth() -> None:
    seen_headers: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.clear()
        seen_headers.update(dict(request.headers))
        return httpx.Response(200, json={"data": [{"id": "qwen2.5:7b"}, {"id": "llama3.2:3b"}]})

    transport = httpx.MockTransport(handler)
    async with httpx.AsyncClient(transport=transport) as client:
        provider_no_key = OpenAICompatibleLLMProvider("http://127.0.0.1:11434/v1", client=client)
        models = await provider_no_key.list_models()
        assert models == ["qwen2.5:7b", "llama3.2:3b"]
        assert "authorization" not in {k.lower() for k in seen_headers}

        provider_with_key = OpenAICompatibleLLMProvider(
            "http://127.0.0.1:1234/v1",
            api_key="sk-local-test",
            client=client,
        )
        await provider_with_key.list_models()
        assert seen_headers.get("authorization") == "Bearer sk-local-test"


def test_chat_completions_local_override_redacts_and_rehydrates() -> None:
    captured: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/models"):
            return httpx.Response(200, json={"data": [{"id": "qwen2.5:7b"}]})
        payload = json.loads(request.content.decode("utf-8"))
        captured["url"] = str(request.url)
        captured["auth"] = request.headers.get("authorization")
        captured["model"] = payload["model"]
        user_content = payload["messages"][0]["content"]
        captured["upstream_prompt"] = user_content
        return httpx.Response(
            200,
            json={
                "id": "chatcmpl-local-1",
                "object": "chat.completion",
                "model": payload["model"],
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": f"Echoing safe token back: {user_content}",
                        },
                        "finish_reason": "stop",
                    }
                ],
            },
        )

    app = create_app(
        _make_settings(
            allow_custom_llm_endpoints=False,
            local_llm_base_url="http://127.0.0.1:11434/v1",
        )
    )
    with TestClient(app) as client:
        # Swap the app's httpx client to our mock transport after lifespan init
        app.state.http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))

        # Test connection endpoint
        t_resp = client.post(
            "/v1/providers/test",
            json={"provider": "local", "base_url": "http://127.0.0.1:11434/v1"},
        )
        assert t_resp.status_code == 200
        t_data = t_resp.json()
        assert t_data["ok"] is True
        assert t_data["models"] == ["qwen2.5:7b"]

        aadhaar = _sample_aadhaar()
        formatted = f"{aadhaar[:4]} {aadhaar[4:8]} {aadhaar[8:]}"
        c_resp = client.post(
            "/v1/chat/completions",
            headers={
                "X-Tenant-Id": TENANT_A,
                "X-Provider": "local",
                "X-LLM-Base-Url": "http://127.0.0.1:11434/v1",
                "X-LLM-Api-Key": "sk-secret-do-not-log",
                "X-Rehydrate": "true",
            },
            json={
                "model": "qwen2.5:7b",
                "messages": [{"role": "user", "content": f"Verify Aadhaar {formatted}"}],
                "stream": False,
            },
        )
        assert c_resp.status_code == 200
        assert captured["url"] == "http://127.0.0.1:11434/v1/chat/completions"
        assert captured["auth"] == "Bearer sk-secret-do-not-log"
        assert captured["model"] == "qwen2.5:7b"
        assert formatted not in str(captured["upstream_prompt"])
        assert "[PII_AADHAAR_" in str(captured["upstream_prompt"])
        # Rehydrated response restores original value for the authorized tenant
        assert formatted in c_resp.json()["choices"][0]["message"]["content"]

        # Verify API key is never logged in metadata audit events
        audit_resp = client.get("/v1/audit", params={"tenant_id": TENANT_A})
        assert audit_resp.status_code == 200
        assert "sk-secret-do-not-log" not in audit_resp.text
        assert "11434" not in audit_resp.text
        assert audit_resp.json()["events"][0]["provider"] == "local"
