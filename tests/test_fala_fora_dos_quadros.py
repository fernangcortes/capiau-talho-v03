"""Fala e quadro de um B-roll dividem o media_type 'broll' no índice; só a fala tem speaker_id.

Reanalisar as imagens não pode apagar a fala, e quem pede quadros não pode receber fala.
Qdrant em memória e vetor falso: nada aqui toca o índice real nem carrega o modelo.
"""
from pathlib import Path

import numpy as np
import pytest
from qdrant_client import QdrantClient
from qdrant_client.models import Distance, VectorParams

from src.search.semantic import SemanticSearch
from tests.test_ordem_analises import _pipeline_falso, banco  # noqa: F401 (fixture)

PROJETO, VIDEO, OUTRO = 1, 7, 8
FALAS = ["corta", "Joana entra na cozinha"]
QUADRO = "cozinha vista da porta, Joana ao fundo"


class _Encoder:
    max_seq_length = 128

    @staticmethod
    def tokenizer(texto, truncation=False):
        return {"input_ids": texto.split()}

    def encode(self, textos, **_):
        if isinstance(textos, str):
            return np.array([len(textos), 1.0], dtype="float32")
        return np.stack([self.encode(t) for t in textos])


def _fala(textos, inicio=10.0, intervalo=10.0):
    """Um bloco por texto, separados por pausa: cada um vira um ponto."""
    return [{"text": t, "start_time": inicio + i * intervalo, "end_time": inicio + i * intervalo + 1.0, "speaker_id": "Ana"}
            for i, t in enumerate(textos)]


@pytest.fixture
def busca(monkeypatch):
    b = SemanticSearch.__new__(SemanticSearch)
    b.client, b.encoder, b.collection_name = QdrantClient(":memory:"), _Encoder(), "teste"
    b.is_available, b.error_message = True, None
    b.client.create_collection("teste", vectors_config=VectorParams(size=2, distance=Distance.COSINE))
    monkeypatch.setattr(SemanticSearch, "get_instance", classmethod(lambda cls: b))
    b.index_transcript_chunks(PROJETO, VIDEO, _fala(FALAS), "broll")
    # O quadro fica a 0,4 s da primeira fala, que está mais perto do instante pedido (10,0 s).
    b.index_broll_descriptions(PROJETO, VIDEO, [{"timestamp": 10.4, "description": QUADRO, "tags": ["cozinha"]}])
    yield b
    b.client.close()


def _textos(busca, video=VIDEO, fala=None):
    pontos, _ = busca.client.scroll("teste", limit=1000, with_payload=True)
    return sorted(p.payload["text"] for p in pontos if p.payload.get("video_id") == video
                  and (fala is None or ("speaker_id" in p.payload) == fala))


# ── Apagar ───────────────────────────────────────────────────────────────────

def test_apagar_quadros_preserva_a_fala_e_os_outros_videos(busca):
    busca.index_broll_descriptions(PROJETO, OUTRO, [{"timestamp": 0.0, "description": "rua", "tags": []}])
    busca.delete_video_broll_points(PROJETO, VIDEO)
    assert _textos(busca) == sorted(FALAS)
    assert _textos(busca, OUTRO) == ["rua"]


def test_reanalisar_as_imagens_pelo_pipeline_preserva_a_fala(banco, busca, monkeypatch, tmp_path):  # noqa: F811
    from src.services import pipeline as mod
    P = _pipeline_falso(banco, monkeypatch, tmp_path, [])
    monkeypatch.setattr(mod.SemanticSearch, "get_instance", classmethod(lambda cls: busca))
    monkeypatch.setattr("src.vision.face_engine.detect_and_embed_faces", lambda image_path: [])

    assert P.analyze_video_vision(VIDEO, Path("C:/nao/existe/take.mp4"), 20.0) is True
    assert _textos(busca, fala=True) == sorted(FALAS)
    quadros = _textos(busca, fala=False)
    assert QUADRO not in quadros and set(quadros) == {"set de filmagem"}, "o quadro antigo sai e os novos entram"



def test_primeira_analise_nao_apaga_a_fala_que_acabou_de_transcrever(banco, busca, monkeypatch, tmp_path):  # noqa: F811
    """A visão transcreve antes da triagem e limpa os quadros antigos depois: a fala nova sumia ali mesmo."""
    from src.services import pipeline as mod
    P = _pipeline_falso(banco, monkeypatch, tmp_path, [])
    monkeypatch.setattr(mod.SemanticSearch, "get_instance", classmethod(lambda cls: busca))
    monkeypatch.setattr("src.vision.face_engine.detect_and_embed_faces", lambda image_path: [])
    monkeypatch.setattr(mod, "has_audio_stream", lambda path: True)
    monkeypatch.setattr(P, "transcribe_video", staticmethod(
        lambda *a, **k: bool(busca.index_transcript_chunks(PROJETO, VIDEO, _fala(["fala nova"]), "broll"))))

    assert P.analyze_video_vision(VIDEO, Path("C:/nao/existe/take.mp4"), 20.0) is True
    assert _textos(busca, fala=True) == ["fala nova"]

# ── Ler ──────────────────────────────────────────────────────────────────────

def test_leitores_de_quadros_nao_devolvem_fala(busca):
    assert [f["description"] for f in busca.get_video_vision_frames(PROJETO, VIDEO)] == [QUADRO]
    assert [p.payload["text"] for p in busca.get_video_vision_points(PROJETO, VIDEO)] == [QUADRO]
    assert busca.get_video_vision_frame_description(PROJETO, VIDEO, 10.0) == QUADRO
    assert busca.get_video_vision_frame_description(PROJETO, VIDEO, 20.0) == "", "ali só há fala"


def test_fala_nao_ocupa_o_limite_de_quadros(busca):
    """get_video_vision_frames lê até 100 pontos: um vídeo falado escondia os próprios quadros."""
    busca.index_transcript_chunks(PROJETO, OUTRO, _fala([f"fala {i}" for i in range(300)]), "broll")
    busca.index_broll_descriptions(PROJETO, OUTRO, [{"timestamp": float(i), "description": f"quadro {i}", "tags": []} for i in range(60)])
    assert [f["description"] for f in busca.get_video_vision_frames(PROJETO, OUTRO)] == [f"quadro {i}" for i in range(60)]


def test_resumo_recebe_so_quadros(banco, busca, monkeypatch):  # noqa: F811
    from src.services.pipeline import PipelineService
    monkeypatch.setattr("src.services.pipeline.SemanticSearch.get_instance", classmethod(lambda cls: busca))
    assert [d["description"] for d in PipelineService._descricoes_keyframes(PROJETO, VIDEO)] == [QUADRO]


# ── Reescrever ───────────────────────────────────────────────────────────────

def test_enriquecer_nomes_nao_reescreve_a_fala(banco, busca, monkeypatch):  # noqa: F811
    from src.nlp import enrichment_engine as M
    import src.db.connection as conexao
    monkeypatch.setattr(M, "get_db", conexao.get_db)
    monkeypatch.setattr(M.EntityRepository, "get_entities_for_media", staticmethod(
        lambda *a, **k: {"entities": [{"name": "Joana Dias", "entity_type": "person"}], "replacements": {}}))
    monkeypatch.setattr(M, "_rewrite_with_fallback", lambda texto, *a, **k: f"[reescrito] {texto}")
    assert M.enrich_video_frames(PROJETO, VIDEO) == 1
    assert _textos(busca, fala=True) == sorted(FALAS)
    assert _textos(busca, fala=False) == [f"[reescrito] {QUADRO}"]


@pytest.mark.parametrize("onde", [{}, {"video_id": VIDEO}])
def test_trocar_nome_nos_textos_deixa_a_fala_como_foi_dita(busca, onde):
    busca.index_photo_description(PROJETO, 3, "Joana sorri", ["Joana"])
    troca = lambda v: [troca(x) for x in v] if isinstance(v, list) else v.replace("Joana", "Bia")  # noqa: E731
    assert busca.trocar_nos_textos(PROJETO, [(troca, onde)]) == (1 if onde else 2)
    assert _textos(busca, fala=True) == sorted(FALAS)
    assert _textos(busca, fala=False) == [QUADRO.replace("Joana", "Bia")]
    assert busca.get_photo_point(PROJETO, 3).payload["text"] == ("Joana sorri" if onde else "Bia sorri")
