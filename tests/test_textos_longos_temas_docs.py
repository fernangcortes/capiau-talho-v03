"""O fim de um texto longo tem de contar nos temas e na busca de documentos.

O modelo de embeddings lê só 128 tokens: um bloco de fala ou um parágrafo maior que
isso era representado apenas pelo começo.
"""
import json

import numpy as np
import pytest
from qdrant_client import QdrantClient
from sentence_transformers import SentenceTransformer

from src.config import CONFIG
from src.db.connection import get_db
from src.db.schema import init_db
from src.nlp import theme_engine as te
from src.search.fatiador_textos import fatiar_texto
from src.search.semantic import SemanticSearch

COMIDA = (
    "a cozinheira preparou arroz, feijão e salada para o almoço da equipe e todo mundo "
    "elogiou o tempero da comida servida na mesa grande do refeitório"
)
FINAL = "no fim um helicóptero vermelho pousou no telhado do hospital"
NOME = "Roteiro com um nome de arquivo bem comprido v4_1.txt"


# ── Divisor de texto (sem modelo) ────────────────────────────────────────────

def _ate(n):
    return lambda t: len(t.split()) <= n


def test_fatiar_texto_que_cabe_volta_igual():
    assert fatiar_texto("INT. CASA\nEla entra.", _ate(10)) == ["INT. CASA\nEla entra."]


def test_fatiar_texto_nao_perde_nem_repete_palavra():
    texto = "\n".join(f"linha {i} com cinco palavras" for i in range(20)) + "\n" + "solta " * 40
    partes = fatiar_texto(texto, _ate(12))
    assert " ".join(partes).split() == texto.split()
    assert all(_ate(12)(p) for p in partes)


def test_fatiar_texto_prefere_o_fim_de_frase():
    texto = "um dois três quatro\ncinco seis.\nsete oito nove\ndez onze doze\ntreze"
    assert fatiar_texto(texto, _ate(8)) == [
        "um dois três quatro\ncinco seis.", "sete oito nove\ndez onze doze\ntreze"]


def test_fatiar_texto_indivisivel_volta_inteiro():
    assert fatiar_texto("palavraúnica", lambda t: False) == ["palavraúnica"]


# ── Modelo de verdade, Qdrant e SQLite em memória ────────────────────────────

@pytest.fixture(scope="module")
def encoder():
    return SentenceTransformer(CONFIG.embedding_model, device="cpu")


@pytest.fixture
def busca(encoder, monkeypatch):
    b = SemanticSearch.__new__(SemanticSearch)
    b.collection_name = "teste"
    b.encoder = encoder
    b.client = QdrantClient(":memory:")
    b.error_message = None
    b._init_collection()
    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: b))
    monkeypatch.setattr(b, "get_video_vision_frames", lambda *a: [], raising=False)
    return b


def _tokens(encoder, texto):
    return len(encoder.tokenizer(texto, truncation=False)["input_ids"])


def _pontos(busca, doc_id=1):
    pontos, _ = busca.client.scroll(busca.collection_name, limit=1000, with_payload=True)
    return {str(p.id): p.payload["text"] for p in pontos if p.payload.get("doc_id") == doc_id}


# ── Documentos ───────────────────────────────────────────────────────────────

PARAGRAFO_LONGO = "\n".join([COMIDA + "."] * 6 + [FINAL + "."])


def test_documento_acha_o_assunto_do_fim_do_paragrafo(busca):
    busca.index_production_doc(1, 1, NOME, f"Primeiro parágrafo curto.\n\n{PARAGRAFO_LONGO}")
    textos = list(_pontos(busca).values())
    prefixo = f"Documento '{NOME}' | Parágrafo: "
    assert all(_tokens(busca.encoder, prefixo + t) <= busca.encoder.max_seq_length for t in textos)
    assert "Primeiro parágrafo curto." in textos

    vetor = busca.encoder.encode("helicóptero vermelho no telhado do hospital").tolist()
    achado = busca.client.query_points(busca.collection_name, query=vetor, limit=1).points[0]
    assert FINAL in achado.payload["text"]


def test_documento_reindexado_nao_deixa_sobra_nem_toca_em_outro(busca):
    busca.index_production_doc(1, 1, NOME, PARAGRAFO_LONGO)
    busca.index_production_doc(1, 2, "outro.txt", "Outro documento, que deve ficar.")
    antes = _pontos(busca)
    busca.index_production_doc(1, 1, NOME, PARAGRAFO_LONGO)
    assert _pontos(busca) == antes and len(antes) > 1

    busca.index_production_doc(1, 1, NOME, "Só um parágrafo curto agora.")
    assert list(_pontos(busca).values()) == ["Só um parágrafo curto agora."]
    assert len(_pontos(busca, 2)) == 1


# ── Temas ────────────────────────────────────────────────────────────────────

@pytest.fixture
def banco(tmp_path, monkeypatch):
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "t.db")
    init_db(CONFIG.DB_PATH)
    with get_db() as conn:
        yield conn  # o init_db já cria o projeto 1


def _falar(conn, video_id, texto, falante="Ana"):
    conn.execute(
        "INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
        "VALUES (?, 1, ?, ?, ?, 600.0, 'interview', 'analyzed')",
        (video_id, f"v{video_id}.mp4", f"C:/nao/existe/{video_id}.mp4", f"h{video_id}"))
    for i, p in enumerate(texto.split()):
        conn.execute(
            "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (?, ?, ?, ?, ?)",
            (video_id, p, i * 0.5, i * 0.5 + 0.4, falante))
    conn.commit()


def test_coleta_divide_so_o_bloco_que_nao_cabe(banco, busca):
    longo = " ".join([COMIDA] * 6 + [FINAL])
    _falar(banco, 1, longo)
    _falar(banco, 2, COMIDA)
    itens = te._collect_project_items(1)

    curtos = [i for i in itens if i["video_id"] == 2]
    assert [i["text"] for i in curtos] == [COMIDA]
    pedacos = [i for i in itens if i["video_id"] == 1]
    assert len(pedacos) > 1
    assert " ".join(p["text"] for p in pedacos).split() == longo.split()
    assert all(_tokens(busca.encoder, p["text"]) <= busca.encoder.max_seq_length for p in pedacos)
    assert pedacos[0]["start_time"] == 0.0
    assert all(a["end_time"] <= b["start_time"] for a, b in zip(pedacos, pedacos[1:]))
    # O formato do item não muda: é o que clustering, nomeação e gravação leem.
    assert {frozenset(i) for i in itens} == {frozenset(
        ("kind", "video_id", "photo_id", "speaker_id", "start_time", "end_time", "text"))}


def test_assunto_do_fim_do_bloco_entra_no_tema_com_o_tempo_certo(banco, busca):
    _falar(banco, 1, " ".join([COMIDA] * 6 + [FINAL]))
    for tid, titulo, texto in ((1, "Comida", COMIDA), (2, "Helicóptero", FINAL)):
        vetor = te._embed_texts([texto])[0]
        banco.execute("INSERT INTO theme (id, project_id, title, embedding) VALUES (?, 1, ?, ?)",
                      (tid, titulo, json.dumps(np.asarray(vetor).tolist())))
    banco.commit()

    assert te.assign_media_to_themes(1, video_id=1) > 1
    segs = banco.execute(
        "SELECT start_time, end_time, text_excerpt FROM theme_segment WHERE theme_id = 2").fetchall()
    assert len(segs) == 1 and "helicóptero" in segs[0]["text_excerpt"]
    n = len(COMIDA.split()) * 6
    assert segs[0]["start_time"] >= (n - 45) * 0.5 and segs[0]["end_time"] > n * 0.5
