"""Testes do estágio 5N (itens 2, 3 e 4 — sem mexer no schema do banco):

- Item 2: nomeação usa amostra espalhada pelas mídias e posições do grupo.
- Item 3: resposta explícita de "sem assunto em comum" deixa o grupo sem tema.
- Item 4: título repetido só soma ao tema existente (e só funde) quando o conteúdo combina.
"""
import contextlib
import json
import re
import sqlite3

import numpy as np
import pytest

from src.db.schema import init_db
from src.nlp import theme_engine as te
from src.nlp.prompt_templates import get_theme_naming_prompt
from src.services.settings_registry import get_registry_map
from src.services.settings_service import SettingsService

DIM = 16


class Ajustes:
    def __init__(self, **overrides):
        self.overrides = overrides

    def get(self, chave):
        return self.overrides.get(chave, get_registry_map()[chave]["default"])

    def api_key(self, provedor):
        return "chave-falsa"


class Resposta:
    def __init__(self, clusters, status=200):
        self.status_code = status
        self._body = {"choices": [{"message": {"content": json.dumps({"clusters": clusters})}}]}

    def json(self):
        return self._body


def _unit(*coords):
    v = np.zeros(DIM, dtype=np.float32)
    for idx, val in coords:
        v[idx] = val
    norm = np.linalg.norm(v) or 1.0
    return v / norm


def _item(video_id, idx, text=None, photo_id=None):
    return {
        "kind": "photo" if photo_id is not None else "broll_dialogue",
        "video_id": video_id,
        "photo_id": photo_id,
        "speaker_id": "S0",
        "start_time": float(idx),
        "end_time": float(idx + 1),
        "text": text or f"v{video_id}_p{photo_id}_i{idx}",
    }


@pytest.fixture
def ambiente(monkeypatch, tmp_path):
    init_db(tmp_path / "teste.db")
    conn = sqlite3.connect(tmp_path / "teste.db")
    conn.row_factory = sqlite3.Row
    conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
    for vid in (10, 11, 12, 13):
        conn.execute(
            "INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
            "VALUES (?, 1, ?, 'C:/nao/existe.mp4', ?, 120.0, 'broll', 'analyzed')",
            (vid, f"v{vid}.mp4", f"h{vid}"),
        )
    conn.commit()

    @contextlib.contextmanager
    def get_db_falso():
        yield conn

    ajustes = Ajustes()
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: ajustes))
    monkeypatch.setattr(te, "get_db", get_db_falso)
    monkeypatch.setattr(te.time, "sleep", lambda s: None)
    yield conn, ajustes
    conn.close()


# ── Item 2: amostra espalhada ────────────────────────────────────────────────

def test_amostra_menor_ou_igual_ao_teto_retorna_todos():
    itens = [_item(10, i) for i in range(te.NAMING_SAMPLE_SIZE)]
    assert te._sample_cluster_items(itens) == itens


def test_amostra_de_um_video_grande_cobre_inicio_meio_e_fim():
    itens = [_item(10, i) for i in range(40)]
    amostra = te._sample_cluster_items(itens, max_samples=8)
    idxs = [int(it["start_time"]) for it in amostra]
    assert len(amostra) == 8
    assert idxs[0] == 0
    assert idxs[-1] == 39
    assert any(15 <= i <= 25 for i in idxs)
    assert idxs != list(range(8))


def test_amostra_de_muitas_midias_espalha_pelas_midias_distintas():
    itens = [_item(vid, i) for vid in range(1, 21) for i in range(3)]
    amostra = te._sample_cluster_items(itens, max_samples=8)
    vids = [it["video_id"] for it in amostra]
    assert len(vids) == 8
    assert len(set(vids)) == 8
    assert vids[0] == 1 and vids[-1] == 20


def test_amostra_com_video_dominante_inclui_videos_pequenos():
    itens = [_item(1, i) for i in range(50)]
    for vid in (2, 3, 4):
        itens.extend([_item(vid, i) for i in range(2)])
    amostra = te._sample_cluster_items(itens, max_samples=8)
    vids = {it["video_id"] for it in amostra}
    assert vids == {1, 2, 3, 4}
    # O vídeo dominante não engole toda a amostra e ainda cobre início/fim dele
    pos_v1 = [int(it["start_time"]) for it in amostra if it["video_id"] == 1]
    assert len(pos_v1) == 2 and pos_v1 == [0, 49]


def test_request_cluster_names_envia_amostra_espalhada_no_prompt(ambiente, monkeypatch):
    captured = []

    def post(url, json=None, **kwargs):
        captured.append(json["messages"][0]["content"])
        return Resposta([{"cluster_id": 0, "title": "Luz no Set", "description": "d", "sem_tema": False}])

    monkeypatch.setattr(te.requests, "post", post)
    itens = [_item(10, i, text=f"TRECHO_{i:02d}") for i in range(40)]
    nomes, motivo = te._request_cluster_names({0: itens}, [], project_id=1)

    assert motivo == ""
    assert nomes[0] == {"title": "Luz no Set", "description": "d", "sem_tema": False}
    prompt = captured[0]
    assert "TRECHO_00" in prompt
    assert "TRECHO_39" in prompt
    assert "TRECHO_22" in prompt or "TRECHO_17" in prompt
    assert len(re.findall(r'  - "TRECHO_\d+"', prompt)) == te.NAMING_SAMPLE_SIZE


# ── Item 3: "sem assunto em comum" ───────────────────────────────────────────

@pytest.mark.parametrize("entry", [
    {"cluster_id": 0, "sem_tema": True, "title": "", "description": "falas soltas"},
    {"cluster_id": 0, "title": "Sem assunto em comum", "description": ""},
    {"cluster_id": 0, "title": "  sem tema! ", "description": "ruído"},
    {"cluster_id": 0, "no_theme": True, "title": "qualquer coisa"},
    {"cluster_id": 0, "sem_assunto": True, "title": ""},
])
def test_respostas_explicitas_sem_tema_sao_aceitas_sem_retry(ambiente, monkeypatch, entry):
    chamadas = []

    def post(url, json=None, **kwargs):
        chamadas.append(1)
        return Resposta([entry])

    monkeypatch.setattr(te.requests, "post", post)
    nomes = te._name_clusters_llm({0: [_item(10, 0), _item(10, 1)]}, [], project_id=1)
    assert len(chamadas) == 1
    assert nomes[0]["sem_tema"] is True
    assert nomes[0]["title"] == ""


def test_titulo_nulo_sem_flag_continua_falhando_com_erro(ambiente, monkeypatch):
    monkeypatch.setattr(
        te.requests,
        "post",
        lambda *a, **k: Resposta([{"cluster_id": 0, "title": None, "description": ""}]),
    )
    with pytest.raises(te.ThemeNamingError, match="não devolveu nome"):
        te._name_clusters_llm({0: [_item(10, 0), _item(10, 1)]}, [], project_id=1)


def test_sem_tema_nao_vaza_para_existing_titles_no_lote_seguinte(ambiente, monkeypatch):
    _, ajustes = ambiente
    ajustes.overrides["themes.naming_batch_size"] = 1
    prompts = []

    def post(url, json=None, **kwargs):
        content = json["messages"][0]["content"]
        prompts.append(content)
        cid = int(re.search(r"\[Grupo (\d+) \|", content).group(1))
        if cid == 0:
            return Resposta([{"cluster_id": 0, "title": "sem assunto em comum", "sem_tema": True}])
        return Resposta([{"cluster_id": 1, "title": "Direção", "sem_tema": False}])

    monkeypatch.setattr(te.requests, "post", post)
    te._name_clusters_llm(
        {0: [_item(10, 0), _item(10, 1)], 1: [_item(11, 0), _item(11, 1)]},
        ["Fotografia"],
        project_id=1,
    )
    existing_section = prompts[1].split("TEMAS JÁ EXISTENTES NO PROJETO")[1].split("GRUPOS DE CONTEÚDO:")[0]
    assert "sem assunto em comum" not in existing_section.lower()
    assert "- Fotografia" in existing_section


def test_run_deixa_grupo_sem_tema_sem_criar_tema_e_preserva_manual(ambiente, monkeypatch):
    conn, _ = ambiente
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) VALUES (1, 1, 'Manual', 'm', ?, 1)",
        (json.dumps(_unit((5, 1.0)).tolist()),),
    )
    conn.execute(
        "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
        "VALUES (1, 1, 13, 0, 5, 'manual', 1.0, 'manual')"
    )
    conn.commit()

    itens = [_item(10, 0, "a"), _item(10, 1, "b"), _item(11, 0, "c"), _item(11, 1, "d")]
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(
        te,
        "_embed_texts",
        lambda textos: np.stack([
            _unit((0, 1.0)) if t in ("a", "b") else _unit((1, 1.0)) if t in ("c", "d") else _unit((2, 1.0))
            for t in textos
        ]),
    )
    monkeypatch.setattr(te, "_group_by_source", lambda *a, **k: {0: [0, 1], 1: [2, 3]})
    monkeypatch.setattr(
        te,
        "_name_clusters_llm",
        lambda *a, **k: {
            0: {"title": "", "description": "soltas", "sem_tema": True},
            1: {"title": "Som Direto", "description": "captação", "sem_tema": False},
        },
    )

    res = te.run_theme_clustering_v2(1)
    assert res["sem_tema"] == 1
    assert res["segments"] == 2
    titulos = {r[0] for r in conn.execute("SELECT title FROM theme WHERE project_id = 1")}
    assert titulos == {"Manual", "Som Direto"}
    # Somente os 2 trechos do grupo 1 entraram como 'auto'; os 2 do grupo 0 ficaram sem tema
    autos = [(r[0], r[1]) for r in conn.execute("SELECT video_id, text_excerpt FROM theme_segment WHERE origem = 'auto'")]
    assert autos == [(11, "c"), (11, "d")]
    manuais = conn.execute("SELECT COUNT(*) FROM theme_segment WHERE origem = 'manual'").fetchone()[0]
    assert manuais == 1


# ── Item 4: só somar / fundir quando o conteúdo combinar ─────────────────────

def test_match_existing_theme_barra_mesmo_titulo_com_sim_baixa(ambiente):
    # Similaridade de cosseno exatamente ~0.23 (< 0.60)
    c_existente = _unit((0, 1.0))
    c_novo = _unit((0, 0.23), (1, np.sqrt(1 - 0.23 ** 2)))
    assert np.isclose(te._cosine_sim(c_existente, c_novo), 0.23, atol=1e-4)

    existing = [{"id": 7, "project_id": 1, "title": "Maquiagem e Caracterização", "centroid": c_existente}]
    assert te._match_existing_theme(c_novo, "Maquiagem e Caracterização", existing, 1) is None

    # Sem centroide também não pode somar só pelo título
    sem_centroide = [{"id": 8, "project_id": 1, "title": "Maquiagem e Caracterização", "centroid": None}]
    assert te._match_existing_theme(c_novo, "Maquiagem e Caracterização", sem_centroide, 1) is None


def test_match_existing_theme_aceita_mesmo_titulo_com_conteudo_compativel(ambiente):
    c_existente = _unit((0, 1.0))
    c_novo = _unit((0, 0.65), (1, np.sqrt(1 - 0.65 ** 2)))
    existing = [{"id": 7, "project_id": 1, "title": "Maquiagem e Caracterização", "centroid": c_existente}]
    assert te._match_existing_theme(c_novo, "maquiagem e caracterizacao!", existing, 1) == 7


def test_run_nao_soma_por_nome_repetido_e_merge_nao_refunde(ambiente, monkeypatch):
    conn, _ = ambiente
    c_maq = _unit((0, 1.0))
    c_set = _unit((0, 0.23), (1, np.sqrt(1 - 0.23 ** 2)))
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) "
        "VALUES (1, 1, 'Maquiagem e Caracterização', 'original', ?, 1)",
        (json.dumps(c_maq.tolist()),),
    )
    conn.execute(
        "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
        "VALUES (1, 1, 10, 0, 5, 'manual maquiagem', 1.0, 'manual')"
    )
    conn.commit()

    itens = [_item(11, 0, "fala_set_1"), _item(11, 1, "fala_set_2")]
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    # Tanto o conteúdo quanto o título "Maquiagem e Caracterização (2)" apontam sim=1.0 entre títulos,
    # garantindo que merge_similar_themes também barre a fusão quando centroid_sim=0.23 < 0.60.
    monkeypatch.setattr(
        te,
        "_embed_texts",
        lambda textos: np.stack([c_set if t.startswith("fala_set_") else _unit((0, 1.0)) for t in textos]),
    )
    monkeypatch.setattr(te, "_group_by_source", lambda *a, **k: {0: [0, 1]})
    monkeypatch.setattr(
        te,
        "_name_clusters_llm",
        lambda *a, **k: {0: {"title": "Maquiagem e Caracterização", "description": "falas", "sem_tema": False}},
    )

    res = te.run_theme_clustering_v2(1)
    assert res["merged"] == 0
    temas = [(r[0], r[1]) for r in conn.execute("SELECT id, title FROM theme WHERE project_id = 1 ORDER BY id")]
    assert temas == [(1, "Maquiagem e Caracterização"), (2, "Maquiagem e Caracterização (2)")]
    segs_t1 = [r[0] for r in conn.execute("SELECT text_excerpt FROM theme_segment WHERE theme_id = 1")]
    segs_t2 = [r[0] for r in conn.execute("SELECT text_excerpt FROM theme_segment WHERE theme_id = 2")]
    assert segs_t1 == ["manual maquiagem"]
    assert segs_t2 == ["fala_set_1", "fala_set_2"]


def test_dois_clusters_mesma_rodada_mesmo_titulo_incompativeis_ficam_separados(ambiente, monkeypatch):
    conn, _ = ambiente
    itens = [_item(10, 0, "g0a"), _item(10, 1, "g0b"), _item(11, 0, "g1a"), _item(11, 1, "g1b")]
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(
        te,
        "_embed_texts",
        lambda textos: np.stack([
            _unit((0, 1.0)) if t.startswith("g0") else _unit((1, 1.0)) if t.startswith("g1") else _unit((2, 1.0))
            for t in textos
        ]),
    )
    monkeypatch.setattr(te, "_group_by_source", lambda *a, **k: {0: [0, 1], 1: [2, 3]})
    monkeypatch.setattr(
        te,
        "_name_clusters_llm",
        lambda *a, **k: {
            0: {"title": "Bastidores", "description": "a", "sem_tema": False},
            1: {"title": "Bastidores", "description": "b", "sem_tema": False},
        },
    )

    res = te.run_theme_clustering_v2(1)
    assert res["merged"] == 0
    titulos = [r[0] for r in conn.execute("SELECT title FROM theme WHERE project_id = 1 ORDER BY id")]
    assert titulos == ["Bastidores", "Bastidores (2)"]


def test_merge_similar_themes_criterios_de_conteudo(ambiente, monkeypatch):
    conn, _ = ambiente
    # Tema 1 e 2: título igual, conteúdo incompatível (sim=0.23) -> NÃO funde
    # Tema 3 e 4: título igual, conteúdo compatível (sim=0.70) -> FUNDE
    # Tema 5 e 6: títulos diferentes, centroide muito próximo (sim=0.92 >= 0.86) -> FUNDE
    temas = [
        (1, "Maquiagem", _unit((0, 1.0))),
        (2, "Maquiagem (2)", _unit((0, 0.23), (1, np.sqrt(1 - 0.23 ** 2)))),
        (3, "Luz", _unit((2, 1.0))),
        (4, "luz ", _unit((2, 0.70), (3, np.sqrt(1 - 0.70 ** 2)))),
        (5, "Câmera", _unit((4, 1.0))),
        (6, "Equipamento", _unit((4, 0.92), (5, np.sqrt(1 - 0.92 ** 2)))),
    ]
    for tid, title, vec in temas:
        conn.execute(
            "INSERT INTO theme (id, project_id, title, description, embedding, pinned) VALUES (?, 1, ?, 'd', ?, 0)",
            (tid, title, json.dumps(vec.tolist())),
        )
        conn.execute(
            "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
            "VALUES (?, 1, 10, ?, ?, 'x', 1.0, 'auto')",
            (tid, float(tid), float(tid + 1)),
        )
    conn.commit()

    def title_vecs(textos):
        mapa = {
            "Maquiagem": _unit((0, 1.0)),
            "Maquiagem (2)": _unit((0, 1.0)),
            "Luz": _unit((1, 1.0)),
            "luz ": _unit((1, 1.0)),
            "Câmera": _unit((2, 1.0)),
            "Equipamento": _unit((3, 1.0)),
        }
        return np.stack([mapa[t] for t in textos])

    monkeypatch.setattr(te, "_embed_texts", title_vecs)
    merged = te.merge_similar_themes(1)
    assert merged == 2
    sobraram = {r[0] for r in conn.execute("SELECT title FROM theme WHERE project_id = 1")}
    assert "Maquiagem" in sobraram and "Maquiagem (2)" in sobraram
    assert len(sobraram) == 4


def test_prompt_menciona_amostra_espalhada_e_sem_tema():
    prompt = get_theme_naming_prompt("[Grupo 0 | 10 trechos]:\n  - \"oi\"", ["Maquiagem"])
    assert "AMOSTRA ESPALHADA" in prompt
    assert '"sem_tema": true' in prompt
    assert "sem assunto em comum" in prompt
    assert "somente se o conteúdo" in prompt


# ── Ciclo de vida do centroide e média ponderada ─────────────────────────────

def test_casca_vazia_com_centroide_poluido_reaproveita_id_com_centroide_limpo(ambiente, monkeypatch):
    conn, _ = ambiente
    c_poluido = _unit((1, 1.0))  # antigo centroide contaminado por cid=66
    c_real_maq = _unit((0, 1.0))
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) "
        "VALUES (25, 1, 'Maquiagem e Caracterização', 'desc velha', ?, 0)",
        (json.dumps(c_poluido.tolist()),),
    )
    conn.execute(
        "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
        "VALUES (25, 1, 10, 0, 1, 'velho auto', 1.0, 'auto')"
    )
    conn.commit()

    # Cluster 0: 10 imagens reais de maquiagem (eixo 0)
    # Cluster 1: 4 falas soltas (eixo 1 -> sim=1.0 com centroide VELHO, sim=0.0 com o limpo)
    # Cluster 2: 3 falas soltas (eixo 1) nomeadas repetidamente como "Maquiagem e Caracterização"
    itens = (
        [_item(10, i, f"maq_{i}") for i in range(10)]
        + [_item(11, i, f"solta_{i}") for i in range(4)]
        + [_item(12, i, f"rep_{i}") for i in range(3)]
    )
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(
        te,
        "_embed_texts",
        lambda textos: np.stack([
            c_real_maq if t.startswith("maq_") else c_poluido if t.startswith(("solta_", "rep_")) else _unit((2, 1.0))
            for t in textos
        ]),
    )
    monkeypatch.setattr(
        te,
        "_group_by_source",
        lambda *a, **k: {0: list(range(10)), 1: list(range(10, 14)), 2: list(range(14, 17))},
    )
    monkeypatch.setattr(
        te,
        "_name_clusters_llm",
        lambda *a, **k: {
            0: {"title": "Maquiagem e Caracterização", "description": "maquiagem real", "sem_tema": False},
            1: {"title": "Conversa de Set", "description": "falas", "sem_tema": False},
            2: {"title": "Maquiagem e Caracterização", "description": "falas repetidas", "sem_tema": False},
        },
    )

    te.run_theme_clustering_v2(1)
    rows = {r[0]: (r[1], r[2], json.loads(r[3])) for r in conn.execute(
        "SELECT id, title, description, embedding FROM theme WHERE project_id = 1 ORDER BY id"
    )}
    # ID 25 foi reaproveitado sem sufixo (2) e teve centroide e descrição limpos
    assert 25 in rows
    assert rows[25][0] == "Maquiagem e Caracterização"
    assert rows[25][1] == "maquiagem real"
    assert te._cosine_sim(np.array(rows[25][2], dtype=np.float32), c_real_maq) > 0.999

    # Cluster 1 ("Conversa de Set") não foi capturado pelo centroide velho de ID 25
    segs_25 = [r[0] for r in conn.execute("SELECT text_excerpt FROM theme_segment WHERE theme_id = 25")]
    assert len(segs_25) == 10 and all(s.startswith("maq_") for s in segs_25)

    # Cluster 2 (título repetido mas eixo 1) foi barrado do ID 25 e não somou lá
    titulos = {v[0] for v in rows.values()}
    assert "Maquiagem e Caracterização" in titulos
    assert "Conversa de Set" in titulos


def test_run_media_ponderada_entre_clusters_no_mesmo_tema(ambiente, monkeypatch):
    conn, _ = ambiente
    c_a = _unit((0, 1.0))
    c_b = _unit((0, 0.70), (1, np.sqrt(1 - 0.70 ** 2)))  # sim=0.70 >= 0.60

    itens = [_item(10, i, f"a_{i}") for i in range(10)] + [_item(11, i, f"b_{i}") for i in range(2)]
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(
        te,
        "_embed_texts",
        lambda textos: np.stack([c_a if t.startswith("a_") else c_b for t in textos]),
    )
    monkeypatch.setattr(te, "_group_by_source", lambda *a, **k: {0: list(range(10)), 1: [10, 11]})
    monkeypatch.setattr(
        te,
        "_name_clusters_llm",
        lambda *a, **k: {
            0: {"title": "Fotografia", "description": "a", "sem_tema": False},
            1: {"title": "Fotografia", "description": "b", "sem_tema": False},
        },
    )

    te.run_theme_clustering_v2(1)
    emb = np.array(json.loads(conn.execute("SELECT embedding FROM theme WHERE project_id = 1").fetchone()[0]), dtype=np.float32)
    esperado = 10 * c_a + 2 * c_b
    esperado = esperado / np.linalg.norm(esperado)
    assert np.allclose(emb, esperado, atol=1e-4)
    # Muito mais próximo de c_a (10 itens) do que de c_b (2 itens)
    assert te._cosine_sim(emb, c_a) > te._cosine_sim(emb, c_b)


def test_run_preserva_peso_dos_manuais_no_centroide_nao_fixado(ambiente, monkeypatch):
    conn, _ = ambiente
    c_manual = _unit((0, 1.0))
    c_auto = _unit((0, 0.70), (1, np.sqrt(1 - 0.70 ** 2)))  # sim=0.70 >= 0.60
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) "
        "VALUES (1, 1, 'Arte', 'manual', ?, 0)",
        (json.dumps(c_manual.tolist()),),
    )
    for k in range(4):
        conn.execute(
            "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
            "VALUES (1, 1, 10, ?, ?, ?, 1.0, 'manual')",
            (float(k * 10), float(k * 10 + 2), f"man_{k}"),
        )
    conn.commit()

    itens = [_item(11, 0, "auto_0"), _item(11, 1, "auto_1")]
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(te, "_embed_texts", lambda textos: np.stack([c_auto for _ in textos]))
    monkeypatch.setattr(te, "_group_by_source", lambda *a, **k: {0: [0, 1]})
    monkeypatch.setattr(
        te,
        "_name_clusters_llm",
        lambda *a, **k: {0: {"title": "Arte", "description": "auto", "sem_tema": False}},
    )

    te.run_theme_clustering_v2(1)
    emb = np.array(json.loads(conn.execute("SELECT embedding FROM theme WHERE id = 1").fetchone()[0]), dtype=np.float32)
    esperado = 4 * c_manual + 2 * c_auto
    esperado = esperado / np.linalg.norm(esperado)
    assert np.allclose(emb, esperado, atol=1e-4)


def test_merge_similar_themes_usa_media_ponderada(ambiente, monkeypatch):
    conn, _ = ambiente
    c_canon = _unit((0, 1.0))
    c_dup = _unit((0, 0.70), (1, np.sqrt(1 - 0.70 ** 2)))
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) VALUES (1, 1, 'Luz', 'c', ?, 0)",
        (json.dumps(c_canon.tolist()),),
    )
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) VALUES (2, 1, 'luz ', 'd', ?, 0)",
        (json.dumps(c_dup.tolist()),),
    )
    for k in range(100):
        conn.execute(
            "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
            "VALUES (1, 1, 10, ?, ?, 'c', 1.0, 'auto')",
            (float(k), float(k + 0.5)),
        )
    for k in range(2):
        conn.execute(
            "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
            "VALUES (2, 1, 11, ?, ?, 'd', 1.0, 'auto')",
            (float(k), float(k + 0.5)),
        )
    conn.commit()

    monkeypatch.setattr(te, "_embed_texts", lambda textos: np.stack([_unit((0, 1.0)) for _ in textos]))
    assert te.merge_similar_themes(1) == 1
    emb = np.array(json.loads(conn.execute("SELECT embedding FROM theme WHERE id = 1").fetchone()[0]), dtype=np.float32)
    esperado = 100 * c_canon + 2 * c_dup
    esperado = esperado / np.linalg.norm(esperado)
    assert np.allclose(emb, esperado, atol=1e-4)
    assert te._cosine_sim(emb, c_canon) > 0.99


# ── Corte do "ralo" (0.75 -> 0.90) e matching por modalidade ─────────────────

def test_match_titulo_diferente_corta_ralo_em_090(ambiente):
    c_base = _unit((0, 1.0))
    c_085 = _unit((0, 0.85), (1, np.sqrt(1 - 0.85 ** 2)))
    c_092 = _unit((0, 0.92), (1, np.sqrt(1 - 0.92 ** 2)))

    existing = [{
        "id": 1, "project_id": 1, "title": "Maquiagem", "centroid": c_base,
        "modalities": {"set_speech"}, "modal_centroids": {"set_speech": c_base},
    }]
    # Título diferente em 0.85 (antes engolia em 0.75) -> agora bloqueado
    assert te._match_existing_theme(c_085, "Operação de Câmera", existing, 1, modality="set_speech") is None
    # Mesmo com título diferente e mesma modalidade, >= 0.90 aceita
    assert te._match_existing_theme(c_092, "Maquiagem Rápida", existing, 1, modality="set_speech") == 1
    # Modalidades diferentes nunca casam por centroide puro, mesmo em 0.95
    c_095 = _unit((0, 0.95), (1, np.sqrt(1 - 0.95 ** 2)))
    assert te._match_existing_theme(c_095, "Outro Título", existing, 1, modality="interview") is None


def test_match_mesmo_titulo_regras_por_modalidade(ambiente):
    c_vis = _unit((0, 1.0))
    c_vis_058 = _unit((0, 0.58), (1, np.sqrt(1 - 0.58 ** 2)))
    c_vis_020 = _unit((0, 0.20), (1, np.sqrt(1 - 0.20 ** 2)))
    c_int = _unit((2, 1.0))
    c_int_058 = _unit((2, 0.58), (3, np.sqrt(1 - 0.58 ** 2)))
    c_set_015 = _unit((0, 0.15), (4, np.sqrt(1 - 0.15 ** 2)))
    c_set_068 = _unit((0, 0.68), (4, np.sqrt(1 - 0.68 ** 2)))

    existing = [{
        "id": 25, "project_id": 1, "title": "Maquiagem e Caracterização", "centroid": c_vis,
        "modalities": {"visual"}, "modal_centroids": {"visual": c_vis},
    }]
    # visual x visual: 0.58 aceita (caso cadeira de rodas ID 74), 0.20 bloqueia (caso Reconhecimento)
    assert te._match_existing_theme(c_vis_058, "Maquiagem e Caracterização", existing, 1, modality="visual") == 25
    assert te._match_existing_theme(c_vis_020, "Maquiagem e Caracterização", existing, 1, modality="visual") is None

    # interview x visual com mesmo título: aceita mesmo com cosseno baixo (0.0)
    assert te._match_existing_theme(c_int, "Maquiagem e Caracterização", existing, 1, modality="interview") == 25

    # set_speech x visual com mesmo título: 0.15 bloqueia, 0.68 aceita
    assert te._match_existing_theme(c_set_015, "Maquiagem e Caracterização", existing, 1, modality="set_speech") is None
    assert te._match_existing_theme(c_set_068, "Maquiagem e Caracterização", existing, 1, modality="set_speech") == 25

    # Com modal_centroids separados: 2º interview compara contra c_int (0.58 >= 0.55 -> aceita)
    existing[0]["modalities"].add("interview")
    existing[0]["modal_centroids"]["interview"] = c_int
    assert te._match_existing_theme(c_int_058, "Maquiagem e Caracterização", existing, 1, modality="interview") == 25
    # 2º set_speech compara contra c_set_068
    c_set_072 = 0.72 * c_set_068 + np.sqrt(1 - 0.72 ** 2) * _unit((5, 1.0))
    existing[0]["modalities"].add("set_speech")
    existing[0]["modal_centroids"]["set_speech"] = c_set_068
    assert te._match_existing_theme(c_set_072, "Maquiagem e Caracterização", existing, 1, modality="set_speech") == 25


def test_run_une_imagem_e_entrevista_mesmo_titulo_sem_sufixo_2(ambiente, monkeypatch):
    conn, _ = ambiente
    c_vis = _unit((0, 1.0))
    c_int_a = _unit((2, 1.0))
    c_int_b = _unit((2, 0.65), (3, np.sqrt(1 - 0.65 ** 2)))
    itens = [
        {"kind": "photo", "video_id": None, "photo_id": 1, "speaker_id": None, "start_time": None, "end_time": None, "text": "v1"},
        {"kind": "photo", "video_id": None, "photo_id": 2, "speaker_id": None, "start_time": None, "end_time": None, "text": "v2"},
        {"kind": "dialogue", "video_id": 10, "photo_id": None, "speaker_id": "S0", "start_time": 0.0, "end_time": 5.0, "text": "i1"},
        {"kind": "dialogue", "video_id": 11, "photo_id": None, "speaker_id": "S0", "start_time": 0.0, "end_time": 5.0, "text": "i2"},
        {"kind": "dialogue", "video_id": 12, "photo_id": None, "speaker_id": "S0", "start_time": 0.0, "end_time": 5.0, "text": "i3"},
        {"kind": "dialogue", "video_id": 13, "photo_id": None, "speaker_id": "S0", "start_time": 0.0, "end_time": 5.0, "text": "i4"},
    ]
    mapa = {"v1": c_vis, "v2": c_vis, "i1": c_int_a, "i2": c_int_a, "i3": c_int_b, "i4": c_int_b}
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(te, "_embed_texts", lambda textos: np.stack([mapa.get(t, c_vis) for t in textos]))
    monkeypatch.setattr(te, "_group_by_source", lambda *a, **k: {0: [0, 1], 1: [2, 3], 2: [4, 5]})
    monkeypatch.setattr(
        te,
        "_name_clusters_llm",
        lambda *a, **k: {
            0: {"title": "Construção de Personagem", "description": "vis", "sem_tema": False},
            1: {"title": "Construção de Personagem", "description": "int a", "sem_tema": False},
            2: {"title": "Construção de Personagem", "description": "int b", "sem_tema": False},
        },
    )

    te.run_theme_clustering_v2(1)
    temas = [r[0] for r in conn.execute("SELECT title FROM theme WHERE project_id = 1")]
    assert temas == ["Construção de Personagem"]
    assert conn.execute("SELECT COUNT(*) FROM theme_segment WHERE project_id = 1").fetchone()[0] == 6


def test_request_cluster_names_inclui_rotulo_de_origem_e_regra_set(ambiente, monkeypatch):
    captured = []

    def post(url, json=None, **kwargs):
        captured.append(json["messages"][0]["content"])
        return Resposta([
            {"cluster_id": 0, "title": "Luz", "description": "d", "sem_tema": False},
            {"cluster_id": 1, "title": "Elenco", "description": "d", "sem_tema": False},
            {"cluster_id": 2, "title": "sem assunto em comum", "description": "", "sem_tema": True},
        ])

    monkeypatch.setattr(te.requests, "post", post)
    clusters = {
        0: [{"kind": "broll", "video_id": 10, "photo_id": None, "text": "foto luz"}],
        1: [{"kind": "dialogue", "video_id": 11, "photo_id": None, "text": "entrevista elenco"}],
        2: [{"kind": "broll_dialogue", "video_id": 12, "photo_id": None, "text": "mexe na boca"}],
    }
    te._request_cluster_names(clusters, [], project_id=1)
    prompt = captured[0]
    assert "| imagens/fotos]:" in prompt
    assert "| falas de entrevista]:" in prompt
    assert "| falas curtas de set]:" in prompt
    assert 'grupos marcados como "falas curtas de set"' in prompt


def test_merge_similar_themes_ignora_casca_vazia_nao_fixada(ambiente, monkeypatch):
    conn, _ = ambiente
    c_real = _unit((0, 1.0))
    c_velho = _unit((0, 0.95), (1, np.sqrt(1 - 0.95 ** 2)))  # sim=0.95 >= 0.90
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) "
        "VALUES (1, 1, 'Caminhadas em Ambientes Internos', 'real', ?, 0)",
        (json.dumps(c_real.tolist()),),
    )
    conn.execute(
        "INSERT INTO theme (id, project_id, title, description, embedding, pinned) "
        "VALUES (2, 1, 'B-roll e Cenas de Transição', 'casca velha', ?, 0)",
        (json.dumps(c_velho.tolist()),),
    )
    conn.execute(
        "INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance, origem) "
        "VALUES (1, 1, 10, 0, 1, 'caminhada', 1.0, 'auto')"
    )
    conn.commit()

    monkeypatch.setattr(te, "_embed_texts", lambda textos: np.stack([_unit((0, 1.0)) for _ in textos]))
    assert te.merge_similar_themes(1) == 0
    emb_real = np.array(json.loads(conn.execute("SELECT embedding FROM theme WHERE id = 1").fetchone()[0]), dtype=np.float32)
    assert np.allclose(emb_real, c_real, atol=1e-6)
    # cleanup_empty_themes remove a casca vazia em seguida
    assert te.cleanup_empty_themes(1) == 1
    assert [r[0] for r in conn.execute("SELECT id FROM theme WHERE project_id = 1")] == [1]


