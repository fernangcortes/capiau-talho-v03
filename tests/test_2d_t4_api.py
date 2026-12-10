"""Correções T4 (Frente D) das rotas de múltiplas timelines: auth local, coerência de abas e sync."""
from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from src.api.server import app
from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.projects import ProjectRepository
from src.db.schema import init_db
from tests.auth_helpers import auth_headers


@pytest.fixture
def env(tmp_path, monkeypatch):
    db_path = tmp_path / "t4_api.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", db_path)
    init_db(db_path)
    with get_db(db_path) as conn:
        p1 = ProjectRepository.create(conn, "P1", "")
        p2 = ProjectRepository.create(conn, "P2", "")
        a = ProjectRepository.save_timeline(conn, p1, "A", "", [], is_open=True, tab_order=0, is_active=True)
        b = ProjectRepository.save_timeline(conn, p1, "B", "", [], is_open=True, tab_order=1)
        c = ProjectRepository.save_timeline(conn, p1, "C", "", [])
        x = ProjectRepository.save_timeline(conn, p2, "X", "", [], is_open=True, is_active=True)
        conn.commit()
    yield TestClient(app, headers=auth_headers()), TestClient(app), db_path, p1, p2, a, b, c, x


def _rows(db_path, pid):
    with get_db(db_path) as conn:
        return {r["id"]: (r["is_open"], r["is_active"]) for r in conn.execute(
            "SELECT id, is_open, is_active FROM timeline WHERE project_id = ?", (pid,))}


def test_401_sem_token_e_sucesso_com_token(env):
    auth, anon, _, p1, _, a, b, c, _ = env
    calls = [
        ("PUT", "/api/timeline/tabs/state", {"project_id": p1, "open_timeline_ids": [a], "active_timeline_id": a}),
        ("PATCH", f"/api/timeline/{b}", {"name": "B2"}),
        ("POST", f"/api/timeline/{b}/duplicate", {}),
        ("DELETE", f"/api/timeline/{c}", None),
    ]
    for method, url, body in calls:
        kw = {"json": body} if body is not None else {}
        assert anon.request(method, url, **kw).status_code == 401, (method, url)
    for method, url, body in calls:
        kw = {"json": body} if body is not None else {}
        assert auth.request(method, url, **kw).status_code == 200, (method, url)


def test_patch_active_com_open_false_fica_aberta_e_unica_ativa(env):
    auth, _, db, p1, _, a, b, c, _ = env
    r = auth.patch(f"/api/timeline/{c}", json={"is_open": False, "is_active": True})
    assert r.status_code == 200, r.text
    rows = _rows(db, p1)
    assert rows[c] == (1, 1)
    assert sum(1 for o, ac in rows.values() if ac) == 1
    assert not any(o == 0 and ac == 1 for o, ac in rows.values())


def test_patch_width_nulo_nao_grava_null(env):
    auth, _, db, _, _, a, *_ = env
    r = auth.patch(f"/api/timeline/{a}", json={"width": None, "height": None, "fps": 30})
    assert r.status_code == 200, r.text
    with get_db(db) as conn:
        seq = json.loads(conn.execute("SELECT sequence_json FROM timeline WHERE id = ?", (a,)).fetchone()[0])
    assert seq.get("width") is not None and seq.get("height") is not None
    assert seq["fps"] == 30


def test_sync_ignora_ids_de_outro_projeto(env):
    auth, _, db, p1, p2, a, b, c, x = env
    r = auth.put("/api/timeline/tabs/state", json={
        "project_id": p1, "open_timeline_ids": [b, x], "active_timeline_id": x})
    assert r.status_code == 200, r.text
    rows = _rows(db, p1)
    assert rows[b] == (1, 1) and rows[a] == (0, 0) and rows[c] == (0, 0)
    assert _rows(db, p2)[x] == (1, 1)  # outro projeto intocado
    assert [t["id"] for t in r.json()["open_tabs"]] == [b]


def test_sync_vazio_fecha_todas(env):
    auth, _, db, p1, p2, *_ = env
    r = auth.put("/api/timeline/tabs/state", json={
        "project_id": p1, "open_timeline_ids": [], "active_timeline_id": None})
    assert r.status_code == 200, r.text
    assert all(v == (0, 0) for v in _rows(db, p1).values())
    assert r.json()["open_tabs"] == []
    assert any(v == (1, 1) for v in _rows(db, p2).values())
