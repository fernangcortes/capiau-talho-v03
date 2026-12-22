"""O fim de um bloco longo de fala tem de entrar na busca, com o tempo certo."""
import sqlite3

import pytest
from fastapi.testclient import TestClient

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.narrative import NarrativeRepository
from src.db.schema import init_db
from src.search.fatiador_falas import MAX_PALAVRAS, fatiar_falas, texto_para_embedding
from src.search.semantic import SemanticSearch
from tests.auth_helpers import auth_headers

ENCHIMENTO = (
    "a gente chegou cedo no set e a equipe de produção já estava montando a luz da cozinha "
    "enquanto o elenco passava o texto na varanda e o diretor conversava com todo mundo"
).split()
FINAL = "no fim um helicóptero vermelho pousou no telhado do hospital".split()


def _palavras(textos, falante="Ana", inicio=0.0, passo=0.5):
    return [
        {"word": t, "start_time": inicio + i * passo, "end_time": inicio + i * passo + 0.4,
         "speaker_id": falante, "confidence": 1.0}
        for i, t in enumerate(textos)
    ]


def _bloco_longo(falante="Ana"):
    """~190 palavras (mais de 200 tokens) seguidas do mesmo falante; o assunto novo só aparece no fim."""
    return _palavras(ENCHIMENTO * 6 + FINAL, falante)


# ── Fatiador (sem modelo) ────────────────────────────────────────────────────

def _um_por_palavra(texto):
    return len(texto.split())


def test_fatiar_nao_perde_nem_repete_palavra_e_guarda_o_tempo_de_cada_pedaco():
    palavras = _bloco_longo()
    pedacos = fatiar_falas(palavras, _um_por_palavra, 128)
    assert " ".join(p["text"] for p in pedacos).split() == [p["word"] for p in palavras]
    i = 0
    for p in pedacos:
        n = len(p["text"].split())
        assert n <= MAX_PALAVRAS
        assert p["start_time"] == palavras[i]["start_time"]
        assert p["end_time"] == palavras[i + n - 1]["end_time"]
        i += n


def test_fatiar_corta_na_troca_de_falante_e_na_pausa():
    falas = (_palavras(["bom", "dia"]) + _palavras(["oi", "Ana"], "Beto", inicio=1.0)
             + _palavras(["então", "vamos"], "Beto", inicio=9.0))
    assert [(p["speaker_id"], p["text"], p["start_time"]) for p in fatiar_falas(falas, _um_por_palavra, 128)] == [
        ("Ana", "bom dia", 0.0), ("Beto", "oi Ana", 1.0), ("Beto", "então vamos", 9.0)]


def test_fatiar_respeita_o_teto_de_tokens_ja_com_o_prefixo_do_falante():
    pedacos = fatiar_falas(_bloco_longo("Ana Maria de Souza"), _um_por_palavra, 12)
    assert all(_um_por_palavra(texto_para_embedding(p["speaker_id"], p["text"])) <= 12 for p in pedacos)
    assert sum(len(p["text"].split()) for p in pedacos) == len(_bloco_longo())


def test_fatiar_cola_pontuacao_solta_e_aceita_vazio():
    assert fatiar_falas(_palavras(["Oi", ",", "tudo", "bem", "?"]), _um_por_palavra, 128)[0]["text"] == "Oi, tudo bem?"
    assert fatiar_falas([], _um_por_palavra, 128) == []


# ── Índice de verdade (modelo local, Qdrant temporário) ──────────────────────

@pytest.fixture(scope="module")
def ambiente(tmp_path_factory):
    pasta = tmp_path_factory.mktemp("falas_longas")
    originais = CONFIG.DB_PATH, CONFIG.QDRANT_DB_PATH, SemanticSearch._instance
    CONFIG.DB_PATH, CONFIG.QDRANT_DB_PATH = pasta / "t.db", pasta / "q.db"
    init_db(CONFIG.DB_PATH)
    SemanticSearch._instance = None
    busca = SemanticSearch.get_instance()
    assert busca.is_available, busca.error_message
    yield busca
    busca.client.close()
    CONFIG.DB_PATH, CONFIG.QDRANT_DB_PATH, SemanticSearch._instance = originais


@pytest.fixture
def busca(ambiente):
    # Por ponto: no Windows, delete_collection deixa o arquivo local e os pontos voltam.
    antigos, _ = ambiente.client.scroll(ambiente.collection_name, limit=10000)
    if antigos:
        ambiente.client.delete(ambiente.collection_name, points_selector=[p.id for p in antigos])
    with sqlite3.connect(CONFIG.DB_PATH) as conn:
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("DELETE FROM project")
        conn.execute("INSERT INTO project (id, name) VALUES (1, 'Teste')")
    conn.close()
    return ambiente


def _video(vid, palavras, tipo="interview"):
    with get_db() as conn:
        conn.execute("INSERT INTO video (id, project_id, filepath, filename, hash, video_type) VALUES (?, 1, ?, ?, ?, ?)",
                     (vid, f"/v{vid}.mp4", f"v{vid}.mp4", f"h{vid}", tipo))
        NarrativeRepository.save_transcript_words(conn, vid, palavras)
        conn.commit()


def _pontos(busca, vid):
    pontos, _ = busca.client.scroll(busca.collection_name, limit=1000, with_payload=True)
    return [p.payload for p in pontos if p.payload["video_id"] == vid]


def _indexar_como_antes(busca, vid):
    """Reproduz o índice antigo: um ponto por bloco, vetor só do começo do texto."""
    import uuid
    from qdrant_client.models import PointStruct
    with get_db() as conn:
        blocos = NarrativeRepository.get_transcript_dialogues(conn, vid)
    busca.client.upsert(busca.collection_name, points=[
        PointStruct(
            id=str(uuid.uuid5(uuid.NAMESPACE_DNS, f"proj_1_vid_{vid}_chunk_{i}")),
            vector=busca.encoder.encode(texto_para_embedding(b["speaker_id"], b["text"])).tolist(),
            payload={"project_id": 1, "video_id": vid, "media_type": "interview", **b})
        for i, b in enumerate(blocos)])


def _confere_fim_encontrado(busca):
    achado = busca.search(1, "helicóptero no telhado", limit=1)[0]
    palavras = _bloco_longo()
    alvo = next(p for p in palavras if p["word"] == "helicóptero")
    assert "helicóptero" in achado["payload"]["text"]
    assert achado["payload"]["start_time"] <= alvo["start_time"] <= achado["payload"]["end_time"]
    assert achado["payload"]["end_time"] - achado["payload"]["start_time"] < 30
    return achado


def test_palavra_no_fim_do_bloco_longo_e_encontrada_no_tempo_certo(busca):
    _video(1, _bloco_longo())
    _video(2, _palavras("eu gosto de cozinhar feijão no domingo com a família".split(), "Beto"))
    with get_db() as conn:
        for vid in (1, 2):
            busca.index_transcript_chunks(1, vid, NarrativeRepository.get_transcript_words(conn, vid))
    _confere_fim_encontrado(busca)
    for p in _pontos(busca, 1):
        assert len(busca.encoder.tokenizer(texto_para_embedding(p["speaker_id"], p["text"]),
                                           truncation=False)["input_ids"]) <= busca.encoder.max_seq_length


def test_reindexar_apaga_sobras_da_fala_e_preserva_o_resto(busca):
    busca.index_transcript_chunks(1, 1, _bloco_longo(), "broll")
    busca.index_transcript_chunks(1, 2, _palavras(["outro", "vídeo"]))
    busca.index_broll_descriptions(1, 1, [{"timestamp": 3.0, "description": "cozinha", "tags": []}])
    assert len(_pontos(busca, 1)) >= 5

    # O tipo do vídeo mudou e a fala encolheu: nada da versão antiga pode sobrar.
    assert busca.index_transcript_chunks(1, 1, _palavras(["curto", "agora"]), "interview") == 1
    assert sorted(p["text"] for p in _pontos(busca, 1)) == ["cozinha", "curto agora"]
    assert len(_pontos(busca, 2)) == 1

    assert busca.index_transcript_chunks(1, 1, []) == 0
    assert [p["text"] for p in _pontos(busca, 1)] == ["cozinha"]


def test_reindex_all_mantem_a_fala_de_broll_no_formato_de_fala(busca):
    """O formato de quadro acrescenta texto e tiraria a garantia dos 128 tokens."""
    assert busca._build_embed_text({"media_type": "broll", "speaker_id": "Ana", "text": "oi", "start_time": 1.0}) == 'Ana: "oi"'
    assert busca._build_embed_text({"media_type": "broll", "text": "mesa", "start_time": 1.0}).startswith("B-Roll frame")


# ── Script de reindexação ────────────────────────────────────────────────────

def test_script_reindexa_a_partir_do_sqlite(busca, capsys):
    from scripts.reindexar_falas import main
    _video(1, _bloco_longo())
    _video(2, [])
    _indexar_como_antes(busca, 1)
    antigo = busca.search(1, "helicóptero no telhado", limit=1)[0]
    assert antigo["payload"]["start_time"] == 0.0  # só aponta para o começo da entrevista

    assert main(["--project", "1", "--dry-run"]) == 0
    assert "1 vídeos com fala" in capsys.readouterr().out
    assert len(_pontos(busca, 1)) == 1  # dry-run não mexe

    assert main(["--project", "1"]) == 0
    assert _confere_fim_encontrado(busca)["score"] > antigo["score"]
    n = len(_pontos(busca, 1))
    assert main(["--project", "1", "--ids", "1"]) == 0
    assert len(_pontos(busca, 1)) == n  # repetir não duplica


def test_script_avisa_quando_o_qdrant_esta_travado(busca, monkeypatch):
    from scripts.reindexar_falas import main
    _video(1, _palavras(["oi"]))
    monkeypatch.setattr(busca, "is_available", False)
    assert main(["--project", "1"]) == 1


# ── Chamadores ───────────────────────────────────────────────────────────────

@pytest.mark.parametrize("rota,corpo", [
    ("/api/video/1/split-transcript", {"start_time": 60.0, "new_speaker_id": "Beto"}),
    ("/api/video/1/rename-speaker", {"old_speaker_id": "Ana", "new_speaker_id": "Beto", "global_rename": True}),
    ("/api/faces/project/1/names/rename", {"old_name": "Ana", "new_name": "Beto"}),
    ("/api/faces/project/1/names/delete", {"name": "Ana"}),
])
def test_rotas_reindexam_com_o_tempo_das_palavras(busca, rota, corpo):
    from src.api.server import app
    _video(1, _bloco_longo())
    _indexar_como_antes(busca, 1)
    resposta = TestClient(app, headers=auth_headers()).post(rota, json=corpo)
    assert resposta.status_code == 200, resposta.text
    achado = _confere_fim_encontrado(busca)
    assert achado["payload"]["speaker_id"] in ("Beto", "Desconhecido")


def test_apagar_o_texto_de_toda_a_fala_tira_ela_da_busca(busca):
    from src.api.server import app
    _video(1, _palavras(["frase", "errada"]))
    with get_db() as conn:
        busca.index_transcript_chunks(1, 1, NarrativeRepository.get_transcript_words(conn, 1))
    resposta = TestClient(app, headers=auth_headers()).post("/api/video/1/edit-dialogue", json={
        "start_time": 0.0, "end_time": 0.9, "new_text": "", "speaker_id": "Ana"})
    assert resposta.status_code == 200, resposta.text
    assert _pontos(busca, 1) == []


def test_fila_do_sync_reindexa_com_o_tempo_das_palavras(busca):
    from src.services import sync
    _video(1, _bloco_longo())
    with get_db() as conn:
        sync._enqueue_qdrant_outbox(conn, 1, "video", 1, "index_transcript", "travado")
        conn.commit()
    assert sync.SyncService.process_qdrant_outbox(1)["succeeded"] == 1
    _confere_fim_encontrado(busca)
