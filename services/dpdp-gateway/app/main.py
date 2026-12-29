"""FastAPI application for dpdp-gateway matching CONTRACTS.md."""

from __future__ import annotations

import hashlib
import hmac
import json
import secrets
import time
import uuid
from collections import Counter
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import httpx
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from app.audit import AuditStore
from app.auth import GatewayPrincipal, resolve_principal
from app.config import ProviderName, Settings, get_settings
from app.endpoint_guard import validate_custom_base_url
from app.injection import scan_text, to_summary
from app.providers import (
    LLMProvider,
    MockLLMProvider,
    MockVisionProvider,
    OpenAICompatibleLLMProvider,
    OpenRouterLLMProvider,
    ProviderError,
    SarvamLLMProvider,
    SarvamVisionProvider,
    VisionProvider,
)
from app.schemas import (
    AuditResponse,
    ChatCompletionRequest,
    HealthResponse,
    ProviderTestRequest,
    ProviderTestResponse,
    RedactRequest,
    RedactResponse,
    ScanRequest,
    ScanResponse,
    ScanSource,
    VaultResolveRequest,
    VaultResolveResponse,
    VisionOCRResponse,
)
from app.scrubbers import PII_TOKEN_PATTERN, TokenStreamBuffer, redact_text
from app.vault import BaseVault, create_vault

_ALLOWED_OCR_TYPES = {
    "image/png",
    "image/jpeg",
    "image/jpg",
    "image/webp",
    "application/pdf",
}
_ALLOWED_OCR_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".pdf")


def _new_request_id(header_value: str | None) -> str:
    if header_value and header_value.strip():
        return header_value.strip()
    return f"req_{uuid.uuid4().hex[:12]}"


def _resolve_session_salt(
    cfg: Settings,
    tenant_id: str,
    session_id: str | None,
) -> bytes:
    """Return a deterministic per-(tenant, session) salt using a dedicated derived subkey.

    Derives a domain-separated subkey from `vault_master_key` and encodes
    `(tenant_id, session_id)` with unambiguous canonical JSON framing so delimiter
    collisions are impossible.
    """
    clean = (session_id or "").strip()
    if not clean:
        return secrets.token_bytes(16)
    subkey = hmac.new(
        cfg.vault_master_key,
        b"setukavach:token-salt:v1",
        hashlib.sha256,
    ).digest()
    framed = json.dumps([tenant_id, clean], separators=(",", ":")).encode("utf-8")
    return hmac.new(subkey, framed, hashlib.sha256).digest()[:16]


def _parse_rehydrate_header(value: str | None) -> bool:
    if value is None or not value.strip():
        return True
    return value.strip().lower() not in {"false", "0", "no", "off"}


def _entity_counts(entities: list[Any]) -> dict[str, int]:
    return dict(Counter(e.type for e in entities))


def _extract_prompt_preview(messages: list[dict[str, Any]]) -> str | None:
    """Return the last already-redacted user/tool message text for optional audit preview."""
    for msg in reversed(messages):
        if str(msg.get("role", "")).lower() not in {"user", "tool"}:
            continue
        content = msg.get("content")
        if isinstance(content, str) and content.strip():
            return content
        if isinstance(content, list):
            parts = [
                part["text"]
                for part in content
                if isinstance(part, dict)
                and part.get("type") == "text"
                and isinstance(part.get("text"), str)
                and part["text"].strip()
            ]
            if parts:
                return " ".join(parts)
    return None


def _resolve_llm_provider(
    settings: Settings,
    http_client: httpx.AsyncClient,
    override: str | None = None,
    *,
    base_url_override: str | None = None,
    api_key_override: str | None = None,
    model_override: str | None = None,
) -> LLMProvider:
    choice: str = (override or settings.llm_provider).strip().lower()
    raw_base = base_url_override.strip() if base_url_override and base_url_override.strip() else None
    raw_key = api_key_override.strip() if api_key_override and api_key_override.strip() else None

    if raw_key and not settings.allow_custom_llm_endpoints and choice in {"sarvam", "openrouter"}:
        raise ProviderError(
            "Per-request API key overrides are disabled on this server. Set ALLOW_CUSTOM_LLM_ENDPOINTS=true to enable BYOK overrides.",
            status_code=403,
        )

    if choice == "sarvam":
        api_key = raw_key or settings.sarvam_api_key
        if not api_key:
            raise ProviderError("SARVAM_API_KEY is not configured", status_code=401)
        base_url = (
            validate_custom_base_url(raw_base, settings) if raw_base else settings.sarvam_base_url
        )
        return SarvamLLMProvider(
            api_key,
            base_url=base_url,
            default_model=model_override or settings.sarvam_default_model,
            client=http_client,
        )
    if choice == "openrouter":
        api_key = raw_key or settings.openrouter_api_key
        if not api_key:
            raise ProviderError("OPENROUTER_API_KEY is not configured", status_code=401)
        base_url = (
            validate_custom_base_url(raw_base, settings)
            if raw_base
            else settings.openrouter_base_url
        )
        return OpenRouterLLMProvider(
            api_key,
            base_url=base_url,
            default_model=model_override or settings.openrouter_default_model,
            client=http_client,
        )
    if choice == "local":
        candidate_base = raw_base or settings.local_llm_base_url
        if not candidate_base:
            raise ProviderError(
                "Local LLM Base URL is required (pass X-LLM-Base-Url header or set LOCAL_LLM_BASE_URL).",
                status_code=400,
            )
        validated_base = validate_custom_base_url(candidate_base, settings)
        api_key = raw_key if raw_key is not None else settings.local_llm_api_key
        return OpenAICompatibleLLMProvider(
            validated_base,
            api_key=api_key,
            default_model=model_override or settings.local_llm_default_model,
            provider_name="local",
            client=http_client,
        )
    if choice == "mock":
        return MockLLMProvider()
    raise ProviderError(f"Unsupported provider: {choice}", status_code=400)


def _resolve_vision_provider(
    settings: Settings,
    http_client: httpx.AsyncClient,
    override: str | None = None,
) -> VisionProvider:
    choice: str = (override or settings.llm_provider).strip().lower()
    if choice == "sarvam":
        if not settings.sarvam_api_key:
            raise ProviderError("SARVAM_API_KEY is not configured", status_code=401)
        return SarvamVisionProvider(
            settings.sarvam_api_key,
            base_url=settings.sarvam_base_url,
            poll_interval_seconds=settings.ocr_poll_interval_seconds,
            max_poll_attempts=settings.ocr_max_poll_attempts,
            client=http_client,
        )
    return MockVisionProvider()


def _public_provider(name: str) -> ProviderName:
    if name in {"sarvam", "openrouter", "local", "mock"}:
        return name  # type: ignore[return-value]
    return "mock"


async def _rehydrate_text(
    text: str,
    *,
    vault: BaseVault,
    tenant_id: str,
    request_id: str,
) -> str:
    matches = list(PII_TOKEN_PATTERN.finditer(text))
    if not matches:
        return text
    out: list[str] = []
    cursor = 0
    for m in matches:
        out.append(text[cursor : m.start()])
        token = m.group(0)
        resolved = await vault.get_value(tenant_id, request_id, token)
        out.append(resolved if resolved is not None else token)
        cursor = m.end()
    out.append(text[cursor:])
    return "".join(out)


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings if settings is not None else get_settings()

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        vault, redis_client = create_vault(cfg)
        http_client = httpx.AsyncClient(timeout=120.0)
        audit = AuditStore(
            max_events=cfg.audit_max_events,
            redis_client=redis_client,
            store_redacted_prompts=cfg.audit_store_redacted_prompts,
            max_prompt_chars=cfg.audit_prompt_preview_max_chars,
            postgres_dsn=cfg.audit_database_url,
        )
        app.state.settings = cfg
        app.state.vault = vault
        app.state.audit = audit
        app.state.http_client = http_client
        try:
            yield
        finally:
            await http_client.aclose()
            await vault.close()

    app = FastAPI(
        title="DPDP Gateway",
        version="0.1.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.get("/healthz", response_model=HealthResponse)
    async def healthz(request: Request) -> HealthResponse:
        vault: BaseVault = request.app.state.vault
        redis_status = await vault.ping()
        return HealthResponse(
            status="ok",
            redis=redis_status,  # type: ignore[arg-type]
            provider=_public_provider(cfg.llm_provider),
        )

    @app.post("/v1/redact", response_model=RedactResponse)
    async def redact_endpoint(
        body: RedactRequest,
        request: Request,
        x_request_id: str | None = Header(default=None),
        x_session_id: str | None = Header(default=None),
        principal: GatewayPrincipal = Depends(resolve_principal),
    ) -> RedactResponse:
        t0 = time.perf_counter()
        if body.tenant_id and body.tenant_id.strip() != principal.tenant_id:
            raise HTTPException(
                status_code=403,
                detail="body.tenant_id does not match authenticated tenant",
            )
        tenant_id = principal.tenant_id
        request_id = _new_request_id(body.request_id or x_request_id)
        req_salt = _resolve_session_salt(cfg, tenant_id, x_session_id)

        redacted_text, entities, token_map = redact_text(
            body.text,
            salt=req_salt,
            redact_emails=cfg.redact_personal_emails,
            email_allowlist_domains=cfg.email_allowlist_domains,
            ner_provider=cfg.ner_provider,
            ner_spacy_model=cfg.ner_spacy_model,
        )
        injection = scan_text(
            body.text,
            source="user",
            block_threshold=cfg.injection_block_threshold,
        )

        if body.store_vault and token_map:
            vault: BaseVault = request.app.state.vault
            await vault.store_mapping(tenant_id, request_id, token_map)

        latency_ms = round((time.perf_counter() - t0) * 1000, 3)
        audit: AuditStore = request.app.state.audit
        await audit.record(
            tenant_id=tenant_id,
            request_id=request_id,
            endpoint="/v1/redact",
            entity_counts=_entity_counts(entities),
            injection_blocked=injection.blocked,
            risk_score=injection.risk_score,
            provider="none",
            latency_ms=latency_ms,
            action="blocked" if injection.blocked else "redacted",
            redacted_prompt=redacted_text,
            matched_rules=injection.matched_rules,
        )

        return RedactResponse(
            request_id=request_id,
            redacted_text=redacted_text,
            entities=entities,
            injection=to_summary(injection),
            latency_ms=latency_ms,
        )

    @app.post("/v1/scan", response_model=ScanResponse)
    async def scan_endpoint(
        body: ScanRequest,
        request: Request,
        x_request_id: str | None = Header(default=None),
        principal: GatewayPrincipal = Depends(resolve_principal),
    ) -> ScanResponse:
        t0 = time.perf_counter()
        if body.tenant_id and body.tenant_id.strip() != principal.tenant_id:
            raise HTTPException(
                status_code=403,
                detail="body.tenant_id does not match authenticated tenant",
            )
        tenant_id = principal.tenant_id
        request_id = _new_request_id(x_request_id)

        result = scan_text(
            body.text,
            source=body.source,
            block_threshold=cfg.injection_block_threshold,
        )
        latency_ms = round((time.perf_counter() - t0) * 1000, 3)
        audit: AuditStore = request.app.state.audit
        scan_preview = (
            redact_text(
                body.text,
                redact_emails=cfg.redact_personal_emails,
                email_allowlist_domains=cfg.email_allowlist_domains,
                ner_provider=cfg.ner_provider,
                ner_spacy_model=cfg.ner_spacy_model,
            )[0]
            if cfg.audit_store_redacted_prompts
            else None
        )
        await audit.record(
            tenant_id=tenant_id,
            request_id=request_id,
            endpoint="/v1/scan",
            entity_counts={},
            injection_blocked=result.blocked,
            risk_score=result.risk_score,
            provider="none",
            latency_ms=latency_ms,
            action="blocked" if result.blocked else "forwarded",
            redacted_prompt=scan_preview,
            matched_rules=result.matched_rules,
        )
        return result

    @app.post("/v1/providers/test", response_model=ProviderTestResponse)
    async def test_provider_endpoint(
        body: ProviderTestRequest,
        request: Request,
        principal: GatewayPrincipal = Depends(resolve_principal),
    ) -> JSONResponse | ProviderTestResponse:
        t0 = time.perf_counter()
        choice = body.provider
        if choice == "mock":
            return ProviderTestResponse(
                ok=True,
                provider="mock",
                base_url="in-process://mock",
                models=["mock-dpdp-safe"],
                latency_ms=round((time.perf_counter() - t0) * 1000, 2),
                message="Built-in Demo AI is ready (zero API keys required).",
            )

        raw_base = (body.base_url or "").strip()
        raw_key = (body.api_key or "").strip() or None

        try:
            if choice == "local":
                candidate = raw_base or cfg.local_llm_base_url or ""
                if not candidate:
                    raise ProviderError(
                        "Base URL is required (e.g. http://127.0.0.1:11434/v1).",
                        status_code=400,
                    )
                base_url = validate_custom_base_url(candidate, cfg)
                api_key = raw_key if raw_key is not None else cfg.local_llm_api_key
            elif choice == "openrouter":
                if raw_key and not cfg.allow_custom_llm_endpoints:
                    raise ProviderError(
                        "Per-request API key overrides are disabled on this server.",
                        status_code=403,
                    )
                base_url = (
                    validate_custom_base_url(raw_base, cfg) if raw_base else cfg.openrouter_base_url
                )
                api_key = raw_key or cfg.openrouter_api_key
                if not api_key:
                    raise ProviderError("OPENROUTER_API_KEY is required.", status_code=401)
            else:  # sarvam
                if raw_key and not cfg.allow_custom_llm_endpoints:
                    raise ProviderError(
                        "Per-request API key overrides are disabled on this server.",
                        status_code=403,
                    )
                base_url = (
                    validate_custom_base_url(raw_base, cfg) if raw_base else cfg.sarvam_base_url
                )
                api_key = raw_key or cfg.sarvam_api_key
                if not api_key:
                    raise ProviderError("SARVAM_API_KEY is required.", status_code=401)

            probe = OpenAICompatibleLLMProvider(
                base_url,
                api_key=api_key,
                default_model=(body.model or "").strip(),
                provider_name=choice,
                client=request.app.state.http_client,
            )
            models = await probe.list_models()
            latency_ms = round((time.perf_counter() - t0) * 1000, 2)
            count = len(models)
            msg = (
                f"Connected — {count} model{'s' if count != 1 else ''} available."
                if count
                else "Connected — endpoint responded cleanly (no model list returned)."
            )
            return ProviderTestResponse(
                ok=True,
                provider=choice,
                base_url=base_url,
                models=models[:50],
                latency_ms=latency_ms,
                message=msg,
            )
        except ProviderError as exc:
            latency_ms = round((time.perf_counter() - t0) * 1000, 2)
            return JSONResponse(
                status_code=exc.status_code,
                content=ProviderTestResponse(
                    ok=False,
                    provider=choice,
                    base_url=raw_base or "",
                    models=[],
                    latency_ms=latency_ms,
                    message=str(exc),
                ).model_dump(),
            )

    @app.post("/v1/chat/completions")
    async def chat_completions(
        body: ChatCompletionRequest,
        request: Request,
        x_request_id: str | None = Header(default=None),
        x_session_id: str | None = Header(default=None),
        x_rehydrate: str | None = Header(default=None),
        x_provider: str | None = Header(default=None),
        x_llm_base_url: str | None = Header(default=None),
        x_llm_api_key: str | None = Header(default=None),
        principal: GatewayPrincipal = Depends(resolve_principal),
    ) -> Any:
        t0 = time.perf_counter()
        tenant_id = principal.tenant_id
        request_id = _new_request_id(x_request_id)
        rehydrate = _parse_rehydrate_header(x_rehydrate)
        vault: BaseVault = request.app.state.vault
        audit: AuditStore = request.app.state.audit

        try:
            provider = _resolve_llm_provider(
                cfg,
                request.app.state.http_client,
                x_provider,
                base_url_override=x_llm_base_url,
                api_key_override=x_llm_api_key,
                model_override=body.model,
            )
        except ProviderError as exc:
            return JSONResponse(
                status_code=exc.status_code,
                content={"error": {"type": "provider_error", "message": str(exc)}},
            )

        # Shared salt & canonical token map across messages (stable across turns if session_id set).
        meta_session = (
            str(body.metadata.get("session_id")).strip()
            if isinstance(body.metadata, dict) and body.metadata.get("session_id")
            else None
        )
        req_salt = _resolve_session_salt(cfg, tenant_id, x_session_id or meta_session)
        canonical_map: dict[tuple[Any, str], str] = {}
        combined_token_map: dict[str, str] = {}
        all_entities: list[Any] = []
        scrubbed_messages: list[dict[str, Any]] = []
        max_risk = 0.0
        blocked_rules: list[str] = []

        for msg in body.messages:
            msg_dict = msg.model_dump(exclude_none=True)
            role = msg.role.lower()
            scan_source: ScanSource = "tool_output" if role == "tool" else "user"
            content = msg.content

            if isinstance(content, str) and content:
                inj = scan_text(
                    content,
                    source=scan_source,
                    block_threshold=cfg.injection_block_threshold,
                )
                max_risk = max(max_risk, inj.risk_score)
                if inj.blocked:
                    blocked_rules.extend(r for r in inj.matched_rules if r not in blocked_rules)
                redacted, ents, tok_map = redact_text(
                    content,
                    salt=req_salt,
                    existing_map=canonical_map,
                    redact_emails=cfg.redact_personal_emails,
                    email_allowlist_domains=cfg.email_allowlist_domains,
                    ner_provider=cfg.ner_provider,
                    ner_spacy_model=cfg.ner_spacy_model,
                )
                msg_dict["content"] = redacted
                all_entities.extend(ents)
                combined_token_map.update(tok_map)
            elif isinstance(content, list):
                new_parts: list[dict[str, Any]] = []
                for part in content:
                    if isinstance(part, dict) and part.get("type") == "text" and isinstance(part.get("text"), str):
                        raw_part = part["text"]
                        inj = scan_text(
                            raw_part,
                            source=scan_source,
                            block_threshold=cfg.injection_block_threshold,
                        )
                        max_risk = max(max_risk, inj.risk_score)
                        if inj.blocked:
                            blocked_rules.extend(r for r in inj.matched_rules if r not in blocked_rules)
                        redacted, ents, tok_map = redact_text(
                            raw_part,
                            salt=req_salt,
                            existing_map=canonical_map,
                            redact_emails=cfg.redact_personal_emails,
                            email_allowlist_domains=cfg.email_allowlist_domains,
                            ner_provider=cfg.ner_provider,
                            ner_spacy_model=cfg.ner_spacy_model,
                        )
                        new_parts.append({**part, "text": redacted})
                        all_entities.extend(ents)
                        combined_token_map.update(tok_map)
                    else:
                        new_parts.append(part)
                msg_dict["content"] = new_parts

            scrubbed_messages.append(msg_dict)

        entity_counts = _entity_counts(all_entities)
        prompt_preview = (
            _extract_prompt_preview(scrubbed_messages)
            if cfg.audit_store_redacted_prompts
            else None
        )

        if blocked_rules:
            latency_ms = round((time.perf_counter() - t0) * 1000, 3)
            await audit.record(
                tenant_id=tenant_id,
                request_id=request_id,
                endpoint="/v1/chat/completions",
                entity_counts=entity_counts,
                injection_blocked=True,
                risk_score=max_risk,
                provider=provider.name,
                latency_ms=latency_ms,
                action="blocked",
                redacted_prompt=prompt_preview,
                matched_rules=blocked_rules,
            )
            return JSONResponse(
                status_code=400,
                content={
                    "error": {
                        "type": "prompt_injection_blocked",
                        "message": "Request blocked due to detected prompt injection.",
                        "matched_rules": blocked_rules,
                    }
                },
                headers={"X-Request-Id": request_id},
            )

        if combined_token_map:
            await vault.store_mapping(tenant_id, request_id, combined_token_map)

        upstream_payload: dict[str, Any] = {
            "model": body.model,
            "messages": scrubbed_messages,
            "temperature": body.temperature,
            "max_tokens": body.max_tokens,
        }

        if not body.stream:
            try:
                completion = await provider.chat_completion(upstream_payload)
            except ProviderError as exc:
                return JSONResponse(
                    status_code=exc.status_code,
                    content={"error": {"type": "provider_error", "message": str(exc)}},
                )

            # Capture pre-rehydration (tokenized) reply before restoring vault values.
            response_preview: str | None = None
            if cfg.audit_store_redacted_prompts:
                first_choices = completion.get("choices") or []
                if first_choices and isinstance(first_choices[0], dict):
                    first_msg = first_choices[0].get("message")
                    if isinstance(first_msg, dict) and isinstance(first_msg.get("content"), str):
                        response_preview = first_msg["content"]

            if rehydrate and combined_token_map:
                for choice in completion.get("choices", []):
                    message = choice.get("message")
                    if isinstance(message, dict) and isinstance(message.get("content"), str):
                        message["content"] = await _rehydrate_text(
                            message["content"],
                            vault=vault,
                            tenant_id=tenant_id,
                            request_id=request_id,
                        )

            latency_ms = round((time.perf_counter() - t0) * 1000, 3)
            await audit.record(
                tenant_id=tenant_id,
                request_id=request_id,
                endpoint="/v1/chat/completions",
                entity_counts=entity_counts,
                injection_blocked=False,
                risk_score=max_risk,
                provider=provider.name,
                latency_ms=latency_ms,
                action="forwarded",
                redacted_prompt=prompt_preview,
                redacted_response=response_preview,
            )
            return JSONResponse(
                content=completion,
                headers={
                    "X-Request-Id": request_id,
                    "X-DPDP-Redacted-Count": str(len(all_entities)),
                },
            )

        # Streaming SSE path with split-token boundary buffering.
        async def _resolver(token: str) -> str | None:
            return await vault.get_value(tenant_id, request_id, token)

        async def _sse_generator() -> AsyncIterator[str]:
            buf = TokenStreamBuffer(rehydrate=rehydrate)
            last_meta: dict[str, Any] = {
                "id": f"chatcmpl-{uuid.uuid4().hex[:12]}",
                "object": "chat.completion.chunk",
                "created": int(time.time()),
                "model": body.model or "dpdp-gateway",
            }
            try:
                async for line in provider.chat_completion_stream(upstream_payload):
                    if not line.startswith("data:"):
                        continue
                    data_str = line[5:].strip()
                    if data_str == "[DONE]":
                        flushed = await buf.flush_async(_resolver if rehydrate else None)
                        if flushed:
                            flush_chunk = {
                                **last_meta,
                                "choices": [
                                    {
                                        "index": 0,
                                        "delta": {"content": flushed},
                                        "finish_reason": None,
                                    }
                                ],
                            }
                            yield f"data: {json.dumps(flush_chunk)}\n\n"
                        yield "data: [DONE]\n\n"
                        return

                    try:
                        chunk_obj = json.loads(data_str)
                    except json.JSONDecodeError:
                        continue

                    last_meta = {
                        "id": chunk_obj.get("id", last_meta["id"]),
                        "object": chunk_obj.get("object", "chat.completion.chunk"),
                        "created": chunk_obj.get("created", last_meta["created"]),
                        "model": chunk_obj.get("model", last_meta["model"]),
                    }

                    choices = chunk_obj.get("choices") or []
                    if not choices:
                        yield f"data: {json.dumps(chunk_obj)}\n\n"
                        continue

                    choice = choices[0]
                    delta = choice.get("delta") or {}
                    finish_reason = choice.get("finish_reason")
                    content_piece = delta.get("content")

                    if isinstance(content_piece, str):
                        safe_out = await buf.feed_async(
                            content_piece,
                            _resolver if rehydrate else None,
                        )
                        if safe_out:
                            out_chunk = {
                                **chunk_obj,
                                "choices": [
                                    {
                                        **choice,
                                        "delta": {**delta, "content": safe_out},
                                    }
                                ],
                            }
                            yield f"data: {json.dumps(out_chunk)}\n\n"
                        elif finish_reason is not None:
                            flushed = await buf.flush_async(_resolver if rehydrate else None)
                            new_delta = {k: v for k, v in delta.items() if k != "content"}
                            if flushed:
                                new_delta["content"] = flushed
                            out_chunk = {
                                **chunk_obj,
                                "choices": [{**choice, "delta": new_delta}],
                            }
                            yield f"data: {json.dumps(out_chunk)}\n\n"
                    else:
                        if finish_reason is not None:
                            flushed = await buf.flush_async(_resolver if rehydrate else None)
                            if flushed:
                                flush_chunk = {
                                    **last_meta,
                                    "choices": [
                                        {
                                            "index": choice.get("index", 0),
                                            "delta": {"content": flushed},
                                            "finish_reason": None,
                                        }
                                    ],
                                }
                                yield f"data: {json.dumps(flush_chunk)}\n\n"
                        yield f"data: {json.dumps(chunk_obj)}\n\n"

                # Upstream ended without [DONE]
                flushed = await buf.flush_async(_resolver if rehydrate else None)
                if flushed:
                    flush_chunk = {
                        **last_meta,
                        "choices": [
                            {"index": 0, "delta": {"content": flushed}, "finish_reason": None}
                        ],
                    }
                    yield f"data: {json.dumps(flush_chunk)}\n\n"
                yield "data: [DONE]\n\n"
            except ProviderError as exc:
                err_payload = {"error": {"type": "provider_error", "message": str(exc)}}
                yield f"data: {json.dumps(err_payload)}\n\n"

        latency_ms = round((time.perf_counter() - t0) * 1000, 3)
        await audit.record(
            tenant_id=tenant_id,
            request_id=request_id,
            endpoint="/v1/chat/completions",
            entity_counts=entity_counts,
            injection_blocked=False,
            risk_score=max_risk,
            provider=provider.name,
            latency_ms=latency_ms,
            action="forwarded",
            redacted_prompt=prompt_preview,
        )

        return StreamingResponse(
            _sse_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
                "X-Request-Id": request_id,
                "X-DPDP-Redacted-Count": str(len(all_entities)),
            },
        )

    @app.post("/v1/vision/ocr", response_model=VisionOCRResponse)
    async def vision_ocr(
        request: Request,
        file: UploadFile = File(...),
        redact: bool = Form(default=True),
        language: str = Form(default="en-IN"),
        x_request_id: str | None = Header(default=None),
        x_provider: str | None = Header(default=None),
        principal: GatewayPrincipal = Depends(resolve_principal),
    ) -> VisionOCRResponse:
        t0 = time.perf_counter()
        tenant_id = principal.tenant_id
        # B2-8: ignore caller redact=false on public endpoint to prevent raw receipt exfiltration.
        _ = redact
        effective_redact = True
        request_id = _new_request_id(x_request_id)

        filename = file.filename or "upload.png"
        content_type = (file.content_type or "").lower()
        if content_type not in _ALLOWED_OCR_TYPES and not filename.lower().endswith(_ALLOWED_OCR_EXTS):
            raise HTTPException(
                status_code=400,
                detail=f"Unsupported file type: {content_type or filename}. Allowed: PNG, JPG, WEBP, PDF.",
            )

        file_bytes = await file.read()
        if not file_bytes:
            raise HTTPException(status_code=400, detail="Uploaded file is empty")
        if len(file_bytes) > cfg.ocr_max_file_bytes:
            raise HTTPException(status_code=413, detail="Uploaded file exceeds max allowed size")

        try:
            vision = _resolve_vision_provider(cfg, request.app.state.http_client, x_provider)
            raw_text = await vision.extract_text(
                file_bytes,
                filename=filename,
                content_type=content_type or "application/octet-stream",
                language=language,
            )
        except ProviderError as exc:
            raise HTTPException(status_code=exc.status_code, detail=str(exc)) from exc

        redacted_text, entities, token_map = redact_text(
            raw_text,
            redact_emails=cfg.redact_personal_emails,
            email_allowlist_domains=cfg.email_allowlist_domains,
            ner_provider=cfg.ner_provider,
            ner_spacy_model=cfg.ner_spacy_model,
        )
        inj = scan_text(
            raw_text,
            source="document",
            block_threshold=cfg.injection_block_threshold,
        )

        if effective_redact and token_map:
            vault: BaseVault = request.app.state.vault
            await vault.store_mapping(tenant_id, request_id, token_map)

        latency_ms = round((time.perf_counter() - t0) * 1000, 3)
        audit: AuditStore = request.app.state.audit
        await audit.record(
            tenant_id=tenant_id,
            request_id=request_id,
            endpoint="/v1/vision/ocr",
            entity_counts=_entity_counts(entities),
            injection_blocked=inj.blocked,
            risk_score=inj.risk_score,
            provider=vision.name,
            latency_ms=latency_ms,
            action="blocked" if inj.blocked else "redacted",
            redacted_prompt=redacted_text,
            matched_rules=inj.matched_rules,
        )

        return VisionOCRResponse(
            request_id=request_id,
            raw_preview=None,
            extracted_text=redacted_text,
            redacted_text=redacted_text,
            entities=entities,
            injection=to_summary(inj),
            provider=vision.name,  # type: ignore[arg-type]
            latency_ms=latency_ms,
        )

    @app.post("/v1/vault/resolve", response_model=VaultResolveResponse)
    async def vault_resolve_endpoint(
        body: VaultResolveRequest,
        request: Request,
        x_internal_service_key: str | None = Header(default=None),
        x_tenant_id: str | None = Header(default=None),
    ) -> VaultResolveResponse:
        """Internal-only endpoint resolving vaulted tokens inside trusted write executors.

        Protected by X-Internal-Service-Key and AES-256-GCM tenant+request AAD binding.
        NEVER logs or writes resolved raw PII to /v1/audit.
        """
        expected = cfg.internal_vault_secret
        if not expected:
            raise HTTPException(
                status_code=503,
                detail="INTERNAL_VAULT_SECRET is not configured on dpdp-gateway",
            )
        if not x_internal_service_key or not secrets.compare_digest(
            x_internal_service_key.strip(), expected
        ):
            raise HTTPException(
                status_code=403,
                detail="Invalid or missing X-Internal-Service-Key",
            )
        if x_tenant_id and x_tenant_id.strip() != body.tenant_id.strip():
            raise HTTPException(
                status_code=403,
                detail="X-Tenant-Id header does not match tenant_id",
            )

        vault: BaseVault = request.app.state.vault
        resolved: dict[str, str | None] = {}
        for token in body.tokens:
            if not PII_TOKEN_PATTERN.fullmatch(token):
                resolved[token] = None
                continue
            resolved[token] = await vault.get_value(body.tenant_id, body.request_id, token)

        return VaultResolveResponse(
            tenant_id=body.tenant_id,
            request_id=body.request_id,
            resolved=resolved,
        )

    @app.get("/v1/audit", response_model=AuditResponse)
    async def audit_endpoint(
        request: Request,
        tenant_id: str | None = Query(default=None),
        limit: int = Query(default=50, ge=1, le=500),
        principal: GatewayPrincipal = Depends(resolve_principal),
    ) -> AuditResponse:
        if tenant_id and tenant_id.strip() != principal.tenant_id:
            raise HTTPException(
                status_code=403,
                detail="tenant_id query parameter does not match authenticated tenant",
            )
        audit: AuditStore = request.app.state.audit
        events = await audit.list_events(tenant_id=principal.tenant_id, limit=limit)
        return AuditResponse(events=events)

    return app


app = create_app()
