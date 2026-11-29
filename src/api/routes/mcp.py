"""Rotas FastAPI para o servidor MCP Streamable HTTP (`/mcp`) e catálogo `/api/tools/schemas`."""
from __future__ import annotations

import asyncio
import json
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel

from src.api.security import (
    is_loopback_client,
    require_local_auth,
    validate_local_host_and_origin,
)
from src.mcp.server import MCP_SERVER
from src.mcp.ui_bridge import UI_BRIDGE
from src.tools import TOOL_REGISTRY, export_webmcp_tool_specs

router = APIRouter(tags=["MCP & Tool Registry"])


def _parse_optional_int(raw: Optional[str]) -> Optional[int]:
    if raw is None:
        return None
    cleaned = raw.strip()
    if not cleaned:
        return None
    try:
        return int(cleaned)
    except ValueError:
        return None


def _resolve_profile(request: Request) -> str:
    raw = (
        request.query_params.get("profile")
        or request.headers.get("x-talho-profile")
        or "full"
    ).strip().lower()
    return raw if raw in ("lite", "full") else "full"


def _payload_has_initialize(payload: Any) -> bool:
    if isinstance(payload, dict):
        return payload.get("method") == "initialize"
    if isinstance(payload, list):
        return any(
            isinstance(item, dict) and item.get("method") == "initialize"
            for item in payload
        )
    return False


def _wants_sse(request: Request) -> bool:
    if request.query_params.get("sse") == "1":
        return True
    accept = (request.headers.get("accept") or "").lower()
    return "text/event-stream" in accept and "application/json" not in accept


@router.post("/mcp", dependencies=[Depends(require_local_auth)])
async def mcp_post_endpoint(request: Request):
    """Recebe requisições e notificações JSON-RPC 2.0 via Streamable HTTP MCP."""
    session_id = (request.headers.get("mcp-session-id") or "").strip() or None
    profile = _resolve_profile(request)
    project_id = _parse_optional_int(
        request.query_params.get("project_id")
        or request.headers.get("x-capiau-project-id")
    )
    timeline_id = _parse_optional_int(
        request.query_params.get("timeline_id")
        or request.headers.get("x-capiau-timeline-id")
    )

    raw_body = await request.body()
    try:
        payload = json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return JSONResponse(
            status_code=400,
            content={
                "jsonrpc": "2.0",
                "id": None,
                "error": {"code": -32700, "message": "Parse error: JSON inválido."},
            },
        )

    if session_id is not None:
        if MCP_SERVER.is_terminated(session_id):
            raise HTTPException(
                status_code=404,
                detail="Sessão MCP encerrada.",
            )
        if not MCP_SERVER.has_session(session_id) and not _payload_has_initialize(payload):
            raise HTTPException(
                status_code=404,
                detail="Sessão MCP desconhecida ou expirada.",
            )

    result = await MCP_SERVER.handle_payload(
        payload,
        session_id=session_id,
        profile=profile,
        project_id=project_id,
        timeline_id=timeline_id,
    )

    headers: Dict[str, str] = {}
    if result.session_id:
        headers["Mcp-Session-Id"] = result.session_id

    if result.is_notification:
        return Response(status_code=202, headers=headers)

    if _wants_sse(request):
        encoded = json.dumps(result.payload, ensure_ascii=False)

        async def _single_message_stream():
            yield f"event: message\ndata: {encoded}\n\n"

        sse_headers = {"Cache-Control": "no-cache", **headers}
        return StreamingResponse(
            _single_message_stream(),
            status_code=result.status_code,
            media_type="text/event-stream",
            headers=sse_headers,
        )

    return JSONResponse(
        content=result.payload,
        status_code=result.status_code,
        headers=headers,
    )


@router.get("/mcp", dependencies=[Depends(require_local_auth)])
async def mcp_get_endpoint(request: Request):
    """Abre stream SSE de escuta do protocolo Streamable HTTP MCP quando Accept inclui text/event-stream."""
    accept = (request.headers.get("accept") or "").lower()
    if "text/event-stream" not in accept:
        raise HTTPException(
            status_code=405,
            detail="Método GET exige Accept: text/event-stream; use POST /mcp para JSON-RPC.",
        )

    session_id = (request.headers.get("mcp-session-id") or "").strip() or None
    if session_id is not None:
        if MCP_SERVER.is_terminated(session_id) or not MCP_SERVER.has_session(session_id):
            raise HTTPException(
                status_code=404,
                detail="Sessão MCP não encontrada ou encerrada.",
            )

    once = request.query_params.get("once") == "1"
    headers: Dict[str, str] = {"Cache-Control": "no-cache"}
    if session_id:
        headers["Mcp-Session-Id"] = session_id

    async def _sse_stream():
        yield ": connected\n\n"
        if once:
            return
        while True:
            if await request.is_disconnected():
                break
            await asyncio.sleep(0.5)

    return StreamingResponse(
        _sse_stream(),
        media_type="text/event-stream",
        headers=headers,
    )


@router.delete("/mcp", dependencies=[Depends(require_local_auth)])
async def mcp_delete_endpoint(request: Request):
    """Encerra explicitamente uma sessão MCP ativa via Mcp-Session-Id."""
    session_id = (request.headers.get("mcp-session-id") or "").strip()
    if not session_id:
        raise HTTPException(
            status_code=400,
            detail="Cabeçalho Mcp-Session-Id obrigatório.",
        )
    if not MCP_SERVER.terminate_session(session_id):
        raise HTTPException(
            status_code=404,
            detail="Sessão MCP não encontrada ou já encerrada.",
        )
    return Response(status_code=204)


@router.get("/api/tools/schemas")
def get_tools_schemas(request: Request):
    """Retorna os schemas JSON canônicos das ferramentas MCP e WebMCP para clientes locais."""
    validate_local_host_and_origin(request)
    if not is_loopback_client(request):
        raise HTTPException(
            status_code=403,
            detail="Acesso restrito a clientes loopback locais.",
        )
    profile = _resolve_profile(request)
    return {
        "mcp_profile": profile,
        "mcp_tools": TOOL_REGISTRY.to_mcp_tools(profile=profile),
        "webmcp_tools": export_webmcp_tool_specs(),
    }


class _UIAckPayload(BaseModel):
    req_id: str
    result: Dict[str, Any]


@router.get("/api/mcp/ui-status", dependencies=[Depends(require_local_auth)])
def get_mcp_ui_status():
    """Retorna quantas abas do editor estão conectadas ao barramento SSE ao vivo."""
    return UI_BRIDGE.status()


@router.get("/api/mcp/ui-events", dependencies=[Depends(require_local_auth)])
async def mcp_ui_events_stream(request: Request):
    """Stream SSE de comandos MCP ao vivo para a aba aberta do editor."""
    once = request.query_params.get("once") == "1"
    loop = asyncio.get_running_loop()
    client_id, queue = UI_BRIDGE.subscribe(loop)

    async def _stream():
        try:
            yield ": connected\n\n"
            # A aba guarda o próprio client_id para avisar foco (POST /api/mcp/ui-focus).
            hello = json.dumps({"client_id": client_id}, ensure_ascii=False)
            yield f"event: hello\ndata: {hello}\n\n"
            if once:
                return
            while True:
                if await request.is_disconnected():
                    break
                try:
                    cmd = await asyncio.wait_for(queue.get(), timeout=15.0)
                    encoded = json.dumps(cmd, ensure_ascii=False)
                    yield f"event: mcp_command\ndata: {encoded}\n\n"
                except asyncio.TimeoutError:
                    yield ": ping\n\n"
        finally:
            UI_BRIDGE.unsubscribe(client_id)

    return StreamingResponse(
        _stream(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


class _UIFocusPayload(BaseModel):
    client_id: str


@router.post("/api/mcp/ui-focus", dependencies=[Depends(require_local_auth)])
def post_mcp_ui_focus(payload: _UIFocusPayload):
    """A aba que ganhou foco/visibilidade passa a ser o destino único dos comandos ao vivo."""
    marked = UI_BRIDGE.mark_active(payload.client_id)
    return {"ok": marked, "client_id": payload.client_id, **UI_BRIDGE.status()}


@router.post("/api/mcp/ui-ack", dependencies=[Depends(require_local_auth)])
def post_mcp_ui_ack(payload: _UIAckPayload):
    """Recebe confirmação de execução enviada pela aba do navegador após um evento mcp_command."""
    resolved = UI_BRIDGE.resolve_ack(payload.req_id, payload.result)
    return {"ok": True, "resolved": resolved, "req_id": payload.req_id}
