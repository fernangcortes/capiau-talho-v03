"""Agrupamento de rajadas de fotos (E2.B4).

Fotógrafo de set dispara em rajada: 20 quadros quase idênticos do mesmo instante.
Analisar cada um pela API de visão é desperdício — a descrição sai igual.

Aqui as fotos vizinhas (mesma pasta, mesma janela de tempo) são comparadas por
embedding CLIP local; acima do limiar entram no mesmo grupo. A visão roda só na
foto líder e as demais herdam descrição/categoria/título. Todas continuam na
biblioteca e indexadas — o que cai é a conta de API, não o acervo.
"""
import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.media import MediaRepository
from src.search.semantic import SemanticSearch
from src.services.settings_service import SettingsService


# Pisos de semelhança para foto SEM data, medidos em 26/12/2026 nas 1.424 fotos do MONSTRO.
# Com número vizinho, 0,91: em 312 pares julgados às cegas, a descrição da líder não serve em
# ~2% das fotos que herdam, e de 0,90 a 0,91 o que é ruim ou duvidoso salta de 3% para 30%.
# Sem numeração, 0,95: em 0,93 já mistura ângulos diferentes.
# dHash e ORB+RANSAC foram medidos e saíram: não distinguem o que a hora separa.
LIMIAR_SEM_DATA = 0.91
LIMIAR_SEM_DATA_NEM_NUMERO = 0.95
_SALTO_MAXIMO = 2  # tolera uma foto apagada no meio da sequência
_NUMERO_NO_FIM = re.compile(r"^(.*?)(\d+)$")


@dataclass
class BurstGroup:
    """Uma rajada: a foto líder (analisada pela API) e as que herdam dela."""
    leader: Dict[str, Any]
    members: List[Dict[str, Any]] = field(default_factory=list)

    @property
    def size(self) -> int:
        return 1 + len(self.members)


def photo_image_path(photo_id: int, filepath: Path) -> Path:
    """Proxy WebP quando existir (mais leve para o CLIP), senão o original."""
    proxy = CONFIG.PROXIES_DIR / "photos" / f"proxy_photo_{photo_id}.webp"
    return proxy if proxy.exists() else filepath


def _cosine(a: np.ndarray, b: np.ndarray) -> float:
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    return float(np.dot(a, b) / denom) if denom else 0.0


def ordenar_sem_data(photos: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """Põe as fotos sem data na ordem do número do arquivo e marca `sequencia` em cada uma.

    `sequencia` é (prefixo, número, tamanho do contador), ou None quando o nome não faz parte
    de uma numeração (nenhum vizinho com o mesmo prefixo na pasta). Só o contador de câmera,
    de 4 dígitos ou mais, volta ao começo; "foto 9" e "foto 1" não são vizinhas.
    """
    series: Dict[Any, List[Dict[str, Any]]] = {}
    soltas = []
    for p in sorted(photos, key=lambda x: (x["parent_dir"], x["filepath"].name)):
        achado = _NUMERO_NO_FIM.match(p["filepath"].stem)
        p["sequencia"] = None
        if achado:
            p["sequencia"] = (achado[1], int(achado[2]), 10 ** len(achado[2]) if len(achado[2]) >= 4 else 0)
            series.setdefault((p["parent_dir"], achado[1]), []).append(p)
        else:
            soltas.append(p)

    ordenadas = []
    for serie in series.values():
        serie.sort(key=lambda x: (x["sequencia"][1], x["filepath"].name))
        deu_a_volta = _numero_vizinho(serie[-1], serie[0])
        if not deu_a_volta and not any(map(_numero_vizinho, serie, serie[1:])):
            for x in serie:
                x["sequencia"] = None
            soltas += serie
            continue
        if deu_a_volta:  # 9999 -> 0001: a série começa depois do maior vazio
            saltos = [b["sequencia"][1] - a["sequencia"][1] for a, b in zip(serie, serie[1:])]
            corte = saltos.index(max(saltos)) + 1
            serie = serie[corte:] + serie[:corte]
        ordenadas += serie
    return ordenadas + sorted(soltas, key=lambda x: (x["parent_dir"], x["filepath"].name))


def _numero_vizinho(anterior: Dict[str, Any], p: Dict[str, Any]) -> bool:
    a, b = anterior.get("sequencia"), p.get("sequencia")
    if anterior is p or not a or not b or a[0] != b[0]:
        return False
    salto, contador = b[1] - a[1], max(a[2], b[2])
    return 0 <= (salto % contador if contador else salto) <= _SALTO_MAXIMO


def group_photo_bursts(project_id: int, photos: List[Dict[str, Any]]) -> List[BurstGroup]:
    """Agrupa fotos em rajadas por similaridade CLIP.

    `photos`: dicts com `id`, `filepath` (Path), `mtime` (hora da foto em segundos, ou
    None se não se sabe) e `parent_dir` (str), na ordem em que devem ser encadeadas
    (mesma pasta, por tempo). Com a janela de tempo ligada, a foto sem hora só se junta a
    outra sem hora, da mesma pasta, e com mais exigência (`sequencia` vem de `ordenar_sem_data`):
      - nome numerado: número vizinho do da última do grupo e semelhança >= LIMIAR_SEM_DATA;
      - nome sem numeração: a líder mais parecida da pasta, >= LIMIAR_SEM_DATA_NEM_NUMERO.
    Na dúvida, fica sozinha.

    Cada foto é comparada com a líder do grupo corrente — não com a anterior — para
    que uma deriva lenta (a câmera passeando pela sala) não arraste o grupo inteiro
    para longe do que a descrição da líder afirma.

    Retorna 1 grupo por foto (todos com `members` vazio) se o CLIP estiver desligado
    ou indisponível: o chamador segue analisando tudo, como antes.
    """
    if not photos:
        return []

    S = SettingsService.get_settings(project_id)
    if not S.get("burst.enabled") or not S.get("clip.enabled"):
        return [BurstGroup(leader=p) for p in photos]

    # Sem default aqui: o default é o do settings_registry (fonte da verdade).
    # ResolvedSettings.get() é de 1 argumento — passar default levanta TypeError.
    threshold = float(S.get("burst.similarity_threshold"))
    window = float(S.get("burst.time_window_s"))
    max_size = int(S.get("burst.max_group_size"))

    try:
        from src.search.image_semantic import ImageSearch
        engine = ImageSearch.get_instance()
    except Exception as e:
        print(f"[Burst] CLIP indisponível ({e}); cada foto será analisada individualmente.")
        return [BurstGroup(leader=p) for p in photos]

    groups: List[BurstGroup] = []
    current: Optional[BurstGroup] = None
    leader_vec: Optional[np.ndarray] = None
    soltos: Dict[str, Any] = {}  # pasta -> (grupos, vetores das líderes) das sem data nem número

    for p in photos:
        vec = engine.embed_image_file(photo_image_path(p["id"], p["filepath"]))
        p["clip_vector"] = vec

        if vec is None:  # foto ilegível: fica sozinha e a API decide o que fazer
            groups.append(BurstGroup(leader=p))
            current, leader_vec = None, None
            continue

        sem_data = window > 0 and p["mtime"] is None
        if sem_data and not p.get("sequencia"):
            if p["parent_dir"] not in soltos:
                soltos[p["parent_dir"]] = ([], np.empty((len(photos), vec.size), dtype=np.float32))
            da_pasta, lideres = soltos[p["parent_dir"]]
            unitario = vec / (np.linalg.norm(vec) or 1.0)
            notas = lideres[:len(da_pasta)] @ unitario
            notas[[g.size >= max_size for g in da_pasta]] = -1.0
            k = int(notas.argmax()) if da_pasta else -1
            if da_pasta and notas[k] >= max(threshold, LIMIAR_SEM_DATA_NEM_NUMERO):
                da_pasta[k].members.append(p)
            else:
                lideres[len(da_pasta)] = unitario
                da_pasta.append(BurstGroup(leader=p))
                groups.append(da_pasta[-1])
            current, leader_vec = None, None
            continue

        joined = False
        if current is not None and leader_vec is not None and current.size < max_size:
            same_dir = p["parent_dir"] == current.leader["parent_dir"]
            hora, hora_lider, minimo = p["mtime"], current.leader["mtime"], threshold
            if sem_data:
                ultima = current.members[-1] if current.members else current.leader
                perto = hora_lider is None and _numero_vizinho(ultima, p)
                minimo = max(threshold, LIMIAR_SEM_DATA)
            else:
                perto = window <= 0 or (hora_lider is not None and abs(hora - hora_lider) <= window)
            if same_dir and perto and _cosine(vec, leader_vec) >= minimo:
                current.members.append(p)
                joined = True

        if not joined:
            current = BurstGroup(leader=p)
            leader_vec = vec
            groups.append(current)

    bursts = [g for g in groups if g.size > 1]
    if bursts:
        saved = sum(len(g.members) for g in bursts)
        print(
            f"[Burst] {len(photos)} fotos -> {len(groups)} chamadas de visão "
            f"({len(bursts)} rajadas, {saved} análises economizadas)."
        )
    return groups


def replicate_to_members(project_id: int, group: BurstGroup) -> int:
    """Copia a análise da líder para as fotos da rajada e as indexa. Retorna quantas herdaram."""
    if not group.members:
        return 0

    with get_db() as conn:
        leader = MediaRepository.get_photo(conn, group.leader["id"])
        if not leader or leader.get("status") != "analyzed":
            print(f"[Burst] Líder {group.leader['id']} não foi analisada; rajada mantida sem réplica.")
            return 0

        conn.execute(
            "UPDATE photo SET burst_group_id = ? WHERE id = ?",
            (leader["id"], leader["id"]),
        )

        try:
            tags = json.loads(leader["tags"]) if leader.get("tags") else []
        except Exception:
            tags = []

        base_desc = leader.get("description") or "Foto analisada."
        como = "" if leader.get("recorded_at") else ", agrupada pela semelhança, sem data"
        replicated = 0

        for idx, member in enumerate(group.members, start=2):
            # O sufixo é honesto sobre a origem: quem lê a descrição sabe que ela
            # descreve a rajada, não este quadro em particular.
            desc = f"{base_desc} (Quadro {idx} de {group.size} da mesma sequência{como})"
            try:
                MediaRepository.update_photo_analysis(conn, member["id"], desc, tags)
                conn.execute(
                    """UPDATE photo SET raw_description = ?, category = ?, category_confidence = ?,
                                        title = ?, burst_group_id = ?
                       WHERE id = ?""",
                    (
                        leader.get("raw_description"), leader.get("category"),
                        leader.get("category_confidence"), leader.get("title"),
                        leader["id"], member["id"],
                    ),
                )
                SemanticSearch.get_instance().index_photo_description(project_id, member["id"], desc, tags)

                if SettingsService.get_settings(project_id).get("clip.enabled"):
                    try:
                        from src.search.image_semantic import ImageSearch
                        ImageSearch.get_instance().index_photo(
                            project_id, member["id"],
                            photo_image_path(member["id"], member["filepath"]),
                            vector=member.get("clip_vector"),  # já calculado no agrupamento
                            category=leader.get("category"),
                        )
                    except Exception as clip_err:
                        print(f"[Burst] Falha ao indexar CLIP da foto {member['id']}: {clip_err}")
                replicated += 1
            except Exception as e:
                print(f"[Burst] Falha ao replicar metadados para a foto {member['id']}: {e}")

        conn.commit()
    return replicated
