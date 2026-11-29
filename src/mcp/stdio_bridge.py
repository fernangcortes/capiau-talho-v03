"""Ponte MCP stdio <-> Streamable HTTP para o CapIAu-Talho.

Permite que clientes MCP baseados em stdio (Claude Code, Antigravity, Hermes Agent,
Cursor, Gemini CLI, dsh) se conectem ao servidor FastAPI/MCP em execucao do
CapIAu-Talho, preservando autenticacao local (.local_token) e compartilhando a
instancia unica do Qdrant embutido sem conflito de lock em disco.

Usa exclusivamente a biblioteca padrao do Python para boot instantaneo.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Optional

DEFAULT_MCP_URL = "http://127.0.0.1:8000/mcp"
DEFAULT_PROFILE = "full"
DEFAULT_TIMEOUT = 120.0
REPO_ROOT_PLACEHOLDER = "<CAPIAU_REPO_ROOT>"

REPO_ROOT = Path(__file__).resolve().parents[2]
CONFIGS_DIR = Path(__file__).resolve().parent / "configs"

CONFIG_TEMPLATES = {
    "claude": "claude_code.mcp.json",
    "antigravity": "antigravity.mcp.json",
    "hermes": "hermes_agent.yaml",
    "cursor": "cursor.mcp.json",
    "gemini": "gemini_cli.settings.json",
    "dsh": "dsh.cordis.patch.yml",
}

_RECOVER_ID_RE = re.compile(r'"id"\s*:\s*("([^"\\]|\\.)*"|-?\d+|null)')


def configure_utf8_streams() -> None:
    """Forca UTF-8 com errors='replace' em stdin/stdout/stderr (seguro no Windows cp1252)."""
    for stream in (sys.stdin, sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if callable(reconfigure):
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except (AttributeError, OSError, ValueError):
                pass


def _env_int(name: str) -> Optional[int]:
    raw = (os.getenv(name) or "").strip()
    if not raw:
        return None
    try:
        return int(raw)
    except ValueError:
        return None


def derive_base_url(mcp_url: str) -> str:
    """Extrai esquema + host:porta (base_url) a partir da URL do endpoint MCP."""
    parsed = urllib.parse.urlsplit(mcp_url)
    if not parsed.scheme or not parsed.netloc:
        raise ValueError(f"URL MCP invalida: {mcp_url!r}")
    return f"{parsed.scheme}://{parsed.netloc}"


def build_mcp_post_url(mcp_url: str, profile: Optional[str]) -> str:
    """Anexa ou atualiza ?profile=... na URL MCP quando um perfil esta definido."""
    if not profile:
        return mcp_url
    parsed = urllib.parse.urlsplit(mcp_url)
    query_pairs = [
        (k, v) for k, v in urllib.parse.parse_qsl(parsed.query, keep_blank_values=True) if k != "profile"
    ]
    query_pairs.append(("profile", profile))
    new_query = urllib.parse.urlencode(query_pairs)
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, parsed.path, new_query, parsed.fragment))


def candidate_token_paths(repo_root: Path = REPO_ROOT) -> list[Path]:
    """Retorna caminhos candidatos de .local_token em ordem de prioridade."""
    paths: list[Path] = []
    db_path_raw = (os.getenv("CAPIAU_DB_PATH") or "").strip()
    if db_path_raw:
        db_path = Path(db_path_raw)
        if not db_path.is_absolute():
            db_path = repo_root / db_path
        paths.append(db_path.parent / ".local_token")
    default_path = repo_root / "data" / ".local_token"
    if default_path not in paths:
        paths.append(default_path)
    return paths


def read_local_token_file(repo_root: Path = REPO_ROOT) -> Optional[str]:
    """Le o arquivo .local_token se existir e nao estiver vazio."""
    for path in candidate_token_paths(repo_root):
        try:
            if path.is_file():
                token = path.read_text(encoding="utf-8", errors="replace").strip()
                if token:
                    return token
        except OSError:
            continue
    return None


def fetch_local_token_endpoint(base_url: str, timeout: float = 5.0) -> Optional[str]:
    """Consulta GET <base_url>/api/auth/local-token para obter o token local ativo."""
    url = f"{base_url.rstrip('/')}/api/auth/local-token"
    req = urllib.request.Request(
        url,
        method="GET",
        headers={"Accept": "application/json, text/plain"},
    )
    try:
        with urllib.request.urlopen(req, timeout=min(timeout, 10.0)) as resp:
            raw = resp.read().decode("utf-8", errors="replace").strip()
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError):
        return None

    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return raw

    if isinstance(parsed, str):
        return parsed.strip() or None
    if isinstance(parsed, dict):
        for key in ("token", "local_token", "access_token"):
            val = parsed.get(key)
            if isinstance(val, str) and val.strip():
                return val.strip()
    return None


class TokenManager:
    """Resolve e renova o token local do CapIAu-Talho sob demanda."""

    def __init__(
        self,
        base_url: str,
        cli_token: Optional[str] = None,
        repo_root: Path = REPO_ROOT,
        timeout: float = 10.0,
    ) -> None:
        self.base_url = base_url
        self.cli_token = (cli_token or "").strip() or None
        self.repo_root = repo_root
        self.timeout = timeout
        self._cached_token: Optional[str] = None
        self.last_source: Optional[str] = None

    def get_token(self, force_refresh: bool = False) -> Optional[str]:
        """Retorna o token atual, seguindo a ordem: CLI -> env -> .local_token -> endpoint."""
        if not force_refresh and self._cached_token:
            return self._cached_token

        previous = self._cached_token

        if force_refresh:
            endpoint_token = fetch_local_token_endpoint(self.base_url, timeout=self.timeout)
            if endpoint_token and endpoint_token != previous:
                self._cached_token = endpoint_token
                self.last_source = "endpoint"
                return self._cached_token

            file_token = read_local_token_file(self.repo_root)
            if file_token and file_token != previous:
                self._cached_token = file_token
                self.last_source = "file"
                return self._cached_token

            if endpoint_token:
                self._cached_token = endpoint_token
                self.last_source = "endpoint"
                return self._cached_token
            if file_token:
                self._cached_token = file_token
                self.last_source = "file"
                return self._cached_token
        else:
            if self.cli_token:
                self._cached_token = self.cli_token
                self.last_source = "cli"
                return self._cached_token

            env_token = (os.getenv("CAPIAU_LOCAL_TOKEN") or "").strip()
            if env_token:
                self._cached_token = env_token
                self.last_source = "env"
                return self._cached_token

            file_token = read_local_token_file(self.repo_root)
            if file_token:
                self._cached_token = file_token
                self.last_source = "file"
                return self._cached_token

            endpoint_token = fetch_local_token_endpoint(self.base_url, timeout=self.timeout)
            if endpoint_token:
                self._cached_token = endpoint_token
                self.last_source = "endpoint"
                return self._cached_token

        env_token = (os.getenv("CAPIAU_LOCAL_TOKEN") or "").strip()
        if env_token:
            self._cached_token = env_token
            self.last_source = "env"
            return self._cached_token

        if self.cli_token:
            self._cached_token = self.cli_token
            self.last_source = "cli"
            return self._cached_token

        self._cached_token = None
        self.last_source = None
        return None


def _write_stdout_line(text: str) -> None:
    sys.stdout.write(text + "\n")
    sys.stdout.flush()


def _write_json_line(obj: Any) -> None:
    _write_stdout_line(json.dumps(obj, ensure_ascii=False))


def _write_stderr(msg: str) -> None:
    sys.stderr.write(f"[capiau-mcp-bridge] {msg}\n")
    sys.stderr.flush()


def _recover_json_id(raw_line: str) -> Any:
    match = _RECOVER_ID_RE.search(raw_line)
    if not match:
        return None
    try:
        return json.loads(match.group(1))
    except json.JSONDecodeError:
        return None


def _jsonrpc_error(msg_id: Any, code: int, message: str, data: Any = None) -> dict[str, Any]:
    err: dict[str, Any] = {"code": code, "message": message}
    if data is not None:
        err["data"] = data
    return {"jsonrpc": "2.0", "id": msg_id, "error": err}


def _emit_error_for_payload(payload: Any, code: int, message: str, data: Any = None) -> None:
    if isinstance(payload, dict):
        if "id" in payload:
            _write_json_line(_jsonrpc_error(payload["id"], code, message, data=data))
    elif isinstance(payload, list):
        responses = [
            _jsonrpc_error(item["id"], code, message, data=data)
            for item in payload
            if isinstance(item, dict) and "id" in item
        ]
        if responses:
            _write_json_line(responses)


def _emit_sse_stream(resp: Any) -> None:
    """Le stream text/event-stream e emite uma linha JSON por evento data: no stdout."""
    data_lines: list[str] = []

    def flush_event() -> None:
        if not data_lines:
            return
        joined = "\n".join(data_lines).strip()
        data_lines.clear()
        if not joined or joined == "[DONE]":
            return
        try:
            parsed = json.loads(joined)
        except json.JSONDecodeError:
            _write_stdout_line(" ".join(joined.splitlines()))
            return
        _write_json_line(parsed)

    while True:
        raw_bytes = resp.readline()
        if not raw_bytes:
            break
        line = raw_bytes.decode("utf-8", errors="replace").rstrip("\r\n")
        if line == "":
            flush_event()
            continue
        if line.startswith(":"):
            continue
        if line.startswith("data:"):
            payload_part = line[6:] if line.startswith("data: ") else line[5:]
            data_lines.append(payload_part)
    flush_event()


class CapiauMcpBridge:
    """Encaminha mensagens JSON-RPC entre stdio e o endpoint Streamable HTTP do CapIAu-Talho."""

    def __init__(
        self,
        mcp_url: str,
        profile: Optional[str] = DEFAULT_PROFILE,
        token: Optional[str] = None,
        project_id: Optional[int] = None,
        timeline_id: Optional[int] = None,
        timeout: float = DEFAULT_TIMEOUT,
        repo_root: Path = REPO_ROOT,
    ) -> None:
        self.base_url = derive_base_url(mcp_url)
        self.post_url = build_mcp_post_url(mcp_url, profile)
        self.profile = profile
        self.project_id = project_id
        self.timeline_id = timeline_id
        self.timeout = timeout
        self.token_manager = TokenManager(
            base_url=self.base_url,
            cli_token=token,
            repo_root=repo_root,
            timeout=timeout,
        )
        self.session_id: Optional[str] = None

    def _build_headers(self, token: Optional[str], include_body_headers: bool = True) -> dict[str, str]:
        headers: dict[str, str] = {
            "Accept": "application/json, text/event-stream",
        }
        if include_body_headers:
            headers["Content-Type"] = "application/json"
        if token:
            headers["Authorization"] = f"Bearer {token}"
            headers["X-Capiau-Token"] = token
        if self.session_id:
            headers["Mcp-Session-Id"] = self.session_id
        if self.project_id is not None:
            headers["X-Capiau-Project-Id"] = str(self.project_id)
        if self.timeline_id is not None:
            headers["X-Capiau-Timeline-Id"] = str(self.timeline_id)
        return headers

    def _post_once(self, body: bytes, token: Optional[str]) -> urllib.response.addinfourl:
        req = urllib.request.Request(
            self.post_url,
            data=body,
            method="POST",
            headers=self._build_headers(token, include_body_headers=True),
        )
        return urllib.request.urlopen(req, timeout=self.timeout)

    def forward_message(self, raw_line: str) -> None:
        """Processa uma linha JSON-RPC vinda do stdin e encaminha ao servidor MCP."""
        try:
            payload = json.loads(raw_line)
        except json.JSONDecodeError as exc:
            recovered_id = _recover_json_id(raw_line)
            _write_json_line(
                _jsonrpc_error(
                    recovered_id,
                    -32700,
                    f"Parse error: JSON invalido na entrada stdio ({exc.msg}).",
                )
            )
            return

        if not isinstance(payload, (dict, list)):
            _write_json_line(
                _jsonrpc_error(
                    None,
                    -32600,
                    "Invalid Request: payload JSON-RPC deve ser objeto ou lista.",
                )
            )
            return

        body = raw_line.encode("utf-8")
        token = self.token_manager.get_token(force_refresh=False)

        try:
            try:
                resp = self._post_once(body, token)
            except urllib.error.HTTPError as exc:
                if exc.code == 401:
                    exc.close()
                    refreshed_token = self.token_manager.get_token(force_refresh=True)
                    resp = self._post_once(body, refreshed_token)
                else:
                    raise
        except urllib.error.HTTPError as exc:
            err_body = ""
            try:
                err_body = exc.read().decode("utf-8", errors="replace").strip()
            except OSError:
                pass
            finally:
                exc.close()

            if err_body:
                try:
                    parsed_err = json.loads(err_body)
                    if isinstance(parsed_err, dict) and "jsonrpc" in parsed_err and "error" in parsed_err:
                        if "id" not in parsed_err and isinstance(payload, dict) and "id" in payload:
                            parsed_err["id"] = payload["id"]
                        if isinstance(payload, dict) and "id" in payload:
                            _write_json_line(parsed_err)
                        return
                except json.JSONDecodeError:
                    pass

            _write_stderr(f"HTTP {exc.code} ao chamar {self.post_url}: {err_body or exc.reason}")
            _emit_error_for_payload(
                payload,
                -32000,
                f"Erro HTTP {exc.code} do servidor MCP CapIAu-Talho: {exc.reason}",
                data={"status": exc.code, "detail": err_body} if err_body else {"status": exc.code},
            )
            return
        except (urllib.error.URLError, ConnectionRefusedError, TimeoutError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            msg = (
                f"Nao foi possivel conectar ao servidor CapIAu-Talho em {self.post_url} ({reason}). "
                "O CapIAu-Talho precisa estar rodando para compartilhar a instancia unica do Qdrant "
                "embutido sem erro de lock."
            )
            _write_stderr(msg)
            _emit_error_for_payload(payload, -32000, msg)
            return

        with resp:
            new_session_id = resp.headers.get("Mcp-Session-Id")
            if new_session_id:
                self.session_id = new_session_id.strip()

            status = getattr(resp, "status", resp.getcode())
            if status == 202:
                return

            content_type = (resp.headers.get("Content-Type") or "").lower()
            if "text/event-stream" in content_type:
                _emit_sse_stream(resp)
                return

            raw_resp = resp.read().decode("utf-8", errors="replace").strip()
            if not raw_resp:
                return

            try:
                parsed_resp = json.loads(raw_resp)
            except json.JSONDecodeError:
                _write_stderr(f"Resposta nao-JSON inesperada do servidor MCP: {raw_resp[:200]}")
                _emit_error_for_payload(
                    payload,
                    -32603,
                    "Resposta invalida (nao-JSON) recebida do servidor MCP CapIAu-Talho.",
                )
                return

            _write_json_line(parsed_resp)

    def close_session(self) -> None:
        """Encerra a sessao MCP no servidor via DELETE em caso de EOF."""
        if not self.session_id:
            return
        token = self.token_manager.get_token(force_refresh=False)
        req = urllib.request.Request(
            self.post_url,
            method="DELETE",
            headers=self._build_headers(token, include_body_headers=False),
        )
        try:
            with urllib.request.urlopen(req, timeout=min(self.timeout, 5.0)):
                pass
        except Exception:
            pass
        finally:
            self.session_id = None

    def run_stdio_loop(self) -> int:
        """Executa o loop principal lendo mensagens JSON-RPC linha a linha de sys.stdin."""
        try:
            while True:
                raw_line = sys.stdin.readline()
                if raw_line == "":
                    break
                line = raw_line.strip()
                if not line:
                    continue
                self.forward_message(line)
        except KeyboardInterrupt:
            pass
        finally:
            self.close_session()
        return 0


def run_healthcheck(
    mcp_url: str,
    profile: Optional[str],
    token: Optional[str],
    timeout: float,
) -> int:
    """Verifica GET <base_url>/api/health e disponibilidade do token local."""
    base_url = derive_base_url(mcp_url)
    health_url = f"{base_url.rstrip('/')}/api/health"
    post_url = build_mcp_post_url(mcp_url, profile)
    tm = TokenManager(base_url=base_url, cli_token=token, repo_root=REPO_ROOT, timeout=timeout)

    resolved_token = tm.get_token(force_refresh=False)
    headers = {"Accept": "application/json"}
    if resolved_token:
        headers["Authorization"] = f"Bearer {resolved_token}"
        headers["X-Capiau-Token"] = resolved_token

    req = urllib.request.Request(health_url, method="GET", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=min(timeout, 15.0)) as resp:
            status_code = getattr(resp, "status", resp.getcode())
            raw_body = resp.read().decode("utf-8", errors="replace").strip()
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read().decode("utf-8", errors="replace").strip()
        except OSError:
            pass
        finally:
            exc.close()
        _write_json_line(
            {
                "ok": False,
                "url": post_url,
                "health_url": health_url,
                "status_code": exc.code,
                "token_available": bool(resolved_token),
                "token_source": tm.last_source,
                "error": f"HTTP {exc.code}: {err_body or exc.reason}",
            }
        )
        return 1
    except (urllib.error.URLError, ConnectionRefusedError, TimeoutError, OSError) as exc:
        reason = getattr(exc, "reason", exc)
        _write_json_line(
            {
                "ok": False,
                "url": post_url,
                "health_url": health_url,
                "token_available": bool(resolved_token),
                "token_source": tm.last_source,
                "error": (
                    f"Servidor CapIAu-Talho inacessivel em {health_url} ({reason}). "
                    "Inicie o CapIAu-Talho para compartilhar a instancia unica do Qdrant embutido."
                ),
            }
        )
        return 1

    if not resolved_token:
        resolved_token = tm.get_token(force_refresh=True)

    health_payload: Any = raw_body
    if raw_body:
        try:
            health_payload = json.loads(raw_body)
        except json.JSONDecodeError:
            health_payload = raw_body

    ok = 200 <= status_code < 300 and bool(resolved_token)
    result: dict[str, Any] = {
        "ok": ok,
        "url": post_url,
        "health_url": health_url,
        "status_code": status_code,
        "health": health_payload,
        "token_available": bool(resolved_token),
        "token_source": tm.last_source,
    }
    if not resolved_token:
        result["error"] = "Servidor respondeu, mas nao foi possivel resolver o token local (.local_token ou /api/auth/local-token)."

    _write_json_line(result)
    return 0 if ok else 1


def _resolve_json_template(
    node: Any,
    python_exe: str,
    repo_root_str: str,
    mcp_url: str,
    profile: Optional[str],
    project_id: Optional[int],
    timeline_id: Optional[int],
) -> Any:
    if isinstance(node, dict):
        updated: dict[str, Any] = {}
        for k, v in node.items():
            if k == "command" and v == "python":
                updated[k] = python_exe
            elif k == "env" and isinstance(v, dict):
                env_map = dict(v)
                if "CAPIAU_MCP_URL" in env_map:
                    env_map["CAPIAU_MCP_URL"] = mcp_url
                if profile and "CAPIAU_MCP_PROFILE" in env_map:
                    env_map["CAPIAU_MCP_PROFILE"] = profile
                if project_id is not None:
                    env_map["CAPIAU_PROJECT_ID"] = str(project_id)
                updated[k] = _resolve_json_template(
                    env_map, python_exe, repo_root_str, mcp_url, profile, project_id, timeline_id
                )
            elif k == "args" and isinstance(v, list):
                args_list = [
                    _resolve_json_template(item, python_exe, repo_root_str, mcp_url, profile, project_id, timeline_id)
                    for item in v
                ]
                if timeline_id is not None and "--timeline-id" not in args_list:
                    args_list.extend(["--timeline-id", str(timeline_id)])
                updated[k] = args_list
            else:
                updated[k] = _resolve_json_template(
                    v, python_exe, repo_root_str, mcp_url, profile, project_id, timeline_id
                )
        return updated
    if isinstance(node, list):
        return [
            _resolve_json_template(item, python_exe, repo_root_str, mcp_url, profile, project_id, timeline_id)
            for item in node
        ]
    if isinstance(node, str):
        return node.replace(REPO_ROOT_PLACEHOLDER, repo_root_str)
    return node


def render_config_template(
    target: str,
    mcp_url: str = DEFAULT_MCP_URL,
    profile: Optional[str] = DEFAULT_PROFILE,
    project_id: Optional[int] = None,
    timeline_id: Optional[int] = None,
) -> str:
    """Carrega template de src/mcp/configs/ resolvendo Python e caminho do repositorio."""
    filename = CONFIG_TEMPLATES[target]
    template_path = CONFIGS_DIR / filename
    raw_text = template_path.read_text(encoding="utf-8")

    python_exe = os.path.abspath(sys.executable)
    repo_root_str = str(REPO_ROOT)

    if template_path.suffix.lower() == ".json":
        parsed = json.loads(raw_text)
        resolved = _resolve_json_template(
            parsed, python_exe, repo_root_str, mcp_url, profile, project_id, timeline_id
        )
        return json.dumps(resolved, indent=2, ensure_ascii=False)

    rendered = raw_text
    rendered = rendered.replace('"python"', json.dumps(python_exe, ensure_ascii=False))
    rendered = rendered.replace(
        f'"{REPO_ROOT_PLACEHOLDER}"', json.dumps(repo_root_str, ensure_ascii=False)
    )
    rendered = rendered.replace(REPO_ROOT_PLACEHOLDER, repo_root_str)
    rendered = rendered.replace(
        f'CAPIAU_MCP_URL: "{DEFAULT_MCP_URL}"',
        f"CAPIAU_MCP_URL: {json.dumps(mcp_url, ensure_ascii=False)}",
    )
    if profile:
        rendered = rendered.replace(
            f'CAPIAU_MCP_PROFILE: "{DEFAULT_PROFILE}"',
            f"CAPIAU_MCP_PROFILE: {json.dumps(profile, ensure_ascii=False)}",
        )
    if project_id is not None:
        rendered = rendered.replace(
            f"CAPIAU_MCP_PROFILE: {json.dumps(profile or DEFAULT_PROFILE, ensure_ascii=False)}",
            f"CAPIAU_MCP_PROFILE: {json.dumps(profile or DEFAULT_PROFILE, ensure_ascii=False)}\n"
            f'      CAPIAU_PROJECT_ID: "{project_id}"',
        )
    if timeline_id is not None:
        rendered = rendered.replace(
            '      - "src.mcp.stdio_bridge"',
            f'      - "src.mcp.stdio_bridge"\n      - "--timeline-id"\n      - "{timeline_id}"',
        )
    return rendered.rstrip()


def print_configs(
    target: str,
    mcp_url: str,
    profile: Optional[str],
    project_id: Optional[int],
    timeline_id: Optional[int],
) -> int:
    """Imprime um ou todos os templates de configuracao MCP resolvidos."""
    if target == "all":
        for idx, name in enumerate(CONFIG_TEMPLATES):
            if idx > 0:
                _write_stdout_line("")
            filename = CONFIG_TEMPLATES[name]
            _write_stdout_line(f"# === {name} ({filename}) ===")
            _write_stdout_line(
                render_config_template(
                    name,
                    mcp_url=mcp_url,
                    profile=profile,
                    project_id=project_id,
                    timeline_id=timeline_id,
                )
            )
        return 0

    _write_stdout_line(
        render_config_template(
            target,
            mcp_url=mcp_url,
            profile=profile,
            project_id=project_id,
            timeline_id=timeline_id,
        )
    )
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    default_url = (os.getenv("CAPIAU_MCP_URL") or DEFAULT_MCP_URL).strip() or DEFAULT_MCP_URL
    default_profile = (os.getenv("CAPIAU_MCP_PROFILE") or DEFAULT_PROFILE).strip().lower()
    if default_profile not in ("full", "lite"):
        default_profile = DEFAULT_PROFILE

    parser = argparse.ArgumentParser(
        prog="python -m src.mcp.stdio_bridge",
        description="Ponte stdio <-> Streamable HTTP para o servidor MCP do CapIAu-Talho.",
    )
    parser.add_argument(
        "--url",
        default=default_url,
        help=f"URL do endpoint Streamable HTTP MCP (padrao: {DEFAULT_MCP_URL} ou $CAPIAU_MCP_URL).",
    )
    parser.add_argument(
        "--token",
        default=None,
        help="Token local explicito (fallback: CAPIAU_LOCAL_TOKEN -> .local_token -> /api/auth/local-token).",
    )
    parser.add_argument(
        "--profile",
        choices=("full", "lite"),
        default=default_profile,
        help="Perfil de exposicao de ferramentas MCP ('full' ou 'lite'; padrao: $CAPIAU_MCP_PROFILE ou 'full').",
    )
    parser.add_argument(
        "--project-id",
        type=int,
        default=_env_int("CAPIAU_PROJECT_ID"),
        help="ID do projeto enviado no header X-Capiau-Project-Id (padrao: $CAPIAU_PROJECT_ID).",
    )
    parser.add_argument(
        "--timeline-id",
        type=int,
        default=None,
        help="ID da timeline enviado no header X-Capiau-Timeline-Id.",
    )
    parser.add_argument(
        "--timeout",
        type=float,
        default=DEFAULT_TIMEOUT,
        help=f"Timeout das requisicoes HTTP em segundos (padrao: {DEFAULT_TIMEOUT}).",
    )
    parser.add_argument(
        "--healthcheck",
        action="store_true",
        help="Verifica GET <base_url>/api/health + token local, imprime JSON e sai com codigo 0 ou 1.",
    )
    parser.add_argument(
        "--print-config",
        choices=("claude", "antigravity", "hermes", "cursor", "gemini", "dsh", "all"),
        default=None,
        help="Imprime template(s) de src/mcp/configs/ resolvendo o caminho do Python e do repositorio.",
    )
    return parser


def main(argv: Optional[list[str]] = None) -> int:
    configure_utf8_streams()
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.print_config:
        return print_configs(
            target=args.print_config,
            mcp_url=args.url,
            profile=args.profile,
            project_id=args.project_id,
            timeline_id=args.timeline_id,
        )

    if args.healthcheck:
        return run_healthcheck(
            mcp_url=args.url,
            profile=args.profile,
            token=args.token,
            timeout=args.timeout,
        )

    bridge = CapiauMcpBridge(
        mcp_url=args.url,
        profile=args.profile,
        token=args.token,
        project_id=args.project_id,
        timeline_id=args.timeline_id,
        timeout=args.timeout,
    )
    return bridge.run_stdio_loop()


if __name__ == "__main__":
    raise SystemExit(main())
