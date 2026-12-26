"""Testes do Gate H3 — Schema v2 (PRAGMA user_version = 2), ProjectRepository e SyncService."""
from __future__ import annotations

import json
import sqlite3
from types import SimpleNamespace

import pytest

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.projects import ProjectRepository
from src.db.schema import SCHEMA_VERSION, get_schema_version, init_db
from src.search.semantic import SemanticSearch
from src.services.sync import SyncService


@pytest.fixture
def isolated_env(tmp_path, monkeypatch):
    db_path = tmp_path / "gate_h3.db"
    qdrant_path = tmp_path / "qdrant_h3"
    proxies_dir = tmp_path / "proxies"
    proxies_dir.mkdir(parents=True, exist_ok=True)
    (proxies_dir / "photos").mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(CONFIG, "DB_PATH", db_path)
    monkeypatch.setattr(CONFIG, "QDRANT_DB_PATH", qdrant_path)
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", proxies_dir)
    SemanticSearch._instance = None
    yield SimpleNamespace(
        root=tmp_path,
        db_path=db_path,
        qdrant_path=qdrant_path,
        proxies_dir=proxies_dir,
    )
    SemanticSearch._instance = None


class _FakeQdrant:
    is_available = True
    client = object()
    error_message = None

    def get_video_vision_frames(self, project_id: int, video_id: int):
        return []

    def index_broll_descriptions(self, *a, **kw):
        pass

    def index_photo_description(self, *a, **kw):
        pass

    def index_production_doc(self, *a, **kw):
        pass

    def index_transcript_chunks(self, *a, **kw):
        pass


def test_banco_novo_nasce_em_schema_v2(tmp_path):
    assert SCHEMA_VERSION == 3
    db_path = tmp_path / "fresh_v2.db"
    init_db(db_path)

    conn = sqlite3.connect(db_path)
    try:
        assert get_schema_version(conn) == SCHEMA_VERSION

        video_cols = {r[1] for r in conn.execute("PRAGMA table_info(video)").fetchall()}
        assert {"input_transform", "proxy_transform_hash"}.issubset(video_cols)

        tl_cols = {r[1] for r in conn.execute("PRAGMA table_info(timeline)").fetchall()}
        assert {
            "kind",
            "parent_timeline_id",
            "is_open",
            "tab_order",
            "is_active",
            "ui_state_json",
            "updated_at",
        }.issubset(tl_cols)

        lut_cols = {r[1] for r in conn.execute("PRAGMA table_info(lut)").fetchall()}
        assert {
            "id",
            "nome",
            "dimensao",
            "tamanho",
            "dominio_min",
            "dominio_max",
            "papel",
            "entrada",
            "saida",
            "bytes",
            "importada_em",
        }.issubset(lut_cols)

        idx_names = {
            r[0]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='index'").fetchall()
        }
        assert "idx_timeline_project_tabs" in idx_names
        assert "idx_timeline_parent" in idx_names
    finally:
        conn.close()


def test_migracao_v1_para_v2_com_backup_wal_e_idempotencia(tmp_path):
    db_path = tmp_path / "legacy_v1.db"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        PRAGMA user_version = 1;
        CREATE TABLE project (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT);
        CREATE TABLE video (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
            filename TEXT NOT NULL,
            filepath TEXT NOT NULL,
            hash TEXT NOT NULL,
            UNIQUE(project_id, hash)
        );
        CREATE TABLE timeline (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            description TEXT,
            sequence_json TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT '2026-10-01 12:00:00'
        );
        INSERT INTO project (id, name, description) VALUES (1, 'Doc V1', 'Desc');
        INSERT INTO video (id, project_id, filename, filepath, hash) VALUES (1, 1, 'a.mp4', '/a.mp4', 'h1');
        INSERT INTO timeline (id, project_id, name, description, sequence_json)
        VALUES (10, 1, 'Corte Principal', 'v1', '{"version":2,"fps":24,"tracks":[],"clips":[]}');
        """
    )
    conn.commit()
    conn.close()

    init_db(db_path)

    backups = list(tmp_path.glob(f"legacy_v1.db.pre_v{SCHEMA_VERSION}_*.bak"))
    assert len(backups) == 1
    bkp = sqlite3.connect(backups[0])
    assert bkp.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert bkp.execute("SELECT name FROM timeline WHERE id = 10").fetchone()[0] == "Corte Principal"
    bkp.close()

    mig = sqlite3.connect(db_path)
    mig.row_factory = sqlite3.Row
    mig.execute("PRAGMA foreign_keys = ON")
    try:
        assert get_schema_version(mig) == SCHEMA_VERSION
        assert mig.execute("PRAGMA foreign_key_check").fetchall() == []
        row = dict(mig.execute("SELECT * FROM timeline WHERE id = 10").fetchone())
        assert row["kind"] == "sequence"
        assert row["parent_timeline_id"] is None
        assert row["is_open"] == 0
        assert row["tab_order"] == 0
        assert row["is_active"] == 0
        assert row["updated_at"] == "2026-10-01 12:00:00"
    finally:
        mig.close()

    # Segunda execução é idempotente e não gera novo backup
    init_db(db_path)
    assert len(list(tmp_path.glob(f"legacy_v1.db.pre_v{SCHEMA_VERSION}_*.bak"))) == 1


def test_migracao_v0_para_v2_em_cadeia(tmp_path):
    db_path = tmp_path / "legacy_v0_chain.db"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        PRAGMA user_version = 0;
        CREATE TABLE project (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, description TEXT);
        CREATE TABLE video (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
            filename TEXT NOT NULL,
            filepath TEXT NOT NULL,
            hash TEXT UNIQUE NOT NULL,
            duration REAL DEFAULT 12.0
        );
        CREATE TABLE timeline (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
            name TEXT NOT NULL,
            sequence_json TEXT NOT NULL,
            created_at TIMESTAMP DEFAULT '2026-09-01 10:00:00'
        );
        INSERT INTO project (id, name) VALUES (1, 'Legado V0');
        INSERT INTO video (id, project_id, filename, filepath, hash) VALUES (1, 1, 'v.mp4', '/v.mp4', 'hv0');
        INSERT INTO timeline (id, project_id, name, sequence_json) VALUES (5, 1, 'TL V0', '[]');
        """
    )
    conn.commit()
    conn.close()

    init_db(db_path)

    conn = sqlite3.connect(db_path)
    try:
        assert get_schema_version(conn) == SCHEMA_VERSION
        assert conn.execute("PRAGMA foreign_key_check").fetchall() == []
        video_cols = {r[1] for r in conn.execute("PRAGMA table_info(video)").fetchall()}
        assert {"input_transform", "proxy_transform_hash"}.issubset(video_cols)
        tl_cols = {r[1] for r in conn.execute("PRAGMA table_info(timeline)").fetchall()}
        assert {"kind", "parent_timeline_id", "updated_at"}.issubset(tl_cols)
        assert conn.execute("SELECT kind FROM timeline WHERE id = 5").fetchone()[0] == "sequence"
    finally:
        conn.close()


def test_project_repository_crud_timelines_abas_e_clones(isolated_env):
    init_db(isolated_env.db_path)

    with get_db(isolated_env.db_path) as conn:
        proj_id = ProjectRepository.create(conn, "Projeto Abas", "Teste CRUD")
        seq_id = ProjectRepository.save_timeline(
            conn,
            proj_id,
            "Corte Principal",
            "Sequência base",
            cuts=[{"id": "c1", "type": "video", "video_id": 1, "in": 0.0, "out": 2.0, "track": "V1", "timeline_start": 0.0}],
            fps=24.0,
            width=1920,
            height=1080,
            kind="sequence",
            is_open=True,
            tab_order=0,
            is_active=True,
            ui_state_json=json.dumps({"playheadFrame": 12, "zoom": 1.5}),
        )
        clone_id = ProjectRepository.save_timeline(
            conn,
            proj_id,
            "Proposta IA #1",
            "Clone isolado",
            cuts=[{"id": "c2", "type": "video", "video_id": 1, "in": 0.5, "out": 2.5, "track": "V1", "timeline_start": 0.0}],
            kind="ai_clone",
            parent_timeline_id=seq_id,
            is_open=True,
            tab_order=1,
            is_active=False,
        )
        conn.commit()

        listed = ProjectRepository.list_timelines(conn, proj_id)
        assert len(listed) == 2
        by_id = {item["id"]: item for item in listed}
        assert by_id[seq_id]["kind"] == "sequence"
        assert by_id[seq_id]["is_open"] == 1
        assert by_id[seq_id]["is_active"] == 1
        assert by_id[seq_id]["clip_count"] == 1
        assert by_id[clone_id]["kind"] == "ai_clone"
        assert by_id[clone_id]["parent_timeline_id"] == seq_id

        detail = ProjectRepository.get_timeline(conn, clone_id)
        assert detail is not None
        assert detail["project_id"] == proj_id
        assert detail["kind"] == "ai_clone"
        assert detail["parent_timeline_id"] == seq_id
        assert detail["sequence"]["clips"][0]["id"] == "c2"

        # update_timeline parcial preserva sequence_json existente ao alterar apenas metadados
        ok = ProjectRepository.update_timeline(
            conn,
            clone_id,
            name="Proposta IA #1 (Revisada)",
            is_active=True,
            tab_order=2,
            ui_state_json=json.dumps({"playheadFrame": 24}),
        )
        assert ok is True
        # update_timeline alterando apenas cuts preserva fps/width/height do sequence_json
        assert ProjectRepository.update_timeline(
            conn,
            seq_id,
            cuts=[
                {"id": "c1", "type": "video", "video_id": 1, "in": 0.0, "out": 2.0, "track": "V1", "timeline_start": 0.0},
                {"id": "c3", "type": "video", "video_id": 1, "in": 2.0, "out": 4.0, "track": "V1", "timeline_start": 2.0},
            ],
        )
        conn.commit()

        seq_after = ProjectRepository.get_timeline(conn, seq_id)
        assert seq_after["sequence"]["width"] == 1920
        assert len(seq_after["sequence"]["clips"]) == 2

        clone_after = ProjectRepository.get_timeline(conn, clone_id)
        assert clone_after["name"] == "Proposta IA #1 (Revisada)"
        assert clone_after["is_active"] == 1
        assert clone_after["tab_order"] == 2
        assert clone_after["sequence"]["clips"][0]["id"] == "c2"

        # Excluir a sequência pai deve manter o clone com parent_timeline_id = NULL (ON DELETE SET NULL)
        assert ProjectRepository.delete_timeline(conn, seq_id) is True
        assert ProjectRepository.delete_timeline(conn, seq_id) is False
        conn.commit()

        orphan_clone = ProjectRepository.get_timeline(conn, clone_id)
        assert orphan_clone is not None
        assert orphan_clone["parent_timeline_id"] is None


def test_sync_roundtrip_preserva_cor_tecnica_abas_e_remapeia_parent_timeline(isolated_env, monkeypatch):
    init_db(isolated_env.db_path)
    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: _FakeQdrant()))

    input_tx = json.dumps({"tipo": "lut", "lut_id": "abc123", "interp": "tetrahedral"})
    with get_db(isolated_env.db_path) as conn:
        proj_id = ProjectRepository.create(conn, "Projeto Sync V2", "Roundtrip v2")
        vid_id = conn.execute(
            """
            INSERT INTO video (project_id, filename, filepath, hash, input_transform, proxy_transform_hash)
            VALUES (?, 'clip.mp4', '/clip.mp4', 'hash_sync_v2', ?, 'pxhash_01')
            """,
            (proj_id, input_tx),
        ).lastrowid
        main_tl_id = ProjectRepository.save_timeline(
            conn,
            proj_id,
            "Principal",
            "Base",
            cuts=[{"id": "k1", "type": "video", "video_id": vid_id, "in": 0.0, "out": 3.0, "track": "V1", "timeline_start": 0.0}],
            kind="sequence",
            is_open=True,
            tab_order=0,
            is_active=True,
            ui_state_json='{"zoom":1.2}',
        )
        clone_tl_id = ProjectRepository.save_timeline(
            conn,
            proj_id,
            "Clone IA",
            "Derivada",
            cuts=[{"id": "k2", "type": "video", "video_id": vid_id, "in": 0.5, "out": 2.5, "track": "V1", "timeline_start": 0.0}],
            kind="ai_clone",
            parent_timeline_id=main_tl_id,
            is_open=True,
            tab_order=1,
            is_active=False,
        )
        conn.commit()

    exported = SyncService.get_project_all_data(proj_id)
    assert exported is not None
    assert exported["manifest"]["schema_version"] == SCHEMA_VERSION
    assert "lut" not in exported

    # Reimporta como novo projeto e garante novo ID e remapeamento de parent_timeline_id
    exported_copy = json.loads(json.dumps(exported))
    imported_proj_id = SyncService.import_project_all_data(exported_copy)
    assert imported_proj_id != proj_id

    with get_db(isolated_env.db_path) as conn:
        v_row = conn.execute(
            "SELECT input_transform, proxy_transform_hash FROM video WHERE project_id = ?",
            (imported_proj_id,),
        ).fetchone()
        assert v_row["input_transform"] == input_tx
        assert v_row["proxy_transform_hash"] == "pxhash_01"

        timelines = ProjectRepository.list_timelines(conn, imported_proj_id)
        by_name = {t["name"]: t for t in timelines}
        new_main = by_name["Principal"]
        new_clone = by_name["Clone IA"]
        assert new_main["id"] != main_tl_id
        assert new_clone["id"] != clone_tl_id
        assert new_main["is_open"] == 1
        assert new_main["is_active"] == 1
        assert new_main["ui_state_json"] == '{"zoom":1.2}'
        assert new_clone["kind"] == "ai_clone"
        assert new_clone["parent_timeline_id"] == new_main["id"]
