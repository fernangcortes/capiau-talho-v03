"""Rota direta da DeepSeek, com volta à OpenRouter, sem rede."""
from datetime import datetime, timezone

import pytest

from src.services import deepseek_direto as D
from src.services import gemini_direto as G
from src.services.settings_registry import get_registry_map
from src.services.settings_service import ResolvedSettings


class Resp:
    def __init__(self, status=200, corpo=None, texto=""):
        self.status_code, self._c, self.text = status, corpo or {}, texto

    def json(self):
        return self._c


def ajustes(**extra):
    v = {k: e["default"] for k, e in get_registry_map().items()}
    v.update({"api.openrouter_key": "or_teste", "api.deepseek_key": "ds_teste", "llm.deepseek_route": "direta"})
    v.update(extra)
    return ResolvedSettings(v)


@pytest.fixture
def rede(monkeypatch):
    monkeypatch.setattr(D, "_pausa_ate", 0.0)
    pedidos = []

    def montar(deepseek):
        def post(url, headers=None, json=None, timeout=None):
            pedidos.append((url, headers, json))
            return deepseek if url == D.DEEPSEEK_CHAT_URL else Resp(corpo={"choices": [{"message": {"content": "or"}}]})
        monkeypatch.setattr(D.requests, "post", post)
        return pedidos
    return montar


P = {"model": "deepseek/deepseek-v4.1-flash", "messages": [], "usage": {"include": True}, "reasoning": {"effort": "none"}}
OK = {"choices": [{"message": {"content": "ds"}}], "usage": {"prompt_tokens": 1000, "prompt_cache_hit_tokens": 400, "completion_tokens": 100}}


def test_vai_direto_e_traduz_o_pedido(rede):
    pedidos = rede(Resp(corpo=OK))
    r = G.post_chat(ajustes(), P, 5)
    (url, cab, corpo), = pedidos
    assert url == D.DEEPSEEK_CHAT_URL and cab["Authorization"] == "Bearer ds_teste"
    assert corpo["model"] == "deepseek-flash" and corpo["thinking"] == {"type": "disabled"}
    assert "reasoning" not in corpo and "usage" not in corpo
    assert r.status_code == 200 and r.json()["usage"]["rota"] == "deepseek" and r.json()["usage"]["cost"] > 0


@pytest.mark.parametrize("extra, modelo", [
    ({"llm.deepseek_route": "openrouter"}, P["model"]), ({"api.deepseek_key": ""}, P["model"]), ({}, "openai/gpt-6-luna")])
def test_segue_pela_openrouter(rede, monkeypatch, extra, modelo):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    pedidos = rede(Resp(corpo=OK))
    G.post_chat(ajustes(**extra), {**P, "model": modelo}, 5)
    assert [p[0] for p in pedidos] == [G.OPENROUTER_URL] and pedidos[0][2]["model"] == modelo


@pytest.mark.parametrize("resposta, pausa", [
    (Resp(402, texto="sem saldo ds_teste"), True), (Resp(500, texto="erro"), False),
    (Resp(corpo={"choices": [{"message": {"content": "   "}}]}), False)])
def test_falha_volta_a_openrouter_sem_mostrar_a_chave(rede, capsys, resposta, pausa):
    pedidos = rede(resposta)
    assert G.post_chat(ajustes(), P, 5).json()["choices"][0]["message"]["content"] == "or"
    assert [p[0] for p in pedidos] == [D.DEEPSEEK_CHAT_URL, G.OPENROUTER_URL]
    assert "ds_teste" not in capsys.readouterr().out
    assert (D.rota_direta(ajustes(), P["model"]) is None) is pausa


@pytest.mark.parametrize("quando, pico", [
    (datetime(2026, 12, 22, 2, tzinfo=timezone.utc), True), (datetime(2026, 12, 22, 5, tzinfo=timezone.utc), False),
    (datetime(2026, 12, 26, 2, tzinfo=timezone.utc), False)])
def test_custo_dobra_no_pico(quando, pico):
    normal = (400 * 0.003 + 600 * 0.15 + 100 * 0.60) / 1e6
    assert D.custo_usd("deepseek-flash", OK["usage"], quando) == pytest.approx(normal * (2 if pico else 1))


def test_so_com_a_chave_da_deepseek_ja_ha_rota(rede, monkeypatch):
    monkeypatch.setattr(D, "_pausa_ate", 0.0)
    assert D.rota_direta(ajustes(), P["model"]) == "ds_teste" and G.tem_rota(ajustes(**{"api.openrouter_key": "your_openrouter_api_key_here"}), P["model"])
