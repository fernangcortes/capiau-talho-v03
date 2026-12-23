"""Resumo de uma sequência para as telas de abrir e importar timeline.

Função pura sobre o formato v2 (tracks + clips): duração, clipes sem mídia e uma
miniatura das pistas leve o bastante para ir na listagem do projeto inteiro.
"""
from typing import Any, Dict, List

# A miniatura usa milésimos da duração; blocos mais próximos que isto se fundem
# (na tela ela tem cerca de 120 px, então a diferença não apareceria).
ESCALA = 1000
_FUSAO = 6
_MAX_PISTAS = 6


def _numero(valor: Any, padrao: float = 0.0) -> float:
    try:
        n = float(valor)
    except (TypeError, ValueError):
        return padrao
    return n if n == n and n not in (float("inf"), float("-inf")) else padrao


def duracao_na_timeline(clipe: Dict[str, Any]) -> float:
    """Tempo que o clipe ocupa na timeline ((out - in) / velocidade)."""
    trecho = max(0.0, _numero(clipe.get("out")) - _numero(clipe.get("in")))
    velocidade = _numero(clipe.get("speed"), 1.0)
    return trecho / velocidade if velocidade > 0 else trecho


def _estado(clipe: Dict[str, Any]) -> str:
    if clipe.get("offline"):
        return "offline"
    if clipe.get("conferir"):
        return "conferir"
    return "texto" if clipe.get("type") == "text" else "ok"


def resumir_sequencia(sequencia: Dict[str, Any]) -> Dict[str, Any]:
    """Devolve `duracao_s`, `offline_count` e `miniatura` (pistas de cima para baixo)."""
    clipes = [c for c in (sequencia.get("clips") or []) if isinstance(c, dict)]
    pistas = [t for t in (sequencia.get("tracks") or []) if isinstance(t, dict)]

    por_pista: Dict[str, List[tuple]] = {}
    fim_total = 0.0
    for c in clipes:
        inicio = max(0.0, _numero(c.get("timeline_start")))
        fim = inicio + duracao_na_timeline(c)
        fim_total = max(fim_total, fim)
        por_pista.setdefault(str(c.get("track") or "V1"), []).append((inicio, fim, _estado(c)))

    miniatura: List[Dict[str, Any]] = []
    for pista in sorted(pistas, key=lambda t: _numero(t.get("order"))):
        blocos_s = por_pista.get(str(pista.get("id")))
        if not blocos_s or fim_total <= 0 or pista.get("kind") == "ai":
            continue
        blocos: List[list] = []
        for inicio, fim, estado in sorted(blocos_s):
            a = int(round(inicio / fim_total * ESCALA))
            b = max(a + 1, int(round(fim / fim_total * ESCALA)))
            # Funde só o que ficaria ilegível: vizinho do mesmo tipo e bloco minúsculo
            if blocos and blocos[-1][2] == estado and a - blocos[-1][1] < _FUSAO and (
                b - a < _FUSAO or blocos[-1][1] - blocos[-1][0] < _FUSAO
            ):
                blocos[-1][1] = max(blocos[-1][1], b)
            else:
                blocos.append([a, b, estado])
        miniatura.append({"id": pista.get("id"), "kind": pista.get("kind") or "video", "blocos": blocos})

    return {
        "duracao_s": round(fim_total, 3),
        "offline_count": sum(1 for c in clipes if c.get("offline")),
        "miniatura": miniatura[:_MAX_PISTAS],
    }
