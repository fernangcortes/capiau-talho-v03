"""Serviço de Ingestão de Mídias coordenando hashes, metadados e geração de proxies."""
import json
import os
import shutil
import time
from pathlib import Path
from typing import Dict, Any, Optional, List, Tuple, Union

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.media import AVISO_ORIGINAL_AUSENTE, NOTA_REFAZENDO_PROXY, MediaRepository
from src.core.tasks import TASK_MANAGER
from src.core.exceptions import IngestError
from src.media import proxy_cortado
from src.media.ffmpeg import get_media_metadata, generate_video_proxy, extract_thumbnail_frame, extract_frame
from src.media.image_processing import generate_photo_proxy, generate_photo_proxy_com_parametros
from src.media.natureza import NATUREZA_AUDIO, detectar_natureza
from src.services.hora_midia import hora_do_original
from src.vision.face_engine import process_photo_faces

SUPPORTED_VIDEO = {'.mp4', '.mov', '.mxf', '.mts', '.mkv', '.avi'}
SUPPORTED_AUDIO = {'.wav', '.mp3', '.m4a', '.bwf'}
SUPPORTED_PHOTO = {
    '.jpg', '.jpeg', '.png', '.tiff',
    '.arw', '.cr2', '.nef', '.dng', '.pef', '.raf', '.orf', '.rw2', '.raw'
}

def _registrar_cor_video(conn, video_id: int, filename: str, meta: Dict[str, Any]) -> None:
    """Grava o bloco de cor do vídeo na ingestão (Fase 0 de docs/planos/PLANO_COR_OCIO.md).

    As tags já vieram no `meta` do FFprobe -- não há chamada extra a disco aqui.
    Falha NUNCA derruba a ingestão: cor é acessório, mídia ingerida é o principal
    (mesma regra do E2.A5 escrita em image_semantic.py).
    """
    try:
        from src.color import deteccao
        MediaRepository.update_video_color(conn, video_id, deteccao.resolver(meta))
    except Exception as e:
        print(f"[Cor] Falha ao registrar cor de {filename} (ingestão segue): {e}")


def _registrar_cor_foto(conn, photo_id: int, filename: str, caminho: Path) -> None:
    """Idem para foto: perfil pela extensão (RAW) ou pelo EXIF (JPEG/PNG)."""
    try:
        from src.color import deteccao
        MediaRepository.update_photo_color(conn, photo_id, deteccao.resolver_foto(caminho))
    except Exception as e:
        print(f"[Cor] Falha ao registrar cor de {filename} (ingestão segue): {e}")


def compute_hash(filepath: Path) -> str:
    """Calcula hash SHA-256 parcial/rápido de arquivos grandes para deduplicação."""
    import hashlib
    h = hashlib.sha256()
    bytes_read = 0
    max_bytes = 10 * 1024 * 1024  # Limite de leitura de 10MB para performance
    with open(filepath, 'rb') as f:
        while bytes_read < max_bytes:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
            bytes_read += len(chunk)
    return h.hexdigest()[:32]

class IngestService:
    @staticmethod
    def ingest_file(filepath: Path, project_id: int = 1, copy_original: bool = True, virtual_folder: str = "root") -> Optional[int]:
        """Ingere um único arquivo de mídia (copiando, extraindo metadados e enfileirando proxy). Retorna o ID da mídia."""
        if not filepath.exists():
            raise IngestError(f"Arquivo não encontrado: {filepath}")
            
        ext = filepath.suffix.lower()
        if ext not in SUPPORTED_VIDEO and ext not in SUPPORTED_AUDIO and ext not in SUPPORTED_PHOTO:
            return None
            
        file_hash = compute_hash(filepath)
        filename = filepath.name
        
        # Define diretório de destino original se solicitado copiar
        if copy_original:
            dest_dir = CONFIG.ORIGINALS_DIR
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest_path = dest_dir / filename
            
            # Resolve colisões de nome físico mantendo o hash intacto
            counter = 1
            while dest_path.exists():
                name_stem = filepath.stem
                dest_path = dest_dir / f"{name_stem}_{counter}{ext}"
                counter += 1
                
            shutil.copy2(filepath, dest_path)
            target_path = dest_path
        else:
            target_path = filepath
            
        # Inserção no banco SQLite
        media_id = None
        media_type = None
        duration = None
        
        with get_db() as conn:
            # Garante que o project_id exista no banco para evitar violação de FOREIGN KEY
            cursor = conn.cursor()
            cursor.execute("SELECT id FROM project WHERE id = ?", (project_id,))
            if not cursor.fetchone():
                cursor.execute("SELECT id FROM project ORDER BY id DESC LIMIT 1")
                p_row = cursor.fetchone()
                if p_row:
                    project_id = p_row["id"]

            if ext in SUPPORTED_VIDEO or ext in SUPPORTED_AUDIO:
                media_type = "video"
                # Determina tipo de vídeo inicial com base na nomenclatura da pasta/arquivo
                filepath_lower = str(filepath).lower()
                if any(k in filepath_lower for k in ["interview", "depoimento", "entrevista"]):
                    video_type = "interview"
                elif any(k in filepath_lower for k in ["broll", "b-roll", "bastidores"]):
                    video_type = "broll"
                else:
                    video_type = "unknown"
                
                # Extrai metadados técnicos e data de gravação
                meta = get_media_metadata(target_path)
                duration = meta['duration']
                hora = hora_do_original(target_path, "video", meta)
                recorded_at = hora.texto if hora and hora.origem == "gravacao" else (
                    meta.get('creation_time') or (hora.texto if hora else None))

                media_id = MediaRepository.add_video(
                    conn,
                    project_id=project_id,
                    filename=filename,
                    filepath=str(target_path).replace('\\', '/'),
                    file_hash=file_hash,
                    video_type=video_type,
                    duration=meta['duration'],
                    fps=meta['fps'],
                    resolution=meta['resolution'],
                    codec=meta['codec'],
                    bitrate=meta['bitrate'],
                    virtual_folder=virtual_folder or "root",
                    recorded_at=recorded_at
                )
                _registrar_cor_video(conn, media_id, filename, meta)
                if ext in SUPPORTED_AUDIO:
                    conn.execute("UPDATE video SET natureza = ? WHERE id = ?", (NATUREZA_AUDIO, media_id))
            else:
                media_type = "photo"
                hora = hora_do_original(target_path, "photo")
                recorded_at = hora.texto if hora else None

                # Inserção de foto
                media_id = MediaRepository.add_photo(
                    conn,
                    project_id=project_id,
                    filename=filename,
                    filepath=str(target_path).replace('\\', '/'),
                    file_hash=file_hash,
                    virtual_folder=virtual_folder or "root",
                    recorded_at=recorded_at
                )
                _registrar_cor_foto(conn, media_id, filename, target_path)
                
        # Agenda as tarefas em background APÓS fechar a conexão do banco para evitar database is locked
        if media_type == "video":
            TASK_MANAGER.executor.submit(
                IngestService._generate_video_proxy_task,
                media_id,
                target_path,
                duration
            )
        elif media_type == "photo":
            TASK_MANAGER.executor.submit(
                IngestService._generate_photo_proxy_task,
                project_id,
                media_id,
                target_path
            )
        return media_id


    @staticmethod
    def ingest_external_path(path_obj: Path, project_id: int, target_virtual_folder: str = "root", preserve_subfolders: bool = True) -> Dict[str, Any]:
        """Varre recursivamente uma pasta externa ou ingere arquivo individual in-place (sem cópia)."""
        ingested_count = 0
        ingested_ids = []
        if path_obj.is_file():
            mid = IngestService.ingest_file(path_obj, project_id, copy_original=False, virtual_folder=target_virtual_folder)
            if mid:
                ingested_count = 1
                ingested_ids.append(mid)
        elif path_obj.is_dir():
            base_folder = target_virtual_folder or "root"
            pending_bins: Dict[str, str] = {}   # path -> nome do bin (deduplicado por pasta, nao por arquivo)

            def virtual_folder_for(file_path: Path) -> str:
                """Mapeia a subpasta de disco para o bin virtual correspondente, registrando os ancestrais."""
                if not preserve_subfolders:
                    return base_folder
                try:
                    rel = file_path.parent.relative_to(path_obj)
                except ValueError:
                    return base_folder
                parts = [p for p in rel.as_posix().split("/") if p and p != "."]
                if not parts:
                    return base_folder
                current = base_folder
                for part in parts:
                    current = f"{current}/{part}"
                    pending_bins.setdefault(current, part)
                return current

            for root, _, files in os.walk(path_obj):
                for f in files:
                    filepath = Path(root) / f
                    try:
                        mid = IngestService.ingest_file(
                            filepath, project_id, copy_original=False,
                            virtual_folder=virtual_folder_for(filepath)
                        )
                        if mid:
                            ingested_count += 1
                            ingested_ids.append(mid)
                    except Exception as ex:
                        print(f"[IngestService] Erro ao ingerir {filepath.name}: {ex}")

            # Registra todos os bins descobertos em uma unica transacao (era 1 commit por arquivo)
            if pending_bins:
                try:
                    with get_db() as conn:
                        for bin_path, bin_name in sorted(pending_bins.items()):
                            parent = bin_path.rsplit("/", 1)[0] if "/" in bin_path else "root"
                            conn.execute("""
                                INSERT INTO media_bin (project_id, name, path, parent_path, color)
                                VALUES (?, ?, ?, ?, ?)
                                ON CONFLICT(project_id, path) DO UPDATE SET
                                    name = excluded.name,
                                    parent_path = excluded.parent_path
                            """, (project_id, bin_name, bin_path, parent, "#8b5cf6"))
                except Exception as ex:
                    print(f"[IngestService] Erro ao registrar bins virtuais: {ex}")

        return {
            "status": "success",
            "ingested_count": ingested_count,
            "media_ids": ingested_ids
        }

    @staticmethod
    def _registrar_natureza(video_id: int, original_path: Path) -> None:
        """Sem faixa de imagem ou imagem parada = material de áudio (fora da visão).
        Roda em segundo plano porque lê quadros; a análise confere de novo.
        Falha nunca derruba a ingestão."""
        try:
            if detectar_natureza(original_path) == NATUREZA_AUDIO:
                with get_db() as conn:
                    conn.execute("UPDATE video SET natureza = ? WHERE id = ?", (NATUREZA_AUDIO, video_id))
                print(f"[Natureza] Vídeo {video_id} ({original_path.name}) é material de áudio.")
        except Exception as e:
            print(f"[Natureza] Falha ao detectar a natureza de {original_path.name} (ingestão segue): {e}")

    @staticmethod
    def _generate_video_proxy_task(video_id: int, original_path: Path, duration: float) -> None:
        """Tarefa executada em ThreadPool para processar o proxy de vídeo pelo FFmpeg.

        O proxy antigo só sai quando o novo está pronto (troca em `_gerar_proxy_com_cor`): os
        originais podem estar num HD desligado, e aí ele é a única imagem que resta."""
        proxy_path = CONFIG.PROXIES_DIR / f"proxy_vid_{video_id}.mp4"
        
        # Callbacks para reportar ao TaskManager
        def on_start(proc: Any) -> None:
            TASK_MANAGER.register_process(video_id, proc)
            TASK_MANAGER.update_progress(str(video_id), 0.0, "running")
            
        def on_prog(percent: float) -> None:
            TASK_MANAGER.update_progress(str(video_id), percent, "running")

        if not original_path.is_file():
            IngestService._avisar_original_ausente(video_id, original_path, proxy_path)
            return

        IngestService._registrar_natureza(video_id, original_path)
        analisado = None

        try:
            with get_db() as conn:
                analisado = IngestService._situacao_da_analise(conn, video_id, duration)
                anterior, falha = MediaRepository.situacao_ao_interromper(
                    MediaRepository.get_video(conn, video_id) or {})
                MediaRepository.update_video_status(
                    conn, video_id, 'transcribing',
                    error_message=NOTA_REFAZENDO_PROXY.get(analisado) or (falha if anterior == 'error' else None))
                
            success = IngestService._gerar_proxy_com_cor(
                video_id, original_path, proxy_path, duration,
                on_start=on_start, on_prog=on_prog)
            
            with get_db() as conn:
                if success:
                    MediaRepository.update_video_status(conn, video_id, analisado or 'ingested')
                    TASK_MANAGER.update_progress(str(video_id), 100.0, "finished")
                    
                    # Capa (thumb_{video_id}.jpg) no instante já escolhido, ou no inicial na primeira vez
                    try:
                        escolhido = (MediaRepository.get_video(conn, video_id) or {}).get("thumbnail_time")
                        instante = IngestService._refazer_capa(video_id, proxy_path, duration, escolhido)
                        if instante is not None:
                            MediaRepository.set_thumbnail_time(conn, video_id, round(instante, 2))
                    except Exception as th_err:
                        print(f"[IngestService] Erro ao extrair thumbnail principal: {th_err}")
                    IngestService._descartar_miniaturas(video_id)

                    # Dispara a geração de miniaturas progressivas em segundo plano
                    TASK_MANAGER.executor.submit(
                        IngestService._generate_timeline_thumbnails_task,
                        video_id, proxy_path, duration
                    )

                    # Dispara a extração de waveform de áudio real em segundo plano
                    TASK_MANAGER.executor.submit(
                        IngestService._generate_waveform_task,
                        video_id, original_path
                    )
                    
                    # S3 Upload in background
                    try:
                        from src.services.s3_service import S3Service
                        s3_service = S3Service.get_instance()
                        if s3_service.enabled:
                            TASK_MANAGER.executor.submit(
                                s3_service.upload_file,
                                proxy_path,
                                f"proxies/proxy_vid_{video_id}.mp4"
                            )
                    except Exception as s3_err:
                        print(f"[IngestService] Erro ao disparar upload do proxy de video para S3: {s3_err}")
                else:
                    # Verifica se foi cancelado de forma manual
                    current_prog = TASK_MANAGER.get_progress().get(str(video_id), {})
                    if current_prog.get("status") == "cancelled":
                        return
                    MediaRepository.update_video_status(
                        conn, video_id, (analisado if proxy_path.is_file() else None) or 'error',
                        error_message="Falha na compressão do proxy pelo FFmpeg"
                    )
                    TASK_MANAGER.update_progress(str(video_id), 0.0, "failed")
        except Exception as e:
            with get_db() as conn:
                MediaRepository.update_video_status(conn, video_id, 'error', error_message=str(e))
            TASK_MANAGER.update_progress(str(video_id), 0.0, "failed")
        finally:
            TASK_MANAGER.unregister_process(video_id)

    @staticmethod
    def _avisar_original_ausente(video_id: int, original_path: Path, proxy_path: Path) -> None:
        """Encerra a tarefa sem tocar no proxy. Com proxy, a situação do vídeo também fica: 'error'
        devolveria à fila da visão um vídeo que já foi analisado."""
        tem_proxy = proxy_path.is_file() and proxy_path.stat().st_size > 0
        mensagem = f"{AVISO_ORIGINAL_AUSENTE}: {original_path}. Ligue o HD do original e refaça. " + (
            "A cópia de trabalho atual foi mantida." if tem_proxy else "Este vídeo está sem cópia de trabalho.")
        with get_db() as conn:
            anterior = (MediaRepository.get_video(conn, video_id) or {}).get("status")
            MediaRepository.update_video_status(
                conn, video_id, anterior if tem_proxy and anterior else 'error', error_message=mensagem)
        TASK_MANAGER.update_progress(str(video_id), 0.0, "failed", log_message=mensagem)

    @staticmethod
    def _situacao_da_analise(conn, video_id: int, duration: float) -> Optional[str]:
        """'analyzed'/'transcribed' quando refazer o proxy não muda a análise; None = ela tem de voltar à fila.

        Volta a que ficou parcial: quadro sem descrição, ou trechos que param antes do fim do vídeo
        (feitos sobre um proxy cortado). A conta sai dos quadros gravados, não do aviso em
        `error_message`, que qualquer tentativa seguinte apaga."""
        video = MediaRepository.get_video(conn, video_id) or {}
        status, _ = MediaRepository.situacao_ao_interromper(video)
        if status not in NOTA_REFAZENDO_PROXY:
            return None
        if video.get("natureza") == NATUREZA_AUDIO:
            return status
        fim, falhos = conn.execute(
            "SELECT MAX(end_time), SUM(COALESCE(descricao, '') = '' OR descricao LIKE 'Análise falhou%' "
            "OR descricao LIKE 'Análise indispon%') FROM video_keyframe WHERE video_id = ?", (video_id,)).fetchone()
        inteira = fim is not None and not falhos and fim >= duration - proxy_cortado.TOLERANCIA_S
        return status if inteira else None

    @staticmethod
    def _refazer_capa(video_id: int, proxy_path: Path, duration: float,
                      escolhido: Optional[float] = None) -> Optional[float]:
        """Extrai a capa do proxy e devolve o instante usado; None = não deu, e a capa antiga fica.

        Extrai num arquivo à parte: além do fim do vídeo o ffmpeg não escreve nada e sai com
        código 0, e a capa antiga passaria por nova."""
        inicial = max(1.0, duration * 0.1)
        nova = CONFIG.THUMBNAILS_DIR / f"thumb_{video_id}.nova.jpg"
        try:
            for instante in dict.fromkeys([inicial if escolhido is None else float(escolhido), inicial, 0.0]):
                nova.unlink(missing_ok=True)
                if extract_frame(proxy_path, instante, nova) and nova.stat().st_size > 0:
                    os.replace(nova, CONFIG.THUMBNAILS_DIR / f"thumb_{video_id}.jpg")
                    return instante
            return None
        finally:
            nova.unlink(missing_ok=True)

    @staticmethod
    def _descartar_miniaturas(video_id: int) -> None:
        """Apaga as miniaturas da timeline vindas do proxy antigo; quem gera pula as que já existem."""
        for antiga in CONFIG.THUMBNAILS_DIR.glob(f"thumb_{video_id}_seq_*.jpg"):
            try:
                antiga.unlink()
            except OSError as e:
                print(f"[IngestService] Miniatura antiga não removida ({antiga.name}): {e}")

    @staticmethod
    def _gerar_proxy_com_cor(video_id: int, original_path: Path, proxy_path: Path,
                             duration: float, on_start=None, on_prog=None) -> bool:
        """Gera o proxy com a transformacao tecnica de entrada da midia (Frente G2b).

        Escreve num `.tmp.mp4` e troca de uma vez (os.replace): o player nunca
        ve um proxy pela metade e, se a geracao falhar, o proxy antigo fica.
        Grava `video.proxy_transform_hash` com o que foi ASSADO (NULL = cru) --
        e esse hash que impede o render de converter duas vezes.
        Sem os filtros necessarios (ex.: build sem zscale), gera cru e avisa.
        """
        from src.color import transformacao
        from src.media import capacidades

        with get_db() as conn:
            linha = MediaRepository.get_video(conn, video_id) or {}
        spec, aviso = transformacao.especificacao(linha)
        if aviso:
            print(f"[Cor] video {video_id}: {aviso}")
        falta = capacidades.faltantes(*transformacao.filtros_necessarios(spec)) if spec else []
        if falta:
            print(f"[Cor] video {video_id}: " + capacidades.mensagem_ausente(
                falta, "converter HDR em SDR no proxy") + " Proxy gerado sem conversao.")
            spec = None
        filtro = transformacao.filtro_entrada(spec, "proxy")

        tmp = proxy_path.with_name(proxy_path.stem + ".tmp.mp4")
        try:
            if tmp.exists():
                tmp.unlink()
        except OSError:
            pass
        ok = generate_video_proxy(
            original_path, tmp, duration,
            resolution=CONFIG.PROXY_RESOLUTION,
            preset=CONFIG.PROXY_PRESET,
            crf=CONFIG.PROXY_CRF,
            on_process_start=on_start,
            on_progress=on_prog,
            filtro_entrada=filtro,
            meta_saida=transformacao.META_SAIDA_BT709 if filtro else None,
        )
        if not ok or not tmp.exists() or tmp.stat().st_size == 0:
            return False
        # O ffmpeg sai com código 0 mesmo quando a leitura do original para no meio
        aviso = proxy_cortado.avaliar(duration, proxy_cortado.medir(tmp), linha.get("natureza"))
        if aviso:
            print(f"[Proxy] video {video_id} ({original_path.name}): {aviso['mensagem']}")
            antiga = proxy_cortado.medir(proxy_path)
            if aviso["estado"] == "ilegivel" or (
                    antiga and not proxy_cortado.avaliar(duration, antiga, linha.get("natureza"))):
                # Nunca trocar uma cópia inteira por uma cortada, nem publicar o que não abre
                tmp.unlink(missing_ok=True)
                return False
        for tentativa in range(10):
            try:
                os.replace(tmp, proxy_path)
                break
            except PermissionError:
                # Windows: o player pode estar lendo o proxy antigo agora.
                time.sleep(0.5 * (tentativa + 1))
        else:
            print(f"[Cor] video {video_id}: proxy novo pronto em {tmp.name}, mas o antigo "
                  "esta em uso; feche a midia no player e regenere de novo.")
            return False
        with get_db() as conn:
            MediaRepository.set_proxy_transform_hash(conn, video_id, transformacao.hash_spec(spec))
        return True

    @staticmethod
    def regenerar_proxy_cor_task(video_id: int) -> None:
        """Regenera SO o proxy desta midia com a transformacao atual (botao/rota).

        Nunca em lote: uma midia por chamada, na fila do TASK_MANAGER. Refaz a
        capa e as miniaturas da timeline (elas vieram do proxy antigo).
        """
        chave = f"proxy-cor-{video_id}"
        TASK_MANAGER.update_progress(chave, 0.0, "running", task_type="proxy_cor")
        try:
            with get_db() as conn:
                linha = MediaRepository.get_video(conn, video_id)
            if not linha:
                raise IngestError(f"video {video_id} nao existe")
            original = Path(linha.get("filepath") or "")
            if not original.is_file():
                raise IngestError(f"original indisponivel: {original}")
            duracao = float(linha.get("duration") or 0.0)
            proxy_path = CONFIG.PROXIES_DIR / f"proxy_vid_{video_id}.mp4"
            ok = IngestService._gerar_proxy_com_cor(
                video_id, original, proxy_path, duracao,
                on_start=lambda proc: TASK_MANAGER.register_process(video_id, proc),
                on_prog=lambda pct: TASK_MANAGER.update_progress(chave, pct, "running",
                                                                 task_type="proxy_cor"))
            if not ok:
                TASK_MANAGER.update_progress(chave, 0.0, "failed", task_type="proxy_cor")
                return
            try:
                IngestService._refazer_capa(video_id, proxy_path, duracao, linha.get("thumbnail_time"))
            except Exception as e:  # noqa: BLE001
                print(f"[Cor] capa do video {video_id} nao refeita: {e}")
            IngestService._descartar_miniaturas(video_id)
            TASK_MANAGER.executor.submit(
                IngestService._generate_timeline_thumbnails_task, video_id, proxy_path, duracao)
            TASK_MANAGER.update_progress(chave, 100.0, "finished", task_type="proxy_cor")
        except Exception as e:  # noqa: BLE001
            print(f"[Cor] regeneracao do proxy {video_id} falhou: {e}")
            TASK_MANAGER.update_progress(chave, 0.0, "failed", task_type="proxy_cor")
        finally:
            TASK_MANAGER.unregister_process(video_id)

    @staticmethod
    def _generate_photo_proxy_task(project_id: int, photo_id: int, original_path: Path) -> None:
        """Tarefa em background para processamento de fotos e reconhecimento facial."""
        proxy_path = CONFIG.PROXIES_DIR / "photos" / f"proxy_photo_{photo_id}.webp"
        
        try:
            with get_db() as conn:
                MediaRepository.update_photo_status(conn, photo_id, 'pending')
                
            success, params_raw = generate_photo_proxy_com_parametros(original_path, proxy_path)
            
            with get_db() as conn:
                if success:
                    MediaRepository.update_photo_status(conn, photo_id, 'ingested')
                    if params_raw is not None:
                        # Estágio 4A: o que o rawpy usou fica registrado (auditoria e
                        # para saber quais fotos ainda estão com a revelação antiga).
                        MediaRepository.update_photo_color(
                            conn, photo_id, {"raw_params_json": json.dumps(params_raw)})
                else:
                    MediaRepository.update_photo_status(conn, photo_id, 'error')
                    
            if success:
                # Roda detecção facial no proxy gerado (fora da transação de status)
                try:
                    process_photo_faces(project_id, photo_id, proxy_path)
                except Exception as fe:
                    print(f"[IngestService] Erro na detecção de rostos da foto {photo_id}: {fe}")
        except Exception as e:
            print(f"[IngestService] Falha crítica no processamento da foto {photo_id}: {e}")
            with get_db() as conn:
                MediaRepository.update_photo_status(conn, photo_id, 'error')

    @staticmethod
    def _generate_timeline_thumbnails_task(video_id: int, filepath: Path, duration: float) -> None:
        """Gera miniaturas de forma progressiva (subdivisão BFS) com throttling inteligente."""
        from src.media.ffmpeg import extract_thumbnail_frame
        
        task_key = f"thumbs-{video_id}"
        TASK_MANAGER.update_progress(task_key, 0.0, "running", task_type="thumbnails")
        
        # Miniaturas cobrem 100% da duração do vídeo (do segundo 0 até o final da mídia)
        max_sec = int(round(duration)) if duration > 0 else 0
        timestamps = list(range(0, max_sec + 1))
        if not timestamps:
            timestamps = [0.0]
            
        n = len(timestamps)
        
        # Algoritmo BFS para ordenar timestamps de forma progressiva (subdivisão binária)
        # Queremos: meio, início útil, fim útil, e depois metades recursivas.
        order_indices = []
        if n > 0:
            if n == 1:
                order_indices = [0]
            elif n == 2:
                order_indices = [0, 1]
            else:
                first = 0
                last = n - 1
                mid = (n - 1) // 2
                
                order_indices = [mid, first, last]
                visited = {mid, first, last}
                
                queue = [(first, mid), (mid, last)]
                while queue:
                    left, right = queue.pop(0)
                    if right - left <= 1:
                        continue
                    m = (left + right) // 2
                    if m not in visited:
                        order_indices.append(m)
                        visited.add(m)
                    queue.append((left, m))
                    queue.append((m, right))
                    
                # Adiciona qualquer restante que possa ter escapado
                for i in range(n):
                    if i not in visited:
                        order_indices.append(i)
                        
        ordered_timestamps = [float(timestamps[idx]) for idx in order_indices]
        
        # Cria diretório de miniaturas se não existir
        CONFIG.THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
        
        successful_extractions = 0
        total_to_extract = len(ordered_timestamps)
        
        try:
            for idx, timestamp in enumerate(ordered_timestamps):
                # Check for cancellation or pause (Option B: exit thread to release slot)
                progress_pct = (successful_extractions / max(1, total_to_extract)) * 100.0
                if task_key in TASK_MANAGER.cancelled_tasks:
                    TASK_MANAGER.update_progress(task_key, round(progress_pct, 1), "cancelled", task_type="thumbnails")
                    print(f"[IngestService] Geração de miniaturas para o vídeo ID {video_id} cancelada.")
                    return
                if task_key in TASK_MANAGER.paused_tasks:
                    TASK_MANAGER.update_progress(task_key, round(progress_pct, 1), "paused", task_type="thumbnails")
                    print(f"[IngestService] Geração de miniaturas para o vídeo ID {video_id} pausada (thread liberada).")
                    return

                # O nome do arquivo segue o padrão de índice baseado no tempo arredondado
                # index = round(time / 1.0) + 1
                file_idx = int(round(timestamp)) + 1
                out_path = CONFIG.THUMBNAILS_DIR / f"thumb_{video_id}_seq_{file_idx:04d}.jpg"
                
                # Se já existir, pula a extração física, mas conta como sucesso
                if out_path.exists() and out_path.stat().st_size > 0:
                    successful_extractions += 1
                else:
                    target_timestamp = min(timestamp, max(0.0, duration - 0.05))
                    success = extract_thumbnail_frame(filepath, target_timestamp, out_path, width=120)
                    if success:
                        successful_extractions += 1
                
                # Reporta o progresso da tarefa
                progress_pct = (successful_extractions / total_to_extract) * 100.0
                TASK_MANAGER.update_progress(task_key, round(progress_pct, 1), "running", task_type="thumbnails")
                
                # Throttling cooperativo com base na atividade do usuário
                if TASK_MANAGER.is_user_active():
                    time.sleep(0.3)  # desacelera
                else:
                    time.sleep(0.02) # velocidade total
                    
            TASK_MANAGER.update_progress(task_key, 100.0, "finished", task_type="thumbnails")
            print(f"[IngestService] Miniaturas geradas com sucesso para o vídeo ID {video_id} ({successful_extractions}/{total_to_extract} frames).")
        except Exception as e:
            print(f"[IngestService] Erro ao gerar miniaturas para o vídeo ID {video_id}: {e}")
            TASK_MANAGER.update_progress(task_key, 0.0, "failed", task_type="thumbnails")

    @staticmethod
    def _generate_waveform_task(video_id: int, original_path: Path) -> None:
        """Extrai e armazena em cache a waveform de áudio real do vídeo."""
        try:
            from src.media.audio_waveform import get_or_generate_waveform
            get_or_generate_waveform(video_id, force=True)
            print(f"[IngestService] Waveform de áudio gerada com sucesso para o vídeo ID {video_id}.")
        except Exception as ex:
            print(f"[IngestService] Erro ao extrair waveform para o vídeo ID {video_id}: {ex}")

    @staticmethod
    def pregenerate_crucial_thumbnails(video_id: int, video_path: Path, crucial_moments: List[float]) -> None:
        """Pré-gera em segundo plano miniaturas em alta definição (HQ, 640px) e baixa definição (LQ) para os momentos cruciais."""
        from src.media.ffmpeg import extract_thumbnail_frame
        try:
            if not video_path.exists() or not crucial_moments:
                return
            proxy_path = CONFIG.PROXIES_DIR / f"proxy_vid_{video_id}.mp4"
            proxy_fallback = proxy_path if proxy_path.exists() else None
            CONFIG.THUMBNAILS_DIR.mkdir(parents=True, exist_ok=True)
            
            for m in crucial_moments:
                ts = float(m)
                file_idx = int(round(ts)) + 1
                hq_path = CONFIG.THUMBNAILS_DIR / f"thumb_{video_id}_seq_{file_idx:04d}_hq.jpg"
                lq_path = CONFIG.THUMBNAILS_DIR / f"thumb_{video_id}_seq_{file_idx:04d}.jpg"
                
                # Gera versão HQ (640px, q:v 2)
                if not hq_path.exists() or hq_path.stat().st_size == 0:
                    extract_thumbnail_frame(video_path, ts, hq_path, width=640, quality=2, proxy_fallback_path=proxy_fallback)
                    
                # Gera versão LQ (160px, q:v 5)
                if not lq_path.exists() or lq_path.stat().st_size == 0:
                    extract_thumbnail_frame(video_path, ts, lq_path, width=160, quality=5, proxy_fallback_path=proxy_fallback)
        except Exception as e:
            print(f"[IngestService] Erro ao pré-gerar miniaturas de momentos cruciais para vídeo {video_id}: {e}")



