"""Gera a bancada HTML interativa e autocontida de Teste Humano do Estágio 4C (M5 + M9).

Produz em ``evidencias/2026-12-20_4c_teste_humano/``:
  - ``index.html``: página 100% offline (áudios MP3 embutidos em base64) com:
      * Aba 1 (M9): ouvir 30 palavras cortadas no tempo exato via WebAudio (Espaço / C / 1-2-3)
      * Aba 2 (M5): conferir o texto real dos 4 clipes com cálculo ao vivo de WER (S/D/I) e diff
      * Aba 3: exportar ``gabarito_4c.json``, ``resultado_teste_humano_4c.json`` e linhas Markdown
  - ``ABRIR_TESTE_4C.bat``: duplo clique para abrir direto no navegador
  - ``REGENERAR_COM_PARAKEET.bat``: regera a bancada após baixar o Parakeet em Modelos locais

Respeita a invariante I2: nunca baixa nenhum modelo automaticamente.

Uso:
    python scripts/gerar_teste_humano_4c.py
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:
    sys.path.insert(0, str(RAIZ))

from src.config import CONFIG

ROTULOS_CLIPES: Dict[str, str] = {
    "23": "Clipe #23 — Entrevista limpa (~32 s)",
    "31": "Clipe #31 — Entrevista média (~58 s)",
    "25": "Clipe #25 — Bastidor ruidoso (~53 s)",
    "517": "Clipe #517 — Fala sobreposta (~38 s)",
}

DESCRICOES_CLIPES: Dict[str, str] = {
    "23": "Fala clara de estúdio/entrevista. Ótimo para conferir pontuação e corte de sílaba.",
    "31": "Ambiente intermediário. Bom para testar palavras coladas e pequenas pausas.",
    "25": "Bastidor com ruído ambiente. O Parakeet int8 pode perder sílabas aqui.",
    "517": "Mais de uma pessoa falando ao mesmo tempo (teste difícil).",
}

MOTORES_CONHECIDOS: Tuple[str, ...] = (
    "nvidia_parakeet",
    "assemblyai_universal_35",
    "whisper_turbo",
    "whisper",
    "deepgram_nova_3",
    "nvidia_canary",
)

ROTULOS_MOTORES: Dict[str, str] = {
    "nvidia_parakeet": "Parakeet TDT v3 (local)",
    "assemblyai_universal_35": "AssemblyAI Universal-3.5 (nuvem)",
    "whisper_turbo": "Whisper large-v3-turbo (local)",
    "whisper": "Whisper (local)",
    "deepgram_nova_3": "Deepgram Nova-3 (nuvem)",
    "nvidia_canary": "NVIDIA Canary 1B v2 (local)",
}

_ALFANUM_RE = re.compile(r"[0-9A-Za-zÀ-ÿ]+")


def _normalizar_palavra_lista(palavras: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    saida: List[Dict[str, Any]] = []
    for p in palavras:
        texto = str(p.get("word", "")).strip()
        if not texto:
            continue
        ini = float(p.get("start_time", p.get("start", 0.0)))
        fim = float(p.get("end_time", p.get("end", ini)))
        saida.append({
            "word": texto,
            "start_time": round(ini, 4),
            "end_time": round(max(ini, fim), 4),
            "speaker_id": str(p.get("speaker_id", "Desconhecido")),
            "confidence": float(p.get("confidence", 1.0)),
        })
    return saida


def selecionar_palavras_m9(
    clipes: Sequence[Dict[str, Any]],
    total: int = 30,
    min_dur_s: float = 0.06,
) -> Tuple[List[Dict[str, Any]], str, bool]:
    """Seleciona ``total`` palavras distribuídas entre clipes e ao longo do tempo para M9.

    Prefere ``nvidia_parakeet`` se presente em ao menos um clipe; caso contrário,
    usa ``whisper_turbo``, ``whisper`` ou ``assemblyai_universal_35`` (sinalizando
    ``parakeet_disponivel=False``).
    """
    if total <= 0 or not clipes:
        return [], "", False

    ordem_preferencia = ("nvidia_parakeet", "whisper_turbo", "whisper", "assemblyai_universal_35", "deepgram_nova_3", "nvidia_canary")
    motor_m9 = ""
    for cand in ordem_preferencia:
        if any(bool((c.get("motores") or {}).get(cand, {}).get("palavras")) for c in clipes):
            motor_m9 = cand
            break
    if not motor_m9:
        return [], "", False

    parakeet_disponivel = motor_m9 == "nvidia_parakeet"

    # Coleta candidatos elegíveis por clipe mantendo o índice original para o contexto.
    elegiveis_por_clipe: List[Tuple[Dict[str, Any], List[Dict[str, Any]], List[int]]] = []
    for c in clipes:
        dados_m = (c.get("motores") or {}).get(motor_m9) or {}
        pals = dados_m.get("palavras") or []
        if not pals:
            continue
        idxs: List[int] = []
        for idx, p in enumerate(pals):
            ini = float(p.get("start_time", p.get("start", 0.0)))
            fim = float(p.get("end_time", p.get("end", ini)))
            dur = fim - ini
            texto = str(p.get("word", "")).strip()
            letras = "".join(_ALFANUM_RE.findall(texto))
            if dur >= min_dur_s and len(letras) >= 2:
                idxs.append(idx)
        if idxs:
            elegiveis_por_clipe.append((c, pals, idxs))

    if not elegiveis_por_clipe:
        return [], motor_m9, parakeet_disponivel

    # Distribui a cota equilibradamente entre os clipes com candidatos.
    n_clipes = len(elegiveis_por_clipe)
    cota_base = total // n_clipes
    resto = total % n_clipes
    cotas = [cota_base + (1 if i < resto else 0) for i in range(n_clipes)]

    escolhidos: List[Tuple[Dict[str, Any], List[Dict[str, Any]], int]] = []
    sobrando_pool: List[Tuple[Dict[str, Any], List[Dict[str, Any]], int]] = []

    for (c, pals, idxs), cota in zip(elegiveis_por_clipe, cotas):
        if cota <= 0:
            continue
        if len(idxs) <= cota:
            escolhidos_clip = list(idxs)
            restantes_clip: List[int] = []
        else:
            # Amostragem uniforme do início ao fim da linha do tempo do clipe.
            posicoes = sorted({int(round(k * (len(idxs) - 1) / max(1, cota - 1))) for k in range(cota)})
            # Caso arredondamento colida (muito raro), completa com vizinhos livres.
            usados_pos = set(posicoes)
            for pos in range(len(idxs)):
                if len(posicoes) >= cota:
                    break
                if pos not in usados_pos:
                    posicoes.append(pos)
                    usados_pos.add(pos)
            posicoes.sort()
            escolhidos_clip = [idxs[p] for p in posicoes[:cota]]
            escolhidos_set = set(escolhidos_clip)
            restantes_clip = [idx for idx in idxs if idx not in escolhidos_set]

        for idx in escolhidos_clip:
            escolhidos.append((c, pals, idx))
        for idx in restantes_clip:
            sobrando_pool.append((c, pals, idx))

    # Se algum clipe tinha menos palavras que a cota dele, completa do restante.
    if len(escolhidos) < total and sobrando_pool:
        falta = total - len(escolhidos)
        passo = max(1, len(sobrando_pool) / float(falta))
        k = 0
        while len(escolhidos) < total and int(k * passo) < len(sobrando_pool):
            item = sobrando_pool[int(k * passo)]
            if item not in escolhidos:
                escolhidos.append(item)
            k += 1
        if len(escolhidos) < total:
            for item in sobrando_pool:
                if len(escolhidos) >= total:
                    break
                if item not in escolhidos:
                    escolhidos.append(item)

    itens: List[Dict[str, Any]] = []
    for n, (c, pals, idx) in enumerate(escolhidos[:total], 1):
        p = pals[idx]
        antes = " ".join(str(x.get("word", "")).strip() for x in pals[max(0, idx - 3) : idx])
        depois = " ".join(str(x.get("word", "")).strip() for x in pals[idx + 1 : min(len(pals), idx + 4)])
        itens.append({
            "id_item": f"{c['id']}_{idx}",
            "ordem": n,
            "clip_id": str(c["id"]),
            "clip_label": c["label"],
            "index": int(idx),
            "word": str(p["word"]).strip(),
            "start_time": round(float(p["start_time"]), 4),
            "end_time": round(float(p["end_time"]), 4),
            "duracao_s": round(max(0.0, float(p["end_time"]) - float(p["start_time"])), 3),
            "antes": antes,
            "depois": depois,
            "frase_contexto": " ".join(part for part in (antes, f"[{str(p['word']).strip()}]", depois) if part),
        })

    return itens, motor_m9, parakeet_disponivel


def _selecionar_para_motor(
    clipes: Sequence[Dict[str, Any]],
    motor_m9: str,
    total: int,
    min_dur_s: float = 0.06,
) -> List[Dict[str, Any]]:
    elegiveis_por_clipe: List[Tuple[Dict[str, Any], List[Dict[str, Any]], List[int]]] = []
    for c in clipes:
        dados_m = (c.get("motores") or {}).get(motor_m9) or {}
        pals = dados_m.get("palavras") or []
        if not pals:
            continue
        idxs: List[int] = []
        for idx, p in enumerate(pals):
            ini = float(p.get("start_time", p.get("start", 0.0)))
            fim = float(p.get("end_time", p.get("end", ini)))
            dur = fim - ini
            texto = str(p.get("word", "")).strip()
            letras = "".join(_ALFANUM_RE.findall(texto))
            if dur >= min_dur_s and len(letras) >= 2:
                idxs.append(idx)
        if idxs:
            elegiveis_por_clipe.append((c, pals, idxs))

    if not elegiveis_por_clipe:
        return []

    n_clipes = len(elegiveis_por_clipe)
    cota_base = total // n_clipes
    resto = total % n_clipes
    cotas = [cota_base + (1 if i < resto else 0) for i in range(n_clipes)]

    escolhidos: List[Tuple[Dict[str, Any], List[Dict[str, Any]], int]] = []
    sobrando_pool: List[Tuple[Dict[str, Any], List[Dict[str, Any]], int]] = []

    for (c, pals, idxs), cota in zip(elegiveis_por_clipe, cotas):
        if cota <= 0:
            continue
        if len(idxs) <= cota:
            escolhidos_clip = list(idxs)
            restantes_clip: List[int] = []
        else:
            posicoes = sorted({int(round(k * (len(idxs) - 1) / max(1, cota - 1))) for k in range(cota)})
            usados_pos = set(posicoes)
            for pos in range(len(idxs)):
                if len(posicoes) >= cota:
                    break
                if pos not in usados_pos:
                    posicoes.append(pos)
                    usados_pos.add(pos)
            posicoes.sort()
            escolhidos_clip = [idxs[p] for p in posicoes[:cota]]
            escolhidos_set = set(escolhidos_clip)
            restantes_clip = [idx for idx in idxs if idx not in escolhidos_set]

        for idx in escolhidos_clip:
            escolhidos.append((c, pals, idx))
        for idx in restantes_clip:
            sobrando_pool.append((c, pals, idx))

    if len(escolhidos) < total and sobrando_pool:
        falta = total - len(escolhidos)
        passo = max(1, len(sobrando_pool) / float(falta))
        k = 0
        while len(escolhidos) < total and int(k * passo) < len(sobrando_pool):
            item = sobrando_pool[int(k * passo)]
            if item not in escolhidos:
                escolhidos.append(item)
            k += 1
        if len(escolhidos) < total:
            for item in sobrando_pool:
                if len(escolhidos) >= total:
                    break
                if item not in escolhidos:
                    escolhidos.append(item)

    itens: List[Dict[str, Any]] = []
    for n, (c, pals, idx) in enumerate(escolhidos[:total], 1):
        p = pals[idx]
        antes = " ".join(str(x.get("word", "")).strip() for x in pals[max(0, idx - 3) : idx])
        depois = " ".join(str(x.get("word", "")).strip() for x in pals[idx + 1 : min(len(pals), idx + 4)])
        itens.append({
            "id_item": f"{c['id']}_{idx}",
            "ordem": n,
            "clip_id": str(c["id"]),
            "clip_label": c["label"],
            "index": int(idx),
            "word": str(p["word"]).strip(),
            "start_time": round(float(p["start_time"]), 4),
            "end_time": round(float(p["end_time"]), 4),
            "duracao_s": round(max(0.0, float(p["end_time"]) - float(p["start_time"])), 3),
            "antes": antes,
            "depois": depois,
            "frase_contexto": " ".join(part for part in (antes, f"[{str(p['word']).strip()}]", depois) if part),
        })
    return itens


def selecionar_palavras_m9_por_motor(
    clipes: Sequence[Dict[str, Any]],
    total: int = 30,
    min_dur_s: float = 0.06,
) -> Dict[str, List[Dict[str, Any]]]:
    """Seleciona até ``total`` palavras M9 para cada motor presente nos clipes."""
    if total <= 0 or not clipes:
        return {}
    ordem_preferencia = ("nvidia_parakeet", "assemblyai_universal_35", "whisper_turbo", "whisper", "deepgram_nova_3", "nvidia_canary")
    por_motor: Dict[str, List[Dict[str, Any]]] = {}
    for cand in ordem_preferencia:
        if any(bool((c.get("motores") or {}).get(cand, {}).get("palavras")) for c in clipes):
            itens = _selecionar_para_motor(clipes, cand, total=total, min_dur_s=min_dur_s)
            if itens:
                por_motor[cand] = itens
    return por_motor


def _tentar_rodar_parakeet(ids: Sequence[str], cache_dir: Path) -> bool:
    """Roda o Parakeet nos MP3s sem cache apenas se já estiver baixado localmente."""
    try:
        from src.services import modelos_locais as ML
        from src.transcription import motores
    except Exception:
        return False

    modelo = ML.CATALOGO.get("parakeet_tdt_v3_int8")
    if modelo is None:
        return False
    pacotes_ok, _ = ML._pacotes_ok(modelo)
    if not pacotes_ok or not ML.baixado(modelo):
        return False

    gerou_ou_tinha = False
    for vid in ids:
        mp3 = cache_dir / f"{vid}.mp3"
        destino = cache_dir / f"{vid}_nvidia_parakeet.json"
        if destino.is_file():
            gerou_ou_tinha = True
            continue
        if not mp3.is_file():
            continue
        try:
            plano = motores.resolver_motores(motores.MOTOR_PARAKEET, "none", "pt")
            r = motores.transcrever_parakeet(mp3, plano, motores.OpcoesASR(idioma="pt", diarizar=False))
            payload = {
                "motor": motores.MOTOR_PARAKEET,
                "modelo": r.modelo_usado,
                "palavras": r.palavras,
                "avisos": r.avisos,
            }
            if r.pico_ram_mb is not None:
                payload["pico_ram_mb"] = r.pico_ram_mb
            destino.write_text(json.dumps(payload, ensure_ascii=False, indent=1), encoding="utf-8")
            gerou_ou_tinha = True
        except Exception as e:
            print(f"[aviso] Falha ao transcrever #{vid} com Parakeet: {e}")
    return gerou_ou_tinha


def _carregar_clipes_meta(cache_dir: Path, rotulos_json: Optional[Path] = None) -> Dict[str, Dict[str, str]]:
    alvo = rotulos_json
    if alvo is None:
        candidato = cache_dir / "clipes_meta.json"
        if candidato.is_file():
            alvo = candidato
    if alvo is None or not Path(alvo).is_file():
        return {}
    try:
        bruto = json.loads(Path(alvo).read_text(encoding="utf-8"))
        if isinstance(bruto, dict):
            return {str(k): v for k, v in bruto.items() if isinstance(v, dict)}
    except Exception as e:
        print(f"[aviso] Não consegui ler metadados {alvo}: {e}")
    return {}


def preparar_cache_entrevistas(especs: Sequence[str], cache_dir: Path) -> List[str]:
    """Extrai trechos limpos (128 kbps) dos proxies do SQLite para comparação justa Parakeet × AssemblyAI."""
    import sqlite3
    import subprocess

    cache_dir.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(CONFIG.DB_PATH))
    conn.row_factory = sqlite3.Row
    meta: Dict[str, Dict[str, str]] = {}
    ids_gerados: List[str] = []

    try:
        for espec in especs:
            partes = [x.strip() for x in str(espec).split(":")]
            if not partes or not partes[0]:
                continue
            vid = partes[0]
            offset_s = float(partes[1]) if len(partes) >= 2 and partes[1] else 30.0
            dur_s = float(partes[2]) if len(partes) >= 3 and partes[2] else 45.0
            fim_s = offset_s + dur_s

            proxy = CONFIG.PROXIES_DIR / f"proxy_vid_{vid}.mp4"
            if not proxy.is_file():
                raise FileNotFoundError(f"Proxy não encontrado para vídeo #{vid}: {proxy}")

            vrow = conn.execute("SELECT filename, title FROM video WHERE id = ?", (int(vid),)).fetchone()
            fname = (vrow["filename"] if vrow else f"video_{vid}") or f"video_{vid}"

            mp3_dest = cache_dir / f"{vid}.mp3"
            subprocess.run(
                [
                    "ffmpeg", "-nostdin", "-v", "error", "-y",
                    "-ss", f"{offset_s:.3f}", "-i", str(proxy), "-t", f"{dur_s:.3f}",
                    "-ac", "1", "-ar", "44100", "-b:a", "128k", str(mp3_dest),
                ],
                check=True,
            )

            rows = conn.execute(
                "SELECT word, start_time, end_time, speaker_id, confidence "
                "FROM transcript WHERE video_id = ? AND start_time >= ? AND start_time <= ? "
                "ORDER BY start_time",
                (int(vid), offset_s, fim_s),
            ).fetchall()
            palavras = []
            for r in rows:
                ini = max(0.0, float(r["start_time"]) - offset_s)
                fim = max(ini, min(dur_s, float(r["end_time"]) - offset_s))
                palavras.append({
                    "word": str(r["word"]),
                    "start_time": round(ini, 4),
                    "end_time": round(fim, 4),
                    "speaker_id": str(r["speaker_id"] or "Desconhecido"),
                    "confidence": float(r["confidence"] if r["confidence"] is not None else 1.0),
                })

            aai_dest = cache_dir / f"{vid}_assemblyai_universal_35.json"
            aai_dest.write_text(
                json.dumps(
                    {
                        "motor": "assemblyai_universal_35",
                        "modelo": "transcript_sqlite (AssemblyAI)",
                        "duracao_s": round(dur_s, 3),
                        "offset_original_s": round(offset_s, 3),
                        "palavras": palavras,
                    },
                    ensure_ascii=False,
                    indent=1,
                ),
                encoding="utf-8",
            )

            # Remove cache antigo do Parakeet se o trecho tiver mudado (garante reprocessamento fiel).
            pk_dest = cache_dir / f"{vid}_nvidia_parakeet.json"
            if pk_dest.is_file():
                pk_dest.unlink()

            nome_curto = Path(fname).stem.replace("entrevista-", "").replace("-", " ").title()
            meta[vid] = {
                "label": f"Clipe #{vid} — Entrevista {nome_curto} ({int(offset_s)}–{int(fim_s)} s · 128 kbps)",
                "descricao": f"Entrevista microfonada ({fname}) · trecho {int(offset_s)}s–{int(fim_s)}s em MP3 128 kbps mono.",
            }
            ids_gerados.append(vid)
    finally:
        conn.close()

    (cache_dir / "clipes_meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return ids_gerados


def _carregar_clipes(
    ids: Sequence[str],
    cache_dir: Path,
    rotulos_json: Optional[Path] = None,
) -> List[Dict[str, Any]]:
    meta_custom = _carregar_clipes_meta(cache_dir, rotulos_json=rotulos_json)
    clipes: List[Dict[str, Any]] = []
    for raw_id in ids:
        vid = str(raw_id).strip()
        if not vid:
            continue
        mp3 = cache_dir / f"{vid}.mp3"
        if not mp3.is_file():
            print(f"[aviso] Áudio ausente: {mp3}")
            continue
        audio_b64 = base64.b64encode(mp3.read_bytes()).decode("ascii")
        motores_dados: Dict[str, Dict[str, Any]] = {}
        for m in MOTORES_CONHECIDOS:
            arq = cache_dir / f"{vid}_{m}.json"
            if not arq.is_file():
                continue
            try:
                bruto = json.loads(arq.read_text(encoding="utf-8"))
            except Exception:
                continue
            pals = _normalizar_palavra_lista(bruto.get("palavras") or [])
            texto = " ".join(p["word"] for p in pals)
            motores_dados[m] = {
                "motor": m,
                "rotulo": ROTULOS_MOTORES.get(m, m),
                "modelo": bruto.get("modelo") or m,
                "segundos": bruto.get("segundos"),
                "texto": texto,
                "palavras": pals,
            }
        # Sugestão inicial para o gabarito M5: AssemblyAI > Whisper turbo > primeiro disponível
        sugestao_motor = ""
        for pref in ("assemblyai_universal_35", "whisper_turbo", "whisper", "nvidia_parakeet", "deepgram_nova_3"):
            if pref in motores_dados and motores_dados[pref]["texto"]:
                sugestao_motor = pref
                break
        if not sugestao_motor and motores_dados:
            sugestao_motor = next(iter(motores_dados))

        mc = meta_custom.get(vid) or {}
        clipes.append({
            "id": vid,
            "label": mc.get("label") or ROTULOS_CLIPES.get(vid, f"Clipe #{vid}"),
            "descricao": mc.get("descricao") or DESCRICOES_CLIPES.get(vid, "Clipe de áudio da amostra de comparação ASR."),
            "audio_data_url": f"data:audio/mpeg;base64,{audio_b64}",
            "motores": motores_dados,
            "sugestao_motor": sugestao_motor,
            "sugestao_texto": motores_dados[sugestao_motor]["texto"] if sugestao_motor else "",
        })
    return clipes


def _render_html(payload: Dict[str, Any]) -> str:
    import html as _html
    # Evita quebrar </script> caso algum texto contenha a sequência literal.
    dados_json = json.dumps(payload, ensure_ascii=False).replace("</", "<\\/")
    titulo_esc = _html.escape(str(payload.get("titulo") or "Teste Humano 4C — Parakeet & Qualidade de Corte"))
    return f"""<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{titulo_esc}</title>
<style>
  :root {{
    --bg: #121417;
    --panel: #1a1d21;
    --panel-2: #22262c;
    --border: #30363d;
    --text: #e6edf3;
    --muted: #9aa4b2;
    --accent: #3b82f6;
    --accent-soft: rgba(59, 130, 246, 0.16);
    --ok: #22c55e;
    --ok-soft: rgba(34, 197, 94, 0.16);
    --warn: #f59e0b;
    --warn-soft: rgba(245, 158, 11, 0.16);
    --bad: #ef4444;
    --bad-soft: rgba(239, 68, 68, 0.16);
    --radius: 6px;
  }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font-family: "Segoe UI", system-ui, -apple-system, sans-serif;
    line-height: 1.45;
  }}
  .wrap {{ max-width: 1120px; margin: 0 auto; padding: 20px 20px 64px; }}
  header {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 18px 20px;
    margin-bottom: 14px;
  }}
  h1 {{ margin: 0 0 6px; font-size: 20px; font-weight: 650; }}
  .sub {{ margin: 0; color: var(--muted); font-size: 13px; }}
  .steps {{
    display: grid;
    grid-template-columns: repeat(3, 1fr);
    gap: 10px;
    margin-top: 14px;
  }}
  .step {{
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 12px;
    font-size: 12.5px;
  }}
  .step strong {{ display: block; color: var(--text); margin-bottom: 2px; }}
  .step span {{ color: var(--muted); }}
  .progress-row {{
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 14px;
    font-size: 12.5px;
    color: var(--muted);
  }}
  .bar {{
    flex: 1;
    height: 8px;
    background: #0d1013;
    border: 1px solid var(--border);
    border-radius: 99px;
    overflow: hidden;
  }}
  .bar > i {{
    display: block;
    height: 100%;
    width: 0%;
    background: var(--ok);
    transition: width 0.2s ease;
  }}
  .banner {{
    border-radius: var(--radius);
    padding: 12px 14px;
    margin-bottom: 14px;
    font-size: 13px;
    border: 1px solid var(--warn);
    background: var(--warn-soft);
    color: #fde68a;
  }}
  .banner.ok {{
    border-color: var(--ok);
    background: var(--ok-soft);
    color: #bbf7d0;
  }}
  .tabs {{
    display: flex;
    gap: 6px;
    margin-bottom: 14px;
    flex-wrap: wrap;
  }}
  .tab {{
    background: var(--panel);
    color: var(--muted);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 16px;
    font-size: 13.5px;
    font-weight: 600;
    cursor: pointer;
  }}
  .tab.active {{
    background: var(--accent-soft);
    color: #dbeafe;
    border-color: var(--accent);
  }}
  .pane {{ display: none; }}
  .pane.active {{ display: block; }}
  .card {{
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 16px 18px;
    margin-bottom: 14px;
  }}
  .row {{ display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }}
  .spacer {{ flex: 1; }}
  button, .btn {{
    background: var(--panel-2);
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 8px 13px;
    font-size: 13px;
    cursor: pointer;
    font-weight: 500;
  }}
  button:hover {{ border-color: #586372; }}
  button.primary {{ background: var(--accent); border-color: var(--accent); color: #fff; font-weight: 600; }}
  button.ok {{ background: var(--ok-soft); border-color: var(--ok); color: #bbf7d0; font-weight: 600; }}
  button.warn {{ background: var(--warn-soft); border-color: var(--warn); color: #fde68a; font-weight: 600; }}
  button.bad {{ background: var(--bad-soft); border-color: var(--bad); color: #fecaca; font-weight: 600; }}
  button.big {{ padding: 11px 16px; font-size: 14px; }}
  button.selected.ok {{ background: var(--ok); color: #06210f; }}
  button.selected.warn {{ background: var(--warn); color: #241602; }}
  button.selected.bad {{ background: var(--bad); color: #2b0707; }}
  button.ghost {{ background: transparent; color: var(--muted); }}
  select, textarea, input[type="text"] {{
    background: #0f1216;
    color: var(--text);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 7px 10px;
    font-family: inherit;
    font-size: 13px;
  }}
  textarea {{
    width: 100%;
    min-height: 110px;
    resize: vertical;
    line-height: 1.5;
    font-size: 14px;
  }}
  .pill {{
    display: inline-block;
    padding: 2px 8px;
    border-radius: 99px;
    font-size: 11.5px;
    font-weight: 600;
    border: 1px solid var(--border);
    background: var(--panel-2);
    color: var(--muted);
  }}
  .pill.ok {{ border-color: var(--ok); color: #86efac; background: var(--ok-soft); }}
  .pill.warn {{ border-color: var(--warn); color: #fcd34d; background: var(--warn-soft); }}
  .pill.bad {{ border-color: var(--bad); color: #fca5a5; background: var(--bad-soft); }}
  .focus-word {{
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 18px;
    margin: 12px 0;
    text-align: center;
  }}
  .ctx {{ font-size: 17px; color: var(--muted); margin: 8px 0 4px; }}
  .ctx mark {{
    background: var(--accent-soft);
    color: #fff;
    border: 1px solid var(--accent);
    border-radius: 4px;
    padding: 2px 8px;
    font-weight: 700;
    font-size: 21px;
  }}
  .meta-line {{ color: var(--muted); font-size: 12px; margin-bottom: 12px; }}
  .grid-items {{
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(175px, 1fr));
    gap: 8px;
    margin-top: 12px;
  }}
  .chip {{
    text-align: left;
    padding: 8px 10px;
    font-size: 12.5px;
    background: var(--panel-2);
    border: 1px solid var(--border);
    border-radius: var(--radius);
    cursor: pointer;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }}
  .chip.current {{ border-color: var(--accent); background: var(--accent-soft); }}
  .chip.v-limpo {{ border-left: 3px solid var(--ok); }}
  .chip.v-borda {{ border-left: 3px solid var(--warn); }}
  .chip.v-errada {{ border-left: 3px solid var(--bad); }}
  .chip.v-audio_ruim {{ border-left: 3px solid #9aa4b2; }}
  button.muted-vote {{ background: rgba(154, 164, 178, 0.16); border-color: #6b7280; color: #e5e7eb; font-weight: 600; }}
  button.selected.muted-vote {{ background: #9aa4b2; color: #111827; }}
  .chip small {{ color: var(--muted); font-size: 11px; }}
  table {{ width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12.5px; }}
  th, td {{ border: 1px solid var(--border); padding: 6px 8px; text-align: left; }}
  th {{ background: var(--panel-2); color: var(--muted); font-weight: 600; }}
  .diff-box {{
    background: #0f1216;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 12px;
    margin-top: 8px;
    font-size: 13px;
    line-height: 1.7;
  }}
  .d-eq {{ color: #cbd5e1; }}
  .d-sub {{ background: var(--warn-soft); color: #fde68a; padding: 1px 4px; border-radius: 3px; }}
  .d-del {{ background: var(--bad-soft); color: #fca5a5; text-decoration: line-through; padding: 1px 4px; border-radius: 3px; }}
  .d-ins {{ background: var(--accent-soft); color: #93c5fd; padding: 1px 4px; border-radius: 3px; }}
  audio {{ width: 100%; margin: 8px 0; }}
  .muted {{ color: var(--muted); font-size: 12.5px; }}
  .checklist li {{ margin-bottom: 8px; font-size: 13.5px; }}
  code {{
    background: #0f1216;
    border: 1px solid var(--border);
    border-radius: 4px;
    padding: 1px 5px;
    font-size: 12px;
  }}
  pre {{
    background: #0f1216;
    border: 1px solid var(--border);
    border-radius: var(--radius);
    padding: 10px 12px;
    overflow-x: auto;
    font-size: 12px;
    white-space: pre-wrap;
  }}
  @media (max-width: 780px) {{
    .steps {{ grid-template-columns: 1fr; }}
  }}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>{titulo_esc}</h1>
    <p class="sub">Bancada 100% offline com os áudios já embutidos. Tudo fica salvo automaticamente neste navegador.</p>
    <div class="steps">
      <div class="step"><strong>1. Ouvir 30 palavras (M9 · ~3 min)</strong><span>Aperte <code>Espaço</code> e diga se o corte pegou a palavra limpa ou comeu sílaba.</span></div>
      <div class="step"><strong>2. Conferir 4 textos (M5 · ~6 min)</strong><span>Já vem preenchido com a AssemblyAI — só corrija o que divergir do áudio.</span></div>
      <div class="step"><strong>3. Baixar e colar</strong><span>Exporte o JSON do gabarito e copie as linhas prontas para <code>MEDICAO_PARAKEET.md</code>.</span></div>
    </div>
    <div class="progress-row">
      <span id="prog-label">Progresso geral: 0%</span>
      <div class="bar"><i id="prog-bar"></i></div>
      <button class="ghost" id="btn-reset" title="Apagar todas as marcações salvas neste navegador">Limpar marcações</button>
    </div>
  </header>

  <div id="parakeet-banner" class="banner"></div>

  <nav class="tabs" role="tablist">
    <button class="tab active" data-tab="m9">1. M9 — Ouvir 30 palavras (<span id="tab-m9-count">0/30</span>)</button>
    <button class="tab" data-tab="m5">2. M5 — Conferir 4 clipes (<span id="tab-m5-count">0/4</span>)</button>
    <button class="tab" data-tab="export">3. Salvar resultado &amp; Roteiro no Editor</button>
  </nav>

  <!-- ABA 1: M9 -->
  <section id="pane-m9" class="pane active">
    <div class="card">
      <div class="row" style="margin-bottom:8px;">
        <label class="muted"><strong>Motor avaliado:</strong>
          <select id="m9-select-motor"></select>
        </label>
        <span class="spacer"></span>
        <strong id="m9-score">Avaliadas: 0 / 0 · Limpas: 0 / 0 válidas · Meta: ≥ 90%</strong>
      </div>
      <div class="row">
        <label class="muted">Clipe:
          <select id="m9-filter-clip"><option value="all">Todos</option></select>
        </label>
        <label class="muted">Status:
          <select id="m9-filter-status">
            <option value="all">Todos</option>
            <option value="pendente">Pendentes</option>
            <option value="limpo">Limpas</option>
            <option value="borda">Comeu sílaba/borda</option>
            <option value="errada">Transcrição errada</option>
            <option value="audio_ruim">Áudio ruim / ininteligível</option>
          </select>
        </label>
        <label class="muted"><input type="checkbox" id="m9-auto-next" checked> Avançar automático</label>
      </div>
      <div id="m9-focus" class="focus-word"></div>
      <div id="m9-status-audio" class="muted" style="text-align:center;min-height:18px;"></div>
      <div class="muted" style="margin-top:6px;">
        Atalhos: <code>Espaço</code> toca só a palavra · <code>C</code> toca com contexto (±0,5 s) · <code>1</code> limpa · <code>2</code> comeu borda · <code>3</code> transcrição errada · <code>4</code> áudio ruim (não penaliza o motor) · <code>←</code>/<code>→</code> navega.
      </div>
      <div id="m9-grid" class="grid-items"></div>
    </div>
  </section>

  <!-- ABA 2: M5 -->
  <section id="pane-m5" class="pane">
    <div class="card">
      <p style="margin:0;font-size:13.5px;">
        <strong>Como fazer sem trabalho:</strong> o texto já começa preenchido com a sugestão da <strong>AssemblyAI</strong>. Aperte <strong>▶</strong>, ouça em <code>1×</code> (ou <code>0,75×</code> nos trechos rápidos) e corrija <strong>só o que você ouvir diferente</strong>. A tabela de erro (WER, S/D/I) atualiza na hora.
      </p>
    </div>
    <div id="m5-list"></div>
  </section>

  <!-- ABA 3: EXPORTAR & EDITOR -->
  <section id="pane-export" class="pane">
    <div class="card">
      <h2 style="margin:0 0 8px;font-size:16px;">Exportar resultados</h2>
      <div class="row" style="margin-bottom:10px;">
        <button class="primary" id="btn-dl-gabarito">⬇ Salvar gabarito M5 (<code>gabarito_4c.json</code>)</button>
        <button id="btn-dl-completo">⬇ Salvar relatório completo M5 + M9 (<code>resultado_teste_humano_4c.json</code>)</button>
        <button id="btn-copy-json">📋 Copiar JSON completo (M5 + M9)</button>
        <button class="ok" id="btn-copy-md">📋 Copiar linhas prontas para <code>docs/MEDICAO_PARAKEET.md</code></button>
      </div>
      <p class="muted" style="margin:0 0 8px;">Dica: em páginas abertas direto do disco (<code>file://</code>), o Chrome pode bloquear um segundo download automático seguido. Se isso acontecer, use <strong>📋 Copiar JSON completo</strong> ou recarregue (<code>F5</code>) — nada se perde porque tudo fica salvo no navegador.</p>
      <div id="export-feedback" class="muted" style="min-height:18px;margin-bottom:8px;"></div>
      <p class="muted" style="margin:6px 0 4px;">Prévia do Markdown pronto para <code>docs/MEDICAO_PARAKEET.md</code>:</p>
      <pre id="md-preview"></pre>
      <p class="muted" style="margin:10px 0 0;">
        Depois de baixar <code>gabarito_4c.json</code>, você pode conferir todos os motores via CLI:
        <code>python scripts/asr_comparar.py --ids 23,31,25,517 --gabarito gabarito_4c.json --motores assemblyai_universal_35,nvidia_parakeet,whisper_turbo --tempo</code>
      </p>
    </div>
    <div class="card">
      <h2 style="margin:0 0 8px;font-size:16px;">Roteiro rápido no Editor CapIAu (3 passos)</h2>
      <ol class="checklist">
        <li><strong>Conferir Parakeet em Configurações &gt; Modelos locais:</strong> veja o card <em>NVIDIA Parakeet TDT 0.6B v3</em>, o tamanho (670 MB) e os créditos <code>CC-BY-4.0</code>. Se quiser medir o Parakeet neste PC, clique em <em>Baixar</em> e depois dê duplo clique em <code>REGENERAR_COM_PARAKEET.bat</code>.</li>
        <li><strong>Editar uma fala no Inspetor de Transcrição:</strong> troque 1 ou 2 palavras no meio de uma frase e salve — o realinhamento <code>lcs_energia</code> mantém os tempos das palavras vizinhas intactos.</li>
        <li><strong>Conferir o selo âmbar <code>FALA SOBREPOSTA</code> no Índice de Sequência:</strong> abra o Índice em uma sequência com entrevistas com vozes cruzadas; só os trechos realmente sobrepostos devem acender o selo âmbar (não o turno longo inteiro).</li>
      </ol>
    </div>
  </section>
</div>

<script>
const DADOS = {dados_json};
const STORAGE_KEY = DADOS.storage_key || "capiau_teste_humano_4c_v1";

function carregarEstado() {{
  let st = {{ m9_por_motor: {{}}, m9_idx_por_motor: {{}}, m5: {{}}, m5_ok: {{}} }};
  try {{
    const bruto = localStorage.getItem(STORAGE_KEY);
    if (bruto) {{
      const parsed = JSON.parse(bruto);
      st = Object.assign(st, parsed || {{}});
      if (!st.m9_por_motor || typeof st.m9_por_motor !== "object") st.m9_por_motor = {{}};
      if (!st.m9_idx_por_motor || typeof st.m9_idx_por_motor !== "object") st.m9_idx_por_motor = {{}};
      // Migra votos legados de ESTADO.m9 (prévia whisper_turbo) sem misturar com o Parakeet.
      if (parsed && parsed.m9 && typeof parsed.m9 === "object" && Object.keys(parsed.m9).length > 0) {{
        const chaveLegado = "whisper_turbo";
        if (!st.m9_por_motor[chaveLegado]) {{
          st.m9_por_motor[chaveLegado] = Object.assign({{}}, parsed.m9);
          st.m9_idx_por_motor[chaveLegado] = Number(parsed.m9_idx) || 0;
        }}
        delete st.m9;
        delete st.m9_idx;
      }}
    }}
  }} catch (_) {{}}
  const motorInicial = DADOS.motor_m9 || "padrao";
  if (!st.m9_por_motor[motorInicial]) st.m9_por_motor[motorInicial] = {{}};
  if (st.m9_idx_por_motor[motorInicial] === undefined) st.m9_idx_por_motor[motorInicial] = 0;
  return st;
}}

const ESTADO = carregarEstado();
let MOTOR_M9_ATIVO = DADOS.motor_m9 || "padrao";
function m9ItensAtuais() {{
  if (DADOS.m9_itens_por_motor && Array.isArray(DADOS.m9_itens_por_motor[MOTOR_M9_ATIVO])) {{
    return DADOS.m9_itens_por_motor[MOTOR_M9_ATIVO];
  }}
  return DADOS.m9_itens || [];
}}
function m9MapaAtual() {{
  if (!ESTADO.m9_por_motor[MOTOR_M9_ATIVO]) ESTADO.m9_por_motor[MOTOR_M9_ATIVO] = {{}};
  return ESTADO.m9_por_motor[MOTOR_M9_ATIVO];
}}
function m9IdxAtual() {{
  return Number(ESTADO.m9_idx_por_motor[MOTOR_M9_ATIVO]) || 0;
}}
function setM9IdxAtual(idx) {{
  ESTADO.m9_idx_por_motor[MOTOR_M9_ATIVO] = idx;
}}
// Se um gabarito_4c.json foi carregado na geração da página, pré-preenche clipes ainda não editados localmente.
if (DADOS.gabarito_inicial) {{
  for (const [cid, txt] of Object.entries(DADOS.gabarito_inicial)) {{
    if (ESTADO.m5[cid] === undefined && typeof txt === "string") {{
      ESTADO.m5[cid] = txt;
      if (ESTADO.m5_ok[cid] === undefined && txt.trim()) ESTADO.m5_ok[cid] = true;
    }}
  }}
}}
function salvarEstado() {{
  try {{ localStorage.setItem(STORAGE_KEY, JSON.stringify(ESTADO)); }} catch (_) {{}}
  atualizarProgressoGeral();
}}

// -- Normalização e WER (idênticos a scripts/asr_comparar.py) --
function normalizarTokens(texto) {{
  const semAcento = String(texto || "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\\u0300-\\u036f]/g, "");
  return semAcento.match(/[a-z0-9]+/g) || [];
}}

function werDetalhado(refArr, hipArr) {{
  const n = refArr.length;
  const m = hipArr.length;
  if (n === 0) {{
    return {{ wer: m === 0 ? 0 : 1, S: 0, D: 0, I: m, N: 0, ops: [] }};
  }}
  const dp = Array.from({{ length: n + 1 }}, () => new Array(m + 1));
  for (let i = 0; i <= n; i++) dp[i][0] = [i, 0, i, 0];
  for (let j = 0; j <= m; j++) dp[0][j] = [j, 0, 0, j];
  const melhor = (a, b) => {{
    for (let k = 0; k < 4; k++) if (a[k] !== b[k]) return a[k] < b[k] ? a : b;
    return a;
  }};
  for (let i = 1; i <= n; i++) {{
    for (let j = 1; j <= m; j++) {{
      const subC = refArr[i - 1] === hipArr[j - 1] ? 0 : 1;
      const s = [dp[i - 1][j - 1][0] + subC, dp[i - 1][j - 1][1] + subC, dp[i - 1][j - 1][2], dp[i - 1][j - 1][3]];
      const d = [dp[i - 1][j][0] + 1, dp[i - 1][j][1], dp[i - 1][j][2] + 1, dp[i - 1][j][3]];
      const ins = [dp[i][j - 1][0] + 1, dp[i][j - 1][1], dp[i][j - 1][2], dp[i][j - 1][3] + 1];
      dp[i][j] = melhor(melhor(s, d), ins);
    }}
  }}
  const [dist, S, D, I] = dp[n][m];
  return {{ wer: dist / n, S, D, I, N: n, dp }};
}}

function diffTokens(refArr, hipArr) {{
  const {{ dp }} = werDetalhado(refArr, hipArr);
  if (!dp) return [];
  const out = [];
  let i = refArr.length, j = hipArr.length;
  while (i > 0 || j > 0) {{
    if (i > 0 && j > 0) {{
      const subC = refArr[i - 1] === hipArr[j - 1] ? 0 : 1;
      const cur = dp[i][j];
      const prev = dp[i - 1][j - 1];
      if (cur[0] === prev[0] + subC && cur[1] === prev[1] + subC && cur[2] === prev[2] && cur[3] === prev[3]) {{
        out.push(subC === 0 ? {{ t: "eq", v: refArr[i - 1] }} : {{ t: "sub", r: refArr[i - 1], h: hipArr[j - 1] }});
        i--; j--; continue;
      }}
    }}
    if (i > 0) {{
      const cur = dp[i][j];
      const prev = dp[i - 1][j];
      if (cur[0] === prev[0] + 1 && cur[2] === prev[2] + 1) {{
        out.push({{ t: "del", r: refArr[i - 1] }});
        i--; continue;
      }}
    }}
    out.push({{ t: "ins", h: hipArr[j - 1] }});
    j--;
  }}
  return out.reverse();
}}

// -- WebAudio para corte preciso na Aba M9 --
let audioCtx = null;
const bufferCache = new Map();
let fonteAtual = null;

function pararAudioM9() {{
  if (fonteAtual) {{
    try {{ fonteAtual.stop(); }} catch (_) {{}}
    fonteAtual = null;
  }}
}}

async function obterBuffer(clipId) {{
  if (bufferCache.has(clipId)) return bufferCache.get(clipId);
  const clip = DADOS.clipes.find(c => String(c.id) === String(clipId));
  if (!clip) throw new Error("Clipe não encontrado: " + clipId);
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === "suspended") await audioCtx.resume();
  const base64 = clip.audio_data_url.split(",")[1];
  const binStr = atob(base64);
  const bytes = new Uint8Array(binStr.length);
  for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
  const buf = await audioCtx.decodeAudioData(bytes.buffer.slice(0));
  bufferCache.set(clipId, buf);
  return buf;
}}

async function tocarTrecho(clipId, iniS, fimS, label) {{
  const statusEl = document.getElementById("m9-status-audio");
  try {{
    pararAudioM9();
    statusEl.textContent = "Carregando áudio…";
    const buf = await obterBuffer(clipId);
    const inicio = Math.max(0, Math.min(buf.duration - 0.02, iniS));
    const fim = Math.max(inicio + 0.02, Math.min(buf.duration, fimS));
    const src = audioCtx.createBufferSource();
    src.buffer = buf;
    src.connect(audioCtx.destination);
    fonteAtual = src;
    statusEl.textContent = `Tocando ${{label}}: ${{inicio.toFixed(2)}}s → ${{fim.toFixed(2)}}s (${{(fim - inicio).toFixed(2)}}s)`;
    src.onended = () => {{
      if (fonteAtual === src) {{
        fonteAtual = null;
        statusEl.textContent = "";
      }}
    }};
    src.start(0, inicio, fim - inicio);
  }} catch (e) {{
    statusEl.textContent = "Erro ao tocar áudio: " + e.message;
  }}
}}

function escapeHtml(s) {{
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}}

// -- Banner de status do Parakeet --
function renderBanner() {{
  const el = document.getElementById("parakeet-banner");
  if (DADOS.parakeet_disponivel) {{
    el.className = "banner ok";
    el.innerHTML = "✅ <strong>Parakeet TDT v3 detectado neste PC!</strong> As 30 palavras da Aba 1 (M9) vieram diretamente do <code>nvidia_parakeet</code>.";
  }} else {{
    el.className = "banner";
    const nomeFallback = DADOS.motor_m9_rotulo || DADOS.motor_m9 || "motor disponível";
    el.innerHTML = `⚠️ <strong>O Parakeet (670 MB) ainda não está baixado neste computador.</strong> ` +
      `A <strong>Aba 2 (M5 — Gabarito Humano)</strong> já pode ser feita hoje (vale para todos os motores!). ` +
      `Na Aba 1 (M9), as 30 palavras abaixo estão usando <strong>${{escapeHtml(nomeFallback)}}</strong> como prévia. ` +
      `Quando baixar o Parakeet em <em>Configurações &gt; Modelos locais</em>, dê duplo clique em <code>REGENERAR_COM_PARAKEET.bat</code> para carregar as palavras reais dele.`;
  }}
}}

// -- Aba M9 --
function itensM9Filtrados() {{
  const fClip = document.getElementById("m9-filter-clip").value;
  const fSt = document.getElementById("m9-filter-status").value;
  const mapa = m9MapaAtual();
  return m9ItensAtuais().filter(it => {{
    if (fClip !== "all" && String(it.clip_id) !== fClip) return false;
    const v = mapa[it.id_item] || "pendente";
    if (fSt !== "all" && v !== fSt) return false;
    return true;
  }});
}}

function itemM9Atual() {{
  const lista = m9ItensAtuais();
  if (!lista.length) return null;
  const idx = Math.max(0, Math.min(lista.length - 1, m9IdxAtual()));
  setM9IdxAtual(idx);
  return lista[idx];
}}

function renderM9() {{
  const lista = m9ItensAtuais();
  const mapa = m9MapaAtual();
  const total = lista.length;
  let avaliadas = 0, limpas = 0, bordas = 0, erradas = 0, audioRuim = 0;
  for (const it of lista) {{
    const v = mapa[it.id_item];
    if (v) avaliadas++;
    if (v === "limpo") limpas++;
    else if (v === "borda") bordas++;
    else if (v === "errada") erradas++;
    else if (v === "audio_ruim") audioRuim++;
  }}
  const validas = Math.max(0, avaliadas - audioRuim);
  const metaValidas = Math.ceil(validas * 0.9);
  const pctLimpa = validas > 0 ? Math.round((limpas / validas) * 100) : 0;
  document.getElementById("m9-score").textContent =
    `Avaliadas: ${{avaliadas}}/${{total}} · Limpas: ${{limpas}}/${{validas}} válidas (${{pctLimpa}}%) · Áudio ruim: ${{audioRuim}} · Meta: ≥ ${{metaValidas}}/${{validas}}`;
  document.getElementById("tab-m9-count").textContent = `${{avaliadas}}/${{total}}`;

  const atual = itemM9Atual();
  const focus = document.getElementById("m9-focus");
  if (!atual) {{
    focus.innerHTML = `<p class="muted">Nenhuma palavra encontrada nos JSONs carregados.</p>`;
  }} else {{
    const voto = mapa[atual.id_item] || "";
    const rotuloVoto = voto === "limpo" ? "Cortou limpo" : voto === "borda" ? "Comeu sílaba/borda" : voto === "errada" ? "Transcrição errada" : voto === "audio_ruim" ? "Áudio ruim" : "Pendente";
    const pillCls = voto === "limpo" ? "ok" : voto === "borda" ? "warn" : voto === "errada" ? "bad" : "";
    focus.innerHTML = `
      <div class="meta-line">
        <strong>Palavra ${{atual.ordem}} de ${{total}}</strong> · ${{escapeHtml(atual.clip_label)}} ·
        <code>${{atual.start_time.toFixed(2)}}s – ${{atual.end_time.toFixed(2)}}s</code> (${{atual.duracao_s.toFixed(2)}}s) ·
        <span class="pill ${{pillCls}}">${{rotuloVoto}}</span>
      </div>
      <div class="ctx">${{escapeHtml(atual.antes)}} <mark>${{escapeHtml(atual.word)}}</mark> ${{escapeHtml(atual.depois)}}</div>
      <div class="row" style="justify-content:center;margin:14px 0;">
        <button class="primary big" id="btn-play-word">▶ Só a palavra (Espaço)</button>
        <button class="big" id="btn-play-ctx">▶ Com contexto ±0,5 s (C)</button>
        <button class="big" id="btn-play-pad">▶ +0,05 s de folga</button>
      </div>
      <div class="row" style="justify-content:center;margin:10px 0;">
        <button class="ok big ${{voto === "limpo" ? "selected" : ""}}" data-vote="limpo">✅ Cortou limpo (1)</button>
        <button class="warn big ${{voto === "borda" ? "selected" : ""}}" data-vote="borda">⚠️ Comeu borda (2)</button>
        <button class="bad big ${{voto === "errada" ? "selected" : ""}}" data-vote="errada">❌ Transcrição errada (3)</button>
        <button class="muted-vote big ${{voto === "audio_ruim" ? "selected" : ""}}" data-vote="audio_ruim">🔇 Áudio ruim / ininteligível (4)</button>
      </div>
      <div class="row" style="justify-content:center;margin-top:12px;">
        <button id="btn-m9-prev">← Anterior</button>
        <button id="btn-m9-next">Próxima →</button>
      </div>
    `;
    document.getElementById("btn-play-word").onclick = () =>
      tocarTrecho(atual.clip_id, atual.start_time, atual.end_time, "palavra");
    document.getElementById("btn-play-ctx").onclick = () =>
      tocarTrecho(atual.clip_id, atual.start_time - 0.5, atual.end_time + 0.5, "contexto");
    document.getElementById("btn-play-pad").onclick = () =>
      tocarTrecho(atual.clip_id, atual.start_time - 0.05, atual.end_time + 0.05, "folga +50ms");
    focus.querySelectorAll("[data-vote]").forEach(btn => {{
      btn.onclick = () => votarM9(btn.dataset.vote);
    }});
    document.getElementById("btn-m9-prev").onclick = () => {{
      setM9IdxAtual(Math.max(0, m9IdxAtual() - 1));
      salvarEstado(); renderM9();
    }};
    document.getElementById("btn-m9-next").onclick = () => {{
      setM9IdxAtual(Math.min(total - 1, m9IdxAtual() + 1));
      salvarEstado(); renderM9();
    }};
  }}

  const grid = document.getElementById("m9-grid");
  const filtrados = itensM9Filtrados();
  grid.innerHTML = filtrados.map(it => {{
    const v = mapa[it.id_item] || "";
    const ic = v === "limpo" ? "✅" : v === "borda" ? "⚠️" : v === "errada" ? "❌" : v === "audio_ruim" ? "🔇" : "·";
    const cur = atual && atual.id_item === it.id_item ? "current" : "";
    return `<button class="chip ${{cur}} ${{v ? "v-" + v : ""}}" data-jump="${{it.ordem - 1}}">
      <span><strong>#${{it.ordem}}</strong> ${{escapeHtml(it.word)}}<br><small>clipe #${{it.clip_id}} · ${{it.start_time.toFixed(1)}}s</small></span>
      <span>${{ic}}</span>
    </button>`;
  }}).join("");
  grid.querySelectorAll("[data-jump]").forEach(el => {{
    el.onclick = () => {{
      setM9IdxAtual(Number(el.dataset.jump));
      salvarEstado(); renderM9();
    }};
  }});
}}

function votarM9(veredito) {{
  const atual = itemM9Atual();
  if (!atual) return;
  const mapa = m9MapaAtual();
  const lista = m9ItensAtuais();
  mapa[atual.id_item] = veredito;
  if (document.getElementById("m9-auto-next").checked) {{
    const cur = m9IdxAtual();
    const nextIdx = lista.findIndex((it, i) => i > cur && !mapa[it.id_item]);
    if (nextIdx >= 0) setM9IdxAtual(nextIdx);
    else if (cur < lista.length - 1) setM9IdxAtual(cur + 1);
  }}
  salvarEstado();
  renderM9();
  renderExport();
}}

// -- Aba M5 --
function textoGabarito(clip) {{
  if (ESTADO.m5[clip.id] !== undefined) return ESTADO.m5[clip.id];
  if (DADOS.gabarito_inicial && DADOS.gabarito_inicial[clip.id] !== undefined) return DADOS.gabarito_inicial[clip.id];
  return clip.sugestao_texto || "";
}}

function renderTabelaWer(clip, boxEl) {{
  const refNorm = normalizarTokens(textoGabarito(clip));
  const motores = Object.values(clip.motores || {{}});
  if (!motores.length) {{
    boxEl.innerHTML = `<p class="muted">Nenhum JSON de motor encontrado para este clipe.</p>`;
    return;
  }}
  const linhas = motores.map(m => {{
    const hipNorm = normalizarTokens(m.texto || "");
    const det = werDetalhado(refNorm, hipNorm);
    const pct = (det.wer * 100).toFixed(1) + "%";
    const cls = det.wer <= 0.10 ? "ok" : det.wer <= 0.25 ? "warn" : "bad";
    return `<tr>
      <td>${{escapeHtml(m.rotulo)}}</td>
      <td><span class="pill ${{cls}}">${{pct}}</span></td>
      <td>${{det.S}}</td><td>${{det.D}}</td><td>${{det.I}}</td><td>${{det.N}}</td>
      <td><button class="ghost" data-diff-motor="${{escapeHtml(m.motor)}}">Ver diferenças</button></td>
    </tr>`;
  }}).join("");
  boxEl.innerHTML = `<table>
    <thead><tr><th>Motor</th><th>WER (menor = melhor)</th><th>S</th><th>D</th><th>I</th><th>Palavras ref.</th><th></th></tr></thead>
    <tbody>${{linhas}}</tbody>
  </table><div class="diff-slot"></div>`;
  const diffSlot = boxEl.querySelector(".diff-slot");
  boxEl.querySelectorAll("[data-diff-motor]").forEach(btn => {{
    btn.onclick = () => {{
      const m = clip.motores[btn.dataset.diffMotor];
      if (!m) return;
      const ops = diffTokens(refNorm, normalizarTokens(m.texto || ""));
      const html = ops.map(op => {{
        if (op.t === "eq") return `<span class="d-eq">${{escapeHtml(op.v)}}</span>`;
        if (op.t === "sub") return `<span class="d-sub" title="gabarito → motor">${{escapeHtml(op.r)}}→${{escapeHtml(op.h)}}</span>`;
        if (op.t === "del") return `<span class="d-del" title="faltou no motor">${{escapeHtml(op.r)}}</span>`;
        return `<span class="d-ins" title="extra no motor">+${{escapeHtml(op.h)}}</span>`;
      }}).join(" ");
      diffSlot.innerHTML = `<div class="diff-box"><strong>Diferenças (${{escapeHtml(m.rotulo)}}):</strong><br>${{html}}</div>`;
    }};
  }});
}}

function renderM5() {{
  const container = document.getElementById("m5-list");
  container.innerHTML = "";
  let revisados = 0;
  for (const clip of DADOS.clipes) {{
    if (ESTADO.m5_ok[clip.id]) revisados++;
    const card = document.createElement("div");
    card.className = "card";
    const checked = ESTADO.m5_ok[clip.id] ? "checked" : "";
    card.innerHTML = `
      <div class="row">
        <div>
          <strong style="font-size:15px;">${{escapeHtml(clip.label)}}</strong>
          <div class="muted">${{escapeHtml(clip.descricao)}}</div>
        </div>
        <span class="spacer"></span>
        <label style="font-size:13px;cursor:pointer;"><input type="checkbox" class="chk-ok" ${{checked}}> Clipe revisado ✅</label>
      </div>
      <audio controls preload="metadata" src="${{clip.audio_data_url}}"></audio>
      <div class="row" style="margin-bottom:10px;">
        <button class="btn-back3">↺ −3 s</button>
        <button class="btn-toggle">▶/⏸</button>
        <span class="muted">Velocidade:</span>
        <button class="btn-spd" data-spd="0.75">0,75×</button>
        <button class="btn-spd" data-spd="1">1×</button>
        <button class="btn-spd" data-spd="1.25">1,25×</button>
        <span class="spacer"></span>
        <button class="ghost btn-restore">Restaurar sugestão</button>
      </div>
      <textarea placeholder="Digite exatamente o que é falado neste clipe..."></textarea>
      <div class="wer-box"></div>
    `;
    const audioEl = card.querySelector("audio");
    const ta = card.querySelector("textarea");
    const werBox = card.querySelector(".wer-box");
    ta.value = textoGabarito(clip);
    renderTabelaWer(clip, werBox);

    card.querySelector(".btn-back3").onclick = () => {{ audioEl.currentTime = Math.max(0, audioEl.currentTime - 3); }};
    card.querySelector(".btn-toggle").onclick = () => {{ if (audioEl.paused) audioEl.play(); else audioEl.pause(); }};
    card.querySelectorAll(".btn-spd").forEach(b => {{ b.onclick = () => {{ audioEl.playbackRate = Number(b.dataset.spd); }}; }});
    card.querySelector(".btn-restore").onclick = () => {{
      ta.value = clip.sugestao_texto || "";
      ESTADO.m5[clip.id] = ta.value;
      salvarEstado();
      renderTabelaWer(clip, werBox);
      renderExport();
    }};
    ta.oninput = () => {{
      ESTADO.m5[clip.id] = ta.value;
      salvarEstado();
      renderTabelaWer(clip, werBox);
      renderExport();
    }};
    card.querySelector(".chk-ok").onchange = (ev) => {{
      ESTADO.m5_ok[clip.id] = ev.target.checked;
      salvarEstado();
      atualizarContagemM5();
      renderExport();
    }};
    container.appendChild(card);
  }}
  document.getElementById("tab-m5-count").textContent = `${{revisados}}/${{DADOS.clipes.length}}`;
}}

function atualizarContagemM5() {{
  const rev = DADOS.clipes.filter(c => ESTADO.m5_ok[c.id]).length;
  document.getElementById("tab-m5-count").textContent = `${{rev}}/${{DADOS.clipes.length}}`;
}}

// -- Progresso e Exportação --
function atualizarProgressoGeral() {{
  const mapa = m9MapaAtual();
  const lista = m9ItensAtuais();
  const totM9 = lista.length;
  const doneM9 = lista.filter(it => Boolean(mapa[it.id_item])).length;
  const totM5 = DADOS.clipes.length;
  const doneM5 = DADOS.clipes.filter(c => Boolean(ESTADO.m5_ok[c.id])).length;
  const denom = totM9 + totM5;
  const pct = denom > 0 ? Math.round(((doneM9 + doneM5) / denom) * 100) : 0;
  document.getElementById("prog-label").textContent = `Progresso geral: ${{pct}}% (M9 [${{MOTOR_M9_ATIVO}}]: ${{doneM9}}/${{totM9}} · M5: ${{doneM5}}/${{totM5}})`;
  document.getElementById("prog-bar").style.width = pct + "%";
  document.getElementById("tab-m9-count").textContent = `${{doneM9}}/${{totM9}}`;
  document.getElementById("tab-m5-count").textContent = `${{doneM5}}/${{totM5}}`;
}}

function montarGabaritoJson() {{
  const obj = {{}};
  for (const clip of DADOS.clipes) obj[clip.id] = textoGabarito(clip).trim();
  return obj;
}}

function resumirMotorM9(motorId) {{
  const lista = (DADOS.m9_itens_por_motor && DADOS.m9_itens_por_motor[motorId]) || DADOS.m9_itens || [];
  const mapa = ESTADO.m9_por_motor[motorId] || {{}};
  const avaliacoes = lista.map(it => ({{
    ordem: it.ordem,
    clip_id: it.clip_id,
    word: it.word,
    start_time: it.start_time,
    end_time: it.end_time,
    veredito: mapa[it.id_item] || "pendente",
  }}));
  const limpas = avaliacoes.filter(a => a.veredito === "limpo").length;
  const borda = avaliacoes.filter(a => a.veredito === "borda").length;
  const errada = avaliacoes.filter(a => a.veredito === "errada").length;
  const audio_ruim = avaliacoes.filter(a => a.veredito === "audio_ruim").length;
  const avaliadas = avaliacoes.filter(a => a.veredito !== "pendente").length;
  const validas = Math.max(0, avaliadas - audio_ruim);
  return {{ resumo: {{ total: avaliacoes.length, avaliadas, validas, limpas, borda, errada, audio_ruim }}, avaliacoes }};
}}

function montarRelatorioCompleto() {{
  const gabarito = montarGabaritoJson();
  const m5Metricas = {{}};
  for (const clip of DADOS.clipes) {{
    const refNorm = normalizarTokens(gabarito[clip.id]);
    m5Metricas[clip.id] = {{ revisado: Boolean(ESTADO.m5_ok[clip.id]), motores: {{}} }};
    for (const [mid, m] of Object.entries(clip.motores || {{}})) {{
      const det = werDetalhado(refNorm, normalizarTokens(m.texto || ""));
      m5Metricas[clip.id].motores[mid] = {{ wer: Number(det.wer.toFixed(4)), S: det.S, D: det.D, I: det.I, N: det.N }};
    }}
  }}
  const atualM9 = resumirMotorM9(MOTOR_M9_ATIVO);
  const m9PorMotorResumo = {{}};
  for (const mid of (DADOS.motores_m9_disponiveis || [MOTOR_M9_ATIVO])) {{
    m9PorMotorResumo[mid] = resumirMotorM9(mid).resumo;
  }}
  return {{
    gerado_em: DADOS.gerado_em,
    parakeet_disponivel: DADOS.parakeet_disponivel,
    motor_m9: MOTOR_M9_ATIVO,
    m5_gabarito: gabarito,
    m5_metricas: m5Metricas,
    m9_resumo: atualM9.resumo,
    m9_por_motor_resumo: m9PorMotorResumo,
    m9_avaliacoes: atualM9.avaliacoes,
  }};
}}

function montarMarkdown() {{
  const rel = montarRelatorioCompleto();
  const linhasM5 = [];
  for (const clip of DADOS.clipes) {{
    const met = rel.m5_metricas[clip.id];
    const partes = Object.entries(met.motores).map(([mid, d]) => `${{mid}}: ${{(d.wer * 100).toFixed(1)}}% (D=${{d.D}})`);
    linhasM5.push(`#${{clip.id}}: ${{partes.join(", ") || "sem dados"}}`);
  }}
  const r = rel.m9_resumo;
  const metaVal = Math.ceil(r.validas * 0.9);
  const m9Txt = `${{r.limpas}}/${{r.validas}} válidas limpas (${{r.borda}} borda, ${{r.errada}} errada, ${{r.audio_ruim}} áudio ruim; motor=${{rel.motor_m9}}${{rel.parakeet_disponivel ? "" : " — prévia sem Parakeet"}})`;
  return [
    `| **M5** | **WER vs gabarito humano** | \\`#${{DADOS.clipes.map(c => c.id).join(", #")}}\\` | ${{linhasM5.join(" · ")}} | \\`≤ Whisper + 1 pp\\` | ⏳ Conferir gate |`,
    `| **M9** | **Corte à mão (${{r.total}} palavras)** | Audição direta em \\`start_time\\`/\\`end_time\\` | **${{m9Txt}}** | \\`≥ ${{metaVal}}/${{r.validas}}\\` | ${{r.validas > 0 && r.limpas >= metaVal ? "✅ Aprovado" : "⏳ Revisar"}} |`,
  ].join("\\n");
}}

function renderExport() {{
  document.getElementById("md-preview").textContent = montarMarkdown();
}}

async function salvarOuBaixarArquivo(nome, conteudo, mime) {{
  if (typeof window.showSaveFilePicker === "function") {{
    try {{
      const handle = await window.showSaveFilePicker({{
        suggestedName: nome,
        types: [{{ description: "JSON", accept: {{ "application/json": [".json"] }} }}],
      }});
      const writable = await handle.createWritable();
      await writable.write(conteudo);
      await writable.close();
      return true;
    }} catch (err) {{
      if (err && err.name === "AbortError") return false;
      // Fallback para <a download> se o navegador recusar showSaveFilePicker.
    }}
  }}
  const blob = new Blob([conteudo], {{ type: mime }});
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return true;
}}

// -- Inicialização e Eventos --
function init() {{
  renderBanner();
  const selMotor = document.getElementById("m9-select-motor");
  const rotulosMotores = DADOS.rotulos_motores || {{}};
  const listaMotores = DADOS.motores_m9_disponiveis || [MOTOR_M9_ATIVO];
  for (const mid of listaMotores) {{
    const opt = document.createElement("option");
    opt.value = mid;
    opt.textContent = rotulosMotores[mid] || mid;
    if (mid === MOTOR_M9_ATIVO) opt.selected = true;
    selMotor.appendChild(opt);
  }}
  selMotor.onchange = () => {{
    MOTOR_M9_ATIVO = selMotor.value;
    if (!ESTADO.m9_por_motor[MOTOR_M9_ATIVO]) ESTADO.m9_por_motor[MOTOR_M9_ATIVO] = {{}};
    renderM9();
    renderExport();
    atualizarProgressoGeral();
  }};

  const selClip = document.getElementById("m9-filter-clip");
  for (const c of DADOS.clipes) {{
    const opt = document.createElement("option");
    opt.value = c.id; opt.textContent = c.label;
    selClip.appendChild(opt);
  }}
  selClip.onchange = renderM9;
  document.getElementById("m9-filter-status").onchange = renderM9;

  document.querySelectorAll(".tab").forEach(btn => {{
    btn.onclick = () => {{
      document.querySelectorAll(".tab").forEach(b => b.classList.remove("active"));
      document.querySelectorAll(".pane").forEach(p => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById("pane-" + btn.dataset.tab).classList.add("active");
      if (btn.dataset.tab === "export") renderExport();
    }};
  }});

  document.getElementById("btn-reset").onclick = () => {{
    if (!confirm("Apagar todas as marcações M5 e M9 salvas neste navegador?")) return;
    localStorage.removeItem(STORAGE_KEY);
    ESTADO.m9_por_motor = {{ [MOTOR_M9_ATIVO]: {{}} }};
    ESTADO.m9_idx_por_motor = {{ [MOTOR_M9_ATIVO]: 0 }};
    ESTADO.m5 = {{}}; ESTADO.m5_ok = {{}};
    renderM9(); renderM5(); renderExport(); atualizarProgressoGeral();
  }};

  document.getElementById("btn-dl-gabarito").onclick = async () => {{
    const ok = await salvarOuBaixarArquivo("gabarito_4c.json", JSON.stringify(montarGabaritoJson(), null, 2), "application/json;charset=utf-8");
    if (ok) document.getElementById("export-feedback").textContent = "Arquivo gabarito_4c.json salvo!";
  }};
  document.getElementById("btn-dl-completo").onclick = async () => {{
    const ok = await salvarOuBaixarArquivo("resultado_teste_humano_4c.json", JSON.stringify(montarRelatorioCompleto(), null, 2), "application/json;charset=utf-8");
    if (ok) document.getElementById("export-feedback").textContent = "Arquivo resultado_teste_humano_4c.json salvo!";
  }};
  document.getElementById("btn-copy-json").onclick = async () => {{
    const txt = JSON.stringify(montarRelatorioCompleto(), null, 2);
    try {{
      await navigator.clipboard.writeText(txt);
      document.getElementById("export-feedback").textContent = "JSON completo (M5 + M9) copiado! Pode colar direto aqui no chat.";
    }} catch (_) {{
      document.getElementById("export-feedback").textContent = "Permissão de clipboard indisponível em file:// — use o botão Salvar.";
    }}
  }};
  document.getElementById("btn-copy-md").onclick = async () => {{
    const md = montarMarkdown();
    try {{
      await navigator.clipboard.writeText(md);
      document.getElementById("export-feedback").textContent = "Linhas Markdown copiadas para a área de transferência!";
    }} catch (_) {{
      document.getElementById("export-feedback").textContent = "Copie manualmente da prévia abaixo (permissão de clipboard indisponível em file://).";
    }}
  }};

  document.addEventListener("keydown", (ev) => {{
    const tag = (ev.target && ev.target.tagName || "").toUpperCase();
    if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return;
    if (!document.getElementById("pane-m9").classList.contains("active")) return;
    const atual = itemM9Atual();
    if (!atual) return;
    if (ev.code === "Space") {{ ev.preventDefault(); tocarTrecho(atual.clip_id, atual.start_time, atual.end_time, "palavra"); }}
    else if (ev.key === "c" || ev.key === "C") {{ tocarTrecho(atual.clip_id, atual.start_time - 0.5, atual.end_time + 0.5, "contexto"); }}
    else if (ev.key === "1") votarM9("limpo");
    else if (ev.key === "2") votarM9("borda");
    else if (ev.key === "3") votarM9("errada");
    else if (ev.key === "4") votarM9("audio_ruim");
    else if (ev.key === "ArrowLeft") {{ setM9IdxAtual(Math.max(0, m9IdxAtual() - 1)); salvarEstado(); renderM9(); }}
    else if (ev.key === "ArrowRight") {{ setM9IdxAtual(Math.min(m9ItensAtuais().length - 1, m9IdxAtual() + 1)); salvarEstado(); renderM9(); }}
  }});

  renderM9();
  renderM5();
  renderExport();
  atualizarProgressoGeral();
}}

init();
</script>
</body>
</html>
"""


def _carregar_gabarito_inicial(caminho: Optional[Path], cache_dir: Path) -> Dict[str, str]:
    alvo = caminho
    if alvo is None:
        candidato = cache_dir / "gabarito_4c.json"
        if candidato.is_file():
            alvo = candidato
    if alvo is None or not Path(alvo).is_file():
        return {}
    try:
        dados = json.loads(Path(alvo).read_text(encoding="utf-8"))
        if isinstance(dados, dict):
            return {str(k): str(v) for k, v in dados.items()}
    except Exception as e:
        print(f"[aviso] Não consegui ler gabarito {alvo}: {e}")
    return {}


def gerar_bancada_html(
    ids: Sequence[str],
    cache_dir: Path,
    saida_dir: Path,
    palavras_m9: int = 30,
    sem_rodar_parakeet: bool = False,
    gabarito_path: Optional[Path] = None,
    rotulos_json: Optional[Path] = None,
    titulo: str = "Teste Humano 4C — Parakeet & Qualidade de Corte",
    storage_key: str = "capiau_teste_humano_4c_v1",
) -> Dict[str, Any]:
    """Gera ``index.html``, ``ABRIR_TESTE_4C.bat`` e ``REGENERAR_COM_PARAKEET.bat``."""
    from datetime import datetime

    if not sem_rodar_parakeet:
        _tentar_rodar_parakeet(ids, cache_dir)

    clipes = _carregar_clipes(ids, cache_dir, rotulos_json=rotulos_json)
    itens_m9, motor_m9, parakeet_disponivel = selecionar_palavras_m9(clipes, total=palavras_m9)
    m9_por_motor = selecionar_palavras_m9_por_motor(clipes, total=palavras_m9)
    if motor_m9 and motor_m9 not in m9_por_motor and itens_m9:
        m9_por_motor[motor_m9] = itens_m9
    motores_m9_disponiveis = list(m9_por_motor.keys()) or ([motor_m9] if motor_m9 else [])
    gabarito_inicial = _carregar_gabarito_inicial(gabarito_path, cache_dir)

    payload = {
        "gerado_em": datetime.now().isoformat(timespec="seconds"),
        "titulo": titulo,
        "storage_key": storage_key,
        "parakeet_disponivel": parakeet_disponivel,
        "motor_m9": motor_m9,
        "motor_m9_rotulo": ROTULOS_MOTORES.get(motor_m9, motor_m9),
        "rotulos_motores": ROTULOS_MOTORES,
        "motores_m9_disponiveis": motores_m9_disponiveis,
        "clipes": clipes,
        "m9_itens": itens_m9,
        "m9_itens_por_motor": m9_por_motor,
        "gabarito_inicial": gabarito_inicial,
    }

    saida_dir.mkdir(parents=True, exist_ok=True)
    html_path = saida_dir / "index.html"
    html_path.write_text(_render_html(payload), encoding="utf-8")

    abrir_bat = saida_dir / "ABRIR_TESTE_4C.bat"
    abrir_bat.write_text('@echo off\r\nstart "" "%~dp0index.html"\r\n', encoding="utf-8")
    if "entrevista" in str(saida_dir.name).lower():
        (saida_dir / "ABRIR_TESTE_ENTREVISTAS_4C.bat").write_text(
            '@echo off\r\nstart "" "%~dp0index.html"\r\n', encoding="utf-8"
        )

    regen_bat = saida_dir / "REGENERAR_COM_PARAKEET.bat"
    regen_bat.write_text(
        f'@echo off\r\n'
        f'cd /d "{RAIZ}"\r\n'
        f'python scripts\\gerar_teste_humano_4c.py --ids {",".join(str(x) for x in ids)} --cache-dir "{cache_dir}" --saida "{saida_dir}" --palavras-m9 {palavras_m9}\r\n'
        f'if %errorlevel% equ 0 start "" "{html_path}"\r\n'
        f'pause\r\n',
        encoding="utf-8",
    )

    return {
        "html_path": html_path,
        "abrir_bat": abrir_bat,
        "regen_bat": regen_bat,
        "clipes": len(clipes),
        "palavras_m9": len(itens_m9),
        "motor_m9": motor_m9,
        "motores_m9_disponiveis": motores_m9_disponiveis,
        "parakeet_disponivel": parakeet_disponivel,
        "gabarito_carregado": len(gabarito_inicial),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Gera a bancada HTML interativa de teste humano do Estágio 4C (M5 + M9).")
    ap.add_argument("--ids", default="23,31,25,517", help="IDs dos clipes separados por vírgula")
    ap.add_argument("--cache-dir", default=str(CONFIG.CACHE_DIR / "asr_comparacao"), help="Pasta com <id>.mp3 e <id>_<motor>.json")
    ap.add_argument("--saida", default=str(RAIZ / "evidencias" / "2026-12-20_4c_teste_humano"), help="Pasta de saída")
    ap.add_argument("--palavras-m9", type=int, default=30, help="Quantidade de palavras para audição M9")
    ap.add_argument("--gabarito", default="", help="JSON opcional de gabarito M5 (padrão: <cache-dir>/gabarito_4c.json se existir)")
    ap.add_argument("--rotulos-json", default="", help="JSON opcional {id: {label, descricao}}")
    ap.add_argument("--entrevistas-db", default="", help="Extrai trechos limpos 128 kbps dos proxies (ex.: 8:30:45,16:30:45,18:30:45)")
    ap.add_argument("--titulo", default="Teste Humano 4C — Parakeet & Qualidade de Corte", help="Título da página HTML")
    ap.add_argument("--storage-key", default="", help="Chave de localStorage (padrão derivada da pasta de saída)")
    ap.add_argument("--sem-rodar-parakeet", action="store_true", help="Não tenta transcrever com Parakeet local")
    args = ap.parse_args()

    cache_dir = Path(args.cache_dir)
    saida_dir = Path(args.saida)
    if args.entrevistas_db:
        especs = [x.strip() for x in args.entrevistas_db.split(",") if x.strip()]
        ids = preparar_cache_entrevistas(especs, cache_dir)
    else:
        ids = [x.strip() for x in args.ids.split(",") if x.strip()]

    storage_key = args.storage_key.strip() or (
        "capiau_teste_humano_4c_v1"
        if saida_dir.name == "2026-12-20_4c_teste_humano"
        else f"capiau_teste_humano_{saida_dir.name}_v1"
    )

    res = gerar_bancada_html(
        ids=ids,
        cache_dir=cache_dir,
        saida_dir=saida_dir,
        palavras_m9=args.palavras_m9,
        sem_rodar_parakeet=args.sem_rodar_parakeet,
        gabarito_path=Path(args.gabarito) if args.gabarito else None,
        rotulos_json=Path(args.rotulos_json) if args.rotulos_json else None,
        titulo=args.titulo,
        storage_key=storage_key,
    )
    print(f"Bancada 4C gerada: {res['html_path']}")
    print(
        f"  Clipes: {res['clipes']} | Palavras M9: {res['palavras_m9']} | "
        f"Motor M9: {res['motor_m9']} (disponíveis: {','.join(res['motores_m9_disponiveis'])}) | "
        f"Parakeet: {res['parakeet_disponivel']} | Gabarito pré-carregado: {res['gabarito_carregado']}"
    )
    print(f"  Atalho: {res['abrir_bat']}")


if __name__ == "__main__":
    main()
