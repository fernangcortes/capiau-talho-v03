"""Serviço de IA e Pipeline orquestrando ASR (transcrição), Visão Multimodal e Clustering."""
import os
import wave
import json
import time
import requests
import subprocess
from pathlib import Path
from typing import List, Dict, Any, Optional

import numpy as np
import scipy.signal
import assemblyai as aai

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.media import MediaRepository
from src.db.repositories.narrative import NarrativeRepository
from src.core.exceptions import PipelineError, ThemeNamingError
from src.nlp.prompt_templates import (
    VISION_PROMPT,
    get_vision_prompt,
    get_triage_prompt,
    get_interview_summary_prompt,
    get_broll_summary_prompt,
    get_video_summary_prompt,
    get_theme_clustering_prompt
)
from src.nlp.prompt_registry import TRIAGE_CATEGORIES, normalizar_categoria
from src.services.analysis_policy import get_profile
from src.services import marca_desatualizada

# Tags de categoria são proibidas como tag de busca: se quase tudo é "making of",
# a tag não discrimina nada — a categoria vive no campo próprio (video/photo.category)
GENERIC_TAG_BLOCKLIST = {
    "making of", "making-of", "makingof", "bastidores", "set de filmagem",
    "set", "filmagem", "cinema", "filme", "video", "vídeo", "foto", "fotografia",
    "imagem", "audiovisual", "b-roll", "broll", "producao", "produção",
    "entrevista", "depoimento", "gravacao", "gravação",
}
from src.db.repositories.entities import EntityRepository, is_identifying_name
from src.nlp.json_parser import extract_json_from_markdown
from src.media import proxy_cortado
from src.media.ffmpeg import extract_audio_mono, extract_frame, has_audio_stream, midia_legivel, quadro_preto, FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO
from src.media.natureza import NATUREZA_AUDIO, detectar_natureza
from src.search.semantic import SemanticSearch
from src.vision.face_engine import process_video_frame_faces, process_photo_faces
from src.core.tasks import TASK_MANAGER
from src.services.settings_service import SettingsService
from src.services.gemini_direto import post_chat, tem_rota
from src.transcription.motores import CHAVE_DO_MOTOR, ErroASR, OpcoesASR, resolver_motores, transcrever

# Quem quer saber o gasto real das chamadas de visão (ex.: scripts/triagem_rodada.py)
# registra aqui uma função; ela recebe {etapa, modelo, uso} a cada resposta da API,
# com o 'usage' da OpenRouter (tokens e 'cost' em US$). Falha do observador não
# atrapalha a chamada.
OBSERVADORES_DE_USO: List[Any] = []


def _avisar_uso(etapa: str, modelo: str, uso: Optional[Dict[str, Any]]) -> None:
    for observador in list(OBSERVADORES_DE_USO):
        try:
            observador({"etapa": etapa, "modelo": modelo, "uso": uso or {}})
        except Exception as e:
            print(f"[Uso] Observador falhou: {e}")


class PipelineService:
    @staticmethod
    def clean_tags(tags: List[str]) -> List[str]:
        """Remove tags genéricas de categoria e duplicatas (case-insensitive)."""
        cleaned = []
        seen = set()
        for tag in tags or []:
            t = str(tag).strip()
            key = t.lower()
            if not t or key in GENERIC_TAG_BLOCKLIST or key in seen:
                continue
            seen.add(key)
            cleaned.append(t)
        return cleaned

    @staticmethod
    def _call_vision_api(messages: list, project_id: Optional[int], log_prefix: str, timeout_floor: float = 0.0) -> Dict[str, Any]:
        """Chama a API de visão com retry no modelo principal e fallback automático.

        Tenta 'llm.vision_model' até 'vision.max_retries' vezes; se todas falharem,
        tenta 'llm.vision_model_fallback' uma vez. Existe para permitir um modelo
        ':free' como padrão sem depender só dele: modelos grátis da OpenRouter falham
        sob carga com "Upstream idle timeout exceeded" (504) com frequência real —
        medido em 17/07/2026, ~metade das chamadas com o prompt de produção.

        Retorna {} se principal E reserva falharem — o chamador decide o que fazer
        (nunca sobrescrever dado bom com o resultado vazio, ver analyze_photo_vision).
        """
        S = SettingsService.get_settings(project_id)
        primary = S.get("llm.vision_model")
        if not tem_rota(S, primary):
            return {}

        fallback = S.get("llm.vision_model_fallback")
        retries = max(1, S.get("vision.max_retries"))
        base_payload = {
            "messages": messages,
            "temperature": S.get("vision.temperature"),
            "max_tokens": S.get("vision.max_tokens"),
            "usage": {"include": True},  # OpenRouter devolve tokens e custo em US$
        }
        timeout = max(S.get("vision.timeout"), timeout_floor)

        def _attempt(model: str) -> Optional[Dict[str, Any]]:
            payload = {**base_payload, "model": model}
            try:
                response = post_chat(S, payload, timeout, log_prefix)
                if response.status_code != 200:
                    print(f"[{log_prefix}] Falha na API de visão (modelo {model}, status {response.status_code}): {response.text[:300]}")
                    return None
                res_json = response.json()
                _avisar_uso(log_prefix, model, res_json.get("usage"))
                if "choices" not in res_json or not res_json["choices"]:
                    # status 200 com corpo de erro (ex.: "Upstream idle timeout
                    # exceeded") acontece de verdade com modelos ':free' sob carga.
                    print(f"[{log_prefix}] Resposta sem 'choices' do modelo {model}: {res_json.get('error', res_json)}")
                    return None
                msg = res_json["choices"][0].get("message", {})
                raw_content = msg.get("content")
                if not isinstance(raw_content, str) or not raw_content.strip():
                    print(f"[{log_prefix}] Resposta sem conteúdo do modelo {model}: {res_json.get('error', res_json)}")
                    return None
                return extract_json_from_markdown(raw_content.strip())
            except Exception as e:
                print(f"[{log_prefix}] Erro ao chamar {model}: {e}")
                return None

        for attempt in range(1, retries + 1):
            result = _attempt(primary)
            if result is not None:
                return result
            print(f"[{log_prefix}] Tentativa {attempt}/{retries} falhou em {primary}.")

        if fallback and fallback != primary:
            print(f"[{log_prefix}] {retries} tentativa(s) esgotada(s) em {primary}; usando reserva {fallback}.")
            result = _attempt(fallback)
            if result is not None:
                return result

        return {}

    @staticmethod
    def call_openrouter_vision_multi(base64_images: List[str], prompt: str, project_id: Optional[int] = None) -> Dict[str, Any]:
        """Chama a API de visão com MÚLTIPLAS imagens em uma única requisição (triagem)."""
        content = [{"type": "text", "text": prompt}]
        for b64 in base64_images:
            content.append({
                "type": "image_url",
                "image_url": {"url": f"data:image/jpeg;base64,{b64}"}
            })
        messages = [{"role": "user", "content": content}]
        return PipelineService._call_vision_api(messages, project_id, "Triage", timeout_floor=40)

    # Quadros da triagem: um por plano, os planos mais longos primeiro
    TRIAGEM_MAX_QUADROS = 6
    TRIAGEM_MIN_QUADROS = 4

    @staticmethod
    def _instantes_da_triagem(duration: float, shots: Optional[List[Dict[str, float]]] = None) -> List[float]:
        """Onde olhar na triagem. Com os planos detectados: o meio de cada plano, dos mais
        longos para os mais curtos, até TRIAGEM_MAX_QUADROS; posições fixas completam até
        TRIAGEM_MIN_QUADROS (plano-sequência também muda por dentro). Sem planos: as
        posições fixas de antes. Antes eram sempre as fixas, que podiam cair todas no
        mesmo plano e perder o que muda no vídeo."""
        fim = max(duration - 0.5, 0.0)
        fixos = [0.1, 0.35, 0.6, 0.85] if duration >= 20 else [0.2, 0.7]
        fixos = [max(0.0, min(duration * f, fim)) for f in fixos]
        if not shots:
            return fixos
        longos = sorted(shots, key=lambda sh: sh["end"] - sh["start"], reverse=True)
        instantes = [max(0.0, min((sh["start"] + sh["end"]) / 2, fim))
                     for sh in longos[:PipelineService.TRIAGEM_MAX_QUADROS]]
        minimo = min(PipelineService.TRIAGEM_MIN_QUADROS, len(fixos) + len(instantes))
        for t in fixos:
            if len(instantes) >= minimo:
                break
            if all(abs(t - u) >= 2.0 for u in instantes):
                instantes.append(t)
        return sorted(instantes)

    @staticmethod
    def triage_video(video_id: int, filepath: Path, duration: float, project_id: int,
                     shots: Optional[List[Dict[str, float]]] = None) -> Dict[str, Any]:
        """Triagem do vídeo: um quadro por plano (ou posições fixas) + contexto barato →
        categoria, secundárias, fora do projeto, título e confiança.

        Persiste category/category_confidence/title e deriva video_type quando o
        atual é 'unknown' (ou quando a triagem discorda com confiança alta).
        Retorna o dict da triagem ({} em falha — o pipeline segue sem categoria).
        """
        import base64

        instantes = PipelineService._instantes_da_triagem(duration, shots)
        triage_dir = CONFIG.CACHE_DIR / f"triage_{video_id}"
        triage_dir.mkdir(exist_ok=True)

        base64_images = []
        try:
            for idx, ts in enumerate(instantes):
                frame_path = triage_dir / f"triage_{idx}.jpg"
                if extract_frame(filepath, ts, frame_path):
                    with open(frame_path, "rb") as f:
                        base64_images.append(base64.b64encode(f.read()).decode("utf-8"))
            if not base64_images:
                return {}

            # Contexto barato: transcrição (se existir), entidades, pasta
            transcript_snippet = ""
            known_entities = []
            with get_db() as conn:
                try:
                    dialogues = NarrativeRepository.get_transcript_dialogues(conn, video_id)
                    if dialogues:
                        transcript_snippet = " ".join([d["text"] for d in dialogues[:6]])
                except Exception:
                    pass
                try:
                    known_entities = EntityRepository.get_known_names(conn, project_id)
                except Exception:
                    pass

            prompt = get_triage_prompt(
                filename=filepath.name,
                folder_hint=filepath.parent.name,
                transcript_snippet=transcript_snippet,
                known_entities=known_entities,
                project_id=project_id
            )
            result = PipelineService.call_openrouter_vision_multi(base64_images, prompt, project_id=project_id)

            distribuicao = PipelineService._distribuicao_da_triagem(result.get("distribuicao"))
            category = normalizar_categoria(result.get("categoria"))
            if not category and distribuicao:
                category = max(distribuicao, key=distribuicao.get)
            if not category:
                return {}
            if distribuicao:
                # A confiança é a probabilidade da categoria escolhida; a margem para a
                # segunda colocada é o sinal de dúvida (o número solto não discriminava)
                confidence = distribuicao.get(category, 0.0)
                ordenadas = sorted(distribuicao.values(), reverse=True)
                margem = round(ordenadas[0] - (ordenadas[1] if len(ordenadas) > 1 else 0.0), 3)
            else:
                try:
                    confidence = float(result.get("confianca", 0.0))
                except Exception:
                    confidence = 0.0
                margem = None
            title = PipelineService._nomes_canonicos(str(result.get("titulo", "")).strip(), project_id)
            detalhe = json.dumps({"distribuicao": distribuicao, "margem": margem,
                                  "justificativa": str(result.get("justificativa") or "").strip() or None},
                                 ensure_ascii=False)
            secundarias = PipelineService._categorias_secundarias(result.get("categorias_secundarias"), category)
            fora = result.get("fora_do_projeto") in (True, "true", "sim", 1)

            S = SettingsService.get_settings(project_id)
            min_conf = S.get("triage.min_confidence")

            with get_db() as conn:
                cursor = conn.cursor()
                cursor.execute(
                    "UPDATE video SET category = ?, category_confidence = ?, title = COALESCE(NULLIF(?, ''), title), "
                    "categorias_secundarias = ?, fora_do_projeto = ?, triagem_detalhe = ? WHERE id = ?",
                    (category, confidence, title, json.dumps(secundarias), int(fora), detalhe, video_id)
                )
                # Deriva video_type por conteúdo: 'depoimento' → interview, resto → broll.
                # Só sobrescreve tipo já definido (por nome de arquivo) com confiança alta.
                derived_type = "interview" if category == "depoimento" else "broll"
                cursor.execute("SELECT video_type FROM video WHERE id = ?", (video_id,))
                row = cursor.fetchone()
                current_type = row["video_type"] if row else "unknown"
                if current_type == "unknown" and confidence >= min_conf:
                    cursor.execute("UPDATE video SET video_type = ? WHERE id = ?", (derived_type, video_id))
                elif current_type != derived_type and confidence >= 0.8:
                    cursor.execute("UPDATE video SET video_type = ? WHERE id = ?", (derived_type, video_id))
                conn.commit()

            print(f"[Triage] Vídeo {video_id}: categoria='{category}' (conf {confidence:.2f}) "
                  f"secundarias={secundarias} fora_do_projeto={fora} título='{title}'")
            return {"categoria": category, "confianca": confidence, "titulo": title,
                    "categorias_secundarias": secundarias, "fora_do_projeto": fora,
                    "distribuicao": distribuicao, "margem": margem}
        except Exception as e:
            print(f"[Triage] Falha na triagem do vídeo {video_id}: {e}")
            return {}
        finally:
            for f in triage_dir.glob("*"):
                try:
                    f.unlink()
                except Exception:
                    pass
            try:
                triage_dir.rmdir()
            except Exception:
                pass

    @staticmethod
    def _detectar_objetos_frame(project_id: int, video_id: int, timestamp: float, frame_path: Path, S,
                                motor: str, avisos_ja_dados: set) -> int:
        """Roda o detector no keyframe e grava as caixas em detected_object. Devolve quantas gravou.

        Indisponível (sem chave, pacote, modelo) vira aviso uma vez por vídeo, não erro.
        """
        from src.vision.detectores import (CONFIANCA_NAO_INFORMADA, EXECUCAO, DetectorIndisponivel,
                                           categoria_da_classe, classes_da_configuracao, detectar)
        try:
            r = detectar(motor, frame_path, classes_da_configuracao(S.get("object.classes_filter")),
                         float(S.get("object.min_confidence")), project_id)
        except DetectorIndisponivel as e:
            if str(e) not in avisos_ja_dados:
                avisos_ja_dados.add(str(e))
                print(f"[Objetos] AVISO: detector '{motor}' indisponível ({e}); vídeo {video_id} segue sem caixas.")
                TASK_MANAGER.update_progress(str(video_id), 0.0, "running", task_type="vision",
                                             log_message=f"Aviso: detector de objetos indisponível: {e}")
            return 0
        except Exception as e:
            print(f"[Objetos] Falha no detector '{motor}' no frame {timestamp:.1f}s: {e}")
            return 0
        for aviso in r.avisos:
            if aviso not in avisos_ja_dados:
                avisos_ja_dados.add(aviso)
                print(f"[Objetos] AVISO: {aviso}")
        with get_db() as conn:
            for d in r.deteccoes:
                conn.execute(
                    "INSERT INTO detected_object (project_id, video_id, timestamp, label, category, bounding_box, "
                    "confidence, detector_model, detector_version, execution_mode, raw_payload, processing_time_ms) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    (project_id, video_id, timestamp, d.label, categoria_da_classe(d.label), json.dumps(d.box),
                     d.confidence if d.confidence is not None else CONFIANCA_NAO_INFORMADA,
                     motor, r.modelo, EXECUCAO.get(motor, "local_cpu"),
                     json.dumps({"confianca_informada": d.confidence is not None}),
                     int(r.latencia_ms)))
            conn.commit()
        return len(r.deteccoes)

    @staticmethod
    def _detectar_planos(project_id: int, source: Path) -> Optional[List[Dict[str, float]]]:
        """Cortes de plano (local, sem API). None em falha: a triagem volta às posições fixas
        e a segmentação detecta de novo."""
        try:
            if not SettingsService.get_settings(project_id).get("vision.use_segments"):
                return None
            from src.vision.segmentation import detect_shots
            S = SettingsService.get_settings(project_id)
            return detect_shots(
                source, threshold=S.get("segment.detect_threshold"),
                keyframe_cut_min_diff=S.get("segment.keyframe_cut_min_diff"),
            ) or None
        except Exception as e:
            print(f"[Triage] Falha ao detectar planos ({e}); triagem com posições fixas.")
            return None

    @staticmethod
    def _conferir_categoria(conn, video_id: int, project_id: int, data: Dict[str, Any]) -> None:
        """Compara a categoria que o resumo final julgou (com todas as descrições e a fala,
        sem ver a da triagem) com a da triagem. Nada roda sozinho:
        - vídeo sem categoria: fica com a do resumo, sem confiança (conta como incerta);
        - concorda: junta as secundárias;
        - discorda: guarda em categoria_resumo (fila de revisão) e, se a do resumo pede
          mais esforço do que a análise teve, marca a análise como desatualizada.
        Correção humana (confiança 1.0) nunca é trocada.
        """
        from src.services.analysis_policy import EFFORT_RANK
        cat = normalizar_categoria(data.get("categoria"))
        if not cat:
            return
        secundarias = PipelineService._categorias_secundarias(data.get("categorias_secundarias"), cat)
        fora = data.get("fora_do_projeto") in (True, "true", "sim", 1)
        row = conn.execute("SELECT category, category_confidence, categorias_secundarias, esforco_analisado, "
                           "analise_desatualizada FROM video WHERE id = ?", (video_id,)).fetchone()
        if not row:
            return
        conn.execute("UPDATE video SET categoria_resumo = ? WHERE id = ?", (cat, video_id))
        atual = normalizar_categoria(row["category"])
        if not atual:
            conn.execute("UPDATE video SET category = ?, category_confidence = NULL, categorias_secundarias = ?, "
                         "fora_do_projeto = ? WHERE id = ?", (cat, json.dumps(secundarias), int(fora), video_id))
            print(f"[Summary] Vídeo {video_id}: sem categoria; o resumo diz '{cat}'.")
            return
        if cat == atual:
            try:
                antigas = json.loads(row["categorias_secundarias"] or "[]")
            except (TypeError, ValueError):
                antigas = []
            juntas = antigas + [c for c in secundarias if c not in antigas]
            if juntas != antigas:
                conn.execute("UPDATE video SET categorias_secundarias = ? WHERE id = ?", (json.dumps(juntas), video_id))
            return
        print(f"[Summary] Vídeo {video_id}: triagem disse '{atual}', o resumo diz '{cat}' (fila de revisão).")
        if row["category_confidence"] is not None and float(row["category_confidence"]) >= 1.0:
            return
        S = SettingsService.get_settings(project_id)
        pede = get_profile(cat, S.get("analysis.effort_overrides"), secundarias=secundarias).effort
        teve = row["esforco_analisado"]
        if teve and EFFORT_RANK[pede] > EFFORT_RANK.get(teve, 2):
            motivo = (f"triagem '{atual}', resumo '{cat}': analisado com esforço '{teve}', "
                      f"a do resumo pede '{pede}'")
            conn.execute("UPDATE video SET analise_desatualizada = ? WHERE id = ?",
                         (marca_desatualizada.trocar_motivo_da_categoria(row["analise_desatualizada"], motivo), video_id))

    @staticmethod
    def _distribuicao_da_triagem(valor: Any) -> Optional[Dict[str, float]]:
        """Distribuição pelas categorias que a triagem devolveu, limpa: chaves canônicas,
        sem negativo, somando 1. None quando não veio ou não serve (cai na confiança solta)."""
        if not isinstance(valor, dict):
            return None
        dist: Dict[str, float] = {}
        for chave, p in valor.items():
            cat = normalizar_categoria(chave)
            try:
                p = float(p)
            except (TypeError, ValueError):
                continue
            if cat and p > 0:
                dist[cat] = dist.get(cat, 0.0) + p
        total = sum(dist.values())
        if total <= 0:
            return None
        return {k: round(v / total, 4) for k, v in sorted(dist.items(), key=lambda kv: -kv[1])}

    @staticmethod
    def _nomes_canonicos(texto: str, project_id: int) -> str:
        """Grafia dos nomes pelo cadastro (aliases + semelhança, src/nlp/name_fixer.py).
        Falha nunca derruba a triagem: o texto volta como veio."""
        if not texto:
            return texto
        try:
            from src.nlp.name_fixer import carregar_regras, corrigir_texto, nomes_do_cadastro, resumir_trocas
            with get_db() as conn:
                novo, trocas = corrigir_texto(texto, "title", carregar_regras(project_id, conn),
                                              nomes_do_cadastro(project_id, conn))
            if trocas:
                print(f"[Nomes] {resumir_trocas(trocas)}")
            return novo
        except Exception as e:
            print(f"[Nomes] Correção de nomes falhou ({e}); texto mantido.")
            return texto

    @staticmethod
    def _categorias_secundarias(valor: Any, principal: Optional[str]) -> List[str]:
        """Lista limpa de categorias secundárias (vídeo misto): canônicas, sem repetir a principal."""
        if isinstance(valor, str):
            valor = [valor]
        saida: List[str] = []
        for item in valor or []:
            chave = normalizar_categoria(item)
            if chave and chave != principal and chave not in saida:
                saida.append(chave)
        return saida

    @staticmethod
    def triage_system1(video_id: int, filepath: Path, duration: float, project_id: int) -> Optional[str]:
        """Triagem local (Laya) antes da visão. Devolve a categoria SÓ no modo 'decide' com confiança
        acima do limiar; em sombra, desligada ou indisponível devolve None e a visão decide.
        A decisão (ou o motivo da falha) fica em system1_decisao de qualquer jeito."""
        try:
            from src.services.system1_service import System1Service
            S = SettingsService.get_settings(project_id)
            if not S.get("triage.system1_enabled"):
                return None
            with get_db() as conn:
                try:
                    dialogues = NarrativeRepository.get_transcript_dialogues(conn, video_id)
                except Exception:
                    dialogues = []
            from src.nlp.prompt_templates import objetivo_do_projeto
            media_state = {
                "objetivo": objetivo_do_projeto(project_id),
                "filename": filepath.name,
                "folder": filepath.parent.name,
                "duration_s": duration,
                "has_audio": has_audio_stream(filepath),
                "speech": " ".join(d["text"] for d in (dialogues or [])[:12]),
            }
            decisao = System1Service().evaluate_triage(media_state, project_id=project_id,
                                                       media_kind="video", media_id=video_id)
            if decisao is None or decisao.category is None:
                return None
            print(f"[System1] Vídeo {video_id}: {decisao.reason} ({decisao.inference_time_ms} ms)")
            if S.get("triage.system1_mode") != "decide" or decisao.escalate_to_system2:
                return None
            with get_db() as conn:
                conn.execute("UPDATE video SET category = ?, category_confidence = ? WHERE id = ?",
                             (decisao.category, decisao.confidence, video_id))
                # Mesma derivação da triagem por visão, só para tipo ainda desconhecido
                conn.execute("UPDATE video SET video_type = ? WHERE id = ? AND video_type = 'unknown'",
                             ("interview" if decisao.category == "depoimento" else "broll", video_id))
                conn.commit()
            return decisao.category
        except Exception as e:
            print(f"[System1] AVISO: triagem local falhou no vídeo {video_id} ({e}); a visão decide.")
            return None

    @staticmethod
    def detect_voice_activity_offline(video_path: Path, video_id: int, project_id: Optional[int] = None) -> bool:
        """Detecção local de voz (VAD) em CPU para pular ASR em B-rolls mudos."""
        temp_wav_path = CONFIG.CACHE_DIR / f"vad_temp_{video_id}.wav"
        if temp_wav_path.exists():
            try:
                temp_wav_path.unlink()
            except Exception:
                pass
            
        cmd = [
            'ffmpeg', '-y', '-i', str(video_path),
            '-vn', '-af', FILTRO_AUDIO_NO_RELOGIO_DO_ARQUIVO,
            '-acodec', 'pcm_s16le', '-ar', '16000', '-ac', '1',
            str(temp_wav_path)
        ]
        try:
            startupinfo = None
            if os.name == 'nt':
                startupinfo = subprocess.STARTUPINFO()
                startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            subprocess.run(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, startupinfo=startupinfo, check=True)
            
            if not temp_wav_path.exists() or temp_wav_path.stat().st_size == 0:
                return False
                
            with wave.open(str(temp_wav_path), 'rb') as w:
                n_frames = w.getnframes()
                if n_frames == 0:
                    return False
                frames = w.readframes(n_frames)
                audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32)
                
            fs = 16000
            if len(audio) < fs * 2:
                return False
                
            # Filtro passa-faixa Butterworth (300Hz - 3000Hz)
            nyq = 0.5 * fs
            low = 300.0 / nyq
            high = 3000.0 / nyq
            b, a = scipy.signal.butter(4, [low, high], btype='band')
            filtered = scipy.signal.lfilter(b, a, audio)
            
            frame_size = int(fs * 0.1)  # frames de 100ms
            n_samples = len(filtered)
            energies = []
            zcrs = []
            
            for i in range(0, n_samples - frame_size, frame_size):
                frame = filtered[i:i+frame_size]
                rms = np.sqrt(np.mean(frame ** 2))
                energies.append(rms)
                zcr = np.sum(np.abs(np.diff(frame > 0))) / len(frame)
                zcrs.append(zcr)
                
            energies_np = np.array(energies)
            zcrs_np = np.array(zcrs)
            
            mean_energy = np.mean(energies_np) if len(energies_np) > 0 else 0
            max_energy = np.max(energies_np) if len(energies_np) > 0 else 0
            
            S = SettingsService.get_settings(project_id)
            energy_threshold = max(S.get("vad.energy_floor"), mean_energy * 1.5)
            speech_frames = 0
            for rms, zcr in zip(energies_np, zcrs_np):
                if rms > energy_threshold and 0.06 <= zcr <= 0.35:
                    speech_frames += 1

            total_frames = len(energies_np)
            speech_ratio = speech_frames / total_frames if total_frames > 0 else 0.0

            return speech_ratio > S.get("vad.speech_ratio_min") and max_energy > S.get("vad.max_energy_min")
        except Exception as e:
            # Não conseguir ouvir não é o mesmo que não haver fala
            print(f"[VAD] Erro na análise offline VAD para {video_path.name}: {e}")
            raise PipelineError(f"Não foi possível ler o áudio de {video_path.name}") from e
        finally:
            if temp_wav_path.exists():
                try:
                    temp_wav_path.unlink()
                except Exception:
                    pass

    @staticmethod
    def _fonte_da_fala(video_id: int, video_path: Path) -> Path:
        """O original; com o HD desligado, a cópia local, desde que esteja inteira.

        Cópia cortada daria uma transcrição pela metade, ou um "sem fala" falso, sem ninguém notar."""
        proxy = proxy_cortado.caminho(video_id)
        # A visão com o HD desligado já chega aqui com a própria cópia: ela também é conferida
        if video_path.exists() and video_path != proxy:
            return video_path
        if not proxy.exists():
            raise PipelineError(f"Arquivo não encontrado: {video_path.name}")
        with get_db() as conn:
            video = MediaRepository.get_video(conn, video_id) or {}
        # Para a fala vale a duração do arquivo, não a da imagem
        aviso = proxy_cortado.avaliar(video.get("duration") or 0, proxy_cortado.medir(proxy), NATUREZA_AUDIO)
        if aviso:
            raise PipelineError(f"Original não encontrado e a cópia local está cortada "
                                f"({aviso['copia_s']:.0f} s de {aviso['original_s']:.0f} s): {video_path.name}")
        return proxy

    @staticmethod
    def conferir_fala_local(video_id: int, video_path: Path, video_type: str, project_id: int,
                            ignorar_detector: bool = False) -> Optional[str]:
        """O que dá para saber sem transcrever, de graça: 'sem_audio', 'sem_fala' ou None (pode ter fala).

        Grava o resultado quando não há o que transcrever. Arquivo que não abre levanta PipelineError:
        antes, com o HD desligado, o vídeo passava por "sem fala"."""
        video_path = PipelineService._fonte_da_fala(video_id, video_path)
        if not has_audio_stream(video_path):
            if not midia_legivel(video_path):
                raise PipelineError(f"Arquivo ilegível: {video_path.name}")
            resultado, motivo = "sem_audio", "O arquivo não tem faixa de áudio"
        elif (video_type in ("broll", "unknown") and not ignorar_detector
              and not PipelineService.detect_voice_activity_offline(video_path, video_id, project_id)):
            resultado, motivo = "sem_fala", "O detector de voz não achou fala"
        else:
            return None
        with get_db() as conn:
            NarrativeRepository.save_transcript_words(conn, video_id, [])
            MediaRepository.set_fala_resultado(conn, video_id, resultado, motivo)
        return resultado

    @staticmethod
    def transcribe_video(video_id: int, video_path: Path, finalizar: bool = True,
                         ignorar_detector: bool = False) -> bool:
        """Executa o pipeline completo de transcrição AssemblyAI (nuvem) e indexação local (Qdrant).

        `finalizar=False` pula resumo e temas: quem chamou (visão, análise completa)
        roda os dois uma vez só, no fim, com fala e imagem juntas.
        `ignorar_detector=True`: a pessoa insistiu num vídeo dado como sem fala; vai direto ao transcritor.
        """
        # Verifica tipo de vídeo no banco
        with get_db() as conn:
            video = MediaRepository.get_video(conn, video_id)
            if not video:
                return False
            video_type = video['video_type']
            project_id = video['project_id']

        # Configurações resolvidas do projeto (motor, chave, idioma, diarização, VAD)
        S = SettingsService.get_settings(project_id)
        plano = resolver_motores(S.get("transcription.engine"), S.get("diarization.engine"), S.get("asr.language"),
                                 S.get("asr.whisper_model"))
        provedor = CHAVE_DO_MOTOR.get(plano.transcricao)
        api_key = S.api_key(provedor) if provedor else None
        if provedor and (not api_key or api_key.startswith("your_")):
            err_msg = f"Chave '{provedor}' não configurada (painel de configurações da IA ou .env)"
            with get_db() as conn:
                MediaRepository.update_video_status(conn, video_id, 'error', error_message=err_msg)
                MediaRepository.set_fala_resultado(conn, video_id, 'falhou', err_msg)
            return False

        # Sem faixa de áudio, ou B-roll (e tipo desconhecido) sem diálogo: nada a transcrever
        try:
            if PipelineService.conferir_fala_local(video_id, video_path, video_type, project_id, ignorar_detector):
                with get_db() as conn:
                    MediaRepository.update_video_status(conn, video_id, 'transcribed')
                return True
            video_path = PipelineService._fonte_da_fala(video_id, video_path)
        except PipelineError as e:
            with get_db() as conn:
                MediaRepository.update_video_status(conn, video_id, 'error', error_message=str(e))
                MediaRepository.set_fala_resultado(conn, video_id, 'falhou', str(e))
            return False

        with get_db() as conn:
            MediaRepository.update_video_status(conn, video_id, 'transcribing')
            MediaRepository.set_fala_resultado(conn, video_id, None)
        TASK_MANAGER.update_progress(str(video_id), 0.0, "running", task_type="transcription")

        temp_audio_path = CONFIG.CACHE_DIR / f"aai_temp_audio_{video_id}.mp3"
        upload_path = video_path
        
        # Tenta extrair áudio leve MP3
        if extract_audio_mono(video_path, temp_audio_path):
            upload_path = temp_audio_path

        try:
            opcoes = OpcoesASR(
                idioma=S.get("asr.language"),
                diarizar=S.get("asr.speaker_labels"),
                max_falantes=S.get("diarization.max_speakers"),
                detectar_entidades=S.get("asr.entity_detection"),
                whisper_modelo=S.get("asr.whisper_model"),
            )
            from src.nlp import vocabulario
            if S.get("asr.vocabulary"):
                with get_db() as conn:
                    opcoes.vocabulario = vocabulario.para_transcritor(conn, project_id)
            try:
                resultado = transcrever(upload_path, plano, opcoes, api_key)
            except ErroASR as e:
                raise PipelineError(str(e)) from e

            print(f"[ASR] Vídeo {video_id}: motor {resultado.motor}, modelo {resultado.modelo_usado or 'não informado'}")
            for aviso in resultado.avisos:
                print(f"[ASR] AVISO: {aviso}")
                TASK_MANAGER.update_progress(str(video_id), 50.0, "running", task_type="transcription",
                                             log_message=f"Aviso: {aviso}")
            entidades = resultado.entidades

            with get_db() as conn:
                words, trocas = vocabulario.corrigir_transcricao(conn, project_id, resultado.palavras)
                if trocas:
                    aviso = "Nomes corrigidos na fala: " + ", ".join(f"{a} -> {b}" for a, b in dict.fromkeys(trocas))
                    print(f"[ASR] {aviso}")
                    TASK_MANAGER.update_progress(str(video_id), 60.0, "running", task_type="transcription", log_message=aviso)
                NarrativeRepository.save_transcript_words(
                    conn, video_id, words, raw_segments=resultado.segmentos_diarizacao
                )
                conn.execute("DELETE FROM transcript_correcao WHERE video_id = ?", (video_id,))  # eram da transcrição anterior
                vocabulario.guardar_original(conn, video_id, resultado.palavras, words)
                conn.execute("DELETE FROM transcript_entity WHERE video_id = ?", (video_id,))
                if entidades:
                    conn.executemany(
                        "INSERT INTO transcript_entity (video_id, entity_type, text, start_time, end_time) "
                        "VALUES (?, ?, ?, ?, ?)",
                        [(video_id, e["entity_type"], e["text"], e["start_time"], e["end_time"])
                         for e in entidades],
                    )
                palavras = NarrativeRepository.get_transcript_words(conn, video_id)
                
            # Indexação semântica no Qdrant
            search_engine = SemanticSearch.get_instance()
            search_engine.index_transcript_chunks(project_id, video_id, palavras, video_type)
            
            if finalizar:
                # Gera resumo automático
                try:
                    PipelineService.generate_video_summary(video_id, "interview", project_id)
                except Exception as sum_err:
                    print(f"[ASR] Aviso: Falha na geração do resumo: {sum_err}")

                # Atribuição incremental aos temas existentes (sem re-clusterizar tudo)
                try:
                    from src.nlp.theme_engine import assign_media_to_themes
                    assign_media_to_themes(project_id, video_id=video_id)
                except Exception as theme_err:
                    print(f"[ASR] Aviso: Falha na atribuição incremental de temas: {theme_err}")

            with get_db() as conn:
                MediaRepository.update_video_status(conn, video_id, 'transcribed')
                MediaRepository.set_fala_resultado(conn, video_id, *(('com_fala',) if palavras else
                                                   ('sem_fala', "O transcritor não achou palavras")))
            TASK_MANAGER.update_progress(str(video_id), 100.0, "finished", task_type="transcription")
            return True
        except Exception as e:
            err_msg = str(e)
            print(f"[ASR] Erro inesperado no pipeline ASR: {err_msg}")
            with get_db() as conn:
                MediaRepository.update_video_status(conn, video_id, 'error', error_message=err_msg)
                MediaRepository.set_fala_resultado(conn, video_id, 'falhou', err_msg)
            TASK_MANAGER.update_progress(str(video_id), 0.0, "failed", task_type="transcription")
            return False
        finally:
            if temp_audio_path.exists():
                try:
                    temp_audio_path.unlink()
                except Exception:
                    pass

    @staticmethod
    def call_openrouter_vision(base64_image: str, extension: str = "jpeg", prompt: Optional[str] = None, project_id: Optional[int] = None) -> Dict[str, Any]:
        """Chama a API do OpenRouter Vision para analisar frames ou fotos.

        'prompt' permite injetar o prompt estruturado com entidades conhecidas do projeto
        (get_vision_prompt); sem ele, usa o prompt legado simples. {} em qualquer falha
        (principal + reserva esgotados, ou chave ausente) -- nunca um placeholder de
        texto fake: o chamador é quem decide não sobrescrever dado bom (ver
        analyze_photo_vision / analyze_video_vision).
        """
        mime_type = "image/jpeg" if extension in ["jpeg", "jpg"] else f"image/{extension}"
        messages = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt or VISION_PROMPT},
                    {
                        "type": "image_url",
                        "image_url": {"url": f"data:{mime_type};base64,{base64_image}"}
                    }
                ]
            }
        ]
        return PipelineService._call_vision_api(messages, project_id, "Vision")

    @staticmethod
    def _register_auto_mentions(
        conn,
        project_id: int,
        known_entities: List[Dict[str, str]],
        analysis: Dict[str, Any],
        video_id: Optional[int] = None,
        photo_id: Optional[int] = None,
        timestamp: Optional[float] = None
    ) -> None:
        """Cria menções automáticas (status='auto') quando a visão cita entidades já catalogadas.

        Só vincula matches exatos (case-insensitive) com o registro de entidades — nunca
        cria entidades novas a partir de palpites do modelo de visão.
        """
        try:
            cursor = conn.cursor()
            
            # Limpa menções anteriores do tipo 'vision_auto' para esta mídia específica
            if photo_id is not None:
                cursor.execute("DELETE FROM entity_mention WHERE photo_id = ? AND source = 'vision_auto'", (photo_id,))
            elif video_id is not None and timestamp is not None:
                cursor.execute("DELETE FROM entity_mention WHERE video_id = ? AND ABS(timestamp - ?) <= 0.1 AND source = 'vision_auto'", (video_id, timestamp))

            known_map = {e["name"].strip().lower(): e for e in (known_entities or [])}
            if not known_map:
                return

            cited = [str(p) for p in (analysis.get("pessoas") or [])] + \
                    [str(o) for o in (analysis.get("objetos") or [])]

            for raw_name in cited:
                key = raw_name.strip().lower()
                match = known_map.get(key)
                if not match:
                    continue
                entity_id = EntityRepository.upsert_entity(
                    conn, project_id, match["name"], match.get("entity_type", "other")
                )
                EntityRepository.add_mention(
                    conn, entity_id, project_id,
                    photo_id=photo_id, video_id=video_id, timestamp=timestamp,
                    source="vision_auto", status="auto"
                )
        except Exception as e:
            print(f"[Vision] Falha ao registrar menções automáticas: {e}")

    @staticmethod
    def _resolve_analysis_source(video_id: int, filepath: Path, duration: float) -> Path:
        """Fonte dos keyframes de análise.

        Padrão: o arquivo ORIGINAL em resolução plena (melhor detalhe para a descrição
        de visão e para o CLIP). Só cai para o proxy 720p se o original estiver ilegível
        — drive externo desconectado, arquivo movido/renomeado ou codec sem decoder —
        para a análise não zerar. (A segmentação continua no proxy por velocidade.)
        """
        proxy_path = CONFIG.PROXIES_DIR / f"proxy_vid_{video_id}.mp4"
        if filepath.exists():
            # Existir não basta: confirma que o ffmpeg realmente decodifica um frame
            probe = CONFIG.CACHE_DIR / f"_probe_src_{video_id}.jpg"
            ok = extract_frame(filepath, max(0.0, min(1.0, duration / 2)), probe)
            try:
                probe.unlink()
            except Exception:
                pass
            if ok:
                return filepath
        if proxy_path.exists():
            print(f"[Vision] Original ilegível/ausente ({filepath.name}); usando proxy 720p do vídeo {video_id}.")
            return proxy_path
        return filepath

    @staticmethod
    def _limites_da_copia(video: Dict[str, Any], fonte: Path) -> tuple:
        """(fonte dos planos, até onde há imagem na fonte dos quadros, aviso da cópia ou None).

        Cópia cortada não serve para achar planos quando o original está à mão: a análise
        pararia no meio sem avisar. Se a própria cópia é a fonte, nenhum quadro é pedido
        depois do fim dela.
        """
        duracao = float(video.get("duration") or 0.0)
        proxy = proxy_cortado.caminho(video["id"])
        medida = proxy_cortado.medir(proxy)
        aviso = proxy_cortado.avaliar(duracao, medida, video.get("natureza"))
        if fonte != proxy:
            return (proxy if medida and not aviso else fonte), duracao, None
        if medida and medida.imagem > 0:
            duracao = min(duracao, medida.imagem) if duracao > 0 else medida.imagem
        return fonte, duracao, aviso

    @staticmethod
    def _subsample_uniform(jobs: List[Dict[str, Any]], max_frames: int) -> List[Dict[str, Any]]:
        """Teto de custo: no máximo `max_frames` keyframes, espalhados no tempo.

        Mantém as pontas (primeiro e último) e distribui o resto uniformemente.
        `max_frames <= 0` = sem teto.
        """
        if max_frames <= 0 or len(jobs) <= max_frames:
            return jobs
        idxs = sorted(set(np.linspace(0, len(jobs) - 1, max_frames).astype(int).tolist()))
        return [jobs[i] for i in idxs]

    @staticmethod
    def _cap_keeping_coverage(jobs: List[Dict[str, Any]], max_frames: int) -> List[Dict[str, Any]]:
        """Teto de custo priorizando COBERTURA: cada trecho distinto antes de fatia extra.

        Subamostrar uniforme por índice trata igual uma fatia redundante de um plano
        de 2 min e um corte distinto de 1s — e acaba apagando o corte enquanto mantém
        dez fatias quase iguais. O trecho apagado não é descrito nem indexado: vira
        material que a busca nunca encontra. Aqui o keyframe representante de cada
        segmento vem primeiro; as fatias extras disputam só o que sobra do orçamento.
        """
        if max_frames <= 0 or len(jobs) <= max_frames:
            return jobs
        representantes = [j for j in jobs if j.get("_representa_trecho")]
        extras = [j for j in jobs if not j.get("_representa_trecho")]

        if len(representantes) >= max_frames:
            # Nem 1 por trecho cabe no teto: aí não há escolha boa, só espalhar no tempo
            return PipelineService._subsample_uniform(representantes, max_frames)

        folga = max_frames - len(representantes)
        escolhidos = representantes + (PipelineService._subsample_uniform(extras, folga) if folga > 0 else [])
        escolhidos.sort(key=lambda j: j["timestamp"])
        return escolhidos

    @staticmethod
    def _plan_keyframes(segments: List[Dict[str, Any]], duration: float, interval: float,
                        min_gap: float, max_frames: int,
                        coverage_floor: bool = True) -> List[Dict[str, Any]]:
        """Escolhe os keyframes a analisar a partir dos segmentos (shots/beats).

        Resolve os dois extremos da segmentação bruta:
        - **Piso de cobertura:** segmento mais longo que `interval` é fatiado em vários
          keyframes de ~`interval` (um plano-sequência de 2 min não fica com 1 frame só).
          `coverage_floor=False` (perfis de esforço reduzido, E2.C1) desliga o piso:
          1 keyframe por segmento, no ponto médio.
        - **Teto de redundância:** keyframes a menos de `min_gap` do anterior são fundidos
          (cortes rápidos deixam de gerar frames quase idênticos).
        - **Teto de custo:** no máximo `max_frames`, subamostrados de forma uniforme.

        Cada keyframe carrega sua própria janela [start,end] para o player pular ao
        ponto exato ao clicar no resultado.
        """
        cap_ts = max(0.0, float(duration) - 0.5)
        raw: List[Dict[str, Any]] = []
        for seg in segments:
            s, e = float(seg["start"]), float(seg["end"])
            seg_dur = max(e - s, 0.0)
            # nº de fatias garantindo que nenhuma passe de `interval` (ceil com folga)
            n = max(1, int(np.ceil(seg_dur / interval - 1e-6))) if (interval > 0 and coverage_floor) else 1
            for i in range(n):
                w_start = s + seg_dur * i / n
                w_end = s + seg_dur * (i + 1) / n
                t = (w_start + w_end) / 2.0
                raw.append({"timestamp": min(t, cap_ts), "start": w_start, "end": w_end,
                            "segment_id": seg.get("id"),
                            "motion_label": seg.get("motion_label"),
                            # A fatia central representa o trecho: é a última a ser
                            # cortada pelo teto, para nenhum shot/beat sumir da busca.
                            "_representa_trecho": (i == n // 2)})

        raw.sort(key=lambda j: j["timestamp"])

        # Funde keyframes próximos demais (mantém o primeiro e estende sua janela)
        kept: List[Dict[str, Any]] = []
        for j in raw:
            if kept and (j["timestamp"] - kept[-1]["timestamp"]) < min_gap:
                kept[-1]["end"] = max(kept[-1]["end"], j["end"])
                # O sobrevivente herda a representação: sua janela agora cobre os dois
                # trechos, então ele não pode ser tratado como fatia descartável.
                kept[-1]["_representa_trecho"] = kept[-1]["_representa_trecho"] or j["_representa_trecho"]
                continue
            kept.append(j)

        # Teto de custo: corta redundância antes de cobertura
        return PipelineService._cap_keeping_coverage(kept, max_frames)

    @staticmethod
    def _gravar_keyframes(project_id: int, video_id: int, descricoes: List[Dict[str, Any]]) -> None:
        """Guarda a descrição de cada keyframe no SQLite (antes só existia no Qdrant).
        É saída da IA: a reanálise substitui o conjunto inteiro do vídeo."""
        with get_db() as conn:
            conn.execute("DELETE FROM video_keyframe WHERE video_id = ?", (video_id,))
            conn.executemany(
                "INSERT INTO video_keyframe (project_id, video_id, timestamp, start_time, end_time, segment_id, "
                "descricao, tags, pessoas, objetos) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [(project_id, video_id, d["timestamp"], d.get("start_time"), d.get("end_time"), d.get("segment_id"),
                  d.get("description", ""), json.dumps(d.get("tags") or [], ensure_ascii=False),
                  json.dumps(d.get("people") or [], ensure_ascii=False),
                  json.dumps(d.get("objects") or [], ensure_ascii=False)) for d in descricoes])
            conn.commit()

    @staticmethod
    def _descricoes_keyframes(project_id: int, video_id: int) -> List[Dict[str, Any]]:
        """Descrições dos keyframes do vídeo: SQLite; análises anteriores a video_keyframe
        ainda só estão no Qdrant, que serve de reserva."""
        with get_db() as conn:
            rows = conn.execute("SELECT timestamp, descricao, tags FROM video_keyframe WHERE video_id = ? "
                                "ORDER BY timestamp", (video_id,)).fetchall()
        if rows:
            return [{"timestamp": r["timestamp"], "description": r["descricao"] or "",
                     "tags": json.loads(r["tags"] or "[]")} for r in rows]
        try:
            return SemanticSearch.get_instance().get_video_vision_frames(project_id, video_id) or []
        except Exception as e:
            print(f"[Summary] Sem descrições de keyframes do vídeo {video_id} no Qdrant: {e}")
            return []

    @staticmethod
    def _categoria_laya(video_id: int) -> Optional[str]:
        """Última categoria que a Laya deu a este vídeo (sombra ou decide); None se nunca respondeu."""
        try:
            from src.services.system1_service import MOTOR_LAYA
            with get_db() as conn:
                row = conn.execute(
                    "SELECT categoria FROM system1_decisao WHERE media_kind = 'video' AND media_id = ? "
                    "AND motor = ? AND categoria IS NOT NULL ORDER BY id DESC LIMIT 1",
                    (video_id, MOTOR_LAYA)).fetchone()
            return row["categoria"] if row else None
        except Exception as e:
            print(f"[Vision] Falha ao ler a decisão da Laya do vídeo {video_id}: {e}")
            return None

    @staticmethod
    def _tem_transcricao(video_id: int) -> bool:
        with get_db() as conn:
            return conn.execute("SELECT 1 FROM transcript WHERE video_id = ? LIMIT 1", (video_id,)).fetchone() is not None

    @staticmethod
    def _transcrever_antes_da_triagem(video_id: int, source: Path) -> None:
        """A fala é o melhor contexto da triagem e da Laya: sem transcrição e com
        áudio, transcreve antes delas. O VAD local de transcribe_video descarta
        b-roll mudo sem custo; só vídeo com fala chega ao ASR. Falha não para a
        visão: fica no log da tarefa que a triagem rodou sem fala."""
        if PipelineService._tem_transcricao(video_id):
            return
        task_key = str(video_id)
        try:
            if not has_audio_stream(source):
                TASK_MANAGER.add_log(task_key, "[ASR] Vídeo sem áudio: triagem sem transcrição.")
                if midia_legivel(source):
                    with get_db() as conn:
                        MediaRepository.set_fala_resultado(conn, video_id, 'sem_audio', "O arquivo não tem faixa de áudio")
                return
            TASK_MANAGER.add_log(task_key, "[ASR] Sem transcrição: transcrevendo antes da triagem.")
            ok = PipelineService.transcribe_video(video_id, source, finalizar=False)
        except Exception as e:
            ok = False
            print(f"[Vision] ASR antes da triagem falhou no vídeo {video_id}: {e}")
        with get_db() as conn:
            # transcribe_video mexe no status; a visão segue em andamento
            MediaRepository.update_video_status(conn, video_id, 'analyzing')
            conn.commit()
        if not ok:
            TASK_MANAGER.add_log(task_key, "[WARN] ASR falhou: triagem_sem_transcricao.", "WARN")
        elif not PipelineService._tem_transcricao(video_id):
            TASK_MANAGER.add_log(task_key, "[ASR] Nenhuma fala detectada: triagem sem transcrição.")

    @staticmethod
    def _conferir_natureza(video_id: int, source: Path, atual: Optional[str]) -> str:
        """A ingestão marca pela extensão e pela sondagem em segundo plano; a análise
        confere de novo (material antigo, como o 555, entrou antes da coluna existir).
        Só promove para áudio: nunca desfaz uma marca 'audio' já gravada."""
        if atual == NATUREZA_AUDIO:
            return NATUREZA_AUDIO
        natureza = detectar_natureza(source)
        if natureza == NATUREZA_AUDIO:
            with get_db() as conn:
                conn.execute("UPDATE video SET natureza = ? WHERE id = ?", (NATUREZA_AUDIO, video_id))
                conn.commit()
            TASK_MANAGER.add_log(str(video_id), "[Natureza] Sem imagem ou imagem parada: material de áudio.")
        return natureza

    @staticmethod
    def classificar_audio(video_id: int, source: Path, project_id: int, duration: float) -> Optional[str]:
        """Camada 2 do áudio: tipo de som, local (PANNs Cnn10 + nível, duração e nome).
        Grava categoria e confiança; a decisão e os sinais ficam em system1_decisao
        (tarefa 'tipo_de_som') para a calibração. Sem o modelo, desligado ou em falha:
        None, e o material segue sem categoria (o VAD do ASR decide se tem fala)."""
        task_key = str(video_id)
        if not SettingsService.get_settings(project_id).get("audio.classificar_tipo"):
            return None
        from src.media import audio_classificador
        from src.services.modelos_locais import ModeloNaoBaixado
        try:
            motor = audio_classificador.carregar_motor()
            r = audio_classificador.classificar(source, duration, motor)
        except ModeloNaoBaixado as e:
            TASK_MANAGER.add_log(task_key, f"[Áudio] {e}. Material segue sem categoria de áudio.", "WARN")
            return None
        except Exception as e:
            print(f"[Áudio] Falha ao classificar o tipo de som do vídeo {video_id}: {e}")
            TASK_MANAGER.add_log(task_key, f"[WARN] Tipo de som não classificado: {e}", "WARN")
            return None
        tipo = "interview" if r.categoria in ("depoimento", "locucao") else "broll"
        with get_db() as conn:
            conn.execute("UPDATE video SET category = ?, category_confidence = ?, "
                         "video_type = CASE WHEN video_type = 'unknown' THEN ? ELSE video_type END WHERE id = ?",
                         (r.categoria, r.confianca, tipo, video_id))
            conn.execute(
                "INSERT INTO system1_decisao (project_id, media_kind, media_id, tarefa, motor, modo, estado_json, "
                "perguntas_json, resposta_json, categoria, confianca, latencia_ms) "
                "VALUES (?, 'video', ?, 'tipo_de_som', ?, 'decide', ?, '[]', ?, ?, ?, ?)",
                (project_id, video_id, motor.nome, json.dumps(r.sinais, ensure_ascii=False),
                 json.dumps({"motivo": r.motivo}, ensure_ascii=False), r.categoria, r.confianca,
                 r.sinais.get("latencia_ms")))
            conn.commit()
        TASK_MANAGER.add_log(task_key, f"[Áudio] Tipo de som: {r.categoria} ({r.confianca:.2f}): {r.motivo}.")
        return r.categoria

    @staticmethod
    def _categoria_do_audio(video_id: int, source: Path, project_id: int, duration: float) -> Optional[str]:
        """Categoria de áudio que vale: a gravada, se já for de áudio (o 'Trilha' antigo
        vira 'trilha'); a correção humana (1,0), mesmo de imagem; senão o classificador."""
        with get_db() as conn:
            row = conn.execute("SELECT category, category_confidence FROM video WHERE id = ?", (video_id,)).fetchone()
        atual = row["category"] if row else None
        categoria = normalizar_categoria(atual, NATUREZA_AUDIO)
        if categoria:
            if categoria != atual:
                with get_db() as conn:
                    conn.execute("UPDATE video SET category = ? WHERE id = ?", (categoria, video_id))
                    conn.commit()
            return categoria
        if atual and row["category_confidence"] is not None and row["category_confidence"] >= 1.0:
            TASK_MANAGER.add_log(str(video_id), f"[Áudio] Categoria '{atual}' foi dada à mão: mantida.")
            return atual
        if atual:
            TASK_MANAGER.add_log(str(video_id), f"[Áudio] '{atual}' não é categoria de áudio: classificando o som.")
        return PipelineService.classificar_audio(video_id, source, project_id, duration)

    @staticmethod
    def _analisar_material_audio(video_id: int, source: Path, project_id: int, finalizar: bool,
                                 duration: float = 0.0) -> bool:
        """Material de áudio (docs/planos/PLANO_AUDIO_CATEGORIAS.md): sem triagem por visão,
        sem quadros, sem CLIP. Camada 2: tipo de som. Camada 3: só o que é fala vai ao
        ASR (o VAD local de transcribe_video ainda filtra quem chegar sem categoria);
        Whisper em música gera lixo."""
        from src.media.audio_classificador import CATEGORIAS_SEM_FALA
        task_key = str(video_id)
        TASK_MANAGER.add_log(task_key, "[Natureza] Material de áudio: sem triagem por visão, quadros e CLIP.")
        categoria = PipelineService._categoria_do_audio(video_id, source, project_id, duration)
        ok = True
        if categoria in CATEGORIAS_SEM_FALA:
            TASK_MANAGER.add_log(task_key, f"[ASR] '{categoria}' não é fala: sem transcrição.")
            if not PipelineService._tem_transcricao(video_id):
                with get_db() as conn:
                    MediaRepository.set_fala_resultado(conn, video_id, 'sem_fala', f"Som classificado como '{categoria}'")
        elif not PipelineService._tem_transcricao(video_id):
            try:
                ok = PipelineService.transcribe_video(video_id, source, finalizar=False)
            except Exception as e:
                ok = False
                print(f"[Vision] ASR do material de áudio {video_id} falhou: {e}")
        if not ok:
            # transcribe_video já gravou o erro no status
            TASK_MANAGER.update_progress(task_key, 0.0, "failed", task_type="vision")
            return False
        if finalizar:
            try:
                PipelineService.generate_video_summary(video_id, None, project_id)
            except Exception as e:
                print(f"[Vision] Falha ao resumir o material de áudio {video_id}: {e}")
            try:
                from src.nlp.theme_engine import assign_media_to_themes
                assign_media_to_themes(project_id, video_id=video_id)
            except Exception as e:
                print(f"[Vision] Falha na atribuição de temas do material de áudio {video_id}: {e}")
        with get_db() as conn:
            MediaRepository.update_video_status(conn, video_id, 'analyzed')
            conn.commit()
        TASK_MANAGER.update_progress(task_key, 100.0, "finished", task_type="vision")
        return True

    @staticmethod
    def triar_video(video_id: int) -> Dict[str, Any]:
        """Só a triagem (docs/planos/REVISAO_CATEGORIAS.md, seção 8, passo 3), sem a análise de
        quadros: natureza -> (áudio: tipo de som) -> ASR se faltar fala -> planos -> Laya
        (sombra) -> triagem por visão. Mesma ordem do começo de analyze_video_vision.
        O status do vídeo volta ao que era (o ASR mexe nele), para o lote de visão não
        tomar o vídeo como análise interrompida. Devolve o que aconteceu."""
        with get_db() as conn:
            video = MediaRepository.get_video(conn, video_id)
        if not video:
            return {"video_id": video_id, "resultado": "nao_encontrado"}
        project_id = video["project_id"]
        filepath = Path(video["filepath"])
        duration = float(video.get("duration") or 0.0)
        status_antes, erro_antes = video.get("status"), video.get("error_message")
        tinha_fala = PipelineService._tem_transcricao(video_id)
        saida: Dict[str, Any] = {"video_id": video_id, "duracao": duration}
        try:
            fonte = PipelineService._resolve_analysis_source(video_id, filepath, duration)
            if PipelineService._conferir_natureza(video_id, fonte, video.get("natureza")) == NATUREZA_AUDIO:
                saida.update(resultado="audio",
                             categoria=PipelineService._categoria_do_audio(video_id, fonte, project_id, duration))
                return saida
            fonte_planos, fim_imagem, aviso_copia = PipelineService._limites_da_copia(video, fonte)
            if aviso_copia and aviso_copia["estado"] == "ilegivel":
                saida.update(resultado="falhou", motivo=aviso_copia["mensagem"])
                return saida
            PipelineService._transcrever_antes_da_triagem(video_id, fonte)
            saida["transcreveu"] = not tinha_fala and PipelineService._tem_transcricao(video_id)
            shots = PipelineService._detectar_planos(project_id, fonte_planos)
            saida["laya"] = PipelineService.triage_system1(video_id, filepath, duration, project_id)
            if saida["laya"]:
                # Laya no modo 'decide' já gravou a categoria: a visão não é chamada
                saida.update(resultado="laya", categoria=saida["laya"])
                return saida
            triagem = PipelineService.triage_video(video_id, fonte, fim_imagem, project_id, shots=shots)
            saida.update(resultado="triado" if triagem else "falhou", **triagem)
            saida["laya"] = PipelineService._categoria_laya(video_id)
            return saida
        finally:
            with get_db() as conn:
                conn.execute("UPDATE video SET status = ?, error_message = ? WHERE id = ?",
                             (status_antes, erro_antes, video_id))
                conn.commit()

    @staticmethod
    def analyze_video_vision(video_id: int, filepath: Path, duration: float, beat_embedder: Optional[str] = None,
                             finalizar: bool = True) -> bool:
        """Decupa frames-chave do vídeo B-roll enviando para LLM multimodal e Qdrant.

        `beat_embedder` ('hsv'|'clip') permite forçar o método de deriva dos beats
        nesta execução (reanálise sob demanda); None usa o setting do projeto.
        `finalizar=False` pula resumo e temas (analyze_video_all roda os dois no fim).
        """
        with get_db() as conn:
            video = MediaRepository.get_video(conn, video_id)
            if not video:
                return False
            project_id = video['project_id']
            category = video.get('category')
            MediaRepository.update_video_status(conn, video_id, 'analyzing')
        TASK_MANAGER.update_progress(str(video_id), 0.0, "running", task_type="vision")

        # Fonte dos keyframes de análise: original em resolução plena por padrão;
        # cai para o proxy 720p só se o original estiver ilegível (offline, movido…)
        frame_source = PipelineService._resolve_analysis_source(video_id, filepath, duration)

        # Áudio (sem imagem ou imagem parada) sai daqui: nada de visão para quem não tem o que ver
        if PipelineService._conferir_natureza(video_id, frame_source, video.get('natureza')) == NATUREZA_AUDIO:
            return PipelineService._analisar_material_audio(video_id, frame_source, project_id, finalizar, duration)

        fonte_planos, fim_imagem, aviso_copia = PipelineService._limites_da_copia(video, frame_source)
        if aviso_copia:
            TASK_MANAGER.add_log(str(video_id), f"[WARN] {aviso_copia['mensagem']} Original não encontrado.", "WARN")
            if aviso_copia["estado"] == "ilegivel":
                # Antes de limpar o índice: a análise que já existe continua valendo
                with get_db() as conn:
                    MediaRepository.update_video_status(
                        conn, video_id, 'error',
                        error_message=f"Análise não feita: o original não foi encontrado. {aviso_copia['mensagem']}")
                TASK_MANAGER.update_progress(str(video_id), 0.0, "failed", task_type="vision")
                return False

        # Fala primeiro: a Laya (sombra) e a triagem por visão leem a transcrição
        PipelineService._transcrever_antes_da_triagem(video_id, frame_source)

        # Planos antes da triagem: ela olha um quadro de cada; a segmentação reaproveita
        proxy_path = CONFIG.PROXIES_DIR / f"proxy_vid_{video_id}.mp4"
        shots = None
        if not category:
            shots = PipelineService._detectar_planos(project_id, fonte_planos)

        # Triagem antes da varredura: categoria (Eixo A) + título curto + video_type por conteúdo
        if not category:
            category = PipelineService.triage_system1(video_id, filepath, duration, project_id)
        if not category:
            triage = PipelineService.triage_video(video_id, frame_source, fim_imagem, project_id, shots=shots)
            category = triage.get("categoria") or None

        # Reanálise limpa: remove vetores antigos deste vídeo (texto + imagem) para
        # não deixar frames órfãos quando a nova segmentação muda os keyframes
        try:
            SemanticSearch.get_instance().delete_video_broll_points(project_id, video_id)
            if SettingsService.get_settings(project_id).get("clip.enabled"):
                from src.search.image_semantic import ImageSearch
                ImageSearch.get_instance().delete_video_images(project_id, video_id)
        except Exception as clean_err:
            print(f"[Vision] Falha ao limpar índice antigo do vídeo {video_id}: {clean_err}")

        video_cache_dir = CONFIG.CACHE_DIR / f"vid_{video_id}"
        video_cache_dir.mkdir(exist_ok=True)

        descriptions_indexed = []
        S = SettingsService.get_settings(project_id)
        interval = S.get("vision.frame_interval")
        # Teto de custo (segurança): a cadência de cobertura é ~1 frame/interval; a folga
        # absorve os frames extras alinhados às fronteiras dos shots sem cortar a cobertura.
        max_frames = max(4, int(np.ceil(fim_imagem / interval)) + 8) if interval > 0 else 8

        # Perfil de esforço (E2.C1): a categoria da triagem decide quanta análise cara
        # este material merece. Sem categoria, o perfil é o completo (comportamento antigo).
        # Piso: categoria incerta (confiança vazia, abaixo do limiar ou Laya discordando)
        # não corta esforço -- erro de triagem não pode virar análise pobre.
        with get_db() as conn:
            row = conn.execute("SELECT category_confidence, categorias_secundarias, fora_do_projeto "
                               "FROM video WHERE id = ?", (video_id,)).fetchone()
        confianca = row["category_confidence"] if row else None
        try:
            secundarias = json.loads(row["categorias_secundarias"] or "[]") if row else []
        except (TypeError, ValueError):
            secundarias = []
        fora = bool(row["fora_do_projeto"]) if row else False
        categoria_laya = PipelineService._categoria_laya(video_id)
        profile = get_profile(category, S.get("analysis.effort_overrides"), confianca=confianca,
                              limiar=S.get("triage.min_confidence"), categoria_laya=categoria_laya,
                              secundarias=secundarias, fora_do_projeto=fora)
        if profile.max_keyframes is not None:
            max_frames = min(max_frames, profile.max_keyframes)
        print(f"[Vision] Video {video_id}: categoria='{category or 'sem categoria'}' "
              f"(conf {confianca if confianca is not None else 'vazia'}, Laya '{categoria_laya or '-'}') "
              f"-> esforco '{profile.effort}' ({profile.label})")

        # Cada job de frame carrega a janela real do trecho (para o payload do Qdrant)
        frame_jobs: List[Dict[str, Any]] = []
        seg_log = ""
        # proxy_path fica definido antes da triagem: o extract_frame dos keyframes usa o
        # proxy como fallback mesmo com vision.use_segments desligado.
        if S.get("vision.use_segments"):
            try:
                from src.vision.segmentation import segment_video
                # Segmentação é decode pesado e independe de resolução: roda no proxy
                # 720p (rápido) quando existir inteiro, senão na fonte dos keyframes.
                seg_source = fonte_planos
                # Método de deriva dos beats: HSV (rápido, default) ou CLIP (preciso, lento).
                # O override tem prioridade sobre o setting (usado na reanálise sob demanda).
                chosen_embedder = beat_embedder or S.get("segment.beat_embedder")
                embed_fn = None
                if chosen_embedder == "clip":
                    try:
                        from src.search.image_semantic import ImageSearch
                        embed_fn = ImageSearch.get_instance().embed_frame_bgr
                    except Exception as clip_err:
                        print(f"[Vision] CLIP indisponível para beats (usando HSV): {clip_err}")
                segments = segment_video(
                    seg_source, fim_imagem,
                    detect_threshold=S.get("segment.detect_threshold"),
                    min_beat_shot_s=S.get("segment.min_beat_shot_s"),
                    sample_interval_s=S.get("segment.beat_sample_interval_s"),
                    drift_threshold=S.get("segment.beat_drift_threshold"),
                    motion_enabled=S.get("segment.motion_enabled"),
                    motion_max_pairs=S.get("segment.motion_max_pairs") or 10,
                    embed_fn=embed_fn,
                    detect_beats_enabled=profile.detect_beats,
                    shots=shots,
                    keyframe_cut_min_diff=S.get("segment.keyframe_cut_min_diff"),
                )
                if segments:
                    with get_db() as conn:
                        MediaRepository.replace_video_segments(conn, project_id, video_id, segments)
                        conn.commit()
                    min_gap = S.get("segment.min_keyframe_gap_s")
                    frame_jobs = PipelineService._plan_keyframes(
                        segments, fim_imagem, interval, min_gap, max_frames,
                        coverage_floor=profile.coverage_floor,
                    )
                    cobertura = f"cobertura <={interval}s, " if profile.coverage_floor else "1 keyframe/segmento, "
                    seg_log = (f"[Vision] Vídeo {video_id}: {len(segments)} segmentos -> {len(frame_jobs)} keyframes "
                               f"({cobertura}min {min_gap}s, esforco '{profile.effort}', "
                               f"baseline {max(1, int(fim_imagem / interval) + 1)})")
            except Exception as seg_err:
                print(f"[Vision] Falha na segmentação do vídeo {video_id}, usando relógio fixo: {seg_err}")
                frame_jobs = []

            # Fora do try: um erro ao logar não pode descartar os keyframes e
            # rebaixar a análise para o relógio fixo (era o que acontecia).
            if seg_log:
                print(seg_log)

        if not frame_jobs:
            # Fallback: relógio fixo legado (frame a cada N segundos)
            t = 0.0
            while t < fim_imagem:
                frame_jobs.append({"timestamp": t, "start": t, "end": min(t + interval, fim_imagem)})
                t += interval
            # O teto do perfil vale também aqui: sem isto, uma falha de segmentação
            # devolveria um vídeo 'cotidiano' ao custo cheio sem ninguém perceber
            # (mesma classe de degradação silenciosa do bug do E2.A5).
            if profile.max_keyframes is not None and len(frame_jobs) > profile.max_keyframes:
                frame_jobs = PipelineService._subsample_uniform(frame_jobs, profile.max_keyframes)
                print(f"[Vision] Video {video_id}: relogio fixo limitado a {len(frame_jobs)} keyframes "
                      f"pelo esforco '{profile.effort}'")

        # Entidades já catalogadas no projeto — o modelo de visão nomeia direto na análise
        known_entities = []
        try:
            with get_db() as conn:
                known_entities = EntityRepository.get_known_names(conn, project_id)
        except Exception as ent_err:
            print(f"[Vision] Falha ao carregar entidades conhecidas: {ent_err}")

        # Detector de objetos: reanálise apaga só as caixas automáticas (curadoria humana fica)
        detector_obj = S.get("object.detector_engine")
        detector_obj = None if detector_obj in (None, "", "none") else detector_obj
        avisos_detector: set = set()
        with get_db() as conn:
            if detector_obj:
                conn.execute("DELETE FROM detected_object WHERE video_id = ? AND status = 'auto'", (video_id,))
            # Os quadros mudam de lugar a cada reanálise: menção automática antiga ficaria órfã
            conn.execute("DELETE FROM entity_mention WHERE video_id = ? AND source = 'vision_auto' AND status = 'auto'", (video_id,))
            conn.commit()

        try:
            total_stamps = len(frame_jobs)
            frames_ok = 0
            quadros_pretos = 0
            for idx, job in enumerate(frame_jobs):
                if TASK_MANAGER.is_cancelled(str(video_id)):
                    print(f"[Vision] Análise do vídeo {video_id} foi cancelada pelo usuário. Encerrando thread.")
                    with get_db() as conn:
                        MediaRepository.update_video_status(conn, video_id, 'ingested')
                    return False
                timestamp = job["timestamp"]
                percent = (idx / total_stamps) * 100.0
                TASK_MANAGER.update_progress(str(video_id), percent, "running", task_type="vision")
                frame_path = video_cache_dir / f"frame_{idx}_{int(timestamp)}s.jpg"
                if not extract_frame(frame_source, timestamp, frame_path, proxy_fallback_path=proxy_path):
                    if quadro_preto(frame_source, timestamp):
                        print(f"[Vision] Quadro preto a {timestamp:.1f}s do vídeo {video_id}: pulado, não conta como falha.")
                        quadros_pretos += 1
                    continue
                frames_ok += 1

                # Roda reconhecimento facial do frame
                try:
                    process_video_frame_faces(project_id, video_id, timestamp, frame_path)
                except Exception as fe:
                    print(f"[Vision] Falha facial no frame {timestamp}s: {fe}")

                # Objetos da lista de classes (object.detector_engine); falha não para a análise
                if detector_obj:
                    PipelineService._detectar_objetos_frame(project_id, video_id, timestamp, frame_path, S,
                                                            detector_obj, avisos_detector)

                # Pessoas confirmadas por rosto neste frame
                detected_people = []
                try:
                    with get_db() as conn:
                        detected_people = PipelineService._rostos_com_nome(
                            conn, "video_id = ? AND ABS(timestamp - ?) <= 0.5", (video_id, timestamp))
                except Exception as e:
                    print(f"[Vision] Falha ao recuperar faces para o vídeo: {e}")

                # Base64 encoding
                import base64
                with open(frame_path, "rb") as img_file:
                    base64_img = base64.b64encode(img_file.read()).decode('utf-8')

                # Sem a categoria: a descrição fica independente e o resumo final confere a triagem
                vision_prompt = get_vision_prompt(known_entities, detected_people, project_id=project_id)
                analysis = PipelineService.call_openrouter_vision(base64_img, "jpg", prompt=vision_prompt, project_id=project_id)
                if not analysis:
                    # Chamada falhou -- pula este keyframe em vez de indexar uma
                    # descricao vazia (um "buraco" silencioso na busca e menos
                    # ruim que texto de erro poluindo o indice).
                    print(f"[Vision] Falha no keyframe {timestamp:.1f}s do vídeo {video_id}: pulando.")
                    try:
                        frame_path.unlink()
                    except Exception:
                        pass
                    continue
                frame_tags = PipelineService.clean_tags(analysis.get("tags", []))
                descriptions_indexed.append({
                    "timestamp": timestamp,
                    "start_time": job["start"],
                    "end_time": job["end"],
                    "segment_id": job.get("segment_id"),
                    "description": analysis.get("descricao", ""),
                    "tags": frame_tags,
                    "people": analysis.get("pessoas", []) or [],
                    "objects": analysis.get("objetos", []) or []
                })

                # Registra no grafo relacional + menções automáticas de entidades reconhecidas
                with get_db() as conn:
                    for tag in frame_tags:
                        NarrativeRepository.add_relation(
                            conn, project_id, "video", str(video_id),
                            "features_element", "theme", tag
                        )
                    PipelineService._register_auto_mentions(
                        conn, project_id, known_entities, analysis,
                        video_id=video_id, timestamp=timestamp
                    )

                # Indexação visual CLIP do keyframe (local, sem custo de API) — reusa
                # o frame já extraído, antes de apagá-lo
                if S.get("clip.enabled"):
                    try:
                        from src.search.image_semantic import ImageSearch
                        from src.vision.shot_scale import SHOT_SCALE_LABELS
                        scale_label = ImageSearch.get_instance().index_video_keyframe(
                            project_id, video_id, frame_path,
                            start_time=job["start"], end_time=job["end"],
                            segment_id=job.get("segment_id"),
                            category=category,
                            camera_motion=job.get("motion_label"),
                        )
                        # Faceta de escala de plano (E2.D1) persiste no segmento
                        if scale_label in SHOT_SCALE_LABELS and job.get("segment_id"):
                            with get_db() as conn:
                                conn.execute(
                                    "UPDATE media_segment SET shot_scale = ? WHERE id = ?",
                                    (scale_label, job["segment_id"])
                                )
                                conn.commit()
                    except Exception as clip_err:
                        print(f"[Vision] Falha na indexação CLIP do frame {timestamp:.1f}s: {clip_err}")

                try:
                    frame_path.unlink()
                except Exception:
                    pass

            total_jobs = len(frame_jobs) - quadros_pretos
            successful_frames = len(descriptions_indexed)
            failed_frames = total_jobs - successful_frames
            failure_ratio = (failed_frames / total_jobs) if total_jobs > 0 else 1.0

            if successful_frames == 0 or failure_ratio > 0.20:
                # Mais de 20% dos frames falharam ou nenhum frame processado — sinaliza erro explícito
                err_msg = f"Falha na análise visual: {failed_frames} de {total_jobs} quadros falharam (taxa de erro > 20%)."
                print(f"[Vision] Vídeo {video_id}: {err_msg}")
                with get_db() as conn:
                    MediaRepository.update_video_status(conn, video_id, 'error', error_message=err_msg)
                TASK_MANAGER.update_progress(str(video_id), 0.0, "failed", task_type="vision")
                return False

            if descriptions_indexed:
                try:
                    search_engine = SemanticSearch.get_instance()
                    search_engine.index_broll_descriptions(project_id, video_id, descriptions_indexed)
                except Exception as qdrant_err:
                    print(f"[Vision] Falha na indexação vetorial Qdrant do vídeo {video_id}: {qdrant_err}")

                # Esforço desta análise registrado ANTES do resumo: a conferência da categoria
                # no resumo compara com ele e pode marcar a análise como desatualizada.
                with get_db() as conn:
                    conn.execute("UPDATE video SET esforco_analisado = ?, analise_desatualizada = NULL WHERE id = ?",
                                 (profile.effort, video_id))
                    conn.commit()

                try:
                    PipelineService._gravar_keyframes(project_id, video_id, descriptions_indexed)
                except Exception as kf_err:
                    print(f"[Vision] Falha ao gravar descrições dos keyframes do vídeo {video_id}: {kf_err}")

                if finalizar:
                    try:
                        PipelineService.generate_video_summary(video_id, "broll", project_id, descriptions_indexed)
                    except Exception as sum_err:
                        print(f"[Vision] Falha ao resumir B-roll: {sum_err}")

                # Enriquecimento pós-análise: aplica nomes confirmados anteriormente
                try:
                    from src.nlp.enrichment_engine import enrich_video_frames
                    enrich_video_frames(project_id, video_id)
                except Exception as enrich_err:
                    print(f"[Vision] Falha no enriquecimento pós-análise: {enrich_err}")

                # Atribuição incremental de temas existentes ao novo material
                if finalizar:
                    try:
                        from src.nlp.theme_engine import assign_media_to_themes
                        assign_media_to_themes(project_id, video_id=video_id)
                    except Exception as theme_err:
                        print(f"[Vision] Falha na atribuição incremental de temas: {theme_err}")

            with get_db() as conn:
                avisos = [f"Aviso: {failed_frames} de {total_jobs} quadros falharam na análise visual."] if failed_frames > 0 else []
                if aviso_copia:
                    avisos.append(f"Análise parcial: só os primeiros {proxy_cortado.relogio(aviso_copia['copia_s'])} de "
                                  f"{proxy_cortado.relogio(aviso_copia['original_s'])} foram vistos. "
                                  "A cópia de trabalho está cortada e o original não foi encontrado.")
                warn_msg = " ".join(avisos) or None
                MediaRepository.update_video_status(conn, video_id, 'analyzed', error_message=warn_msg)
            TASK_MANAGER.update_progress(str(video_id), 100.0, "finished", task_type="vision")
            return True
        except Exception as e:
            err_msg = str(e)
            print(f"[Vision] Falha multimodal no vídeo {video_id}: {err_msg}")
            with get_db() as conn:
                MediaRepository.update_video_status(conn, video_id, 'error', error_message=err_msg)
            TASK_MANAGER.update_progress(str(video_id), 0.0, "failed", task_type="vision")
            return False
        finally:
            # Limpa pasta temporária
            for f in video_cache_dir.glob("*"):
                try:
                    f.unlink()
                except Exception:
                    pass
            try:
                video_cache_dir.rmdir()
            except Exception:
                pass

    @staticmethod
    def _rostos_com_nome(conn, onde: str, params: tuple) -> List[Dict[str, Any]]:
        """Rostos identificados que podem entrar no pedido à visão.

        Nome provisório de grupo ("Pessoa Desconhecida (Grupo 31)") fica fora: o modelo o
        copiava para a descrição como se fosse o nome da pessoa.
        """
        pessoas = []
        for r in conn.execute(f"SELECT name, bounding_box FROM face WHERE {onde}", params).fetchall():
            if not is_identifying_name(r["name"]):
                continue
            try:
                bbox = json.loads(r["bounding_box"]) if r["bounding_box"] else None
            except Exception:
                bbox = None
            pessoas.append({"name": r["name"], "bbox": bbox})
        return pessoas

    @staticmethod
    def preparar_foto(photo_id: int, filepath: Path) -> Dict[str, Any]:
        """Imagem e prompt de uma foto, iguais na análise na hora e no lote (lote_fotos)."""
        with get_db() as conn:
            photo = MediaRepository.get_photo(conn, photo_id)
            if not photo:
                raise ValueError(f"foto {photo_id} não encontrada")
            project_id = photo['project_id']
            proxy_path = CONFIG.PROXIES_DIR / "photos" / f"proxy_photo_{photo_id}.webp"
            target_path = proxy_path if proxy_path.exists() else Path(filepath)
            known_entities = []
            try:
                known_entities = EntityRepository.get_known_names(conn, project_id)
            except Exception:
                pass
            detected_people = PipelineService._rostos_com_nome(conn, "photo_id = ?", (photo_id,))
        from src.nlp.prompt_templates import get_photo_vision_prompt
        return {"target_path": target_path, "ext": target_path.suffix.lower().replace('.', ''),
                "known_entities": known_entities,
                "prompt": get_photo_vision_prompt(known_entities, detected_people, project_id=project_id)}

    @staticmethod
    def analyze_photo_vision(photo_id: int, filepath: Path, analise: Optional[Dict[str, Any]] = None) -> bool:
        """Analisa foto de set via API de Visão, SQLite e indexação Qdrant.

        `analise` traz a resposta já pronta (modo lote): grava sem chamar a API.
        """
        with get_db() as conn:
            photo = MediaRepository.get_photo(conn, photo_id)
            if not photo:
                return False
            project_id = photo['project_id']
            MediaRepository.update_photo_status(conn, photo_id, 'pending')
        TASK_MANAGER.update_progress(f"photo-{photo_id}", 0.0, "running", task_type="vision")
            
        try:
            foto = PipelineService.preparar_foto(photo_id, filepath)
            target_path, known_entities = foto["target_path"], foto["known_entities"]
            if analise is not None:
                analysis = analise
            else:
                import base64
                base64_img = base64.b64encode(target_path.read_bytes()).decode('utf-8')
                analysis = PipelineService.call_openrouter_vision(base64_img, foto["ext"], prompt=foto["prompt"], project_id=project_id)
            if not analysis:
                # Chamada falhou (ver call_openrouter_vision) -- NAO sobrescreve a
                # descricao/tags que ja existiam. Devolve status a 'error' para a
                # foto ser retentada, mas sem apagar analise boa anterior.
                print(f"[Vision] Falha na análise da foto {photo_id}: mantendo dados anteriores.")
                with get_db() as conn:
                    MediaRepository.update_photo_status(conn, photo_id, 'error')
                TASK_MANAGER.update_progress(f"photo-{photo_id}", 0.0, "failed", task_type="vision")
                return False
            desc = analysis.get("descricao", "Foto analisada.")
            tags = PipelineService.clean_tags(analysis.get("tags", []))

            # Triagem embutida na mesma chamada: categoria + título
            category = normalizar_categoria(analysis.get("categoria"))
            try:
                cat_conf = float(analysis.get("confianca", 0.0))
            except Exception:
                cat_conf = 0.0
            title = str(analysis.get("titulo", "") or "").strip()

            with get_db() as conn:
                MediaRepository.update_photo_analysis(conn, photo_id, desc, tags)
                # Preserva o texto bruto da visão como fonte para reescritas futuras.
                # burst_group_id volta a NULL: esta foto passou a ter análise própria
                # (a líder de rajada é remarcada logo depois, ao replicar para o grupo).
                conn.execute("UPDATE photo SET raw_description = ?, burst_group_id = NULL WHERE id = ?", (desc, photo_id))
                if category:
                    conn.execute(
                        "UPDATE photo SET category = ?, category_confidence = ?, title = COALESCE(NULLIF(?, ''), title) WHERE id = ?",
                        (category, cat_conf, title, photo_id)
                    )
                elif title:
                    conn.execute("UPDATE photo SET title = ? WHERE id = ?", (title, photo_id))

                for tag in tags:
                    NarrativeRepository.add_relation(
                        conn, project_id, "photo", str(photo_id),
                        "features_element", "theme", tag
                    )
                PipelineService._register_auto_mentions(
                    conn, project_id, known_entities, analysis, photo_id=photo_id
                )

            search_engine = SemanticSearch.get_instance()
            search_engine.index_photo_description(project_id, photo_id, desc, tags)

            # Paleta e temperatura de cor (E2.D2) — local; falha nunca bloqueia a análise
            palette_temp = None
            try:
                from src.vision.palette import classify_palette_file
                palette = classify_palette_file(target_path)
                if palette:
                    palette_temp = palette["palette_temp"]
                    with get_db() as conn:
                        conn.execute(
                            "UPDATE photo SET palette_temp = ?, palette_hex = ? WHERE id = ?",
                            (palette_temp, json.dumps(palette["palette_hex"]), photo_id)
                        )
                        conn.commit()
            except Exception as pal_err:
                print(f"[Vision] Falha na paleta da foto {photo_id}: {pal_err}")

            # Indexação visual CLIP da foto (local, sem custo de API)
            if SettingsService.get_settings(project_id).get("clip.enabled"):
                try:
                    from src.search.image_semantic import ImageSearch
                    ImageSearch.get_instance().index_photo(project_id, photo_id, target_path,
                                                           category=category, palette_temp=palette_temp)
                except Exception as clip_err:
                    print(f"[Vision] Falha na indexação CLIP da foto {photo_id}: {clip_err}")

            # Enriquecimento imediato se já houver entidades confirmadas nesta foto
            try:
                from src.nlp.enrichment_engine import enrich_photo
                enrich_photo(project_id, photo_id)
            except Exception as enrich_err:
                print(f"[Vision] Falha no enriquecimento da foto {photo_id}: {enrich_err}")

            try:
                from src.nlp.theme_engine import assign_media_to_themes
                assign_media_to_themes(project_id, photo_id=photo_id)
            except Exception as theme_err:
                print(f"[Vision] Falha na atribuição de temas da foto {photo_id}: {theme_err}")

            TASK_MANAGER.update_progress(f"photo-{photo_id}", 100.0, "finished", task_type="vision")
            return True
        except Exception as e:
            print(f"[Vision] Erro ao analisar foto {photo_id}: {e}")
            with get_db() as conn:
                MediaRepository.update_photo_status(conn, photo_id, 'error')
            TASK_MANAGER.update_progress(f"photo-{photo_id}", 0.0, "failed", task_type="vision")
            return False

    @staticmethod
    def run_project_theme_clustering(project_id: int) -> Dict[str, Any]:
        """Agrupamento temático híbrido: embeddings locais + nomeação por LLM (v2).

        Cai para o clustering legado (LLM único com texto truncado) apenas se o v2 falhar.
        Falta de nome (ThemeNamingError) não cai: o legado chamaria a mesma IA e mexeria nos temas.
        """
        try:
            from src.nlp.theme_engine import run_theme_clustering_v2
            return run_theme_clustering_v2(project_id)
        except ThemeNamingError:
            raise
        except Exception as e:
            print(f"[Clustering] Falha no clustering v2 ({e}), usando fallback legado...")
            return PipelineService._run_legacy_theme_clustering(project_id)

    @staticmethod
    def _run_legacy_theme_clustering(project_id: int) -> Dict[str, Any]:
        """Clustering legado: uma única chamada de LLM com a transcrição truncada em 30k chars."""
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute("""
                SELECT t.id, t.video_id, t.word, t.start_time, t.end_time, t.speaker_id
                FROM transcript t
                JOIN video v ON t.video_id = v.id
                WHERE v.project_id = ? AND v.video_type = 'interview'
                ORDER BY t.video_id, t.start_time
            """, (project_id,))
            rows = cursor.fetchall()
            
        if not rows:
            return {"themes": []}
            
        dialogue_blocks = []
        current_block = []
        current_speaker = None
        current_video = None
        
        for r in rows:
            speaker = r['speaker_id']
            word = r['word']
            vid = r['video_id']
            
            if (current_speaker != speaker) or (current_video != vid):
                if current_block:
                    dialogue_blocks.append({
                        "id": len(dialogue_blocks) + 1,
                        "video_id": current_video,
                        "speaker": current_speaker,
                        "text": " ".join(current_block)
                    })
                current_speaker = speaker
                current_video = vid
                current_block = [word]
            else:
                current_block.append(word)
                
        if current_block:
            dialogue_blocks.append({
                "id": len(dialogue_blocks) + 1,
                "video_id": current_video,
                "speaker": current_speaker,
                "text": " ".join(current_block)
            })
            
        formatted_transcript = ""
        for block in dialogue_blocks:
            formatted_transcript += f"[Bloco ID: {block['id']} | Vídeo ID: {block['video_id']} | Falante: {block['speaker']}]:\n\"{block['text']}\"\n\n"
            
        prompt = get_theme_clustering_prompt(formatted_transcript[:200000])
        
        api_key = CONFIG.OPENROUTER_API_KEY
        if not api_key or api_key == "your_openrouter_api_key_here":
            return {"themes": []}
            
        url = "https://openrouter.ai/api/v1/chat/completions"
        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json"
        }
        payload = {
            "model": CONFIG.TEXT_MODEL,
            "messages": [{"role": "user", "content": prompt}],
            "temperature": 0.3
        }
        
        try:
            response = requests.post(url, headers=headers, json=payload, timeout=35)
            if response.status_code == 200:
                res_json = response.json()
                msg = res_json.get('choices', [{}])[0].get('message', {})
                raw_content = msg.get('content')
                if not isinstance(raw_content, str) or not raw_content.strip():
                    return {"themes": []}
                data = extract_json_from_markdown(raw_content.strip())
                
                with get_db() as conn:
                    for t in data.get("themes", []):
                        theme_id = NarrativeRepository.add_theme(conn, project_id, t["title"], t.get("description", ""))
                        
                        # Mapeia blocos do tema para transcript_id real aproximado no SQLite
                        for block_id in t.get("blocks", []):
                            target_block = next((b for b in dialogue_blocks if b["id"] == block_id), None)
                            if target_block:
                                cursor = conn.cursor()
                                cursor.execute("""
                                    SELECT id FROM transcript 
                                    WHERE video_id = ? AND speaker_id = ?
                                    ORDER BY start_time LIMIT 1
                                """, (target_block["video_id"], target_block["speaker"]))
                                row = cursor.fetchone()
                                if row:
                                    NarrativeRepository.add_transcript_theme(conn, row[0], theme_id)
                                    
                                # Registra no grafo relacional
                                NarrativeRepository.add_relation(
                                    conn, project_id, "video", str(target_block["video_id"]),
                                    "belongs_to_theme", "theme", str(theme_id)
                                )
                return data
            return {"themes": []}
        except Exception as e:
            print(f"[Clustering] Falha de clustering LLM: {e}")
            return {"themes": []}

    @staticmethod
    def _caber(blocos: List[str], limite: int, video_id: int, oque: str) -> str:
        """Junta os blocos até `limite` caracteres. Se não couber tudo, tira blocos espalhados
        pelo vídeo inteiro, nunca o fim: o corte simples jogava fora metade de uma entrevista longa."""
        total = sum(len(b) for b in blocos)
        if total <= limite:
            return "".join(blocos)
        # Um falante só é um bloco só: divide em pedaços para poder escolher ao longo da fala
        pedacos = [b[k:k + 600] for b in blocos for k in range(0, len(b), 600)]
        cabem = max(2, limite // 606)
        print(f"[Summary] Vídeo {video_id}: {oque} com {total} caracteres passa do limite de {limite} "
              f"(summary.transcript_max_chars); vai uma amostra do vídeo inteiro.")
        if cabem >= len(pedacos):
            return "".join(pedacos)[:limite]
        return " [...] ".join(pedacos[k * (len(pedacos) - 1) // (cabem - 1)].strip() for k in range(cabem))[:limite]

    @staticmethod
    def montar_resumo(video_id: int, project_id: int,
                      visual_descriptions: Optional[List[Dict[str, Any]]] = None) -> Optional[Dict[str, Any]]:
        """Pedido do resumo de um vídeo: {"payload", "tem_quadros"}; None se não há fala nem imagem.

        Um resumo só, com tudo o que existir: fala (transcrição), imagem (descrições
        dos keyframes, passadas ou lidas de video_keyframe) e categoria.
        """
        S = SettingsService.get_settings(project_id)
        max_chars = S.get("summary.transcript_max_chars")

        with get_db() as conn:
            # Categoria de triagem (quando existir) contextualiza o sumário
            row = conn.execute("SELECT category FROM video WHERE id = ?", (video_id,)).fetchone()
            category = row["category"] if row else None
            dialogues = NarrativeRepository.get_transcript_dialogues(conn, video_id)
        if visual_descriptions is None:
            visual_descriptions = PipelineService._descricoes_keyframes(project_id, video_id)

        falas = [f"[{b['speaker_id']} | {b['start_time']:.1f}s - {b['end_time']:.1f}s]: \"{b['text']}\"\n\n"
                 for b in dialogues or []]
        linhas = []
        with get_db() as conn:
            for frame in visual_descriptions or []:
                if not frame.get("description"):
                    continue
                nomes = [e["name"] for e in EntityRepository.get_entities_for_media(conn, video_id=video_id, timestamp=frame["timestamp"])["entities"]
                         if e["entity_type"] == "person" and e["name"] not in frame["description"]]
                quem = f" (Pessoas confirmadas: {', '.join(nomes)})" if nomes else ""
                linhas.append(f"[Tempo: {frame['timestamp']:.1f}s]: {frame['description']}{quem} (Tags visuais: {', '.join(frame.get('tags') or [])})\n")
        fala = PipelineService._caber(falas, max_chars, video_id, "a fala")
        quadros = PipelineService._caber(linhas, max_chars, video_id, "a descrição dos quadros")

        if fala and quadros:
            prompt = get_video_summary_prompt(fala, quadros, project_id=project_id, category=category)
        elif fala:
            prompt = get_interview_summary_prompt(fala, project_id=project_id, category=category)
        elif quadros:
            prompt = get_broll_summary_prompt(quadros, project_id=project_id, category=category)
        else:
            return None

        from src.nlp.llm_text import raciocinio
        return {"tem_quadros": bool(quadros), "payload": {
            "model": S.get("llm.text_model"),
            "messages": [{"role": "user", "content": prompt}],
            "temperature": S.get("summary.temperature"),
            **raciocinio(S.get("llm.text_model"), S.get("llm.text_reasoning"))
        }}

    @staticmethod
    def gravar_resumo(video_id: int, project_id: int, conteudo: Any, tem_quadros: bool) -> bool:
        """Grava título, descrição, resumo e tags a partir do texto que o modelo devolveu."""
        if not isinstance(conteudo, str) or not conteudo.strip():
            return False
        data = extract_json_from_markdown(conteudo.strip())
        if not isinstance(data, dict):
            return False

        desc = data.get("description", "")
        if isinstance(desc, list):
            desc = " ".join([str(x) for x in desc])

        summary = data.get("summary", "")
        if isinstance(summary, list):
            summary = "\n".join([f"- {x}" for x in summary])
        if not desc and not summary:
            return False

        title = str(data.get("titulo", "") or "").strip()
        tags = PipelineService.clean_tags(data.get("tags", []))

        from src.nlp.name_fixer import carregar_regras, corrigir_decupagem, nomes_do_cadastro, resumir_trocas

        with get_db() as conn:
            # Corrige nome proprio ANTES de gravar: o ASR erra ("Baiar" por
            # Bayard) e o resumo herda o erro. Corrigir depois nao resolve --
            # o erro volta no proximo reprocessamento. As regras saem dos
            # aliases de entity/person; ver src/nlp/name_fixer.py.
            regras = carregar_regras(project_id, conn)
            title, desc, summary, tags, trocas = corrigir_decupagem(
                title, desc, summary, tags, regras, nomes=nomes_do_cadastro(project_id, conn)
            )
            if trocas:
                print(f"[Nomes] Video {video_id}: {resumir_trocas(trocas)}")

            MediaRepository.update_video_metadata(conn, video_id, desc, summary, tags, title=title)
            # O resumo acabou de ser feito com a fala já corrigida: o aviso "veio do texto antigo" caiu.
            antiga = conn.execute("SELECT analise_desatualizada FROM video WHERE id = ?", (video_id,)).fetchone()
            if antiga and antiga[0] and marca_desatualizada.tem_motivo_da_fala(antiga[0]):
                conn.execute("UPDATE video SET analise_desatualizada = ? WHERE id = ?",
                             (marca_desatualizada.sem_motivo_da_fala(antiga[0]), video_id))
            if tem_quadros:  # só o resumo que viu a imagem julga a categoria
                PipelineService._conferir_categoria(conn, video_id, project_id, data)

            for tag in tags:
                NarrativeRepository.add_relation(
                    conn, project_id, "video", str(video_id),
                    "features_element", "theme", tag
                )
        return True

    @staticmethod
    def generate_video_summary(video_id: int, video_type: Optional[str], project_id: int, visual_descriptions: Optional[List[Dict[str, Any]]] = None) -> bool:
        """Gera descrição, sumário em marcadores e tags por IA para o vídeo.

        `video_type` ficou só por compatibilidade: não decide mais a fonte.
        """
        S = SettingsService.get_settings(project_id)
        if not tem_rota(S, S.get("llm.text_model")):
            return False
        pedido = PipelineService.montar_resumo(video_id, project_id, visual_descriptions)
        if not pedido:
            return False
        try:
            response = post_chat(S, pedido["payload"], S.get("summary.timeout"), "Resumo")
            if response.status_code != 200:
                return False
            msg = response.json().get('choices', [{}])[0].get('message', {})
            return PipelineService.gravar_resumo(video_id, project_id, msg.get('content'), pedido["tem_quadros"])
        except Exception as e:
            print(f"[Summary] Falha ao gerar sumário de vídeo: {e}")
            return False

    @staticmethod
    def get_failed_video_ids(project_id: Optional[int] = None) -> List[int]:
        """Retorna IDs de todos os vídeos que falharam ou apresentam erro visual no sumário/descrição."""
        with get_db() as conn:
            cursor = conn.cursor()
            base_query = """
                SELECT id FROM video 
                WHERE (status = 'error' 
                   OR LOWER(summary) LIKE '%análise visual falhou%'
                   OR LOWER(summary) LIKE '%análise falhou%'
                   OR LOWER(summary) LIKE '%sistema de análise%falhou%'
                   OR LOWER(summary) LIKE '%chroma%'
                   OR LOWER(summary) LIKE '%croma%'
                   OR LOWER(summary) LIKE '%tela verde%'
                   OR LOWER(summary) LIKE '%artefato%'
                   OR LOWER(summary) LIKE '%distorção%'
                   OR LOWER(summary) LIKE '%distorcao%'
                   OR LOWER(summary) LIKE '%corrompido%'
                   OR LOWER(description) LIKE '%análise visual falhou%'
                   OR LOWER(description) LIKE '%análise falhou%'
                   OR LOWER(description) LIKE '%sistema de análise%falhou%'
                   OR LOWER(description) LIKE '%chroma%'
                   OR LOWER(description) LIKE '%croma%'
                   OR LOWER(description) LIKE '%tela verde%'
                   OR LOWER(description) LIKE '%artefato%'
                   OR LOWER(description) LIKE '%distorção%'
                   OR LOWER(description) LIKE '%distorcao%'
                   OR LOWER(description) LIKE '%corrompido%'
                   OR LOWER(title) LIKE '%falha visual%')
                  AND status NOT IN ('analyzing', 'processing', 'transcribing', 'pending')
            """
            if project_id:
                proj_rows = cursor.execute(base_query + " AND project_id = ?", (project_id,)).fetchall()
                if proj_rows:
                    return [r['id'] for r in proj_rows]
            
            # Se não passou project_id ou se o project_id atual não tem falhas isoladas, busca no acervo total
            all_rows = cursor.execute(base_query).fetchall()
            return [r['id'] for r in all_rows]

    @staticmethod
    def reanalyze_failed_videos(project_id: Optional[int] = None, media_ids: Optional[List[int]] = None) -> List[int]:
        """Dispara reanálise em lote das mídias afetadas por falha visual (ou apenas as selecionadas em media_ids)."""
        import threading
        from src.core.tasks import TASK_MANAGER
        if media_ids:
            affected_ids = list(media_ids)
        else:
            affected_ids = PipelineService.get_failed_video_ids(project_id)

        print(f"[Vision] Iniciando reanálise em lote de {len(affected_ids)} vídeos afetados...")
        
        with get_db() as conn:
            cursor = conn.cursor()
            for vid in affected_ids:
                row = cursor.execute("SELECT id, filepath, duration FROM video WHERE id = ?", (vid,)).fetchone()
                if not row:
                    continue
                v_path = Path(row["filepath"]) if row["filepath"] else Path(f"data/proxies/proxy_vid_{vid}.mp4")
                v_dur = float(row["duration"] or 0.0)
                
                MediaRepository.update_video_status(conn, vid, 'pending', error_message=None)
                TASK_MANAGER.update_progress(str(vid), 0.0, "running", task_type="vision")
                
                t = threading.Thread(
                    target=PipelineService.analyze_video_vision,
                    args=(vid, v_path, v_dur),
                    daemon=True
                )
                t.start()
                
        return affected_ids

    @staticmethod
    def regenerate_executive_titles(project_id: int = 1, video_ids: Optional[List[int]] = None) -> List[Dict[str, Any]]:
        """Gera ou regenera títulos executivos (3 a 6 palavras) para vídeos existentes em micro-lotes (chunks de 20)."""
        import json
        from src.services.settings_service import SettingsService
        import requests
        from src.nlp.json_parser import extract_json_from_markdown
        from src.core.tasks import TASK_MANAGER

        task_key = f"titles_proj_{project_id}"

        settings = SettingsService.get_settings(project_id)
        api_key = settings.api_key("openrouter")
        text_model = settings.get("llm.text_model")

        if not api_key or api_key == "your_openrouter_api_key_here":
            TASK_MANAGER.update_progress(task_key, 0.0, "failed", task_type="titles",
                                         label="Geração de Títulos (Sem Chave API)",
                                         log_message="[ERROR] Chave do OpenRouter não configurada.")
            return []

        with get_db() as conn:
            cursor = conn.cursor()
            if video_ids:
                placeholders = ",".join("?" * len(video_ids))
                query = f"SELECT id, filename, title, description, summary, video_type, category FROM video WHERE id IN ({placeholders}) AND project_id = ?"
                rows = cursor.execute(query, (*video_ids, project_id)).fetchall()
            else:
                query = "SELECT id, filename, title, description, summary, video_type, category FROM video WHERE project_id = ?"
                rows = cursor.execute(query, (project_id,)).fetchall()

            videos = [dict(r) for r in rows]

        total = len(videos)
        if total == 0:
            TASK_MANAGER.update_progress(task_key, 100.0, "finished", task_type="titles",
                                         label="Nenhum vídeo pendente",
                                         log_message="[FINISHED] Nenhum vídeo para processar no projeto.")
            return []

        TASK_MANAGER.update_progress(
            task_key, 0.0, "running", task_type="titles",
            label=f"Geração de Títulos IA ({total} vídeos)",
            log_message=f"[INIT] Iniciando geração em micro-lotes (20 por lote) para {total} vídeos..."
        )

        updated = []
        chunk_size = 20
        processed_count = 0

        for chunk_idx in range(0, total, chunk_size):
            if TASK_MANAGER.is_cancelled(task_key):
                TASK_MANAGER.update_progress(
                    task_key, (processed_count / total) * 100.0, "cancelled", task_type="titles",
                    label="Geração de Títulos Cancelada",
                    log_message=f"[CANCEL] Geração cancelada pelo usuário após processar {processed_count} vídeos."
                )
                break

            chunk = videos[chunk_idx:chunk_idx + chunk_size]
            items_payload = []

            for v in chunk:
                vid = v["id"]
                v_filename = v.get("filename", "") or f"Vídeo #{vid}"
                v_type = v.get("video_type", "broll")
                v_desc = v.get("description", "") or ""
                v_sum = v.get("summary", "") or ""
                v_cat = v.get("category", "") or ""

                content_preview = ""
                with get_db() as conn:
                    if v_type == "interview":
                        from src.db.operations import get_video_transcript
                        dialogues = get_video_transcript(vid)
                        if dialogues:
                            content_preview = " ".join([d.get("text", "") for d in dialogues[:4]])
                    else:
                        frames = MediaRepository.get_keyframes_with_vectors(conn, vid) if hasattr(MediaRepository, 'get_keyframes_with_vectors') else []
                        if frames:
                            content_preview = " | ".join([f.get("description", "") for f in frames[:4] if f.get("description")])

                if not content_preview:
                    content_preview = f"{v_sum} {v_desc}".strip()

                items_payload.append({
                    "id": vid,
                    "arquivo": v_filename,
                    "tipo": v_type,
                    "categoria": v_cat,
                    "contexto": content_preview[:400]
                })

            prompt = f"""Você é um editor sênior de cinema e vídeo.
Para cada clipe de vídeo da lista abaixo, gere um TÍTULO EXECUTIVO cinematográfico curto de 3 a 6 palavras.
Este título servirá de nome para o clipe na ilha de edição e na timeline.

REGRAS RÍGIDAS:
1. Cada título DEVE ter estritamente entre 3 e 6 palavras.
2. Seja direto, cinematográfico e específico sobre a AÇÃO ou CONVERSA CENTRAL (Exemplos: 'Ensaio do monólogo no camarim', 'Montagem da luz no galpão', 'Zé: Crítica ao primeiro corte', 'Detalhe das mãos no vinil').
3. PROIBIDO usar introduções genéricas como 'Este clipe mostra', 'Vídeo de', 'Sequência útil', 'Registro', 'Mostrando', etc.
4. Retorne OBRIGATORIAMENTE um array JSON contendo o objeto de cada clipe com as chaves 'id' e 'titulo'.

LISTA DE CLIPES A NOMEAR:
{json.dumps(items_payload, ensure_ascii=False, indent=2)}

Responda em formato JSON puro:
[
  {{"id": 123, "titulo": "Título Executivo"}},
  ...
]
"""
            url = "https://openrouter.ai/api/v1/chat/completions"
            headers = {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json"
            }
            payload = {
                "model": text_model,
                "messages": [{"role": "user", "content": prompt}],
                "temperature": 0.2
            }

            try:
                resp = requests.post(url, headers=headers, json=payload, timeout=40)
                if resp.status_code == 200:
                    res_data = resp.json()
                    msg = res_data.get('choices', [{}])[0].get('message', {})
                    raw_content = msg.get('content', '').strip()
                    data = extract_json_from_markdown(raw_content)
                    
                    if isinstance(data, list):
                        with get_db() as conn:
                            for item in data:
                                if isinstance(item, dict) and "id" in item:
                                    item_id = int(item["id"])
                                    new_title = str(item.get("titulo", "") or item.get("title", "") or "").strip()
                                    if new_title:
                                        MediaRepository.update_video_title(conn, item_id, new_title, origem="ia")
                                        updated.append({"id": item_id, "title": new_title})
                                        v_match = next((x for x in chunk if x["id"] == item_id), None)
                                        f_name = v_match.get("filename", f"Vídeo #{item_id}") if v_match else f"Vídeo #{item_id}"
                                        TASK_MANAGER.add_log(task_key, f"[SUCCESS] '{f_name}' -> '{new_title}'", "INFO")
                            conn.commit()
                    elif isinstance(data, dict):
                        arr = data.get("titulos") or data.get("titles") or [data]
                        if isinstance(arr, list):
                            with get_db() as conn:
                                for item in arr:
                                    if isinstance(item, dict) and "id" in item:
                                        item_id = int(item["id"])
                                        new_title = str(item.get("titulo", "") or item.get("title", "") or "").strip()
                                        if new_title:
                                            MediaRepository.update_video_title(conn, item_id, new_title, origem="ia")
                                            updated.append({"id": item_id, "title": new_title})
                                            TASK_MANAGER.add_log(task_key, f"[SUCCESS] ID {item_id} -> '{new_title}'", "INFO")
                                conn.commit()
            except Exception as e:
                TASK_MANAGER.add_log(task_key, f"[ERROR] Falha no micro-lote ({chunk_idx+1}-{chunk_idx+len(chunk)}): {e}", "WARN")

            processed_count += len(chunk)
            pct_done = min(100.0, (processed_count / total) * 100.0)
            TASK_MANAGER.update_progress(
                task_key, pct_done, "running", task_type="titles",
                label=f"Geração de Títulos IA ({processed_count}/{total})",
                log_message=f"[LLM] Micro-lote concluído ({processed_count}/{total} clipes processados)."
            )

        if not TASK_MANAGER.is_cancelled(task_key):
            TASK_MANAGER.update_progress(
                task_key, 100.0, "finished", task_type="titles",
                label="Geração de Títulos Concluída",
                log_message=f"[FINISHED] Processo finalizado! {len(updated)} de {total} títulos executivos gerados com sucesso."
            )

        return updated

    @staticmethod
    def analyze_video_all(video_id: int, forcar_asr: bool = False) -> Dict[str, Any]:
        """Executa todas as camadas de IA para um vídeo em background:
        1. Transcrição ASR (só se ainda não houver; `forcar_asr` retranscreve)
        2. Visão Computacional Multimodal (título, descrição, tags)
        3. Detecção e Registro Facial nos keyframes
        4. Indexação Vetorial Semântica (Qdrant)
        """
        task_key = f"analyze_all_video_{video_id}"
        TASK_MANAGER.update_progress(
            task_key, 5.0, "running", task_type="pipeline",
            label=f"Análise Completa de IA (Vídeo #{video_id})",
            log_message=f"[INIT] Iniciando pipeline completo de IA para vídeo #{video_id}."
        )

        with get_db() as conn:
            video = MediaRepository.get_video(conn, video_id)
            if not video:
                TASK_MANAGER.update_progress(task_key, 100.0, "error", task_type="pipeline",
                                             log_message="[ERROR] Vídeo não encontrado no banco de dados.")
                return {"status": "error", "message": "Vídeo não encontrado."}
            filepath = Path(video["filepath"])
            duration = float(video.get("duration") or 0.0)
            v_type = video.get("video_type", "unknown")
            project_id = int(video.get("project_id", 1))

        # Camada 4: Transcrição ASR
        try:
            TASK_MANAGER.update_progress(
                task_key, 25.0, "running", task_type="pipeline",
                label=f"Transcrição ASR (Vídeo #{video_id})",
                log_message="[ASR] Executando Camada 4: Transcrição ASR e diarização..."
            )
            # Material de áudio: o ASR fica para depois da classificação do som (dentro da
            # visão, que desvia para _analisar_material_audio): trilha não vai ao Whisper
            if PipelineService._conferir_natureza(video_id, filepath, video.get("natureza")) == NATUREZA_AUDIO:
                TASK_MANAGER.add_log(task_key, "[ASR] Material de áudio: transcrição depois do tipo de som.")
            # Transcrição existente não se paga de novo (a visão também confere antes da triagem)
            elif forcar_asr or not PipelineService._tem_transcricao(video_id):
                PipelineService.transcribe_video(video_id, filepath, finalizar=False)
            else:
                TASK_MANAGER.add_log(task_key, "[ASR] Transcrição já existe: mantida.")
        except Exception as e:
            print(f"[AnalyzeAllVideo] Transcrição ASR ignorada ou falhou: {e}")
            TASK_MANAGER.add_log(task_key, f"[WARN] ASR ignorada/não aplicável: {e}", "WARN")

        # Camada 5 & 7: Visão Multimodal e Indexação Vetorial
        try:
            TASK_MANAGER.update_progress(
                task_key, 60.0, "running", task_type="pipeline",
                label=f"Visão Multimodal (Vídeo #{video_id})",
                log_message="[LLM] Executando Camada 5 & 7: Visão Multimodal e Indexação Qdrant..."
            )
            PipelineService.analyze_video_vision(video_id, filepath, duration, finalizar=False)
        except Exception as e:
            print(f"[AnalyzeAllVideo] Visão Multimodal falhou: {e}")
            TASK_MANAGER.add_log(task_key, f"[WARN] Visão falhou: {e}", "WARN")

        # Resumo e temas uma vez só, com fala e imagem já gravadas
        try:
            PipelineService.generate_video_summary(video_id, None, project_id)
        except Exception as e:
            TASK_MANAGER.add_log(task_key, f"[WARN] Resumo falhou: {e}", "WARN")
        try:
            from src.nlp.theme_engine import assign_media_to_themes
            assign_media_to_themes(project_id, video_id=video_id)
        except Exception as e:
            TASK_MANAGER.add_log(task_key, f"[WARN] Temas falharam: {e}", "WARN")

        # Camada 6: Detecção Facial em Frame Principal (a visão acima já gravou a natureza)
        with get_db() as conn:
            row = conn.execute("SELECT natureza FROM video WHERE id = ?", (video_id,)).fetchone()
        if row and row["natureza"] == NATUREZA_AUDIO:
            TASK_MANAGER.add_log(task_key, "[VISION] Material de áudio: sem detecção de rostos.")
        else:
            PipelineService._rosto_do_quadro_principal(task_key, project_id, video_id, filepath, duration)

        TASK_MANAGER.update_progress(
            task_key, 100.0, "finished", task_type="pipeline",
            label=f"Análise Completa Finalizada (#{video_id})",
            log_message="[FINISHED] Todas as camadas de IA foram processadas com sucesso."
        )
        return {"status": "success", "message": "Pipeline completo executado."}

    @staticmethod
    def _rosto_do_quadro_principal(task_key: str, project_id: int, video_id: int, filepath: Path, duration: float) -> None:
        try:
            TASK_MANAGER.update_progress(
                task_key, 85.0, "running", task_type="pipeline",
                label=f"Detecção Facial (Vídeo #{video_id})",
                log_message="[VISION] Executando Camada 6: Detecção de Rostos..."
            )
            # CONFIG.FRAMES_DIR não existe (AttributeError) e os argumentos do
            # extract_frame vinham trocados: esta camada nunca rodava.
            frame_dir = CONFIG.CACHE_DIR / f"rosto_vid_{video_id}"
            sample_ts = min(1.0, duration / 2.0) if duration > 0 else 0.0
            sample_frame = frame_dir / f"frame_{int(sample_ts*1000)}.jpg"
            try:
                if extract_frame(filepath, sample_ts, sample_frame):
                    process_video_frame_faces(project_id, video_id, sample_ts, sample_frame)
            finally:
                sample_frame.unlink(missing_ok=True)
        except Exception as e:
            print(f"[AnalyzeAllVideo] Detecção facial erro: {e}")
            TASK_MANAGER.add_log(task_key, f"[WARN] Detecção facial erro: {e}", "WARN")

    @staticmethod
    def analyze_photo_all(photo_id: int) -> Dict[str, Any]:
        """Executa todas as camadas de IA para uma foto em background:
        1. Visão Multimodal (título, descrição, tags)
        2. Detecção Facial
        3. Indexação Vetorial (CLIP / Qdrant)
        """
        task_key = f"analyze_all_photo_{photo_id}"
        TASK_MANAGER.update_progress(
            task_key, 10.0, "running", task_type="pipeline",
            label=f"Análise Completa de IA (Foto #{photo_id})",
            log_message=f"[INIT] Iniciando pipeline completo de IA para foto #{photo_id}."
        )

        with get_db() as conn:
            photo = MediaRepository.get_photo(conn, photo_id)
            if not photo:
                TASK_MANAGER.update_progress(task_key, 100.0, "error", task_type="pipeline",
                                             log_message="[ERROR] Foto não encontrada no banco.")
                return {"status": "error", "message": "Foto não encontrada."}
            filepath = Path(photo["filepath"])
            project_id = int(photo.get("project_id", 1))

        # 1. Visão Multimodal
        try:
            TASK_MANAGER.update_progress(
                task_key, 40.0, "running", task_type="pipeline",
                label=f"Visão Multimodal (Foto #{photo_id})",
                log_message="[LLM] Executando Camada 5: Visão Multimodal e Tags..."
            )
            PipelineService.analyze_photo_vision(photo_id, filepath)
        except Exception as e:
            print(f"[AnalyzeAllPhoto] Visão falhou: {e}")
            TASK_MANAGER.add_log(task_key, f"[WARN] Visão falhou: {e}", "WARN")

        # 2. Detecção Facial
        try:
            TASK_MANAGER.update_progress(
                task_key, 80.0, "running", task_type="pipeline",
                label=f"Detecção Facial (Foto #{photo_id})",
                log_message="[VISION] Executando Camada 6: Detecção de Rostos..."
            )
            process_photo_faces(project_id, photo_id, filepath)
        except Exception as e:
            print(f"[AnalyzeAllPhoto] Detecção facial falhou: {e}")
            TASK_MANAGER.add_log(task_key, f"[WARN] Detecção facial falhou: {e}", "WARN")

        TASK_MANAGER.update_progress(
            task_key, 100.0, "finished", task_type="pipeline",
            label=f"Análise Completa Finalizada (#{photo_id})",
            log_message="[FINISHED] Análise completa da foto concluída com sucesso."
        )
        return {"status": "success", "message": "Pipeline completo de foto executado."}

