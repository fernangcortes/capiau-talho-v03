"""Trecho de roteiro na busca: leva o tipo do documento e não se passa por mídia."""
import json

import src.search.semantic as semantic
import src.services.rag as rag
from src.tools import handlers
from tests.test_ordem_analises import banco  # noqa: F401 (fixture)


class _Indice:
    doc_id = None

    def search(self, *_a, **_k):
        return [{"id": "x", "score": 0.6, "payload": {
            "project_id": 1, "doc_id": self.doc_id, "media_type": "doc", "filename": "roteiro.txt", "text": "A janela desce."}}]


def test_trecho_do_roteiro_nao_vira_video(banco, monkeypatch):  # noqa: F811
    with rag.get_db() as conn:
        conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'P')")
        _Indice.doc_id = conn.execute(
            "INSERT INTO production_doc (project_id, filename, content, doc_type) VALUES (1, 'roteiro.txt', 'A janela desce.', 'script')"
        ).lastrowid
        conn.commit()
    monkeypatch.setattr(semantic.SemanticSearch, "get_instance", classmethod(lambda cls: _Indice()))
    monkeypatch.setattr(rag.RAGService, "_mmr_rerank", staticmethod(lambda r, *_a, **_k: r))

    docs = [r for r in rag.RAGService.search_hybrid(1, "janela") if r["payload"]["media_type"] == "doc"]
    assert [d["payload"]["doc_type"] for d in docs] == ["script"]

    ctx = handlers.ToolExecutionContext(project_id=1)
    achado = [r for r in json.loads(handlers.handle_search_media({"query": "janela"}, ctx)) if r["media_type"] == "doc"]
    assert achado == [{"media_type": "doc", "doc_id": _Indice.doc_id, "filename": "roteiro.txt", "text": "A janela desce."}]
