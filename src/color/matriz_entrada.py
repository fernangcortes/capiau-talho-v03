"""Matriz de ENTRADA de video sem etiqueta (Frente G1b, Estagio 4A).

Problema: o `format=rgba` do grafo (grafo_video.cadeia_clipe) converte YUV->RGB
com a matriz que o QUADRO declara. Sem etiqueta -- as 259 MTS da camcorder e 3
mp4 do acervo (deteccao.py) -- o swscale cai na BT.601, mas esses arquivos sao
HD e os dados sao Rec.709. Com o export etiquetado bt709 (G1a), essa leitura
errada deixaria de se cancelar na saida e ficaria visivel.

Regra (G_cor.md D2, confirmada no G0 em 28/11/2026: o Chromium 156 do app
decodifica o HD sem etiqueta exatamente como o etiquetado bt709 -- erro <= 1
nivel no centro das barras, contra 33 niveis se fosse 601): fonte de video sem
`color_space` e com altura > 576 (ou largura >= 1280) e lida como Rec.709.
SD sem etiqueta segue o padrao do swscale (601). O range NAO e tocado:
yuvj* continua full, como o ffmpeg ja faz (deteccao.resolver_range).

A decisao sai do ARQUIVO que vai de fato no -i (original ou proxy), sondado
uma vez por (caminho, tamanho, mtime): a coluna do banco descreve o original e
o rascunho toca o proxy, que pode ter outra etiqueta. Override humano por
midia (`color_profile_origem='humano'`) chega com G2b, quando o grafo passa a
receber a midia resolvida.
"""
from __future__ import annotations

import json
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, Optional

ALTURA_MAX_SD = 576
LARGURA_MIN_HD = 1280

# `scale` explicito, NAO `setparams`: a negociacao de formato empurra o rgba do
# `format=rgba` da cadeia para tras pelos filtros de passagem (setpts, tpad...)
# e o conversor automatico nasce colado na entrada, ANTES de um setparams --
# o quadro ainda sem tag e convertido com a 601 [medido 28/11/2026, ffmpeg 8.1:
# barra verde 27,255,9 com setparams; 12,220,2 com este scale]. Aqui e o proprio
# scale quem converte (in_color_matrix); se a cadeia ficar em YUV, o
# out_color_matrix identico so carimba bt709 sem mexer nos dados.
FILTRO_ASSUMIR_BT709 = "scale=in_color_matrix=bt709:out_color_matrix=bt709"


@lru_cache(maxsize=512)
def _sondar_cache(caminho: str, _tamanho: int, _mtime_ns: int) -> Dict[str, Any]:
    proc = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=codec_name,width,height,pix_fmt,color_space,color_primaries,color_transfer,color_range",
         "-of", "json", caminho],
        capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60,
    )
    if proc.returncode != 0:
        return {}
    streams = (json.loads(proc.stdout or "{}").get("streams") or [])
    return dict(streams[0]) if streams else {}


def sondar_cor(caminho: str | Path) -> Dict[str, Any]:
    """Tags de cor + dimensoes do 1o stream de video ({} se nao der para ler)."""
    p = Path(caminho)
    try:
        st = p.stat()
    except OSError:
        return {}
    return _sondar_cache(str(p), int(st.st_size), int(st.st_mtime_ns))


def _declarado(valor: Optional[str]) -> bool:
    v = (valor or "").strip().lower()
    return bool(v) and v not in ("unknown", "unspecified", "reserved")


def assumir_bt709(meta: Dict[str, Any]) -> bool:
    """True quando a fonte nao declara matriz e tem tamanho de HD."""
    if not meta or _declarado(meta.get("color_space")):
        return False
    try:
        w, h = int(meta.get("width") or 0), int(meta.get("height") or 0)
    except (TypeError, ValueError):
        return False
    return h > ALTURA_MAX_SD or w >= LARGURA_MIN_HD
