"""Testes do Gate H3 (Schema v4 / Bloco 4G):
- Migração v3 -> v4 em banco sintético
- Idempotência e backup único
- Preservação de FKs em tabelas filhas (scene, script_extraction, entity_mention, detected_object)
  sem reescrita para *_old ou *_v4 (PRAGMA legacy_alter_table = ON)
- Aceitação de production_doc.doc_type='credits', entity.realm='referencia' e transcript_correcao.regra/nivel
- Rotas projects (/docs) e entities (POST/PATCH realm='referencia')
- Round-trip completo via SyncService
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from src.config import CONFIG
from src.db.connection import get_db
from src.db.schema import SCHEMA_SQL, SCHEMA_VERSION, get_schema_version, init_db
from src.search.semantic import SemanticSearch
from src.services.sync import SyncService


def _criar_banco_v3_sintetico(db_path: Path) -> None:
    """Constrói um banco fiel ao estado da versão 3 (antes do Gate H3 v4)."""
    sql_v3 = (
        SCHEMA_SQL
        .replace(
            "doc_type TEXT CHECK(doc_type IN ('script', 'outline', 'notes', 'credits', 'other')) DEFAULT 'other'",
            "doc_type TEXT CHECK(doc_type IN ('script', 'outline', 'notes', 'other')) DEFAULT 'other'",
        )
        .replace(
            "realm TEXT CHECK(realm IN ('production','story','referencia')) DEFAULT 'production'",
            "realm TEXT CHECK(realm IN ('production','story')) DEFAULT 'production'",
        )
        .replace("    regra TEXT,\n    nivel TEXT DEFAULT 'certeza',\n", "")
    )
    conn = sqlite3.connect(str(db_path))
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(sql_v3)
    # Adiciona colunas que a migração dinâmica de v3 já teria no banco
    conn.execute("ALTER TABLE production_doc ADD COLUMN byte_hash TEXT")
    conn.execute("ALTER TABLE production_doc ADD COLUMN content_hash TEXT")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_production_doc_byte_hash ON production_doc(project_id, byte_hash)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_production_doc_content_hash ON production_doc(project_id, content_hash)")

    # Popula dados com FKs em todas as tabelas filhas de production_doc e entity
    conn.execute("INSERT INTO project (id, name, description) VALUES (1, 'Monstro v3', 'Teste migração')")
    conn.execute(
        "INSERT INTO video (id, project_id, filename, filepath, hash, duration) "
        "VALUES (10, 1, 'entrevista.mp4', '/tmp/entrevista.mp4', 'hv10', 30.0)"
    )
    conn.execute(
        "INSERT INTO production_doc (id, project_id, filename, content, doc_type, byte_hash, content_hash) "
        "VALUES (5, 1, 'roteiro.txt', 'CENA 1 - INT. CASA', 'script', 'bh5', 'ch5')"
    )
    conn.execute(
        "INSERT INTO scene (id, project_id, doc_id, number, heading) "
        "VALUES (20, 1, 5, 1, 'INT. CASA - DIA')"
    )
    conn.execute(
        "INSERT INTO script_extraction (id, project_id, doc_id, content_hash, status) "
        "VALUES (30, 1, 5, 'ch5', 'done')"
    )
    conn.execute(
        "INSERT INTO entity (id, project_id, entity_type, name, aliases, status, realm, role) "
        "VALUES (40, 1, 'person', 'Radha', '[]', 'confirmed', 'production', 'Montadora')"
    )
    conn.execute(
        "INSERT INTO entity (id, project_id, entity_type, name, status, realm, linked_entity_id) "
        "VALUES (41, 1, 'person', 'Mabel', 'confirmed', 'story', 40)"
    )
    conn.execute(
        "INSERT INTO entity_mention (id, entity_id, project_id, video_id, timestamp, source, status) "
        "VALUES (50, 40, 1, 10, 1.5, 'human_audit', 'confirmed')"
    )
    conn.execute(
        "INSERT INTO detected_object (id, project_id, video_id, timestamp, label, bounding_box, confidence, detector_model, entity_id, scene_id) "
        "VALUES (60, 1, 10, 2.0, 'claquete', '[10,10,100,100]', 0.9, 'gemini_spatial', 40, 20)"
    )
    conn.execute(
        "INSERT INTO transcript_correcao (id, video_id, start_time, end_time, antes, depois, origem, status) "
        "VALUES (70, 10, 1.0, 1.5, 'Rada', 'Radha', 'local', 'aplicada')"
    )
    conn.execute("PRAGMA user_version = 3")
    conn.commit()
    conn.close()


def test_migracao_v3_para_v4_preserva_dados_fks_e_e_idempotente(tmp_path):
    db_path = tmp_path / "banco_v3.db"
    _criar_banco_v3_sintetico(db_path)

    # Verifica estado v3 antes da migração
    c = sqlite3.connect(str(db_path))
    assert get_schema_version(c) == 3
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("INSERT INTO production_doc (project_id, filename, content, doc_type) VALUES (1, 'c.txt', 'x', 'credits')")
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("INSERT INTO entity (project_id, entity_type, name, realm) VALUES (1, 'person', 'Ref', 'referencia')")
    tc_cols_v3 = {r[1] for r in c.execute("PRAGMA table_info(transcript_correcao)")}
    assert "regra" not in tc_cols_v3 and "nivel" not in tc_cols_v3
    c.close()

    # Migra v3 -> v4
    init_db(db_path)
    assert SCHEMA_VERSION == 4
    assert len(list(tmp_path.glob("banco_v3.db.pre_v4_*.bak"))) == 1

    c = sqlite3.connect(str(db_path))
    c.row_factory = sqlite3.Row
    c.execute("PRAGMA foreign_keys = ON")
    assert get_schema_version(c) == 4
    assert c.execute("PRAGMA foreign_key_check").fetchall() == []

    # Nenhuma tabela filha pode apontar para *_v4 ou *_old
    for tbl in ("scene", "script_extraction", "entity_mention", "detected_object", "entity"):
        ddl = c.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (tbl,)).fetchone()[0]
        assert "production_doc_v4" not in ddl, f"{tbl} corrompida: {ddl}"
        assert "entity_v4" not in ddl, f"{tbl} corrompida: {ddl}"
        assert "_old" not in ddl, f"{tbl} corrompida: {ddl}"

    # Confirma referências corretas via PRAGMA foreign_key_list
    assert any(r[2] == "production_doc" for r in c.execute("PRAGMA foreign_key_list(scene)"))
    assert any(r[2] == "production_doc" for r in c.execute("PRAGMA foreign_key_list(script_extraction)"))
    assert any(r[2] == "entity" for r in c.execute("PRAGMA foreign_key_list(entity_mention)"))
    assert any(r[2] == "entity" for r in c.execute("PRAGMA foreign_key_list(detected_object)"))

    # Dados migrados intactos
    doc = c.execute("SELECT * FROM production_doc WHERE id = 5").fetchone()
    assert doc["filename"] == "roteiro.txt" and doc["byte_hash"] == "bh5" and doc["content_hash"] == "ch5"
    ent = c.execute("SELECT * FROM entity WHERE id = 41").fetchone()
    assert ent["name"] == "Mabel" and ent["linked_entity_id"] == 40
    tc = c.execute("SELECT * FROM transcript_correcao WHERE id = 70").fetchone()
    assert tc["antes"] == "Rada" and tc["depois"] == "Radha" and tc["nivel"] == "certeza" and tc["regra"] is None

    # Novos valores de CHECK funcionam e inválidos continuam bloqueados
    c.execute("INSERT INTO production_doc (project_id, filename, content, doc_type) VALUES (1, 'creditos.txt', 'Direção: Thiago', 'credits')")
    c.execute("INSERT INTO entity (project_id, entity_type, name, realm) VALUES (1, 'person', 'Kurosawa', 'referencia')")
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("INSERT INTO production_doc (project_id, filename, content, doc_type) VALUES (1, 'x.txt', 'x', 'invalido')")
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("INSERT INTO entity (project_id, entity_type, name, realm) VALUES (1, 'person', 'X', 'invalido')")

    # ON DELETE CASCADE / SET NULL continuam funcionando de verdade nas FKs
    c.execute("DELETE FROM production_doc WHERE id = 5")
    assert c.execute("SELECT COUNT(*) FROM scene WHERE id = 20").fetchone()[0] == 0
    assert c.execute("SELECT COUNT(*) FROM script_extraction WHERE id = 30").fetchone()[0] == 0
    c.execute("DELETE FROM entity WHERE id = 40")
    assert c.execute("SELECT COUNT(*) FROM entity_mention WHERE id = 50").fetchone()[0] == 0
    assert c.execute("SELECT entity_id FROM detected_object WHERE id = 60").fetchone()[0] is None
    assert c.execute("SELECT linked_entity_id FROM entity WHERE id = 41").fetchone()[0] is None
    c.commit()
    c.close()

    # Idempotência: segunda execução não cria novo backup nem falha
    init_db(db_path)
    assert len(list(tmp_path.glob("banco_v3.db.pre_v4_*.bak"))) == 1
    c = sqlite3.connect(str(db_path))
    assert get_schema_version(c) == 4
    assert c.execute("PRAGMA foreign_key_check").fetchall() == []
    c.close()


def test_rotas_aceitam_doc_type_credits_e_realm_referencia(tmp_path, monkeypatch):
    from src.api.server import app

    db_path = tmp_path / "rotas_v4.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", db_path)
    monkeypatch.setattr(CONFIG, "QDRANT_DB_PATH", tmp_path / "qdrant")
    init_db(db_path)

    class _FakeSearch:
        def index_production_doc(self, *a, **k):
            return None

    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: _FakeSearch()))

    client = TestClient(app)
    r_doc = client.post(
        "/api/project/1/docs?doc_type=credits",
        files={"file": ("creditos.txt", b"Direcao: Thiago Moyses\nSom: Bruno Wambier", "text/plain")},
    )
    assert r_doc.status_code == 200, r_doc.text
    doc_id = r_doc.json()["doc_id"]

    r_doc_bad = client.post(
        "/api/project/1/docs?doc_type=nao_existe",
        files={"file": ("x.txt", b"conteudo", "text/plain")},
    )
    assert r_doc_bad.status_code == 400

    r_ent = client.post(
        "/api/entities",
        json={"project_id": 1, "name": "Hitchcock", "entity_type": "person", "realm": "referencia"},
    )
    assert r_ent.status_code == 200, r_ent.text
    eid = r_ent.json()["entity_id"]

    r_ent2 = client.post(
        "/api/entities",
        json={"project_id": 1, "name": "Kubrick", "entity_type": "person"},
    )
    assert r_ent2.status_code == 200
    eid2 = r_ent2.json()["entity_id"]
    r_patch = client.patch(f"/api/entities/{eid2}", json={"realm": "referencia"})
    assert r_patch.status_code == 200, r_patch.text

    r_patch_bad = client.patch(f"/api/entities/{eid2}", json={"realm": "desconhecido"})
    assert r_patch_bad.status_code == 400

    with get_db(db_path) as conn:
        assert conn.execute("SELECT doc_type FROM production_doc WHERE id = ?", (doc_id,)).fetchone()[0] == "credits"
        assert conn.execute("SELECT realm FROM entity WHERE id = ?", (eid,)).fetchone()[0] == "referencia"
        assert conn.execute("SELECT realm FROM entity WHERE id = ?", (eid2,)).fetchone()[0] == "referencia"


def test_sync_roundtrip_v4_preserva_credits_referencia_e_regra_nivel(tmp_path, monkeypatch):
    db_path = tmp_path / "sync_v4.db"
    proxies_dir = tmp_path / "proxies"
    proxies_dir.mkdir(parents=True, exist_ok=True)
    (proxies_dir / "photos").mkdir(parents=True, exist_ok=True)

    monkeypatch.setattr(CONFIG, "DB_PATH", db_path)
    monkeypatch.setattr(CONFIG, "QDRANT_DB_PATH", tmp_path / "qdrant")
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", proxies_dir)
    init_db(db_path)

    class _FakeQdrant:
        is_available = True
        client = object()
        error_message = None

        def get_video_vision_frames(self, *a, **k):
            return []

        def index_broll_descriptions(self, *a, **k):
            return None

        def index_photo_description(self, *a, **k):
            return None

        def index_production_doc(self, *a, **k):
            return None

        def index_transcript_chunks(self, *a, **k):
            return None

    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: _FakeQdrant()))

    with get_db(db_path) as conn:
        pid = conn.execute("INSERT INTO project (name, description) VALUES ('Origem v4', 'sync')").lastrowid
        vid = conn.execute(
            "INSERT INTO video (project_id, filename, filepath, hash, duration) VALUES (?, 'v1.mp4', '/tmp/v1.mp4', 'h1', 10.0)",
            (pid,),
        ).lastrowid
        conn.execute(
            "INSERT INTO production_doc (project_id, filename, content, doc_type) VALUES (?, 'creditos.txt', 'Direção: Radha', 'credits')",
            (pid,),
        )
        conn.execute(
            "INSERT INTO entity (project_id, entity_type, name, status, realm) VALUES (?, 'person', 'Tarkovsky', 'confirmed', 'referencia')",
            (pid,),
        )
        conn.execute(
            "INSERT INTO transcript_correcao (video_id, start_time, end_time, antes, depois, origem, status, regra, nivel) "
            "VALUES (?, 1.0, 1.5, 'Rada', 'Radha', 'humano', 'aplicada', 'decisao_humana', 'humano')",
            (vid,),
        )
        conn.commit()

    pacote = SyncService.get_project_all_data(pid)
    assert pacote["manifest"]["schema_version"] == 4
    report = SyncService.import_project_package(pacote)
    novo_pid = report["project_id"]
    assert novo_pid != pid

    with get_db(db_path) as conn:
        doc = conn.execute("SELECT doc_type, filename FROM production_doc WHERE project_id = ?", (novo_pid,)).fetchone()
        assert tuple(doc) == ("credits", "creditos.txt")
        ent = conn.execute("SELECT name, realm FROM entity WHERE project_id = ?", (novo_pid,)).fetchone()
        assert tuple(ent) == ("Tarkovsky", "referencia")
        tc = conn.execute(
            "SELECT tc.antes, tc.depois, tc.regra, tc.nivel FROM transcript_correcao tc "
            "JOIN video v ON v.id = tc.video_id WHERE v.project_id = ?",
            (novo_pid,),
        ).fetchone()
        assert tuple(tc) == ("Rada", "Radha", "decisao_humana", "humano")
