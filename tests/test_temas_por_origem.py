"""Vagas separadas por origem no recálculo dos temas (src/nlp/theme_engine.py).

Com um teto único, os quadros e fotos ficavam com todas as vagas e quase nenhuma entrevista
ganhava tema. Imagem, entrevista e fala de b-roll são agrupadas à parte, cada uma com seu teto.
Banco SQLite temporário, vetores e nomes falsos: nada aqui toca o banco real nem chama IA.
"""
import contextlib
import sqlite3

import numpy as np
import pytest

from src.db.schema import init_db
from src.nlp import theme_engine as te
from src.services.settings_registry import get_registry_map
from src.services.settings_service import SettingsService


class Ajustes:
    def __init__(self):
        self.mudados = {}

    def get(self, chave):
        return self.mudados.get(chave, get_registry_map()[chave]["default"])


@pytest.fixture
def ajustes(monkeypatch):
    a = Ajustes()
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: a))
    return a


def montar(*grupos):
    """(kind, quantidade) por grupo -> itens e vetores; cada grupo tem sua própria direção."""
    itens, vetores = [], []
    for eixo, (kind, n) in enumerate(grupos):
        for _ in range(n):
            itens.append({"kind": kind, "grupo": eixo})
            vetores.append(np.eye(len(grupos), dtype=np.float32)[eixo])
    return itens, np.stack(vetores)


def contar(itens, grupos):
    tipos = [{itens[i]["kind"] for i in g} for g in grupos.values()]
    assert all(len(t) == 1 for t in tipos)
    return {k: sum(t == {k} for t in tipos) for k in ("broll", "photo", "dialogue", "broll_dialogue")}


def test_vagas_padrao_aprovadas():
    mapa = get_registry_map()
    assert mapa["themes.max_clusters"]["default"] == 40
    assert mapa["themes.max_clusters_interview"]["default"] == 20
    assert mapa["themes.max_clusters_broll_speech"]["default"] == 10
    assert mapa["themes.cluster_distance"]["default"] == 0.45
    assert mapa["themes.cluster_distance_interview"]["default"] == 0.50


def test_imagem_nao_toma_vaga_da_fala(ajustes):
    # Todo grupo de imagem é maior que qualquer grupo de fala.
    itens, v = montar(*[("broll", 6)] * 45, *[("dialogue", 3)] * 25, *[("broll_dialogue", 4)] * 15)
    assert contar(itens, te._group_by_source(itens, v)) == {
        "broll": 40, "photo": 0, "dialogue": 20, "broll_dialogue": 10}


def test_ficam_os_maiores_grupos_de_cada_origem(ajustes):
    ajustes.mudados = {"themes.max_clusters": 1, "themes.max_clusters_interview": 1, "themes.max_clusters_broll_speech": 1}
    itens, v = montar(("photo", 2), ("photo", 5), ("dialogue", 2), ("dialogue", 4),
                      ("broll_dialogue", 3), ("broll_dialogue", 2), ("dialogue", 1))
    grupos = te._group_by_source(itens, v)
    assert list(grupos) == [0, 1, 2]
    assert [{itens[i]["grupo"] for i in g} for g in grupos.values()] == [{1}, {3}, {4}]


def test_quadros_e_fotos_continuam_no_mesmo_grupo(ajustes):
    itens = [{"kind": "broll"}, {"kind": "photo"}, {"kind": "dialogue"}, {"kind": "dialogue"}]
    grupos = te._group_by_source(itens, np.ones((4, 2), dtype=np.float32))
    assert sorted(map(sorted, grupos.values())) == [[0, 1], [2, 3]]


def test_zero_vagas_desliga_a_origem(ajustes):
    ajustes.mudados = {"themes.max_clusters_broll_speech": 0}
    itens, v = montar(("broll_dialogue", 5), ("dialogue", 3))
    assert contar(itens, te._group_by_source(itens, v)) == {
        "broll": 0, "photo": 0, "dialogue": 1, "broll_dialogue": 0}


@pytest.mark.parametrize("kind,junta", [("dialogue", True), ("broll_dialogue", False), ("broll", False)])
def test_so_a_entrevista_usa_a_distancia_maior(ajustes, kind, junta):
    # Dois trechos a 0,48 de distância: entre 0,45 e 0,50.
    v = np.array([[1, 0], [0.52, np.sqrt(1 - 0.52 ** 2)]], dtype=np.float32)
    assert bool(te._group_by_source([{"kind": kind}] * 2, v)) is junta


@pytest.fixture
def banco(monkeypatch, ajustes, tmp_path):
    init_db(tmp_path / "teste.db")
    conn = sqlite3.connect(tmp_path / "teste.db")
    conn.row_factory = sqlite3.Row
    conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
    falas = {
        (10, "interview"): "conheci o diretor em outro filme faz muitos anos",
        (11, "interview"): "conheci o diretor em outro filme faz muito tempo",
        (20, "broll"): "acende a luz do fundo que a cena vai comecar",
        (21, "broll"): "acende a luz do canto que a cena vai comecar",
        (30, "unknown"): "acende a luz do lado que a cena vai comecar",
    }
    for (vid, tipo), frase in falas.items():
        conn.execute(
            "INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
            "VALUES (?, 1, ?, ?, ?, 60.0, ?, 'analyzed')",
            (vid, f"v{vid}.mp4", f"C:/nao/existe/v{vid}.mp4", f"h{vid}", tipo))
        for k, p in enumerate(frase.split()):
            conn.execute(
                "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?, ?, ?, ?, 'S0')",
                (vid, p, k * 0.5, k * 0.5 + 0.4))
    conn.commit()

    class Busca:
        def get_video_vision_frames(self, project_id, video_id):
            return [{"timestamp": 10.0 * q, "description": f"quadro {g} do set com a equipe e a camera na sala"}
                    for g in range(3) for q in range(4)]

    @contextlib.contextmanager
    def get_db_falso():
        yield conn

    from src.search.semantic import SemanticSearch
    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: Busca()))
    monkeypatch.setattr(te, "get_db", get_db_falso)
    yield conn
    conn.close()


def test_fala_de_broll_vem_da_transcricao_com_falante_e_tempo(banco):
    falas = [i for i in te._collect_project_items(1) if i["kind"].endswith("dialogue")]
    assert {(i["video_id"], i["kind"]) for i in falas} == {
        (10, "dialogue"), (11, "dialogue"), (20, "broll_dialogue"), (21, "broll_dialogue")}
    b = next(i for i in falas if i["video_id"] == 20)
    assert (b["speaker_id"], b["start_time"], b["end_time"]) == ("S0", 0.0, pytest.approx(4.9))
    assert b["text"] == "acende a luz do fundo que a cena vai comecar"


def test_recalculo_grava_temas_das_tres_origens(banco, ajustes, monkeypatch):
    # Uma vaga de imagem para três grupos de quadros maiores que os de fala.
    ajustes.mudados = {"themes.max_clusters": 1}
    assuntos = ("quadro 0", "quadro 1", "quadro 2", "conheci", "acende")

    def vetores(textos):
        # Títulos ("t0", "t1"...) não se parecem com nada, para não fundir temas.
        base = np.eye(len(assuntos) + 10, dtype=np.float32)
        return np.stack([base[next((k for k, a in enumerate(assuntos) if a in t), len(assuntos) + int(t[-1]) if t[0] == "t" else 0)]
                         for t in textos])

    monkeypatch.setattr(te, "_embed_texts", vetores)
    monkeypatch.setattr(te, "_name_clusters_llm",
                        lambda grupos, *a, **k: {c: {"title": f"t{c}", "description": ""} for c in grupos})
    r = te.run_theme_clustering_v2(1)
    assert len(r["themes"]) == 3
    segs = banco.execute("SELECT theme_id, video_id, text_excerpt FROM theme_segment").fetchall()
    fala = {s["video_id"]: s["theme_id"] for s in segs if not s["text_excerpt"].startswith("quadro")}
    assert set(fala) == {10, 11, 20, 21}
    assert fala[10] == fala[11] != fala[20] == fala[21]
    assert len({s["text_excerpt"][:8] for s in segs if s["text_excerpt"].startswith("quadro")}) == 1
