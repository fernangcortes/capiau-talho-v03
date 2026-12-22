"""O recálculo dos temas não pode estragar os temas atuais quando a IA não dá nome aos grupos.

Em 22/12/2026 a OpenRouter recusou todos os lotes (limite mensal da chave) e o recálculo teria
apagado os trechos e gravado "Tema N". Agora ele tenta de novo só os grupos sem nome e, se
faltar algum, para antes de gravar. Banco SQLite temporário, vetores e IA falsos.
"""
import contextlib
import json
import re
import sqlite3

import numpy as np
import pytest
import requests
from fastapi import BackgroundTasks

from src.api.routes import narrative
from src.core.tasks import TASK_MANAGER
from src.db.schema import init_db
from src.nlp import theme_engine as te
from src.services.pipeline import PipelineService
from src.services.settings_registry import get_registry_map
from src.services.settings_service import SettingsService

LIMITE = {"error": {"message": "Key limit exceeded (monthly limit)", "code": 403}}
N_GRUPOS = 6


class Ajustes:
    chave = "chave-falsa"

    def get(self, chave):
        # Dois lotes de 3 grupos por rodada
        return 3 if chave == "themes.naming_batch_size" else get_registry_map()[chave]["default"]

    def api_key(self, provedor):
        return self.chave


class Resposta:
    def __init__(self, corpo, status=200):
        self.corpo, self.status_code = corpo, status

    def json(self):
        if isinstance(self.corpo, Exception):
            raise self.corpo
        return self.corpo


def nomes(ids):
    grupos = [{"cluster_id": i, "title": f"Assunto {i}", "description": f"sobre {i}"} for i in ids]
    return Resposta({"choices": [{"message": {"content": json.dumps({"clusters": grupos})}}]})


@pytest.fixture
def cenario(monkeypatch, tmp_path):
    """Projeto 1 com dois temas (um fixado), e 6 grupos novos que não se parecem com eles."""
    init_db(tmp_path / "teste.db")
    conn = sqlite3.connect(tmp_path / "teste.db")
    conn.row_factory = sqlite3.Row
    conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
    conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
                 "VALUES (10, 1, 'v.mp4', 'C:/nao/existe/v.mp4', 'h', 60.0, 'interview', 'analyzed')")
    eixos = np.eye(N_GRUPOS + 2, dtype=np.float32)
    for tid, titulo, fixado in ((1, "Fotografia", 0), (2, "Roteiro", 1)):
        conn.execute("INSERT INTO theme (id, project_id, title, description, embedding, pinned) VALUES (?, 1, ?, 'atual', ?, ?)",
                     (tid, titulo, json.dumps(eixos[N_GRUPOS + tid - 1].tolist()), fixado))
        conn.execute("INSERT INTO theme_segment (theme_id, project_id, video_id, start_time, end_time, text_excerpt, relevance) "
                     "VALUES (?, 1, 10, ?, ?, 'trecho atual', 1.0)", (tid, tid, tid + 5))
    conn.commit()

    @contextlib.contextmanager
    def get_db_falso():
        yield conn

    itens = [{"kind": "dialogue", "text": f"grupo {g} fala {k}", "video_id": 10, "photo_id": None,
              "start_time": float(k), "end_time": k + 1.0, "speaker_id": "S0"}
             for g in range(N_GRUPOS) for k in range(2)]

    def vetores(textos):
        # Títulos ("Assunto 3") seguem o número do grupo: distintos entre si, nada se funde
        return np.stack([eixos[int(re.search(r"\d+", t).group())] if re.search(r"\d", t)
                         else eixos[N_GRUPOS + (t == "Roteiro")] for t in textos])

    ajustes = Ajustes()
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: ajustes))
    monkeypatch.setattr(te, "get_db", get_db_falso)
    monkeypatch.setattr(te, "_collect_project_items", lambda *a, **k: itens)
    monkeypatch.setattr(te, "_embed_texts", vetores)
    monkeypatch.setattr(te.time, "sleep", lambda s: None)
    monkeypatch.setattr(PipelineService, "_run_legacy_theme_clustering",
                        staticmethod(lambda pid: pytest.fail("acionou o agrupamento legado")))

    class C:
        pedidos = []

        @staticmethod
        def ia(responder):
            """responder(ids do lote, número do pedido) -> Resposta ou exceção."""
            C.pedidos = []

            def post(url, json=None, **k):
                ids = [int(i) for i in re.findall(r"\[Grupo (\d+) \|", json["messages"][0]["content"])]
                C.pedidos.append(ids)
                r = responder(ids, len(C.pedidos))
                if isinstance(r, Exception):
                    raise r
                return r
            monkeypatch.setattr(te.requests, "post", post)

        @staticmethod
        def foto():
            return {t: [tuple(r) for r in conn.execute(f"SELECT * FROM {t} ORDER BY id")]
                    for t in ("theme", "theme_segment", "relation")}

    C.ajustes = ajustes
    yield C
    conn.close()
    TASK_MANAGER.remove_progress("temas-falha-1")


def test_falha_total_mantem_os_temas(cenario):
    antes = cenario.foto()
    assert len(antes["theme"]) == len(antes["theme_segment"]) == 2
    cenario.ia(lambda ids, n: Resposta(LIMITE, 403))
    with pytest.raises(te.ThemeNamingError) as e:
        PipelineService.run_project_theme_clustering(1)
    assert "atingiu o limite de gasto" in str(e.value) and "6 de 6 grupos" in str(e.value)
    assert cenario.pedidos == [[0, 1, 2], [3, 4, 5]] * te.NAMING_ATTEMPTS
    assert cenario.foto() == antes


def test_falha_parcial_recuperada_pede_so_os_que_faltam(cenario):
    # 1ª rodada: o lote 1 devolve só dois nomes e o lote 2 é recusado. 2ª rodada: tudo certo.
    def responder(ids, n):
        return {1: nomes([0, 2]), 2: Resposta({}, 502)}.get(n) or nomes(ids)
    cenario.ia(responder)
    r = PipelineService.run_project_theme_clustering(1)
    assert cenario.pedidos == [[0, 1, 2], [3, 4, 5], [1, 3, 4], [5]]
    assert [t["title"] for t in r["themes"]] == [f"Assunto {i}" for i in range(N_GRUPOS)]
    depois = cenario.foto()
    assert len(depois["theme_segment"]) == 12
    # O tema fixado fica mesmo vazio; o outro sai, como sempre
    assert {t["title"] for t in r["themes"]} | {"Roteiro"} == {linha[2] for linha in depois["theme"]}


def test_falha_parcial_definitiva_mantem_os_temas(cenario):
    antes = cenario.foto()
    cenario.ia(lambda ids, n: nomes([i for i in ids if i != 4]))
    with pytest.raises(te.ThemeNamingError, match="1 de 6 grupos"):
        PipelineService.run_project_theme_clustering(1)
    assert cenario.pedidos == [[0, 1, 2], [3, 4, 5], [4], [4]]
    assert cenario.foto() == antes


def test_sem_chave_para_sem_chamar_a_ia(cenario):
    antes = cenario.foto()
    cenario.ajustes.chave = ""
    cenario.ia(lambda ids, n: pytest.fail("chamou a IA sem chave"))
    with pytest.raises(te.ThemeNamingError, match="não está configurada"):
        PipelineService.run_project_theme_clustering(1)
    assert cenario.foto() == antes


@pytest.mark.parametrize("resposta,motivo", [
    (Resposta({"error": {"message": "Key limit exceeded (monthly limit)"}}, 403), "limite de gasto"),
    (Resposta({"error": {"message": "User not found."}}, 401), "recusou a chave"),
    (Resposta({"error": {"message": "Insufficient credits"}}, 402), "sem crédito"),
    (Resposta({"error": {"message": "Rate limit exceeded"}}, 429), "excesso de pedidos"),
    (Resposta(ValueError("html"), 502), "HTTP 502"),
    (Resposta({"error": {"message": "Provider error", "code": 503}}), "HTTP 503: Provider error"),
    (Resposta({"choices": [{"message": {"content": "  "}}]}), "resposta vazia"),
    (Resposta({"choices": [{"message": {"content": "não sei"}}]}), "não pôde ser lida"),
    (Resposta({"choices": []}), "não pôde ser lida"),
    (requests.Timeout(), "demorou demais"),
    (requests.ConnectionError(), "não foi possível conectar"),
    # Grupo de outro lote e título vazio não contam como nome
    (nomes([99]), "não devolveu nome"),
    (Resposta({"choices": [{"message": {"content": '{"clusters": [{"cluster_id": 0, "title": null}]}'}}]}), "não devolveu nome"),
])
def test_motivo_de_cada_falha(cenario, resposta, motivo):
    antes = cenario.foto()
    cenario.ia(lambda ids, n: resposta)
    with pytest.raises(te.ThemeNamingError, match=motivo):
        te.run_theme_clustering_v2(1)
    assert cenario.foto() == antes


def clicar():
    tarefas = BackgroundTasks()
    assert narrative.trigger_clustering(tarefas, 1)["status"] == "success"
    durante = TASK_MANAGER.get_progress()
    for t in tarefas.tasks:
        t.func()
    return durante, TASK_MANAGER.get_progress()


def test_botao_mostra_o_motivo_e_some_na_rodada_seguinte(cenario):
    antes = cenario.foto()
    cenario.ia(lambda ids, n: Resposta(LIMITE, 403))
    durante, depois = clicar()
    assert durante["cluster-1"]["status"] == "running" and "temas-falha-1" not in durante
    assert "cluster-1" not in depois
    cartao = depois["temas-falha-1"]
    assert cartao["status"] == "failed"
    assert cartao["label"].startswith("Temas não recalculados: a chave da OpenRouter atingiu o limite de gasto")
    assert "temas atuais foram mantidos" in cartao["logs"][0]
    assert cenario.foto() == antes

    cenario.ia(lambda ids, n: nomes(ids))
    durante, depois = clicar()
    assert "temas-falha-1" not in durante and "temas-falha-1" not in depois


def test_outra_falha_do_v2_ainda_usa_o_legado(cenario, monkeypatch):
    monkeypatch.setattr(te, "_embed_texts", lambda t: (_ for _ in ()).throw(RuntimeError("sem modelo")))
    monkeypatch.setattr(PipelineService, "_run_legacy_theme_clustering", staticmethod(lambda pid: {"themes": ["legado"]}))
    assert PipelineService.run_project_theme_clustering(1) == {"themes": ["legado"]}
