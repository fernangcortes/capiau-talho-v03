"""Testes integrados da API de Múltiplas Timelines em Abas e Clones (Estágio 2D / Task 25)."""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.api.server import app
from tests.auth_helpers import auth_headers
from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.projects import ProjectRepository
from src.db.schema import init_db


@pytest.fixture
def api_env(tmp_path, monkeypatch):
    db_path = tmp_path / "test_2d_tabs.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", db_path)
    init_db(db_path)

    with get_db(db_path) as conn:
        proj_id = ProjectRepository.create(conn, "Projeto 2D Abas", "Teste rotas 2D")
        conn.commit()

    client = TestClient(app, headers=auth_headers())
    yield client, proj_id, db_path


def test_crud_multi_timelines_abas_duplicacao_e_clones(api_env):
    client, proj_id, _ = api_env

    # 1. Criar primeira sequência aberta e ativa (vazia permitida para botão +)
    r1 = client.post(
        "/api/timeline",
        json={
            "project_id": proj_id,
            "name": "Rough Cut",
            "description": "Corte principal",
            "cuts": [
                {
                    "id": "c_v1",
                    "type": "video",
                    "video_id": 10,
                    "in_time": 0.0,
                    "out_time": 4.0,
                    "track": "V1",
                    "timeline_start": 0.0,
                    "colorLabel": "cyan",
                }
            ],
            "fps": 24.0,
            "width": 1920,
            "height": 1080,
            "kind": "sequence",
            "is_open": True,
            "tab_order": 0,
            "is_active": True,
            "ui_state_json": json.dumps({"playheadFrame": 24, "zoom": 1.25}),
        },
    )
    assert r1.status_code == 200, r1.text
    d1 = r1.json()
    tl1_id = d1["timeline_id"]
    assert d1["timeline"]["name"] == "Rough Cut"
    assert d1["timeline"]["is_open"] == 1
    assert d1["timeline"]["is_active"] == 1

    # 2. Criar segunda sequência vazia e ativa -> primeira perde is_active, continua is_open
    r2 = client.post(
        "/api/timeline",
        json={
            "project_id": proj_id,
            "name": "Selects Entrevistas",
            "cuts": [],
            "fps": 30.0,
            "width": 1080,
            "height": 1920,
            "is_open": True,
            "tab_order": 1,
            "is_active": True,
        },
    )
    assert r2.status_code == 200, r2.text
    tl2_id = r2.json()["timeline_id"]

    open_list = client.get(
        f"/api/timeline?project_id={proj_id}&open_only=true&include_sequence=true"
    )
    assert open_list.status_code == 200
    tabs = open_list.json()
    assert [t["id"] for t in tabs] == [tl1_id, tl2_id]
    assert tabs[0]["is_active"] == 0 and tabs[0]["is_open"] == 1
    assert tabs[1]["is_active"] == 1 and tabs[1]["is_open"] == 1
    assert tabs[0]["sequence"]["clips"][0]["colorLabel"] == "cyan"
    assert tabs[1]["sequence"]["fps"] == 30.0

    # 3. PATCH parcial: renomear e atualizar ui_state_json preservando sequence_json
    r_patch = client.patch(
        f"/api/timeline/{tl1_id}",
        json={
            "name": "Rough Cut v2",
            "ui_state_json": json.dumps({"playheadFrame": 48, "zoom": 2.0}),
        },
    )
    assert r_patch.status_code == 200
    patched = r_patch.json()["timeline"]
    assert patched["name"] == "Rough Cut v2"
    assert json.loads(patched["ui_state_json"])["playheadFrame"] == 48
    assert len(patched["sequence"]["clips"]) == 1
    assert patched["sequence"]["width"] == 1920

    # 4. Duplicar como clone isolado (base para Estágio 3B)
    r_dup = client.post(
        f"/api/timeline/{tl1_id}/duplicate",
        json={"name": "Proposta IA · Ritmo", "kind": "ai_clone", "is_open": True, "is_active": True},
    )
    assert r_dup.status_code == 200, r_dup.text
    clone_data = r_dup.json()
    clone_id = clone_data["timeline_id"]
    assert clone_data["timeline"]["kind"] == "ai_clone"
    assert clone_data["timeline"]["parent_timeline_id"] == tl1_id
    assert clone_data["timeline"]["is_active"] == 1
    assert len(clone_data["timeline"]["sequence"]["clips"]) == 1

    # 5. Reordenar e fechar aba via PUT /api/timeline/tabs/state
    r_state = client.put(
        "/api/timeline/tabs/state",
        json={
            "project_id": proj_id,
            "open_timeline_ids": [clone_id, tl1_id],
            "active_timeline_id": tl1_id,
        },
    )
    assert r_state.status_code == 200, r_state.text
    open_after = r_state.json()["open_tabs"]
    assert [t["id"] for t in open_after] == [clone_id, tl1_id]
    assert open_after[0]["tab_order"] == 0 and open_after[0]["is_active"] == 0
    assert open_after[1]["tab_order"] == 1 and open_after[1]["is_active"] == 1

    # tl2 deve ter sido marcada fechada (mas segue salva no projeto)
    tl2_detail = client.get(f"/api/timeline/{tl2_id}").json()
    assert tl2_detail["is_open"] == 0
    assert tl2_detail["is_active"] == 0

    # 6. DELETE do pai mantém clone vivo com parent_timeline_id = None
    r_del = client.delete(f"/api/timeline/{tl1_id}")
    assert r_del.status_code == 200
    assert r_del.json()["deleted_id"] == tl1_id
    assert client.delete(f"/api/timeline/{tl1_id}").status_code == 404

    clone_after_del = client.get(f"/api/timeline/{clone_id}").json()
    assert clone_after_del["parent_timeline_id"] is None
    assert clone_after_del["kind"] == "ai_clone"
