"""Refazer em lote só os quadros de vídeo cuja descrição cita um termo ("lente 33mm", "celular").

Para quando a IA repetiu o mesmo engano em muitos vídeos: em vez de reanalisar cada vídeo inteiro,
vão ao Google (metade do preço, até 24 h) só os quadros que citam o termo. O resto do vídeo, os
rostos e os planos ficam como estão. Mesmas duas etapas de lote_fotos.py: enviar() e aplicar().
"""
import json
import os
import re
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, List, Optional, Pattern

from src.config import CONFIG
from src.db.connection import get_db
from src.nlp.vocabulario import sem_acento
from src.services import lote_fotos as L
from src.services.gemini_direto import custo_usd
from src.services.settings_service import SettingsService

TIPO = "quadros"
TOKENS_POR_QUADRO = (1700, 90)  # medido em 22/12/2026: 2.705 quadros por US$ 0,72 no 3.1 Flash Lite
_CAMPOS = ("descricao", "tags", "pessoas", "objetos")


def padrao(termo: str) -> Pattern:
    """Sem diferença de acento, caixa, plural nem espaço: "33mm" acha "33 mm"; "celular" acha "celulares"."""
    partes = re.findall(r"[a-z]+|\d+", sem_acento(termo))
    if len("".join(partes)) < 3:
        raise L.LoteIndisponivel("Escreva um termo com pelo menos 3 letras ou números.")
    return re.compile(r"(?<!\w)" + r"[\W_]*".join(partes) + r"(?:s|es)?(?!\w)")


def _cita(p: Pattern, *textos: Any) -> bool:
    return bool(p.search(sem_acento(" | ".join(str(t or "") for t in textos))))


def selecionar(conn: Any, project_id: int, termo: str) -> List[Dict[str, Any]]:
    p = padrao(termo)
    return [q for q in (dict(r) for r in conn.execute(
        "SELECT k.*, v.filepath FROM video_keyframe k JOIN video v ON v.id = k.video_id WHERE k.project_id = ? ORDER BY k.id", (project_id,)))
        if _cita(p, *(q[c] if c == "descricao" else " ".join(json.loads(q[c] or "[]")) for c in _CAMPOS))]


def previa(project_id: int, termo: str = "", **_: Any) -> Dict[str, Any]:
    _, _, modelo = L._chave_e_modelo(project_id)
    if not termo.strip():
        return {"count": 0, "videos": 0, "modelo": modelo, "custo_maximo_usd": 0.0, "exemplos": []}
    with get_db() as conn:
        alvos = selecionar(conn, project_id, termo)
    n, p = len(alvos), padrao(termo)
    custo = custo_usd(modelo, n * TOKENS_POR_QUADRO[0], n * TOKENS_POR_QUADRO[1], lote=True)
    passo = max(1, n // 3)
    return {"count": n, "videos": len({q["video_id"] for q in alvos}), "modelo": modelo,
            "custo_maximo_usd": None if custo is None else round(custo, 4),
            "exemplos": [{"video_id": q["video_id"], "timestamp": q["timestamp"], "descricao": q["descricao"] or "",
                          # onde o termo está, quando não é na frase: "objetos: claquete"
                          "onde": "" if _cita(p, q["descricao"]) else "; ".join(
                              f"{c}: {', '.join(x for x in json.loads(q[c] or '[]') if _cita(p, x))}" for c in _CAMPOS[1:] if _cita(p, q[c]))}
                         for q in alvos[::passo][:3]]}


def _prompt(conn: Any, project_id: int, q: Dict[str, Any], conhecidos: List[Any], dica: str) -> str:
    from src.nlp.prompt_templates import get_vision_prompt
    from src.services.pipeline import PipelineService
    rostos = PipelineService._rostos_com_nome(conn, "video_id = ? AND ABS(timestamp - ?) <= 0.5", (q["video_id"], q["timestamp"]))
    texto = get_vision_prompt(conhecidos, rostos, project_id=project_id)
    if dica:
        texto += (f"\n\nObservação de quem conhece o material, para usar só se combinar com o que aparece nesta imagem: {dica}")
    return texto


def enviar(project_id: int, termo: str = "", dica: str = "", **_: Any) -> Dict[str, Any]:
    from src.db.repositories.entities import EntityRepository
    from src.media.ffmpeg import extract_frame

    if L.aberto(project_id, TIPO):
        raise L.LoteIndisponivel("Já existe um lote de quadros em andamento neste projeto. Aplique ou descarte antes de enviar outro.")
    S, chave, modelo = L._chave_e_modelo(project_id)
    with get_db() as conn:
        alvos = selecionar(conn, project_id, termo)
        conhecidos = EntityRepository.get_known_names(conn, project_id)
        prompts = {q["id"]: _prompt(conn, project_id, q, conhecidos, dica.strip()[:400]) for q in alvos}
    if not alvos:
        raise L.LoteIndisponivel(f"Nenhum quadro cita \"{termo}\".")

    lote_id = f"{TIPO}_{time.strftime('%Y%m%d_%H%M%S')}_p{project_id}"
    jsonl = L._pasta() / f"{lote_id}.jsonl"
    itens: Dict[str, Any] = {}
    puladas: List[int] = []
    try:
        with tempfile.TemporaryDirectory(dir=CONFIG.CACHE_DIR, prefix="lote_quadros_") as tmp, \
                open(jsonl, "w", encoding="utf-8", newline="\n") as fh, ThreadPoolExecutor(3) as ex:
            def tirar(q: Dict[str, Any]) -> Optional[Path]:
                destino = Path(tmp) / f"{q['id']}.jpg"
                # Proxy primeiro: o original pode estar num HD desligado, e os quadros são muitos
                for fonte in (CONFIG.PROXIES_DIR / f"proxy_vid_{q['video_id']}.mp4", Path(q["filepath"] or "")):
                    if fonte.is_file() and extract_frame(fonte, q["timestamp"], destino):
                        return destino
                return None
            for ini in range(0, len(alvos), 60):  # aos poucos, para não encher o disco de imagens
                bloco = alvos[ini:ini + 60]
                for q, imagem in zip(bloco, ex.map(tirar, bloco)):
                    if not imagem:
                        puladas.append(q["id"])
                        continue
                    linha = L._pedido(f"kf-{q['id']}", {"ext": "jpg", "target_path": imagem, "prompt": prompts[q["id"]]}, S)
                    os.unlink(imagem)
                    if fh.tell() + len(linha) > L.MAX_BYTES:
                        print(f"[Lote] Limite de tamanho atingido com {len(itens)} quadros; o resto fica para o próximo lote.")
                        break
                    fh.write(linha + "\n")
                    itens[f"kf-{q['id']}"] = {"id": q["id"], "video_id": q["video_id"]}
        if not itens:
            raise L.LoteIndisponivel("Nenhum quadro pôde ser lido (vídeos originais e proxies ausentes).")
        entregue = L.entregar_ao_google(jsonl, chave, modelo, lote_id)
    finally:
        jsonl.unlink(missing_ok=True)
    lote = {"id": lote_id, "tipo": TIPO, "project_id": project_id, "modelo": modelo, **entregue, "termo": termo, "dica": dica,
            "criado": time.strftime("%Y-%m-%d %H:%M:%S"), "estado": "enviado", "itens": itens, "puladas": puladas,
            "aplicados": [], "falhas": {}, "custo_usd": 0.0}
    L._salvar(lote)
    print(f"[Lote] {lote_id} enviado: {len(itens)} quadros que citam \"{termo}\"; {len(puladas)} sem imagem.")
    return lote


consultar = L.consultar


def aplicar(lote_id: str, ao_avancar: Any = None) -> Dict[str, Any]:
    """Grava as respostas, um vídeo por vez: quadros, busca, nomes e, se o resumo citava o termo, o resumo."""
    from src.search.semantic import SemanticSearch

    lote = L.achar(lote_id, TIPO)
    google = consultar(lote)
    if not google["pronto"]:
        raise L.LoteIndisponivel(f"O Google ainda não terminou ({google['estado_google']}).")
    busca = SemanticSearch.get_instance()
    if not busca.is_available:
        raise L.LoteIndisponivel("O índice de busca está ocupado por outro processo. Tente de novo quando ele terminar.")
    chave = SettingsService.get_settings(lote["project_id"]).api_key("gemini")
    lote.update(estado="aplicando", custo_usd=0.0, falhas={})
    feitos = set(lote["aplicados"])
    por_video: Dict[int, Dict[int, Dict[str, Any]]] = {}
    vistos = set()
    for linha in L._linhas_da_saida(google["saida"], chave):
        k = str(linha.get("key") or "")
        item = lote["itens"].get(k)
        if not item:
            continue
        vistos.add(k)
        uso = (linha.get("response") or {}).get("usageMetadata") or {}
        entrada = int(uso.get("promptTokenCount") or 0)
        lote["custo_usd"] += custo_usd(lote["modelo"], entrada, max(int(uso.get("totalTokenCount") or 0) - entrada, 0), lote=True) or 0.0
        if k in feitos:
            continue
        try:
            por_video.setdefault(item["video_id"], {})[item["id"]] = L._analise_da_linha(linha)
        except Exception as e:
            lote["falhas"][k] = str(e)[:200]
    p = padrao(lote["termo"])
    for n, (vid, analises) in enumerate(por_video.items(), start=1):
        try:
            gravados = _gravar_video(lote["project_id"], vid, analises, p, busca)
            lote["aplicados"] += [f"kf-{i}" for i in gravados]
            for i in set(analises) - set(gravados):
                lote["falhas"][f"kf-{i}"] = "o quadro não existe mais (vídeo reanalisado depois do envio)"
        except Exception as e:
            print(f"[Lote] Vídeo {vid}: {type(e).__name__}: {e}")
            for i in analises:
                lote["falhas"][f"kf-{i}"] = str(e)[:200]
        L._salvar(lote)
        if ao_avancar:
            ao_avancar(n, len(por_video))
    for k in set(lote["itens"]) - vistos:
        lote["falhas"][k] = "o Google não devolveu resposta"
    lote["estado"] = "aplicado"
    L._salvar(lote)
    L._apagar_no_google(lote, chave)
    print(f"[Lote] {lote_id}: {len(lote['aplicados'])} quadros refeitos, {len(lote['falhas'])} falhas, US$ {lote['custo_usd']:.4f}.")
    return lote


def _gravar_video(project_id: int, vid: int, analises: Dict[int, Dict[str, Any]], p: Pattern, busca: Any) -> List[int]:
    from src.db.repositories.entities import EntityRepository
    from src.db.repositories.narrative import NarrativeRepository
    from src.nlp.enrichment_engine import enrich_video_frames
    from src.services.pipeline import PipelineService as P

    def lista(a: Dict[str, Any], campo: str) -> List[str]:
        return [str(x) for x in a[campo]] if isinstance(a.get(campo), list) else []

    pontos = [pt for pt in busca.get_video_vision_points(project_id, vid)]
    novos, gravados = [], []
    with get_db() as conn:
        quadros = {r["id"]: dict(r) for r in conn.execute("SELECT * FROM video_keyframe WHERE video_id = ?", (vid,))}
        video = conn.execute("SELECT title, description, summary, tags, metadata_origem FROM video WHERE id = ?", (vid,)).fetchone()
        conhecidos = EntityRepository.get_known_names(conn, project_id)
        antigas = {t for q in quadros.values() for t in json.loads(q["tags"] or "[]")}
        for i, a in analises.items():
            q = quadros.get(i)
            if not q:
                continue
            tags, desc = P.clean_tags(a.get("tags", [])), str(a["descricao"]).strip()
            conn.execute("UPDATE video_keyframe SET descricao = ?, tags = ?, pessoas = ?, objetos = ? WHERE id = ?",
                         (desc, *(json.dumps(x, ensure_ascii=False) for x in (tags, lista(a, "pessoas"), lista(a, "objetos"))), i))
            for t in tags:
                NarrativeRepository.add_relation(conn, project_id, "video", str(vid), "features_element", "theme", t)
            P._register_auto_mentions(conn, project_id, conhecidos, a, video_id=vid, timestamp=q["timestamp"])
            inicio = float(q["start_time"] if q["start_time"] is not None else q["timestamp"])
            ponto = min(pontos, key=lambda x: abs(float(x.payload.get("start_time") or 0.0) - inicio), default=None)
            if ponto is not None and abs(float(ponto.payload.get("start_time") or 0.0) - inicio) <= 0.05:
                pay = {k: v for k, v in ponto.payload.items() if k not in ("enrich_key", "entity_names", "people", "objects")}
                pay.update(text=desc, raw_text=desc, tags=tags)
                for campo, chave in (("pessoas", "people"), ("objetos", "objects")):
                    if lista(a, campo):
                        pay[chave] = lista(a, campo)
                novos.append((ponto.id, pay, desc))
            gravados.append(i)
        conn.commit()
    for pid, pay, desc in novos:
        busca.update_point_text(pid, pay, desc)
    if not gravados:
        return []
    enrich_video_frames(project_id, vid)
    if video and video["metadata_origem"] != "humano" and _cita(p, *(video[c] for c in ("title", "description", "summary", "tags"))):
        if not P.generate_video_summary(vid, None, project_id):
            print(f"[Lote] Vídeo {vid}: os quadros foram refeitos, mas o resumo ainda cita o termo (falha ao refazer).")
    # Relação de tag que nenhum quadro nem o vídeo citam mais
    with get_db() as conn:
        vivas = {t for r in conn.execute("SELECT tags FROM video_keyframe WHERE video_id = ? UNION ALL SELECT tags FROM video WHERE id = ?", (vid, vid))
                 for t in json.loads(r["tags"] or "[]")}
        conn.executemany("DELETE FROM relation WHERE project_id = ? AND subject_type = 'video' AND subject_id = ? "
                         "AND predicate = 'features_element' AND object_type = 'theme' AND object_id = ?",
                         [(project_id, str(vid), t) for t in antigas - vivas])
        conn.commit()
    return gravados


def descartar(lote_id: str) -> Dict[str, Any]:
    return L.descartar(lote_id, TIPO)
