"""Análise de fotos em LOTE pela API do Google: metade do preço, resposta em até 24 h.

Duas etapas separadas, sem processo esperando no meio (o computador pode ser desligado):
  enviar()  agrupa rajadas, monta um pedido por foto líder e entrega tudo ao Google;
  aplicar() baixa as respostas e grava cada foto pelo mesmo caminho da análise normal.
O que liga uma à outra é um arquivo JSON por lote, ao lado do banco. Aplicar é retomável:
cada foto gravada é anotada na hora, e uma segunda chamada continua de onde parou.
"""
import base64
import json
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import requests

from src.config import CONFIG
from src.db.connection import get_db
from src.nlp.json_parser import extract_json_from_markdown
from src.services.gemini_direto import GOOGLE_BASE, custo_usd, nome_google
from src.services.settings_service import SettingsService

# Teto do Google: 2 GB por arquivo de pedidos. Folga para não depender do limite exato.
MAX_BYTES = 1_500_000_000
# Média por foto (imagem + prompt; resposta), para a prévia de custo. Medida em 21/12/2026.
TOKENS_POR_FOTO = (2200, 260)
ABERTOS = ("enviado", "aplicando")
_FIM_RUIM = {"BATCH_STATE_FAILED": "falhou", "BATCH_STATE_CANCELLED": "cancelado", "BATCH_STATE_EXPIRED": "expirou"}


class LoteIndisponivel(RuntimeError):
    """O lote não pode ser enviado ou aplicado; a mensagem vai para a tela."""


def _pasta() -> Path:
    p = Path(CONFIG.DB_PATH).parent / "lotes_gemini"
    p.mkdir(parents=True, exist_ok=True)
    return p


def _salvar(lote: Dict[str, Any]) -> None:
    destino = _pasta() / f"{lote['id']}.json"
    tmp = destino.with_suffix(".tmp")
    tmp.write_text(json.dumps(lote, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, destino)  # troca atômica: queda no meio não corrompe o controle


def listar(project_id: Optional[int] = None, tipo: str = "fotos") -> List[Dict[str, Any]]:
    """Lotes gravados, do mais novo para o mais antigo. `tipo`: fotos, quadros ou resumos."""
    lotes = []
    for f in sorted(_pasta().glob(f"{tipo}_*.json"), reverse=True):
        try:
            x = json.loads(f.read_text(encoding="utf-8"))
        except Exception as e:
            print(f"[Lote] Controle ilegível {f.name}: {e}")
            continue
        if project_id is None or x.get("project_id") == project_id:
            lotes.append(x)
    return lotes


def aberto(project_id: int, tipo: str = "fotos") -> Optional[Dict[str, Any]]:
    return next((x for x in listar(project_id, tipo) if x["estado"] in ABERTOS), None)


def achar(lote_id: str, tipo: str = "fotos") -> Dict[str, Any]:
    """Lote ainda aberto com esse identificador."""
    if not re.fullmatch(rf"{tipo}_\d{{8}}_\d{{6}}_p\d+", lote_id):
        raise LoteIndisponivel("Identificador de lote inválido.")
    lote = next((x for x in listar(tipo=tipo) if x["id"] == lote_id), None)
    if not lote:
        raise LoteIndisponivel(f"Lote {lote_id} não encontrado.")
    if lote["estado"] not in ABERTOS:
        raise LoteIndisponivel(f"Este lote já está encerrado ({lote['estado']}).")
    return lote


def _chave_e_modelo(project_id: int) -> tuple:
    S = SettingsService.get_settings(project_id)
    chave, modelo = S.api_key("gemini"), S.get("llm.vision_model")
    if not chave:
        raise LoteIndisponivel("O modo lote usa a chave do Google (AI Studio). Cadastre em Configurações > Chave Google Gemini.")
    if not nome_google(modelo):
        raise LoteIndisponivel(f"O modo lote só funciona com modelo Gemini na visão; o atual é {modelo}.")
    return S, chave, nome_google(modelo)


def _http(metodo: str, url: str, chave: str, **kw: Any) -> requests.Response:
    kw.setdefault("timeout", 60)
    h = {"x-goog-api-key": chave, **kw.pop("headers", {})}
    try:
        r = requests.request(metodo, url, headers=h, **kw)
    except requests.RequestException as e:
        raise LoteIndisponivel(f"Google fora do ar ou sem rede: {type(e).__name__}") from e
    if r.status_code != 200:
        raise LoteIndisponivel(f"Google respondeu HTTP {r.status_code}: {r.text[:200].replace(chave, '***')}")
    return r


def previa(project_id: int, force: bool = False) -> Dict[str, Any]:
    from src.services.vision_batch import _select_photos
    _, _, modelo = _chave_e_modelo(project_id)
    with get_db() as conn:
        n = len(_select_photos(conn, project_id, force))
    custo = custo_usd(modelo, n * TOKENS_POR_FOTO[0], n * TOKENS_POR_FOTO[1], lote=True)
    return {"count": n, "modelo": modelo, "custo_maximo_usd": None if custo is None else round(custo, 3)}


def _pedido(chave_item: str, foto: Dict[str, Any], S: Any) -> str:
    mime = "image/jpeg" if foto["ext"] in ("jpg", "jpeg") else f"image/{foto['ext']}"
    b64 = base64.b64encode(foto["target_path"].read_bytes()).decode("ascii")
    return json.dumps({"key": chave_item, "request": {
        "contents": [{"role": "user", "parts": [{"text": foto["prompt"]}, {"inlineData": {"mimeType": mime, "data": b64}}]}],
        "generationConfig": {"temperature": S.get("vision.temperature"), "maxOutputTokens": S.get("vision.max_tokens")},
    }}, ensure_ascii=False)


def _subir(arquivo: Path, chave: str, nome: str) -> str:
    """Envio retomável da API de arquivos do Google; devolve 'files/...'."""
    tam = arquivo.stat().st_size
    r = _http("POST", f"{GOOGLE_BASE}/upload/v1beta/files", chave, json={"file": {"display_name": nome}}, headers={
        "X-Goog-Upload-Protocol": "resumable", "X-Goog-Upload-Command": "start",
        "X-Goog-Upload-Header-Content-Length": str(tam), "X-Goog-Upload-Header-Content-Type": "application/jsonl"})
    destino = r.headers.get("x-goog-upload-url")
    if not destino:
        raise LoteIndisponivel("O Google não devolveu o endereço de envio do arquivo.")
    with open(arquivo, "rb") as fh:
        r = _http("POST", destino, chave, data=fh, timeout=(30, 1800), headers={
            "Content-Length": str(tam), "X-Goog-Upload-Offset": "0", "X-Goog-Upload-Command": "upload, finalize"})
    return r.json()["file"]["name"]


def entregar_ao_google(jsonl: Path, chave: str, modelo: str, lote_id: str) -> Dict[str, str]:
    """Sobe o arquivo de pedidos e abre o lote: {"nome", "arquivo"}."""
    arquivo = _subir(jsonl, chave, lote_id)
    r = _http("POST", f"{GOOGLE_BASE}/v1beta/models/{modelo}:batchGenerateContent", chave,
              json={"batch": {"displayName": lote_id, "inputConfig": {"fileName": arquivo}}})
    return {"nome": r.json()["name"], "arquivo": arquivo}


def enviar(project_id: int, force: bool = False, ids: Optional[List[int]] = None) -> Dict[str, Any]:
    """Monta e entrega o lote. Não muda nada nas fotos: elas só são gravadas em aplicar()."""
    from src.services.burst_service import group_photo_bursts
    from src.services.pipeline import PipelineService
    from src.services.vision_batch import _select_photos, fotos_para_rajada

    if aberto(project_id):
        raise LoteIndisponivel("Já existe um lote de fotos em andamento neste projeto. Aplique ou descarte antes de enviar outro.")
    S, chave, modelo = _chave_e_modelo(project_id)
    with get_db() as conn:
        linhas = _select_photos(conn, project_id, force or bool(ids))
        if ids:
            linhas = [p for p in linhas if p["id"] in set(ids)]
        if not linhas:
            raise LoteIndisponivel("Nenhuma foto pendente de análise.")
        fotos = fotos_para_rajada(conn, linhas)

    grupos = group_photo_bursts(project_id, fotos)
    lote_id = f"fotos_{time.strftime('%Y%m%d_%H%M%S')}_p{project_id}"
    jsonl = _pasta() / f"{lote_id}.jsonl"
    itens, puladas = {}, []
    try:
        with open(jsonl, "w", encoding="utf-8", newline="\n") as fh:
            for g in grupos:
                pid = g.leader["id"]
                try:
                    foto = PipelineService.preparar_foto(pid, Path(g.leader["filepath"]))
                    linha = _pedido(f"foto-{pid}", foto, S)
                except Exception as e:
                    print(f"[Lote] Foto {pid} fora do lote: {e}")
                    puladas.append(pid)
                    continue
                if fh.tell() + len(linha) > MAX_BYTES:
                    print(f"[Lote] Limite de tamanho atingido com {len(itens)} pedidos; o resto fica para o próximo lote.")
                    break
                fh.write(linha + "\n")
                itens[f"foto-{pid}"] = {"id": pid, "membros": [m["id"] for m in g.members]}
        if not itens:
            raise LoteIndisponivel("Nenhuma foto pôde ser lida (originais e proxies ausentes).")
        print(f"[Lote] {len(itens)} pedidos, {jsonl.stat().st_size / 1e6:.1f} MB. Enviando ao Google...")
        entregue = entregar_ao_google(jsonl, chave, modelo, lote_id)
    finally:
        jsonl.unlink(missing_ok=True)
    lote = {"id": lote_id, "project_id": project_id, "modelo": modelo, **entregue,
            "criado": time.strftime("%Y-%m-%d %H:%M:%S"), "estado": "enviado", "itens": itens, "puladas": puladas,
            "aplicados": [], "falhas": {}, "custo_usd": 0.0}
    _salvar(lote)
    print(f"[Lote] {lote_id} enviado: {len(itens)} pedidos para "
          f"{len(itens) + sum(len(i['membros']) for i in itens.values())} fotos.")
    return lote


def consultar(lote: Dict[str, Any]) -> Dict[str, Any]:
    """Estado no Google. 'pronto' = respostas disponíveis para aplicar."""
    chave = SettingsService.get_settings(lote["project_id"]).api_key("gemini")
    j = _http("GET", f"{GOOGLE_BASE}/v1beta/{lote['nome']}", chave, timeout=30).json()
    meta = j.get("metadata") or {}
    estado = meta.get("state") or ""
    if estado in _FIM_RUIM and lote["estado"] in ABERTOS:
        lote["estado"] = _FIM_RUIM[estado]
        lote["erro"] = str(j.get("error") or "")[:300]
        _salvar(lote)
    saida = j.get("response") or meta.get("output") or {}
    return {"pronto": estado == "BATCH_STATE_SUCCEEDED", "estado_google": estado,
            "contagem": meta.get("batchStats") or {}, "saida": saida}


def resumo(lote: Dict[str, Any], google: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    return {"id": lote["id"], "estado": lote["estado"], "criado": lote["criado"], "modelo": lote["modelo"],
            "pedidos": len(lote["itens"]), "fotos": len(lote["itens"]) + sum(len(i.get("membros") or []) for i in lote["itens"].values()),
            "termo": lote.get("termo", ""),
            "aplicados": len(lote["aplicados"]), "falhas": len(lote["falhas"]), "custo_usd": round(lote["custo_usd"], 4),
            "erro": lote.get("erro", ""), "pronto": bool(google and google["pronto"])}


def _linhas_da_saida(saida: Dict[str, Any], chave: str) -> List[Dict[str, Any]]:
    nome = saida.get("responsesFile")
    if not nome:
        raise LoteIndisponivel("O lote terminou sem arquivo de respostas.")
    r = _http("GET", f"{GOOGLE_BASE}/download/v1beta/{nome}:download?alt=media", chave, timeout=(30, 900))
    return [json.loads(l) for l in r.content.decode("utf-8").split("\n") if l.strip()]


def _analise_da_linha(linha: Dict[str, Any]) -> Dict[str, Any]:
    resp = linha.get("response") or {}
    if not resp.get("candidates"):
        raise ValueError(str(linha.get("error") or linha.get("status") or resp.get("promptFeedback") or "sem resposta")[:200])
    partes = (resp["candidates"][0].get("content") or {}).get("parts") or []
    analise = extract_json_from_markdown("".join(p.get("text", "") for p in partes if not p.get("thought")))
    if not isinstance(analise, dict) or not str(analise.get("descricao") or "").strip():
        raise ValueError("resposta sem descrição")
    return analise


def aplicar(lote_id: str, ao_avancar: Any = None) -> Dict[str, Any]:
    """Grava as respostas. Foto que falhar mantém a análise anterior e fica listada em 'falhas'."""
    from src.services.burst_service import BurstGroup, replicate_to_members
    from src.services.pipeline import PipelineService

    lote = achar(lote_id)
    google = consultar(lote)
    if not google["pronto"]:
        raise LoteIndisponivel(f"O Google ainda não terminou ({google['estado_google']}).")
    chave = SettingsService.get_settings(lote["project_id"]).api_key("gemini")
    linhas = _linhas_da_saida(google["saida"], chave)
    lote["estado"] = "aplicando"
    # Recalcula o custo do zero: numa retomada as mesmas linhas são lidas de novo
    lote["custo_usd"] = 0.0
    lote["falhas"] = {}
    feitos = set(lote["aplicados"])
    vistos = set()
    for n, linha in enumerate(linhas, start=1):
        item_key = str(linha.get("key") or "")
        item = lote["itens"].get(item_key)
        if not item:
            continue
        vistos.add(item_key)
        uso = (linha.get("response") or {}).get("usageMetadata") or {}
        entrada = int(uso.get("promptTokenCount") or 0)
        lote["custo_usd"] += custo_usd(lote["modelo"], entrada, max(int(uso.get("totalTokenCount") or 0) - entrada, 0), lote=True) or 0.0
        if item_key in feitos:
            continue
        try:
            analise = _analise_da_linha(linha)
            with get_db() as conn:
                foto = conn.execute("SELECT filepath FROM photo WHERE id = ?", (item["id"],)).fetchone()
                vivos = [r["id"] for r in conn.execute(
                    f"SELECT id FROM photo WHERE id IN ({','.join('?' * len(item['membros']))})", item["membros"])] if item["membros"] else []
            if not foto:
                raise ValueError("foto não existe mais no projeto")
            if not PipelineService.analyze_photo_vision(item["id"], Path(foto["filepath"]), analise=analise):
                raise ValueError("falha ao gravar a análise")
            if vivos:
                with get_db() as conn:
                    membros = [{"id": r["id"], "filepath": Path(r["filepath"])} for r in conn.execute(
                        f"SELECT id, filepath FROM photo WHERE id IN ({','.join('?' * len(vivos))})", vivos)]
                replicate_to_members(lote["project_id"], BurstGroup(leader={"id": item["id"], "filepath": Path(foto["filepath"])}, members=membros))
            lote["aplicados"].append(item_key)
        except Exception as e:
            print(f"[Lote] Foto {item['id']}: {e}")
            lote["falhas"][item_key] = str(e)[:200]
        _salvar(lote)
        if ao_avancar:
            ao_avancar(n, len(linhas))
    for k in set(lote["itens"]) - vistos:
        lote["falhas"][k] = "o Google não devolveu resposta"
    lote["estado"] = "aplicado"
    _salvar(lote)
    _apagar_no_google(lote, chave)
    print(f"[Lote] {lote_id}: {len(lote['aplicados'])} aplicadas, {len(lote['falhas'])} falhas, US$ {lote['custo_usd']:.4f}.")
    return lote


def _apagar_no_google(lote: Dict[str, Any], chave: str) -> None:
    """As fotos (arquivo de pedidos) e o lote não ficam guardados lá além do necessário."""
    for nome in (lote.get("arquivo"), lote.get("nome")):
        if nome:
            try:
                _http("DELETE", f"{GOOGLE_BASE}/v1beta/{nome}", chave, timeout=20)
            except LoteIndisponivel as e:
                print(f"[Lote] {nome} não foi apagado no Google: {e}")


def descartar(lote_id: str, tipo: str = "fotos") -> Dict[str, Any]:
    """Desiste do lote. Nada é alterado no projeto; o que o Google já processou pode ser cobrado."""
    lote = achar(lote_id, tipo)
    chave = SettingsService.get_settings(lote["project_id"]).api_key("gemini")
    try:
        _http("POST", f"{GOOGLE_BASE}/v1beta/{lote['nome']}:cancel", chave, timeout=30)
    except LoteIndisponivel as e:
        print(f"[Lote] Cancelamento no Google não confirmado: {e}")
    lote["estado"] = "descartado"
    _salvar(lote)
    _apagar_no_google(lote, chave)
    return lote
