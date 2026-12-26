"""Defeito 20 (25/12/2026): corrigir a fala marca o resumo como desatualizado.

Só marca: nunca refaz a análise sozinho. Correção que não muda o texto não marca nada, e o
motivo da fala não se confunde com o da troca de categoria. Banco SQLite em memória.
"""
import sqlite3

import pytest

from src.api.routes import narrative
from src.api.routes.media import update_video_category
from src.api.schemas import CategoryUpdate, EditDialoguePayload
from src.db.repositories.narrative import NarrativeRepository
from src.db.schema import SCHEMA_SQL
from src.services import marca_desatualizada as marca
from src.services.settings_registry import SETTINGS_REGISTRY
from src.services.settings_service import ResolvedSettings, SettingsService


class IndiceFalso:
    chamadas = []

    @classmethod
    def get_instance(cls):
        return cls()

    def index_transcript_chunks(self, project_id, video_id, palavras, v_type):
        IndiceFalso.chamadas.append((video_id, len(palavras)))


@pytest.fixture
def banco(monkeypatch):
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.executescript(SCHEMA_SQL)
    conn.execute("INSERT INTO project (id, name) VALUES (1, 'teste')")
    conn.execute("""INSERT INTO video (id, project_id, filename, filepath, hash, duration, category, video_type, status,
                                       summary, esforco_analisado)
                    VALUES (7, 1, 'dep.mp4', 'C:/nao/existe/dep.mp4', 'h7', 20.0, 'depoimento', 'interview', 'analyzed',
                            'Fala sobre o Wambier e a luz.', 'completo')""")
    conn.execute("""INSERT INTO video (id, project_id, filename, filepath, hash, duration, category, video_type, status)
                    VALUES (8, 1, 'novo.mp4', 'C:/nao/existe/novo.mp4', 'h8', 20.0, 'depoimento', 'interview', 'transcribed')""")
    for vid in (7, 8):
        NarrativeRepository.save_transcript_words(conn, vid, [
            {"word": "O", "start_time": 1.0, "end_time": 1.2, "speaker_id": "Ana", "confidence": 0.9},
            {"word": "Zambier", "start_time": 1.2, "end_time": 1.8, "speaker_id": "Ana", "confidence": 0.9},
            {"word": "chegou.", "start_time": 1.8, "end_time": 2.4, "speaker_id": "Ana", "confidence": 0.9},
        ])
    conn.commit()
    IndiceFalso.chamadas = []
    monkeypatch.setattr(narrative, "SemanticSearch", IndiceFalso)
    return conn


def _editar(banco, texto, video_id=7, falante="Ana"):
    return narrative.edit_dialogue(
        video_id, EditDialoguePayload(start_time=1.0, end_time=2.4, new_text=texto, speaker_id=falante), banco)


def _marca(banco, video_id=7):
    return banco.execute("SELECT analise_desatualizada FROM video WHERE id = ?", (video_id,)).fetchone()[0]


def test_corrigir_o_texto_marca_o_resumo_e_a_resposta_diz_isso(banco):
    r = _editar(banco, "O Wambier chegou.")
    assert marca.tem_motivo_da_fala(_marca(banco))
    assert r["analise_desatualizada"] == _marca(banco)
    assert "resumo" in r["message"].lower() and "desatualizad" in r["message"].lower()
    assert r["reanalise"] == {"metodo": "POST", "rota": "/api/video/7/analyze-vision"}


def test_nunca_refaz_a_analise_sozinho(banco, monkeypatch):
    def proibido(*a, **k):
        raise AssertionError("não pode rodar visão/resumo sozinho")
    from src.services.pipeline import PipelineService
    monkeypatch.setattr(PipelineService, "run_vision_analysis", proibido, raising=False)
    _editar(banco, "O Wambier chegou.")
    resumo, esforco = banco.execute("SELECT summary, esforco_analisado FROM video WHERE id = 7").fetchone()
    assert resumo == "Fala sobre o Wambier e a luz." and esforco == "completo"


@pytest.mark.parametrize("texto", ["O Zambier chegou.", "o zambier chegou", "O  Zambier, chegou!"])
def test_correcao_que_nao_muda_o_texto_nao_marca_nada(banco, texto):
    r = _editar(banco, texto)
    assert _marca(banco) is None
    assert "analise_desatualizada" not in r or r["analise_desatualizada"] is None
    assert "reanalise" not in r and "desatualizad" not in r["message"].lower()


def test_so_trocar_o_falante_nao_marca(banco):
    _editar(banco, "O Zambier chegou.", falante="Ana")
    assert _marca(banco) is None


def test_video_sem_resumo_nao_tem_o_que_desatualizar(banco):
    r = _editar(banco, "O Wambier chegou.", video_id=8)
    assert _marca(banco, 8) is None and "reanalise" not in r


def test_corrigir_duas_vezes_nao_repete_o_motivo(banco):
    _editar(banco, "O Wambier chegou.")
    primeira = _marca(banco)
    _editar(banco, "O Wambier chegou ontem.")
    assert _marca(banco) == primeira and primeira.count("fala corrigida") == 1


def test_o_motivo_da_fala_nao_se_confunde_com_o_da_categoria(banco, monkeypatch):
    banco.execute("UPDATE video SET analise_desatualizada = 'categoria cena -> depoimento: analisado com esforço ''triagem'', agora pede ''completo''' WHERE id = 7")
    banco.commit()
    _editar(banco, "O Wambier chegou.")
    atual = _marca(banco)
    assert atual.startswith("categoria cena") and atual.endswith(marca.MOTIVO_FALA_CORRIGIDA) and " | " in atual

    # Corrigir a categoria depois recalcula só a parte da categoria; a da fala continua
    valores = {e["key"]: e["default"] for e in SETTINGS_REGISTRY}
    monkeypatch.setattr(SettingsService, "get_settings", lambda project_id=None: ResolvedSettings(valores))
    monkeypatch.setattr("src.search.image_semantic.ImageSearch", type("X", (), {"get_instance": staticmethod(lambda: (_ for _ in ()).throw(RuntimeError("sem clip")))}))
    update_video_category(7, CategoryUpdate(category="depoimento"), conn=banco)
    assert _marca(banco) == marca.MOTIVO_FALA_CORRIGIDA


def test_correcao_de_categoria_sem_marca_de_fala_continua_como_antes(banco, monkeypatch):
    valores = {e["key"]: e["default"] for e in SETTINGS_REGISTRY}
    monkeypatch.setattr(SettingsService, "get_settings", lambda project_id=None: ResolvedSettings(valores))
    monkeypatch.setattr("src.search.image_semantic.ImageSearch", type("X", (), {"get_instance": staticmethod(lambda: (_ for _ in ()).throw(RuntimeError("sem clip")))}))
    r = update_video_category(7, CategoryUpdate(category="depoimento"), conn=banco)
    assert r["analise_desatualizada"] is None and _marca(banco) is None


def test_assinatura_ignora_caixa_acento_pontuacao():
    a = marca.assinatura_do_texto([{"word": "Ação,"}, {"word": "AGORA!"}])
    b = marca.assinatura_do_texto([{"word": "acao"}, {"word": "agora"}])
    assert a == b == "acao agora"
