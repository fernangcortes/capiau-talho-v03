"""Exportador de Timelines em formatos OpenTimelineIO, XML e EDL para editores profissionais.

O 'opentimelineio' não tem wheel para o Python 3.14 (verificado em 19/07/2026, v0.18.1).
Quando o import falha, a exportação é delegada por subprocesso a um venv Python 3.12
dedicado ('data/venv312', criado via uv) que roda ESTE mesmo módulo como worker.
"""
import os
import sys
import sqlite3
import json
import subprocess
from pathlib import Path

# Import opcional: sem o pacote (ex.: Python sem wheel disponível), o app sobe
# normalmente e a exportação passa a usar o worker 3.12 (se existir).
try:
    import opentimelineio as otio
    OTIO_AVAILABLE = True
except ImportError:
    otio = None
    OTIO_AVAILABLE = False
    print("[EXPORT] Aviso: 'opentimelineio' sem wheel neste Python; exportacao usara o worker do venv 3.12 (data/venv312) se ele existir.")

from src.config import CONFIG
from src.db.connection import get_db
from src.export.ir_timeline import ESTILO_TITULO
from src.export.marcadores_titulos import gerador_fcp7, marcadores_para_otio

_REPO_ROOT = Path(__file__).resolve().parents[2]
_DEFAULT_WORKER_PYTHON = _REPO_ROOT / "data" / "venv312" / "Scripts" / "python.exe"


def _media_target_url(filepath: str, as_uri: bool) -> str:
    """Endereço da mídia no arquivo exportado, no dialeto que o consumidor entende.

    `as_uri=True` produz `file:///D:/.../V%C3%ADdeos/...` — o que o FCP7 XML espera em
    `<pathurl>` e o que Premiere e Resolve leem.

    `as_uri=False` produz `D:/.../Vídeos/...`, caminho absoluto simples com barras
    normais. É o que o .otio precisa: medido em 18/08, o importador de OTIO do Kdenlive
    (26.04.3) NÃO trata `target_url` como URI — ele concatena a pasta do projeto na
    frente e não decodifica o percent-encoding, resultando em
    `C:/Users/FGC/Downloads/file:///D:/.../V%C3%ADdeos/...` e falha ao abrir. Com
    caminho absoluto simples ele reconhece o endereço e religa a mídia.
    """
    if as_uri:
        return Path(filepath).as_uri()
    return Path(filepath).as_posix()


def _bloco_audio_tratado(cut: dict) -> "tuple[Path | None, str | None]":
    """WAV tratado declarado no clipe, candidato a referencia de midia (contrato H1).

    Procura em cut['effects'] o bloco do contrato F3 {"type":"audio_render",
    "status":"ready","ref":...}. Atencao: o WAV tratado contem SOMENTE o trecho
    [in_s, out_s] da fonte e comeca em ZERO - quem trocar a referencia precisa
    zerar os dois ranges (ver o ramo de video/audio em generate_otio_timeline).

    Retorna (caminho, None) quando ha render pronto E o arquivo existe no disco;
    (None, motivo) quando declara pronto mas o arquivo sumiu - conformar apontando
    para arquivo inexistente e pior que nao tratar, entao mantem-se o original e o
    motivo fica registrado no metadado; (None, None) quando nao ha tratamento.
    """
    efeitos = cut.get('effects')
    if not isinstance(efeitos, list):
        return None, None
    bloco = next((e for e in efeitos
                  if isinstance(e, dict) and e.get("type") == "audio_render"), None)
    if not isinstance(bloco, dict) or bloco.get("status") != "ready":
        return None, None
    ref = bloco.get("ref")
    if not isinstance(ref, str) or not ref.strip():
        return None, "audio_render pronto sem 'ref' no bloco de efeitos"
    candidato = Path(ref)
    if not candidato.is_absolute():
        # Contrato F3: ref relativa ao BASE_DIR (ex.: data/audio_tratado/<id>/<hash>.wav).
        # Funciona igual no processo principal e no worker do venv (mesmo modulo, mesmo CONFIG).
        candidato = CONFIG.BASE_DIR / candidato
    if not candidato.is_file():
        return None, f"ref de audio tratado nao encontrada no disco: {ref}"
    return candidato, None


def generate_otio_timeline(timeline_id: int, as_uri: bool = True, use_proxies: bool = False) -> "otio.schema.Timeline":
    """Carrega os cortes salvos na tabela 'timeline' e monta uma timeline do OpenTimelineIO.

    Suporta o formato v2 multipista (tracks nomeadas + posições absolutas com Gaps)
    e o formato legado v1 (lista sequencial de cortes).
    """
    if not OTIO_AVAILABLE:
        raise RuntimeError(
            "Exportação indisponível: o pacote 'opentimelineio' não está instalado neste Python. "
            "Instale com: pip install opentimelineio"
        )
    from src.db.repositories.projects import ProjectRepository

    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("SELECT name, sequence_json, ui_state_json FROM timeline WHERE id = ?", (timeline_id,))
        row = cursor.fetchone()
        if not row:
            raise ValueError(f"Timeline com ID {timeline_id} não encontrada.")

        timeline_name = row['name']
        sequence = ProjectRepository.parse_sequence(row['sequence_json'])
        clips = sequence.get("clips", [])
        tracks_meta = sequence.get("tracks", [])
        timeline_fps = float(sequence.get("fps", 24.0)) or 24.0

        # 1. Criar o objeto de timeline do OTIO
        otio_timeline = otio.schema.Timeline(name=timeline_name)
        for m in marcadores_para_otio(row['ui_state_json'], clips, timeline_fps):
            otio_timeline.tracks.markers.append(otio.schema.Marker(
                name=m["nome"], color=m["cor"], comment=m["comentario"], metadata=m["metadados"],
                marked_range=otio.opentime.TimeRange(
                    start_time=otio.opentime.RationalTime(m["quadro"], timeline_fps),
                    duration=otio.opentime.RationalTime(1, timeline_fps))))
        track_map = {}
        track_names = {t.get("id"): (t.get("name") or t.get("id")) for t in tracks_meta}
        track_kinds = {t.get("id"): (t.get("kind") or "video") for t in tracks_meta}
        ocultas = {t.get("id") for t in tracks_meta if t.get("hidden")}
        # Pistas de IA (sugestões não aceitas) não são exportadas
        ai_track_ids = {t.get("id") for t in tracks_meta if t.get("kind") == "ai"}

        # 2. Agrupar clipes por trilha, ordenados pela posição na timeline
        clips_by_track = {}
        for cut in clips:
            track_id = str(cut.get('track', 'V1'))
            if track_id in ai_track_ids or cut.get("disabled"):
                continue  # IA nao aceita e clipe desligado (tecla F) ficam fora
            clips_by_track.setdefault(track_id, []).append(cut)

        # Ordena as trilhas conforme a ordem definida (de baixo para cima no OTIO)
        track_order = {t.get("id"): t.get("order", idx) for idx, t in enumerate(tracks_meta)}
        sorted_track_ids = sorted(clips_by_track.keys(), key=lambda tid: -track_order.get(tid, 0))

        for track_id in sorted_track_ids:
            track_label = f"{track_id} {track_names.get(track_id, '')}".strip()
            otio_kind = otio.schema.TrackKind.Audio if track_kinds.get(track_id) == "audio" else otio.schema.TrackKind.Video
            track = otio.schema.Track(name=track_label, kind=otio_kind)
            track.metadata["capiau"] = {"kind": track_kinds.get(track_id, "video"), "hidden": track_id in ocultas}
            otio_timeline.tracks.append(track)
            track_map[track_id] = track

            track_clips = sorted(clips_by_track[track_id], key=lambda c: float(c.get('timeline_start', 0.0) or 0.0))
            playhead_s = 0.0

            for cut in track_clips:
                in_s = float(cut.get('in', 0.0))
                out_s = float(cut.get('out', 0.0))
                start_s = float(cut.get('timeline_start', playhead_s) or playhead_s)
                is_photo = cut.get('type') == 'photo'
                is_text = cut.get('type') == 'text'

                if is_text:
                    filepath = None
                    fps = timeline_fps
                    clip_name = f"Title: {cut.get('text', 'Texto')}"
                elif is_photo:
                    # Foto still: referencia o arquivo original; fps = fps da timeline
                    photo_id = cut.get('photo_id')
                    cursor.execute("SELECT filename, filepath FROM photo WHERE id = ?", (photo_id,))
                    p_row = cursor.fetchone()
                    if not p_row:
                        continue
                    filepath = p_row['filepath']
                    if use_proxies and photo_id is not None:
                        p_proxy = CONFIG.PROXIES_DIR / "photos" / f"proxy_photo_{int(photo_id)}.webp"
                        if p_proxy.exists():
                            filepath = str(p_proxy)
                    fps = timeline_fps
                    clip_name = p_row['filename']
                else:
                    video_id = cut.get('video_id')
                    cursor.execute("SELECT filename, filepath, fps FROM video WHERE id = ?", (video_id,))
                    v_row = cursor.fetchone()
                    if not v_row:
                        continue
                    filepath = v_row['filepath']
                    if use_proxies and video_id is not None:
                        v_proxy = CONFIG.PROXIES_DIR / f"proxy_vid_{int(video_id)}.mp4"
                        if v_proxy.exists():
                            filepath = str(v_proxy)
                    fps = float(v_row['fps']) if v_row['fps'] else timeline_fps
                    clip_name = v_row['filename']

                # Gap para posicionar o clipe no ponto correto da timeline
                if start_s > playhead_s + (1.0 / timeline_fps):
                    # `playhead_s` soma o que foi gravado, em quadros inteiros: o arredondamento não acumula
                    gap_frames = int(round((start_s - playhead_s) * timeline_fps))
                    track.append(otio.schema.Gap(
                        source_range=otio.opentime.TimeRange(
                            start_time=otio.opentime.RationalTime(0, timeline_fps),
                            duration=otio.opentime.RationalTime(gap_frames, timeline_fps)
                        )
                    ))
                    playhead_s += gap_frames / timeline_fps

                if is_text:
                    dur_frames = max(1, int(round((out_s - in_s) * fps)))
                    clip_range = otio.opentime.TimeRange(
                        start_time=otio.opentime.RationalTime(0, fps),
                        duration=otio.opentime.RationalTime(dur_frames, fps)
                    )
                    media_ref = otio.schema.GeneratorReference(
                        name="Text", generator_kind="Text" if as_uri else "Title", available_range=clip_range,
                        metadata={"fcp_xml": gerador_fcp7(cut)},  # sem isto o adaptador do .xml falha
                        parameters={"text": str(cut.get("text", "")), "subtext": str(cut.get("subtext", ""))}
                    )
                    clip = otio.schema.Clip(
                        name=clip_name,
                        media_reference=media_ref,
                        source_range=clip_range
                    )
                    clip.metadata["capiau"] = {
                        "type": "text",
                        "text": cut.get("text", ""),
                        "subtext": cut.get("subtext", ""),
                        "fontFamily": cut.get("fontFamily", "Outfit"),
                        "textCategory": cut.get("textCategory", "lower_third"),
                        "keyframes": cut.get("keyframes") or {},
                        **{k: cut[k] for k in (*ESTILO_TITULO, "presetId", "strokeWidth", "strokeColor") if cut.get(k) is not None},
                    }
                    if isinstance(cut.get("legenda"), dict):
                        clip.metadata["capiau"]["legenda"] = cut["legenda"]
                    track.append(clip)
                    playhead_s += dur_frames / fps
                elif is_photo:
                    # Still congelado: source do 0 à duração do clipe na timeline.
                    dur_frames = max(1, int(round((out_s - in_s) * fps)))
                    media_ref = otio.schema.ExternalReference(
                        target_url=_media_target_url(filepath, as_uri),
                        available_range=otio.opentime.TimeRange(
                            start_time=otio.opentime.RationalTime(0, fps),
                            duration=otio.opentime.RationalTime(dur_frames, fps)
                        )
                    )
                    clip_range = otio.opentime.TimeRange(
                        start_time=otio.opentime.RationalTime(0, fps),
                        duration=otio.opentime.RationalTime(dur_frames, fps)
                    )
                    clip = otio.schema.Clip(
                        name=clip_name,
                        media_reference=media_ref,
                        source_range=clip_range
                    )
                    # Enquadramento/Ken Burns preservados como metadados (best-effort;
                    # FCPXML/EDL não renderizam o movimento, mas mantêm posição+duração).
                    # H2: metadado capiau completo nos DOIS ramos.
                    clip.metadata["capiau"] = {
                        "still": True,
                        "effects": cut.get('effects') or [],
                        "audio_tratado": False,
                        "origem": filepath,
                    }
                    track.append(clip)
                    playhead_s += dur_frames / fps
                else:
                    try:
                        raw_speed = float(cut.get("speed") or 1.0)
                        if raw_speed <= 0 or raw_speed != raw_speed:
                            raw_speed = 1.0
                    except (TypeError, ValueError):
                        raw_speed = 1.0
                    is_freeze = bool(cut.get("is_freeze"))
                    speed = 1.0 if is_freeze else min(100.0, max(0.01, raw_speed))
                    reverse = False if is_freeze else bool(cut.get("reverse"))
                    dur_tl_s = max(0.0, out_s - in_s) / speed
                    dur_tl_frames = max(1, int(round(dur_tl_s * fps)))

                    # Contrato H1 (secao 10 do plano): com audio_render ready e o
                    # arquivo no disco, a referencia passa ao WAV TRATADO. O WAV
                    # so conte o trecho [in_s, out_s] da fonte e comeca em ZERO,
                    # entao available_range E source_range vao para start_time=0
                    # com duracao (out_s - in_s) - manter o in_s antigo apontando
                    # ao arquivo curto joga o audio fora de sincronia no Resolve.
                    wav_tratado, motivo_ref = _bloco_audio_tratado(cut)
                    if wav_tratado is not None:
                        dur_avail_frames = max(1, int(round((out_s - in_s) * fps)))
                        media_ref = otio.schema.ExternalReference(
                            target_url=_media_target_url(str(wav_tratado), as_uri),
                            available_range=otio.opentime.TimeRange(
                                start_time=otio.opentime.RationalTime(0, fps),
                                duration=otio.opentime.RationalTime(dur_avail_frames, fps)
                            )
                        )
                        clip_range = otio.opentime.TimeRange(
                            start_time=otio.opentime.RationalTime(0, fps),
                            duration=otio.opentime.RationalTime(dur_tl_frames, fps)
                        )
                    else:
                        # Sem tratamento (ou ref quebrada): original intacto, como sempre.
                        media_ref = otio.schema.ExternalReference(
                            target_url=_media_target_url(filepath, as_uri),
                            available_range=otio.opentime.TimeRange(
                                start_time=otio.opentime.RationalTime(0, fps),
                                duration=otio.opentime.RationalTime(int(round(out_s * fps)), fps)
                            )
                        )

                        clip_range = otio.opentime.TimeRange(
                            start_time=otio.opentime.RationalTime(int(round(in_s * fps)), fps),
                            duration=otio.opentime.RationalTime(dur_tl_frames, fps)
                        )

                    clip = otio.schema.Clip(
                        name=clip_name,
                        media_reference=media_ref,
                        source_range=clip_range
                    )
                    if abs(speed - 1.0) > 1e-9 or reverse:
                        time_scalar = -speed if reverse else speed
                        clip.effects.append(otio.schema.LinearTimeWarp(time_scalar=time_scalar))

                    # Contrato H2: efeitos de Tipo A (audio_eq/audio_dynamics) NAO
                    # atravessam FCPXML/EDL; declara-los no metadado e melhor que
                    # fingir que atravessam. Ref quebrada registra o motivo aqui.
                    capiau_meta = {
                        "still": False,
                        "effects": cut.get('effects') or [],
                        "audio_tratado": wav_tratado is not None,
                        "origem": filepath,
                    }
                    if motivo_ref:
                        capiau_meta["audio_tratado_motivo"] = motivo_ref
                    clip.metadata["capiau"] = capiau_meta

                    track.append(clip)
                    playhead_s += dur_tl_frames / fps

        return otio_timeline

def _resolve_worker_python() -> "Path | None":
    """Python do venv de exportação: override em settings ou o default data/venv312."""
    try:
        from src.services.settings_service import SettingsService
        configured = str(SettingsService.get_settings(None).get("export.worker_python") or "").strip()
        if configured:
            p = Path(configured)
            if p.exists():
                return p
            print(f"[EXPORT] Aviso: export.worker_python aponta para caminho inexistente: {configured}")
    except Exception:
        pass  # settings indisponiveis (ex.: worker standalone) -> usa default
    if _DEFAULT_WORKER_PYTHON.exists():
        return _DEFAULT_WORKER_PYTHON
    return None


def _comando_worker(worker_py: Path, env: dict) -> list:
    """Início da linha de comando do worker; completa `env` quando preciso.

    O python.exe de um venv do uv é só um lançador, e no Windows ele não consegue
    abrir o Python real quando o caminho tem acento (C:/Users/Programação/...):
    sai com "Unable to create process". Nesse caso chama o Python base direto,
    apontando para os pacotes do venv.
    """
    worker_py = Path(worker_py)
    raiz_venv = worker_py.parent.parent
    cfg = raiz_venv / "pyvenv.cfg"
    if os.name != "nt" or not cfg.exists():
        return [str(worker_py)]
    home = ""
    for linha in cfg.read_text(encoding="utf-8", errors="replace").splitlines():
        chave, _, valor = linha.partition("=")
        if chave.strip().lower() == "home":
            home = valor.strip()
    base = Path(home) / "python.exe" if home else None
    if base is None or str(base).isascii() or not base.exists():
        return [str(worker_py)]
    pacotes = str(raiz_venv / "Lib" / "site-packages")
    env["PYTHONPATH"] = os.pathsep.join(p for p in (pacotes, env.get("PYTHONPATH")) if p)
    env["PYTHONUTF8"] = "1"
    return [str(base)]


def _export_via_worker(timeline_id: int, output_format: str, use_proxies: bool = False) -> Path:
    """Roda a exportação num subprocesso do venv 3.12 (que tem o opentimelineio)."""
    worker_py = _resolve_worker_python()
    if worker_py is None:
        raise RuntimeError(
            "Exportação indisponível: 'opentimelineio' não tem wheel neste Python e o venv de "
            "exportação não foi encontrado. Crie-o com: uv venv data/venv312 --python 3.12 && "
            "uv pip install --python data/venv312/Scripts/python.exe opentimelineio otio-fcp-adapter otio-cmx3600-adapter python-dotenv"
        )

    env = os.environ.copy()
    env["CAPIAU_OTIO_WORKER"] = "1"
    env["PYTHONIOENCODING"] = "utf-8"
    # O worker herda os caminhos ativos (testes usam DB/exports temporarios)
    env["CAPIAU_DB_PATH"] = str(CONFIG.DB_PATH)
    env["CAPIAU_EXPORTS_DIR"] = str(CONFIG.EXPORTS_DIR)

    cmd = [*_comando_worker(worker_py, env), "-m", "src.export.otio_export", str(timeline_id), output_format]
    if use_proxies:
        cmd.append("--use-proxies")

    proc = subprocess.run(
        cmd,
        cwd=str(_REPO_ROOT), capture_output=True, text=True,
        encoding="utf-8", errors="replace", timeout=180, env=env,
    )
    if proc.returncode != 0:
        tail = (proc.stderr or proc.stdout or "").strip()[-600:]
        raise RuntimeError(f"Worker de exportacao (venv 3.12) falhou: {tail}")

    for line in reversed((proc.stdout or "").strip().splitlines()):
        line = line.strip()
        if line.startswith("{"):
            return Path(json.loads(line)["path"])
    raise RuntimeError("Worker de exportacao nao devolveu o caminho do arquivo gerado.")


def export_timeline_file(timeline_id: int, output_format: str = "otio", use_proxies: bool = False) -> Path:
    """Exporta a timeline para .otio, .xml ou .edl e retorna o caminho em data/exports/.

    Com o otio importável, roda no próprio processo; sem ele, delega ao worker 3.12.
    """
    if not OTIO_AVAILABLE:
        return _export_via_worker(timeline_id, output_format, use_proxies=use_proxies)
    return _export_in_process(timeline_id, output_format, use_proxies=use_proxies)


def _export_in_process(timeline_id: int, output_format: str = "otio", use_proxies: bool = False) -> Path:
    """Exporta a timeline selecionada para o formato especificado (.otio, .xml ou .edl).

    Salva o arquivo em data/exports/ e retorna o caminho.
    """
    # O .otio vai para o Kdenlive, que quer caminho absoluto simples; o .xml vai para
    # Premiere/Resolve, que esperam URL em <pathurl>. Ver `_media_target_url`.
    otio_timeline = generate_otio_timeline(timeline_id, as_uri=(output_format != "otio"), use_proxies=use_proxies)

    # EDL (CMX 3600) suporta apenas UMA trilha de vídeo: achata as pistas de VÍDEO
    # (clipe da pista mais alta prevalece, como na visualização do programa)
    if output_format == "edl" and len(otio_timeline.tracks) > 1:
        try:
            video_tracks = [t for t in otio_timeline.tracks if t.kind == otio.schema.TrackKind.Video]
            # EDL não tem texto: título ou legenda por cima apagaria o corte de vídeo que está embaixo
            video_tracks = [t for t in video_tracks if t.metadata["capiau"]["kind"] != "text"] or video_tracks
            flat_track = otio.algorithms.flatten_stack(video_tracks)
            flat_timeline = otio.schema.Timeline(name=otio_timeline.name)
            flat_timeline.tracks.append(flat_track)
            otio_timeline = flat_timeline
            print("[EXPORT] Timeline multipista achatada em trilha única para EDL.")
        except Exception as flatten_err:
            print(f"[EXPORT] Falha ao achatar timeline para EDL: {flatten_err}")

    if output_format == "xml" and len(otio_timeline.tracks):
        # O adaptador troca por uma referência vazia todo clipe igual a outro (o par vídeo + áudio
        # é igual), e conta com o vídeo antes do áudio. Um número por clipe os mantém distintos.
        pistas = sorted(otio_timeline.tracks, key=lambda t: t.kind == otio.schema.TrackKind.Audio)
        del otio_timeline.tracks[:]
        otio_timeline.tracks.extend(pistas)
        for n, clip in enumerate(otio_timeline.find_clips()):
            clip.metadata["capiau"]["ordem"] = n
        # O adaptador grava o número do quadro como está, e a sequência na taxa da própria duração.
        taxa = otio_timeline.duration().rate
        for m in otio_timeline.tracks.markers:
            m.marked_range = otio.opentime.TimeRange(
                start_time=m.marked_range.start_time.rescaled_to(taxa), duration=otio.opentime.RationalTime(0, taxa))

    CONFIG.EXPORTS_DIR.mkdir(parents=True, exist_ok=True)
    suffix = "_proxy" if use_proxies else ""
    filename = f"timeline_{timeline_id}{suffix}.{output_format}"
    output_path = CONFIG.EXPORTS_DIR / filename

    # Resolver o adaptador do OTIO correto
    adapter_name = "otio_json" if output_format == "otio" else "fcp_xml" if output_format == "xml" else "cmx_3600"
    
    # Exporta para disco usando a API do OpenTimelineIO
    print(f"[EXPORT] Exportando timeline {timeline_id} para {output_path.name}...")
    otio.adapters.write_to_file(otio_timeline, str(output_path), adapter_name=adapter_name)
    print("  [OK] Timeline salva com sucesso!")

    return output_path


if __name__ == "__main__":
    # Modo worker: `python -m src.export.otio_export <timeline_id> <formato> [--use-proxies]`
    # Executado pelo venv 3.12 quando o Python principal nao tem o opentimelineio.
    if os.environ.get("CAPIAU_DB_PATH"):
        CONFIG.DB_PATH = Path(os.environ["CAPIAU_DB_PATH"])
    if os.environ.get("CAPIAU_EXPORTS_DIR"):
        CONFIG.EXPORTS_DIR = Path(os.environ["CAPIAU_EXPORTS_DIR"])

    if not OTIO_AVAILABLE:
        # Nunca re-delegar daqui: worker sem otio e erro de configuracao, nao fallback.
        print("[EXPORT-WORKER] Este Python tambem nao tem o opentimelineio instalado.", file=sys.stderr)
        sys.exit(3)
    if len(sys.argv) < 3:
        print("Uso: python -m src.export.otio_export <timeline_id> <otio|xml|edl> [--use-proxies]", file=sys.stderr)
        sys.exit(2)

    use_proxies = len(sys.argv) > 3 and sys.argv[3] in ("1", "true", "True", "--use-proxies")
    _result_path = _export_in_process(int(sys.argv[1]), sys.argv[2], use_proxies=use_proxies)
    # Ultima linha em JSON: contrato de saida lido pelo processo pai
    print(json.dumps({"path": str(_result_path)}))
