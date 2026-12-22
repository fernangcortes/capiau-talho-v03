"""Modelos que saíram da OpenRouter viram o substituto na leitura, e o nível de raciocínio vai no pedido."""
from unittest.mock import MagicMock

import pytest

from src.config import CONFIG
from src.nlp import enrichment_engine as E
from src.nlp.llm_text import raciocinio
from src.services.settings_registry import get_registry_map
from src.services.settings_service import ResolvedSettings, SettingsService

MORTO = "google/gemini-2.5-flash"


def test_nenhuma_lista_nem_padrao_aponta_para_modelo_aposentado():
    listas = set(CONFIG.TEXT_MODELS) | set(CONFIG.VISION_MODELS) | set(CONFIG.AGENT_MODELS)
    padroes = {e["default"] for e in get_registry_map().values() if isinstance(e["default"], str)}
    assert not (listas | padroes) & set(CONFIG.MODELOS_APOSENTADOS)
    assert set(CONFIG.MODELOS_APOSENTADOS.values()) <= set(CONFIG.VISION_MODELS)


def test_valor_antigo_salvo_no_painel_vira_o_substituto(monkeypatch):
    salvo = {"llm.vision_model": MORTO, "llm.text_model_fallback": MORTO, "llm.text_model": MORTO}
    s = ResolvedSettings(salvo)
    assert s.get("llm.vision_model") == s.get("llm.text_model") == "google/gemini-3.1-flash-lite"
    assert s.get("llm.text_model_fallback") == CONFIG.TEXT_MODEL_FALLBACK
    monkeypatch.setattr(SettingsService, "_load_global", staticmethod(lambda: salvo))
    painel = SettingsService.get_resolved_with_origin()
    assert painel["llm.vision_model"]["value"] == "google/gemini-3.1-flash-lite"  # o que o painel mostra é o que roda


def test_reserva_vazia_continua_vazia():
    assert ResolvedSettings({"llm.text_model_fallback": ""}).get("llm.text_model_fallback") == ""


@pytest.mark.parametrize("modelo,nivel,esperado", [
    ("deepseek/deepseek-v4.1-flash", "none", {"reasoning": {"effort": "none"}}),
    ("google/gemini-3.5-flash-lite", "none", {"reasoning": {"effort": "low"}}),  # vários do Google recusam 'none'
    ("anthropic/claude-sonnet-5.5", "none", {"reasoning": {"effort": "low"}}),
    ("deepseek/deepseek-v4.1-flash", "padrao", {}),
    ("deepseek/deepseek-v4.1-flash", None, {}),
    ("openrouter/free", "none", {}),
    ("meta-llama/llama-3.3-70b-instruct", "low", {}),
])
def test_raciocinio(modelo, nivel, esperado):
    assert raciocinio(modelo, nivel) == esperado


def test_reescrita_manda_o_nivel_e_a_reserva_e_viva(monkeypatch):
    valores = {k: e["default"] for k, e in get_registry_map().items()}
    valores.update({"api.openrouter_key": "chave_teste", "enrichment.max_retries": 1, "llm.text_model": "deepseek/deepseek-v4.1-flash"})
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: ResolvedSettings(valores)))
    monkeypatch.setattr(E, "get_enrichment_rewrite_prompt", lambda *a, **k: "prompt")
    pedidos = []

    def post(url, headers, json, timeout):
        pedidos.append(json)
        r = MagicMock(status_code=200)
        cheio = json["model"] == CONFIG.TEXT_MODEL_FALLBACK
        r.json.return_value = {"choices": [{"message": {"content": '{"descricao": "Bee costura"}' if cheio else ""}}]}
        return r
    monkeypatch.setattr(E.requests, "post", post)
    assert E.rewrite_description_llm("Uma mulher costura", [{"name": "Bee", "entity_type": "person"}]) == "Bee costura"
    assert [(p["model"], p["reasoning"]["effort"]) for p in pedidos] == [
        ("deepseek/deepseek-v4.1-flash", "none"), (CONFIG.TEXT_MODEL_FALLBACK, "low")]
