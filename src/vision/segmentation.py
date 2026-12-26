"""Segmentação real de vídeo: shots (cortes), beats (deriva visual) e movimento de câmera.

Etapa 2 (E2.A) do plano de implementação. Roda 100% local (PySceneDetect + OpenCV),
preferencialmente sobre o proxy 720p para velocidade. Nenhuma chamada de API.
"""
import json
import subprocess
from pathlib import Path
from typing import List, Dict, Any, Optional, Callable

import cv2
import numpy as np
from scenedetect import open_video, SceneManager, ContentDetector, AdaptiveDetector


# Defeito 15 (25/12/2026): o encoder renova o grão da imagem a cada quadro-chave do proxy, e o
# detector (sobretudo o AdaptiveDetector) lê esse salto como corte. No vídeo 551 (depoimento de
# 1 h numa câmera parada) 164 dos 174 cortes caíam num quadro-chave. Um corte de verdade que cai
# num quadro-chave muda a imagem inteira; o falso muda só o grão. Por isso só os cortes que
# coincidem com um quadro-chave passam por uma segunda checagem barata, e é ela que decide.
DIFERENCA_MIN_PADRAO = 8.0   # escala 0–255; falsos medidos <= ~6 (mediana 0,8), reais >= 30
_MINIATURA = (32, 18)


def _tempos_dos_quadros_chave(video_path: Path) -> Optional[List[float]]:
    """Instantes (s) dos quadros-chave do vídeo, lidos dos pacotes (sem decodificar).
    None se o ffprobe não está disponível ou falha: quem chama não descarta nada."""
    try:
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-select_streams", "v:0",
             "-show_entries", "packet=pts_time,flags", "-of", "json", str(video_path)],
            capture_output=True, text=True, timeout=600,
        )
        if r.returncode != 0:
            return None
        pacotes = json.loads(r.stdout or "{}").get("packets", [])
        return sorted(float(p["pts_time"]) for p in pacotes if "K" in (p.get("flags") or "") and "pts_time" in p)
    except Exception:
        return None


def _diferenca_estrutural(a_bgr: np.ndarray, b_bgr: np.ndarray) -> float:
    """Diferença média (0–255) entre duas imagens em cinza reduzidas a 32×18.
    A redução apaga o grão e a textura fina; sobra a estrutura (composição, luz, cena)."""
    def _mini(x: np.ndarray) -> np.ndarray:
        g = cv2.cvtColor(x, cv2.COLOR_BGR2GRAY) if x.ndim == 3 else x
        return cv2.resize(g, _MINIATURA, interpolation=cv2.INTER_AREA).astype(np.float32)
    return float(np.mean(np.abs(_mini(a_bgr) - _mini(b_bgr))))


def _diferenca_estrutural_no_corte(video_path: Path, corte_s: float, fps: float) -> Optional[float]:
    """Compara o último quadro antes do corte com o primeiro depois dele. None se não deu para ler."""
    cap = cv2.VideoCapture(str(video_path))
    try:
        if not cap.isOpened():
            return None
        quadros = []
        for t in (corte_s - 1.5 / fps, corte_s + 0.5 / fps):
            cap.set(cv2.CAP_PROP_POS_MSEC, max(t, 0.0) * 1000.0)
            ok, f = cap.read()
            if not ok or f is None:
                return None
            quadros.append(f)
        return _diferenca_estrutural(quadros[0], quadros[1])
    finally:
        cap.release()


def _descartar_cortes_de_compressao(video_path: Path, shots: List[Dict[str, float]], fps: float,
                                    min_diff: float) -> List[Dict[str, float]]:
    """Tira da lista os cortes que caem num quadro-chave e não mudam a imagem de verdade."""
    if min_diff <= 0 or len(shots) < 2 or fps <= 0:
        return shots
    chaves = _tempos_dos_quadros_chave(video_path)
    if not chaves:
        return shots
    tol = 1.5 / fps
    import bisect

    def _perto_de_chave(t: float) -> bool:
        i = bisect.bisect_left(chaves, t)
        return any(0 <= j < len(chaves) and abs(chaves[j] - t) <= tol for j in (i - 1, i))

    fronteiras = [s["start"] for s in shots[1:]]
    manter = []
    for t in fronteiras:
        if not _perto_de_chave(t):
            manter.append(t)
            continue
        d = _diferenca_estrutural_no_corte(video_path, t, fps)
        if d is None or d >= min_diff:
            manter.append(t)
    if len(manter) == len(fronteiras):
        return shots
    inicios = [shots[0]["start"]] + manter
    fim = shots[-1]["end"]
    novos = [{"start": ini, "end": (inicios[i + 1] if i + 1 < len(inicios) else fim)} for i, ini in enumerate(inicios)]
    print(f"[Segmentation] {len(fronteiras) - len(manter)} corte(s) de compressão descartado(s) em {video_path.name}")
    return novos


def detect_shots(video_path: Path, threshold: float = 27.0,
                 keyframe_cut_min_diff: float = DIFERENCA_MIN_PADRAO) -> List[Dict[str, float]]:
    """Detecta cortes de cena (shots) usando ContentDetector + AdaptiveDetector.

    Retorna lista de {'start', 'end'} em segundos. Lista vazia = falha ou
    nenhum corte detectado (o chamador trata como shot único).
    `keyframe_cut_min_diff`: cortes colados num quadro-chave da compressão só valem se a imagem
    mudar de verdade (diferença estrutural >= este valor, 0–255). 0 desliga a checagem.
    """
    if not video_path.exists():
        print(f"[Segmentation] Arquivo não encontrado: {video_path}")
        return []

    try:
        video = open_video(str(video_path))
        manager = SceneManager()
        manager.add_detector(ContentDetector(threshold=threshold))
        manager.add_detector(AdaptiveDetector())
        manager.detect_scenes(video, show_progress=False)
        scene_list = manager.get_scene_list()
        fps = float(getattr(video, "frame_rate", 0) or 0)

        if not scene_list:
            return []

        shots = [
            {
                "start": start_tc.seconds if hasattr(start_tc, "seconds") else start_tc.get_seconds(),
                "end": end_tc.seconds if hasattr(end_tc, "seconds") else end_tc.get_seconds()
            }
            for start_tc, end_tc in scene_list
        ]
        try:
            shots = _descartar_cortes_de_compressao(video_path, shots, fps, float(keyframe_cut_min_diff or 0))
        except Exception as e:  # a checagem é um refinamento: se falhar, vale a detecção original
            print(f"[Segmentation] Checagem de cortes de compressão falhou ({e}); mantendo todos.")
        print(f"[Segmentation] Detectados {len(shots)} shots para: {video_path.name}")
        return shots
    except Exception as e:
        print(f"[Segmentation] Falha ao processar {video_path.name} com PySceneDetect: {e}")
        return []


def _hsv_embedding(frame_bgr: np.ndarray) -> np.ndarray:
    """Assinatura visual barata: histograma HSV 3D normalizado (fallback do CLIP)."""
    hsv = cv2.cvtColor(frame_bgr, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1, 2], None, [12, 6, 4], [0, 180, 0, 256, 0, 256])
    vec = hist.flatten().astype(np.float32)
    norm = np.linalg.norm(vec)
    return vec / norm if norm > 0 else vec


def _cosine_distance(a: np.ndarray, b: np.ndarray) -> float:
    na, nb = np.linalg.norm(a), np.linalg.norm(b)
    if na == 0 or nb == 0:
        return 0.0
    return 1.0 - float(np.dot(a, b) / (na * nb))


def detect_beats(
    video_path: Path,
    shots: List[Dict[str, float]],
    min_beat_shot_s: float = 20.0,
    sample_interval_s: float = 1.5,
    drift_threshold: float = 0.35,
    embed_fn: Optional[Callable[[np.ndarray], np.ndarray]] = None,
) -> List[Dict[str, Any]]:
    """Divide shots longos em beats por deriva de embedding visual.

    Amostra 1 frame a cada `sample_interval_s` dentro de shots mais longos que
    `min_beat_shot_s`; abre beat novo quando a distância cosseno ao centróide
    corrente ultrapassa `drift_threshold`. `embed_fn` permite plugar o CLIP
    (E2.B); sem ele usa histograma HSV.
    Retorna lista de {'start', 'end', 'reason'} apenas para os beats criados.
    """
    embed = embed_fn or _hsv_embedding
    beats: List[Dict[str, Any]] = []

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        print(f"[Segmentation] OpenCV não conseguiu abrir: {video_path.name}")
        return []

    try:
        for shot in shots:
            shot_len = shot["end"] - shot["start"]
            if shot_len <= min_beat_shot_s:
                continue

            centroid: Optional[np.ndarray] = None
            n_in_beat = 0
            beat_start = shot["start"]
            t = shot["start"]
            shot_beats: List[Dict[str, Any]] = []

            while t < shot["end"]:
                cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
                ok, frame = cap.read()
                if not ok or frame is None:
                    t += sample_interval_s
                    continue

                vec = embed(frame)
                if centroid is None:
                    centroid, n_in_beat = vec, 1
                else:
                    dist = _cosine_distance(vec, centroid)
                    if dist > drift_threshold and (t - beat_start) >= sample_interval_s * 2:
                        shot_beats.append({
                            "start": beat_start, "end": t,
                            "reason": f"deriva visual (dist {dist:.2f})",
                        })
                        beat_start = t
                        centroid, n_in_beat = vec, 1
                    else:
                        # centróide como média incremental do beat corrente
                        centroid = (centroid * n_in_beat + vec) / (n_in_beat + 1)
                        n_in_beat += 1
                t += sample_interval_s

            if shot_beats:  # fecha o último beat até o fim do shot
                shot_beats.append({
                    "start": beat_start, "end": shot["end"],
                    "reason": "trecho final do plano",
                })
                beats.extend(shot_beats)
    finally:
        cap.release()

    if beats:
        print(f"[Segmentation] {len(beats)} beats por deriva visual em {video_path.name}")
    return beats


# Movimento de câmera, calibrado em 21/12/2026 com o gabarito do autor: 40 trechos do
# Making of Monstro para ajustar e 30 de outros vídeos para validar (79% na validação,
# contra 24% da regra anterior). Evidência: evidencias/2026-12-21_{calibracao,validacao}-movimento.
#
# Rótulos (chaves estáveis da faceta camera_motion):
#   static   — estável: tripé ou câmera na mão bem firme (os dois saem iguais nos números)
#   handheld — na mão, com balanço visível
#   walk     — provável deslocamento da câmera (a imagem se expande/encolhe junto com o
#              tremor); classe rara, acertou ~metade na validação
#   chaotic  — provável REC sem querer ou câmera sem olhar: movimento forte e sem padrão
# Direção do pan e zoom ficaram de fora: o movimento de quem está em quadro engana a
# translação média e um rótulo por trecho perde a sequência interna (pan, depois zoom...).
MOTION_LABELS = ("static", "handheld", "walk", "chaotic")

# Densidade padrão, pensada para CPU: até 10 pares por trecho, 1 a cada ~0,5 s. É ajuste
# (segment.motion_max_pairs): numa máquina melhor, mais pares deixam os pares mais juntos
# (60 -> ~1 a cada 0,08 s). Os limites abaixo foram calibrados com 10.
MOTION_MAX_PARES_PADRAO = 10
_MOTION_DT = 0.2         # distância entre os dois quadros de cada par (s)


def motion_signals(video_path: Path, start: float, end: float,
                   max_pares: int = MOTION_MAX_PARES_PADRAO) -> List[Dict[str, float]]:
    """Mede o fluxo óptico do trecho: um dict por par de quadros com translação (px/s na
    resolução 480x270), variação de escala por segundo (zoom) e resíduo (fração de pontos
    que não seguem o movimento global — gente se mexendo, paralaxe, borrão)."""
    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return []
    pares: List[Dict[str, float]] = []
    try:
        span = max(end - start, 0.5)
        max_pares = max(2, int(max_pares))
        espaco = 0.5 * MOTION_MAX_PARES_PADRAO / max_pares  # 10 pares -> 0,5 s, como na calibração
        n = min(max_pares, max(2, int(span / espaco)))
        fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
        pulo = max(0, int(round(_MOTION_DT * fps)) - 1)  # quadros entre os dois do par
        passo = span / (n + 1)
        for i in range(n):
            t0 = start + passo * (i + 1)
            cap.set(cv2.CAP_PROP_POS_MSEC, t0 * 1000.0)
            ok0, f0 = cap.read()
            # o 2º quadro vem lendo adiante, não com outro seek: cada seek redecodifica
            # desde o último quadro-chave e era metade do custo do detector
            for _ in range(pulo):
                cap.grab()
            ok1, f1 = cap.read()
            if not (ok0 and ok1) or f0 is None or f1 is None:
                continue
            g0 = cv2.cvtColor(cv2.resize(f0, (480, 270)), cv2.COLOR_BGR2GRAY)
            g1 = cv2.cvtColor(cv2.resize(f1, (480, 270)), cv2.COLOR_BGR2GRAY)
            pts = cv2.goodFeaturesToTrack(g0, maxCorners=120, qualityLevel=0.01, minDistance=8)
            if pts is None or len(pts) < 8:
                continue
            nxt, status, _ = cv2.calcOpticalFlowPyrLK(g0, g1, pts, None)
            a, b = pts[status.flatten() == 1], nxt[status.flatten() == 1]
            if len(a) < 8:
                continue
            m, inliers = cv2.estimateAffinePartial2D(a, b)
            if m is None:
                continue
            escala = float(np.hypot(m[0, 0], m[1, 0]))
            pares.append({
                "dx": float(m[0, 2]) / _MOTION_DT,
                "dy": float(m[1, 2]) / _MOTION_DT,
                "zoom": (escala - 1.0) / _MOTION_DT,
                "residuo": 1.0 - (float(np.sum(inliers)) / len(a) if inliers is not None else 0.0),
            })
    except Exception as e:
        print(f"[Segmentation] Falha no fluxo óptico ({start:.1f}-{end:.1f}s): {e}")
    finally:
        cap.release()
    return pares


def classify_motion_signals(pares: List[Dict[str, float]]) -> str:
    """Rótulo de movimento a partir dos sinais de motion_signals ('' sem sinal)."""
    if not pares:
        return ""
    dx = np.array([p["dx"] for p in pares])
    dy = np.array([p["dy"] for p in pares])
    zoom = np.array([p["zoom"] for p in pares])
    residuo = np.array([p["residuo"] for p in pares])
    mag = np.hypot(dx, dy)
    med, p90 = float(np.median(mag)), float(np.percentile(mag, 90))
    tremor = float(dx.std() + dy.std())
    res = float(np.median(residuo))
    zoom_medio = float(np.abs(zoom).mean())
    zoom_coerente = float(abs(zoom.sum()) / (np.abs(zoom).sum() + 1e-9))

    if res >= 0.78 and tremor >= 500:
        return "chaotic"
    if med < 12 and p90 < 25:
        return "static"
    if med >= 80 and res >= 0.5 and zoom_medio >= 0.1 and zoom_coerente >= 0.5:
        return "walk"
    return "handheld"


def classify_motion(video_path: Path, start: float, end: float,
                    max_pares: int = MOTION_MAX_PARES_PADRAO) -> str:
    """Movimento de câmera dominante do trecho: static | handheld | walk | chaotic."""
    return classify_motion_signals(motion_signals(video_path, start, end, max_pares))


def segment_video(
    video_path: Path,
    duration: float,
    detect_threshold: float = 27.0,
    min_beat_shot_s: float = 20.0,
    sample_interval_s: float = 1.5,
    drift_threshold: float = 0.35,
    motion_enabled: bool = True,
    motion_max_pairs: int = MOTION_MAX_PARES_PADRAO,
    embed_fn: Optional[Callable[[np.ndarray], np.ndarray]] = None,
    detect_beats_enabled: bool = True,
    shots: Optional[List[Dict[str, float]]] = None,
    keyframe_cut_min_diff: float = DIFERENCA_MIN_PADRAO,
) -> List[Dict[str, Any]]:
    """Orquestra shots + beats + movimento e devolve a lista final de segmentos.

    Retorna [{'start', 'end', 'kind', 'reason', 'motion_label'}] ordenada no tempo.
    Shots que geraram beats são substituídos pelos beats (granularidade final).
    `detect_beats_enabled=False` (perfis de esforço reduzido, E2.C1) para na
    granularidade de shot — também poupa o decode da amostragem de beats.
    `shots` já detectados (a triagem detecta antes, para escolher os quadros dela)
    evitam decodificar o vídeo de novo.
    """
    if shots is None:
        shots = detect_shots(video_path, threshold=detect_threshold, keyframe_cut_min_diff=keyframe_cut_min_diff)
    if not shots:
        shots = [{"start": 0.0, "end": max(duration, 0.0)}]  # plano-sequência: 1 shot único

    beats = detect_beats(
        video_path, shots,
        min_beat_shot_s=min_beat_shot_s,
        sample_interval_s=sample_interval_s,
        drift_threshold=drift_threshold,
        embed_fn=embed_fn,
    ) if detect_beats_enabled else []

    # Shots cobertos por beats saem da lista final; os demais entram como estão
    def _covered(shot: Dict[str, float]) -> bool:
        return any(b["start"] >= shot["start"] - 0.01 and b["end"] <= shot["end"] + 0.01 for b in beats)

    segments: List[Dict[str, Any]] = []
    for shot in shots:
        if not _covered(shot):
            segments.append({
                "start": shot["start"], "end": shot["end"],
                "kind": "shot", "reason": "corte detectado" if len(shots) > 1 else "plano único",
                "motion_label": "",
            })
    for b in beats:
        segments.append({
            "start": b["start"], "end": b["end"],
            "kind": "beat", "reason": b.get("reason", ""),
            "motion_label": "",
        })

    segments.sort(key=lambda s: s["start"])

    if motion_enabled:
        for seg in segments:
            seg["motion_label"] = classify_motion(video_path, seg["start"], seg["end"], motion_max_pairs)

    return segments
