from __future__ import annotations

import json
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse
from mcp.server.transport_security import TransportSecuritySettings

from app.auth import (
    authenticate_headers,
    bind_auth_context,
    get_request_context,
    reset_auth_context,
)
from app.chat_tools import prepare_chat_turn
from app.config import get_settings
from app.db import get_store
from app.gateway_client import GatewayError, get_gateway_client
from app.graph import get_runner
from app.mcp_server import create_mcp_server
from app.policy import PolicyDeniedError
from app.schemas import (
    ChatPrepareRequest,
    ChatPrepareResponse,
    CreateRunRequest,
    HealthResponse,
    RequestContext,
    ResumeRunRequest,
    RunResponse,
    TenantAgentConfigResponse,
    TenantAgentConfigUpdateRequest,
)
from app.tenant_config import get_effective_tenant_config_record, normalize_tenant_config
from app.tools.read import mask_customer_view, mask_ticket_view


class _MCPMountProxy:
    """ASGI proxy with authentication + ContextVar tenant binding (B2-3)."""

    def __init__(self) -> None:
        self.app: Any = None

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if self.app is None:
            response = JSONResponse(
                status_code=503, content={"error": "MCP session manager not started."}
            )
            await response(scope, receive, send)
            return

        raw_headers = {
            k.decode("latin-1").lower(): v.decode("latin-1")
            for k, v in scope.get("headers") or []
        }
        try:
            ctx = authenticate_headers(
                authorization=raw_headers.get("authorization"),
                x_tenant_id=raw_headers.get("x-tenant-id"),
                x_user_id=raw_headers.get("x-user-id"),
                x_user_role=raw_headers.get("x-user-role"),
                x_request_id=raw_headers.get("x-request-id"),
            )
        except HTTPException as exc:
            response = JSONResponse(
                status_code=exc.status_code,
                content={"error": {"type": "unauthorized", "message": str(exc.detail)}},
            )
            await response(scope, receive, send)
            return

        tokens = bind_auth_context(ctx.tenant_id, ctx.user_id, ctx.role)
        try:
            await self.app(scope, receive, send)
        finally:
            reset_auth_context(tokens)


def create_app() -> FastAPI:
    settings = get_settings()
    mcp_proxy = _MCPMountProxy()

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        server = create_mcp_server()
        mcp_http_app = server.streamable_http_app(
            streamable_http_path="/",
            stateless_http=True,
            json_response=True,
            transport_security=TransportSecuritySettings(
                enable_dns_rebinding_protection=True,
                allowed_hosts=settings.mcp_allowed_hosts,
            ),
        )
        mcp_proxy.app = mcp_http_app
        async with server.session_manager.run():
            yield
        await get_gateway_client().aclose()
        mcp_proxy.app = None

    app = FastAPI(
        title="SetuKavach Ops Agent",
        version="0.1.0",
        description=(
            "Multi-tenant B2B Fintech & D2C Order/Refund Ops Agent powered by LangGraph HITL, "
            "MCP streamable-http, and DPDP Gateway."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.allowed_origins,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.exception_handler(PolicyDeniedError)
    async def _policy_denied_handler(_request: Request, exc: PolicyDeniedError) -> JSONResponse:
        return JSONResponse(
            status_code=403,
            content={
                "error": {
                    "type": "policy_denied",
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )

    @app.exception_handler(GatewayError)
    async def _gateway_error_handler(_request: Request, exc: GatewayError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "type": exc.error_type,
                    "message": exc.message,
                    "details": exc.details,
                }
            },
        )

    def resolve_tenant_id(ctx: RequestContext, explicit_tenant_id: str | None) -> str:
        # Strict server-derived tenant_id (B2-2): caller params can never override ctx.tenant_id.
        if explicit_tenant_id and explicit_tenant_id.strip() != ctx.tenant_id:
            raise HTTPException(
                status_code=403,
                detail="Tenant mismatch between authenticated principal and request parameter.",
            )
        return ctx.tenant_id

    @app.get("/healthz", response_model=HealthResponse)
    async def healthz() -> HealthResponse:
        gateway_status = "ok"
        try:
            await get_gateway_client().healthz()
        except Exception:
            gateway_status = "error"

        store = get_store()
        overall = "ok" if gateway_status == "ok" else "degraded"
        return HealthResponse(
            status=overall,  # type: ignore[arg-type]
            gateway=gateway_status,  # type: ignore[arg-type]
            db=store.backend_name,  # type: ignore[arg-type]
            mcp="mounted",
        )

    @app.get("/v1/tickets")
    async def list_tickets_endpoint(
        tenant_id: str | None = Query(default=None),
        status: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> dict[str, Any]:
        resolved_tenant = resolve_tenant_id(ctx, tenant_id)
        tickets = [
            mask_ticket_view(t)
            for t in get_store().list_tickets(resolved_tenant, status=status)
        ]
        return {"tickets": tickets}

    @app.get("/v1/tickets/{ticket_id}")
    async def get_ticket_endpoint(
        ticket_id: str,
        tenant_id: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> dict[str, Any]:
        resolved_tenant = resolve_tenant_id(ctx, tenant_id)
        store = get_store()
        ticket = store.get_ticket(resolved_tenant, ticket_id)
        if ticket is None:
            raise HTTPException(status_code=404, detail=f"Ticket '{ticket_id}' not found.")
        order = store.get_order(resolved_tenant, ticket["order_id"])
        customer = store.get_customer(resolved_tenant, ticket["customer_id"])
        return {
            "ticket": mask_ticket_view(ticket),
            "order": order,
            "customer": mask_customer_view(customer) if customer else None,
        }

    @app.post("/v1/runs", response_model=RunResponse)
    async def create_run_endpoint(
        body: CreateRunRequest,
        ctx: RequestContext = Depends(get_request_context),
    ) -> RunResponse:
        resolved_tenant = resolve_tenant_id(ctx, body.tenant_id)
        try:
            return await get_runner().start_run(
                tenant_id=resolved_tenant,
                ticket_id=body.ticket_id,
                user_id=ctx.user_id,
                role=ctx.role,
                request_id=ctx.request_id,
                user_message=body.user_message,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.get("/v1/runs")
    async def list_runs_endpoint(
        tenant_id: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> dict[str, Any]:
        resolved_tenant = resolve_tenant_id(ctx, tenant_id)
        runs = get_runner().list_runs(tenant_id=resolved_tenant)
        return {"runs": [r.model_dump() for r in runs]}

    @app.get("/v1/runs/{run_id}", response_model=RunResponse)
    async def get_run_endpoint(
        run_id: str,
        tenant_id: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> RunResponse:
        resolved_tenant = resolve_tenant_id(ctx, tenant_id)
        run = get_runner().get_run(tenant_id=resolved_tenant, run_id=run_id)
        if run is None:
            raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")
        return run

    @app.get("/v1/runs/{run_id}/stream")
    async def stream_run_endpoint(
        run_id: str,
        tenant_id: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> StreamingResponse:
        """Stream Zero-PII agent handoffs and trace events via Server-Sent Events."""
        resolved_tenant = resolve_tenant_id(ctx, tenant_id)
        run = get_runner().get_run(tenant_id=resolved_tenant, run_id=run_id)
        if run is None:
            raise HTTPException(status_code=404, detail=f"Run '{run_id}' not found.")

        async def _events():
            payload = run.model_dump()
            for handoff in payload.get("handoffs") or []:
                yield f"data: {json.dumps({'kind': 'handoff', 'handoff': handoff})}\n\n"
            for step in payload.get("trace") or []:
                yield f"data: {json.dumps({'kind': 'trace', 'step': step})}\n\n"
            yield (
                "data: "
                + json.dumps(
                    {
                        "kind": "snapshot",
                        "run_id": payload["run_id"],
                        "status": payload["status"],
                        "active_agent": payload.get("active_agent"),
                        "autonomy_decision": payload.get("autonomy_decision"),
                    }
                )
                + "\n\n"
            )
            yield "data: [DONE]\n\n"

        return StreamingResponse(
            _events(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    @app.post("/v1/runs/{run_id}/resume", response_model=RunResponse)
    async def resume_run_endpoint(
        run_id: str,
        body: ResumeRunRequest,
        tenant_id: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> RunResponse:
        resolved_tenant = resolve_tenant_id(ctx, body.tenant_id or tenant_id)
        try:
            return await get_runner().resume_run(
                tenant_id=resolved_tenant,
                run_id=run_id,
                decision=body.decision,
                user_id=ctx.user_id,
                role=ctx.role,
                comment=body.comment,
            )
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @app.post("/v1/chat/prepare", response_model=ChatPrepareResponse)
    async def chat_prepare_endpoint(
        body: ChatPrepareRequest,
        ctx: RequestContext = Depends(get_request_context),
    ) -> ChatPrepareResponse:
        resolved_tenant = resolve_tenant_id(ctx, body.tenant_id)
        scoped_ctx = ctx.model_copy(update={"tenant_id": resolved_tenant})
        result = await prepare_chat_turn(
            scoped_ctx,
            body.message,
            recent_messages=body.recent_messages,
            session_id=body.session_id,
            messages=[m.model_dump() for m in body.messages],
            active_order_id=body.active_order_id,
            active_ticket_id=body.active_ticket_id,
            active_run_id=body.active_run_id,
        )
        return ChatPrepareResponse.model_validate(result)

    @app.get("/v1/agents/config", response_model=TenantAgentConfigResponse)
    async def get_agent_config_endpoint(
        tenant_id: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> TenantAgentConfigResponse:
        resolved_tenant = resolve_tenant_id(ctx, tenant_id)
        return TenantAgentConfigResponse.model_validate(
            get_effective_tenant_config_record(resolved_tenant)
        )

    @app.put("/v1/agents/config", response_model=TenantAgentConfigResponse)
    async def put_agent_config_endpoint(
        body: TenantAgentConfigUpdateRequest,
        ctx: RequestContext = Depends(get_request_context),
    ) -> TenantAgentConfigResponse:
        if ctx.role != "approver":
            raise HTTPException(
                status_code=403,
                detail="Only approver/manager role may update tenant agent configuration.",
            )
        resolved_tenant = resolve_tenant_id(ctx, body.tenant_id)
        normalized = normalize_tenant_config(body.config)
        saved = get_store().save_tenant_config(resolved_tenant, normalized)
        return TenantAgentConfigResponse(
            tenant_id=resolved_tenant,
            config=normalized,
            has_override=True,
            updated_at=saved.get("updated_at"),
        )

    @app.delete("/v1/agents/config", response_model=TenantAgentConfigResponse)
    async def delete_agent_config_endpoint(
        tenant_id: str | None = Query(default=None),
        ctx: RequestContext = Depends(get_request_context),
    ) -> TenantAgentConfigResponse:
        if ctx.role != "approver":
            raise HTTPException(
                status_code=403,
                detail="Only approver/manager role may reset tenant agent configuration.",
            )
        resolved_tenant = resolve_tenant_id(ctx, tenant_id)
        get_store().delete_tenant_config(resolved_tenant)
        return TenantAgentConfigResponse.model_validate(
            get_effective_tenant_config_record(resolved_tenant)
        )

    @app.get("/v1/evals/latest")
    async def get_latest_evals() -> dict[str, Any]:
        report_path = get_settings().eval_report_path
        if not report_path.exists():
            raise HTTPException(
                status_code=404,
                detail=f"Eval report not found at {report_path}",
            )
        try:
            return json.loads(report_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError) as exc:
            raise HTTPException(
                status_code=500,
                detail=f"Failed to read eval report: {exc}",
            ) from exc

    # Mount real MCP streamable-http server at /mcp
    app.mount("/mcp", mcp_proxy)

    return app


app = create_app()
