"""Testes completos do Bloco 4G (Vocabulário, Correções, Regras de Estilo, API REST e MCP)."""
from __future__ import annotations

import json
import sqlite3
import sys
import types

import jsonschema
import pytest
from fastapi.testclient import TestClient

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.narrative import NarrativeRepository
from src.db.schema import init_db
from src.nlp import vocabulario as V
from src.search.semantic import SemanticSearch
from src.services.legendas_fonte import carregar_fontes_legendas
from src.services.settings_service import SettingsService
from src.tools import TOOL_REGISTRY
from src.tools.handlers import ToolExecutionContext
from tests.auth_helpers import auth_headers


def _palavras(texto: str, passo: float = 0.5, falante: str = "Falante A"):
    return [
        {
            "word": w,
            "start_time": round(i * passo, 3),
            "end_time": round(i * passo + 0.4, 3),
            "speaker_id": falante,
            "confidence": 0.95,
        }
        for i, w in enumerate(texto.split())
    ]


@pytest.fixture
def env_4g(tmp_path, monkeypatch):
    db_path = tmp_path / "vocab_4g.db"
    monkeypatch.setattr(CONFIG, "DB_PATH", db_path)
    monkeypatch.setattr(CONFIG, "QDRANT_DB_PATH", tmp_path / "qdrant_4g")
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", tmp_path / "proxies_vazio")
    SettingsService.invalidate()
    SemanticSearch._instance = None
    init_db(db_path)

    with get_db(db_path) as conn:
        conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'Monstro')")
        conn.execute(
            "INSERT INTO production_doc (project_id, filename, content, doc_type) VALUES (1, 'creditos.txt', ?, 'credits')",
            ("Direção: Thiago Moyses\nSom: Bruno Wambier\nMontagem: Radha\n",),
        )
        conn.execute(
            "INSERT INTO entity (id, project_id, entity_type, name, aliases, status, realm, role) "
            "VALUES (1, 1, 'person', 'Bruno Wambier Som', ?, 'confirmed', 'production', 'Som Direto')",
            (json.dumps(["Wambier", {"errado": "Zambier", "certo": "Wambier", "fala": True}]),),
        )
        conn.execute(
            "INSERT INTO entity (id, project_id, entity_type, name, aliases, status, realm, role) "
            "VALUES (2, 1, 'person', 'Suzana', ?, 'confirmed', 'production', 'Atriz')",
            (json.dumps(["Suzy"]),),
        )
        conn.execute(
            "INSERT INTO entity (id, project_id, entity_type, name, status, realm, linked_entity_id) "
            "VALUES (3, 1, 'person', 'MABEL', 'suggested', 'story', 2)"
        )
        conn.execute(
            "INSERT INTO entity (id, project_id, entity_type, name, status, realm) "
            "VALUES (4, 1, 'person', 'Kurosawa', 'confirmed', 'referencia')"
        )
        conn.execute(
            "INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type) "
            "VALUES (10, 1, 'entrevista1.mp4', '/tmp/nao_existe_10.mp4', 'h10', 20.0, 'interview')"
        )
        conn.execute(
            "INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type) "
            "VALUES (11, 1, 'entrevista2.mp4', '/tmp/nao_existe_11.mp4', 'h11', 20.0, 'interview')"
        )
        NarrativeRepository.save_transcript_words(
            conn,
            10,
            _palavras("O Vambier chegou com a Suzanna e depois a Suzanna riu e o Vambier saiu. camera estava boa."),
        )
        NarrativeRepository.save_transcript_words(
            conn,
            11,
            _palavras("Ontem o Vambier falou com a Suzanna no set."),
        )
        conn.commit()

    yield db_path
    SettingsService.invalidate()
    SemanticSearch._instance = None


# ── Vocabulário, pesos e exclusão de realm='referencia' ─────────────────────

def test_vocabulario_do_projeto_pesos_fontes_e_exclusao_referencia(env_4g):
    with get_db(env_4g) as conn:
        # realm='referencia' (Kurosawa) NÃO entra em pessoas(), para_transcritor() nem vocabulario_do_projeto()
        nomes_pessoas = [p["nome"] for p in V.pessoas(conn, 1)]
        assert "Kurosawa" not in nomes_pessoas
        assert "Kurosawa" not in V.para_transcritor(conn, 1)

        vocab = V.vocabulario_do_projeto(conn, 1)
        assert vocab["project_id"] == 1
        assert vocab["fontes"]["creditos"] >= 3
        assert vocab["fontes"]["cadastro"] >= 2
        assert vocab["fontes"]["roteiro"] >= 1
        assert vocab["fontes"]["dicionario"] == 1

        por_nome = {t["nome"]: t for t in vocab["termos"]}
        assert "Kurosawa" not in por_nome
        assert por_nome["Thiago Moyses"]["peso"] == 1.0
        assert por_nome["Thiago Moyses"]["origem"] == "creditos"
        assert por_nome["Suzana"]["peso"] == 0.9
        assert por_nome["Suzana"]["origem"] == "cadastro"
        assert por_nome["Mabel"]["peso"] == 0.85
        assert por_nome["Mabel"]["origem"] == "roteiro"
        # Palavra comum em minúscula no transcript entra em nunca_trocar
        assert "camera" in vocab["nunca_trocar"]


def test_guardar_original_com_regra_e_nivel_e_compat_v3(env_4g, tmp_path):
    with get_db(env_4g) as conn:
        antes = _palavras("A Rada chegou")
        depois = [dict(antes[0], _i=0), dict(antes[1], word="Radha", _i=1), dict(antes[2], _i=2)]
        V.guardar_original(conn, 10, antes, depois, origem="local", regra="grafia_som", nivel="certeza")
        row = conn.execute(
            "SELECT antes, depois, origem, regra, nivel FROM transcript_correcao WHERE video_id = 10"
        ).fetchone()
        assert tuple(row) == ("Rada", "Radha", "local", "grafia_som", "certeza")

    # Banco v3 sem colunas regra/nivel
    db_v3 = sqlite3.connect(":memory:")
    db_v3.execute(
        "CREATE TABLE transcript_correcao ("
        "id INTEGER PRIMARY KEY AUTOINCREMENT, video_id INTEGER, start_time REAL, end_time REAL, "
        "antes TEXT, depois TEXT, origem TEXT DEFAULT 'local', status TEXT DEFAULT 'aplicada')"
    )
    V.guardar_original(db_v3, 1, antes, depois, regra="grafia_som", nivel="certeza")
    row_v3 = db_v3.execute("SELECT antes, depois, origem FROM transcript_correcao").fetchone()
    assert row_v3 == ("Rada", "Radha", "local")
    db_v3.close()


# ── Detecção determinística e desfazer (1->1 e N->1) ────────────────────────

def test_detectar_nomes_suspeitos_video_e_legendas_fonte(env_4g):
    with get_db(env_4g) as conn:
        info = V.detectar_nomes_suspeitos_video(conn, 1, 10)
        assert info["video_id"] == 10 and info["project_id"] == 1
        pares = {(s["antes"], s["depois"]) for s in info["sugeridas"]}
        assert ("Vambier", "Wambier") in pares
        assert ("Suzanna", "Suzana") in pares
        assert all(s["nivel"] == "provavel" and s["similaridade"] >= 0.85 for s in info["sugeridas"])

        # carregar_fontes_legendas inclui nomes_suspeitos e correcoes_aplicadas
        fontes = carregar_fontes_legendas(conn, [10], filtrar_alucinacao=False, auditar_voz=False, refinar_tempos=False)
        v10 = fontes["videos"]["10"]
        assert "nomes_suspeitos" in v10 and "correcoes_aplicadas" in v10
        assert any(s["antes"] == "Vambier" for s in v10["nomes_suspeitos"])


def test_desfazer_correcao_1_para_1_e_n_para_1(env_4g):
    with get_db(env_4g) as conn:
        # 1->1: troca 'Vambier' -> 'Wambier' via decidir e depois desfaz
        dec = V.decidir_nome_suspeito(conn, 1, 10, 0.5, 0.9, "Vambier", "Wambier", "trocar_aqui")
        assert dec["afetados"] == 1
        cid_1 = conn.execute(
            "SELECT id FROM transcript_correcao WHERE video_id = 10 AND antes = 'Vambier' ORDER BY id DESC LIMIT 1"
        ).fetchone()[0]
        assert conn.execute("SELECT word FROM transcript WHERE video_id = 10 AND start_time = 0.5").fetchone()[0] == "Wambier"

        res_u1 = V.desfazer_correcao(conn, cid_1)
        assert res_u1 == {"correcao_id": cid_1, "video_id": 10, "antes": "Vambier", "depois": "Wambier"}
        assert conn.execute("SELECT word FROM transcript WHERE video_id = 10 AND start_time = 0.5").fetchone()[0] == "Vambier"
        assert conn.execute("SELECT status FROM transcript_correcao WHERE id = ?", (cid_1,)).fetchone()[0] == "desfeita"
        utt = " ".join(r[0] for r in conn.execute("SELECT text FROM dialogue_utterance WHERE video_id = 10"))
        assert "Vambier" in utt

        # Desfazer de novo deve falhar com ValueError
        with pytest.raises(ValueError):
            V.desfazer_correcao(conn, cid_1)

        # N->1: "a Mabel" virou "Mabel" no intervalo [2.0, 3.0]
        NarrativeRepository.save_transcript_words(
            conn,
            11,
            [
                {"word": "Oi", "start_time": 0.0, "end_time": 0.4, "speaker_id": "SpkX", "confidence": 0.9},
                {"word": "Mabel", "start_time": 2.0, "end_time": 3.0, "speaker_id": "SpkX", "confidence": 0.88},
                {"word": "fim", "start_time": 3.5, "end_time": 3.9, "speaker_id": "SpkX", "confidence": 0.9},
            ],
        )
        cid_n = conn.execute(
            "INSERT INTO transcript_correcao (video_id, start_time, end_time, antes, depois, origem, status, regra, nivel) "
            "VALUES (11, 2.0, 3.0, 'a Mabel', 'Mabel', 'local', 'aplicada', 'regra_n1', 'certeza')"
        ).lastrowid
        conn.commit()

        V.desfazer_correcao(conn, cid_n)
        rest = conn.execute(
            "SELECT word, start_time, end_time, speaker_id, confidence FROM transcript WHERE video_id = 11 ORDER BY start_time, id"
        ).fetchall()
        assert [r[0] for r in rest] == ["Oi", "a", "Mabel", "fim"]
        assert rest[1][1] == pytest.approx(2.0, abs=0.01)
        assert rest[2][2] == pytest.approx(3.0, abs=0.01)
        assert rest[1][2] == pytest.approx(rest[2][1], abs=0.01)
        assert rest[1][3] == "SpkX" and rest[2][3] == "SpkX"
        assert rest[1][4] == pytest.approx(0.88) and rest[2][4] == pytest.approx(0.88)
        utt11 = " ".join(r[0] for r in conn.execute("SELECT text FROM dialogue_utterance WHERE video_id = 11"))
        assert "Oi a Mabel fim" in utt11


# ── As 4 ações de decidir_nome_suspeito, propor_regra e confirmar_regra ────

def test_decidir_4_acoes_propor_regra_no_3o_aceite_e_confirmar_regra(env_4g):
    with get_db(env_4g) as conn:
        # 1º aceite (trocar_aqui em video 10, primeira ocorrência de Suzanna t=2.5)
        sugs = V.detectar_nomes_suspeitos_video(conn, 1, 10)["sugeridas"]
        suz_oc = [s for s in sugs if s["antes"] == "Suzanna"]
        assert len(suz_oc) == 2

        r1 = V.decidir_nome_suspeito(conn, 1, 10, suz_oc[0]["start_time"], suz_oc[0]["end_time"], "Suzanna", "Suzana", "trocar_aqui")
        assert r1["afetados"] == 1 and r1["total_aceites_par"] == 1 and r1["propor_regra"] is False

        # 2º aceite (segunda ocorrência em video 10)
        r2 = V.decidir_nome_suspeito(conn, 1, 10, suz_oc[1]["start_time"], suz_oc[1]["end_time"], "Suzanna", "Suzana", "trocar_aqui")
        assert r2["afetados"] == 1 and r2["total_aceites_par"] == 2 and r2["propor_regra"] is False

        # 3º aceite (ocorrência em video 11) -> propor_regra vira True!
        sugs11 = V.detectar_nomes_suspeitos_video(conn, 1, 11)["sugeridas"]
        suz11 = next(s for s in sugs11 if s["antes"] == "Suzanna")
        r3 = V.decidir_nome_suspeito(conn, 1, 11, suz11["start_time"], suz11["end_time"], "Suzanna", "Suzana", "trocar_aqui")
        assert r3["afetados"] == 1 and r3["total_aceites_par"] == 3 and r3["propor_regra"] is True

        # trocar_todas: troca Vambier em todos os vídeos do projeto (2 no vid 10 + 1 no vid 11 = 3)
        r_all = V.decidir_nome_suspeito(conn, 1, 10, 0.5, 0.9, "Vambier", "Wambier", "trocar_todas")
        assert r_all["afetados"] == 3
        assert set(r_all["video_ids_afetados"]) == {10, 11}
        assert r_all["total_aceites_par"] == 3 and r_all["propor_regra"] is True

        # manter: marca ocorrência específica como rejeitada e ela some das sugestões
        NarrativeRepository.save_transcript_words(conn, 11, _palavras("A Radhaa falou e a Radhaa sorriu"))
        sugs_rad = [s for s in V.detectar_nomes_suspeitos_video(conn, 1, 11)["sugeridas"] if s["antes"] == "Radhaa"]
        assert len(sugs_rad) == 2
        V.decidir_nome_suspeito(conn, 1, 11, sugs_rad[0]["start_time"], sugs_rad[0]["end_time"], "Radhaa", "Radha", "manter")
        sugs_rad_pos = [s for s in V.detectar_nomes_suspeitos_video(conn, 1, 11)["sugeridas"] if s["antes"] == "Radhaa"]
        assert len(sugs_rad_pos) == 1

        # nao_e_nome: grava em vocabulario.nunca_trocar e elimina todas as ocorrências futuras
        V.decidir_nome_suspeito(conn, 1, 11, sugs_rad_pos[0]["start_time"], sugs_rad_pos[0]["end_time"], "Radhaa", "Radha", "nao_e_nome")
        assert "radhaa" in V.vocabulario_do_projeto(conn, 1)["nunca_trocar"]
        assert [s for s in V.detectar_nomes_suspeitos_video(conn, 1, 11)["sugeridas"] if s["antes"] == "Radhaa"] == []

        # confirmar_regra_vocabulario: grava sem duplicar no entity.aliases dono
        c1 = V.confirmar_regra_vocabulario(conn, 1, "Vambier", "Wambier")
        assert c1["status"] == "ok" and c1["entity_id"] == 1 and c1["adicionada"] is True
        c2 = V.confirmar_regra_vocabulario(conn, 1, "Vambier", "Wambier")
        assert c2["adicionada"] is False
        aliases = json.loads(conn.execute("SELECT aliases FROM entity WHERE id = 1").fetchone()[0])
        assert aliases.count({"errado": "Vambier", "certo": "Wambier", "fala": True}) == 1


# ── Rotas REST /api/vocabulario/* ───────────────────────────────────────────

def test_rotas_rest_vocabulario_e_regras_estilo(env_4g, monkeypatch):
    from src.api.server import app

    # Simula Qdrant quebrado para garantir que /desfazer e /decidir NUNCA retornam 500
    class _BrokenQdrant:
        def index_transcript_chunks(self, *a, **k):
            raise RuntimeError("Qdrant offline no teste")

    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: _BrokenQdrant()))

    # Usa o módulo real src.legendas.estilo (já presente na worktree)
    from src.legendas.estilo import carregar_regras_padrao
    regras_padrao = carregar_regras_padrao()
    id_ativa_padrao = next(r["id"] for r in regras_padrao if r.get("ativo_padrao", True))
    id_inativa_padrao = next((r["id"] for r in regras_padrao if not r.get("ativo_padrao", True)), None)

    anon = TestClient(app)
    auth = TestClient(app, headers=auth_headers())

    # GET vocabulário do projeto
    r_proj = anon.get("/api/vocabulario/project/1")
    assert r_proj.status_code == 200
    body_proj = r_proj.json()
    assert "termos" in body_proj and "nunca_trocar" in body_proj and "fontes" in body_proj

    # GET correções do vídeo
    r_vid = anon.get("/api/vocabulario/video/10/correcoes")
    assert r_vid.status_code == 200
    d_vid = r_vid.json()
    assert d_vid["video_id"] == 10 and d_vid["project_id"] == 1
    assert any(s["antes"] == "Vambier" for s in d_vid["sugeridas"])

    # Auth obrigatório em POST /decidir, POST /desfazer, POST /regras/confirmar e PUT /regras-estilo
    dec_payload = {
        "project_id": 1, "video_id": 10, "start_time": 0.5, "end_time": 0.9,
        "antes": "Vambier", "depois": "Wambier", "acao": "trocar_aqui",
    }
    assert anon.post("/api/vocabulario/decidir", json=dec_payload).status_code == 401
    assert anon.post("/api/vocabulario/regras/confirmar", json={"project_id": 1, "antes": "Vambier", "depois": "Wambier"}).status_code == 401
    assert anon.put("/api/vocabulario/regras-estilo", json={"project_id": 1, "desativadas": [id_ativa_padrao]}).status_code == 401

    # POST /decidir com auth (mesmo com Qdrant falhando -> 200 OK!)
    r_dec = auth.post("/api/vocabulario/decidir", json=dec_payload)
    assert r_dec.status_code == 200, r_dec.text
    assert r_dec.json()["status"] == "ok" and r_dec.json()["afetados"] == 1

    # Busca correcao_id e chama POST /desfazer (sem auth -> 401; com auth -> 200 mesmo com Qdrant falhando!)
    aplicadas = auth.get("/api/vocabulario/video/10/correcoes").json()["aplicadas"]
    cid = aplicadas[0]["id"]
    assert anon.post(f"/api/vocabulario/correcoes/{cid}/desfazer").status_code == 401
    r_und = auth.post(f"/api/vocabulario/correcoes/{cid}/desfazer")
    assert r_und.status_code == 200, r_und.text
    assert r_und.json()["status"] == "ok" and r_und.json()["correcao_id"] == cid

    # POST /regras/confirmar
    r_conf = auth.post("/api/vocabulario/regras/confirmar", json={"project_id": 1, "antes": "Suzanna", "depois": "Suzana"})
    assert r_conf.status_code == 200 and r_conf.json()["status"] == "ok"

    # PUT e GET /regras-estilo (escopo projeto, integrado com src.legendas.estilo real)
    ativadas_payload = [id_inativa_padrao] if id_inativa_padrao else []
    r_put = auth.put(
        "/api/vocabulario/regras-estilo",
        json={
            "project_id": 1,
            "desativadas": [id_ativa_padrao],
            "ativadas": ativadas_payload,
            "customizadas": [{"id": "c1", "de": "\\bpq\\b", "para": "porque", "escopo": "cue"}],
        },
    )
    assert r_put.status_code == 200, r_put.text
    r_get = auth.get("/api/vocabulario/regras-estilo?project_id=1")
    assert r_get.status_code == 200
    est = r_get.json()
    assert est["desativadas"] == [id_ativa_padrao]
    assert est["ativadas"] == ativadas_payload
    assert est["customizadas"] == [{"id": "c1", "de": "\\bpq\\b", "para": "porque", "escopo": "cue"}]
    by_id = {r["id"]: r for r in est["regras"]}
    assert by_id[id_ativa_padrao]["ativo"] is False
    if id_inativa_padrao:
        assert by_id[id_inativa_padrao]["ativo"] is True
    assert "c1" in by_id and by_id["c1"]["ativo"] is True


# ── Tools MCP revisar_nomes e aplicar_correcao_nome ─────────────────────────

def test_tools_mcp_revisar_e_aplicar_correcao_nome(env_4g):
    spec_rev = TOOL_REGISTRY.get("revisar_nomes")
    spec_apl = TOOL_REGISTRY.get("aplicar_correcao_nome")
    assert spec_rev is not None and spec_rev.read_only is True and "lite" in spec_rev.profiles and "full" in spec_rev.profiles
    assert spec_apl is not None and spec_apl.read_only is False and spec_apl.profiles == frozenset(("full",))
    assert spec_apl.requires_confirmation is True

    # JSON Schema válido (Draft 2020-12)
    jsonschema.Draft202012Validator.check_schema(spec_rev.to_mcp_tool()["inputSchema"])
    jsonschema.Draft202012Validator.check_schema(spec_apl.to_mcp_tool()["inputSchema"])

    ctx = ToolExecutionContext(project_id=1, source="mcp")
    ok, raw = TOOL_REGISTRY.validate_and_execute("revisar_nomes", {"project_id": 1}, ctx)
    assert ok is True
    rel = json.loads(raw)
    assert rel["ok"] is True and rel["total_sugeridas"] >= 3

    # Aplica troca via MCP
    ok2, raw2 = TOOL_REGISTRY.validate_and_execute(
        "aplicar_correcao_nome",
        {
            "acao": "trocar_aqui",
            "project_id": 1,
            "video_id": 10,
            "start_time": 0.5,
            "end_time": 0.9,
            "antes": "Vambier",
            "depois": "Wambier",
        },
        ctx,
    )
    assert ok2 is True
    res2 = json.loads(raw2)
    assert res2["ok"] is True and res2["afetados"] == 1

    # Desfaz via MCP
    with get_db(env_4g) as conn:
        cid = conn.execute("SELECT id FROM transcript_correcao WHERE video_id = 10 ORDER BY id DESC LIMIT 1").fetchone()[0]
    ok3, raw3 = TOOL_REGISTRY.validate_and_execute(
        "aplicar_correcao_nome",
        {"acao": "desfazer", "correcao_id": cid},
        ctx,
    )
    assert ok3 is True
    res3 = json.loads(raw3)
    assert res3["ok"] is True and res3["acao"] == "desfazer" and res3["correcao_id"] == cid
