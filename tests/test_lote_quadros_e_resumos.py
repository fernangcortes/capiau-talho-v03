"""Lote de quadros que citam um termo e lote de resumos. Google e OpenRouter são falsos."""
import json
from types import SimpleNamespace

import pytest

from src.config import CONFIG
from src.services import lote_fotos as L
from src.services import lote_quadros as Q
from src.services import lote_resumos as R
from src.services.pipeline import PipelineService as P
from src.services.settings_service import SettingsService
from tests.test_ordem_analises import _settings, banco  # noqa: F401 (fixture)


@pytest.fixture
def lote(banco, monkeypatch, tmp_path):  # noqa: F811
    import contextlib

    @contextlib.contextmanager
    def db():
        yield banco
    for alvo in (L, Q, R, P.__module__):
        monkeypatch.setattr(alvo if not isinstance(alvo, str) else __import__(alvo, fromlist=["x"]), "get_db", db)
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "b.db", raising=False)
    monkeypatch.setattr(CONFIG, "CACHE_DIR", tmp_path, raising=False)
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", tmp_path, raising=False)
    (tmp_path / "proxy_vid_7.mp4").write_bytes(b"v")
    ajustes = _settings(**{"api.gemini_key": "g_teste", "api.openrouter_key": "o_teste", "llm.vision_model": "google/gemini-3.1-flash-lite",
                           "llm.text_model": "deepseek/deepseek-v4.1-flash"})
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(ajustes))
    for col in ("status TEXT DEFAULT 'confirmed'", "realm TEXT DEFAULT 'production'", "role TEXT", "linked_entity_id INTEGER"):
        if col.split()[0] not in [r[1] for r in banco.execute("PRAGMA table_info(entity)")]:
            banco.execute(f"ALTER TABLE entity ADD COLUMN {col}")
    q = "INSERT INTO video_keyframe (id, project_id, video_id, timestamp, start_time, end_time, descricao, tags, pessoas, objetos) VALUES (?, 1, 7, ?, ?, ?, ?, ?, '[]', ?)"
    banco.execute(q, (1, 2.0, 0.0, 4.0, "Homem com uma lente 33 mm.", '["lente"]', "[]"))
    banco.execute(q, (2, 6.0, 4.0, 8.0, "Mulher sorri.", '["riso"]', '["Lente 33mm"]'))
    banco.execute(q, (3, 10.0, 8.0, 12.0, "Rua vazia.", '["rua"]', "[]"))
    banco.execute("UPDATE video SET summary = 'Usam a lente 33mm.', description = 'x' WHERE id = 7"); banco.commit()
    return SimpleNamespace(banco=banco, monkeypatch=monkeypatch, tmp=tmp_path)


def test_termo_ignora_espaco_acento_e_plural():
    p = Q.padrao("33mm")
    assert Q._cita(p, "lente 33 MM") and not Q._cita(p, "133mm")
    assert Q._cita(Q.padrao("câmera"), "duas cameras") and not Q._cita(Q.padrao("celular"), "celulose")
    for curto in ("", "a", "-!"):
        with pytest.raises(L.LoteIndisponivel, match="3 letras"):
            Q.padrao(curto)


def test_previa_conta_sem_gastar(lote):
    x = Q.previa(1, "33mm")
    assert (x["count"], x["videos"]) == (2, 1) and 0 < x["custo_maximo_usd"] < 0.001
    assert [e["onde"] for e in x["exemplos"]] == ["", "objetos: Lente 33mm"]
    assert Q.previa(1, "")["count"] == Q.previa(1, "girafa")["count"] == 0


def test_quadros_ida_e_volta(lote):
    pedidos, subidos, resumos = [], {}, []
    lote.monkeypatch.setattr("src.media.ffmpeg.extract_frame", lambda fonte, t, destino, **k: destino.write_bytes(b"\xff\xd8") or True)
    lote.monkeypatch.setattr(L, "entregar_ao_google", lambda jsonl, chave, modelo, nome: (
        pedidos.extend(json.loads(x) for x in jsonl.read_text(encoding="utf-8").splitlines()), {"nome": "batches/1", "arquivo": "files/1"})[1])
    enviado = Q.enviar(1, termo="33mm", dica="é o monitor da câmera")
    assert [p["key"] for p in pedidos] == ["kf-1", "kf-2"]
    texto = pedidos[0]["request"]["contents"][0]["parts"][0]["text"]
    assert "é o monitor da câmera" in texto and "33mm" not in texto  # o termo errado nunca vai no pedido
    assert not list(lote.tmp.glob("lotes_gemini/*.jsonl")) and not list(lote.tmp.glob("lote_quadros_*"))
    with pytest.raises(L.LoteIndisponivel, match="andamento"):
        Q.enviar(1, termo="33mm")
    with pytest.raises(L.LoteIndisponivel, match="inválido"):
        Q.aplicar("fotos_20261222_000000_p1")

    ponto = lambda i, t: SimpleNamespace(id=i, payload={"start_time": t, "text": "velho", "raw_text": "velho", "enrich_key": "k", "video_id": 7})  # noqa: E731
    busca = SimpleNamespace(is_available=True, get_video_vision_points=lambda p, v: [ponto("a", 0.0), ponto("b", 4.0), ponto("c", 8.0)],
                            update_point_text=lambda i, pay, t: subidos.__setitem__(i, (pay, t)))
    lote.monkeypatch.setattr("src.search.semantic.SemanticSearch.get_instance", staticmethod(lambda: busca))
    lote.monkeypatch.setattr("src.nlp.enrichment_engine.enrich_video_frames", lambda *a, **k: 0)
    lote.monkeypatch.setattr(P, "generate_video_summary", staticmethod(lambda v, *a: resumos.append(v) or True))
    lote.monkeypatch.setattr(L, "_apagar_no_google", lambda *a: None)
    lote.monkeypatch.setattr(Q, "consultar", lambda x: {"pronto": True, "estado_google": "ok", "saida": {}})
    resp = lambda t: {"response": {"candidates": [{"content": {"parts": [{"text": t}]}}], "usageMetadata": {"promptTokenCount": 1000, "totalTokenCount": 1100}}}  # noqa: E731
    lote.monkeypatch.setattr(L, "_linhas_da_saida", lambda *a: [
        {"key": "kf-1", **resp('{"descricao": "Homem com um monitor.", "tags": ["monitor"], "objetos": ["monitor"]}')}, {"key": "kf-2", **resp("quebrado")}])
    fim = Q.aplicar(enviado["id"])
    linhas = {r["id"]: r["descricao"] for r in lote.banco.execute("SELECT id, descricao FROM video_keyframe")}
    assert linhas == {1: "Homem com um monitor.", 2: "Mulher sorri.", 3: "Rua vazia."}  # resposta ruim mantém o quadro
    assert list(subidos) == ["a"] and "enrich_key" not in subidos["a"][0] and subidos["a"][0]["raw_text"] == "Homem com um monitor."
    assert fim["aplicados"] == ["kf-1"] and list(fim["falhas"]) == ["kf-2"] and fim["estado"] == "aplicado"
    assert resumos == [7]  # o resumo citava o termo


def test_resumo_escrito_por_gente_nao_e_refeito_nem_enviado(lote):
    lote.banco.execute("UPDATE video SET metadata_origem = 'humano' WHERE id = 7")
    assert R.selecionar(lote.banco, 1, todos=True) == []


def test_resumos_ida_e_volta_pela_openrouter(lote):
    chamadas = []
    estado = {"status": "in_progress"}

    def request(metodo, url, headers=None, **kw):
        chamadas.append((metodo, url, kw.get("json")))
        assert headers == {"Authorization": "Bearer o_teste"} and "o_teste" not in url
        corpo = {"id": "batch-1"} if metodo == "POST" else estado
        return SimpleNamespace(status_code=202 if metodo == "POST" else 200, text="", json=lambda: corpo)
    lote.monkeypatch.setattr(R.requests, "request", request)
    assert R.selecionar(lote.banco, 1) == [] and R.selecionar(lote.banco, 1, todos=True) == [7]
    enviado = R.enviar(1, todos=True)
    corpo = chamadas[0][2]
    assert corpo["model"] == "deepseek/deepseek-v4.1-flash" and corpo["endpoint"] == "/v1/chat/completions"
    assert corpo["requests"][0]["custom_id"] == "video-7" and "model" not in corpo["requests"][0]["body"]
    assert "Rua vazia." in corpo["requests"][0]["body"]["messages"][0]["content"]
    with pytest.raises(L.LoteIndisponivel, match="não terminou"):
        R.aplicar(enviado["id"])

    estado.update(status="completed", usage={"cost": 0.0002}, results=[{"custom_id": "video-7", "error": None, "response": {"body": {"choices": [
        {"message": {"content": '{"titulo": "T", "description": "D", "summary": ["um", "dois"], "tags": ["a"]}'}}]}}}])
    fim = R.aplicar(enviado["id"])
    assert tuple(lote.banco.execute("SELECT title, summary FROM video WHERE id = 7").fetchone()) == ("T", "- um\n- dois")
    assert fim["custo_usd"] == 0.0002 and fim["aplicados"] == ["video-7"] and L.aberto(1, "resumos") is None


def test_resumo_editado_a_mao_durante_o_lote_fica(lote):
    lote.monkeypatch.setattr(R, "_http", lambda m, c, k, **kw: {"id": "batch-1"} if m == "POST" else {
        "status": "completed", "results": [{"custom_id": "video-7", "response": {"body": {"choices": [{"message": {"content": '{"summary": "da IA"}'}}]}}}]})
    x = R.enviar(1, todos=True)
    lote.banco.execute("UPDATE video SET summary = 'meu texto', metadata_origem = 'humano' WHERE id = 7")
    assert "editado à mão" in R.aplicar(x["id"])["falhas"]["video-7"]
    assert lote.banco.execute("SELECT summary FROM video WHERE id = 7").fetchone()[0] == "meu texto"


def test_lote_que_falhou_na_openrouter_libera_novo_envio(lote):
    lote.monkeypatch.setattr(R, "_http", lambda m, c, k, **kw: {"id": "b"} if m == "POST" else {"status": "failed", "error": "sem saldo", "results": []})
    x = R.enviar(1, todos=True)
    assert R.consultar(x)["pronto"] is False
    assert L.listar(1, "resumos")[0]["estado"] == "falhou" and L.aberto(1, "resumos") is None and L.aberto(1) is None
