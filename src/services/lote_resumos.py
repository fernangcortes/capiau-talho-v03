"""Resumos de vídeo em LOTE: título, descrição, resumo e tags pela metade do preço ou menos.

Vai pela OpenRouter (DeepSeek, GPT...) ou, se o modelo de texto for Gemini e houver chave do Google,
pelo lote do Google. A resposta chega em até 24 h, em geral em minutos. Mesmas duas etapas de
lote_fotos.py: enviar() e aplicar(), sem processo esperando no meio.
"""
import json
import time
from typing import Any, Dict, List, Optional, Tuple

import requests

from src.db.connection import get_db
from src.services import lote_fotos as L
from src.services.gemini_direto import custo_usd, nome_google
from src.services.settings_service import SettingsService

TIPO = "resumos"
OPENROUTER = "https://openrouter.ai/api/v1"
LETRAS_POR_TOKEN = 3.3      # português, medido nos pedidos de 22/12/2026
TOKENS_FIXOS = (900, 420)   # instruções do pedido; resposta
_FIM_RUIM = {"failed": "falhou", "expired": "expirou", "cancelled": "cancelado", "canceled": "cancelado"}


def selecionar(conn: Any, project_id: int, todos: bool = False) -> List[int]:
    """Vídeos com fala ou quadros descritos e sem resumo (ou todos). Texto escrito por gente fica de fora."""
    falta = "" if todos else "AND IFNULL(v.summary, '') = '' "
    return [r[0] for r in conn.execute(
        "SELECT v.id FROM video v WHERE v.project_id = ? AND IFNULL(v.metadata_origem, '') != 'humano' " + falta +
        "AND (EXISTS (SELECT 1 FROM transcript t WHERE t.video_id = v.id) OR EXISTS (SELECT 1 FROM video_keyframe k WHERE k.video_id = v.id)) "
        "ORDER BY v.id", (project_id,))]


def _rota(project_id: int) -> Tuple[Any, str, str, str]:
    """(ajustes, modelo, transporte, chave)"""
    S = SettingsService.get_settings(project_id)
    modelo = S.get("llm.text_model")
    if nome_google(modelo) and S.get("llm.gemini_route") == "auto" and S.api_key("gemini"):
        return S, modelo, "google", S.api_key("gemini")
    chave = S.api_key("openrouter")
    if not chave or str(chave).startswith("your_"):
        raise L.LoteIndisponivel("O lote de resumos precisa da chave da OpenRouter, ou da chave do Google com um modelo Gemini.")
    return S, modelo, "openrouter", chave


def _http(metodo: str, caminho: str, chave: str, **kw: Any) -> Dict[str, Any]:
    try:
        r = requests.request(metodo, OPENROUTER + caminho, headers={"Authorization": f"Bearer {chave}"}, timeout=kw.pop("timeout", 60), **kw)
    except requests.RequestException as e:
        raise L.LoteIndisponivel(f"OpenRouter fora do ar ou sem rede: {type(e).__name__}") from e
    if not 200 <= r.status_code < 300:
        raise L.LoteIndisponivel(f"OpenRouter respondeu HTTP {r.status_code}: {str(r.text)[:300].replace(chave, '***')}")
    return r.json()


def _preco_do_lote(modelo: str) -> Optional[Tuple[float, float]]:
    """US$ por token (entrada, saída) da variante ':batch' no catálogo público."""
    try:
        dados = requests.get(f"{OPENROUTER}/models?variant=batch", timeout=20).json()["data"]
        p = next(m["pricing"] for m in dados if m["id"] == f"{modelo}:batch")
        return float(p["prompt"]), float(p["completion"])
    except StopIteration:
        raise L.LoteIndisponivel(f"O modelo de texto atual ({modelo}) não tem lote na OpenRouter. Troque em Configurações > Modelo de texto.")
    except Exception as e:
        print(f"[Lote] Preço do lote não consultado: {type(e).__name__}")
        return None


def previa(project_id: int, todos: bool = False, **_: Any) -> Dict[str, Any]:
    S, modelo, transporte, _chave = _rota(project_id)
    teto = S.get("summary.transcript_max_chars")
    with get_db() as conn:
        ids = set(selecionar(conn, project_id, todos))
        fala = {r[0]: r[1] for r in conn.execute("SELECT t.video_id, SUM(LENGTH(t.word) + 1) FROM transcript t JOIN video v ON v.id = t.video_id "
                                                 "WHERE v.project_id = ? GROUP BY t.video_id", (project_id,))}
        imagem = {r[0]: r[1] for r in conn.execute("SELECT video_id, SUM(LENGTH(IFNULL(descricao, '')) + LENGTH(IFNULL(tags, '')) + 45) "
                                                   "FROM video_keyframe WHERE project_id = ? GROUP BY video_id", (project_id,))}
    letras = sum(min(fala.get(i, 0) * 1.1, teto) + min(imagem.get(i, 0), teto) for i in ids)
    entrada, saida = letras / LETRAS_POR_TOKEN + len(ids) * TOKENS_FIXOS[0], len(ids) * TOKENS_FIXOS[1]
    if transporte == "google":
        custo = custo_usd(nome_google(modelo), int(entrada), int(saida), lote=True)
    else:
        preco = _preco_do_lote(modelo)
        custo = None if preco is None else entrada * preco[0] + saida * preco[1]
    return {"count": len(ids), "videos": len(ids), "modelo": modelo, "transporte": transporte,
            "custo_maximo_usd": None if custo is None else round(custo, 4)}


def _google(payload: Dict[str, Any]) -> Dict[str, Any]:
    cfg: Dict[str, Any] = {"temperature": payload.get("temperature")}
    esforco = (payload.get("reasoning") or {}).get("effort")
    if esforco:
        cfg["thinkingConfig"] = {"thinkingLevel": esforco}
    return {"contents": [{"role": "user", "parts": [{"text": m["content"]}]} for m in payload["messages"]], "generationConfig": cfg}


def enviar(project_id: int, todos: bool = False, ids: Optional[List[int]] = None, **_: Any) -> Dict[str, Any]:
    from src.services.pipeline import PipelineService

    if L.aberto(project_id, TIPO):
        raise L.LoteIndisponivel("Já existe um lote de resumos em andamento neste projeto. Aplique ou descarte antes de enviar outro.")
    _S, modelo, transporte, chave = _rota(project_id)
    with get_db() as conn:
        alvos = selecionar(conn, project_id, todos or bool(ids))
    if ids:
        alvos = [v for v in alvos if v in set(ids)]
    itens: Dict[str, Any] = {}
    pedidos = []
    for vid in alvos:
        pedido = PipelineService.montar_resumo(vid, project_id)
        if pedido:
            pedidos.append((f"video-{vid}", pedido["payload"]))
            itens[f"video-{vid}"] = {"id": vid, "tem_quadros": pedido["tem_quadros"]}
    if not pedidos:
        raise L.LoteIndisponivel("Nenhum vídeo com fala ou imagem descrita para resumir.")

    lote_id = f"{TIPO}_{time.strftime('%Y%m%d_%H%M%S')}_p{project_id}"
    if transporte == "google":
        jsonl = L._pasta() / f"{lote_id}.jsonl"
        try:
            jsonl.write_text("".join(json.dumps({"key": k, "request": _google(p)}, ensure_ascii=False) + "\n" for k, p in pedidos),
                             encoding="utf-8", newline="\n")
            entregue = L.entregar_ao_google(jsonl, chave, nome_google(modelo), lote_id)
        finally:
            jsonl.unlink(missing_ok=True)
    else:
        corpo = {"endpoint": "/v1/chat/completions", "model": modelo, "requests": [
            {"custom_id": k, "body": {c: v for c, v in p.items() if c != "model"}} for k, p in pedidos]}
        entregue = {"nome": _http("POST", "/batches", chave, json=corpo, timeout=300)["id"]}
    lote = {"id": lote_id, "tipo": TIPO, "transporte": transporte, "project_id": project_id, "modelo": modelo, **entregue,
            "criado": time.strftime("%Y-%m-%d %H:%M:%S"), "estado": "enviado", "itens": itens, "puladas": [],
            "aplicados": [], "falhas": {}, "custo_usd": 0.0}
    L._salvar(lote)
    print(f"[Lote] {lote_id} enviado: {len(itens)} resumos com {modelo} ({transporte}).")
    return lote


def consultar(lote: Dict[str, Any]) -> Dict[str, Any]:
    if lote["transporte"] == "google":
        return L.consultar(lote)
    chave = SettingsService.get_settings(lote["project_id"]).api_key("openrouter")
    j = _http("GET", f"/batches/{lote['nome']}", chave, timeout=120)
    estado = str(j.get("status") or "")
    # Lote interrompido pode ter respostas prontas, e elas já foram cobradas
    tem = bool(j.get("results"))
    if estado in _FIM_RUIM and not tem and lote["estado"] in L.ABERTOS:
        lote["estado"] = _FIM_RUIM[estado]
        lote["erro"] = str(j.get("error") or "")[:300]
        L._salvar(lote)
    return {"pronto": estado == "completed" or (estado in _FIM_RUIM and tem), "estado_google": estado,
            "contagem": j.get("request_counts") or {}, "saida": j}


def _respostas(lote: Dict[str, Any], saida: Dict[str, Any], chave: str) -> Dict[str, Tuple[Optional[str], str]]:
    """{chave do item: (texto | None, erro)}; acerta também o custo do lote."""
    achadas: Dict[str, Tuple[Optional[str], str]] = {}
    if lote["transporte"] == "google":
        total = 0.0
        for linha in L._linhas_da_saida(saida, chave):
            resp = linha.get("response") or {}
            uso = resp.get("usageMetadata") or {}
            entrada = int(uso.get("promptTokenCount") or 0)
            total += custo_usd(nome_google(lote["modelo"]), entrada, max(int(uso.get("totalTokenCount") or 0) - entrada, 0), lote=True) or 0.0
            partes = ((resp.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            texto = "".join(p.get("text", "") for p in partes if not p.get("thought"))
            achadas[str(linha.get("key"))] = (texto or None, str(linha.get("error") or "")[:200])
        lote["custo_usd"] = total
        return achadas
    lote["custo_usd"] = float((saida.get("usage") or {}).get("cost") or 0.0)
    for r in saida.get("results") or []:
        corpo = (r.get("response") or {}).get("body") or {}
        texto = ((corpo.get("choices") or [{}])[0].get("message") or {}).get("content")
        achadas[str(r.get("custom_id"))] = (texto, str(r.get("error") or corpo.get("error") or "")[:200])
    return achadas


def aplicar(lote_id: str, ao_avancar: Any = None) -> Dict[str, Any]:
    """Grava os resumos. Vídeo que alguém editou à mão depois do envio fica como está."""
    from src.services.pipeline import PipelineService

    lote = L.achar(lote_id, TIPO)
    estado = consultar(lote)
    if not estado["pronto"]:
        raise L.LoteIndisponivel(f"O lote ainda não terminou ({estado['estado_google']}).")
    pid = lote["project_id"]
    chave = SettingsService.get_settings(pid).api_key("gemini" if lote["transporte"] == "google" else "openrouter")
    respostas = _respostas(lote, estado["saida"], chave)
    lote.update(estado="aplicando", falhas={})
    feitos = set(lote["aplicados"])
    for n, (k, item) in enumerate(lote["itens"].items(), start=1):
        if k in feitos:
            continue
        texto, erro = respostas.get(k, (None, "sem resposta"))
        try:
            with get_db() as conn:
                video = conn.execute("SELECT metadata_origem FROM video WHERE id = ?", (item["id"],)).fetchone()
            if not video:
                raise ValueError("vídeo não existe mais no projeto")
            if video[0] == "humano":
                raise ValueError("editado à mão depois do envio; mantido")
            if not PipelineService.gravar_resumo(item["id"], pid, texto, item["tem_quadros"]):
                raise ValueError(erro or "resposta vazia ou fora do formato")
            lote["aplicados"].append(k)
        except Exception as e:
            lote["falhas"][k] = str(e)[:200]
        if n % 10 == 0:
            L._salvar(lote)
        if ao_avancar:
            ao_avancar(n, len(lote["itens"]))
    lote["estado"] = "aplicado"
    L._salvar(lote)
    if lote["transporte"] == "google":
        L._apagar_no_google(lote, chave)
    print(f"[Lote] {lote_id}: {len(lote['aplicados'])} resumos, {len(lote['falhas'])} falhas, US$ {lote['custo_usd']:.4f}.")
    return lote


def descartar(lote_id: str) -> Dict[str, Any]:
    lote = L.achar(lote_id, TIPO)
    if lote["transporte"] == "google":
        return L.descartar(lote_id, TIPO)
    # A OpenRouter só cancela lote da OpenAI, e com permissão da conta: aqui apenas se desiste do resultado
    lote["estado"] = "descartado"
    L._salvar(lote)
    return lote
