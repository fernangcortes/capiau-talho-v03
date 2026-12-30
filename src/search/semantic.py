"""Banco de dados vetorial local Qdrant embutido (100% CPU, sem Docker)."""
import os
import re
import time
from pathlib import Path
from qdrant_client import QdrantClient
from qdrant_client.models import (
    Distance, VectorParams, PointStruct, Filter, FieldCondition, MatchValue, MatchAny,
    HasIdCondition, IsEmptyCondition, PayloadField,
)
from sentence_transformers import SentenceTransformer
from src.config import CONFIG
from src.search.fatiador_falas import fatiar_falas, texto_para_embedding
from src.search.fatiador_textos import contador_de_tokens, fatiar_texto
import uuid

import threading

class QdrantUnavailableError(RuntimeError):
    """Exceção disparada quando o banco vetorial local Qdrant está indisponível (ex: lock de arquivo)."""
    pass


class SemanticSearch:
    _instance = None
    # Sem esta trava, duas threads que chamem get_instance() ao mesmo tempo criam
    # DUAS instancias: a segunda tenta abrir o mesmo arquivo do Qdrant e falha com
    # "already accessed by another instance" -- o servidor disputando a trava com
    # ele mesmo. Pior: quem suspende uma instancia nao afeta a outra.
    _instance_lock = threading.Lock()

    # Quanto tempo a suspensao se sustenta sozinha, sem PID de worker visivel.
    # Cobre o arranque do worker (carga do modelo de embeddings antes de abrir o
    # Qdrant). Passado esse prazo sem worker vivo, a busca volta sozinha.
    WORKER_HANDOFF_GRACE_S = 120

    @classmethod
    def get_instance(cls):
        """Retorna uma única instância compartilhada do buscador (Singleton)."""
        if cls._instance is None:
            with cls._instance_lock:
                if cls._instance is None:  # outra thread pode ter criado enquanto esperávamos
                    cls._instance = cls()
        return cls._instance

    def __init__(self):
        self._lock = threading.Lock()
        self.collection_name = "capiau_making_of"
        self.client = None
        self.encoder = None
        self.is_available = False
        self.error_message = None
        # Enquanto True, o servidor NAO tenta reabrir o Qdrant: a trava esta
        # emprestada a um worker de lote. Ver suspend_for_worker().
        self._suspended_for_worker = False
        self._suspended_at = 0.0
        self._try_init()

    def _try_init(self) -> None:
        """(Re)conecta ao Qdrant local. Chamado no boot e por check_health() para
        tentar sair sozinho de uma indisponibilidade (ex.: lock de outra instância
        que já morreu) sem exigir restart manual do servidor."""
        with self._lock:
            if self.is_available and self.client is not None:
                return

            # Trava emprestada a um worker de lote: nao disputar. Sem isso, uma
            # busca feita nos segundos entre o lancamento e o worker subir faria o
            # servidor retomar a trava e o worker perderia a indexacao.
            #
            # A carencia cobre o arranque: o worker gasta ~15s carregando o modelo
            # de embeddings antes de sequer tentar abrir o Qdrant, e ate registrar
            # o PID nao ha como ve-lo. Sem ela, um unico /api/health nesse intervalo
            # devolvia a trava ao servidor (medido em 22/08).
            if self._suspended_for_worker:
                dentro_da_carencia = (time.time() - self._suspended_at) < self.WORKER_HANDOFF_GRACE_S
                if dentro_da_carencia or self._worker_ainda_rodando():
                    return
                self._suspended_for_worker = False

            # Garante que qualquer cliente anterior que falhou seja fechado
            if self.client is not None:
                try:
                    self.client.close()
                except Exception:
                    pass
                self.client = None

            try:
                db_file_path = CONFIG.QDRANT_DB_PATH
                db_file_path.parent.mkdir(parents=True, exist_ok=True)

                if self.encoder is None:
                    # Modelo leve de embeddings (MiniLM), roda rápido na CPU — só carrega 1x
                    from src.services.settings_service import resolve_ai_device
                    dev = resolve_ai_device()
                    print(f"[QDRANT] Carregando modelo sentence-transformers local em {dev}...")
                    self.encoder = SentenceTransformer(CONFIG.embedding_model, device=dev)

                print(f"[QDRANT] Conectando ao banco local em: {db_file_path}")
                self.client = QdrantClient(path=str(db_file_path))

                self._init_collection()
                self.is_available = True
                self.error_message = None
            except Exception as e:
                self.is_available = False
                self.error_message = str(e)
                if self.client is not None:
                    try:
                        self.client.close()
                    except Exception:
                        pass
                    self.client = None
                print(f"[QDRANT] [AVISO] Falha ao inicializar o Qdrant: {e}")

    @staticmethod
    def _worker_ainda_rodando() -> bool:
        """Diz se algum worker de lote esta vivo (import tardio: evita ciclo)."""
        try:
            from src.core.tasks import worker_is_running
            return any(worker_is_running(t) for t in ("asr", "vision", "lote"))
        except Exception:
            return False

    def suspend_for_worker(self) -> None:
        """Solta a trava de arquivo do Qdrant para um worker de lote poder abri-la.

        O Qdrant embutido tem trava exclusiva: enquanto o servidor a segura, o
        worker roda com client=None e nao indexa nada. A busca fica indisponivel
        durante a rodada (decisao do usuario em 22/08) e volta sozinha depois --
        _try_init() retoma assim que nenhum worker estiver mais vivo.
        """
        with self._lock:
            self._suspended_for_worker = True
            self._suspended_at = time.time()
            if self.client is not None:
                try:
                    self.client.close()
                except Exception:
                    pass
                self.client = None
            self.is_available = False
            self.error_message = ("Busca indisponivel: a trava do Qdrant esta emprestada "
                                  "a um worker de lote. Volta sozinha ao fim da rodada.")
        print("[QDRANT] Trava liberada para o worker de lote; a busca fica fora do ar ate o fim da rodada.")

    def check_health(self) -> tuple:
        """Retorna (is_available: bool, error_message: str | None). Tenta reconectar
        antes de reportar falha — cobre o caso de uma instância zumbi que segurava
        o lock do Qdrant e já foi derrubada."""
        if not self.is_available or self.client is None:
            self._try_init()
            return self.is_available, (None if self.is_available else self.error_message)
        try:
            self.client.get_collections()
            return True, None
        except Exception as e:
            try:
                self.client.close()
            except Exception:
                pass
            self.client = None
            self._try_init()
            return self.is_available, (None if self.is_available else self.error_message)

    def _init_collection(self):
        """Inicializa a coleção vetorial se ela não existir no arquivo local."""
        try:
            collections = [c.name for c in self.client.get_collections().collections]
            if self.collection_name not in collections:
                # all-MiniLM-L6-v2 gera vetores de 384 dimensões
                self.client.create_collection(
                    collection_name=self.collection_name,
                    vectors_config=VectorParams(size=384, distance=Distance.COSINE)
                )
                print(f"[QDRANT] Coleção '{self.collection_name}' criada com sucesso.")
            else:
                print(f"[QDRANT] Coleção '{self.collection_name}' já existe.")
        except Exception as e:
            print(f"[QDRANT] Erro ao inicializar a coleção: {e}")
            raise

    def _fatiar_falas(self, falas: list) -> list:
        """Corta as falas em pedaços que cabem no limite de tokens do modelo carregado."""
        return fatiar_falas(
            falas,
            contar_tokens=contador_de_tokens(self.encoder),
            max_tokens=self.encoder.max_seq_length,
        )

    def index_transcript_chunks(self, project_id: int, video_id: int, falas: list, video_type: str = "interview") -> int:
        """Indexa a transcrição de um vídeo e devolve quantos pedaços gravou.

        'falas' são as palavras com tempo (NarrativeRepository.get_transcript_words).
        Blocos com 'text' também servem, mas aí o tempo de cada pedaço é estimado.
        Os pontos de fala anteriores do vídeo que não foram regravados são apagados;
        lista vazia apaga todos.
        """
        # Mesma guarda de index_broll_descriptions. Sem ela, com o Qdrant travado
        # por outro processo isto estourava AttributeError (client=None) e derrubava
        # a transcricao INTEIRA para status='error' -- depois do ASR ja pago.
        if not self.is_available or not self.encoder or not self.client:
            print(f"[QDRANT] [AVISO] Buscador indisponivel: a transcricao do video {video_id} "
                  f"foi salva, mas NAO entrou na busca semantica. Reindexe depois "
                  f"(scripts/reindexar_falas.py). "
                  f"Motivo: {self.error_message or 'desconhecido'}")
            return 0

        points = []
        pedacos = self._fatiar_falas(falas)
        if pedacos:
            vetores = self.encoder.encode(
                [texto_para_embedding(p["speaker_id"], p["text"]) for p in pedacos],
                show_progress_bar=False,
            )
            points = [
                PointStruct(
                    # ID único do ponto no formato string UUID v5
                    id=str(uuid.uuid5(uuid.NAMESPACE_DNS, f"proj_{project_id}_vid_{video_id}_chunk_{idx}")),
                    vector=vetor.tolist(),
                    payload={"project_id": project_id, "video_id": video_id, "media_type": video_type, **pedaco},
                )
                for idx, (pedaco, vetor) in enumerate(zip(pedacos, vetores))
            ]
            self.client.upsert(collection_name=self.collection_name, points=points)

        # Só depois de gravar: apaga as sobras da indexação anterior. Fala se reconhece
        # por ter speaker_id; media_type não serve, a fala de B-roll também é 'broll'.
        manter = [IsEmptyCondition(is_empty=PayloadField(key="speaker_id"))]
        if points:
            manter.append(HasIdCondition(has_id=[p.id for p in points]))
        self.client.delete(
            collection_name=self.collection_name,
            points_selector=Filter(
                must=[
                    FieldCondition(key="project_id", match=MatchValue(value=project_id)),
                    FieldCondition(key="video_id", match=MatchValue(value=video_id)),
                ],
                must_not=manter,
            ),
        )
        print(f"[QDRANT] {len(points)} falas indexadas ({video_type}) para projeto {project_id}, vídeo {video_id}")
        return len(points)

    def index_broll_descriptions(self, project_id: int, video_id: int, descriptions: list):
        """Indexa as análises visuais de frames do B-Roll isolados por project_id.
        
        'descriptions' deve ser uma lista de dicionários contendo:
        {'timestamp': float, 'description': str, 'tags': list}
        """
        if not self.is_available or not self.encoder or not self.client:
            print(f"[QDRANT] Buscador vetorial indisponível no momento. Pulando indexação de broll do vídeo {video_id}.")
            return
        points = []
        for idx, desc in enumerate(descriptions):
            text_to_embed = f"B-Roll frame {desc['timestamp']}s: {desc['description']}. Elementos: {', '.join(desc['tags'])}"
            vector = self.encoder.encode(text_to_embed).tolist()

            point_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"proj_{project_id}_vid_{video_id}_broll_{idx}"))

            payload = {
                "project_id": project_id,
                "video_id": video_id,
                "media_type": "broll",
                # Fronteiras reais do segmento (shot/beat) quando disponíveis;
                # fallback: janela legada timestamp + FRAME_INTERVAL
                "start_time": desc.get('start_time', desc['timestamp']),
                "end_time": desc.get('end_time', desc['timestamp'] + CONFIG.FRAME_INTERVAL),
                "text": desc['description'],
                "raw_text": desc['description'],
                "tags": desc['tags']
            }
            # Saída estruturada da visão (pessoas/objetos citados) para busca e auditoria
            if desc.get('people'):
                payload["people"] = desc['people']
            if desc.get('objects'):
                payload["objects"] = desc['objects']

            points.append(PointStruct(
                id=point_id,
                vector=vector,
                payload=payload
            ))
            
        if points:
            self.client.upsert(
                collection_name=self.collection_name,
                points=points
            )
            print(f"[QDRANT] {len(points)} frames de B-roll indexados para projeto {project_id}, vídeo {video_id}")

    @staticmethod
    def _filtro_quadros(project_id: int, video_id: int) -> Filter:
        """Quadros descritos de um vídeo. A fala de B-roll também é gravada como 'broll'; só ela tem speaker_id."""
        return Filter(must=[
            FieldCondition(key="project_id", match=MatchValue(value=project_id)),
            FieldCondition(key="video_id", match=MatchValue(value=video_id)),
            FieldCondition(key="media_type", match=MatchValue(value="broll")),
            IsEmptyCondition(is_empty=PayloadField(key="speaker_id")),
        ])

    def delete_video_broll_points(self, project_id: int, video_id: int) -> None:
        """Remove os quadros de um vídeo (a fala fica): evita órfãos ao reanalisar."""
        if not self.is_available or not self.client:
            return
        try:
            self.client.delete(
                collection_name=self.collection_name,
                points_selector=self._filtro_quadros(project_id, video_id),
            )
        except Exception as e:
            print(f"[QDRANT] Erro ao limpar frames do vídeo {video_id}: {e}")

    def index_photo_description(self, project_id: int, photo_id: int, description: str, tags: list):
        """Indexa a descrição de uma foto isolada por project_id."""
        text_to_embed = f"Foto: {description}. Tags: {', '.join(tags)}"
        vector = self.encoder.encode(text_to_embed).tolist()
        
        point_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"proj_{project_id}_photo_{photo_id}"))
        
        self.client.upsert(
            collection_name=self.collection_name,
            points=[PointStruct(
                id=point_id,
                vector=vector,
                payload={
                    "project_id": project_id,
                    "photo_id": photo_id,
                    "media_type": "photo",
                    "text": description,
                    "raw_text": description,
                    "tags": tags
                }
            )]
        )
        print(f"[QDRANT] Foto ID {photo_id} do projeto {project_id} indexada com sucesso.")

    def search(self, project_id: int, query: str, media_type: str = None, limit: int = 10):
        """Pesquisa semântica em toda a biblioteca isolada estritamente por project_id.
        
        'media_type' pode ser 'interview', 'broll' ou 'photo' para filtrar resultados.
        """
        if not self.is_available or self.client is None:
            raise QdrantUnavailableError(self.error_message or "Índice Qdrant indisponível.")

        try:
            query_vector = self.encoder.encode(query).tolist()
            
            # Filtro estrito por project_id
            conditions = [
                FieldCondition(
                    key="project_id",
                    match=MatchValue(value=project_id)
                )
            ]
            
            # Filtro adicional opcional por tipo de mídia
            if media_type:
                if media_type == "interview":
                    conditions.append(
                        FieldCondition(
                            key="media_type",
                            match=MatchAny(any=["interview", "video"])
                        )
                    )
                else:
                    conditions.append(
                        FieldCondition(
                            key="media_type",
                            match=MatchValue(value=media_type)
                        )
                    )
                
            query_filter = Filter(must=conditions)
                
            response = self.client.query_points(
                collection_name=self.collection_name,
                query=query_vector,
                query_filter=query_filter,
                limit=limit
            )
            results = response.points
            
            formatted_results = []
            for r in results:
                formatted_results.append({
                    "id": r.id,
                    "score": r.score,
                    "payload": r.payload
                })
                
            return formatted_results
        except QdrantUnavailableError:
            raise
        except Exception as e:
            self.is_available = False
            self.error_message = str(e)
            raise QdrantUnavailableError(f"Erro ao pesquisar no Qdrant: {e}") from e

    def _batch_filter_conditions(self, project_id: int, media_type_filter: str = None) -> list:
        """Condições de filtro compartilhadas da busca em lote (mesma regra do search())."""
        conditions = [FieldCondition(key="project_id", match=MatchValue(value=project_id))]
        if media_type_filter and media_type_filter != "all":
            if media_type_filter == "interview":
                conditions.append(FieldCondition(key="media_type", match=MatchAny(any=["interview", "video"])))
            else:
                conditions.append(FieldCondition(key="media_type", match=MatchValue(value=media_type_filter)))
        return conditions

    def similar_to_multiple_items(
        self, project_id: int, items: list, media_type_filter: str = None, limit: int = 10
    ):
        """Busca textual (transcrições/descrições) em lote com agregação automática
        (ver batch_utils): seleção coesa -> média dos vetores; heterogênea -> união.

        Retorna {"results", "mode_used", "cohesion", "warnings"}; cada result carrega
        "best_source" e "matched_text" (trecho que casou, para a explicação didática).
        """
        if not self.is_available or self.client is None:
            raise QdrantUnavailableError(self.error_message or "Índice Qdrant indisponível.")
        import numpy as np
        from src.search.batch_utils import (
            best_source_for_vector, merge_union_hits, pick_mode,
        )
        if not items:
            raise ValueError("Nenhum item informado para a busca em lote.")

        vectors = []          # um vetor textual por item de origem
        sources = []
        warnings = []
        exclude_points = set()

        if any(i.get("kind") == "photo" for i in items):
            warnings.append("photos_use_descriptions")

        for item in items:
            kind = item.get("kind")
            item_id = item.get("id")
            found = False
            try:
                if kind == "photo":
                    point_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"proj_{project_id}_photo_{item_id}"))
                    pts = self.client.retrieve(self.collection_name, ids=[point_id], with_vectors=True)
                    if pts and pts[0].vector:
                        vectors.append(np.array(pts[0].vector))
                        sources.append(item)
                        exclude_points.add(point_id)
                        found = True
                elif kind == "video":
                    pts, _ = self.client.scroll(
                        collection_name=self.collection_name,
                        scroll_filter=Filter(must=[
                            FieldCondition(key="project_id", match=MatchValue(value=project_id)),
                            FieldCondition(key="video_id", match=MatchValue(value=item_id)),
                        ]),
                        limit=500, with_vectors=True, with_payload=True,
                    )
                    timestamp = item.get("timestamp")
                    if timestamp is not None:
                        # Momento específico: o trecho indexado mais próximo do timestamp
                        if pts:
                            ref = min(pts, key=lambda p: abs((p.payload or {}).get("start_time", 0.0) - timestamp))
                            if ref and ref.vector:
                                vectors.append(np.array(ref.vector))
                                sources.append(item)
                                exclude_points.add(ref.id)
                                found = True
                    else:
                        # Vídeo inteiro: média dos trechos = "sobre o que o vídeo fala"
                        vid_vecs = [np.array(p.vector) for p in pts if p.vector]
                        if vid_vecs:
                            vectors.append(np.mean(vid_vecs, axis=0))
                            sources.append(item)
                            exclude_points.update(p.id for p in pts)
                            found = True
            except Exception as e:
                print(f"[QDRANT] Erro ao recuperar vetor texto de {kind} {item_id}: {e}")
            if not found:
                warnings.append(f"item_sem_indice:{kind}:{item_id}")

        if not vectors:
            return {"results": [], "mode_used": "media", "cohesion": 0.0, "warnings": warnings}

        mode, cohesion = pick_mode(vectors)
        conditions = self._batch_filter_conditions(project_id, media_type_filter)
        fetch_limit = limit + len(exclude_points) + len(vectors) * 3

        def _run_query(vec):
            response = self.client.query_points(
                collection_name=self.collection_name,
                query=vec.tolist(),
                query_filter=Filter(must=conditions),
                limit=fetch_limit,
                with_vectors=(mode == "media"),
            )
            hits = []
            for r in response.points:
                hit = {"id": r.id, "score": r.score, "payload": r.payload}
                if mode == "media":
                    hit["vector"] = r.vector
                hits.append(hit)
            return hits

        if mode == "media":
            hits = _run_query(np.mean(vectors, axis=0))
            for h in hits:
                vec = h.pop("vector", None)
                h["best_source"] = (
                    best_source_for_vector(np.array(vec), vectors, sources)
                    if vec is not None else dict(sources[0])
                )
        else:
            per_source = [(src, _run_query(vec)) for vec, src in zip(vectors, sources)]
            hits = merge_union_hits(per_source, fetch_limit)

        results = []
        for r in hits:
            if r["id"] in exclude_points:
                continue
            r["matched_text"] = (r["payload"] or {}).get("text", "")
            results.append(r)

        return {
            "results": results[:limit],
            "mode_used": mode,
            "cohesion": cohesion,
            "warnings": warnings,
        }

    def get_video_vision_frames(self, project_id: int, video_id: int):
        """Recupera todas as descrições de frames do B-Roll indexadas no Qdrant para este vídeo."""
        try:
            response = self.client.scroll(
                collection_name=self.collection_name,
                scroll_filter=self._filtro_quadros(project_id, video_id),
                limit=100,
                with_payload=True
            )
            points = response[0]
            frames = []
            for p in points:
                frames.append({
                    "timestamp": p.payload.get("start_time", 0.0),
                    "description": p.payload.get("text", ""),
                    "tags": p.payload.get("tags", [])
                })
            frames.sort(key=lambda x: x["timestamp"])
            return frames
        except Exception as e:
            print(f"[QDRANT] Erro ao recuperar frames do vídeo: {e}")
            return []

    def get_video_vision_frame_description(self, project_id: int, video_id: int, timestamp: float) -> str:
        """Recupera a descrição de um único frame de B-Roll indexado no Qdrant."""
        try:
            response = self.client.scroll(
                collection_name=self.collection_name,
                scroll_filter=self._filtro_quadros(project_id, video_id),
                limit=1000,
                with_payload=True
            )
            points = response[0]
            if not points:
                return ""
                
            best_desc = ""
            min_diff = 999.0
            for p in points:
                p_ts = p.payload.get("start_time", 0.0)
                diff = abs(p_ts - timestamp)
                if diff < min_diff and diff < 1.0: # 1s tolerance
                    min_diff = diff
                    best_desc = p.payload.get("text", "")
            return best_desc
        except Exception as e:
            print(f"[QDRANT] Erro ao recuperar frame description: {e}")
            return ""


    def get_video_vision_points(self, project_id: int, video_id: int):
        """Recupera os pontos brutos (com IDs) das descrições de frames do B-Roll para reindexação."""
        try:
            response = self.client.scroll(
                collection_name=self.collection_name,
                scroll_filter=self._filtro_quadros(project_id, video_id),
                limit=2000,
                with_payload=True
            )
            return response[0]
        except Exception as e:
            print(f"[QDRANT] Erro ao recuperar pontos do vídeo {video_id}: {e}")
            return []

    def quadros_dos_videos(self, project_id: int, video_ids) -> list:
        """Quadros descritos de vários vídeos numa leitura só (no índice local, cada leitura varre tudo)."""
        if not video_ids or not self.client:
            return []
        try:
            filtro = Filter(must=[FieldCondition(key="project_id", match=MatchValue(value=project_id)),
                                  FieldCondition(key="media_type", match=MatchValue(value="broll")),
                                  FieldCondition(key="video_id", match=MatchAny(any=list(video_ids)))])
            pontos = self.client.scroll(collection_name=self.collection_name, scroll_filter=filtro, limit=100000, with_payload=True)[0]
            return [p for p in pontos if not p.payload.get("speaker_id")]  # a fala de B-roll também é "broll"
        except Exception as e:
            print(f"[QDRANT] Erro ao ler os quadros de {len(video_ids)} vídeos: {e}")
            return []

    def _build_embed_text(self, payload: dict) -> str:
        """Reconstrói o texto de embedding canônico de um ponto a partir do payload.

        Mantém o MESMO formato usado na indexação original de cada tipo de mídia,
        garantindo que reindexações produzam vetores comparáveis.
        """
        media_type = payload.get("media_type", "")
        text = payload.get("text", "") or ""
        tags = payload.get("tags") or []

        if payload.get("speaker_id") or media_type in ("interview", "video"):
            return texto_para_embedding(payload.get("speaker_id", ""), text)
        if media_type == "broll":
            ts = payload.get("start_time", 0.0)
            return f"B-Roll frame {ts}s: {text}. Elementos: {', '.join(tags)}"
        if media_type == "photo":
            return f"Foto: {text}. Tags: {', '.join(tags)}"
        if media_type == "doc":
            return f"Documento '{payload.get('filename', '')}' | Parágrafo: {text}"
        return text

    def trocar_nos_textos(self, project_id: int, trocas: list, tolerancia: float = 0.6) -> int:
        """Aplica trocas de nome (nlp/nomes_nos_textos.py) aos textos de imagem do índice, numa varredura
        só, e refaz apenas os vetores que mudaram. Fala transcrita fica de fora, inclusive a de B-roll.

        trocas: [(função, onde)], com onde = {} (projeto todo), {"photo_id"} ou {"video_id", "tempos"?}.
        """
        if not trocas:
            return 0

        def vale(onde: dict, pay: dict) -> bool:
            if any(onde[k] != pay.get(k) for k in ("photo_id", "video_id") if k in onde):
                return False
            return "tempos" not in onde or any(abs((pay.get("start_time") or 0.0) - t) <= tolerancia for t in onde["tempos"])

        filtro = Filter(must=[FieldCondition(key="project_id", match=MatchValue(value=project_id)),
                              FieldCondition(key="media_type", match=MatchAny(any=["broll", "photo"])),
                              IsEmptyCondition(is_empty=PayloadField(key="speaker_id"))])
        mudou, pagina = 0, None
        while True:
            pontos, pagina = self.client.scroll(collection_name=self.collection_name, scroll_filter=filtro,
                                                limit=10000, offset=pagina, with_payload=True)
            for p in pontos:
                pay = dict(p.payload or {})
                novo = {k: pay[k] for k in ("text", "raw_text", "entity_names", "tags") if pay.get(k)}
                for f, onde in trocas:
                    if vale(onde, pay):
                        novo = {k: f(v) for k, v in novo.items()}
                if any(novo[k] != pay[k] for k in novo):
                    self.update_point_text(p.id, {**pay, **novo}, novo.get("text", ""))
                    mudou += 1
            if pagina is None:
                return mudou

    def update_point_text(self, point_id, payload: dict, enriched_text: str):
        """Reescreve o texto de um ponto existente (mantendo o ID) e re-embeda o vetor.

        Usado pelo motor de enriquecimento: a busca semântica passa a enxergar os
        nomes reais de pessoas/objetos em vez dos termos genéricos originais.
        """
        new_payload = dict(payload)
        # Preserva o texto original da visão apenas na primeira reescrita
        if "raw_text" not in new_payload or not new_payload.get("raw_text"):
            new_payload["raw_text"] = new_payload.get("text", "")
        new_payload["text"] = enriched_text

        vector = self.encoder.encode(self._build_embed_text(new_payload)).tolist()
        self.client.upsert(
            collection_name=self.collection_name,
            points=[PointStruct(id=point_id, vector=vector, payload=new_payload)]
        )

    def reindex_all(self) -> int:
        """Re-embeda TODOS os pontos da coleção com o modelo de embeddings atual.

        Necessário após trocar CONFIG.embedding_model (ex: migração para o modelo
        multilíngue). Mantém IDs e payloads; só os vetores são recalculados.
        Progresso visível na aba Tarefas (TASK_MANAGER).
        """
        from src.core.tasks import TASK_MANAGER
        task_key = "reindex-embeddings"
        TASK_MANAGER.update_progress(task_key, 0.0, "running", task_type="index")

        try:
            total = self.client.count(self.collection_name).count
        except Exception:
            total = 0

        print(f"[QDRANT] Reindexação total iniciada: {total} pontos com o modelo '{CONFIG.embedding_model}'...")

        done = 0
        offset = None
        try:
            while True:
                points, offset = self.client.scroll(
                    collection_name=self.collection_name,
                    limit=256,
                    offset=offset,
                    with_payload=True
                )
                if not points:
                    break

                texts = [self._build_embed_text(p.payload or {}) for p in points]
                vectors = self.encoder.encode(texts, show_progress_bar=False)

                self.client.upsert(
                    collection_name=self.collection_name,
                    points=[
                        PointStruct(id=p.id, vector=v.tolist(), payload=p.payload or {})
                        for p, v in zip(points, vectors)
                    ]
                )
                done += len(points)
                percent = min(99.0, (done / max(total, 1)) * 100.0)
                TASK_MANAGER.update_progress(task_key, percent, "running", task_type="index")

                if offset is None:
                    break

            TASK_MANAGER.update_progress(task_key, 100.0, "finished", task_type="index")
            print(f"[QDRANT] Reindexação concluída: {done} pontos re-embedados.")
            return done
        except Exception as e:
            print(f"[QDRANT] Erro na reindexação: {e}")
            TASK_MANAGER.update_progress(task_key, 0.0, "failed", task_type="index")
            return done

    def get_photo_point(self, project_id: int, photo_id: int):
        """Recupera o ponto indexado de uma foto (ou None)."""
        point_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"proj_{project_id}_photo_{photo_id}"))
        try:
            points = self.client.retrieve(
                collection_name=self.collection_name,
                ids=[point_id],
                with_payload=True
            )
            return points[0] if points else None
        except Exception as e:
            print(f"[QDRANT] Erro ao recuperar ponto da foto {photo_id}: {e}")
            return None

    def index_annotation(self, project_id: int, video_id: int, start_time: float, end_time: float, text: str):
        """Indexa uma anotação manual (objeto/elemento marcado pelo usuário) como ponto pesquisável."""
        vector = self.encoder.encode(text).tolist()
        point_id = str(uuid.uuid5(uuid.NAMESPACE_DNS, f"proj_{project_id}_vid_{video_id}_annot_{start_time}"))
        self.client.upsert(
            collection_name=self.collection_name,
            points=[PointStruct(
                id=point_id,
                vector=vector,
                payload={
                    "project_id": project_id,
                    "video_id": video_id,
                    "media_type": "broll",
                    "start_time": start_time,
                    "end_time": end_time,
                    "text": text,
                    "tags": []
                }
            )]
        )

    @staticmethod
    def _extrair_paragrafos_com_offsets(content: str) -> list:
        """Divide `content` por '\\n\\n' preservando (para_idx, texto_stripped, char_start, char_end).

        A numeração `para_idx` (0, 1, 2...) é idêntica à enumeração de
        `[p.strip() for p in content.split('\\n\\n') if p.strip()]`, e para todo
        parágrafo garante `content[char_start:char_end] == texto_stripped`.
        """
        blocos = []
        pos = 0
        n_content = len(content)
        para_idx = 0
        while pos <= n_content:
            sep_idx = content.find("\n\n", pos)
            raw_end = n_content if sep_idx == -1 else sep_idx
            raw_block = content[pos:raw_end]
            stripped = raw_block.strip()
            if stripped:
                lead_ws = len(raw_block) - len(raw_block.lstrip())
                para_char_start = pos + lead_ws
                para_char_end = para_char_start + len(stripped)
                blocos.append((para_idx, stripped, para_char_start, para_char_end))
                para_idx += 1
            if sep_idx == -1:
                break
            pos = sep_idx + 2
        return blocos

    @staticmethod
    def _localizar_parte_no_paragrafo(paragrafo: str, parte: str, cursor: int) -> tuple:
        """Localiza `(rel_start, rel_end)` de `parte` dentro de `paragrafo` a partir de `cursor`."""
        rel_start = paragrafo.find(parte, cursor)
        if rel_start != -1:
            return rel_start, rel_start + len(parte)
        tokens = parte.split()
        if tokens:
            pattern = r"\s+".join(re.escape(tok) for tok in tokens)
            m = re.search(pattern, paragrafo[cursor:])
            if m:
                return cursor + m.start(), cursor + m.end()
        rel_start = min(cursor, len(paragrafo))
        rel_end = min(rel_start + len(parte), len(paragrafo))
        return rel_start, rel_end

    def index_production_doc(self, project_id: int, doc_id: int, filename: str, content: str) -> int:
        """Indexa um documento de contexto em parágrafos no Qdrant local.

        O parágrafo que passa do limite de tokens do modelo vira várias partes, cada
        uma com seu vetor e offsets exatos (`para_idx`, `part_idx`, `char_start`, `char_end`);
        as partes de indexações anteriores que sobraram são apagadas.
        """
        content = content or ""
        blocos = self._extrair_paragrafos_com_offsets(content)
        prefixo = f"Documento '{filename}' | Parágrafo: "
        contar = contador_de_tokens(self.encoder)

        def cabe(texto: str) -> bool:
            return contar(prefixo + texto) <= self.encoder.max_seq_length

        # A primeira parte mantém o ID que o parágrafo inteiro tinha.
        partes = []
        for idx, paragrafo, para_char_start, _para_char_end in blocos:
            if len(paragrafo) < 10:
                continue
            cursor = 0
            for n, parte in enumerate(fatiar_texto(paragrafo, cabe)):
                rel_start, rel_end = self._localizar_parte_no_paragrafo(paragrafo, parte, cursor)
                char_start = para_char_start + rel_start
                char_end = para_char_start + rel_end
                cursor = rel_end
                chave = f"proj_{project_id}_doc_{doc_id}_para_{idx}" + (f"_{n}" if n else "")
                partes.append((chave, parte, idx, n, char_start, char_end))

        vetores = self.encoder.encode([prefixo + p[1] for p in partes], show_progress_bar=False) if partes else []

        points = []
        for (chave, text, para_idx, part_idx, char_start, char_end), vetor in zip(partes, vetores):
            points.append(PointStruct(
                id=str(uuid.uuid5(uuid.NAMESPACE_DNS, chave)),
                vector=vetor.tolist(),
                payload={
                    "project_id": project_id,
                    "doc_id": doc_id,
                    "media_type": "doc",
                    "filename": filename,
                    "text": text,
                    "para_idx": para_idx,
                    "part_idx": part_idx,
                    "char_start": char_start,
                    "char_end": char_end,
                }
            ))
            
        if points:
            self.client.upsert(
                collection_name=self.collection_name,
                points=points
            )
            # Só depois de gravar: apaga o que sobrou da indexação anterior.
            self.client.delete(
                collection_name=self.collection_name,
                points_selector=Filter(
                    must=[
                        FieldCondition(key="project_id", match=MatchValue(value=project_id)),
                        FieldCondition(key="doc_id", match=MatchValue(value=doc_id)),
                        FieldCondition(key="media_type", match=MatchValue(value="doc")),
                    ],
                    must_not=[HasIdCondition(has_id=[p.id for p in points])],
                ),
            )
            print(f"[QDRANT] {len(points)} trechos indexados para o documento ID {doc_id} no projeto {project_id}")
        return len(points)

    def delete_production_doc_vectors(self, project_id: int, doc_id: int):
        """Remove todos os vetores indexados de um documento de produção."""
        try:
            self.client.delete(
                collection_name=self.collection_name,
                points_selector=Filter(
                    must=[
                        FieldCondition(key="project_id", match=MatchValue(value=project_id)),
                        FieldCondition(key="doc_id", match=MatchValue(value=doc_id)),
                        FieldCondition(key="media_type", match=MatchValue(value="doc"))
                    ]
                )
            )
            print(f"[QDRANT] Vetores do documento ID {doc_id} removidos com sucesso.")
        except Exception as e:
            print(f"[QDRANT] Erro ao remover vetores do documento ID {doc_id}: {e}")

