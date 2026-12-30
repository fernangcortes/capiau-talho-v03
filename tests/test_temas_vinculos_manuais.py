"""Defeitos 16 e 21 (25/12/2026): agrupar temas de novo não apaga o que foi arrumado à mão, e
os temas se cuidam pela tela (renomear, fixar, juntar).

Banco SQLite temporário, vetores e nomes falsos: nada vai à rede.
"""
import contextlib
import json
import re
import sqlite3

import numpy as np
import pytest
from fastapi import HTTPException

from src.api.routes import narrative
from src.api.schemas import AddThemeSegmentPayload
from src.db.repositories import theme_links
from src.db.schema import SCHEMA_SQL, SCHEMA_VERSION, get_schema_version, init_db
from src.nlp import theme_engine as te
from src.services.settings_registry import get_registry_map
from src.services.settings_service import SettingsService

DIM = 40


class Ajustes:
    def get(self, chave):
        return get_registry_map()[chave]["default"]

    def api_key(self, provedor):
        return "chave-falsa"


def _vec(i):
    v = np.zeros(DIM, dtype=np.float32)
    v[i] = 1.0
    return v


@pytest.fixture
def banco(tmp_path):
    caminho = tmp_path / "teste.db"
    init_db(caminho)
    conn = sqlite3.connect(caminho)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
    conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (2, 'outro')")
    for vid in (10, 11):
        conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
                     "VALUES (?, 1, ?, 'C:/nao/existe.mp4', ?, 100.0, 'interview', 'analyzed')", (vid, f"v{vid}.mp4", f"h{vid}"))
    conn.commit()
    yield conn
    conn.close()


@pytest.fixture
def motor(banco, monkeypatch):
    """Troca banco, vetores e nomeação do motor de temas por versões falsas."""
    @contextlib.contextmanager
    def get_db_falso():
        yield banco

    mapa = {}

    def vetores(textos):
        # Cada texto distinto ganha seu próprio eixo: nada se parece com nada
        return np.stack([_vec(mapa.setdefault(t, len(mapa))) for t in textos])

    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: Ajustes()))
    monkeypatch.setattr(te, "get_db", get_db_falso)
    monkeypatch.setattr(te, "_embed_texts", vetores)
    return banco


def tema(conn, tid, titulo, fixado=0, descricao="desc", eixo=None, projeto=1):
    conn.execute("INSERT INTO theme (id, project_id, title, description, embedding, pinned) VALUES (?, ?, ?, ?, ?, ?)",
                 (tid, projeto, titulo, descricao, json.dumps(_vec(eixo if eixo is not None else 30 + tid).tolist()), fixado))


def seg(conn, tid, video, ini, fim, origem="auto", texto="trecho"):
    return conn.execute(
        "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
        "VALUES (?, 1, ?, ?, ?, ?, 1.0, ?)", (tid, video, ini, fim, texto, origem)).lastrowid


def exclusao(conn, tid, video, ini, fim):
    conn.execute("INSERT INTO theme_segment_exclusao (project_id, theme_id, video_id, start_time, end_time) "
                 "VALUES (1, ?, ?, ?, ?)", (tid, video, ini, fim))


def trechos(conn, tid):
    return sorted((r["video_id"], r["start_time"], r["end_time"], r["origem"]) for r in conn.execute(
        "SELECT video_id, start_time, end_time, origem FROM theme_segment WHERE theme_id = ?", (tid,)))


def rodar(monkeypatch, itens, grupos, nomes):
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(te, "_group_by_source", lambda *a, **k: grupos)
    monkeypatch.setattr(te, "_name_clusters_llm", lambda *a, **k: nomes)
    return te.run_theme_clustering_v2(1)


def item(video, ini, fim, texto):
    return {"kind": "dialogue", "text": texto, "video_id": video, "photo_id": None,
            "start_time": ini, "end_time": fim, "speaker_id": "S0"}


# ── Banco: schema v4 ─────────────────────────────────────────────────────────

def test_banco_novo_tem_origem_e_tabela_de_exclusao(tmp_path):
    init_db(tmp_path / "novo.db")
    c = sqlite3.connect(tmp_path / "novo.db")
    assert SCHEMA_VERSION == 4 and get_schema_version(c) == 4
    cols = {r[1]: r for r in c.execute("PRAGMA table_info(theme_segment)")}
    assert cols["origem"][2] == "TEXT" and cols["origem"][3] == 1 and cols["origem"][4] == "'auto'"
    assert {r[1] for r in c.execute("PRAGMA table_info(theme_segment_exclusao)")} >= \
        {"id", "project_id", "theme_id", "video_id", "photo_id", "start_time", "end_time", "created_at"}
    c.execute("INSERT INTO project (id, name) VALUES (50, 'p')")
    with pytest.raises(sqlite3.IntegrityError):
        c.execute("INSERT INTO theme (id, project_id, title) VALUES (1, 50, 't')")
        c.execute("INSERT INTO theme_segment (theme_id, project_id, origem) VALUES (1, 50, 'qualquer')")


def _banco_v2(caminho):
    """Um banco como era na versão 2: sem a coluna origem e sem a tabela de exclusão."""
    sql = re.sub(r"\n    origem TEXT NOT NULL[^\n]*\n", "\n", SCHEMA_SQL)
    sql = sql.replace("created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,\n);", "created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP\n);")
    sql = re.sub(r"CREATE TABLE IF NOT EXISTS theme_segment_exclusao \(.*?\n\);\n", "", sql, flags=re.S)
    sql = re.sub(r"CREATE INDEX IF NOT EXISTS idx_theme_segment_exclusao_theme[^\n]*\n", "", sql)
    c = sqlite3.connect(caminho)
    c.executescript(sql.replace("relevance REAL DEFAULT 1.0,\n    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,\n);",
                                "relevance REAL DEFAULT 1.0,\n    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP\n);"))
    return c


def test_migracao_2_para_3_marca_antigos_como_auto_e_e_idempotente(tmp_path):
    caminho = tmp_path / "v2.db"
    c = _banco_v2(caminho)
    assert "origem" not in {r[1] for r in c.execute("PRAGMA table_info(theme_segment)")}
    c.execute("INSERT INTO project (id, name) VALUES (1, 'p')")
    c.execute("INSERT INTO theme (id, project_id, title) VALUES (1, 1, 'T')")
    c.executemany("INSERT INTO theme_segment (theme_id, project_id, start_time, end_time) VALUES (1, 1, ?, ?)", [(0, 1), (1, 2), (2, 3)])
    c.execute("PRAGMA user_version = 2")
    c.commit()
    c.close()

    init_db(caminho)
    c = sqlite3.connect(caminho)
    assert get_schema_version(c) == 4
    assert [r[0] for r in c.execute("SELECT origem FROM theme_segment")] == ["auto"] * 3
    assert c.execute("SELECT COUNT(*) FROM theme_segment_exclusao").fetchone()[0] == 0
    assert len(list(tmp_path.glob("v2.db.pre_v4_*.bak"))) == 1
    antes = [tuple(r) for r in c.execute("SELECT * FROM theme_segment ORDER BY id")]
    c.close()

    init_db(caminho)  # segunda vez: nada muda e não faz novo backup
    c = sqlite3.connect(caminho)
    assert [tuple(r) for r in c.execute("SELECT * FROM theme_segment ORDER BY id")] == antes
    assert len(list(tmp_path.glob("v2.db.pre_v4_*.bak"))) == 1
    c.close()


# ── Agrupar de novo ──────────────────────────────────────────────────────────

def _cenario_rodada(banco):
    tema(banco, 1, "Fotografia", eixo=0, descricao="a luz do set")
    tema(banco, 2, "Roteiro", fixado=1, eixo=2, descricao="minha descrição")
    seg(banco, 1, 10, 0, 1, "auto")            # será refeito
    seg(banco, 1, 11, 50, 51, "manual")        # fica
    seg(banco, 2, 11, 60, 61, "manual")        # fica no tema fixado
    seg(banco, 2, 10, 90, 91, "auto")          # some e não volta (o cluster não o traz)
    exclusao(banco, 1, 10, 1, 2)               # a pessoa tirou este trecho do tema 1
    banco.commit()
    itens = [item(10, 0, 1, "luz um"), item(10, 1, 2, "luz dois"),       # grupo 0 -> Fotografia
             item(10, 2, 3, "plano um"), item(10, 3, 4, "plano dois"),    # grupo 1 -> Roteiro (fixado)
             item(11, 0, 1, "novo um"), item(11, 1, 2, "novo dois")]      # grupo 2 -> tema novo
    grupos = {0: [0, 1], 1: [2, 3], 2: [4, 5]}
    nomes = {0: {"title": "Fotografia", "description": "x"},
             1: {"title": "Roteiro", "description": "outra descrição"},
             2: {"title": "Elenco", "description": "y"}}
    return itens, grupos, nomes


def test_reagrupar_refaz_so_o_automatico(motor, monkeypatch):
    itens, grupos, nomes = _cenario_rodada(motor)
    r = rodar(monkeypatch, itens, grupos, nomes)

    # Manual fica, automático antigo é refeito, o trecho tirado à mão não volta ao tema 1
    assert trechos(motor, 1) == [(10, 0.0, 1.0, "auto"), (11, 50.0, 51.0, "manual")]
    assert (10, 1.0, 2.0, "auto") not in trechos(motor, 1)
    # Tema fixado: vínculo manual fica, o automático velho de fora do cluster some, os novos entram
    assert trechos(motor, 2) == [(10, 2.0, 3.0, "auto"), (10, 3.0, 4.0, "auto"), (11, 60.0, 61.0, "manual")]
    # O resultado não conta o que foi pulado
    assert r["segments"] == 1 + 2 + 2


def test_tema_fixado_mantem_nome_descricao_e_centroide(motor, monkeypatch):
    itens, grupos, nomes = _cenario_rodada(motor)
    antes = dict(motor.execute("SELECT title, description, embedding, pinned FROM theme WHERE id = 2").fetchone())
    rodar(monkeypatch, itens, grupos, nomes)
    depois = dict(motor.execute("SELECT title, description, embedding, pinned FROM theme WHERE id = 2").fetchone())
    assert depois == antes and depois["description"] == "minha descrição"


def test_tema_so_com_vinculo_manual_nao_e_apagado_como_vazio(motor, monkeypatch):
    tema(motor, 1, "Fotografia", eixo=0)
    tema(motor, 3, "Só à mão", eixo=5)
    seg(motor, 3, 11, 70, 71, "manual")
    seg(motor, 1, 10, 0, 1, "auto")
    motor.commit()
    itens = [item(10, 0, 1, "luz um"), item(10, 1, 2, "luz dois")]
    r = rodar(monkeypatch, itens, {0: [0, 1]}, {0: {"title": "Fotografia", "description": "x"}})
    assert r["removed"] == 0
    assert motor.execute("SELECT COUNT(*) FROM theme WHERE id = 3").fetchone()[0] == 1
    assert trechos(motor, 3) == [(11, 70.0, 71.0, "manual")]


def test_tema_vazio_e_sem_vinculo_manual_continua_sendo_apagado(motor, monkeypatch):
    tema(motor, 1, "Fotografia", eixo=0)
    tema(motor, 4, "Órfão", eixo=6)
    seg(motor, 1, 10, 0, 1, "auto")
    motor.commit()
    itens = [item(10, 0, 1, "luz um"), item(10, 1, 2, "luz dois")]
    r = rodar(monkeypatch, itens, {0: [0, 1]}, {0: {"title": "Fotografia", "description": "x"}})
    assert r["removed"] == 1
    assert motor.execute("SELECT COUNT(*) FROM theme WHERE id = 4").fetchone()[0] == 0


def test_item_que_ja_esta_no_tema_a_mao_nao_duplica(motor, monkeypatch):
    tema(motor, 1, "Fotografia", eixo=0)
    seg(motor, 1, 10, 0, 1, "manual")
    motor.commit()
    itens = [item(10, 0.1, 1.0, "luz um"), item(10, 1, 2, "luz dois")]
    rodar(monkeypatch, itens, {0: [0, 1]}, {0: {"title": "Fotografia", "description": "x"}})
    assert trechos(motor, 1) == [(10, 0.0, 1.0, "manual"), (10, 1.0, 2.0, "auto")]


def test_reagrupar_duas_vezes_da_o_mesmo_resultado(motor, monkeypatch):
    itens, grupos, nomes = _cenario_rodada(motor)
    rodar(monkeypatch, itens, grupos, nomes)
    uma = {t: trechos(motor, t) for t in (1, 2)}
    rodar(monkeypatch, itens, grupos, nomes)
    assert {t: trechos(motor, t) for t in (1, 2)} == uma
    assert motor.execute("SELECT COUNT(*) FROM theme_segment_exclusao").fetchone()[0] == 1


def test_atribuicao_incremental_respeita_a_exclusao(motor, monkeypatch):
    tema(motor, 1, "Fotografia", eixo=0)
    exclusao(motor, 1, 10, 1, 2)
    motor.commit()
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: [item(10, 1.0, 2.0, "luz"), item(10, 5.0, 6.0, "luz")])
    monkeypatch.setattr(te, "_embed_texts", lambda textos: np.stack([_vec(0) for _ in textos]))
    assert te.assign_media_to_themes(1, video_id=10) == 1
    assert trechos(motor, 1) == [(10, 5.0, 6.0, "auto")]


def test_dois_fixados_ligados_por_um_terceiro_nenhum_some(motor, monkeypatch):
    tema(motor, 1, "Cenografia", fixado=1, eixo=0)
    motor.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) VALUES (?, ?, ?, ?, ?, ?)",
        (2, 1, "Cenografia e Arte", "desc", json.dumps(((_vec(0) + _vec(1)) / np.sqrt(2)).tolist()), 0),
    )
    tema(motor, 3, "Arte", fixado=1, eixo=1)
    seg(motor, 1, 10, 0, 1, "manual")
    seg(motor, 3, 10, 5, 6, "manual")
    motor.commit()
    # Títulos 1~2 e 2~3 parecidos entre si; 1 e 3 não: o grupo inteiro tem dois fixados
    monkeypatch.setattr(te, "_embed_texts", lambda textos: np.stack([
        np.array([1, 0, 0] if t == "Cenografia" else [1, 1, 0] if "e Arte" in t else [0, 1, 0], dtype=np.float32)
        / (1 if t == "Cenografia" else np.sqrt(2) if "e Arte" in t else 1) for t in textos]))
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: type("S", (), {
        "get": staticmethod(lambda k: 0.6 if k == "themes.title_merge_threshold" else 2.0 if k == "themes.centroid_merge_threshold"
                            else get_registry_map()[k]["default"])})()))
    te.merge_similar_themes(1)
    ids = {r[0] for r in motor.execute("SELECT id FROM theme WHERE project_id = 1")}
    assert {1, 3} <= ids
    assert trechos(motor, 1) == [(10, 0.0, 1.0, "manual")] and trechos(motor, 3) == [(10, 5.0, 6.0, "manual")]


# ── Pôr e tirar à mão ────────────────────────────────────────────────────────

def test_tirar_um_trecho_registra_a_exclusao_e_pôr_de_novo_desfaz(banco):
    tema(banco, 1, "Fotografia")
    sid = seg(banco, 1, 10, 4, 6, "auto")
    banco.commit()
    narrative.delete_theme_segment(sid, banco)
    ex = [dict(r) for r in banco.execute("SELECT * FROM theme_segment_exclusao")]
    assert len(ex) == 1 and (ex[0]["theme_id"], ex[0]["video_id"], ex[0]["start_time"], ex[0]["end_time"]) == (1, 10, 4, 6)
    assert trechos(banco, 1) == []

    narrative.add_theme_segment(AddThemeSegmentPayload(theme_id=1, project_id=1, video_id=10, start_time=4.2, end_time=6,
                                                       speaker_id="", text_excerpt="de volta"), banco)
    assert banco.execute("SELECT COUNT(*) FROM theme_segment_exclusao").fetchone()[0] == 0
    assert trechos(banco, 1) == [(10, 4.2, 6.0, "manual")]


def test_pôr_a_mao_um_trecho_que_o_automatico_ja_pôs_nao_duplica_e_vira_manual(banco):
    tema(banco, 1, "Fotografia")
    sid = seg(banco, 1, 10, 4, 6, "auto")
    banco.commit()
    novo = narrative.add_theme_segment(AddThemeSegmentPayload(theme_id=1, project_id=1, video_id=10, start_time=4, end_time=6,
                                                              speaker_id="", text_excerpt="x"), banco)
    assert novo["segment_id"] == sid
    assert trechos(banco, 1) == [(10, 4.0, 6.0, "manual")]


def test_previa_do_agrupamento_conta_o_que_refaz_e_o_que_fica(banco):
    tema(banco, 1, "A")
    tema(banco, 2, "B", fixado=1)
    seg(banco, 1, 10, 0, 1)
    seg(banco, 1, 10, 1, 2)
    seg(banco, 2, 10, 2, 3, "manual")
    exclusao(banco, 1, 10, 9, 10)
    banco.commit()
    assert narrative.preview_clustering(1, banco) == {"automaticos": 2, "manuais": 1, "exclusoes": 1, "temas": 2, "temas_fixados": 1}


# ── Item 21: renomear, fixar, juntar ─────────────────────────────────────────

def test_renomear_e_fixar(banco):
    tema(banco, 1, "Fotografia")
    banco.commit()
    r = narrative.update_theme(1, narrative.ThemeUpdatePayload(title="  Luz   e cor ", pinned=True), banco)
    assert r["theme"]["title"] == "Luz e cor" and r["theme"]["pinned"] == 1
    r = narrative.update_theme(1, narrative.ThemeUpdatePayload(pinned=False), banco)
    assert r["theme"]["pinned"] == 0 and r["theme"]["title"] == "Luz e cor"
    assert narrative.get_project_themes(1, banco)["themes"][0]["pinned"] == 0


def test_nome_repetido_da_aviso_claro_e_nao_muda_nada(banco):
    tema(banco, 1, "Fotografia")
    tema(banco, 2, "Roteiro")
    tema(banco, 3, "Fotografia", projeto=2)   # outro projeto não conta
    banco.commit()
    with pytest.raises(HTTPException) as e:
        narrative.update_theme(2, narrative.ThemeUpdatePayload(title="  fotografía! "), banco)
    assert e.value.status_code == 409
    assert "Já existe um tema chamado \"Fotografia\"" in e.value.detail and "Juntar" in e.value.detail
    assert banco.execute("SELECT title FROM theme WHERE id = 2").fetchone()[0] == "Roteiro"
    # Mesmo nome em outro projeto e o próprio nome são aceitos
    narrative.update_theme(2, narrative.ThemeUpdatePayload(title="Roteiro"), banco)
    narrative.update_theme(1, narrative.ThemeUpdatePayload(title="Fotografia"), banco)


def test_nome_vazio_e_tema_inexistente(banco):
    tema(banco, 1, "Fotografia")
    banco.commit()
    with pytest.raises(HTTPException) as e:
        narrative.update_theme(1, narrative.ThemeUpdatePayload(title="   "), banco)
    assert e.value.status_code == 400
    with pytest.raises(HTTPException) as e:
        narrative.update_theme(99, narrative.ThemeUpdatePayload(title="X"), banco)
    assert e.value.status_code == 404


def test_juntar_leva_manuais_exclusoes_e_nao_perde_vinculo(banco):
    tema(banco, 1, "Destino", descricao="fica", eixo=0)
    tema(banco, 2, "Origem", fixado=1, eixo=1)
    seg(banco, 1, 10, 0, 1, "auto")
    seg(banco, 1, 10, 4, 5, "manual")
    seg(banco, 2, 10, 4, 5.2, "auto")       # repetido do manual do destino: se une num só
    seg(banco, 2, 11, 20, 30, "manual")
    seg(banco, 2, 11, 40, 50, "auto")
    exclusao(banco, 2, 10, 70, 80)           # vai para o destino
    exclusao(banco, 1, 11, 20, 30)           # contradiz o manual que chega: o vínculo vence
    banco.execute("INSERT INTO relation (project_id, subject_type, subject_id, predicate, object_type, object_id) "
                  "VALUES (1, 'video', '10', 'belongs_to_theme', 'theme', '2')")
    banco.commit()

    r = narrative.merge_theme(2, narrative.ThemeMergePayload(into_theme_id=1), banco)
    assert r["trechos_que_mudaram_de_lugar"] == 3 and r["destino"] == "Destino" and r["destino_fixado"] is True
    assert trechos(banco, 1) == [(10, 0.0, 1.0, "auto"), (10, 4.0, 5.0, "manual"),
                                 (11, 20.0, 30.0, "manual"), (11, 40.0, 50.0, "auto")]
    assert banco.execute("SELECT COUNT(*) FROM theme WHERE id = 2").fetchone()[0] == 0
    assert [(x["theme_id"], x["video_id"], x["start_time"]) for x in banco.execute("SELECT * FROM theme_segment_exclusao")] == [(1, 10, 70.0)]
    d = dict(banco.execute("SELECT title, description, pinned FROM theme WHERE id = 1").fetchone())
    assert d == {"title": "Destino", "description": "fica", "pinned": 1}
    assert banco.execute("SELECT object_id FROM relation WHERE object_type = 'theme'").fetchone()[0] == "1"


def test_juntar_recusa_o_proprio_tema_e_tema_de_outro_projeto(banco):
    tema(banco, 1, "A")
    tema(banco, 2, "B", projeto=2)
    banco.commit()
    with pytest.raises(HTTPException) as e:
        narrative.merge_theme(1, narrative.ThemeMergePayload(into_theme_id=1), banco)
    assert e.value.status_code == 400
    with pytest.raises(HTTPException) as e:
        narrative.merge_theme(1, narrative.ThemeMergePayload(into_theme_id=2), banco)
    assert e.value.status_code == 404
    with pytest.raises(HTTPException) as e:
        narrative.merge_theme(99, narrative.ThemeMergePayload(into_theme_id=1), banco)
    assert e.value.status_code == 404
    assert banco.execute("SELECT COUNT(*) FROM theme").fetchone()[0] == 2


def test_juntar_com_transcricoes_ligadas_aos_dois_temas(banco):
    tema(banco, 1, "A")
    tema(banco, 2, "B")
    banco.execute("INSERT INTO transcript (id, video_id, word, start_time, end_time, speaker_id) VALUES (1, 10, 'oi', 0, 1, 'S0')")
    banco.execute("INSERT INTO transcript_theme (transcript_id, theme_id, relevance) VALUES (1, 1, 0.5)")
    banco.execute("INSERT INTO transcript_theme (transcript_id, theme_id, relevance) VALUES (1, 2, 0.7)")
    banco.commit()
    narrative.merge_theme(2, narrative.ThemeMergePayload(into_theme_id=1), banco)
    assert [tuple(r) for r in banco.execute("SELECT transcript_id, theme_id FROM transcript_theme")] == [(1, 1)]


def test_a_fusao_automatica_tambem_leva_manuais_e_exclusoes(motor, monkeypatch):
    tema(motor, 1, "Fotografia", eixo=0)
    tema(motor, 2, "fotografia ", eixo=0)     # mesmo título normalizado e mesmo conteúdo: a rodada junta
    seg(motor, 1, 10, 0, 1, "auto")
    seg(motor, 2, 11, 5, 6, "manual")
    seg(motor, 2, 11, 7, 8, "auto")
    exclusao(motor, 2, 10, 50, 60)
    motor.commit()
    assert te.merge_similar_themes(1) == 1
    sobrou = motor.execute("SELECT id FROM theme").fetchone()[0]
    assert sorted(t[3] for t in trechos(motor, sobrou)) == ["auto", "auto", "manual"]
    assert motor.execute("SELECT theme_id FROM theme_segment_exclusao").fetchone()[0] == sobrou


def test_sync_exporta_origem_e_exclusoes_no_pacote():
    # Cobertura de ida e volta fica em tests/test_estagio_1b_db_sync.py (roundtrip completo)
    from src.services.sync import SyncService
    assert "theme_segment_exclusao" in SyncService.PROJECT_TABLES


# ── "Mesmo trecho" é medido pela união dos dois intervalos (ajuste da revisão) ─

def test_mesmo_trecho_so_para_trechos_quase_iguais():
    assert theme_links.mesmo_trecho(10, 15, 10.3, 15.2)          # limites mudaram um pouco entre rodadas
    assert theme_links.mesmo_trecho(4, 6, 4.2, 6)
    assert not theme_links.mesmo_trecho(10, 15, 0, 60)           # um contém o outro, mas não são o mesmo
    assert not theme_links.mesmo_trecho(0, 60, 10, 15)
    assert not theme_links.mesmo_trecho(10, 15, 14, 30)          # só encostam
    assert theme_links.mesmo_trecho(None, None, None, None)      # foto: sem tempo


def test_por_a_mao_um_trecho_longo_nao_some_por_conter_um_curto_do_tema(banco):
    tema(banco, 1, "Fotografia")
    curto = seg(banco, 1, 10, 10, 15, "auto")
    banco.commit()
    novo = narrative.add_theme_segment(AddThemeSegmentPayload(theme_id=1, project_id=1, video_id=10, start_time=0, end_time=60,
                                                              speaker_id="", text_excerpt="longo"), banco)
    assert novo["segment_id"] != curto
    assert trechos(banco, 1) == [(10, 0.0, 60.0, "manual"), (10, 10.0, 15.0, "auto")]


def test_juntar_nao_apaga_trecho_longo_so_porque_contem_um_manual_curto(banco):
    tema(banco, 1, "Destino"); tema(banco, 2, "Origem")
    seg(banco, 1, 10, 10, 15, "manual")
    seg(banco, 2, 10, 0, 60, "auto")
    banco.commit()
    narrative.merge_theme(2, narrative.ThemeMergePayload(into_theme_id=1), banco)
    assert trechos(banco, 1) == [(10, 0.0, 60.0, "auto"), (10, 10.0, 15.0, "manual")]


def test_juntar_ainda_une_o_mesmo_trecho_com_limites_um_pouco_diferentes(banco):
    tema(banco, 1, "Destino"); tema(banco, 2, "Origem")
    seg(banco, 1, 10, 10, 15, "manual")
    seg(banco, 2, 10, 10.3, 15.2, "auto")
    banco.commit()
    narrative.merge_theme(2, narrative.ThemeMergePayload(into_theme_id=1), banco)
    assert trechos(banco, 1) == [(10, 10.0, 15.0, "manual")]


def test_exclusao_curta_nao_tira_do_tema_um_trecho_longo_inteiro(motor, monkeypatch):
    tema(motor, 1, "Fotografia", fixado=0, eixo=0)
    exclusao(motor, 1, 10, 10, 15)
    motor.commit()
    itens = [item(10, 0, 60, "falou de luz por um minuto"), item(10, 10.3, 15.2, "trecho curto excluido")]
    rodar(monkeypatch, itens, {0: [0], 1: [1]}, {0: {"title": "Fotografia", "description": "d"}, 1: {"title": "Outro", "description": "d"}})
    todos = sorted((r["video_id"], r["start_time"], r["end_time"]) for r in motor.execute("SELECT video_id, start_time, end_time FROM theme_segment"))
    assert (10, 0.0, 60.0) in todos


# ── As rotas que alteram e apagam exigem o token local ───────────────────────

@pytest.fixture
def cliente_http(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from src.api.server import app
    from src.config import CONFIG
    from src.search.semantic import SemanticSearch
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "capiau.db")
    monkeypatch.setattr(CONFIG, "QDRANT_DB_PATH", tmp_path / "qdrant.db")
    init_db(CONFIG.DB_PATH)
    SemanticSearch._instance = None
    c = sqlite3.connect(CONFIG.DB_PATH)
    c.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'p')")
    c.execute("INSERT INTO theme (id, project_id, title) VALUES (1, 1, 'A')")
    c.execute("INSERT INTO theme (id, project_id, title) VALUES (2, 1, 'B')")
    c.commit(); c.close()
    yield TestClient(app)
    SemanticSearch._instance = None


def test_renomear_e_juntar_temas_sem_token_sao_recusados_e_nada_muda(cliente_http):
    r1 = cliente_http.patch("/api/theme/1", json={"title": "Novo"})
    r2 = cliente_http.post("/api/theme/2/merge", json={"into_theme_id": 1})
    assert r1.status_code == 401 and r2.status_code == 401
    from src.config import CONFIG
    c = sqlite3.connect(CONFIG.DB_PATH)
    assert [r[0] for r in c.execute("SELECT title FROM theme ORDER BY id")] == ["A", "B"]
    c.close()


def test_renomear_e_juntar_temas_com_token_funcionam(cliente_http):
    from tests.auth_helpers import auth_headers
    r1 = cliente_http.patch("/api/theme/1", json={"title": "Novo"}, headers=auth_headers())
    assert r1.status_code == 200 and r1.json()["theme"]["title"] == "Novo"
    r2 = cliente_http.post("/api/theme/2/merge", json={"into_theme_id": 1}, headers=auth_headers())
    assert r2.status_code == 200 and r2.json()["destino"] == "Novo"
