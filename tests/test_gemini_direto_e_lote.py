"""Rota direta do Gemini (com volta à OpenRouter) e o lote de fotos, sem rede."""
import contextlib
import json
import sqlite3
from pathlib import Path

import pytest

from src.config import CONFIG
from src.services import gemini_direto as G
from src.services import lote_fotos as L
from src.services.settings_registry import get_registry_map
from src.services.settings_service import ResolvedSettings, SettingsService


class Resp:
    def __init__(self, status=200, corpo=None, headers=None, bruto=None):
        self.status_code, self._c, self.headers = status, corpo or {}, headers or {}
        self.content = bruto if bruto is not None else json.dumps(self._c).encode()
        self.text = self.content.decode()

    def json(self):
        return self._c


def ajustes(**extra):
    v = {k: e["default"] for k, e in get_registry_map().items()}
    v.update({"api.openrouter_key": "or_teste", "api.gemini_key": "g_teste"})
    v.update(extra)
    return ResolvedSettings(v)


@pytest.fixture(autouse=True)
def sem_pausa(monkeypatch):
    monkeypatch.setattr(G, "_pausa_ate", 0.0)


@pytest.fixture
def rede(monkeypatch):
    pedidos = []

    def montar(google):
        def post(url, headers=None, json=None, timeout=None):
            pedidos.append((url, headers, json))
            return google if url == G.GOOGLE_CHAT_URL else Resp(corpo={"choices": [{"message": {"content": "or"}}]})
        monkeypatch.setattr(G.requests, "post", post)
        return pedidos
    return montar


P = {"model": "google/gemini-3.1-flash-lite", "messages": [], "max_tokens": 10, "usage": {"include": True}, "reasoning": {"effort": "low"}}


def test_vai_direto_traduz_o_pedido_e_calcula_o_custo(rede):
    pedidos = rede(Resp(corpo={"choices": [{"message": {"content": "g"}}],
                               "usage": {"prompt_tokens": 1_000_000, "completion_tokens": 100_000, "total_tokens": 1_200_000}}))
    r = G.post_chat(ajustes(), P, 5)
    url, headers, corpo = pedidos[0]
    assert url == G.GOOGLE_CHAT_URL and headers["Authorization"] == "Bearer g_teste"
    assert corpo["model"] == "gemini-3.1-flash-lite" and corpo["reasoning_effort"] == "low"
    assert "usage" not in corpo and "reasoning" not in corpo
    assert r.json()["usage"]["cost"] == pytest.approx(0.25 + 0.2 * 1.50)  # o que pensou conta como saída
    assert len(pedidos) == 1


@pytest.mark.parametrize("extra,modelo", [
    ({"llm.gemini_route": "openrouter"}, "google/gemini-3.1-flash-lite"),
    ({"api.gemini_key": ""}, "google/gemini-3.1-flash-lite"),
    ({}, "deepseek/deepseek-v4.1-flash"),
])
def test_segue_pela_openrouter(rede, extra, modelo):
    pedidos = rede(Resp())
    G.post_chat(ajustes(**extra), {**P, "model": modelo}, 5)
    assert [p[0] for p in pedidos] == [G.OPENROUTER_URL]
    assert pedidos[0][2]["model"] == modelo and pedidos[0][2]["usage"] == {"include": True}


@pytest.mark.parametrize("status,texto", [
    (429, "cota da g_teste"), (400, "API key not valid. Please pass a valid API key."), (400, "Please pass a valid API key")])
def test_cota_ou_chave_recusada_volta_a_openrouter_e_pausa_a_rota(rede, capsys, status, texto):
    pedidos = rede(Resp(status, {"error": texto}))
    s = ajustes()
    assert G.post_chat(s, P, 5).json()["choices"][0]["message"]["content"] == "or"
    G.post_chat(s, P, 5)
    assert [p[0] for p in pedidos] == [G.GOOGLE_CHAT_URL, G.OPENROUTER_URL, G.OPENROUTER_URL]
    assert "g_teste" not in capsys.readouterr().out


def test_erro_passageiro_nao_pausa(rede):
    pedidos = rede(Resp(503, {"error": "sobrecarga"}))
    s = ajustes()
    G.post_chat(s, P, 5); G.post_chat(s, P, 5)
    assert [p[0] for p in pedidos].count(G.GOOGLE_CHAT_URL) == 2


def test_so_com_a_chave_do_google_ja_ha_rota():
    s = ajustes(**{"api.openrouter_key": ""})
    if not CONFIG.OPENROUTER_API_KEY:
        assert not G.tem_rota(s, "deepseek/deepseek-v4.1-flash")
    assert G.tem_rota(s, "google/gemini-3.1-flash-lite")


# ── lote ─────────────────────────────────────────────────────────────────────

@pytest.fixture
def cenario(monkeypatch, tmp_path):
    from src.services import burst_service as B
    from src.services import pipeline as M
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE photo (id INTEGER, project_id INTEGER, filepath TEXT, status TEXT, recorded_at TIMESTAMP)")
    for i in (1, 2, 3, 4):
        f = tmp_path / f"{i}.jpg"
        f.write_bytes(b"\xff\xd8" + bytes([i]))
        conn.execute("INSERT INTO photo VALUES (?, 7, ?, 'ingested', NULL)", (i, str(f)))

    @contextlib.contextmanager
    def db():
        yield conn
    monkeypatch.setattr(L, "get_db", db)
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "banco.db", raising=False)
    s = ajustes()
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: s))
    # fotos 1 e 2 são uma rajada; 3 e 4 sozinhas
    monkeypatch.setattr(B, "group_photo_bursts", lambda pid, fotos: [
        B.BurstGroup(fotos[0], [fotos[1]]), B.BurstGroup(fotos[2]), B.BurstGroup(fotos[3])])
    gravadas, replicadas = {}, []
    monkeypatch.setattr(M.PipelineService, "preparar_foto", staticmethod(
        lambda i, p: {"target_path": Path(p), "ext": "jpg", "prompt": f"prompt {i}", "known_entities": []}))
    monkeypatch.setattr(M.PipelineService, "analyze_photo_vision", staticmethod(
        lambda i, p, analise=None: gravadas.__setitem__(i, analise) or True))
    monkeypatch.setattr(B, "replicate_to_members", lambda pid, g: replicadas.append((g.leader["id"], [m["id"] for m in g.members])))
    g = {"estado": "BATCH_STATE_RUNNING", "jsonl": None, "apagados": [], "saida": []}

    def request(metodo, url, headers=None, **kw):
        assert headers["x-goog-api-key"] == "g_teste" and "g_teste" not in url
        if url.endswith("/upload/v1beta/files"):
            return Resp(headers={"x-goog-upload-url": "https://envio"})
        if url == "https://envio":
            g["jsonl"] = [json.loads(l) for l in kw["data"].read().decode().splitlines()]
            return Resp(corpo={"file": {"name": "files/entrada"}})
        if url.endswith(":batchGenerateContent"):
            assert kw["json"]["batch"]["inputConfig"] == {"fileName": "files/entrada"}
            return Resp(corpo={"name": "batches/abc"})
        if metodo == "DELETE":
            g["apagados"].append(url.split("/v1beta/")[1])
            return Resp()
        if url.endswith("/batches/abc"):
            return Resp(corpo={"metadata": {"state": g["estado"]}, "response": {"responsesFile": "files/saida"}})
        if ":download" in url:
            return Resp(bruto="\n".join(json.dumps(x, ensure_ascii=False) for x in g["saida"]).encode())
        if url.endswith(":cancel"):
            return Resp()
        raise AssertionError(url)
    monkeypatch.setattr(L.requests, "request", request)
    g.update(gravadas=gravadas, replicadas=replicadas, pasta=tmp_path / "lotes_gemini")
    return g


def linha(i, texto):
    return {"key": f"foto-{i}", "response": {"candidates": [{"content": {"parts": [{"text": texto}]}}],
                                             "usageMetadata": {"promptTokenCount": 1000, "totalTokenCount": 1200}}}


def test_envia_um_pedido_por_rajada_e_so_aplica_quando_pronto(cenario):
    lote = L.enviar(7)
    assert [x["key"] for x in cenario["jsonl"]] == ["foto-1", "foto-3", "foto-4"]
    assert cenario["jsonl"][0]["request"]["contents"][0]["parts"][1]["inlineData"]["mimeType"] == "image/jpeg"
    assert not list(cenario["pasta"].glob("*.jsonl"))  # as imagens não sobram no disco
    with pytest.raises(L.LoteIndisponivel, match="em andamento"):
        L.enviar(7)
    with pytest.raises(L.LoteIndisponivel, match="ainda não terminou"):
        L.aplicar(lote["id"])
    assert cenario["gravadas"] == {}

    cenario["estado"] = "BATCH_STATE_SUCCEEDED"
    cenario["saida"] = [linha(4, '{"descricao": "quatro"}'), linha(1, '```json\n{"descricao": "um"}\n```'), linha(3, "não é json")]
    fim = L.aplicar(lote["id"])
    assert cenario["gravadas"] == {1: {"descricao": "um"}, 4: {"descricao": "quatro"}}
    assert cenario["replicadas"] == [(1, [2])]
    assert fim["estado"] == "aplicado" and list(fim["falhas"]) == ["foto-3"]
    assert fim["custo_usd"] == pytest.approx(3 * (1000 * 0.25 + 200 * 1.5) / 1e6 / 2)
    assert set(cenario["apagados"]) == {"files/entrada", "batches/abc"}
    with pytest.raises(L.LoteIndisponivel, match="encerrado"):
        L.aplicar(lote["id"])


def test_aplicar_retoma_sem_regravar(cenario):
    lote = L.enviar(7)
    lote["aplicados"], lote["estado"] = ["foto-1"], "aplicando"  # caiu depois da primeira foto
    L._salvar(lote)
    cenario["estado"] = "BATCH_STATE_SUCCEEDED"
    cenario["saida"] = [linha(i, '{"descricao": "x"}') for i in (1, 3)]
    fim = L.aplicar(lote["id"])
    assert set(cenario["gravadas"]) == {3}
    assert fim["falhas"] == {"foto-4": "o Google não devolveu resposta"}


def test_lote_que_falhou_no_google_libera_novo_envio(cenario):
    lote = L.enviar(7)
    cenario["estado"] = "BATCH_STATE_EXPIRED"
    L.consultar(lote)
    assert L.listar(7)[0]["estado"] == "expirou" and L.aberto(7) is None


def test_descartar_nao_toca_nas_fotos(cenario):
    lote = L.enviar(7)
    assert L.descartar(lote["id"])["estado"] == "descartado"
    assert cenario["gravadas"] == {} and L.aberto(7) is None


def test_identificador_de_lote_nao_vira_caminho(cenario):
    with pytest.raises(L.LoteIndisponivel, match="inválido"):
        L.aplicar("../../banco")
