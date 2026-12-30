"""Testes do backend do Leitor de Documentos (Bloco 5J).

Cobre:
- Offsets exatos (para_idx, part_idx, char_start, char_end) em index_production_doc,
  incluindo parágrafos curtos pulados e parágrafo longo fatiado em múltiplas partes;
- Deduplicação e other_occurrences de media_type='doc' em RAGService.search_hybrid
  (tanto indexação nova com para_idx quanto fallback legado sem para_idx);
- Rota GET /api/docs/{doc_id} (conteúdo completo, cenas ancoradas e 404);
- CLI scripts/reindexar_docs.py (--dry-run).
"""
import uuid
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from qdrant_client import QdrantClient

import src.search.semantic as semantic
import src.services.rag as rag
from src.api.routes.projects import router as projects_router
from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.projects import ProjectRepository
from src.db.repositories.scenes import SceneRepository
from src.db.schema import init_db
from src.search.semantic import SemanticSearch


class _FakeTokenizer:
    """Tokenizer determinístico leve (1 palavra = 1 token) para testar fatiamento sem carregar modelo."""

    def __call__(self, text, truncation=False):
        return {"input_ids": text.split()}


class _FakeEncoder:
    def __init__(self, max_seq_length: int = 24):
        self.max_seq_length = max_seq_length
        self.tokenizer = _FakeTokenizer()

    def encode(self, texts, show_progress_bar=False):
        if isinstance(texts, str):
            return np.zeros(384, dtype=np.float32)
        return np.zeros((len(texts), 384), dtype=np.float32)


@pytest.fixture
def banco(tmp_path, monkeypatch):
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "test_5j.db")
    init_db(CONFIG.DB_PATH)
    with get_db() as conn:
        yield conn


@pytest.fixture
def busca_memoria():
    b = SemanticSearch.__new__(SemanticSearch)
    b.collection_name = "teste_5j"
    b.encoder = _FakeEncoder(max_seq_length=24)
    b.client = QdrantClient(":memory:")
    b.is_available = True
    b.error_message = None
    b._init_collection()
    return b


# ── 1. Offsets exatos em index_production_doc ────────────────────────────────

def test_index_production_doc_offsets_exatos_e_fatiamento(busca_memoria):
    long_line = (
        "Na oficina iluminada o diretor conversa com a equipe sobre a câmera principal. "
        "Depois o técnico ajusta o tripé pesado no canto esquerdo do estúdio central. "
        "Por fim o iluminador liga os refletores quentes para iniciar a gravação noturna."
    )
    content = (
        "  Primeiro parágrafo completo com mais de dez caracteres.  \n\n"
        "curto\n\n\n"
        f"{long_line}\n\n"
        "Último   parágrafo   com   espaços   duplos   que   também   entra."
    )

    count = busca_memoria.index_production_doc(2, 3, "ROTEIRO.txt", content)
    pontos, _ = busca_memoria.client.scroll(busca_memoria.collection_name, limit=100, with_payload=True)
    assert count == len(pontos)
    assert len(pontos) >= 4  # para 0 + >=2 partes do para 2 + para 3

    by_key = {(p.payload["para_idx"], p.payload["part_idx"]): p for p in pontos}

    # Parágrafo 0 (com espaços ao redor)
    p0 = by_key[(0, 0)]
    assert p0.id == str(uuid.uuid5(uuid.NAMESPACE_DNS, "proj_2_doc_3_para_0"))
    assert content[p0.payload["char_start"]:p0.payload["char_end"]] == p0.payload["text"]
    assert p0.payload["text"] == "Primeiro parágrafo completo com mais de dez caracteres."

    # Parágrafo 1 ('curto', len < 10) foi pulado, mas para_idx do próximo continua sendo 2
    assert (1, 0) not in by_key
    partes_p2 = sorted([p for p in pontos if p.payload["para_idx"] == 2], key=lambda x: x.payload["part_idx"])
    assert len(partes_p2) >= 2
    for n, p in enumerate(partes_p2):
        expected_key = f"proj_2_doc_3_para_2" + (f"_{n}" if n else "")
        assert p.id == str(uuid.uuid5(uuid.NAMESPACE_DNS, expected_key))
        assert p.payload["part_idx"] == n
        assert content[p.payload["char_start"]:p.payload["char_end"]] == p.payload["text"]
        if n > 0:
            assert p.payload["char_start"] >= partes_p2[n - 1].payload["char_end"]

    # Parágrafo 3 (com espaços duplos)
    p3 = by_key[(3, 0)]
    assert p3.id == str(uuid.uuid5(uuid.NAMESPACE_DNS, "proj_2_doc_3_para_3"))
    assert content[p3.payload["char_start"]:p3.payload["char_end"]] == p3.payload["text"]


def test_index_production_doc_fatiamento_com_espacos_duplos(busca_memoria):
    # Linha única longa com espaços múltiplos internos (força fatiamento por palavras)
    long_spaced = "  ".join(f"palavra{i}" for i in range(40))
    content = f"Cabeçalho inicial suficiente.\n\n{long_spaced}"
    busca_memoria.index_production_doc(2, 9, "ESPACOS.txt", content)
    pontos, _ = busca_memoria.client.scroll(busca_memoria.collection_name, limit=100, with_payload=True)
    partes_p1 = sorted([p for p in pontos if p.payload["para_idx"] == 1], key=lambda x: x.payload["part_idx"])
    assert len(partes_p1) >= 2
    for n, p in enumerate(partes_p1):
        fatia = content[p.payload["char_start"]:p.payload["char_end"]]
        assert fatia.split() == p.payload["text"].split()
        if n > 0:
            assert p.payload["char_start"] >= partes_p1[n - 1].payload["char_end"]


# ── 2. RAGService.search_hybrid com múltiplos trechos do mesmo documento ─────

def test_search_hybrid_mantem_multiplos_trechos_em_other_occurrences(banco, monkeypatch):
    doc_id = ProjectRepository.add_document(banco, 1, "ROTEIRO.txt", None, "Texto base", doc_type="script")
    banco.commit()

    hits = [
        {
            "id": "p1",
            "score": 0.85,
            "payload": {
                "project_id": 1,
                "doc_id": doc_id,
                "media_type": "doc",
                "filename": "ROTEIRO.txt",
                "text": "Trecho principal na cozinha.",
                "para_idx": 4,
                "part_idx": 0,
                "char_start": 100,
                "char_end": 128,
            },
        },
        # Duplicata exata do mesmo (para_idx, part_idx) deve ser ignorada
        {
            "id": "p1_dup",
            "score": 0.80,
            "payload": {
                "project_id": 1,
                "doc_id": doc_id,
                "media_type": "doc",
                "filename": "ROTEIRO.txt",
                "text": "Trecho principal na cozinha.",
                "para_idx": 4,
                "part_idx": 0,
                "char_start": 100,
                "char_end": 128,
            },
        },
        {
            "id": "p2",
            "score": 0.72,
            "payload": {
                "project_id": 1,
                "doc_id": doc_id,
                "media_type": "doc",
                "filename": "ROTEIRO.txt",
                "text": "Outro trecho na cozinha mais adiante.",
                "para_idx": 18,
                "part_idx": 0,
                "char_start": 2100,
                "char_end": 2137,
            },
        },
        {
            "id": "p3",
            "score": 0.65,
            "payload": {
                "project_id": 1,
                "doc_id": doc_id,
                "media_type": "doc",
                "filename": "ROTEIRO.txt",
                "text": "Segunda parte do parágrafo 18.",
                "para_idx": 18,
                "part_idx": 1,
                "char_start": 2138,
                "char_end": 2168,
            },
        },
    ]

    class _MockSearch:
        def search(self, *_a, **_k):
            return hits

    monkeypatch.setattr(semantic.SemanticSearch, "get_instance", classmethod(lambda cls: _MockSearch()))
    monkeypatch.setattr(rag.RAGService, "_mmr_rerank", staticmethod(lambda r, *_a, **_k: r))

    res = rag.RAGService.search_hybrid(1, "cozinha", media_type="doc")
    assert len(res) == 1
    main = res[0]
    assert main["id"] == f"doc_{doc_id}_p4_0_0"
    assert main["payload"]["doc_type"] == "script"
    assert main["payload"]["char_start"] == 100
    assert main["payload"]["char_end"] == 128

    others = main["other_occurrences"]
    assert len(others) == 2
    assert others[0] == {
        "id": f"doc_{doc_id}_p18_0_sub_0",
        "score": 0.72,
        "start_time": 0.0,
        "end_time": 0.0,
        "text": "Outro trecho na cozinha mais adiante.",
        "doc_id": doc_id,
        "filename": "ROTEIRO.txt",
        "doc_type": "script",
        "para_idx": 18,
        "part_idx": 0,
        "char_start": 2100,
        "char_end": 2137,
    }
    assert others[1]["id"] == f"doc_{doc_id}_p18_1_sub_1"
    assert others[1]["part_idx"] == 1
    assert others[1]["doc_type"] == "script"


def test_search_hybrid_fallback_legado_sem_para_idx(banco, monkeypatch):
    doc_id = ProjectRepository.add_document(banco, 1, "LEGADO.txt", None, "Texto legado", doc_type="notes")
    banco.commit()

    hits = [
        {
            "id": "old1",
            "score": 0.75,
            "payload": {
                "project_id": 1,
                "doc_id": doc_id,
                "media_type": "doc",
                "filename": "LEGADO.txt",
                "text": "Primeiro trecho legado sem para_idx.",
            },
        },
        {
            "id": "old2",
            "score": 0.61,
            "payload": {
                "project_id": 1,
                "doc_id": doc_id,
                "media_type": "doc",
                "filename": "LEGADO.txt",
                "text": "Segundo trecho legado diferente sem para_idx.",
            },
        },
    ]

    class _MockSearch:
        def search(self, *_a, **_k):
            return hits

    monkeypatch.setattr(semantic.SemanticSearch, "get_instance", classmethod(lambda cls: _MockSearch()))
    monkeypatch.setattr(rag.RAGService, "_mmr_rerank", staticmethod(lambda r, *_a, **_k: r))

    res = rag.RAGService.search_hybrid(1, "legado", media_type="doc")
    assert len(res) == 1
    main = res[0]
    assert main["id"] == f"doc_{doc_id}_p0_0_0"
    assert main["payload"]["doc_type"] == "notes"
    assert len(main["other_occurrences"]) == 1
    occ = main["other_occurrences"][0]
    assert occ["id"] == f"doc_{doc_id}_p0_0_sub_0"
    assert occ["doc_type"] == "notes"
    assert occ["para_idx"] is None
    assert occ["char_start"] is None


# ── 3. Rota GET /api/docs/{doc_id} ───────────────────────────────────────────

def test_get_document_com_cenas_ancoradas_e_404(banco):
    content = (
        "TÍTULO DO FILME\n\n"
        "INT. CASA - DIA\n"
        "Ana entra na sala segurando um envelope.\n\n"
        "EXT. RUA - NOITE\n"
        "Chove forte na avenida vazia.\n\n"
        "INT. OFICINA - DIA\n"
        "O técnico conserta a câmera antiga.\n"
    )
    doc_id = ProjectRepository.add_document(
        banco, 1, "ROTEIRO.txt", None, content, doc_type="script",
        content_hash=ProjectRepository.hash_doc_content(content),
    )
    SceneRepository.replace_scenes_for_doc(
        banco, 1, doc_id,
        [
            {"number": 1, "heading": "INT. CASA - DIA", "synopsis": "Ana chega.", "location": "CASA"},
            {"number": 2, "heading": "EXT. RUA - NOITE", "synopsis": "Chuva na rua.", "location": "RUA"},
            {"number": 3, "heading": "INT. OFICINA - DIA", "synopsis": "Conserto.", "location": "OFICINA"},
            {"number": 4, "heading": "CENA INEXISTENTE NO TEXTO", "synopsis": "Sem match.", "location": None},
        ],
    )
    banco.commit()

    app = FastAPI()
    app.include_router(projects_router)
    client = TestClient(app)

    r = client.get(f"/api/docs/{doc_id}")
    assert r.status_code == 200
    data = r.json()
    assert data["id"] == doc_id
    assert data["project_id"] == 1
    assert data["filename"] == "ROTEIRO.txt"
    assert data["doc_type"] == "script"
    assert data["content"] == content
    assert data["content_hash"] == ProjectRepository.hash_doc_content(content)
    assert "created_at" in data

    scenes = data["scenes"]
    assert [s["number"] for s in scenes] == [1, 2, 3, 4]
    for s in scenes[:3]:
        assert s["char_start"] is not None and s["char_end"] is not None
        assert content[s["char_start"]:s["char_end"]] == s["heading"]
    assert scenes[3]["char_start"] is None
    assert scenes[3]["char_end"] is None

    # 404 para documento inexistente
    r404 = client.get("/api/docs/999999")
    assert r404.status_code == 404


def test_get_document_fallback_case_insensitive(banco):
    content = "Introdução do projeto.\n\nBloco de Entrevista com o Diretor\nPerguntas sobre fotografia."
    doc_id = ProjectRepository.add_document(banco, 1, "PAUTA.txt", None, content, doc_type="outline")
    SceneRepository.replace_scenes_for_doc(
        banco, 1, doc_id,
        [{"number": 1, "heading": "bloco de entrevista com o diretor", "synopsis": "Entrevista.", "location": "Estúdio"}],
    )
    banco.commit()

    app = FastAPI()
    app.include_router(projects_router)
    client = TestClient(app)

    r = client.get(f"/api/docs/{doc_id}")
    assert r.status_code == 200
    scene = r.json()["scenes"][0]
    assert scene["char_start"] is not None
    assert content[scene["char_start"]:scene["char_end"]].lower() == "bloco de entrevista com o diretor"


# ── 4. CLI scripts/reindexar_docs.py (--dry-run) ─────────────────────────────

def test_reindexar_docs_dry_run(banco, capsys):
    from scripts import reindexar_docs

    d1 = ProjectRepository.add_document(banco, 1, "A.txt", None, "Conteúdo do documento A.", doc_type="script")
    ProjectRepository.add_document(banco, 1, "B.txt", None, "Conteúdo do documento B.", doc_type="outline")
    banco.commit()

    rc = reindexar_docs.main(["--project", "1", "--ids", str(d1), "--dry-run"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "1 documentos com texto" in out
    assert "A.txt" in out
    assert "B.txt" not in out
    assert "--dry-run" in out
