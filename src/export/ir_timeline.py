"""Contrato da IR do importador de timeline: o que cada leitor de formato produz.

Os leitores (`otio_import`, `fcpxml_import` e os próximos) devolvem a mesma IR:

    {"name", "fps", "width", "height",
     "tracks":   [{"id", "name", "kind": "video"|"audio"|"text", "order"}],
     "clips":    [clipe de mídia | titulo(...)],
     "markers":  [marcador(...)],                       # opcional
     "warnings": [str], "contagem": {chave: int}}

Tempos em segundos, contados do início da timeline (`timeline_start`, `tempo_s`) ou do
primeiro quadro do arquivo de mídia (`in`, `out`). Marcador, título e volume saem SEMPRE
das funções abaixo: é o que mantém os formatos iguais entre os leitores.
"""
import uuid
from typing import Any, Dict, Iterable, List, Optional, Tuple

# Maior nível linear do volume de clipe que o editor e o render aceitam: +15 dB (1.0 = 0 dB).
# Único lugar no lado Python (o render importa daqui); o par em JS está em audioCadeia.js.
NIVEL_MAXIMO_CLIPE = 5.6234

COR_MARCADOR = "#06b6d4"  # a de `addMarker` em timelineState.js

# Os padrões de `insertTextClip` em timelineState.js.
ESTILO_TITULO: Dict[str, Any] = {
    "textCategory": "lower_third", "fontFamily": "Outfit", "fontSize": 36, "fontWeight": "700",
    "fontStyle": "normal", "color": "#ffffff", "backgroundColor": "transparent", "boxPadding": 8,
    "boxBorderRadius": 4, "alignment": "center", "posX": 0, "posY": 36, "scale": 1.0, "rotation": 0,
    "opacity": 1.0, "tracking": 0, "lineHeight": 1.2,
}


def efeito_de_volume(db: float) -> Tuple[Optional[Dict[str, Any]], bool]:
    """(efeito `volume` ou None se não muda nada, se o ganho passou do máximo do editor)."""
    nivel = 10 ** (float(db) / 20.0)
    limitado = nivel > NIVEL_MAXIMO_CLIPE + 1e-9
    nivel = min(nivel, NIVEL_MAXIMO_CLIPE)
    if abs(nivel - 1.0) < 1e-6:
        return None, limitado
    return {"type": "volume", "level": round(nivel, 4), "disabled": False}, limitado


def marcador(tempo_s: float, rotulo: str = "", comentario: str = "", cor: str = COR_MARCADOR,
             tarefa: bool = False, concluida: bool = False) -> Dict[str, Any]:
    """Marcador ou guia da timeline. `tarefa` é o marcador de checklist (`kind: "todo"`)."""
    return {"tempo_s": round(max(0.0, float(tempo_s)), 6), "label": str(rotulo or "").strip(),
            "comment": str(comentario or "").strip(), "color": cor or COR_MARCADOR,
            "kind": "todo" if tarefa else "standard", "completed": bool(concluida)}


def marcadores_do_editor(marcadores: Iterable[Dict[str, Any]], fps: float) -> List[Dict[str, Any]]:
    """Marcadores da IR no formato do editor (o de `addMarker`), gravado em `ui_state_json.markers`."""
    saida = []
    for m in sorted(marcadores, key=lambda m: m["tempo_s"]):
        saida.append({
            "id": f"marker_imp_{uuid.uuid4().hex[:10]}", "frame": int(round(m["tempo_s"] * fps)),
            "label": m["label"] or f"Marcador {len(saida) + 1}", "color": m["color"], "comment": m["comment"],
            "clipId": None, "offsetFrame": None, "kind": m["kind"], "completed": m["completed"],
        })
    return saida


def titulo(texto: str, track: str, timeline_start: float, duracao_s: float,
           subtexto: str = "", **estilo: Any) -> Dict[str, Any]:
    """Clipe de texto do editor. `estilo` aceita só as chaves de ESTILO_TITULO."""
    desconhecidas = set(estilo) - set(ESTILO_TITULO)
    if desconhecidas:
        raise ValueError(f"Estilo de título desconhecido: {', '.join(sorted(desconhecidas))}")
    return {
        "type": "text", "text": str(texto), "subtext": str(subtexto or ""), **ESTILO_TITULO, **estilo,
        "keyframes": {}, "media_path": "", "media_name": "", "source_name": "", "still": False, "effects": [],
        "in": 0.0, "out": round(float(duracao_s), 6), "track": track,
        "timeline_start": round(float(timeline_start), 6),
    }
