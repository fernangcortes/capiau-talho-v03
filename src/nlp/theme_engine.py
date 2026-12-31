"""Motor de Agrupamento Temático v2: clustering híbrido por embeddings + nomeação por LLM.

Diferenças em relação ao clustering legado (uma única chamada de LLM com texto truncado):
1. Agrupa por EMBEDDINGS locais (MiniLM, já usado na busca) — sem limite de 30k caracteres.
2. Inclui TODAS as mídias: falas de entrevista, falas de b-roll, frames de b-roll (descrições
   enriquecidas) e fotos. Imagem, entrevista e fala de b-roll são agrupadas em separado, cada
   uma com suas vagas.
3. O LLM apenas NOMEIA os clusters (barato), reutilizando títulos de temas existentes.
4. Persiste temas por SEGMENTO (theme_segment: vídeo + intervalo de tempo exato), não por vídeo inteiro.
5. Guarda o centroide de cada tema para atribuição incremental de mídias novas sem re-clusterizar.
"""
import json
import time
import requests
import numpy as np
from typing import List, Dict, Any, Optional, Tuple

from src.config import CONFIG
from src.core.exceptions import ThemeNamingError
from src.db.connection import get_db
from src.db.repositories import theme_links
from src.nlp.prompt_templates import get_theme_naming_prompt
from src.nlp.json_parser import extract_json_from_markdown
from src.search.fatiador_falas import fatiar_falas
from src.search.fatiador_textos import contador_de_tokens
from src.services.settings_service import SettingsService

# Similaridade mínima para: fundir cluster em tema existente / atribuição incremental
THEME_MATCH_THRESHOLD = 0.60
# Distância máxima (1 - similaridade cosseno) para juntar itens no mesmo cluster
CLUSTER_DISTANCE_THRESHOLD = 0.45
MIN_ITEM_CHARS = 40   # ignora textos muito curtos (ruído)
MAX_CLUSTERS = 40     # vagas por rodada para grupos de imagem (mantém os maiores)
NAMING_BATCH_SIZE = 18  # clusters por chamada de LLM na nomeação (projetos grandes)
NAMING_SAMPLE_SIZE = 8  # amostra espalhada enviada ao LLM por grupo
NAMING_ATTEMPTS = 3     # rodadas de nomeação; da segunda em diante, só os grupos sem nome
NAMING_RETRY_WAIT_S = 3  # pausa antes de cada nova rodada (limite por minuto, queda curta)
# Títulos que indicam que o grupo não possui assunto em comum
_NO_THEME_TITLES = frozenset({
    "sem assunto em comum",
    "sem tema",
    "sem assunto",
    "sem tema em comum",
    "nenhum tema",
    "nenhum assunto em comum",
})
# Merge de temas: similaridade mínima entre TÍTULOS (embeddings) para fundir
TITLE_MERGE_THRESHOLD = 0.82
# Merge de temas: similaridade mínima entre CENTROIDES de conteúdo para fundir
CENTROID_MERGE_THRESHOLD = 0.90

# Modalidade canônica e rótulo de origem exibido no prompt de nomeação
_KIND_TO_MODALITY = {
    "broll": "visual",
    "photo": "visual",
    "dialogue": "interview",
    "broll_dialogue": "set_speech",
}
_MODALITY_LABELS = {
    "visual": "imagens/fotos",
    "interview": "falas de entrevista",
    "set_speech": "falas curtas de set",
}


def _cluster_modality(items: List[Dict[str, Any]]) -> Optional[str]:
    """Determina a modalidade predominante de um grupo ('visual', 'interview', 'set_speech')."""
    counts: Dict[str, int] = {}
    for it in items:
        mod = _KIND_TO_MODALITY.get(it.get("kind"))
        if mod:
            counts[mod] = counts.get(mod, 0) + 1
    if not counts:
        return None
    return max(counts, key=counts.get)


# ── Coleta de itens ──────────────────────────────────────────────────────────

def _dividir_falas_longas(blocos: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Troca cada bloco de fala que não cabe no modelo de embeddings pelos seus pedaços.

    O modelo ignora o que passa do limite de tokens: sem isto, o tema de um bloco de
    40 minutos era decidido pelo primeiro minuto. O bloco que cabe segue inteiro.
    Cada bloco traz em "palavras" as linhas de `transcript` que o formam.
    """
    # Um token cobre ao menos um caractere: com até 100 o bloco cabe com folga, e não é
    # preciso consultar o tokenizer.
    if all(len(b["text"]) <= 100 for b in blocos):
        return [{k: v for k, v in b.items() if k != "palavras"} for b in blocos]

    from src.search.semantic import SemanticSearch
    encoder = SemanticSearch.get_instance().encoder
    contar, limite = contador_de_tokens(encoder), encoder.max_seq_length

    saida = []
    for bloco in blocos:
        palavras = bloco.pop("palavras")
        if contar(bloco["text"]) <= limite:
            saida.append(bloco)
        else:
            saida += [{**bloco, **p} for p in fatiar_falas(palavras, contar, limite)]
    return saida


def _collect_project_items(
    project_id: int,
    video_id: Optional[int] = None,
    photo_id: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """Reúne os itens de conteúdo do projeto: blocos de fala (entrevista e b-roll), frames de b-roll e fotos.

    Com ``video_id`` (ou ``photo_id``) coleta só os itens dessa mídia, com o mesmo
    resultado de coletar o projeto inteiro e filtrar depois. A diferença é o custo:
    a coleta do projeto consulta o Qdrant uma vez por vídeo de b-roll (cada consulta
    com filtro varre a coleção inteira no Qdrant embutido), ~250 s no Making of
    Monstro, enquanto a coleta de uma mídia faz no máximo uma consulta.
    """
    items: List[Dict[str, Any]] = []
    S = SettingsService.get_settings(project_id)
    MIN_ITEM_CHARS = S.get("themes.min_item_chars")
    frame_interval = S.get("vision.frame_interval")

    # Uma foto não tem fala nem frames de b-roll; um vídeo não tem itens de foto.
    want_dialogue_broll = photo_id is None
    want_photos = video_id is None
    video_filter = " AND v.id = ?" if video_id is not None else ""
    video_params: tuple = (video_id,) if video_id is not None else ()

    broll_ids: List[int] = []
    with get_db() as conn:
        cursor = conn.cursor()

        # 1. Blocos de diálogo de entrevistas e de b-rolls (agrupados por falante contínuo;
        #    o bloco que não cabe no modelo entra em pedaços)
        rows = []
        if want_dialogue_broll:
            cursor.execute(f"""
                SELECT t.video_id, t.word, t.start_time, t.end_time, t.speaker_id, v.video_type
                FROM transcript t
                JOIN video v ON t.video_id = v.id
                WHERE v.project_id = ? AND v.video_type IN ('interview', 'broll'){video_filter}
                ORDER BY t.video_id, t.start_time
            """, (project_id, *video_params))
            rows = cursor.fetchall()

        blocos: List[Dict[str, Any]] = []
        for r in rows:
            current = blocos[-1] if blocos else None
            if current is None or current["speaker_id"] != r["speaker_id"] or current["video_id"] != r["video_id"]:
                blocos.append({
                    "kind": "dialogue" if r["video_type"] == "interview" else "broll_dialogue",
                    "video_id": r["video_id"],
                    "photo_id": None,
                    "speaker_id": r["speaker_id"],
                    "start_time": r["start_time"],
                    "end_time": r["end_time"],
                    "text": r["word"],
                    "palavras": [dict(r)],
                })
            else:
                current["end_time"] = r["end_time"]
                word = r["word"]
                current["text"] += word if word in [".", ",", "!", "?", ";", ":"] else " " + word
                current["palavras"].append(dict(r))
        items += [b for b in _dividir_falas_longas(blocos) if len(b["text"]) >= MIN_ITEM_CHARS]

        # 2. Fotos de set analisadas (descrição enriquecida se disponível)
        photo_rows = []
        if want_photos:
            photo_filter = " AND id = ?" if photo_id is not None else ""
            photo_params: tuple = (photo_id,) if photo_id is not None else ()
            cursor.execute(f"""
                SELECT id, description FROM photo
                WHERE project_id = ? AND description IS NOT NULL AND description != ''{photo_filter}
            """, (project_id, *photo_params))
            photo_rows = cursor.fetchall()
        for r in photo_rows:
            if len(r["description"]) >= MIN_ITEM_CHARS:
                items.append({
                    "kind": "photo",
                    "video_id": None,
                    "photo_id": r["id"],
                    "speaker_id": None,
                    "start_time": None,
                    "end_time": None,
                    "text": r["description"]
                })

        # 3. Frames de b-roll indexados no Qdrant (texto já enriquecido com nomes)
        if want_dialogue_broll:
            cursor.execute(
                f"SELECT v.id FROM video v WHERE v.project_id = ? AND v.video_type = 'broll'{video_filter}",
                (project_id, *video_params),
            )
            broll_ids = [r["id"] for r in cursor.fetchall()]

    if not broll_ids:
        return items

    try:
        from src.search.semantic import SemanticSearch
        search_engine = SemanticSearch.get_instance()
        for vid in broll_ids:
            for frame in search_engine.get_video_vision_frames(project_id, vid):
                text = frame.get("description", "")
                if len(text) >= MIN_ITEM_CHARS:
                    items.append({
                        "kind": "broll",
                        "video_id": vid,
                        "photo_id": None,
                        "speaker_id": None,
                        "start_time": frame.get("timestamp", 0.0),
                        "end_time": frame.get("timestamp", 0.0) + CONFIG.FRAME_INTERVAL,
                        "text": text
                    })
    except Exception as e:
        print(f"[THEME] Falha ao coletar frames de b-roll: {e}")

    return items


# ── Embeddings e clustering ──────────────────────────────────────────────────

def _embed_texts(texts: List[str]) -> np.ndarray:
    """Embeda os textos com o mesmo modelo local da busca (normalizado L2)."""
    from src.search.semantic import SemanticSearch
    encoder = SemanticSearch.get_instance().encoder
    vectors = encoder.encode(texts, show_progress_bar=False)
    vectors = np.asarray(vectors, dtype=np.float32)
    norms = np.linalg.norm(vectors, axis=1, keepdims=True)
    norms[norms == 0] = 1.0
    return vectors / norms


def _cluster_embeddings(vectors: np.ndarray, distance: float) -> np.ndarray:
    """Clustering aglomerativo por cosseno; fallback para DBSCAN NumPy local.

    ``distance`` é a distância máxima (1 - similaridade) dentro de um grupo.
    """
    n = vectors.shape[0]
    if n < 2:
        return np.zeros(n, dtype=int)
    try:
        from sklearn.cluster import AgglomerativeClustering
        clustering = AgglomerativeClustering(
            n_clusters=None,
            distance_threshold=distance,
            metric="cosine",
            linkage="average"
        )
        return clustering.fit_predict(vectors)
    except Exception as e:
        print(f"[THEME] sklearn indisponível ({e}), usando DBSCAN NumPy local.")
        from src.vision.face_engine import dbscan_numpy
        distances = 1.0 - (vectors @ vectors.T)
        return dbscan_numpy(distances, eps=distance, min_samples=2)


# Origens agrupadas em separado: (tipos de item, vagas, distância). Juntas, as entrevistas
# perdiam todas as vagas para os quadros e fotos, que são muito mais numerosos; e a conversa
# de set dos b-rolls tomava as vagas das entrevistas.
THEME_SOURCES = (
    (("broll", "photo"), "themes.max_clusters", "themes.cluster_distance"),
    (("dialogue",), "themes.max_clusters_interview", "themes.cluster_distance_interview"),
    (("broll_dialogue",), "themes.max_clusters_broll_speech", "themes.cluster_distance"),
)


def _group_by_source(items: List[Dict[str, Any]], vectors: np.ndarray, project_id: Optional[int] = None) -> Dict[int, List[int]]:
    """Agrupa cada origem à parte e mantém os maiores grupos dentro das vagas dela.

    Grupos de 1 item ficam de fora: seguem "sem tema" até a próxima rodada.
    Retorna {id do grupo: índices em ``items``}.
    """
    S = SettingsService.get_settings(project_id)
    clusters: Dict[int, List[int]] = {}
    for kinds, slots_key, distance_key in THEME_SOURCES:
        slots = S.get(slots_key)
        idxs = [i for i, it in enumerate(items) if it["kind"] in kinds]
        if slots <= 0 or len(idxs) < 2:
            continue
        groups: Dict[int, List[int]] = {}
        for i, label in zip(idxs, _cluster_embeddings(vectors[idxs], S.get(distance_key))):
            if label >= 0:  # < 0 é ruído
                groups.setdefault(int(label), []).append(i)
        kept = sorted((g for g in groups.values() if len(g) >= 2), key=len, reverse=True)
        if len(kept) > slots:
            print(f"[THEME] {' e '.join(kinds)}: {len(kept)} grupos, limitado aos {slots} maiores.")
        for g in kept[:slots]:
            clusters[len(clusters)] = g
    return clusters


# ── Nomeação por LLM ─────────────────────────────────────────────────────────

def _openrouter_error(status: int, body: Any) -> str:
    """Motivo da recusa da OpenRouter, em linguagem de usuário."""
    erro = body.get("error") if isinstance(body, dict) else None
    detalhe = str((erro.get("message") if isinstance(erro, dict) else erro) or "").strip()[:200]
    if status == 200 and isinstance(erro, dict) and isinstance(erro.get("code"), int):
        status = erro["code"]
    if "limit exceeded" in detalhe.lower() and status in (402, 403):
        return f"a chave da OpenRouter atingiu o limite de gasto ({detalhe})"
    motivo = {
        401: "a OpenRouter recusou a chave",
        402: "a conta da OpenRouter está sem crédito",
        429: "a OpenRouter recusou por excesso de pedidos",
    }.get(status, "a OpenRouter respondeu com erro")
    return f"{motivo} (HTTP {status}{': ' + detalhe if detalhe else ''})"


def _cosine_sim(a: np.ndarray, b: np.ndarray) -> float:
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom == 0.0:
        return 0.0
    return float(np.dot(a, b) / denom)


def _even_indices(total: int, count: int) -> List[int]:
    if count <= 0 or total <= 0:
        return []
    if count >= total:
        return list(range(total))
    if count == 1:
        return [total // 2]
    return [round(i * (total - 1) / (count - 1)) for i in range(count)]


def _sample_cluster_items(cluster_items: List[Dict[str, Any]], max_samples: int = NAMING_SAMPLE_SIZE) -> List[Dict[str, Any]]:
    """Seleciona amostra espalhada pelas mídias e pela posição dentro de cada mídia."""
    if len(cluster_items) <= max_samples:
        return list(cluster_items)

    by_media: Dict[Tuple[Any, Any], List[Dict[str, Any]]] = {}
    for it in cluster_items:
        key = (it.get("video_id"), it.get("photo_id"))
        by_media.setdefault(key, []).append(it)

    media_lists = list(by_media.values())
    if len(media_lists) >= max_samples:
        return [media_lists[idx][len(media_lists[idx]) // 2] for idx in _even_indices(len(media_lists), max_samples)]

    quotas = [0] * len(media_lists)
    remaining = max_samples
    while remaining > 0:
        progressed = False
        for idx, lst in enumerate(media_lists):
            if quotas[idx] < len(lst):
                quotas[idx] += 1
                remaining -= 1
                progressed = True
                if remaining == 0:
                    break
        if not progressed:
            break

    sampled: List[Dict[str, Any]] = []
    for lst, q in zip(media_lists, quotas):
        for pos in _even_indices(len(lst), q):
            sampled.append(lst[pos])
    return sampled


def _is_no_theme_response(entry: Dict[str, Any]) -> bool:
    """Identifica resposta explícita de grupo sem assunto em comum (sem confundir falha/vazio)."""
    if entry.get("sem_tema") is True or entry.get("no_theme") is True or entry.get("sem_assunto") is True:
        return True
    norm = _normalize_title(str(entry.get("title") or ""))
    return norm in _NO_THEME_TITLES


def _name_clusters_llm(clusters: Dict[int, List[Dict[str, Any]]], existing_titles: List[str], project_id: Optional[int] = None) -> Dict[int, Dict[str, Any]]:
    """Nomeia TODOS os clusters ou lança ThemeNamingError com o motivo.

    Os que ficarem sem nome são pedidos de novo, sozinhos, até NAMING_ATTEMPTS rodadas.
    """
    names: Dict[int, Dict[str, Any]] = {}
    motivo = ""
    for tentativa in range(NAMING_ATTEMPTS):
        faltam = {cid: itens for cid, itens in clusters.items() if cid not in names}
        if not faltam:
            break
        if tentativa:
            print(f"[THEME] {len(faltam)} grupos sem nome. Nova tentativa ({tentativa + 1}/{NAMING_ATTEMPTS})...")
            time.sleep(NAMING_RETRY_WAIT_S)
        titulos = list(existing_titles) + [n["title"] for n in names.values() if not n.get("sem_tema") and n.get("title")]
        novos, motivo = _request_cluster_names(faltam, titulos, project_id)
        names.update(novos)

    faltam_n = len(clusters) - len(names)
    if faltam_n:
        raise ThemeNamingError(f"{motivo or 'a IA não devolveu nome para todos os grupos'}. "
                               f"{faltam_n} de {len(clusters)} grupos ficaram sem nome.")
    return names


def _request_cluster_names(clusters: Dict[int, List[Dict[str, Any]]], existing_titles: List[str], project_id: Optional[int] = None) -> Tuple[Dict[int, Dict[str, Any]], str]:
    """Uma rodada de nomeação: (nomes obtidos, motivo da última falha ou "").

    Em lotes de NAMING_BATCH_SIZE para escalar a projetos com muitos clusters
    sem estourar o contexto do modelo.
    """
    S = SettingsService.get_settings(project_id)
    api_key = S.api_key("openrouter")
    if not api_key or api_key == "your_openrouter_api_key_here":
        raise ThemeNamingError("a chave da OpenRouter não está configurada.")

    NAMING_BATCH_SIZE = S.get("themes.naming_batch_size")
    cluster_ids = list(clusters.keys())
    result: Dict[int, Dict[str, Any]] = {}
    motivo = ""

    for batch_start in range(0, len(cluster_ids), NAMING_BATCH_SIZE):
        batch_ids = cluster_ids[batch_start:batch_start + NAMING_BATCH_SIZE]
        blocks = []
        for cid in batch_ids:
            cluster_items = clusters[cid]
            samples = [it["text"][:280] for it in _sample_cluster_items(cluster_items)]
            sample_lines = "\n".join([f'  - "{s}"' for s in samples])
            mod = _cluster_modality(cluster_items)
            origem_txt = f" | {_MODALITY_LABELS[mod]}" if mod in _MODALITY_LABELS else ""
            blocks.append(f"[Grupo {cid} | {len(cluster_items)} trechos{origem_txt}]:\n{sample_lines}")

        prompt = get_theme_naming_prompt("\n\n".join(blocks), existing_titles, project_id=project_id)

        try:
            response = requests.post(
                "https://openrouter.ai/api/v1/chat/completions",
                headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"},
                json={
                    "model": S.get("llm.text_model"),
                    "messages": [{"role": "user", "content": prompt}],
                    "temperature": S.get("themes.naming_temperature")
                },
                timeout=S.get("themes.naming_timeout")
            )
            try:
                res_json = response.json()
            except ValueError:
                res_json = {}
            # A OpenRouter também devolve erro do provedor com status 200 e "error" no corpo
            if response.status_code != 200 or (isinstance(res_json, dict) and res_json.get("error")):
                motivo = _openrouter_error(response.status_code, res_json)
                print(f"[THEME] Falha LLM na nomeação no lote {batch_start}: {motivo}")
                continue
            msg = res_json.get("choices", [{}])[0].get("message", {})
            raw_content = msg.get("content")
            if not isinstance(raw_content, str) or not raw_content.strip():
                motivo = "a IA devolveu uma resposta vazia"
                print(f"[THEME] Falha LLM na nomeação no lote {batch_start}: {motivo}")
                continue
            content = raw_content.strip()
            data = extract_json_from_markdown(content)
            for c in data.get("clusters", []):
                try:
                    cid = int(c["cluster_id"])
                    if cid not in batch_ids:
                        continue
                    description = str(c.get("description") or "").strip()
                    if _is_no_theme_response(c):
                        result[cid] = {"title": "", "description": description, "sem_tema": True}
                        continue
                    title = str(c.get("title") or "").strip()
                    # Sem título (e sem flag explícita de sem_tema): continua sem nome
                    if title:
                        result[cid] = {"title": title, "description": description, "sem_tema": False}
                except Exception:
                    continue
            # Títulos recém-criados também valem como "existentes" para os próximos lotes
            existing_titles = list(existing_titles) + [
                v["title"] for v in result.values() if not v.get("sem_tema") and v.get("title")
            ]
        except requests.Timeout:
            motivo = "a OpenRouter demorou demais para responder"
            print(f"[THEME] Falha LLM na nomeação no lote {batch_start}: {motivo}")
        except requests.RequestException as e:
            motivo = "não foi possível conectar à OpenRouter"
            print(f"[THEME] Falha LLM na nomeação no lote {batch_start}: {motivo} ({e})")
        except Exception as e:
            motivo = "a IA devolveu uma resposta que não pôde ser lida"
            print(f"[THEME] Erro crítico na nomeação por LLM (lote {batch_start}): {e}")

    return result, motivo


# ── Persistência ─────────────────────────────────────────────────────────────

def _load_existing_themes(conn) -> List[Dict[str, Any]]:
    cursor = conn.cursor()
    cursor.execute("SELECT id, project_id, title, description, embedding, pinned FROM theme")
    themes = []
    for r in cursor.fetchall():
        d = dict(r)
        try:
            d["centroid"] = np.array(json.loads(d["embedding"]), dtype=np.float32) if d["embedding"] else None
        except Exception:
            d["centroid"] = None
        themes.append(d)
    return themes


def _unique_theme_title(cursor, project_id: int, title: str) -> str:
    """Garante título único no projeto sem misturar grupos com conteúdos incompatíveis."""
    base = (title or "").strip()
    candidate = base
    suffix = 2
    while True:
        cursor.execute(
            "SELECT 1 FROM theme WHERE project_id = ? AND LOWER(TRIM(title)) = LOWER(TRIM(?)) LIMIT 1",
            (project_id, candidate),
        )
        if cursor.fetchone() is None:
            return candidate
        candidate = f"{base} ({suffix})"
        suffix += 1


def _match_existing_theme(
    centroid: np.ndarray,
    title: str,
    existing: List[Dict[str, Any]],
    project_id: int,
    modality: Optional[str] = None,
) -> Optional[int]:
    """Retorna o ID de um tema existente equivalente respeitando modalidade e conteúdo.

    Mesmo título normalizado:
    - mesma modalidade: exige similaridade >= max(themes.match_threshold - 0.05, 0.50);
    - cruzamento interview <-> visual: aceito quando o LLM escolhe o mesmo título;
    - demais casos (ex.: set_speech contra visual/interview, ou sem modalidade):
      exige similaridade >= themes.match_threshold.

    Títulos diferentes:
    - nunca casa entre modalidades conhecidas diferentes;
    - exige similaridade >= themes.centroid_merge_threshold (default 0.90).
    """
    S = SettingsService.get_settings(project_id)
    THEME_MATCH_THRESHOLD = S.get("themes.match_threshold")
    CENTROID_MERGE_THRESHOLD = S.get("themes.centroid_merge_threshold")
    same_mod_threshold = round(max(THEME_MATCH_THRESHOLD - 0.05, 0.50), 4)
    norm_title = _normalize_title(title)

    if norm_title:
        best_a1: Tuple[float, Optional[int]] = (-1.0, None)
        best_a3: Tuple[float, Optional[int]] = (-1.0, None)
        best_a2: Tuple[float, Optional[int]] = (-1.0, None)

        for t in existing:
            if t["project_id"] != project_id or t["centroid"] is None:
                continue
            if _normalize_title(t["title"]) != norm_title:
                continue
            t_mods = t.get("modalities") or set()
            t_modal_centroids = t.get("modal_centroids") or {}

            if modality and modality in t_mods:
                ref_vec = t_modal_centroids.get(modality, t["centroid"])
                sim = _cosine_sim(ref_vec, centroid)
                if sim >= same_mod_threshold and sim > best_a1[0]:
                    best_a1 = (sim, t["id"])
            elif modality and t_mods and (
                (modality == "interview" and "visual" in t_mods)
                or (modality == "visual" and "interview" in t_mods)
            ):
                sim = _cosine_sim(t["centroid"], centroid)
                if sim > best_a2[0]:
                    best_a2 = (sim, t["id"])
            else:
                sim = _cosine_sim(t["centroid"], centroid)
                if sim >= THEME_MATCH_THRESHOLD and sim > best_a3[0]:
                    best_a3 = (sim, t["id"])

        for _, tid in (best_a1, best_a3, best_a2):
            if tid is not None:
                return tid

    best_id, best_sim = None, -1.0
    for t in existing:
        if t["project_id"] != project_id or t["centroid"] is None:
            continue
        t_mods = t.get("modalities") or set()
        if modality and t_mods and modality not in t_mods:
            continue
        t_modal_centroids = t.get("modal_centroids") or {}
        ref_vec = t_modal_centroids.get(modality, t["centroid"]) if modality else t["centroid"]
        sim = _cosine_sim(ref_vec, centroid)
        if sim > best_sim:
            best_sim, best_id = sim, t["id"]
    if best_id is not None and best_sim >= CENTROID_MERGE_THRESHOLD:
        return best_id
    return None


def run_theme_clustering_v2(project_id: int) -> Dict[str, Any]:
    """Pipeline completo: coleta → embeddings → clusters → nomeação → theme + theme_segment."""
    print(f"\n[THEME] Iniciando clustering temático v2 (embeddings) para projeto {project_id}...")

    items = _collect_project_items(project_id)
    if len(items) < 2:
        print("[THEME] Conteúdo insuficiente para clusterizar.")
        return {"themes": [], "segments": 0}

    print(f"[THEME] {len(items)} itens coletados (falas, b-rolls, fotos). Gerando embeddings locais...")
    vectors = _embed_texts([it["text"] for it in items])
    clusters = _group_by_source(items, vectors, project_id=project_id)
    if not clusters:
        print("[THEME] Nenhum cluster relevante encontrado.")
        return {"themes": [], "segments": 0}

    print(f"[THEME] {len(clusters)} clusters formados. Nomeando via LLM...")

    with get_db() as conn:
        existing = _load_existing_themes(conn)
    existing_titles = [t["title"] for t in existing if t["project_id"] == project_id]

    cluster_samples = {cid: [items[i] for i in idxs] for cid, idxs in clusters.items()}
    # Lança ThemeNamingError se faltar nome: nada abaixo (que apaga e regrava) chega a rodar
    names = _name_clusters_llm(cluster_samples, existing_titles, project_id=project_id)

    created_themes = []
    total_segments = 0
    skipped_no_theme = 0

    with get_db() as conn:
        cursor = conn.cursor()

        # A rodada refaz o mapa AUTOMÁTICO (evita segmentos órfãos de rodadas anteriores
        # apontando itens que agora pertencem a outro tema), mas não toca no que a pessoa
        # arrumou: vínculos 'manual' ficam e o que ela tirou de um tema não volta a ele.
        exclusoes = theme_links.carregar_exclusoes(conn, project_id)
        manuais = theme_links.carregar_vinculos_manuais(conn, project_id)

        # Modalidades existentes antes de limpar os segmentos automáticos: temas fixados
        # preservam suas modalidades atuais; temas não fixados preservam só as dos manuais.
        pinned_ids = {t["id"] for t in existing if t["project_id"] == project_id and t.get("pinned")}
        existing_modalities: Dict[int, set] = {}
        for mr in cursor.execute("""
            SELECT ts.theme_id, ts.origem, v.video_type, ts.speaker_id
            FROM theme_segment ts
            LEFT JOIN video v ON v.id = ts.video_id
            WHERE ts.project_id = ?
        """, (project_id,)).fetchall():
            tid_m = mr["theme_id"]
            if mr["origem"] != "manual" and tid_m not in pinned_ids:
                continue
            vtype = mr["video_type"]
            if vtype == "interview" and mr["speaker_id"] is not None:
                m_name = "interview"
            elif vtype == "broll" and mr["speaker_id"] is not None:
                m_name = "set_speech"
            else:
                m_name = "visual"
            existing_modalities.setdefault(tid_m, set()).add(m_name)

        cursor.execute("DELETE FROM theme_segment WHERE project_id = ? AND origem = 'auto'", (project_id,))

        # Temas puramente automáticos acabaram de ficar sem nenhum segmento: o centroide
        # antigo deles pertence só aos trechos apagados (e pode estar contaminado por uma
        # rodada anterior). Eles viram "cascas vazias" reutilizáveis só por título no
        # primeiro cluster — que grava um centroide limpo e os promove para active_existing.
        # Temas fixados, com vínculos manuais ou com exclusões preservam o centroide atual.
        active_existing: List[Dict[str, Any]] = []
        empty_shells: Dict[str, Dict[str, Any]] = {}
        for t in sorted((x for x in existing if x["project_id"] == project_id), key=lambda x: x["id"]):
            has_user_state = bool(t.get("pinned")) or bool(manuais.get(t["id"])) or bool(exclusoes.get(t["id"]))
            if has_user_state:
                t["modalities"] = set(existing_modalities.get(t["id"], set()))
                t["modal_centroids"] = {}
                if len(t["modalities"]) == 1 and t["centroid"] is not None:
                    only_mod = next(iter(t["modalities"]))
                    t["modal_centroids"][only_mod] = t["centroid"]
                active_existing.append(t)
            else:
                t["modalities"] = set()
                t["modal_centroids"] = {}
                norm_key = _normalize_title(t["title"])
                if norm_key and norm_key not in empty_shells:
                    empty_shells[norm_key] = t

        active_by_id: Dict[int, Dict[str, Any]] = {t["id"]: t for t in active_existing}
        theme_vec_sum: Dict[int, np.ndarray] = {}
        theme_vec_count: Dict[int, int] = {}
        modal_vec_sum: Dict[Tuple[int, str], np.ndarray] = {}
        modal_vec_count: Dict[Tuple[int, str], int] = {}
        for t in active_existing:
            if not t.get("pinned") and t["centroid"] is not None:
                m_count = len(manuais.get(t["id"], ()))
                if m_count > 0:
                    c_norm = t["centroid"] / (np.linalg.norm(t["centroid"]) or 1.0)
                    theme_vec_sum[t["id"]] = c_norm * m_count
                    theme_vec_count[t["id"]] = m_count
                    if len(t["modalities"]) == 1:
                        only_mod = next(iter(t["modalities"]))
                        modal_vec_sum[(t["id"], only_mod)] = c_norm * m_count
                        modal_vec_count[(t["id"], only_mod)] = m_count

        def _registrar_vetores_no_tema(tid: int, idxs_cluster: List[int], modality: Optional[str]) -> np.ndarray:
            cluster_sum = vectors[idxs_cluster].sum(axis=0)
            if tid in theme_vec_sum:
                theme_vec_sum[tid] = theme_vec_sum[tid] + cluster_sum
            else:
                theme_vec_sum[tid] = cluster_sum.copy()
            theme_vec_count[tid] = theme_vec_count.get(tid, 0) + len(idxs_cluster)
            novo_c = theme_vec_sum[tid] / max(theme_vec_count[tid], 1)
            novo_c = novo_c / (np.linalg.norm(novo_c) or 1.0)
            active_by_id[tid]["centroid"] = novo_c

            if modality:
                active_by_id[tid].setdefault("modalities", set()).add(modality)
                m_key = (tid, modality)
                if m_key in modal_vec_sum:
                    modal_vec_sum[m_key] = modal_vec_sum[m_key] + cluster_sum
                else:
                    modal_vec_sum[m_key] = cluster_sum.copy()
                modal_vec_count[m_key] = modal_vec_count.get(m_key, 0) + len(idxs_cluster)
                novo_mc = modal_vec_sum[m_key] / max(modal_vec_count[m_key], 1)
                novo_mc = novo_mc / (np.linalg.norm(novo_mc) or 1.0)
                active_by_id[tid].setdefault("modal_centroids", {})[modality] = novo_mc
            return novo_c

        for cid, idxs in clusters.items():
            name_entry = names[cid]
            if name_entry.get("sem_tema"):
                skipped_no_theme += 1
                print(f"[THEME] Cluster {cid} ({len(idxs)} trechos) deixado sem tema (sem assunto em comum).")
                continue

            centroid = vectors[idxs].mean(axis=0)
            norm = np.linalg.norm(centroid) or 1.0
            centroid = centroid / norm
            cluster_mod = _cluster_modality([items[i] for i in idxs])

            title = name_entry["title"]
            description = name_entry.get("description", "")

            theme_id = _match_existing_theme(centroid, title, active_existing, project_id, modality=cluster_mod)
            norm_title = _normalize_title(title)
            if theme_id is None and norm_title in empty_shells:
                # Reaproveita o ID/título da casca puramente automática com centroide limpo
                shell = empty_shells.pop(norm_title)
                theme_id = shell["id"]
                title = shell["title"]
                active_existing.append(shell)
                active_by_id[theme_id] = shell
                novo_c = _registrar_vetores_no_tema(theme_id, idxs, cluster_mod)
                cursor.execute(
                    "UPDATE theme SET embedding = ?, description = CASE WHEN ? != '' THEN ? ELSE description END WHERE id = ?",
                    (json.dumps(novo_c.tolist()), description, description, theme_id),
                )
                print(f"[THEME] Tema reaproveitado com centroide limpo: \"{title}\" (ID {theme_id}, {len(idxs)} segmentos)")
            elif theme_id is None:
                title = _unique_theme_title(cursor, project_id, title)
                try:
                    cursor.execute(
                        "INSERT INTO theme (project_id, title, description, embedding) VALUES (?, ?, ?, ?)",
                        (project_id, title, description, json.dumps(centroid.tolist()))
                    )
                    theme_id = cursor.lastrowid
                except Exception:
                    # Título colide com tema de outro projeto (UNIQUE global legado): sufixa
                    title = _unique_theme_title(cursor, project_id, f"{title} ({project_id})")
                    cursor.execute(
                        "INSERT INTO theme (project_id, title, description, embedding) VALUES (?, ?, ?, ?)",
                        (project_id, title, description, json.dumps(centroid.tolist()))
                    )
                    theme_id = cursor.lastrowid
                novo_tema = {
                    "id": theme_id,
                    "project_id": project_id,
                    "title": title,
                    "description": description,
                    "centroid": centroid,
                    "pinned": 0,
                    "modalities": {cluster_mod} if cluster_mod else set(),
                    "modal_centroids": {cluster_mod: centroid} if cluster_mod else {},
                }
                active_existing.append(novo_tema)
                active_by_id[theme_id] = novo_tema
                cluster_sum = vectors[idxs].sum(axis=0).copy()
                theme_vec_sum[theme_id] = cluster_sum
                theme_vec_count[theme_id] = len(idxs)
                if cluster_mod:
                    modal_vec_sum[(theme_id, cluster_mod)] = cluster_sum.copy()
                    modal_vec_count[(theme_id, cluster_mod)] = len(idxs)
                print(f"[THEME] Tema catalogado: \"{title}\" (ID {theme_id}, {len(idxs)} segmentos)")
            else:
                # Atualiza centroide (média ponderada exata) e descrição do tema reaproveitado (se não fixado)
                cursor.execute("SELECT pinned FROM theme WHERE id = ?", (theme_id,))
                prow = cursor.fetchone()
                if prow and not prow["pinned"]:
                    novo_c = _registrar_vetores_no_tema(theme_id, idxs, cluster_mod)
                    cursor.execute(
                        "UPDATE theme SET embedding = ?, description = CASE WHEN description IS NULL OR description = '' THEN ? ELSE description END WHERE id = ?",
                        (json.dumps(novo_c.tolist()), description, theme_id)
                    )
                print(f"[THEME] Cluster {cid} fundido ao tema existente ID {theme_id} ({len(idxs)} segmentos)")

            gravados = 0
            for i in idxs:
                it = items[i]
                intervalo = (it["video_id"], it["photo_id"], it["start_time"], it["end_time"])
                if theme_links.item_ja_decidido(exclusoes.get(theme_id, ()), *intervalo):
                    continue  # a pessoa tirou este trecho deste tema
                if theme_links.item_ja_decidido(manuais.get(theme_id, ()), *intervalo):
                    continue  # já está neste tema, à mão
                cursor.execute("""
                    INSERT INTO theme_segment (theme_id, project_id, video_id, photo_id, start_time, end_time, speaker_id, text_excerpt, relevance)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    theme_id, project_id, it["video_id"], it["photo_id"],
                    it["start_time"], it["end_time"], it["speaker_id"],
                    it["text"][:300], 1.0
                ))
                total_segments += 1
                gravados += 1

                # Mantém o grafo relacional legado consistente
                if it["video_id"]:
                    from src.db.repositories.narrative import NarrativeRepository
                    NarrativeRepository.add_relation(
                        conn, project_id, "video", str(it["video_id"]),
                        "belongs_to_theme", "theme", str(theme_id)
                    )

            created_themes.append({"id": theme_id, "title": title, "description": description, "segments": gravados})

        conn.commit()

    # Pós-processamento: funde temas redundantes e remove temas órfãos
    merged = merge_similar_themes(project_id)
    removed = cleanup_empty_themes(project_id)

    print(f"[THEME] Clustering v2 concluído: {len(created_themes)} temas, {total_segments} segmentos, "
          f"{skipped_no_theme} sem tema, {merged} fusões, {removed} temas órfãos removidos.")
    return {
        "themes": created_themes,
        "segments": total_segments,
        "sem_tema": skipped_no_theme,
        "merged": merged,
        "removed": removed,
    }


# ── Fusão e limpeza de temas ─────────────────────────────────────────────────

def _normalize_title(title: str) -> str:
    """Normaliza título para comparação: minúsculas, sem acentos e sem pontuação."""
    import unicodedata
    import re
    t = unicodedata.normalize("NFKD", (title or "").lower())
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    t = re.sub(r"[^a-z0-9 ]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()


def merge_similar_themes(project_id: int) -> int:
    """Funde temas redundantes do projeto (ex: 'Dinâmica da Equipe e Ambiente de
    Trabalho' vs '... e Ambiente de Gravação').

    Critérios de fusão (union-find):
    - (título normalizado idêntico OU similaridade entre TÍTULOS >= TITLE_MERGE_THRESHOLD)
      E similaridade entre CENTROIDES de conteúdo >= THEME_MATCH_THRESHOLD; OU
    - similaridade entre CENTROIDES de conteúdo >= CENTROID_MERGE_THRESHOLD.

    O tema canônico de cada grupo é o fixado (pinned) ou o com mais segmentos.
    Segmentos, relações e vínculos de transcrição são reapontados; duplicatas apagadas.
    Retorna o número de temas absorvidos.
    """
    S = SettingsService.get_settings(project_id)
    THEME_MATCH_THRESHOLD = S.get("themes.match_threshold")
    TITLE_MERGE_THRESHOLD = S.get("themes.title_merge_threshold")
    CENTROID_MERGE_THRESHOLD = S.get("themes.centroid_merge_threshold")
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT t.id, t.title, t.description, t.embedding, t.pinned,
                   (SELECT COUNT(*) FROM theme_segment s WHERE s.theme_id = t.id) as seg_count,
                   (SELECT COUNT(*) FROM theme_segment_exclusao e WHERE e.theme_id = t.id) as excl_count
            FROM theme t WHERE t.project_id = ?
        """, (project_id,))
        # Cascas puramente automáticas sem segmentos e sem exclusões não devem ser
        # absorvidas (nem poluir o centroide de temas reais) antes de cleanup_empty_themes.
        themes = [dict(r) for r in cursor.fetchall() if r["pinned"] or r["seg_count"] > 0 or r["excl_count"] > 0]

    if len(themes) < 2:
        return 0

    for t in themes:
        try:
            t["centroid"] = np.array(json.loads(t["embedding"]), dtype=np.float32) if t["embedding"] else None
        except Exception:
            t["centroid"] = None
        t["norm_title"] = _normalize_title(t["title"])

    # Embeddings dos títulos (modelo local)
    title_vectors = _embed_texts([t["title"] for t in themes])

    n = len(themes)
    parent = list(range(n))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(i, j):
        ri, rj = find(i), find(j)
        if ri != rj:
            parent[rj] = ri

    for i in range(n):
        for j in range(i + 1, n):
            # Dois temas fixados pelo usuário nunca se fundem entre si
            if themes[i]["pinned"] and themes[j]["pinned"]:
                continue

            same_norm = themes[i]["norm_title"] and themes[i]["norm_title"] == themes[j]["norm_title"]
            title_sim = float(np.dot(title_vectors[i], title_vectors[j]))

            has_both_centroids = themes[i]["centroid"] is not None and themes[j]["centroid"] is not None
            centroid_sim = _cosine_sim(themes[i]["centroid"], themes[j]["centroid"]) if has_both_centroids else -1.0

            title_match = bool(same_norm or title_sim >= TITLE_MERGE_THRESHOLD)
            same_norm_thr = round(max(THEME_MATCH_THRESHOLD - 0.05, 0.50), 4) if same_norm else THEME_MATCH_THRESHOLD
            content_match = has_both_centroids and centroid_sim >= same_norm_thr
            if (title_match and content_match) or (has_both_centroids and centroid_sim >= CENTROID_MERGE_THRESHOLD):
                union(i, j)

    # Agrupa por raiz
    groups: Dict[int, List[int]] = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)

    merged_count = 0
    with get_db() as conn:
        cursor = conn.cursor()
        for _, members in groups.items():
            if len(members) < 2:
                continue

            # Canônico: pinned > mais segmentos > menor id
            members_sorted = sorted(
                members,
                key=lambda i: (-int(themes[i]["pinned"] or 0), -themes[i]["seg_count"], themes[i]["id"])
            )
            canon = themes[members_sorted[0]]
            # Um tema fixado nunca é absorvido (dois fixados podem cair no mesmo grupo por um
            # terceiro tema parecido com os dois: nenhum dos dois some)
            dups = [themes[i] for i in members_sorted[1:] if not themes[i]["pinned"]]
            if not dups:
                continue

            weighted = [
                (m["centroid"], max(int(m["seg_count"] or 0), 1))
                for m in [canon] + dups
                if m["centroid"] is not None
            ]

            for dup in dups:
                # Vínculos (com a origem), exclusões, transcrições e relações vão juntos
                theme_links.absorver_tema(conn, project_id, canon["id"], dup["id"])
                merged_count += 1
                print(f"[THEME] Fusão: \"{dup['title']}\" -> \"{canon['title']}\"")

            # Atualiza centroide do canônico (média ponderada pelo nº de segmentos)
            if weighted and not canon["pinned"]:
                total_w = sum(w for _, w in weighted)
                merged_centroid = sum(c * w for c, w in weighted) / total_w
                norm = np.linalg.norm(merged_centroid) or 1.0
                merged_centroid = merged_centroid / norm
                cursor.execute("UPDATE theme SET embedding = ? WHERE id = ?",
                               (json.dumps(merged_centroid.tolist()), canon["id"]))
        conn.commit()

    if merged_count:
        print(f"[THEME] {merged_count} temas redundantes fundidos.")
    return merged_count


def cleanup_empty_themes(project_id: int) -> int:
    """Remove temas sem nenhum segmento (e não fixados) — restos de rodadas legadas."""
    with get_db() as conn:
        cursor = conn.cursor()
        cursor.execute("""
            SELECT t.id, t.title FROM theme t
            WHERE t.project_id = ? AND IFNULL(t.pinned, 0) = 0
              AND NOT EXISTS (SELECT 1 FROM theme_segment s WHERE s.theme_id = t.id)
        """, (project_id,))
        orphans = [dict(r) for r in cursor.fetchall()]
        for o in orphans:
            cursor.execute("DELETE FROM theme WHERE id = ?", (o["id"],))
            print(f"[THEME] Tema órfão removido: \"{o['title']}\"")
        conn.commit()
    return len(orphans)


# ── Atribuição incremental ───────────────────────────────────────────────────

def assign_media_to_themes(project_id: int, video_id: Optional[int] = None, photo_id: Optional[int] = None) -> int:
    """Atribui mídia recém-analisada aos temas existentes por similaridade de centroide.

    Evita re-clusterizar o projeto inteiro a cada ingestão. Retorna segmentos criados.
    """
    S = SettingsService.get_settings(project_id)
    THEME_MATCH_THRESHOLD = S.get("themes.match_threshold")
    with get_db() as conn:
        themes = [t for t in _load_existing_themes(conn) if t["project_id"] == project_id and t["centroid"] is not None]
    if not themes:
        return 0

    # Coleta apenas os itens da mídia alvo (direto na fonte, sem varrer o projeto)
    if video_id is not None:
        items = _collect_project_items(project_id, video_id=video_id)
    elif photo_id is not None:
        items = _collect_project_items(project_id, photo_id=photo_id)
    else:
        return 0
    if not items:
        return 0

    vectors = _embed_texts([it["text"] for it in items])
    centroids = np.stack([t["centroid"] for t in themes])
    c_norms = np.linalg.norm(centroids, axis=1, keepdims=True)
    c_norms[c_norms == 0] = 1.0
    centroids = centroids / c_norms

    sims = vectors @ centroids.T  # [n_items, n_themes]

    created = 0
    with get_db() as conn:
        cursor = conn.cursor()
        exclusoes = theme_links.carregar_exclusoes(conn, project_id)
        for i, it in enumerate(items):
            best_idx = int(np.argmax(sims[i]))
            best_sim = float(sims[i][best_idx])
            if best_sim < THEME_MATCH_THRESHOLD:
                continue
            theme_id = themes[best_idx]["id"]
            # O que a pessoa tirou deste tema não volta a ele
            if theme_links.item_ja_decidido(exclusoes.get(theme_id, ()), it["video_id"], it["photo_id"],
                                            it["start_time"], it["end_time"]):
                continue

            # Não duplica segmento já registrado
            cursor.execute("""
                SELECT id FROM theme_segment
                WHERE theme_id = ? AND IFNULL(video_id, -1) = IFNULL(?, -1)
                  AND IFNULL(photo_id, -1) = IFNULL(?, -1)
                  AND IFNULL(start_time, -1.0) = IFNULL(?, -1.0)
            """, (theme_id, it["video_id"], it["photo_id"], it["start_time"]))
            if cursor.fetchone():
                continue

            cursor.execute("""
                INSERT INTO theme_segment (theme_id, project_id, video_id, photo_id, start_time, end_time, speaker_id, text_excerpt, relevance)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, (
                theme_id, project_id, it["video_id"], it["photo_id"],
                it["start_time"], it["end_time"], it["speaker_id"],
                it["text"][:300], best_sim
            ))
            created += 1
        conn.commit()

    if created:
        print(f"[THEME] Atribuição incremental: {created} novos segmentos vinculados a temas existentes.")
    return created
