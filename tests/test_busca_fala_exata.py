"""Busca por palavras exatas na fala: lista completa, total e contrato da rota."""
import sqlite3

import pytest

from src.search.fala_exata import buscar_fala_exata, separar_frases


@pytest.fixture
def conn():
    c = sqlite3.connect(":memory:")
    c.executescript(
        "CREATE TABLE video (id INTEGER, project_id INTEGER, filename TEXT, filepath TEXT, video_type TEXT, tags TEXT);"
        "CREATE TABLE transcript (id INTEGER PRIMARY KEY, video_id INTEGER, word TEXT, start_time REAL,"
        " end_time REAL, speaker_id TEXT);"
    )
    yield c
    c.close()


def _video(conn, id_, falas, tipo="broll", projeto=1, nome=None):
    """`falas` é [(início em s, frase)]; cada palavra dura 0,4 s."""
    conn.execute("INSERT INTO video VALUES (?,?,?,?,?,?)", (id_, projeto, nome or f"v{id_}.mp4", "", tipo, '["set"]'))
    for inicio, frase in falas:
        for i, palavra in enumerate(frase.split()):
            conn.execute(
                "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?,?,?,?,?)",
                (id_, palavra, inicio + i * 0.4, inicio + i * 0.4 + 0.4, "Falante A"),
            )


def test_aspas_e_virgula_separam_frases():
    esperado = ["som foi", "câmera foi"]
    for consulta in ('"som foi" "câmera foi"', "som foi, câmera foi", "“som foi” ou “câmera foi”", '"som foi", câmera foi'):
        assert separar_frases(consulta) == esperado
    assert separar_frases('"vamos lá, ação"') == ["vamos lá, ação"]
    assert separar_frases('"Som foi" "som, foi!"') == ["Som foi"]
    assert separar_frases('"..." , ') == []


def test_ignora_acento_caixa_e_pontuacao_mas_exige_palavra_inteira(conn):
    _video(conn, 1, [(0, "Tá, CÂMERA foi. Silêncio!"), (60, "a camera foi"), (120, "câmeras foi"), (180, "câmera não foi")])
    r = buscar_fala_exata(conn, 1, "câmera foi")
    assert (r["total"], r["total_videos"]) == (2, 1)
    item = r["results"][0]
    assert [item["payload"]["text"][a:b] for a, b in item["payload"]["destaques"]] == ["CÂMERA foi."]
    assert len(item["other_occurrences"]) == 1


def test_ocorrencias_vizinhas_viram_um_trecho(conn):
    _video(conn, 1, [(10, "som foi"), (13, "câmera foi"), (40, "som foi")])
    r = buscar_fala_exata(conn, 1, '"som foi" "câmera foi"')
    assert r["total"] == 2
    primeiro = r["results"][0]["payload"]
    assert (primeiro["start_time"], primeiro["end_time"]) == (9.0, 15.3)
    assert [primeiro["text"][a:b] for a, b in primeiro["destaques"]] == ["som foi câmera foi"]
    assert r["results"][0]["other_occurrences"][0]["start_time"] == 39.0


def test_limite_corta_a_lista_mas_nao_o_total(conn):
    for v in range(1, 5):
        _video(conn, v, [(0, "ação"), (60, "ação"), (120, "ação")])
    r = buscar_fala_exata(conn, 1, "ação", limite=4)
    assert (r["total"], r["total_videos"], r["mostrados"]) == (12, 4, 4)
    assert sum(1 + len(i["other_occurrences"]) for i in r["results"]) == 4


def test_filtra_projeto_e_tipo(conn):
    _video(conn, 1, [(0, "ação")])
    _video(conn, 2, [(0, "ação")], tipo="interview")
    _video(conn, 3, [(0, "ação")], projeto=2)
    assert [i["payload"]["video_id"] for i in buscar_fala_exata(conn, 1, "ação")["results"]] == [1, 2]
    assert buscar_fala_exata(conn, 1, "ação", "interview")["total"] == 1
    assert buscar_fala_exata(conn, 1, "ação", "photo")["total"] == 0


def test_palavra_composta_casa_por_partes(conn):
    _video(conn, 1, [(0, "abre o guarda-chuva agora")])
    r = buscar_fala_exata(conn, 1, "chuva agora")
    assert [r["results"][0]["payload"]["text"][a:b] for a, b in r["results"][0]["payload"]["destaques"]] == ["guarda-chuva agora"]


def test_rota_devolve_o_contrato_da_busca(conn):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from src.api.dependencies import get_db_conn
    from src.api.routes import busca_fala

    app = FastAPI()
    app.include_router(busca_fala.router)

    def banco():
        c = sqlite3.connect(":memory:", check_same_thread=False)
        c.executescript(copia)
        yield c

    _video(conn, 1, [(0, "som foi")])
    conn.commit()
    copia = "\n".join(conn.iterdump())
    app.dependency_overrides[get_db_conn] = banco
    cliente = TestClient(app)
    corpo = cliente.get("/api/search/exata", params={"query": '"som foi"', "media_type": ""}).json()
    assert (corpo["total"], corpo["frases"]) == (1, ["som foi"])
    assert corpo["results"][0]["payload"]["tags"] == ["set"]
    assert cliente.get("/api/search/exata", params={"query": "x", "media_type": "audio"}).status_code == 422
