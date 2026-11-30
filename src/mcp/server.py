"""Servidor MCP Streamable HTTP (JSON-RPC 2.0) para o CapIAu-Talho."""
from __future__ import annotations

import json
import re
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple, Union

from fastapi.concurrency import run_in_threadpool
from pydantic import ValidationError

from src.db.connection import get_db
from src.db.repositories.narrative import NarrativeRepository
from src.mcp.safety import (
    TRUNCATION_HINT,
    get_max_tool_output_chars,
    neutralize_prompt_injection,
    sanitize_structured_data,
    truncate_tool_output,
)
from src.nlp.prompt_registry import PROMPT_REGISTRY, get_prompt
from src.tools import TOOL_REGISTRY, ToolExecutionContext, export_webmcp_tool_specs
from src.tools.handlers import handle_get_project_overview, handle_list_timelines

SUPPORTED_PROTOCOL_VERSIONS: Tuple[str, ...] = (
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
)
DEFAULT_PROTOCOL_VERSION = "2025-03-26"
MAX_ACTIVE_SESSIONS = 256
MAX_TERMINATED_SESSIONS = 4096

SERVER_INFO: Dict[str, str] = {
    "name": "capiau-talho",
    "version": "3.2.0",
}

PERSONA_NAMES: Tuple[str, ...] = (
    "montadora",
    "diretora",
    "sound_designer",
    "colorista",
)

_PROJECT_RESOURCE_URI_RE = re.compile(
    r"^talho://project/(?P<pid>\d+|\{project_id\})/(?P<kind>overview|themes|timelines)$"
)


@dataclass
class _MCPSession:
    session_id: str
    protocol_version: str
    client_info: Dict[str, Any]
    created_at: float
    last_seen_at: float
    initialized: bool = False


@dataclass
class MCPDispatchResult:
    """Resultado do despacho JSON-RPC 2.0 pronto para serialização HTTP ou SSE."""

    payload: Optional[Union[Dict[str, Any], List[Dict[str, Any]]]]
    status_code: int = 200
    session_id: Optional[str] = None
    is_notification: bool = False


class _RPCError(Exception):
    def __init__(self, code: int, message: str, data: Optional[Any] = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.data = data


def _rpc_result(req_id: Any, result: Dict[str, Any]) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _rpc_error(
    req_id: Any, code: int, message: str, data: Optional[Any] = None
) -> Dict[str, Any]:
    err: Dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": req_id, "error": err}


def _resolve_int_arg(
    primary: Any,
    fallback: Optional[int],
    *,
    default: Optional[int],
) -> Optional[int]:
    for candidate in (primary, fallback):
        if candidate is None or isinstance(candidate, bool):
            continue
        if isinstance(candidate, int):
            return candidate
        if isinstance(candidate, str) and candidate.strip():
            try:
                return int(candidate.strip())
            except ValueError:
                continue
    return default


_ERRO_TEXTUAL_RE = re.compile(r"^\s*(?:Erro\b|Error\b|Recusado\s*:)", re.IGNORECASE)


def _handler_reported_failure(raw_output: Any, parsed: Any) -> bool:
    """Detecta falha relatada pelo próprio handler: JSON `{"ok": false}` ou texto iniciado por 'Erro'."""
    if isinstance(parsed, dict) and parsed.get("ok") is False:
        return True
    if parsed is None and isinstance(raw_output, str) and _ERRO_TEXTUAL_RE.match(raw_output):
        return True
    return False


def _format_tool_success(raw_output: str) -> Dict[str, Any]:
    """Aplica sanitização de segurança e preenche structuredContent quando JSON dict.

    `isError` reflete o resultado do handler (o registro só informa se a tool existe).
    """
    parsed: Any = None
    if isinstance(raw_output, str):
        try:
            parsed = json.loads(raw_output)
        except (TypeError, ValueError):
            parsed = None

        if isinstance(parsed, (dict, list)):
            clean_obj = sanitize_structured_data(parsed)
            serialized = json.dumps(clean_obj, ensure_ascii=False)
            limit = get_max_tool_output_chars()
            result: Dict[str, Any] = {
                "content": [{"type": "text", "text": truncate_tool_output(serialized, limit)}],
                "isError": _handler_reported_failure(raw_output, parsed),
            }
            if len(serialized) <= limit:
                if isinstance(clean_obj, dict):
                    result["structuredContent"] = clean_obj
            else:
                # Acima do limite: sem structuredContent (que escaparia do corte) e com aviso explícito.
                result["_meta"] = _truncation_meta(len(serialized), limit)
            return result

    text = neutralize_prompt_injection(str(raw_output))
    limit = get_max_tool_output_chars()
    result = {
        "content": [{"type": "text", "text": truncate_tool_output(text, limit)}],
        "isError": _handler_reported_failure(raw_output, None),
    }
    if len(text) > limit:
        result["_meta"] = _truncation_meta(len(text), limit)
    return result


def _truncation_meta(original_chars: int, limit: int) -> Dict[str, Any]:
    return {
        "capiau/truncado": True,
        "capiau/caracteres_originais": int(original_chars),
        "capiau/limite": int(limit),
        "capiau/como_continuar": TRUNCATION_HINT,
    }


# Tools que se apoiam só em IDs explícitos (vídeo, timeline) ou na aba ao vivo:
# não precisam de projeto resolvido.
_TOOLS_SEM_PROJETO = frozenset({
    "get_transcript",
    "get_video_segments",
    "get_timeline_by_id",
    "export_timeline_otio",
})


def _tool_needs_project(name: str) -> bool:
    return name not in _TOOLS_SEM_PROJETO and not name.startswith("nle_live_")


class _ProjectResolutionError(Exception):
    pass


def _resolve_project_for_call(
    name: str,
    schema_fields: Any,
    arguments: Dict[str, Any],
    header_project_id: Optional[int],
    timeline_id: Optional[int],
) -> Tuple[Optional[int], str]:
    """Resolve o projeto de um tools/call sem cair calado no projeto 1.

    Ordem: argumento do schema -> cabeçalho/query -> projeto da timeline informada ->
    único projeto do banco. Sem nenhum deles, erro explícito (se a tool precisar de projeto).
    """
    if not _tool_needs_project(name):
        return None, "dispensado"
    if "project_id" in schema_fields:
        from_args = _resolve_int_arg(arguments.get("project_id"), None, default=None)
        if from_args is not None:
            return from_args, "argumento"
    if header_project_id is not None:
        return header_project_id, "cabecalho"
    with get_db() as conn:
        if timeline_id is not None:
            row = conn.execute(
                "SELECT project_id FROM timeline WHERE id = ?", (int(timeline_id),)
            ).fetchone()
            if row and row["project_id"] is not None:
                return int(row["project_id"]), "timeline"
        ids = [int(r["id"]) for r in conn.execute("SELECT id FROM project ORDER BY id LIMIT 2").fetchall()]
    if len(ids) == 1:
        return ids[0], "unico_projeto"
    raise _ProjectResolutionError(
        f"Projeto não informado para '{name}'. Informe o projeto pelo cabeçalho "
        "'X-Capiau-Project-Id', pela query '?project_id=' (no stdio_bridge: --project-id "
        "ou CAPIAU_PROJECT_ID)"
        + (" ou pelo argumento 'project_id'" if "project_id" in schema_fields else "")
        + (". Há mais de um projeto cadastrado; peça o ID do projeto ao usuário ou configure X-Capiau-Project-Id / --project-id." if ids else
           ". Não há projetos cadastrados.")
    )


def _read_project_themes_json(project_id: int) -> str:
    with get_db() as conn:
        themes = NarrativeRepository.get_themes(conn, project_id)
    return json.dumps(
        {"ok": True, "project_id": project_id, "count": len(themes), "themes": themes},
        ensure_ascii=False,
    )


class MCPStreamableHTTPServer:
    """Servidor MCP compatível com Streamable HTTP (JSON-RPC 2.0, sessões LRU, tools/resources/prompts)."""

    def __init__(
        self,
        *,
        max_sessions: int = MAX_ACTIVE_SESSIONS,
        max_terminated: int = MAX_TERMINATED_SESSIONS,
    ) -> None:
        self._lock = threading.Lock()
        self._max_sessions = max(1, int(max_sessions))
        self._max_terminated = max(1, int(max_terminated))
        self._sessions: "OrderedDict[str, _MCPSession]" = OrderedDict()
        self._terminated_sessions: "OrderedDict[str, None]" = OrderedDict()

    # ── Gestão de sessões (LRU + lock) ───────────────────────────────────────

    def create_session(
        self,
        protocol_version: str = DEFAULT_PROTOCOL_VERSION,
        client_info: Optional[Dict[str, Any]] = None,
    ) -> str:
        session_id = secrets.token_urlsafe(24)
        now = time.time()
        session = _MCPSession(
            session_id=session_id,
            protocol_version=protocol_version,
            client_info=dict(client_info) if isinstance(client_info, dict) else {},
            created_at=now,
            last_seen_at=now,
            initialized=False,
        )
        with self._lock:
            while len(self._sessions) >= self._max_sessions:
                self._sessions.popitem(last=False)
            self._sessions[session_id] = session
        return session_id

    def has_session(self, session_id: str) -> bool:
        if not session_id:
            return False
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                return False
            session.last_seen_at = time.time()
            self._sessions.move_to_end(session_id)
            return True

    def is_terminated(self, session_id: str) -> bool:
        if not session_id:
            return False
        with self._lock:
            return session_id in self._terminated_sessions

    def get_session(self, session_id: str) -> Optional[Dict[str, Any]]:
        if not session_id:
            return None
        with self._lock:
            session = self._sessions.get(session_id)
            if session is None:
                return None
            session.last_seen_at = time.time()
            self._sessions.move_to_end(session_id)
            return {
                "session_id": session.session_id,
                "protocol_version": session.protocol_version,
                "client_info": dict(session.client_info),
                "created_at": session.created_at,
                "last_seen_at": session.last_seen_at,
                "initialized": session.initialized,
            }

    def mark_initialized(self, session_id: Optional[str]) -> None:
        if not session_id:
            return
        with self._lock:
            session = self._sessions.get(session_id)
            if session is not None:
                session.initialized = True
                session.last_seen_at = time.time()
                self._sessions.move_to_end(session_id)

    def terminate_session(self, session_id: str) -> bool:
        if not session_id:
            return False
        with self._lock:
            if session_id in self._terminated_sessions:
                return False
            session = self._sessions.pop(session_id, None)
            if session is None:
                return False
            self._terminated_sessions[session_id] = None
            while len(self._terminated_sessions) > self._max_terminated:
                self._terminated_sessions.popitem(last=False)
            return True

    # ── Despacho JSON-RPC 2.0 ────────────────────────────────────────────────

    async def handle_payload(
        self,
        payload: Any,
        *,
        session_id: Optional[str] = None,
        profile: str = "full",
        project_id: Optional[int] = None,
        timeline_id: Optional[int] = None,
    ) -> MCPDispatchResult:
        """Processa uma mensagem JSON-RPC 2.0 única ou em lote (batch)."""
        eff_profile = profile if profile in ("lite", "full") else "full"

        if isinstance(payload, list):
            if not payload:
                return MCPDispatchResult(
                    payload=_rpc_error(None, -32600, "Invalid Request: batch vazio."),
                    status_code=200,
                    session_id=session_id,
                    is_notification=False,
                )

            responses: List[Dict[str, Any]] = []
            eff_session_id = session_id
            for item in payload:
                resp, eff_session_id = await self._dispatch_single(
                    item,
                    session_id=eff_session_id,
                    profile=eff_profile,
                    project_id=project_id,
                    timeline_id=timeline_id,
                )
                if resp is not None:
                    responses.append(resp)

            if not responses:
                return MCPDispatchResult(
                    payload=None,
                    status_code=202,
                    session_id=eff_session_id,
                    is_notification=True,
                )
            return MCPDispatchResult(
                payload=responses,
                status_code=200,
                session_id=eff_session_id,
                is_notification=False,
            )

        if not isinstance(payload, dict):
            return MCPDispatchResult(
                payload=_rpc_error(None, -32600, "Invalid Request"),
                status_code=200,
                session_id=session_id,
                is_notification=False,
            )

        resp, eff_session_id = await self._dispatch_single(
            payload,
            session_id=session_id,
            profile=eff_profile,
            project_id=project_id,
            timeline_id=timeline_id,
        )
        if resp is None:
            return MCPDispatchResult(
                payload=None,
                status_code=202,
                session_id=eff_session_id,
                is_notification=True,
            )
        return MCPDispatchResult(
            payload=resp,
            status_code=200,
            session_id=eff_session_id,
            is_notification=False,
        )

    async def _dispatch_single(
        self,
        message: Any,
        *,
        session_id: Optional[str],
        profile: str,
        project_id: Optional[int],
        timeline_id: Optional[int],
    ) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        if not isinstance(message, dict):
            return _rpc_error(None, -32600, "Invalid Request"), session_id

        has_id = "id" in message
        req_id = message.get("id")
        if has_id and (
            isinstance(req_id, bool)
            or (req_id is not None and not isinstance(req_id, (str, int)))
        ):
            return _rpc_error(None, -32600, "Invalid Request: 'id' inválido."), session_id

        if message.get("jsonrpc") != "2.0":
            return _rpc_error(req_id if has_id else None, -32600, "Invalid Request: 'jsonrpc' deve ser '2.0'."), session_id

        method = message.get("method")
        if not isinstance(method, str) or not method.strip():
            return _rpc_error(req_id if has_id else None, -32600, "Invalid Request: 'method' ausente ou inválido."), session_id

        raw_params = message.get("params")
        if "params" in message and raw_params is not None and not isinstance(raw_params, dict):
            if not has_id:
                return None, session_id
            return _rpc_error(req_id, -32602, "Invalid params: 'params' deve ser um objeto."), session_id
        params: Dict[str, Any] = dict(raw_params) if isinstance(raw_params, dict) else {}

        # Notificações JSON-RPC (sem campo "id") nunca geram payload de resposta.
        if not has_id:
            if method == "notifications/initialized":
                self.mark_initialized(session_id)
            return None, session_id

        try:
            result, new_session_id = await self._execute_method(
                method,
                params,
                session_id=session_id,
                profile=profile,
                project_id=project_id,
                timeline_id=timeline_id,
            )
            return _rpc_result(req_id, result), (new_session_id or session_id)
        except _RPCError as exc:
            return _rpc_error(req_id, exc.code, exc.message, exc.data), session_id
        except Exception as exc:
            return _rpc_error(req_id, -32603, f"Internal error: {exc}"), session_id

    async def _execute_method(
        self,
        method: str,
        params: Dict[str, Any],
        *,
        session_id: Optional[str],
        profile: str,
        project_id: Optional[int],
        timeline_id: Optional[int],
    ) -> Tuple[Dict[str, Any], Optional[str]]:
        if method == "initialize":
            return self._handle_initialize(params)

        if method == "ping":
            return {}, None

        if method == "tools/list":
            # `params.profile` só pode REDUZIR o perfil da conexão (full -> lite), nunca ampliar.
            req_profile = params.get("profile")
            eff_profile = "lite" if req_profile == "lite" else profile
            return {"tools": TOOL_REGISTRY.to_mcp_tools(profile=eff_profile)}, None

        if method == "tools/call":
            result = await self._handle_tools_call(
                params,
                profile=profile,
                project_id=project_id,
                timeline_id=timeline_id,
            )
            return result, None

        if method == "resources/list":
            return self._handle_resources_list(params, project_id=project_id), None

        if method == "resources/read":
            result = await self._handle_resources_read(
                params,
                profile=profile,
                project_id=project_id,
            )
            return result, None

        if method == "prompts/list":
            return self._handle_prompts_list(), None

        if method == "prompts/get":
            result = await self._handle_prompts_get(params, project_id=project_id)
            return result, None

        raise _RPCError(-32601, f"Método não encontrado: {method}")

    def _handle_initialize(
        self, params: Dict[str, Any]
    ) -> Tuple[Dict[str, Any], str]:
        requested = params.get("protocolVersion")
        negotiated = (
            requested
            if isinstance(requested, str) and requested in SUPPORTED_PROTOCOL_VERSIONS
            else DEFAULT_PROTOCOL_VERSION
        )
        new_session_id = self.create_session(
            protocol_version=negotiated,
            client_info=params.get("clientInfo"),
        )
        payload = {
            "protocolVersion": negotiated,
            "capabilities": {
                "tools": {"listChanged": False},
                "resources": {"subscribe": False, "listChanged": False},
                "prompts": {"listChanged": False},
            },
            "serverInfo": dict(SERVER_INFO),
        }
        return payload, new_session_id

    async def _handle_tools_call(
        self,
        params: Dict[str, Any],
        *,
        profile: str = "full",
        project_id: Optional[int],
        timeline_id: Optional[int],
    ) -> Dict[str, Any]:
        name = params.get("name")
        if not isinstance(name, str) or not name.strip():
            raise _RPCError(-32602, "Parâmetro 'name' obrigatório em tools/call.")

        raw_args = params.get("arguments")
        if raw_args is not None and not isinstance(raw_args, dict):
            raise _RPCError(-32602, "Parâmetro 'arguments' deve ser um objeto JSON.")
        arguments: Dict[str, Any] = dict(raw_args) if isinstance(raw_args, dict) else {}

        spec = TOOL_REGISTRY.get(name)
        if spec is None or "mcp" not in spec.scopes:
            raise _RPCError(-32602, f"Ferramenta desconhecida: {name}")
        eff_profile = profile if profile in ("lite", "full") else "full"
        if eff_profile not in spec.profiles:
            # O perfil é contrato de execução, não só de listagem: `lite` nunca executa tool `full`.
            raise _RPCError(
                -32602,
                f"Ferramenta '{name}' indisponível no perfil '{eff_profile}'.",
                {"profile": eff_profile, "allowed_profiles": sorted(spec.profiles)},
            )

        # Só lê do `arguments` o que o schema declara (os schemas recusam campos extras).
        schema_fields = getattr(spec.args_model, "model_fields", {}) or {}
        resolved_timeline_id = _resolve_int_arg(
            arguments.get("timeline_id") if "timeline_id" in schema_fields else None,
            timeline_id,
            default=None,
        )
        try:
            resolved_project_id, _origem = await run_in_threadpool(
                _resolve_project_for_call,
                name,
                schema_fields,
                arguments,
                project_id,
                resolved_timeline_id,
            )
        except _ProjectResolutionError as exc:
            return {
                "content": [{"type": "text", "text": neutralize_prompt_injection(str(exc))}],
                "isError": True,
            }
        if _tool_needs_project(name) and "project_id" in schema_fields and resolved_project_id is not None:
            arguments.setdefault("project_id", resolved_project_id)
        ctx = ToolExecutionContext(
            project_id=int(resolved_project_id) if resolved_project_id is not None else 0,
            timeline_id=resolved_timeline_id,
            source="mcp",
        )

        try:
            ok, raw_output = await run_in_threadpool(
                TOOL_REGISTRY.validate_and_execute,
                name,
                arguments,
                ctx,
            )
        except ValidationError as exc:
            err_text = truncate_tool_output(
                neutralize_prompt_injection(
                    f"Erro de validação nos argumentos de '{name}': {exc}"
                )
            )
            return {
                "content": [{"type": "text", "text": err_text}],
                "isError": True,
            }
        except Exception as exc:
            err_text = truncate_tool_output(
                neutralize_prompt_injection(f"Erro ao executar '{name}': {exc}")
            )
            return {
                "content": [{"type": "text", "text": err_text}],
                "isError": True,
            }

        if not ok:
            err_text = truncate_tool_output(neutralize_prompt_injection(str(raw_output)))
            return {
                "content": [{"type": "text", "text": err_text}],
                "isError": True,
            }

        return _format_tool_success(raw_output)

    def _handle_resources_list(
        self, params: Dict[str, Any], *, project_id: Optional[int]
    ) -> Dict[str, Any]:
        pid = int(_resolve_int_arg(params.get("project_id"), project_id, default=1) or 1)
        return {
            "resources": [
                {
                    "uri": f"talho://project/{pid}/overview",
                    "name": "Project Overview",
                    "description": "Resumo quantitativo do projeto (vídeos, fotos, cenas, temas, pessoas, timelines e saúde SQLite/Qdrant).",
                    "mimeType": "application/json",
                },
                {
                    "uri": f"talho://project/{pid}/themes",
                    "name": "Project Themes",
                    "description": "Lista de temas narrativos cadastrados no projeto.",
                    "mimeType": "application/json",
                },
                {
                    "uri": f"talho://project/{pid}/timelines",
                    "name": "Project Timelines",
                    "description": "Lista de timelines salvas do projeto com contagens e datas.",
                    "mimeType": "application/json",
                },
                {
                    "uri": "talho://tools/schemas",
                    "name": "Tool Schemas",
                    "description": "Esquemas JSON canônicos das ferramentas MCP e WebMCP.",
                    "mimeType": "application/json",
                },
            ]
        }

    async def _handle_resources_read(
        self,
        params: Dict[str, Any],
        *,
        profile: str,
        project_id: Optional[int],
    ) -> Dict[str, Any]:
        uri = params.get("uri")
        if not isinstance(uri, str) or not uri.strip():
            raise _RPCError(-32602, "Parâmetro 'uri' obrigatório em resources/read.")

        if uri == "talho://tools/schemas":
            payload = {
                "mcp_profile": profile,
                "mcp_tools": TOOL_REGISTRY.to_mcp_tools(profile=profile),
                "webmcp_tools": export_webmcp_tool_specs(),
            }
            json_str = truncate_tool_output(
                json.dumps(sanitize_structured_data(payload), ensure_ascii=False)
            )
            return {
                "contents": [
                    {
                        "uri": uri,
                        "mimeType": "application/json",
                        "text": json_str,
                    }
                ]
            }

        match = _PROJECT_RESOURCE_URI_RE.fullmatch(uri)
        if not match:
            raise _RPCError(-32002, f"Recurso não encontrado: {uri}")

        raw_pid = match.group("pid")
        kind = match.group("kind")
        if raw_pid == "{project_id}":
            pid = int(_resolve_int_arg(None, project_id, default=1) or 1)
        else:
            pid = int(raw_pid)

        ctx = ToolExecutionContext(project_id=pid, source="mcp")
        if kind == "overview":
            raw_json = await run_in_threadpool(
                handle_get_project_overview, {"project_id": pid}, ctx
            )
        elif kind == "themes":
            raw_json = await run_in_threadpool(_read_project_themes_json, pid)
        else:
            raw_json = await run_in_threadpool(
                handle_list_timelines, {"project_id": pid}, ctx
            )

        try:
            parsed = json.loads(raw_json)
            clean_json = json.dumps(sanitize_structured_data(parsed), ensure_ascii=False)
        except (TypeError, ValueError):
            clean_json = neutralize_prompt_injection(str(raw_json))

        return {
            "contents": [
                {
                    "uri": uri,
                    "mimeType": "application/json",
                    "text": truncate_tool_output(clean_json),
                }
            ]
        }

    def _handle_prompts_list(self) -> Dict[str, Any]:
        prompts: List[Dict[str, Any]] = []
        for nome in PERSONA_NAMES:
            prompt_id = f"persona.{nome}"
            entry = PROMPT_REGISTRY.get(prompt_id, {})
            prompts.append(
                {
                    "name": nome,
                    "description": entry.get("label", prompt_id),
                    "arguments": [
                        {
                            "name": "project_id",
                            "description": "ID opcional do projeto para resolver overrides do prompt.",
                            "required": False,
                        }
                    ],
                }
            )
        return {"prompts": prompts}

    async def _handle_prompts_get(
        self, params: Dict[str, Any], *, project_id: Optional[int]
    ) -> Dict[str, Any]:
        name = params.get("name")
        if not isinstance(name, str) or not name.strip():
            raise _RPCError(-32602, "Parâmetro 'name' obrigatório em prompts/get.")

        persona_name = name[len("persona.") :] if name.startswith("persona.") else name
        if persona_name not in PERSONA_NAMES:
            raise _RPCError(-32602, f"Prompt desconhecido: {name}")

        raw_args = params.get("arguments")
        if raw_args is not None and not isinstance(raw_args, dict):
            raise _RPCError(-32602, "Parâmetro 'arguments' deve ser um objeto JSON.")

        arg_pid = raw_args.get("project_id") if isinstance(raw_args, dict) else None
        resolved_pid = _resolve_int_arg(arg_pid, project_id, default=None)
        prompt_id = f"persona.{persona_name}"

        texto = await run_in_threadpool(get_prompt, prompt_id, project_id=resolved_pid)
        entry = PROMPT_REGISTRY.get(prompt_id, {})
        return {
            "description": entry.get("label", prompt_id),
            "messages": [
                {
                    "role": "user",
                    "content": {
                        "type": "text",
                        "text": neutralize_prompt_injection(texto),
                    },
                }
            ],
        }


MCP_SERVER = MCPStreamableHTTPServer()
