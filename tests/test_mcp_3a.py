"""Suíte integrada de testes do bloco 3A + 3A-web (Registro Único, /mcp HTTP, stdio_bridge e WebMCP)."""
from __future__ import annotations

import ast
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import jsonschema
import pytest
from fastapi.testclient import TestClient

from src.api.security import get_local_token
from src.config import CONFIG
from src.db.connection import get_db
from src.db.operations import add_project, add_video
from src.db.repositories.projects import ProjectRepository
from src.db.schema import init_db
from src.mcp.stdio_bridge import build_mcp_post_url
from src.services.chat_agent import ChatAgentService
from src.tools import TOOL_REGISTRY, export_webmcp_tool_specs

REPO_ROOT = Path(__file__).resolve().parents[1]


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


@pytest.fixture()
def isolated_env(tmp_path: Path):
    """Ambiente SQLite/Exports/Token totalmente isolado por teste."""
    orig_db = CONFIG.DB_PATH
    orig_exports = CONFIG.EXPORTS_DIR
    orig_qdrant = CONFIG.QDRANT_DB_PATH
    orig_proxies = CONFIG.PROXIES_DIR
    orig_cache = CONFIG.CACHE_DIR
    orig_originals = CONFIG.ORIGINALS_DIR
    orig_env_token = os.environ.get("CAPIAU_LOCAL_TOKEN")

    db_path = tmp_path / "capiau_test.db"
    exports_dir = tmp_path / "exports"
    exports_dir.mkdir(parents=True, exist_ok=True)
    proxies_dir = tmp_path / "proxies"
    proxies_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = tmp_path / "cache"
    cache_dir.mkdir(parents=True, exist_ok=True)
    originals_dir = tmp_path / "originals"
    originals_dir.mkdir(parents=True, exist_ok=True)

    CONFIG.DB_PATH = db_path
    CONFIG.EXPORTS_DIR = exports_dir
    CONFIG.QDRANT_DB_PATH = tmp_path / "qdrant.db"
    CONFIG.PROXIES_DIR = proxies_dir
    CONFIG.CACHE_DIR = cache_dir
    CONFIG.ORIGINALS_DIR = originals_dir
    os.environ["CAPIAU_LOCAL_TOKEN"] = "tok_test_3a_local_secret"

    init_db(db_path)

    proj_id = add_project("Projeto MCP 3A", "Teste integrado", "http://example.local")
    vid1 = add_video(
        project_id=proj_id,
        filename="entrevista_a.mp4",
        filepath=str(tmp_path / "entrevista_a.mp4"),
        file_hash="hash_3a_v1",
        video_type="interview",
        duration=45.0,
        fps=24.0,
    )
    vid2 = add_video(
        project_id=proj_id,
        filename="broll_a.mp4",
        filepath=str(tmp_path / "broll_a.mp4"),
        file_hash="hash_3a_v2",
        video_type="broll",
        duration=20.0,
        fps=24.0,
    )

    with get_db() as conn:
        conn.execute(
            "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?, ?, ?, ?, ?)",
            (vid1, "Olá", 1.0, 1.4, "Speaker A"),
        )
        conn.execute(
            "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?, ?, ?, ?, ?)",
            (vid1, "documentário", 1.5, 2.2, "Speaker A"),
        )
        conn.execute(
            "INSERT INTO media_segment (project_id, video_id, kind, start_time, end_time, reason, motion_label, shot_scale) "
            "VALUES (?, ?, 'shot', 0.0, 6.0, 'corte inicial', 'pan', 'plano_medio')",
            (proj_id, vid2),
        )
        conn.execute(
            "INSERT INTO theme (project_id, title, description) VALUES (?, ?, ?)",
            (proj_id, "Memória de Set", "Bastidores iniciais"),
        )
        tl_id = ProjectRepository.save_timeline(
            conn,
            proj_id,
            "Corte Piloto MCP",
            "Timeline de teste",
            cuts=[
                {
                    "id": "cut_int_1",
                    "type": "video",
                    "video_id": vid1,
                    "in": 0.0,
                    "out": 10.0,
                    "timeline_start": 0.0,
                    "track": "V1",
                    "link_id": "lnk_1",
                },
                {
                    "id": "cut_int_1_a",
                    "type": "audio",
                    "video_id": vid1,
                    "in": 0.0,
                    "out": 10.0,
                    "timeline_start": 0.0,
                    "track": "A1",
                    "link_id": "lnk_1",
                },
            ],
            fps=24.0,
        )
        conn.commit()

    try:
        yield {
            "tmp_path": tmp_path,
            "db_path": db_path,
            "project_id": proj_id,
            "vid1": vid1,
            "vid2": vid2,
            "timeline_id": tl_id,
            "token": get_local_token(),
        }
    finally:
        CONFIG.DB_PATH = orig_db
        CONFIG.EXPORTS_DIR = orig_exports
        CONFIG.QDRANT_DB_PATH = orig_qdrant
        CONFIG.PROXIES_DIR = orig_proxies
        CONFIG.CACHE_DIR = orig_cache
        CONFIG.ORIGINALS_DIR = orig_originals
        if orig_env_token is None:
            os.environ.pop("CAPIAU_LOCAL_TOKEN", None)
        else:
            os.environ["CAPIAU_LOCAL_TOKEN"] = orig_env_token


def test_no_private_route_imports_in_chat_agent_or_tools():
    """Garante remoção definitiva de imports privados de `src.api.routes`."""
    targets = [REPO_ROOT / "src" / "services" / "chat_agent.py"] + list(
        (REPO_ROOT / "src" / "tools").glob("*.py")
    )
    for path in targets:
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module:
                assert not node.module.startswith("src.api.routes"), (
                    f"{path.name} não pode importar {node.module}"
                )
            elif isinstance(node, ast.Import):
                for alias in node.names:
                    assert not alias.name.startswith("src.api.routes"), (
                        f"{path.name} não pode importar {alias.name}"
                    )


def test_tool_registry_counts_and_schemas():
    chat_tools = ChatAgentService.TOOLS
    assert len(chat_tools) == 17
    mcp_full = TOOL_REGISTRY.to_mcp_tools(profile="full")
    mcp_lite = TOOL_REGISTRY.to_mcp_tools(profile="lite")
    assert len(mcp_full) == 29
    assert len(mcp_lite) == 10

    for item in chat_tools:
        params = item["function"]["parameters"]
        assert params["type"] == "object"
        assert params["additionalProperties"] is False
        jsonschema.Draft202012Validator.check_schema(params)

    for item in mcp_full:
        jsonschema.Draft202012Validator.check_schema(item["inputSchema"])


def test_mcp_http_security_and_lifecycle(isolated_env, monkeypatch):
    from src.api.server import app

    client = TestClient(app)
    token = isolated_env["token"]
    project_id = isolated_env["project_id"]
    timeline_id = isolated_env["timeline_id"]
    vid1 = isolated_env["vid1"]
    vid2 = isolated_env["vid2"]

    # 1. Bloqueio de segurança
    r_no_auth = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
    )
    assert r_no_auth.status_code == 401

    r_bad_origin = client.post(
        "/mcp",
        headers={
            "Authorization": f"Bearer {token}",
            "Origin": "https://evil.example.com",
        },
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}},
    )
    assert r_bad_origin.status_code == 403

    headers = {
        "Authorization": f"Bearer {token}",
        "Accept": "application/json, text/event-stream",
        "X-Capiau-Project-Id": str(project_id),
        "X-Capiau-Timeline-Id": str(timeline_id),
    }

    # 2. Initialize -> Mcp-Session-Id
    r_init = client.post(
        "/mcp",
        headers=headers,
        json={
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {"protocolVersion": "2025-03-26", "clientInfo": {"name": "pytest"}},
        },
    )
    assert r_init.status_code == 200
    session_id = r_init.headers.get("Mcp-Session-Id")
    assert session_id and all(0x21 <= ord(ch) <= 0x7E for ch in session_id)
    init_body = r_init.json()
    assert init_body["result"]["serverInfo"]["name"] == "capiau-talho"
    assert init_body["result"]["protocolVersion"] == "2025-03-26"

    s_headers = {**headers, "Mcp-Session-Id": session_id}

    # 3. notifications/initialized -> 202 Accepted vazio
    r_notif = client.post(
        "/mcp",
        headers=s_headers,
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
    )
    assert r_notif.status_code == 202
    assert not r_notif.content

    # 4. ping & tools/list (full vs lite)
    r_ping = client.post(
        "/mcp",
        headers=s_headers,
        json={"jsonrpc": "2.0", "id": 2, "method": "ping"},
    )
    assert r_ping.status_code == 200
    assert r_ping.json()["result"] == {}

    r_list_full = client.post(
        "/mcp",
        headers=s_headers,
        json={"jsonrpc": "2.0", "id": 3, "method": "tools/list"},
    )
    assert len(r_list_full.json()["result"]["tools"]) == 29

    r_list_lite = client.post(
        "/mcp?profile=lite",
        headers=s_headers,
        json={"jsonrpc": "2.0", "id": 4, "method": "tools/list"},
    )
    assert len(r_list_lite.json()["result"]["tools"]) == 10

    # 5. tools/call read-only
    r_overview = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {"name": "get_project_overview", "arguments": {"project_id": project_id}},
        },
    )
    assert r_overview.status_code == 200
    ov = r_overview.json()["result"]
    assert ov["isError"] is False
    assert ov["structuredContent"]["counts"]["videos"] == 2
    assert ov["structuredContent"]["counts"]["timelines"] == 1

    r_tr = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": {"name": "get_transcript", "arguments": {"video_id": vid1}},
        },
    )
    assert "documentário" in r_tr.json()["result"]["content"][0]["text"]

    r_seg = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {"name": "get_video_segments", "arguments": {"video_id": vid2}},
        },
    )
    assert r_seg.json()["result"]["structuredContent"]["segments"][0]["shot_scale"] == "plano_medio"

    r_tl = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 8,
            "method": "tools/call",
            "params": {"name": "get_timeline_by_id", "arguments": {"timeline_id": timeline_id}},
        },
    )
    assert r_tl.json()["result"]["structuredContent"]["timeline"]["name"] == "Corte Piloto MCP"

    r_cov = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {"name": "analyze_coverage", "arguments": {}},
        },
    )
    cov_gaps = json.loads(r_cov.json()["result"]["content"][0]["text"])
    assert len(cov_gaps) == 1 and cov_gaps[0]["duration_s"] == pytest.approx(10.0)

    # 6. tools/call mutação segura (nunca altera timeline no SQLite)
    r_bulk = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "propose_bulk_edit",
                "arguments": {
                    "operations": [
                        {
                            "action": "INSERT",
                            "track": "V2",
                            "video_id": vid2,
                            "in_s": 0.0,
                            "out_s": 4.0,
                            "timeline_start": 1.0,
                        }
                    ],
                    "rationale": "Cobertura B-roll",
                },
            },
        },
    )
    bulk_sc = r_bulk.json()["result"]["structuredContent"]
    assert bulk_sc["preview_only"] is True
    assert bulk_sc["requires_human_confirmation"] is True
    assert bulk_sc["accepted_count"] == 1

    # Confirma que a timeline salva no SQLite segue intacta (2 clipes originais)
    with get_db() as conn:
        assert ProjectRepository.list_timelines(conn, project_id)[0]["clip_count"] == 2

    # 7. export_timeline_otio (com fake seguro para funcionar mesmo sem venv312 neste CI)
    fake_otio = CONFIG.EXPORTS_DIR / f"timeline_{timeline_id}.otio"
    fake_otio.write_text('{"OTIO_SCHEMA": "Timeline.1"}', encoding="utf-8")
    monkeypatch.setattr(
        "src.export.otio_export.export_timeline_file",
        lambda tid, output_format="otio", use_proxies=False: fake_otio,
    )
    r_exp = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {"name": "export_timeline_otio", "arguments": {"timeline_id": timeline_id, "format": "otio"}},
        },
    )
    assert r_exp.json()["result"]["structuredContent"]["ok"] is True
    assert r_exp.json()["result"]["structuredContent"]["filename"] == fake_otio.name

    # 8. Erros de validação e tool desconhecida
    r_unknown = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {"name": "nao_existe", "arguments": {}},
        },
    )
    assert r_unknown.json()["error"]["code"] == -32602

    r_invalid = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 13,
            "method": "tools/call",
            "params": {"name": "get_timeline_state", "arguments": {"extra": 1}},
        },
    )
    assert r_invalid.json()["result"]["isError"] is True

    # 9. Resources e Prompts
    r_res_list = client.post(
        "/mcp",
        headers=s_headers,
        json={"jsonrpc": "2.0", "id": 14, "method": "resources/list"},
    )
    uris = [r["uri"] for r in r_res_list.json()["result"]["resources"]]
    assert len(uris) == 4
    for uri in uris:
        r_read = client.post(
            "/mcp",
            headers=s_headers,
            json={"jsonrpc": "2.0", "id": 15, "method": "resources/read", "params": {"uri": uri}},
        )
        assert r_read.json()["result"]["contents"][0]["uri"] == uri

    r_prompts = client.post(
        "/mcp",
        headers=s_headers,
        json={"jsonrpc": "2.0", "id": 16, "method": "prompts/list"},
    )
    prompt_names = [p["name"] for p in r_prompts.json()["result"]["prompts"]]
    assert set(prompt_names) == {"montadora", "diretora", "sound_designer", "colorista"}

    r_pget = client.post(
        "/mcp",
        headers=s_headers,
        json={
            "jsonrpc": "2.0",
            "id": 17,
            "method": "prompts/get",
            "params": {"name": "montadora", "arguments": {"project_id": project_id}},
        },
    )
    assert "MONTADORA" in r_pget.json()["result"]["messages"][0]["content"]["text"]

    # 10. SSE em POST e GET + 405 sem SSE + DELETE 204 -> 404
    r_sse_post = client.post(
        "/mcp",
        headers={**s_headers, "Accept": "text/event-stream"},
        json={"jsonrpc": "2.0", "id": 18, "method": "ping"},
    )
    assert r_sse_post.status_code == 200
    assert "event: message" in r_sse_post.text

    r_sse_get = client.get(
        "/mcp?once=1",
        headers={**s_headers, "Accept": "text/event-stream"},
    )
    assert r_sse_get.status_code == 200
    assert ": connected" in r_sse_get.text

    r_get_405 = client.get("/mcp", headers={**s_headers, "Accept": "application/json"})
    assert r_get_405.status_code == 405

    r_del = client.delete("/mcp", headers=s_headers)
    assert r_del.status_code == 204

    r_after_del = client.post(
        "/mcp",
        headers=s_headers,
        json={"jsonrpc": "2.0", "id": 19, "method": "ping"},
    )
    assert r_after_del.status_code == 404

    # 11. /api/tools/schemas sincronizado com WebMCP
    r_schemas = client.get("/api/tools/schemas")
    assert r_schemas.status_code == 200
    schemas_payload = r_schemas.json()
    assert len(schemas_payload["mcp_tools"]) == 29
    assert schemas_payload["webmcp_tools"] == export_webmcp_tool_specs()


def test_mcp_ui_bridge_routes_and_roundtrip(isolated_env):
    import asyncio
    import threading
    from src.api.server import app
    from src.mcp.ui_bridge import UI_BRIDGE

    client = TestClient(app)
    token = isolated_env["token"]
    auth = {"Authorization": f"Bearer {token}", "Origin": "http://127.0.0.1:8000"}

    r_status = client.get("/api/mcp/ui-status", headers=auth)
    assert r_status.status_code == 200
    assert r_status.json()["connected_clients"] == 0

    r_sse = client.get("/api/mcp/ui-events?once=1", headers=auth)
    assert r_sse.status_code == 200
    assert ": connected" in r_sse.text

    # Roundtrip assíncrono em memória: subscribe -> dispatch_and_wait -> POST /api/mcp/ui-ack
    loop = asyncio.new_event_loop()
    client_id, queue = UI_BRIDGE.subscribe(loop)
    ack_holder: dict = {}

    def _run_dispatch():
        ack_holder["resp"] = UI_BRIDGE.dispatch_and_wait(
            "nle_live_edit_cut",
            {"action": "color_label", "clip_id": "cut_int_1", "color_label": "teal"},
            timeout=5.0,
        )

    async def _pump_one_ack():
        cmd = await asyncio.wait_for(queue.get(), timeout=3.0)
        r_ack = client.post(
            "/api/mcp/ui-ack",
            headers=auth,
            json={"req_id": cmd["req_id"], "result": {"ok": True, "color_label": "teal"}},
        )
        assert r_ack.status_code == 200 and r_ack.json()["resolved"] is True

    try:
        t = threading.Thread(target=_run_dispatch, daemon=True)
        t.start()
        loop.run_until_complete(_pump_one_ack())
        t.join(timeout=3.0)
        assert ack_holder["resp"]["ok"] is True
        assert ack_holder["resp"]["color_label"] == "teal"
    finally:
        UI_BRIDGE.unsubscribe(client_id)
        loop.close()


def test_mcp_ui_bridge_entrega_a_uma_aba_so(isolated_env):
    """Com 2 abas, só a usada por último recebe o comando; foco troca o destino."""
    import asyncio
    import threading
    from src.api.server import app
    from src.mcp.ui_bridge import UI_BRIDGE

    client = TestClient(app)
    auth = {"Authorization": f"Bearer {isolated_env['token']}", "Origin": "http://127.0.0.1:8000"}

    r_sse = client.get("/api/mcp/ui-events?once=1", headers=auth)
    assert "event: hello" in r_sse.text and '"client_id"' in r_sse.text

    loop = asyncio.new_event_loop()
    id_a, q_a = UI_BRIDGE.subscribe(loop)
    time.sleep(0.01)
    id_b, q_b = UI_BRIDGE.subscribe(loop)

    def _dispatch_and_ack(expected_queue, other_queue, label):
        holder: dict = {}

        def _run():
            holder["resp"] = UI_BRIDGE.dispatch_and_wait(
                "nle_live_edit_cut", {"action": "color_label", "clip_id": "cut_int_1"}, timeout=5.0
            )

        async def _pump():
            cmd = await asyncio.wait_for(expected_queue.get(), timeout=3.0)
            await asyncio.sleep(0.05)
            assert other_queue.empty(), f"{label}: a outra aba não pode receber o comando"
            client.post("/api/mcp/ui-ack", headers=auth,
                        json={"req_id": cmd["req_id"], "result": {"ok": True}})
            return cmd

        t = threading.Thread(target=_run, daemon=True)
        t.start()
        cmd = loop.run_until_complete(_pump())
        t.join(timeout=3.0)
        assert holder["resp"]["ok"] is True
        return cmd

    try:
        # B conectou por último -> B é o destino
        cmd = _dispatch_and_ack(q_b, q_a, "sem foco")
        assert cmd["target_client_id"] == id_b
        # A ganha foco -> A passa a ser o destino
        time.sleep(0.01)
        r_focus = client.post("/api/mcp/ui-focus", headers=auth, json={"client_id": id_a})
        assert r_focus.status_code == 200 and r_focus.json()["target_client_id"] == id_a
        cmd = _dispatch_and_ack(q_a, q_b, "após foco em A")
        assert cmd["target_client_id"] == id_a

        # Aba C conecta em segundo plano (sem ui-focus) -> não rouba o foco de A
        time.sleep(0.01)
        id_c, q_c = UI_BRIDGE.subscribe(loop)
        try:
            assert UI_BRIDGE.status()["target_client_id"] == id_a
            cmd_c = _dispatch_and_ack(q_a, q_c, "aba C sem foco não rouba A")
            assert cmd_c["target_client_id"] == id_a

            # Desconectar a aba alvo acorda dispatch_and_wait imediatamente (sem aguardar timeout)
            disc_holder: dict = {}

            def _run_disc():
                t0 = time.monotonic()
                disc_holder["resp"] = UI_BRIDGE.dispatch_and_wait(
                    "nle_live_edit_cut", {"action": "color_label", "clip_id": "cut_int_1"}, timeout=10.0
                )
                disc_holder["elapsed"] = time.monotonic() - t0

            t_disc = threading.Thread(target=_run_disc, daemon=True)
            t_disc.start()

            async def _wait_and_unsub():
                await asyncio.wait_for(q_a.get(), timeout=2.0)
                UI_BRIDGE.unsubscribe(id_a)

            loop.run_until_complete(_wait_and_unsub())
            t_disc.join(timeout=2.0)
            assert not t_disc.is_alive(), "unsubscribe deve acordar dispatch_and_wait imediatamente"
            assert disc_holder["elapsed"] < 2.0
            assert disc_holder["resp"]["ok"] is False
            assert "desconectou" in disc_holder["resp"]["error"]
        finally:
            UI_BRIDGE.unsubscribe(id_c)

        assert client.post("/api/mcp/ui-focus", headers=auth,
                           json={"client_id": "ui_inexistente"}).json()["ok"] is False
    finally:
        UI_BRIDGE.unsubscribe(id_a)
        UI_BRIDGE.unsubscribe(id_b)
        loop.close()


def _mcp_tools_call(client, isolated_env, profile, name, args):
    return client.post(
        f"/mcp?profile={profile}&project_id={isolated_env['project_id']}",
        headers={"Authorization": f"Bearer {isolated_env['token']}"},
        json={"jsonrpc": "2.0", "id": 7, "method": "tools/call",
              "params": {"name": name, "arguments": args}},
    ).json()


def test_mcp_perfil_lite_bloqueia_execucao_de_tool_full(isolated_env):
    """`lite` não pode executar tool `full`, nem ampliar o perfil via tools/list."""
    from src.api.server import app

    client = TestClient(app)
    auth = {"Authorization": f"Bearer {isolated_env['token']}"}
    tid = isolated_env["timeline_id"]

    for name, args in (
        ("export_timeline_otio", {"timeline_id": tid}),
        ("get_timeline_by_id", {"timeline_id": tid}),
        ("nle_live_edit_cut", {"action": "save_timeline"}),
    ):
        resp = _mcp_tools_call(client, isolated_env, "lite", name, args)
        assert "error" in resp, f"lite executou {name}: {resp}"
        assert resp["error"]["code"] == -32602
        assert "perfil 'lite'" in resp["error"]["message"]

    # Ferramenta do próprio perfil lite continua executando
    ok_resp = _mcp_tools_call(client, isolated_env, "lite", "list_timelines", {})
    assert "result" in ok_resp and ok_resp["result"]["isError"] is False

    # tools/list numa conexão lite não sobe para full; numa full pode descer para lite
    up = client.post("/mcp?profile=lite", headers=auth, json={
        "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {"profile": "full"}})
    assert len(up.json()["result"]["tools"]) == 10
    down = client.post("/mcp?profile=full", headers=auth, json={
        "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {"profile": "lite"}})
    assert len(down.json()["result"]["tools"]) == 10


def test_mcp_falha_do_handler_vira_isError(isolated_env, monkeypatch):
    """Handler que devolve {"ok": false} ou texto 'Erro...'/'Recusado:' deve sair com isError=True."""
    from src.api.server import app
    from src.mcp.server import _format_tool_success
    from src.services.rag import RAGService

    client = TestClient(app)
    resp = _mcp_tools_call(client, isolated_env, "full", "get_timeline_by_id", {"timeline_id": 999999})
    assert resp["result"]["isError"] is True
    assert resp["result"]["structuredContent"]["ok"] is False

    assert _format_tool_success("Erro: clipe inexistente")["isError"] is True
    assert _format_tool_success("Recusado: 'auphonic' e o motor de NUVEM")["isError"] is True
    assert _format_tool_success('{"ok": true, "x": 1}')["isError"] is False
    assert _format_tool_success("Clipe inserido em V1.")["isError"] is False
    grande = json.dumps({"ok": True, "blob": "x" * 40000})
    out = _format_tool_success(grande)
    assert out["isError"] is False and "structuredContent" not in out

    monkeypatch.setattr(
        RAGService,
        "search_hybrid",
        staticmethod(lambda *a, **kw: {"index_status": "unavailable", "warning": "qdrant offline", "results": []}),
    )
    sm_err = _mcp_tools_call(client, isolated_env, "lite", "search_media", {"query": "entrevista"})
    assert sm_err["result"]["isError"] is True
    assert sm_err["result"]["structuredContent"]["ok"] is False
    assert sm_err["result"]["structuredContent"]["index_status"] == "unavailable"


def _mcp_call_headers(client, isolated_env, name, args, *, project=True, timeline_id=None):
    headers = {"Authorization": f"Bearer {isolated_env['token']}"}
    if project:
        headers["X-Capiau-Project-Id"] = str(isolated_env["project_id"])
    if timeline_id is not None:
        headers["X-Capiau-Timeline-Id"] = str(timeline_id)
    return client.post("/mcp", headers=headers, json={
        "jsonrpc": "2.0", "id": 9, "method": "tools/call",
        "params": {"name": name, "arguments": args},
    }).json()["result"]


def _text(result):
    return result["content"][0]["text"]


def test_mcp_transcricao_paginada_e_limites_soltos(isolated_env):
    """>200 palavras: início só, fim só, paginação com próximo start_time e carimbos no monólogo."""
    import re as _re
    from src.api.server import app

    vid = isolated_env["vid1"]
    with get_db() as conn:
        conn.executemany(
            "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?, ?, ?, ?, ?)",
            [(vid, f"p{i}", 10.0 + i * 0.3, 10.0 + i * 0.3 + 0.25, "Speaker A") for i in range(500)],
        )
        conn.commit()
    client = TestClient(app)

    # Sem intervalo: tudo cabe no padrão (502 < 1500) e não há rodapé de corte.
    full = _text(_mcp_call_headers(client, isolated_env, "get_transcript", {"video_id": vid}))
    assert "p499" in full and "tem_mais" not in full
    # Monólogo de 500 palavras ganha carimbo de tempo a cada 40 palavras.
    assert len(_re.findall(r"\[\d+\.\ds\]", full)) >= 500 // 40

    # Só start_time (antes era ignorado e caía nas 200 primeiras palavras)
    so_ini = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                     {"video_id": vid, "start_time": 100.0}))
    assert "p0 " not in so_ini and "Olá" not in so_ini and "p499" in so_ini
    primeiro_ts = float(_re.search(r"\[(\d+\.\d)s\]", so_ini).group(1))
    assert primeiro_ts >= 100.0

    # Só end_time
    so_fim = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                     {"video_id": vid, "end_time": 20.0}))
    assert "p0" in so_fim and "p40 " not in so_fim and "p499" not in so_fim

    # Paginação: 100 palavras por vez, sem buraco nem repetição entre as partes
    parte1 = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                     {"video_id": vid, "limit": 100}))
    assert "tem_mais: sim" in parte1 and "palavras 1–100 de 502" in parte1
    prox = float(_re.search(r"start_time=(\d+\.\d+)", parte1).group(1))
    parte2 = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                     {"video_id": vid, "limit": 100, "start_time": prox}))
    corpo1 = parte1.split("\n\n[palavras")[0]
    assert corpo1.rstrip().endswith(" p97"), "parte 1 = Olá, documentário, p0..p97"
    corpo2 = parte2.split("\n\n[palavras")[0]
    assert _re.search(r"\]\s*p98\b", corpo2), "parte 2 começa exatamente em p98"
    assert not _re.search(r"\bp97\b", corpo2)
    por_offset = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                         {"video_id": vid, "limit": 100, "offset": 100}))
    assert "palavras 101–200 de 502" in por_offset

    # Precisão de milissegundos (12.346 não arredonda para 12.35 pulando palavra)
    # e palavra cruzando fronteira de janelas contíguas [0, 60) e [60, 120)
    vid2 = isolated_env["vid2"]
    with get_db() as conn:
        conn.executemany(
            "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?, ?, ?, ?, ?)",
            [
                (vid2, "antes", 12.100, 12.200, "Speaker B"),
                (vid2, "exata", 12.346, 12.400, "Speaker B"),
                (vid2, "fronteira", 59.800, 60.200, "Speaker B"),
            ],
        )
        conn.commit()
    ms1 = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                  {"video_id": vid2, "start_time": 12.0, "limit": 1}))
    prox_ms = float(_re.search(r"start_time=(\d+\.\d+)", ms1).group(1))
    assert prox_ms <= 12.346
    ms2 = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                  {"video_id": vid2, "start_time": prox_ms, "limit": 5}))
    assert "exata" in ms2

    win_a = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                    {"video_id": vid2, "start_time": 0.0, "end_time": 60.0}))
    win_b = _text(_mcp_call_headers(client, isolated_env, "get_transcript",
                                    {"video_id": vid2, "start_time": 60.0, "end_time": 120.0}))
    assert "fronteira" in win_a and "fronteira" not in win_b


def test_mcp_limite_de_saida_sinaliza_truncado(isolated_env, monkeypatch):
    """Acima do limite: sem structuredContent, `_meta["capiau/truncado"]` e dica de continuação no texto."""
    from src.api.server import app

    vid2 = isolated_env["vid2"]
    with get_db() as conn:
        conn.executemany(
            "INSERT INTO media_segment (project_id, video_id, kind, start_time, end_time, reason) "
            "VALUES (?, ?, 'shot', ?, ?, ?)",
            [(isolated_env["project_id"], vid2, 6.0 + i, 7.0 + i, "motivo " * 10) for i in range(60)],
        )
        conn.commit()
    monkeypatch.setenv("CAPIAU_MCP_MAX_OUTPUT_CHARS", "2000")
    client = TestClient(app)

    res = _mcp_call_headers(client, isolated_env, "get_video_segments", {"video_id": vid2, "limit": 500})
    assert "structuredContent" not in res
    assert res["_meta"]["capiau/truncado"] is True and res["_meta"]["capiau/limite"] == 2000
    assert len(_text(res)) <= 2000 and "próxima parte" in _text(res)

    # Paginação de segmentos: offset + tem_mais/proximo_offset (cabe no limite)
    pag = _mcp_call_headers(client, isolated_env, "get_video_segments",
                            {"video_id": vid2, "limit": 5, "offset": 5})
    sc = pag["structuredContent"]
    assert sc["total"] == 61 and sc["count"] == 5 and sc["tem_mais"] is True and sc["proximo_offset"] == 10
    assert "_meta" not in pag


def test_mcp_timeline_com_janela_e_projeto_resolvido(isolated_env, monkeypatch):
    """Timeline longa sai em janelas com total/tem_mais; projeto nunca cai calado no 1."""
    from src.api.server import app

    pid = isolated_env["project_id"]
    with get_db() as conn:
        tl_longa = ProjectRepository.save_timeline(
            conn, pid, "Corte Longo", "120 clipes",
            cuts=[
                {"id": f"c{i}", "type": "video", "video_id": isolated_env["vid1"],
                 "in": 0.0, "out": 2.0, "timeline_start": i * 2.0, "track": "V1"}
                for i in range(120)
            ],
            fps=24.0,
        )
        conn.commit()
        n_projetos = conn.execute("SELECT COUNT(*) AS n FROM project").fetchone()["n"]
    assert n_projetos >= 2, "o cenário precisa de mais de um projeto para testar o default calado"
    client = TestClient(app)

    by_id = _mcp_call_headers(client, isolated_env, "get_timeline_by_id", {"timeline_id": tl_longa})
    j = by_id["structuredContent"]["janela"]
    assert j["total_clips"] == 120 and j["count"] == 40 and j["tem_mais"] is True and j["proximo_offset"] == 40
    win = _mcp_call_headers(client, isolated_env, "get_timeline_by_id",
                            {"timeline_id": tl_longa, "start_s": 100.0, "end_s": 110.0})
    ids = [c["id"] for c in win["structuredContent"]["timeline"]["clips"]]
    assert ids == ["c50", "c51", "c52", "c53", "c54"]
    assert win["structuredContent"]["janela"]["tem_mais"] is False

    state = _text(_mcp_call_headers(client, isolated_env, "get_timeline_state", {},
                                    timeline_id=tl_longa))
    assert "JANELA: clipes 1–50 de 120" in state and "offset=50" in state
    state2 = _text(_mcp_call_headers(client, isolated_env, "get_timeline_state",
                                     {"offset": 100, "limit": 50}, timeline_id=tl_longa))
    assert "clipes 101–120 de 120" in state2 and "tem_mais: não" in state2

    # Sem projeto (2+ projetos no banco) -> erro claro, não projeto 1, e sem sugerir list_timelines
    sem = _mcp_call_headers(client, isolated_env, "get_timeline_state", {}, project=False)
    assert sem["isError"] is True and "Projeto não informado" in _text(sem)
    assert "list_timelines" not in _text(sem) and "get_project_overview" not in _text(sem)
    # Timeline informada resolve o projeto dela
    via_tl = _mcp_call_headers(client, isolated_env, "list_timelines", {}, project=False, timeline_id=tl_longa)
    assert via_tl["isError"] is False and via_tl["structuredContent"]["project_id"] == pid
    # Cabeçalho vale para tools com project_id no schema (antes o default 1 do schema vencia)
    via_header = _mcp_call_headers(client, isolated_env, "list_timelines", {})
    assert via_header["structuredContent"]["project_id"] == pid
    # Tool baseada só em ID explícito dispensa projeto
    seg = _mcp_call_headers(client, isolated_env, "get_video_segments",
                            {"video_id": isolated_env["vid2"]}, project=False)
    assert seg["isError"] is False

    # nle_live_transport_and_view sem project_id explícito NÃO recebe injeção de project_id do cabeçalho
    captured_live: dict = {}

    def _fake_dispatch(tool_name, args, timeout=35.0):
        captured_live["tool"] = tool_name
        captured_live["args"] = dict(args)
        return {"ok": True, "action": args.get("action")}

    monkeypatch.setattr("src.mcp.ui_bridge.UI_BRIDGE.dispatch_and_wait", _fake_dispatch)
    live_res = _mcp_call_headers(
        client, isolated_env, "nle_live_transport_and_view",
        {"action": "focus_ui", "open_tab": "inspector"},
    )
    assert live_res["isError"] is False
    assert captured_live["tool"] == "nle_live_transport_and_view"
    assert "project_id" not in captured_live["args"]

    # Timeline com camada de ajuste / título (video_id=None) não pode quebrar TimelineShadowCopy
    with get_db() as conn:
        tl_sint = ProjectRepository.save_timeline(
            conn, pid, "Com Ajuste e Titulo", "Clipes sem video_id",
            cuts=[
                {"id": "v1", "type": "video", "video_id": isolated_env["vid1"],
                 "in": 0.0, "out": 4.0, "timeline_start": 0.0, "track": "V1"},
                {"id": "adj1", "type": "adjustment", "video_id": None,
                 "in": 0.0, "out": 2.0, "timeline_start": 1.0, "track": "V2"},
                {"id": "txt1", "type": "text", "video_id": None,
                 "in": 0.0, "out": 3.0, "timeline_start": 0.5, "track": "T1"},
            ],
            fps=24.0,
        )
        conn.commit()
    st_sint = _mcp_call_headers(client, isolated_env, "get_timeline_state", {}, timeline_id=tl_sint)
    assert st_sint["isError"] is False and "v1" in _text(st_sint)


def test_stdio_bridge_e2e_subprocess_and_configs(isolated_env):
    """Testa `python -m src.mcp.stdio_bridge` real contra uvicorn efêmero + configs."""
    port = _free_port()
    token_file = isolated_env["db_path"].parent / ".local_token"
    token_file.write_text("tok_subproc_bridge_1", encoding="utf-8")

    env = os.environ.copy()
    env["PYTHONPATH"] = str(REPO_ROOT)
    env["CAPIAU_DB_PATH"] = str(isolated_env["db_path"])
    env["CAPIAU_EXPORTS_DIR"] = str(CONFIG.EXPORTS_DIR)
    env["CAPIAU_QDRANT_DB"] = str(CONFIG.QDRANT_DB_PATH)
    env["CAPIAU_PROXIES_DIR"] = str(CONFIG.PROXIES_DIR)
    env["CAPIAU_CACHE_DIR"] = str(CONFIG.CACHE_DIR)
    env["CAPIAU_ORIGINALS_DIR"] = str(CONFIG.ORIGINALS_DIR)
    env["CAPIAU_LOCAL_TOKEN"] = "tok_subproc_bridge_1"
    env["PORT"] = str(port)

    srv = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "src.api.server:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "warning",
        ],
        cwd=str(REPO_ROOT),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )

    try:
        # Aguarda /api/tools/schemas responder (leve) e faz 1 warm-up em /api/health
        import urllib.request

        deadline = time.time() + 75.0
        ready = False
        while time.time() < deadline:
            if srv.poll() is not None:
                err_txt = srv.stderr.read() if srv.stderr else ""
                pytest.fail(f"Uvicorn efêmero encerrou com código {srv.returncode}: {err_txt[-1000:]}")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/tools/schemas", timeout=2.0) as resp:
                    if resp.status == 200:
                        ready = True
                        break
            except Exception:
                time.sleep(0.25)
        assert ready, "Uvicorn efêmero não subiu a tempo"

        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=30.0) as h_resp:
            assert h_resp.status == 200

        # Garante boot instantâneo stdlib-only sem importar torch/sentence_transformers
        cold_check = subprocess.run(
            [
                sys.executable,
                "-c",
                "import src.mcp.stdio_bridge, sys; assert 'torch' not in sys.modules",
            ],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            timeout=10.0,
            check=False,
        )
        assert cold_check.returncode == 0, cold_check.stderr

        bridge_env = env.copy()
        # Remove CAPIAU_LOCAL_TOKEN do env da ponte para provar auto-descoberta via .local_token
        bridge_env.pop("CAPIAU_LOCAL_TOKEN", None)

        msgs = "\n".join(
            [
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {"protocolVersion": "2025-03-26"},
                    }
                ),
                json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 3,
                        "method": "tools/call",
                        "params": {
                            "name": "get_project_overview",
                            "arguments": {"project_id": isolated_env["project_id"]},
                        },
                    }
                ),
            ]
        ) + "\n"

        proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "src.mcp.stdio_bridge",
                "--url",
                f"http://127.0.0.1:{port}/mcp",
                "--profile",
                "lite",
                "--project-id",
                str(isolated_env["project_id"]),
            ],
            input=msgs,
            cwd=str(REPO_ROOT),
            env=bridge_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=20.0,
        )
        assert proc.returncode == 0, proc.stderr
        lines = [json.loads(line) for line in proc.stdout.strip().splitlines() if line.strip()]
        assert len(lines) == 3  # notification não gera saída
        assert lines[0]["id"] == 1 and lines[0]["result"]["serverInfo"]["name"] == "capiau-talho"
        assert lines[1]["id"] == 2 and len(lines[1]["result"]["tools"]) == 10
        assert lines[2]["id"] == 3 and lines[2]["result"]["structuredContent"]["counts"]["videos"] == 2

        # Healthcheck CLI
        hc = subprocess.run(
            [
                sys.executable,
                "-m",
                "src.mcp.stdio_bridge",
                "--url",
                f"http://127.0.0.1:{port}/mcp",
                "--healthcheck",
            ],
            cwd=str(REPO_ROOT),
            env=bridge_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=15.0,
        )
        assert hc.returncode == 0, hc.stderr
        hc_data = json.loads(hc.stdout)
        assert hc_data["ok"] is True and hc_data["token_available"] is True

        # Retry automático pós-401 (inicia com token inválido em --token enquanto .local_token tem o token ativo)
        retry_proc = subprocess.run(
            [
                sys.executable,
                "-m",
                "src.mcp.stdio_bridge",
                "--url",
                f"http://127.0.0.1:{port}/mcp",
                "--token",
                "tok_expirado_401",
            ],
            input=json.dumps({"jsonrpc": "2.0", "id": 99, "method": "initialize", "params": {}}) + "\n",
            cwd=str(REPO_ROOT),
            env=bridge_env,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=15.0,
        )
        assert retry_proc.returncode == 0, retry_proc.stderr
        retry_resp = json.loads(retry_proc.stdout.strip().splitlines()[-1])
        assert retry_resp["id"] == 99 and retry_resp["result"]["serverInfo"]["name"] == "capiau-talho"
    finally:
        srv.terminate()
        try:
            srv.wait(timeout=5.0)
        except subprocess.TimeoutExpired:
            srv.kill()

    # Validação de todos os templates JSON/YAML em src/mcp/configs/
    configs_dir = REPO_ROOT / "src" / "mcp" / "configs"
    for jf in configs_dir.glob("*.json"):
        data = json.loads(jf.read_text(encoding="utf-8"))
        assert "mcpServers" in data

    assert build_mcp_post_url("http://127.0.0.1:8000/mcp", "lite") == "http://127.0.0.1:8000/mcp?profile=lite"
