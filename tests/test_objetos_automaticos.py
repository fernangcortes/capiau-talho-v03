"""Objeto que só a visão citou não se espalha para outros quadros nem sobra de análise antiga.

Caso real: "celular" visto num quadro entrava na descrição dos vizinhos (até 5 s), e a menção
continuava valendo depois da reanálise, num ponto do vídeo que já não tinha quadro.
"""
from pathlib import Path
from types import SimpleNamespace

import pytest

from src.db.repositories.entities import EntityRepository
from src.nlp import enrichment_engine as M
from tests.test_ordem_analises import _detector, _pipeline_falso, banco  # noqa: F401 (fixture)


def _mencao(conn, nome, tipo="object", ts=10.0, source="vision_auto", status="auto"):
    e = conn.execute("INSERT INTO entity (project_id, name, entity_type) VALUES (1, ?, ?)", (nome, tipo)).lastrowid
    conn.execute("INSERT INTO entity_mention (entity_id, project_id, video_id, timestamp, source, status) VALUES (?, 1, 7, ?, ?, ?)",
                 (e, ts, source, status))
    conn.commit()


def _nomes(conn, ts=12.0):
    return [e["name"] for e in EntityRepository.get_entities_for_media(conn, video_id=7, timestamp=ts)["entities"]]


def test_so_objeto_automatico_fica_fora_da_reescrita(banco):  # noqa: F811
    _mencao(banco, "celular")
    assert _nomes(banco) == []
    _mencao(banco, "Claquete", source="human_audit", status="confirmed")
    _mencao(banco, "Lanterna", status="confirmed")  # automático que uma pessoa confirmou
    _mencao(banco, "Fulana", tipo="person")
    assert sorted(_nomes(banco)) == ["Claquete", "Fulana", "Lanterna"]


@pytest.mark.parametrize("payload, volta", [
    ({"text": "Um homem segura um celular.", "raw_text": "Um homem sentado.", "enrich_key": "x", "entity_names": ["celular"]}, True),
    ({"text": "Um homem sentado.", "raw_text": "Um homem sentado."}, False),
])
def test_quadro_sem_entidade_volta_ao_texto_original(banco, monkeypatch, payload, volta):  # noqa: F811
    _mencao(banco, "celular")
    gravados = []
    busca = SimpleNamespace(
        get_video_vision_points=lambda p, v: [SimpleNamespace(id="p1", payload={"start_time": 12.0, **payload})],
        update_point_text=lambda pid, pay, texto: gravados.append((pay, texto)))
    monkeypatch.setattr("src.search.semantic.SemanticSearch.get_instance", lambda: busca)
    import src.db.connection as conexao
    monkeypatch.setattr(M, "get_db", conexao.get_db)
    monkeypatch.setattr(M, "_rewrite_with_fallback", lambda *a, **k: pytest.fail("não devia chamar a IA"))
    assert M.enrich_video_frames(1, 7) == (1 if volta else 0)
    if volta:
        pay, texto = gravados[0]
        assert texto == "Um homem sentado." and "enrich_key" not in pay and "entity_names" not in pay
    else:
        assert gravados == []


def test_reanalise_apaga_so_as_mencoes_automaticas_do_video(banco, monkeypatch, tmp_path):  # noqa: F811
    _mencao(banco, "celular", ts=3.3)  # análise antiga, em ponto que não tem mais quadro
    _mencao(banco, "Lanterna", ts=3.3, status="confirmed")
    _mencao(banco, "Claquete", ts=3.3, source="human_audit", status="confirmed")
    _detector(monkeypatch, [])
    P = _pipeline_falso(banco, monkeypatch, tmp_path, [])
    assert P.analyze_video_vision(7, Path("C:/nao/existe/take.mp4"), 20.0) is True
    restam = [r[0] for r in banco.execute("SELECT e.name FROM entity_mention m JOIN entity e ON e.id = m.entity_id ORDER BY 1")]
    assert restam == ["Claquete", "Lanterna"]
