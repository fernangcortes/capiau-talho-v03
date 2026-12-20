"""Compara motores de transcrição nos mesmos clipes, sem gravar no banco.

Para cada clipe extrai o áudio uma vez, roda cada motor pedido e mostra tempo,
RTF, memória (quando disponível), número de palavras, falantes distintos,
WER detalhado (S/D/I) e erro de tempo por alinhamento LCS contra o gabarito
humano ou contra o motor de referência.

Uso:
    set PYTHONPATH=.
    .venv\\Scripts\\python.exe scripts\\asr_comparar.py --ids 23,25,31,517 --motores assemblyai_universal_35,nvidia_parakeet --tempo
"""
from __future__ import annotations

import argparse
import difflib
import json
import re
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

import numpy as np

from src.config import CONFIG
from src.db.connection import get_db
from src.media.ffmpeg import extract_audio_mono
from src.services.settings_service import SettingsService
from src.transcription.motores import (
    CHAVE_DO_MOTOR,
    MOTOR_PARAKEET,
    ErroASR,
    OpcoesASR,
    repeticao_em_loop,
    resolver_motores,
    transcrever,
)

SAIDA = CONFIG.CACHE_DIR / "asr_comparacao"


def normalizar(texto: str) -> List[str]:
    texto = unicodedata.normalize("NFKD", texto.lower())
    texto = "".join(c for c in texto if not unicodedata.combining(c))
    return re.findall(r"[a-z0-9]+", texto)


def wer_detalhado(referencia: Sequence[str], hipotese: Sequence[str]) -> Dict[str, Any]:
    """Calcula WER e contagens exatas S (substituições), D (deleções), I (inserções)."""
    n = len(referencia)
    m = len(hipotese)
    if n == 0:
        return {
            "wer": 0.0 if m == 0 else 1.0,
            "S": 0,
            "D": 0,
            "I": m,
            "N": 0,
            "sub_rate": 0.0,
            "del_rate": 0.0,
            "ins_rate": 1.0 if m > 0 else 0.0,
        }

    # dp[i][j] = (dist, S, D, I)
    dp: List[List[tuple[int, int, int, int]]] = [[(0, 0, 0, 0)] * (m + 1) for _ in range(n + 1)]
    for i in range(1, n + 1):
        dp[i][0] = (i, 0, i, 0)
    for j in range(1, m + 1):
        dp[0][j] = (j, 0, 0, j)

    for i in range(1, n + 1):
        r_tok = referencia[i - 1]
        for j in range(1, m + 1):
            h_tok = hipotese[j - 1]
            custo_sub = 0 if r_tok == h_tok else 1
            cand_sub = (
                dp[i - 1][j - 1][0] + custo_sub,
                dp[i - 1][j - 1][1] + custo_sub,
                dp[i - 1][j - 1][2],
                dp[i - 1][j - 1][3],
            )
            cand_del = (
                dp[i - 1][j][0] + 1,
                dp[i - 1][j][1],
                dp[i - 1][j][2] + 1,
                dp[i - 1][j][3],
            )
            cand_ins = (
                dp[i][j - 1][0] + 1,
                dp[i][j - 1][1],
                dp[i][j - 1][2],
                dp[i][j - 1][3] + 1,
            )
            dp[i][j] = min(cand_sub, cand_del, cand_ins, key=lambda x: (x[0], x[1], x[2], x[3]))

    dist, s_cnt, d_cnt, i_cnt = dp[n][m]
    return {
        "wer": round(dist / float(n), 4),
        "S": s_cnt,
        "D": d_cnt,
        "I": i_cnt,
        "N": n,
        "sub_rate": round(s_cnt / float(n), 4),
        "del_rate": round(d_cnt / float(n), 4),
        "ins_rate": round(i_cnt / float(n), 4),
    }


def wer(referencia: Sequence[str], hipotese: Sequence[str]) -> float:
    """Distância de edição por palavra dividida pelo tamanho da referência."""
    return float(wer_detalhado(referencia, hipotese)["wer"])


def _palavras_normalizadas_com_tempo(palavras: Sequence[Dict[str, Any]]) -> List[Dict[str, Any]]:
    saida: List[Dict[str, Any]] = []
    for p in palavras:
        toks = normalizar(str(p.get("word", "")))
        if not toks:
            continue
        ini = float(p.get("start_time", p.get("start", 0.0)))
        fim = float(p.get("end_time", p.get("end", ini)))
        for t in toks:
            saida.append({"norm": t, "start": ini, "end": fim})
    return saida


def alinhar_lcs_tempos(
    palavras_ref: Sequence[Dict[str, Any]],
    palavras_hip: Sequence[Dict[str, Any]],
) -> Dict[str, Any]:
    """Alinha palavras iguais normalizadas por LCS e mede |Δ início| e |Δ fim|."""
    refs = _palavras_normalizadas_com_tempo(palavras_ref)
    hips = _palavras_normalizadas_com_tempo(palavras_hip)
    if not refs or not hips:
        return {"pares": 0, "mediana_ini_s": None, "p90_ini_s": None, "mediana_fim_s": None, "p90_fim_s": None}

    matcher = difflib.SequenceMatcher(
        None,
        [x["norm"] for x in refs],
        [x["norm"] for x in hips],
        autojunk=False,
    )
    deltas_ini: List[float] = []
    deltas_fim: List[float] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag != "equal":
            continue
        for k in range(i2 - i1):
            deltas_ini.append(abs(refs[i1 + k]["start"] - hips[j1 + k]["start"]))
            deltas_fim.append(abs(refs[i1 + k]["end"] - hips[j1 + k]["end"]))

    if not deltas_ini:
        return {"pares": 0, "mediana_ini_s": None, "p90_ini_s": None, "mediana_fim_s": None, "p90_fim_s": None}

    arr_i = np.array(deltas_ini, dtype=np.float64)
    arr_f = np.array(deltas_fim, dtype=np.float64)
    return {
        "pares": len(deltas_ini),
        "mediana_ini_s": round(float(np.median(arr_i)), 4),
        "p90_ini_s": round(float(np.percentile(arr_i, 90)), 4),
        "mediana_fim_s": round(float(np.median(arr_f)), 4),
        "p90_fim_s": round(float(np.percentile(arr_f, 90)), 4),
    }


def _carregar_gabarito(caminho: Optional[str]) -> Dict[str, str]:
    if not caminho:
        return {}
    p = Path(caminho)
    if p.is_file():
        dados = json.loads(p.read_text(encoding="utf-8"))
        return {str(k): str(v) for k, v in dados.items()}
    if p.is_dir():
        mapa: Dict[str, str] = {}
        for arq in p.glob("*.txt"):
            mapa[arq.stem] = arq.read_text(encoding="utf-8").strip()
        return mapa
    raise FileNotFoundError(f"Gabarito não encontrado: {caminho}")


def _duracao_audio_s(audio: Path) -> float:
    try:
        from src.media.ffmpeg import get_media_info
        info = get_media_info(audio)
        if info and info.get("duration"):
            return float(info["duration"])
    except Exception:
        pass
    return 0.0


def selecionar(project_id: int, n: int) -> List[int]:
    with get_db() as conn:
        linhas = conn.execute(
            "SELECT v.id FROM video v WHERE v.project_id = ? AND v.duration BETWEEN 30 AND 180 "
            "AND (SELECT count(*) FROM transcript t WHERE t.video_id = v.id) > 40 ORDER BY v.id LIMIT ?",
            (project_id, n)).fetchall()
    return [r["id"] for r in linhas]


def medir_silencio(caminhos: Sequence[Path], motores: Sequence[str], S: Any, opcoes: OpcoesASR) -> List[Dict[str, Any]]:
    """Mede palavras/minuto e loops em trechos sem fala (M10)."""
    relatorio = []
    for arq in caminhos:
        dur_s = _duracao_audio_s(arq) or 60.0
        for motor in motores:
            plano = resolver_motores(motor, "none", opcoes.idioma, opcoes.whisper_modelo)
            provedor = CHAVE_DO_MOTOR.get(motor)
            t0 = time.perf_counter()
            r = transcrever(arq, plano, opcoes, S.api_key(provedor) if provedor else None)
            dt = time.perf_counter() - t0
            ppm = len(r.palavras) / (dur_s / 60.0)
            loop = repeticao_em_loop(r.palavras)
            relatorio.append({
                "arquivo": str(arq),
                "motor": motor,
                "duracao_s": round(dur_s, 2),
                "tempo_s": round(dt, 3),
                "palavras": len(r.palavras),
                "palavras_por_min": round(ppm, 2),
                "loop": loop,
            })
            print(f"  [silencio] {arq.name} | {motor}: {len(r.palavras)} pal ({ppm:.2f}/min) loop={loop or 'nao'}")
    return relatorio


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ids", default="")
    ap.add_argument("--project", type=int, default=2)
    ap.add_argument("--n", type=int, default=5)
    ap.add_argument("--idioma", default="", help="sobrepõe asr.language (ex.: en para testar o SenseVoice)")
    ap.add_argument("--whisper", default="", help="tamanho do Whisper (sobrepõe asr.whisper_model)")
    ap.add_argument("--motores", default="assemblyai_universal_35,deepgram_nova_3")
    ap.add_argument("--diarizacao", default="mesmo_motor",
                    help="mesmo_motor, nemotron_3_diarization ou none (vale para todos os motores)")
    ap.add_argument("--gabarito", default="", help="JSON {video_id: texto} ou pasta com <video_id>.txt")
    ap.add_argument("--referencia", default="", help="motor de referência (padrão: 1º da lista)")
    ap.add_argument("--tempo", action="store_true", help="calcula erro de tempo LCS (mediana/p90) e RTF")
    ap.add_argument("--silencio", default="", help="arquivos de áudio sem fala separados por vírgula (M10)")
    ap.add_argument("--reusar-cache", action="store_true", help="reaproveita <id>_<motor>.json existente em cache")
    args = ap.parse_args()

    SAIDA.mkdir(parents=True, exist_ok=True)
    motores = [m.strip() for m in args.motores.split(",") if m.strip()]

    if args.silencio:
        S0 = SettingsService.get_settings(args.project)
        op0 = OpcoesASR(
            idioma=args.idioma or S0.get("asr.language"),
            diarizar=False,
            whisper_modelo=args.whisper or S0.get("asr.whisper_model"),
        )
        caminhos = [Path(x.strip()) for x in args.silencio.split(",") if x.strip()]
        rel_sil = medir_silencio(caminhos, motores, S0, op0)
        (SAIDA / "silencio_m10.json").write_text(json.dumps(rel_sil, ensure_ascii=False, indent=2), encoding="utf-8")
        if not args.ids:
            return

    gabaritos = _carregar_gabarito(args.gabarito)
    ids = [int(x) for x in args.ids.split(",") if x.strip()] or selecionar(args.project, args.n)
    motor_ref = args.referencia.strip() or (motores[0] if motores else "")
    totais: Dict[str, Dict[str, Any]] = {
        m: {"segundos": 0.0, "duracao_s": 0.0, "wer": [], "S": 0, "D": 0, "I": 0, "N": 0, "falhas": 0}
        for m in motores
    }

    for vid in ids:
        with get_db() as conn:
            v = conn.execute("SELECT filepath, duration, project_id FROM video WHERE id = ?", (vid,)).fetchone()
        dur_db = float(v["duration"]) if v and v["duration"] else 0.0
        proj_id = v["project_id"] if v else args.project
        S = SettingsService.get_settings(proj_id)

        audio = SAIDA / f"{vid}.mp3"
        if not audio.exists():
            if not v or not extract_audio_mono(Path(v["filepath"]), audio):
                print(f"#{vid}: não consegui extrair o áudio")
                continue
        dur_s = dur_db or _duracao_audio_s(audio)
        print(f"\n#{vid} ({dur_s:.0f} s)")
        opcoes = OpcoesASR(
            idioma=args.idioma or S.get("asr.language"),
            diarizar=args.diarizacao != "none",
            whisper_modelo=args.whisper or S.get("asr.whisper_model"),
            max_falantes=S.get("diarization.max_speakers"),
            detectar_entidades=False,
        )

        resultados_clip: Dict[str, Dict[str, Any]] = {}
        for motor in motores:
            json_cache = SAIDA / f"{vid}_{motor}.json"
            if args.reusar_cache and json_cache.is_file():
                dados = json.loads(json_cache.read_text(encoding="utf-8"))
                resultados_clip[motor] = dados
                continue

            plano = resolver_motores(motor, args.diarizacao, opcoes.idioma, opcoes.whisper_modelo)
            if plano.transcricao != motor or (
                args.diarizacao in ("nemotron_3_diarization", "pyannote_40") and plano.diarizacao != args.diarizacao
            ):
                print(f"  {motor:<26} não ligado ainda")
                totais[motor]["falhas"] += 1
                continue
            provedor = CHAVE_DO_MOTOR.get(motor)
            t0 = time.perf_counter()
            try:
                r = transcrever(audio, plano, opcoes, S.api_key(provedor) if provedor else None)
            except (ErroASR, Exception) as e:
                print(f"  {motor:<26} FALHOU: {e}")
                totais[motor]["falhas"] += 1
                continue
            dt = time.perf_counter() - t0
            dados = {
                "motor": motor,
                "modelo": r.modelo_usado,
                "segundos": round(dt, 3),
                "duracao_s": round(dur_s, 3),
                "rtf": round(dt / dur_s, 4) if dur_s > 0 else None,
                "palavras": r.palavras,
                "avisos": r.avisos,
            }
            if r.pico_ram_mb is not None:
                dados["pico_ram_mb"] = r.pico_ram_mb
            json_cache.write_text(json.dumps(dados, ensure_ascii=False, indent=1), encoding="utf-8")
            resultados_clip[motor] = dados

        ref_dados = resultados_clip.get(motor_ref)
        ref_palavras = ref_dados.get("palavras", []) if ref_dados else []
        texto_ref_gab = gabaritos.get(str(vid))
        norm_ref = (
            normalizar(texto_ref_gab)
            if texto_ref_gab is not None
            else normalizar(" ".join(p["word"] for p in ref_palavras))
        )

        for motor in motores:
            dados = resultados_clip.get(motor)
            if not dados:
                continue
            dt = float(dados.get("segundos", 0.0))
            pals = dados.get("palavras", [])
            texto = " ".join(p["word"] for p in pals)
            falantes = len({p.get("speaker_id", "Desconhecido") for p in pals})
            rtf_txt = f"  RTF {dt / dur_s:.3f}" if (args.tempo and dur_s > 0) else ""
            linha = f"  {motor:<26} {dt:6.1f} s{rtf_txt}  {len(pals):4d} palavras  {falantes} falante(s)"

            if texto_ref_gab is None and motor == motor_ref:
                linha += "  (referência)"
            elif norm_ref:
                det = wer_detalhado(norm_ref, normalizar(texto))
                dados["wer_detalhado"] = det
                totais[motor]["wer"].append(det["wer"])
                totais[motor]["S"] += det["S"]
                totais[motor]["D"] += det["D"]
                totais[motor]["I"] += det["I"]
                totais[motor]["N"] += det["N"]
                linha += f"  WER {det['wer']:.1%} (S={det['S']} D={det['D']} I={det['I']})"

            if args.tempo and ref_palavras and motor != motor_ref:
                t_diff = alinhar_lcs_tempos(ref_palavras, pals)
                dados["erro_tempo"] = t_diff
                if t_diff["mediana_ini_s"] is not None:
                    linha += f"  |Δini| med={t_diff['mediana_ini_s']:.2f}s p90={t_diff['p90_ini_s']:.2f}s"

            (SAIDA / f"{vid}_{motor}.json").write_text(json.dumps(dados, ensure_ascii=False, indent=1), encoding="utf-8")
            totais[motor]["segundos"] += dt
            totais[motor]["duracao_s"] += dur_s
            print(linha + f"  [{dados.get('modelo') or '?'}]")
            print(f"    {texto[:110]}")

    alvo_desc = "gabarito humano" if gabaritos else f"referência '{motor_ref}' (diferença entre modelos, não gabarito humano)"
    print(f"\nResumo (WER = taxa de erro contra {alvo_desc})")
    for m, t in totais.items():
        media = f"WER médio {sum(t['wer']) / len(t['wer']):.1%}" if t["wer"] else ""
        sdi = f"S={t['S']} D={t['D']} I={t['I']} N={t['N']}" if t["N"] else ""
        rtf_tot = f"RTF {t['segundos'] / t['duracao_s']:.3f}" if t["duracao_s"] > 0 else ""
        print(f"  {m:<26} tempo {t['segundos']:6.1f} s  {rtf_tot}  falhas {t['falhas']}  {media}  {sdi}")


if __name__ == "__main__":
    main()
