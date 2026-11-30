"""Serviço de Agente de Edição NLE (Fase 1) com suporte a Function-Calling e Cópia-Sombra."""
import json
import time
import random
import copy
import math
import requests
from typing import List, Dict, Any, Optional
from pathlib import Path

from src.media import audio_analysis, audio_chain

from src.config import CONFIG
from src.db.connection import get_db
from src.services.rag import RAGService
from src.services.settings_service import SettingsService
from src.db.repositories.projects import ProjectRepository
from src.nlp.prompt_templates import get_agent_system_prompt
from src.tools import TOOL_REGISTRY, ToolExecutionContext
from src.tools import handlers as tool_handlers

class TimelineShadowCopy:
    """Simulação em memória da timeline (cópia-sombra) para validação de mutações do agente."""

    def __init__(self, clips: List[Dict[str, Any]], tracks: List[Dict[str, Any]], fps: float = 24.0):
        self.fps = float(fps) or 24.0
        self.tracks = copy.deepcopy(tracks or [])
        self.clips = []
        
        # Conformar clipes vindos do frontend
        for index, c in enumerate(clips or []):
            raw_in = c.get("in_s") if c.get("in_s") is not None else c.get("in")
            raw_out = c.get("out_s") if c.get("out_s") is not None else c.get("out")
            raw_tl = c.get("timeline_start_s") if c.get("timeline_start_s") is not None else c.get("timeline_start")
            self.clips.append({
                "id": c.get("id") or f"cut_{int(time.time())}_{random.randint(100,999)}_{index}",
                "video_id": int(c.get("video_id") or 0),
                "in": float(raw_in if raw_in is not None else 0.0),
                "out": float(raw_out if raw_out is not None else 0.0),
                "timeline_start": float(raw_tl if raw_tl is not None else 0.0),
                "track": c.get("track") or "V1",
                "link_id": c.get("link_id"),
                "effects": c.get("effects") or [],
                "alternatives": c.get("alternatives") or [],
                "origin": c.get("origin") or "user"
            })
        self.recalculate_timeline()

    def get_track(self, track_id: str) -> Optional[Dict[str, Any]]:
        return next((t for t in self.tracks if t["id"] == track_id), None)

    def get_track_kind(self, track_id: str) -> str:
        t = self.get_track(track_id)
        return t.get("kind", "video") if t else "video"

    def is_track_locked(self, track_id: str) -> bool:
        t = self.get_track(track_id)
        return bool(t.get("locked")) if t else False

    def get_paired_audio_track(self, video_track_id: str) -> Optional[str]:
        """V1 -> A1, V2 -> A2, etc. Caso não exista por padrão, retorna a primeira de áudio."""
        audio_tracks = [t for t in self.tracks if t.get("kind") == "audio"]
        if not audio_tracks:
            return None
        num = "".join(filter(str.isdigit, video_track_id))
        if num:
            direct = next((t for t in audio_tracks if t["id"] == f"A{num}"), None)
            if direct:
                return direct["id"]
        return audio_tracks[0]["id"]

    def recalculate_timeline(self):
        """Sincroniza os pares A/V e respeita as posições absolutas da timeline."""
        # Sincronia A/V (invariante: timeline_start_a = timeline_start_v - in_v + in_a)
        video_clips_by_link = {
            c["link_id"]: c for c in self.clips 
            if c["link_id"] and self.get_track_kind(c["track"]) == "video"
        }
        for c in self.clips:
            if not c["link_id"] or self.get_track_kind(c["track"]) != "audio":
                continue
            v_partner = video_clips_by_link.get(c["link_id"])
            if not v_partner:
                continue
            
            start = v_partner["timeline_start"] - v_partner["in"] + c["in"]
            if start < 0:
                c["in"] -= start  # Ajusta o in point para não começar antes de 0s na timeline
                start = 0.0
            c["timeline_start"] = start

    # --- OPERAÇÕES DE MUTAÇÃO ---

    def insert_clip(self, project_id: int, track: str, video_id: int, in_s: float, out_s: float, 
                    timeline_start: Optional[float] = None, mode: str = "insert", 
                    alternatives: Optional[List[Dict[str, Any]]] = None) -> str:
        
        t_obj = self.get_track(track)
        if not t_obj:
            return f"Erro: Pista {track} não existe."
        if t_obj.get("locked"):
            return f"Erro: Pista {track} está travada."
        if t_obj.get("kind", "video") != "video":
            return f"Erro: Não é possível inserir clipe de vídeo na pista de áudio/sugestão {track}."

        # Verificar se o vídeo existe no banco e obter duração
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT duration, filename, video_type, description FROM video WHERE id = ?", (video_id,))
            vrow = cursor.fetchone()
            if not vrow:
                return f"Erro: Vídeo ID {video_id} não encontrado no projeto."
            max_duration = float(vrow["duration"] or 10000.0)
            video_desc = vrow["description"] or ""
            video_type = vrow["video_type"] or "video"

        # Validação de limites
        in_s = max(0.0, float(in_s))
        out_s = min(max_duration, float(out_s))
        if in_s >= out_s:
            return f"Erro: Ponto de entrada ({in_s}s) deve ser menor que o de saída ({out_s}s)."
        
        duration = out_s - in_s
        
        if timeline_start is None:
            # Insere ao final dos clipes existentes na pista alvo
            track_clips = [c for c in self.clips if c["track"] == track]
            timeline_start = max([c["timeline_start"] + (c["out"] - c["in"]) for c in track_clips], default=0.0)
        else:
            timeline_start = max(0.0, float(timeline_start))

        # Fallback de busca semântica para alternativas caso não fornecidas
        if not alternatives:
            alternatives = []
            try:
                similar_hits = RAGService.search_hybrid(project_id, video_desc, media_type=video_type, limit=4)
                for hit in similar_hits:
                    p = hit.get("payload", {})
                    alt_vid = p.get("video_id")
                    if alt_vid and alt_vid != video_id:
                        alt_in = float(p.get("start_time", 0.0))
                        alt_out = float(p.get("end_time", alt_in + 5.0))
                        alternatives.append({
                            "video_id": int(alt_vid),
                            "in_s": alt_in,
                            "out_s": alt_out,
                            "ideal_duration_s": alt_out - alt_in,
                            "reason": f"Trecho similar: {p.get('text', '')[:50]}..."
                        })
            except Exception as e:
                print(f"[ShadowTimeline] Falha na busca semântica de alternativas: {e}")

        # Gerar link_id se houver faixa de áudio correspondente
        paired_audio = self.get_paired_audio_track(track)
        link_id = f"link_{int(time.time())}_{random.randint(100,999)}" if paired_audio else None

        stamp = f"{int(time.time())}_{random.randint(100,999)}"
        new_video_clip = {
            "id": f"cut_{stamp}_v",
            "video_id": video_id,
            "in": in_s,
            "out": out_s,
            "timeline_start": timeline_start,
            "track": track,
            "link_id": link_id,
            "effects": [],
            "alternatives": alternatives,
            "origin": "ai"
        }

        # Tratar o ripple edit (mode = 'insert') ou sobreposição (mode = 'overwrite')
        if mode == "insert":
            # Empurra os clipes à direita nas pistas com Sync Lock ativo
            sync_tracks = [t["id"] for t in self.tracks if t.get("sync_locked", True) and not t.get("locked")]
            for c in self.clips:
                if c["track"] in sync_tracks and c["timeline_start"] >= timeline_start - 0.01:
                    c["timeline_start"] += duration
        elif mode == "overwrite":
            # Deletar/recortar clipes que sobrepõem na pista de vídeo
            self._overwrite_range(track, timeline_start, timeline_start + duration)
            if paired_audio:
                self._overwrite_range(paired_audio, timeline_start, timeline_start + duration)

        self.clips.append(new_video_clip)

        # Inserir áudio correspondente
        if paired_audio:
            new_audio_clip = {
                "id": f"cut_{stamp}_a",
                "video_id": video_id,
                "in": in_s,
                "out": out_s,
                "timeline_start": timeline_start,
                "track": paired_audio,
                "link_id": link_id,
                "effects": [],
                "alternatives": [],
                "origin": "ai"
            }
            self.clips.append(new_audio_clip)

        self.recalculate_timeline()
        return "success"

    def _overwrite_range(self, track_id: str, start: float, end: float):
        """Remove ou encurta clipes na pista dada que colidem com o intervalo [start, end]."""
        to_remove = []
        for c in self.clips:
            if c["track"] != track_id:
                continue
            c_start = c["timeline_start"]
            c_end = c_start + (c["out"] - c["in"])
            
            # Totalmente dentro -> deletar
            if c_start >= start and c_end <= end:
                to_remove.append(c)
            # Corta a cauda
            elif c_start < start and c_end > start and c_end <= end:
                c["out"] = c["in"] + (start - c_start)
            # Corta a cabeça
            elif c_start >= start and c_start < end and c_end > end:
                c["in"] += (end - c_start)
                c["timeline_start"] = end
            # Clipe engloba todo o overwrite -> divide em dois ou encurta
            elif c_start < start and c_end > end:
                c["out"] = c["in"] + (start - c_start)

        for r in to_remove:
            self.clips.remove(r)

    def move_clip(self, clip_id: str, to_track: str, to_s: float) -> str:
        clip = next((c for c in self.clips if c["id"] == clip_id), None)
        if not clip:
            return f"Erro: Clipe {clip_id} não encontrado."
        
        orig_track = clip["track"]
        if self.is_track_locked(orig_track) or self.is_track_locked(to_track):
            return "Erro: Uma das pistas está travada."
        
        if self.get_track_kind(orig_track) != self.get_track_kind(to_track):
            return f"Erro: Não é possível mover clipe de {self.get_track_kind(orig_track)} para {self.get_track_kind(to_track)}."

        # Se for áudio vinculado, movemos o vídeo parceiro
        if self.get_track_kind(orig_track) == "audio" and clip["link_id"]:
            video_partner = next((c for c in self.clips if c["link_id"] == clip["link_id"] and self.get_track_kind(c["track"]) == "video"), None)
            if video_partner:
                delta = to_s - clip["timeline_start"]
                video_partner["timeline_start"] = max(0.0, video_partner["timeline_start"] + delta)
                self.recalculate_timeline()
                return "success"

        # Se for vídeo vinculado, movemos também seu áudio parceiro para a trilha pareada de destino
        if self.get_track_kind(orig_track) == "video" and clip["link_id"]:
            audio_partner = next((c for c in self.clips if c["link_id"] == clip["link_id"] and self.get_track_kind(c["track"]) == "audio"), None)
            if audio_partner:
                to_audio_track = self.get_paired_audio_track(to_track)
                if to_audio_track and not self.is_track_locked(audio_partner["track"]) and not self.is_track_locked(to_audio_track):
                    audio_partner["track"] = to_audio_track

        clip["track"] = to_track
        clip["timeline_start"] = max(0.0, float(to_s))
        self.recalculate_timeline()
        return "success"

    def delete_clip(self, clip_id: str, delete_partner: bool = True) -> str:
        clip = next((c for c in self.clips if c["id"] == clip_id), None)
        if not clip:
            return f"Erro: Clipe {clip_id} não encontrado."
        
        if self.is_track_locked(clip["track"]):
            return f"Erro: Pista {clip['track']} está travada."

        link_id = clip["link_id"]
        self.clips.remove(clip)

        if delete_partner and link_id:
            partners = [c for c in self.clips if c["link_id"] == link_id]
            for p in partners:
                if not self.is_track_locked(p["track"]):
                    self.clips.remove(p)
                else:
                    p["link_id"] = None  # Desvincula se o parceiro está travado

        self.recalculate_timeline()
        return "success"

    def trim_clip(self, clip_id: str, edge: str, delta_s: float) -> str:
        clip = next((c for c in self.clips if c["id"] == clip_id), None)
        if not clip:
            return f"Erro: Clipe {clip_id} não encontrado."
        
        if self.is_track_locked(clip["track"]):
            return f"Erro: Pista {clip['track']} está travada."
        
        # Descobrir duração máxima do vídeo fonte
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT duration FROM video WHERE id = ?", (clip["video_id"],))
            row = cursor.fetchone()
            max_duration = float(row["duration"]) if (row and row["duration"]) else 10000.0

        if edge == "left":
            new_in = max(0.0, clip["in"] + delta_s)
            if new_in >= clip["out"] - 0.5:
                return "Erro: Trim inválido, o clipe precisa ter ao menos 0.5s."
            clip["in"] = new_in
            clip["timeline_start"] = max(0.0, clip["timeline_start"] + delta_s)
        else: # right
            new_out = min(max_duration, clip["out"] + delta_s)
            if new_out <= clip["in"] + 0.5:
                return "Erro: Trim inválido, o clipe precisa ter ao menos 0.5s."
            clip["out"] = new_out

        self.recalculate_timeline()
        return "success"

    def split_clip(self, clip_id: str, at_s: float) -> str:
        clip = next((c for c in self.clips if c["id"] == clip_id), None)
        if not clip:
            return f"Erro: Clipe {clip_id} não encontrado."
        
        if self.is_track_locked(clip["track"]):
            return "Erro: Pista travada."

        duration = clip["out"] - clip["in"]
        start = clip["timeline_start"]
        end = start + duration

        if at_s <= start + 0.25 or at_s >= end - 0.25:
            return "Erro: Ponto de split muito próximo das bordas (mínimo 0.25s restando)."

        offset = at_s - start
        split_source = clip["in"] + offset

        # Criar segunda parte
        stamp = f"{int(time.time())}_{random.randint(100,999)}"
        clip2 = {
            "id": f"cut_{stamp}_v",
            "video_id": clip["video_id"],
            "in": split_source,
            "out": clip["out"],
            "timeline_start": at_s,
            "track": clip["track"],
            "link_id": None,
            "effects": copy.deepcopy(clip["effects"]),
            "alternatives": copy.deepcopy(clip["alternatives"])
        }
        
        # Encurtar primeira parte
        clip["out"] = split_source

        # Lidar com par A/V vinculado
        if clip["link_id"]:
            partner = next((c for c in self.clips if c["link_id"] == clip["link_id"] and c["id"] != clip["id"]), None)
            if partner and not self.is_track_locked(partner["track"]):
                # Dividir o parceiro também
                partner2 = {
                    "id": f"cut_{stamp}_a",
                    "video_id": partner["video_id"],
                    "in": split_source,
                    "out": partner["out"],
                    "timeline_start": at_s,
                    "track": partner["track"],
                    "link_id": None,
                    "effects": copy.deepcopy(partner["effects"]),
                    "alternatives": []
                }
                partner["out"] = split_source
                
                # Criar novos links para cada metade
                link1 = f"link_{stamp}_1"
                link2 = f"link_{stamp}_2"
                clip["link_id"] = link1
                partner["link_id"] = link1
                clip2["link_id"] = link2
                partner2["link_id"] = link2
                
                self.clips.append(partner2)
        
        self.clips.append(clip2)
        self.recalculate_timeline()
        return "success"

    def set_av_offset(self, clip_id: str, audio_lead_s: float) -> str:
        clip = next((c for c in self.clips if c["id"] == clip_id), None)
        if not clip or not clip["link_id"]:
            return "Erro: Clipe não vinculado."
        
        video_partner = next((c for c in self.clips if c["link_id"] == clip["link_id"] and self.get_track_kind(c["track"]) == "video"), None)
        audio_partner = next((c for c in self.clips if c["link_id"] == clip["link_id"] and self.get_track_kind(c["track"]) == "audio"), None)
        
        if not video_partner or not audio_partner:
            return "Erro: Parceiro A/V não localizado."
            
        if self.is_track_locked(audio_partner["track"]):
            return "Erro: Trilha de áudio parceira está travada."

        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT duration FROM video WHERE id = ?", (audio_partner["video_id"],))
            row = cursor.fetchone()
            max_duration = float(row["duration"]) if (row and row["duration"]) else 10000.0

        # Nudge nos limites de in/out do áudio para criar o delay/lead
        # audio_lead_s positivo = áudio entra antes (J-cut) -> decrementa in
        # audio_lead_s negativo = áudio termina depois (L-cut) -> incrementa out
        if audio_lead_s > 0:
            audio_partner["in"] = max(0.0, video_partner["in"] - audio_lead_s)
        elif audio_lead_s < 0:
            audio_partner["out"] = min(max_duration, video_partner["out"] - audio_lead_s)
            
        self.recalculate_timeline()
        return "success"

    def add_effect(self, clip_id: str, effect_name: str, params: Dict[str, Any]) -> str:
        clip = next((c for c in self.clips if c["id"] == clip_id), None)
        if not clip:
            return f"Erro: Clipe {clip_id} não encontrado."
        if self.is_track_locked(clip["track"]):
            return "Erro: Pista travada."
            
        clip.setdefault("effects", []).append({
            "effect": effect_name,
            "params": params
        })
        return "success"

    def serialize_cuts_to_frontend(self) -> List[Dict[str, Any]]:
        """Devolve os clipes convertidos de volta ao formato que o frontend espera (in/out/timeline_start em segundos)."""
        return [
            {
                "id": c["id"],
                "video_id": c["video_id"],
                "in": c["in"],
                "out": c["out"],
                "timeline_start": c["timeline_start"],
                "track": c["track"],
                "link_id": c["link_id"],
                "effects": c["effects"],
                "alternatives": c["alternatives"],
                "origin": c.get("origin", "user")
            }
            for c in self.clips
        ]

    # -- Ferramentas de audio do agente (BRIEFING8): contrato E1 ---------------
    # Formato EXATO que o painel usa para o ajuste ao vivo
    # (timelineInteraction.js, _audioAoVivoDefaults/_construirEfeitoAudioAoVivo):
    # um unico objeto por tipo dentro de clip.effects, campos chapados + disabled.
    # Os limites sao os mesmos clamps dos sliders do painel; divergir aqui faria
    # o efeito gravado pelo agente ser re-clampado (ou recusado) pela UI.
    LIMITES_AUDIO_AO_VIVO = {
        "hpf": (0.0, 300.0), "low": (-12.0, 12.0), "mid": (-12.0, 12.0),
        "high": (-12.0, 12.0), "gate_db": (-90.0, -20.0), "comp_ratio": (1.0, 20.0),
        "comp_thresh_db": (-60.0, 0.0), "makeup_db": (-12.0, 12.0),
    }
    CAMPOS_INTEIROS_AUDIO_AO_VIVO = frozenset(("hpf", "gate_db", "comp_thresh_db"))
    DEFAULTS_AUDIO_EQ = {"type": "audio_eq", "hpf": 80, "low": 0, "mid": 0,
                         "high": 0, "disabled": False}
    DEFAULTS_AUDIO_DYNAMICS = {"type": "audio_dynamics", "gate_db": -45,
                               "comp_ratio": 2.0, "comp_thresh_db": -18,
                               "makeup_db": 0, "disabled": False}

    def encontrar_clip(self, clip_id: str) -> Optional[Dict[str, Any]]:
        """Clipe pelo id (ou None), mesmo criterio das mutacoes acima."""
        return next((c for c in self.clips if c["id"] == clip_id), None)

    @staticmethod
    def _js_round(valor: float) -> float:
        """Arredonda como o Math.round do slider do painel: metades sobem."""
        return float(math.floor(float(valor) + 0.5))

    @classmethod
    def _clampar_audio_ao_vivo(cls, campo: str, bruto) -> Optional[float]:
        """Clampa ao intervalo E1 e aplica o passo do slider (inteiro em Hz/dBFS;
        0,5 em dB e na razao). Valor nao-numerico/NaN volta como None (ignorado)."""
        try:
            valor = float(bruto)
        except (TypeError, ValueError):
            return None
        if valor != valor:  # NaN
            return None
        limite = cls.LIMITES_AUDIO_AO_VIVO.get(campo)
        if not limite:
            return None
        valor = min(max(valor, limite[0]), limite[1])
        if campo in cls.CAMPOS_INTEIROS_AUDIO_AO_VIVO:
            return int(cls._js_round(valor))
        return cls._js_round(valor * 2.0) / 2.0

    def ajustar_audio_ao_vivo(self, clip_id: str, valores: Optional[Dict[str, Any]] = None,
                              reverter: Optional[str] = None) -> str:
        """Grava os efeitos audio_eq / audio_dynamics (contrato E1) no clipe.

        Reversivel por construcao: efeito vive em clip.effects, nao gera arquivo,
        nao renderiza nada e `reverter` remove. Quando o alvo e um clipe de video
        vinculado, aplica no PARCEIRO DE AUDIO, exatamente como o painel faz
        (timelineInteraction.js redireciona as secoes volume/eq/dinamica)."""
        clip = self.encontrar_clip(clip_id)
        if not clip:
            return f"Erro: Clipe {clip_id} não encontrado."
        if self.is_track_locked(clip["track"]):
            return "Erro: Pista travada."

        # Redireciona ao PARCEIRO DE AUDIO quando o alvo e um clipe de video
        # vinculado - mesmo comportamento do painel (timelineInteraction.js,
        # secoes volume/audio_eq/audio_dynamics), para o efeito valer no som.
        if self.get_track_kind(clip["track"]) == "video" and clip["link_id"]:
            parceiro = next((c for c in self.clips
                             if c["link_id"] == clip["link_id"]
                             and self.get_track_kind(c["track"]) == "audio"), None)
            if parceiro:
                clip = parceiro

        destinos_reverter = {"eq": ("audio_eq",), "dinamica": ("audio_dynamics",),
                             "todos": ("audio_eq", "audio_dynamics")}
        if reverter:
            tipos = destinos_reverter.get(reverter)
            if not tipos:
                return ("Erro: 'reverter' aceita apenas: "
                        f"{', '.join(sorted(destinos_reverter))}.")
            clip["effects"] = [e for e in clip.setdefault("effects", [])
                               if not (isinstance(e, dict) and e.get("type") in tipos)]
            return "success"

        if not valores:
            return ("Erro: informe ao menos um parametro de audio (hpf, low, mid, "
                    "high, gate_db, comp_ratio, comp_thresh_db, makeup_db).")

        alterados = 0
        for campo, bruto in valores.items():
            if campo not in self.LIMITES_AUDIO_AO_VIVO:
                continue
            pronto = self._clampar_audio_ao_vivo(campo, bruto)
            if pronto is None:
                continue
            tipo = "audio_eq" if campo in ("hpf", "low", "mid", "high") else "audio_dynamics"
            padrao = dict(self.DEFAULTS_AUDIO_EQ if tipo == "audio_eq"
                          else self.DEFAULTS_AUDIO_DYNAMICS)
            efeitos = clip.setdefault("effects", [])
            i = next((k for k, e in enumerate(efeitos)
                      if isinstance(e, dict) and e.get("type") == tipo), -1)
            if i >= 0 and isinstance(efeitos[i], dict):
                padrao.update(efeitos[i])
            padrao[campo] = pronto
            if i >= 0:
                efeitos[i] = padrao
            else:
                efeitos.append(padrao)
            alterados += 1

        if not alterados:
            return ("Erro: nenhum parametro valido recebido. Campos aceitos: "
                    f"{', '.join(sorted(self.LIMITES_AUDIO_AO_VIVO))}.")
        return "success"

# --- SERVIÇO DO AGENTE DE CHAT ---

# -- Ferramentas de audio do agente (BRIEFING8) --------------------------------
# O agente conversava sobre audio mas nao enxergava nada: add_effect so tem
# fades/volume/speed. Aqui ele passa a MEDIR (pre-analise da ETAPA 1), EXPLICAR
# e PEDIR tratamento, com as travas que o dono exige:
#   - previa de 15 s e o DEFAULT; render completo so com confirmacao explicita
#     do usuario na conversa (confirmacao_usuario=true junto de previa=false);
#   - motor Auphonic NUNCA parte do agente: gasta a cota gratuita de 2 h/mes.
#     O agente recomenda e explica; quem aperta o botao e o usuario no painel;
#   - corte automatico de silencio/hesitacao NAO existe nas cadeias desta casa
#     (CADEIA_ORDEM nao tem passo de silencio) e nenhuma ferramenta aqui inventa.
# Medicao e render NAO sao reimplementados: src/media/audio_analysis.py mede,
# src/media/audio_chain.py monta/roda a cadeia, e o cache e a MESMA tabela
# audio_render do painel, tocada pelos proprios helpers de src/api/routes/media.py
# (import TARDIO dentro das funcoes: aquele modulo arrasta cv2/fastapi e seria
# peso morto no import deste servico).

# Constantes reexportadas de src.tools.handlers (fonte unica compartilhada)
AGENTE_ANALISE_TETO_S_PADRAO = tool_handlers.AGENTE_ANALISE_TETO_S_PADRAO
FFMPEG_VEZES_TEMPO_REAL_MIN = tool_handlers.FFMPEG_VEZES_TEMPO_REAL_MIN
FFMPEG_VEZES_TEMPO_REAL_MAX = tool_handlers.FFMPEG_VEZES_TEMPO_REAL_MAX
DENOISE_IA_VEZES_TEMPO_REAL = tool_handlers.DENOISE_IA_VEZES_TEMPO_REAL
AGENTE_MOMENTOS_EXEMPLO_MAX = tool_handlers.AGENTE_MOMENTOS_EXEMPLO_MAX
_duracao_legivel = tool_handlers._duracao_legivel
AGENTE_TEXTO_PRESETS = tool_handlers.AGENTE_TEXTO_PRESETS

class ChatAgentService:
    """Orquestrador do loop de Agente de Edição com function-calling via OpenRouter."""

    # Nomes das ferramentas de audio; o despacho do laco usa este conjunto.
    FERRAMENTAS_AUDIO = frozenset((
        "analisar_audio", "sugerir_tratamento_audio",
        "aplicar_tratamento_audio", "ajustar_audio_ao_vivo",
    ))

    # Definição única gerada a partir do registro Pydantic compartilhado (`src/tools/`)
    TOOLS = TOOL_REGISTRY.to_openai_tools(scope="chat")

    # ---- Implementacao das ferramentas de audio (delegada a src/tools/handlers.py) ----

    @staticmethod
    def _contexto_clipe_audio(project_id: int, shadow_timeline: "TimelineShadowCopy",
                              clip_id: Optional[str]) -> tuple:
        return tool_handlers._contexto_clipe_audio(project_id, shadow_timeline, clip_id)

    @staticmethod
    def _teto_analise_agente(project_id: Optional[int]) -> float:
        return tool_handlers._teto_analise_agente(project_id)

    @staticmethod
    def _medidas_compactas(diag: Dict[str, Any]) -> Dict[str, Any]:
        return tool_handlers._medidas_compactas(diag)

    @staticmethod
    def _diagnostico_do_clipe(project_id: int, shadow_timeline: "TimelineShadowCopy",
                              clip_id: Optional[str]) -> str:
        return tool_handlers.diagnostico_do_clipe(project_id, shadow_timeline, clip_id)

    @staticmethod
    def _texto_custo_tempo(duracao_s: float, cadeia: List[str]) -> str:
        return tool_handlers._texto_custo_tempo(duracao_s, cadeia)

    @staticmethod
    def _tool_sugerir_tratamento_audio(project_id: int, shadow_timeline: "TimelineShadowCopy",
                                       clip_id: Optional[str]) -> str:
        return tool_handlers.sugerir_tratamento_audio_tool(project_id, shadow_timeline, clip_id)

    @staticmethod
    def _recusa_auphonic(preset_bruto: str) -> str:
        return tool_handlers.recusa_auphonic(preset_bruto)

    @staticmethod
    def _tool_aplicar_tratamento_audio(project_id: int, shadow_timeline: "TimelineShadowCopy",
                                       args: Dict[str, Any]) -> str:
        return tool_handlers.aplicar_tratamento_audio_tool(project_id, shadow_timeline, args)

    @staticmethod
    def _despachar_ferramenta_de_audio(func_name: str, project_id: int,
                                       shadow_timeline: "TimelineShadowCopy",
                                       args: Dict[str, Any]) -> str:
        """Roteia UMA chamada de ferramenta de audio para sua implementacao."""
        if func_name not in ChatAgentService.FERRAMENTAS_AUDIO:
            return f"Erro: ferramenta de audio desconhecida: {func_name}"
        ctx = ToolExecutionContext(
            project_id=project_id,
            shadow_timeline=shadow_timeline,
            fps=shadow_timeline.fps,
            source="chat",
        )
        _, result = TOOL_REGISTRY.validate_and_execute(func_name, args, ctx)
        return result

    @staticmethod
    def evaluate_safety_gatekeeper(shadow_timeline: "TimelineShadowCopy", operations: List[Dict[str, Any]]) -> Dict[str, Any]:
        """
        Avaliação de Segurança do Sistema 1 (15-45ms):
        Audita cada proposta de mutação na timeline antes de qualquer alteração real no projeto.
        Classifica o nível de risco ('safe', 'warning', 'destructive') e exige confirmação explícita do editor.
        """
        if not operations:
            return {
                "allow_execution": True,
                "requires_confirmation": False,
                "risk_level": "safe",
                "affected_duration_s": 0.0,
                "affected_tracks": [],
                "destructive_operations_count": 0,
                "reason": "Nenhuma mutação proposta.",
                "diff_summary": {
                    "additions": 0,
                    "replacements": 0,
                    "deletions": 0,
                    "net_duration_delta_s": 0.0
                }
            }

        destructive_count = 0
        replacement_count = 0
        addition_count = 0
        affected_tracks = set()
        net_duration_delta = 0.0

        for op in operations:
            action = (op.get("action") or "INSERT").upper()
            track = op.get("track") or "V1"
            affected_tracks.add(track)
            
            in_s = float(op.get("in_s") or 0.0)
            out_s = float(op.get("out_s") or in_s + 5.0)
            dur = max(0.0, out_s - in_s)

            if action == "DELETE":
                destructive_count += 1
                net_duration_delta -= dur
            elif action == "REPLACE":
                replacement_count += 1
            else:  # INSERT
                addition_count += 1
                net_duration_delta += dur

        # Classificação de risco Sistema 1
        if destructive_count > 0:
            risk_level = "destructive"
            reason = f"Proposta contém {destructive_count} exclusão(ões) de material da timeline."
        elif replacement_count > 0 or ("V1" in affected_tracks and addition_count > 0):
            risk_level = "warning"
            reason = f"Proposta altera a trilha principal (V1) ou realiza {replacement_count} substituição(ões) com deslocamento temporal."
        else:
            risk_level = "safe"
            reason = f"Proposta inclui {addition_count} inserção(ões) em trilhas secundárias sem afetar sincronia principal."

        return {
            "allow_execution": True,
            "requires_confirmation": True,  # Regra de Ouro: Sempre exige clique explícito do editor!
            "risk_level": risk_level,
            "affected_duration_s": round(abs(net_duration_delta), 2),
            "affected_tracks": sorted(list(affected_tracks)),
            "destructive_operations_count": destructive_count,
            "reason": reason,
            "diff_summary": {
                "additions": addition_count,
                "replacements": replacement_count,
                "deletions": destructive_count,
                "net_duration_delta_s": round(net_duration_delta, 2)
            }
        }

    @staticmethod
    def segunda_opiniao_jev(project_id: int, safety_audit: Dict[str, Any],
                            operations: List[Dict[str, Any]], justificativa: str) -> None:
        """Acrescenta a opinião do Jev ao safety_audit (agent.jev_audit). Só sobe o risco, nunca baixa."""
        try:
            from src.services.system1_service import System1Service
            jev = System1Service().auditar_cortes_jev(project_id, operations, justificativa)
        except Exception as e:
            jev = {"erro": f"falha inesperada: {e}"}
        if not jev:
            return
        safety_audit["jev"] = jev
        if jev.get("erro"):
            safety_audit["reason"] += f" (Segunda opinião do Jev indisponível: {jev['erro']})"
            return
        p_fala, p_just = jev["p_fala_importante"], jev["p_justificado"]
        safety_audit["reason"] += (f" Jev: {p_fala:.0%} de chance de tirar fala importante; "
                                   f"justificativa convincente {p_just:.0%}.")
        if p_fala >= 0.5 and safety_audit.get("risk_level") == "safe":
            safety_audit["risk_level"] = "warning"

    @staticmethod
    def render_diff_summary_card(safety_audit: Dict[str, Any], operations: List[Dict[str, Any]], rationale: str = "") -> str:
        diff_id = f"diff_{int(time.time())}"
        diff_sum = safety_audit.get("diff_summary", {})
        risk = safety_audit.get("risk_level", "warning")
        reason = safety_audit.get("reason", "")
        adds = diff_sum.get("additions", 0)
        reps = diff_sum.get("replacements", 0)
        dels = diff_sum.get("deletions", 0)
        delta_s = diff_sum.get("net_duration_delta_s", 0.0)

        risk_label_map = {
            "safe": "Operação Segura (Sistema 1)",
            "warning": "Atenção: Deslocamento / Substituição (Sistema 1)",
            "destructive": "Crítico: Deleção de Mídia (Sistema 1)"
        }
        risk_label = risk_label_map.get(risk, "Validação de Segurança")

        items_html = []
        for op in operations[:8]:
            act = op.get("action", "INSERT")
            trk = op.get("track", "V1")
            in_s = float(op.get("in_s", 0.0))
            out_s = float(op.get("out_s", in_s + 5.0))
            t_start = float(op.get("timeline_start", 0.0))
            rat = op.get("rationale", "")
            rat_text = f" — *{rat}*" if rat else ""
            if act == "INSERT":
                items_html.append(f'<li class="diff-item insert"><i class="fa-solid fa-plus" style="color:var(--color-cyan)"></i> <strong>+{trk}</strong>: Inserir ({in_s:.1f}s → {out_s:.1f}s em {t_start:.1f}s){rat_text}</li>')
            elif act == "REPLACE":
                items_html.append(f'<li class="diff-item replace"><i class="fa-solid fa-arrows-rotate" style="color:var(--color-amber)"></i> <strong>~{trk}</strong>: Substituir clipe {op.get("target_clip_id", "")} por ({in_s:.1f}s → {out_s:.1f}s){rat_text}</li>')
            elif act == "DELETE":
                items_html.append(f'<li class="diff-item delete"><i class="fa-solid fa-trash" style="color:var(--color-rose)"></i> <strong>-{trk}</strong>: Remover clipe {op.get("target_clip_id", "")}{rat_text}</li>')

        if len(operations) > 8:
            items_html.append(f'<li class="diff-item more">... e mais {len(operations) - 8} operações na sequência.</li>')

        items_list_str = "\n".join(items_html)
        rationale_str = f'<p class="diff-rationale">"{rationale}"</p>' if rationale else ""

        card_html = f'''<div class="timeline-diff-card" data-diff-id="{diff_id}">
    <div class="diff-header" style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; border-bottom:1px solid rgba(255,255,255,0.08); padding-bottom:6px;">
        <span class="diff-badge {risk}" style="font-weight:600; font-size:11px; color:{"#22c55e" if risk=="safe" else "#f59e0b" if risk=="warning" else "#ef4444"};"><i class="fa-solid fa-shield-halved"></i> Gatekeeper: {risk_label}</span>
        <span class="diff-summary" style="font-size:11px; color:var(--text-muted, #94a3b8);">+{adds} | ~{reps} | -{dels} | Δ {delta_s:+.1f}s</span>
    </div>
    <div class="diff-body" style="font-size:12px; margin-bottom:10px;">
        {rationale_str}
        <ul class="diff-items-list" style="list-style:none; padding-left:0; margin:6px 0; display:flex; flex-direction:column; gap:4px;">
{items_list_str}
        </ul>
    </div>
    <div class="diff-actions" style="display:flex; gap:10px; margin-top:8px;">
        <button class="btn-diff-accept btn-flat-action cyan" style="cursor:pointer; background:rgba(6,182,212,0.15); border:1px solid rgba(6,182,212,0.5); color:#67e8f9; padding:4px 10px; border-radius:4px; font-weight:500;" onclick="window.TIMELINE_STATE?.acceptAllGhostSuggestions?.(); window.showToast?.('Edição aplicada na Timeline!', 'success');"><i class="fa-solid fa-check"></i> [Aplicar Mudanças]</button>
        <button class="btn-diff-reject btn-flat-action rose" style="cursor:pointer; background:rgba(244,63,94,0.15); border:1px solid rgba(244,63,94,0.5); color:#fda4af; padding:4px 10px; border-radius:4px; font-weight:500;" onclick="window.TIMELINE_STATE?.rejectAllGhostSuggestions?.(); window.showToast?.('Proposta descartada.', 'info');"><i class="fa-solid fa-xmark"></i> [Descartar]</button>
    </div>
</div>'''
        return card_html

    @staticmethod
    def build_rough_cut_operations(
        project_id: int,
        sequence: List[Dict[str, Any]],
        markers: List[Dict[str, Any]],
        shadow_timeline: "TimelineShadowCopy",
        editorial_theme: str = "Rough Cut"
    ) -> tuple:
        accepted_ops = []
        generated_markers = []
        
        current_time = 0.0
        for idx, item in enumerate(sequence):
            v_id = item.get("video_id")
            in_s = float(item.get("in_s", 0.0))
            out_s = float(item.get("out_s", in_s + 5.0))
            track = item.get("track") or "V1"
            t_start = item.get("timeline_start")
            if t_start is None:
                t_start = current_time
            else:
                t_start = float(t_start)
            
            dur = max(0.5, out_s - in_s)
            current_time = max(current_time, t_start + dur)

            op = {
                "action": "INSERT",
                "video_id": v_id,
                "in_s": in_s,
                "out_s": out_s,
                "timeline_start": t_start,
                "track": track,
                "rationale": item.get("rationale") or f"Corte {idx + 1} ({track}) da montagem '{editorial_theme}'"
            }
            accepted_ops.append(op)

        fps = shadow_timeline.fps or 24.0
        for idx, m in enumerate(markers):
            t_start = m.get("timeline_start")
            frame = m.get("frame")
            if frame is None and t_start is not None:
                frame = int(round(float(t_start) * fps))
            elif frame is not None and t_start is None:
                t_start = float(frame) / fps
            
            generated_markers.append({
                "frame": frame or 0,
                "timeline_start": t_start or 0.0,
                "label": m.get("label") or f"Beat {idx + 1}",
                "color": m.get("color") or "#8b5cf6",
                "comment": m.get("comment") or m.get("dramatic_justification") or f"Justificativa Dramática do Beat {idx + 1}"
            })

        return accepted_ops, generated_markers

    @staticmethod
    def parse_and_orchestrate_rough_cut(
        project_id: int,
        message: str,
        shadow_timeline: "TimelineShadowCopy"
    ) -> Dict[str, Any]:
        """
        Interpreta e orquestra uma solicitação de primeiro corte (Rough Cut / Assembly) em linguagem natural.
        Cria sequências ordenadas na cópia-sombra (espinha dorsal em V1 e cobertura B-Roll em V2)
        com justificativas dramáticas e marcadores editoriais estruturados.
        """
        editorial_theme = "Primeiro Corte Narrativo (Rough Cut)"
        if "entrevista" in message.lower() and "b-roll" in message.lower():
            editorial_theme = "Montagem de Entrevista com Cobertura B-Roll"
        elif "melhores momentos" in message.lower():
            editorial_theme = "Primeiro Corte: Melhores Momentos"

        interviews = []
        brolls = []

        try:
            with get_db() as conn:
                cursor = conn.cursor()
                cursor.execute(
                    "SELECT id, filename, description, duration, video_type FROM video WHERE project_id = ? ORDER BY id ASC",
                    (project_id,)
                )
                videos = cursor.fetchall()
                for v in videos:
                    v_type = (v["video_type"] or "").lower()
                    if "interview" in v_type or "depoimento" in v_type:
                        interviews.append(v)
                    elif "broll" in v_type or "cobertura" in v_type or "processo" in v_type:
                        brolls.append(v)
                    else:
                        interviews.append(v)
        except Exception as e:
            print(f"[RoughCut] Erro ao buscar mídias do projeto: {e}")

        sequence = []
        markers = []
        current_timeline_time = 0.0

        if interviews:
            beat_idx = 1
            for idx, int_v in enumerate(interviews[:4]):
                dur = float(int_v["duration"] or 30.0)
                cut_dur = min(12.0, max(4.0, dur * 0.4))
                in_s = 0.0
                out_s = in_s + cut_dur
                
                v1_op = {
                    "action": "INSERT",
                    "video_id": int_v["id"],
                    "in_s": in_s,
                    "out_s": out_s,
                    "timeline_start": current_timeline_time,
                    "track": "V1",
                    "rationale": f"Espinha dorsal: {int_v['filename']} estabelece o depoimento principal do Beat {beat_idx}."
                }
                sequence.append(v1_op)

                markers.append({
                    "timeline_start": current_timeline_time,
                    "label": f"Beat {beat_idx}: Depoimento",
                    "color": "#8b5cf6",
                    "comment": f"Justificativa Dramática: O depoimento de {int_v['filename']} estabelece o conflito central do Beat {beat_idx}."
                })

                if brolls:
                    broll_v = brolls[idx % len(brolls)]
                    b_dur = float(broll_v["duration"] or 15.0)
                    b_cut_dur = min(4.5, b_dur)
                    b_start = current_timeline_time + max(1.0, cut_dur * 0.3)
                    
                    v2_op = {
                        "action": "INSERT",
                        "video_id": broll_v["id"],
                        "in_s": 0.0,
                        "out_s": b_cut_dur,
                        "timeline_start": b_start,
                        "track": "V2",
                        "rationale": f"Cobertura visual: {broll_v['filename']} ancora o relato com planos de cobertura cênica."
                    }
                    sequence.append(v2_op)

                    markers.append({
                        "timeline_start": b_start,
                        "label": f"Beat {beat_idx}: Cobertura",
                        "color": "#06b6d4",
                        "comment": f"Justificativa Dramática: Cobertura de {broll_v['filename']} intensifica o ritmo dramático."
                    })

                current_timeline_time += cut_dur + 0.5
                beat_idx += 1
        else:
            sequence = [
                {
                    "action": "INSERT",
                    "video_id": 1,
                    "in_s": 0.0,
                    "out_s": 6.0,
                    "timeline_start": 0.0,
                    "track": "V1",
                    "rationale": "Plano master introdutório da sequência."
                }
            ]
            markers = [
                {
                    "timeline_start": 0.0,
                    "label": "Beat 1: Introdução",
                    "color": "#8b5cf6",
                    "comment": "Justificativa Dramática: Estabelece o universo e tom da narrativa."
                }
            ]

        return {
            "editorial_theme": editorial_theme,
            "sequence": sequence,
            "markers": markers,
            "summary_text": f"Orquestrado rough cut preliminar ('{editorial_theme}') com {len(sequence)} cortes e {len(markers)} marcadores dramáticos."
        }

    @staticmethod
    def chat_with_agent(
        project_id: int,
        message: str,
        history: List[Dict[str, str]],
        clips: List[Dict[str, Any]],
        tracks: List[Dict[str, Any]],
        fps: float = 24.0,
        agent_model: Optional[str] = None,
        custom_api_key: Optional[str] = None
    ) -> Dict[str, Any]:
        """Loop principal do Agente de Edição. Executa chamadas OpenRouter e aplica tools na cópia-sombra."""
        
        # Configurações resolvidas (default -> global -> projeto), uma vez por chamada
        S = SettingsService.get_settings(project_id)

        # Inicializa a cópia-sombra
        shadow_timeline = TimelineShadowCopy(clips, tracks, fps)

        # Chave API: custom por requisição > painel de configurações > .env
        api_key = custom_api_key or S.api_key("openrouter")
        if not api_key or api_key == "your_openrouter_api_key_here":
            # Reconhecimento e orquestração de Rough Cut mesmo em modo offline / sem chave
            is_rough_cut_msg = any(k in message.lower() for k in ["rough cut", "rough_cut", "assembly", "primeiro corte", "monte um corte"])
            if is_rough_cut_msg:
                rc = ChatAgentService.parse_and_orchestrate_rough_cut(project_id, message, shadow_timeline)
                ops = rc["sequence"]
                markers = rc["markers"]
                theme = rc["editorial_theme"]

                safety_audit = ChatAgentService.evaluate_safety_gatekeeper(shadow_timeline, ops)
                diff_card = ChatAgentService.render_diff_summary_card(safety_audit, ops, rationale=f"Orquestração automática de primeiro corte: {theme}")

                suggestions = []
                for idx, op in enumerate(ops):
                    suggestions.append({
                        "id": f"ghost_rc_{int(time.time())}_{idx}",
                        "action": "INSERT",
                        "video_id": op.get("video_id"),
                        "in": op.get("in_s", 0.0),
                        "out": op.get("out_s", 5.0),
                        "track": op.get("track", "V1"),
                        "timelineStartFrame": None,
                        "timeline_start": op.get("timeline_start", 0.0),
                        "rationale": op.get("rationale", ""),
                        "origin": "ai"
                    })

                resp_text = f"Montei uma proposta de rough cut preliminar para **{theme}** estruturando as falas com cobertura visual.\n\n{diff_card}"
                return {
                    "response": resp_text,
                    "operations": ops,
                    "suggestions": suggestions,
                    "markers": markers,
                    "safety_audit": safety_audit,
                    "diff_summary": safety_audit.get("diff_summary"),
                    "final_cuts": clips,
                    "final_tracks": tracks
                }

            return {
                "response": "Olá! Configure a chave do OpenRouter no painel de configurações da IA (engrenagem no topo) ou no `.env` para liberar a IA.",
                "operations": [],
                "final_cuts": clips,
                "final_tracks": tracks
            }

        # Modelo do agente: override por requisição > configurações
        model_name = agent_model or S.get("agent.model")

        # Monta os contextos iniciais para o prompt de sistema
        from src.services.timeline_ai import TimelineAIService
        # Ajusta chaves para build_timeline_context
        normalized_clips = []
        for c in shadow_timeline.serialize_cuts_to_frontend():
            normalized_clips.append({
                "id": c["id"],
                "video_id": c["video_id"],
                "in_s": c["in"],
                "out_s": c["out"],
                "timeline_start_s": c["timeline_start"],
                "track": c["track"],
                "link_id": c["link_id"]
            })
        
        timeline_context = TimelineAIService.build_timeline_context(project_id, normalized_clips, shadow_timeline.tracks, fps)
        
        # Contexto de busca de RAG inicial
        context_items = []
        index_status = "ok"
        index_warning = None
        try:
            search_meta = RAGService.search_hybrid(project_id, message, limit=10, return_meta=True)
            raw_results = search_meta["results"]
            index_status = search_meta["index_status"]
            index_warning = search_meta["warning"]
            with get_db() as conn:
                cursor = conn.cursor()
                for r in raw_results:
                    p = r.get("payload", {})
                    m_type = p.get("media_type")
                    text = p.get("text", "")
                    if m_type in ["interview", "broll", "video"]:
                        vid = p.get("video_id")
                        cursor.execute("SELECT filename FROM video WHERE id = ?", (vid,))
                        row = cursor.fetchone()
                        fname = row["filename"] if row else "Video"
                        start = p.get("start_time", 0.0)
                        end = p.get("end_time", start + 10.0)
                        context_items.append(f'- [Vídeo ID {vid} | Arquivo: {fname} | Tempo: {start:.1f}s - {end:.1f}s]: "{text}"')
        except Exception:
            pass
        context_str = "\n".join(context_items)
        if index_status != "ok":
            context_str += f"\n\n[AVISO DE SISTEMA: o índice de busca do acervo está indisponível agora ({index_warning or 'motivo desconhecido'}). Informe o usuário, de forma breve, que sugestões de mídia podem estar limitadas até o índice voltar.]"

        system_prompt = get_agent_system_prompt(timeline_context, context_str, project_id=project_id)

        # Prepara mensagens para o LLM
        messages = [{"role": "system", "content": system_prompt}]
        
        # Histórico resumido para não estourar a janela em loops longos
        for h in history[-S.get("agent.history_window"):] if S.get("agent.history_window") > 0 else []:
            messages.append({
                "role": h.get("role", "user"),
                "content": h.get("content", "")
            })
        messages.append({"role": "user", "content": message})

        accumulated_ops = []
        bulk_operations = []  # Armazena propostas de bulk_edit
        rough_cut_markers = []  # Armazena marcadores dramáticos gerados por rough cut
        steps = 0
        max_steps = S.get("agent.max_steps")

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json"
        }

        while steps < max_steps:
            payload = {
                "model": model_name,
                "messages": messages,
                "tools": ChatAgentService.TOOLS,
                "tool_choice": "auto",
                "temperature": S.get("agent.temperature")
            }

            try:
                response = requests.post(
                    "https://openrouter.ai/api/v1/chat/completions",
                    headers=headers,
                    json=payload,
                    timeout=S.get("agent.timeout")
                )
                if response.status_code != 200:
                    return {
                        "response": f"Erro de comunicação com OpenRouter (Status {response.status_code}): {response.text}",
                        "operations": [],
                        "final_cuts": clips,
                        "final_tracks": tracks,
                        "index_status": index_status,
                        "warning": index_warning
                    }
                
                res_json = response.json()
                choice = res_json['choices'][0]
                message_obj = choice['message']
                
                # Armazena a mensagem gerada na conversa interna
                # Importante: Se vier tool_calls, precisamos passá-la integralmente de volta
                messages.append(message_obj)

                tool_calls = message_obj.get("tool_calls")
                if not tool_calls:
                    # Agente retornou a resposta de texto final
                    break

                for tool_call in tool_calls:
                    func_name = tool_call["function"]["name"]
                    raw_args = tool_call["function"]["arguments"]
                    call_id = tool_call["id"]
                    
                    try:
                        args = json.loads(raw_args) if isinstance(raw_args, str) else (raw_args or {})
                    except Exception:
                        args = {}

                    print(f"[AgentLoop] Chamando ferramenta: {func_name} com argumentos: {args}")
                    tool_ctx = ToolExecutionContext(
                        project_id=project_id,
                        shadow_timeline=shadow_timeline,
                        fps=fps,
                        source="chat",
                        accumulated_ops=accumulated_ops,
                        bulk_operations=bulk_operations,
                        rough_cut_markers=rough_cut_markers,
                    )
                    try:
                        found, tool_result = TOOL_REGISTRY.validate_and_execute(func_name, args, tool_ctx)
                        if not found:
                            tool_result = f"Erro: Ferramenta {func_name} desconhecida."
                    except Exception as tool_err:
                        tool_result = f"Erro de validação em {func_name}: {tool_err}"

                    # Devolve o resultado da tool para o LLM
                    messages.append({
                        "role": "tool",
                        "tool_call_id": call_id,
                        "name": func_name,
                        "content": tool_result
                    })

                steps += 1

            except Exception as e:
                return {
                    "response": f"Erro crítico durante o loop do agente: {str(e)}",
                    "operations": [],
                    "final_cuts": clips,
                    "final_tracks": tracks,
                    "index_status": index_status,
                    "warning": index_warning
                }

        # --- FIM DO LOOP: CLASSIFICAÇÃO DE RISCO E SAFETY GATEKEEPER SISTEMA 1 ---
        final_cuts_frontend = shadow_timeline.serialize_cuts_to_frontend()
        final_tracks_frontend = shadow_timeline.tracks

        # Consolida todas as operações de mutação propostas
        all_mutation_ops = list(bulk_operations) + [
            op for op in accumulated_ops if op.get("action") in ("INSERT", "DELETE", "REPLACE", "TRIM", "SPLIT", "MOVE")
        ]

        # Porteiro determinístico: classifica o risco e sempre exige o clique do editor
        safety_audit = ChatAgentService.evaluate_safety_gatekeeper(shadow_timeline, all_mutation_ops)
        is_preview = len(all_mutation_ops) > 0
        if is_preview:
            ultima_fala = next((m.get("content") for m in reversed(messages)
                                if m.get("role") == "assistant" and m.get("content")), "")
            justificativa = " ".join(filter(None, [op.get("rationale") for op in all_mutation_ops] + [ultima_fala]))
            ChatAgentService.segunda_opiniao_jev(project_id, safety_audit, all_mutation_ops, justificativa)

        # Prepara a resposta final de operações
        ops_output = []
        suggestions_output = []

        # Converte as operações acumuladas para a resposta
        for op in accumulated_ops:
            op["risk"] = "preview" if is_preview else "direct"
            ops_output.append(op)

        # Se houver propostas de bulk_edit ou rough cut, formatamos como sugestões fantasma (preview)
        for idx, op in enumerate(bulk_operations):
            action = op.get("action", "INSERT")
            video_id = op.get("video_id")
            
            # Recuperar in/out do banco se omitido
            in_s = op.get("in_s", 0.0)
            out_s = op.get("out_s", in_s + 5.0)
            
            # Buscar alternativas se for uma inserção
            alts = op.get("alternatives") or []
            if action == "INSERT" and not alts and video_id:
                try:
                    with get_db() as conn:
                        cursor = conn.cursor()
                        cursor.execute("SELECT description, video_type FROM video WHERE id = ?", (video_id,))
                        vrow = cursor.fetchone()
                        if vrow:
                            vdesc = vrow["description"] or ""
                            vtype = vrow["video_type"] or "video"
                            similar_hits = RAGService.search_hybrid(project_id, vdesc, media_type=vtype, limit=4)
                            for hit in similar_hits:
                                p = hit.get("payload", {})
                                alt_vid = p.get("video_id")
                                if alt_vid and alt_vid != video_id:
                                    alt_in = float(p.get("start_time", 0.0))
                                    alt_out = float(p.get("end_time", alt_in + 5.0))
                                    alts.append({
                                        "video_id": int(alt_vid),
                                        "in_s": alt_in,
                                        "out_s": alt_out,
                                        "ideal_duration_s": alt_out - alt_in,
                                        "reason": f"Trecho similar: {p.get('text', '')[:50]}..."
                                    })
                except Exception as e:
                    print(f"[AgentLoop] Falha ao buscar alternativas para ghost suggestion: {e}")

            # Montar sugestão no formato aceito pelo timelineGhost
            suggestions_output.append({
                "id": f"ghost_{int(time.time())}_{idx}",
                "action": action,
                "video_id": video_id,
                "in": in_s,
                "out": out_s,
                "track": op.get("track", "V2"),
                "timelineStartFrame": None,  # será calculado no frontend
                "timeline_start": op.get("timeline_start", 0.0),
                "targetClipId": op.get("target_clip_id"),
                "rationale": op.get("rationale", ""),
                "alternatives": alts,
                "origin": "ai"
            })

        final_response = "Operação concluída."
        if messages:
            last_msg = messages[-1]
            if last_msg.get("role") == "assistant" and last_msg.get("content"):
                final_response = last_msg.get("content")

        # Se houver propostas de mutação na timeline, anexa o card de diff interativo com botões [Aplicar Mudanças] e [Descartar]
        if is_preview and all_mutation_ops:
            diff_card_html = ChatAgentService.render_diff_summary_card(
                safety_audit,
                all_mutation_ops,
                rationale=final_response[:120] if final_response else "Proposta de edição"
            )
            final_response = f"{final_response}\n\n{diff_card_html}"

        return {
            "response": final_response,
            "operations": ops_output,
            "suggestions": suggestions_output,
            "markers": rough_cut_markers,
            "safety_audit": safety_audit,
            "diff_summary": safety_audit.get("diff_summary"),
            # REGRA DE SEGURANÇA: Se houver mutações propostas, nunca muta o MLT XML real até confirmação!
            "final_cuts": clips if is_preview else final_cuts_frontend,
            "shadow_cuts": final_cuts_frontend,
            "final_tracks": final_tracks_frontend,
            "index_status": index_status,
            "warning": index_warning
        }
