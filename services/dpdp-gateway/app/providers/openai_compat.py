"""Generic OpenAI-compatible LLM provider for local servers (Ollama, LM Studio, vLLM, llama.cpp)."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from typing import Any

import httpx

from app.providers.base import LLMProvider, ProviderError

logger = logging.getLogger(__name__)


def _normalize_base_url(base_url: str) -> str:
    clean = base_url.strip().rstrip("/")
    return clean


class OpenAICompatibleLLMProvider(LLMProvider):
    """Calls any OpenAI-compatible `/chat/completions` and `/models` endpoint."""

    name = "local"

    def __init__(
        self,
        base_url: str,
        *,
        api_key: str | None = None,
        default_model: str = "",
        provider_name: str = "local",
        client: httpx.AsyncClient | None = None,
    ) -> None:
        self.base_url = _normalize_base_url(base_url)
        self.api_key = api_key.strip() if api_key and api_key.strip() else None
        self.default_model = default_model.strip()
        self.name = provider_name
        self._client = client

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    def _build_body(self, payload: dict[str, Any], *, stream: bool) -> dict[str, Any]:
        model = (payload.get("model") or self.default_model or "").strip()
        if not model:
            raise ProviderError(
                "Model name is required for local/custom OpenAI-compatible providers.",
                status_code=400,
            )
        body: dict[str, Any] = {
            "model": model,
            "messages": payload["messages"],
            "temperature": payload.get("temperature", 0.2),
            "stream": stream,
        }
        if payload.get("max_tokens") is not None:
            body["max_tokens"] = payload["max_tokens"]
        return body

    async def list_models(self) -> list[str]:
        url = f"{self.base_url}/models"
        client = self._client or httpx.AsyncClient(timeout=10.0)
        close_after = self._client is None
        try:
            resp = await client.get(url, headers=self._headers(), timeout=10.0)
        except httpx.ConnectError as exc:
            logger.warning("openai_compat.list_models connect error url=%s err=%s", url, exc)
            raise ProviderError(
                f"Could not connect to {self.base_url}. Verify the server is running and reachable from dpdp-gateway.",
                status_code=502,
            ) from exc
        except httpx.TimeoutException as exc:
            logger.warning("openai_compat.list_models timeout url=%s err=%s", url, exc)
            raise ProviderError(
                f"Timed out reaching {url} after 10s.",
                status_code=504,
            ) from exc
        except httpx.HTTPError as exc:
            logger.warning("openai_compat.list_models http error url=%s err=%s", url, exc)
            raise ProviderError(f"Network error contacting {self.base_url}: {exc}", status_code=502) from exc
        finally:
            if close_after:
                await client.aclose()

        if resp.status_code >= 400:
            raise ProviderError(
                f"Endpoint returned HTTP {resp.status_code}: {resp.text[:300]}",
                status_code=resp.status_code,
            )

        try:
            data = resp.json()
        except ValueError as exc:
            raise ProviderError(
                f"Endpoint at {url} did not return valid JSON.",
                status_code=502,
            ) from exc

        raw_models = data.get("data") if isinstance(data, dict) else None
        if isinstance(raw_models, list):
            return [
                str(item["id"])
                for item in raw_models
                if isinstance(item, dict) and item.get("id")
            ]
        # Some Ollama/vLLM compatibility layers return {"models": [{"name": ...}]}
        alt_models = data.get("models") if isinstance(data, dict) else None
        if isinstance(alt_models, list):
            ids: list[str] = []
            for item in alt_models:
                if isinstance(item, dict):
                    val = item.get("id") or item.get("name") or item.get("model")
                    if val:
                        ids.append(str(val))
            return ids
        return []

    async def chat_completion(self, payload: dict[str, Any]) -> dict[str, Any]:
        url = f"{self.base_url}/chat/completions"
        body = self._build_body(payload, stream=False)
        client = self._client or httpx.AsyncClient(timeout=120.0)
        close_after = self._client is None
        try:
            resp = await client.post(url, headers=self._headers(), json=body)
        except httpx.ConnectError as exc:
            logger.warning("openai_compat.chat_completion connect error url=%s err=%s", url, exc)
            raise ProviderError(
                f"Could not connect to {self.base_url}. Verify the model server is running and reachable from dpdp-gateway.",
                status_code=502,
            ) from exc
        except httpx.TimeoutException as exc:
            logger.warning("openai_compat.chat_completion timeout url=%s err=%s", url, exc)
            raise ProviderError(f"Timed out waiting for response from {self.base_url}.", status_code=504) from exc
        except httpx.HTTPError as exc:
            logger.warning("openai_compat.chat_completion http error url=%s err=%s", url, exc)
            raise ProviderError(f"Custom LLM network error: {exc}", status_code=502) from exc
        finally:
            if close_after:
                await client.aclose()

        if resp.status_code >= 400:
            raise ProviderError(
                f"Custom LLM error ({resp.status_code}): {resp.text[:300]}",
                status_code=resp.status_code,
            )
        return resp.json()

    async def chat_completion_stream(self, payload: dict[str, Any]) -> AsyncIterator[str]:
        url = f"{self.base_url}/chat/completions"
        body = self._build_body(payload, stream=True)
        client = self._client or httpx.AsyncClient(timeout=120.0)
        close_after = self._client is None
        try:
            async with client.stream("POST", url, headers=self._headers(), json=body) as resp:
                if resp.status_code >= 400:
                    text = await resp.aread()
                    raise ProviderError(
                        f"Custom LLM error ({resp.status_code}): {text.decode('utf-8', 'replace')[:300]}",
                        status_code=resp.status_code,
                    )
                async for line in resp.aiter_lines():
                    if line:
                        yield line
        except httpx.HTTPError as exc:
            logger.warning("openai_compat.chat_completion_stream http error url=%s err=%s", url, exc)
            raise ProviderError(f"Custom LLM stream error: {exc}", status_code=502) from exc
        finally:
            if close_after:
                await client.aclose()
