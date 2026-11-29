"""Etiqueta de cor do PROXY (Frente G1b, Estagio 4A).

O proxy e uma copia YUV->YUV do original (scale+pad, sem conversao de matriz):
os DADOS do proxy estao na convencao do original. Sem etiqueta, quem toca o
proxy -- o navegador no preview, o render de rascunho -- adivinha a matriz.
O Chromium 156 adivinha 709 para HD (G0), o que hoje acerta as MTS por sorte.

Este modulo decide a etiqueta VERDADEIRA de um proxy e a grava no fluxo H.264
por filtro de bitstream (`h264_metadata`/`hevc_metadata`), sem recodificar:

    matriz/primarias/transferencia <- ORIGINAL (tag; sem tag, regra por altura
                                       do ORIGINAL: > 576 ou largura >= 1280 = 709)
    range                          <- o proprio PROXY (yuvj* = pc; resto = tv)

A altura e a do original, nunca a do proxy: um proxy 720p de um original SD
601 continua com dados 601. Nunca sobrescreve o que o proxy ja declara (se a
declaracao diverge do alvo, a decisao e "conflito" e nada e escrito) e nao toca
HDR/HLG/log -- isso e transformacao, nao etiqueta (G2c).

Por que BSF e nao `setparams` no grafo: no ffmpeg 8.1 o setparams entra na
negociacao de espaco de cor e pode fazer o scale anterior CONVERTER dados que
deveriam so ser rotulados. O BSF reescreve o VUI do SPS e mais nada.
"""
from __future__ import annotations

import json
import os
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional

from . import deteccao, matriz_entrada

# Familias suportadas: rotulo ffprobe -> codigo H.273 (ITU-T) usado pelo BSF.
_MATRIZ = {"bt709": 1, "smpte170m": 6, "bt470bg": 5}
_PRIMARIAS = {"bt709": 1, "bt470bg": 5, "smpte170m": 6}
_TRANSFERENCIA = {"bt709": 1, "smpte170m": 6, "bt470bg": 6}   # 601 usa a curva de 709 (6)
_FAMILIA_PADRAO = {
    "bt709": ("bt709", "bt709"),
    "smpte170m": ("smpte170m", "smpte170m"),
    "bt470bg": ("bt470bg", "smpte170m"),
}
_TRANSFER_HDR_OU_LOG = ("smpte2084", "arib-std-b67", "log100", "log316", "linear")
_BSF_POR_CODEC = {"h264": "h264_metadata", "hevc": "hevc_metadata"}

_CHAVES = ("color_space", "color_primaries", "color_transfer", "color_range")


def _v(meta: Dict[str, Any], chave: str) -> str:
    v = str(meta.get(chave) or "").strip().lower()
    return "" if v in ("unknown", "unspecified", "reserved") else v


@dataclass
class Decisao:
    """`acao`: 'etiquetar' | 'ja_etiquetado' | 'conflito' | 'pular'."""
    acao: str
    motivo: str
    alvo: Dict[str, str] = field(default_factory=dict)
    origem: str = ""          # 'tag' (do original) | 'heuristica' (altura do original)

    def args_bsf(self, codec: Optional[str]) -> List[str]:
        if self.acao != "etiquetar":
            return []
        bsf = _BSF_POR_CODEC.get(str(codec or "").lower())
        if not bsf:
            return []
        a = self.alvo
        opts = (f"colour_primaries={_PRIMARIAS[a['color_primaries']]}"
                f":transfer_characteristics={_TRANSFERENCIA[a['color_transfer']]}"
                f":matrix_coefficients={_MATRIZ[a['color_space']]}"
                f":video_full_range_flag={1 if a['color_range'] == 'pc' else 0}")
        return ["-bsf:v", f"{bsf}={opts}"]


def _dims(meta: Dict[str, Any]) -> tuple:
    try:
        w, h = int(meta.get("width") or 0), int(meta.get("height") or 0)
    except (TypeError, ValueError):
        w = h = 0
    if (not w or not h) and meta.get("resolution"):
        try:
            w, h = (int(x) for x in str(meta["resolution"]).lower().split("x"))
        except ValueError:
            pass
    return w, h


def decidir(original: Dict[str, Any], proxy: Dict[str, Any],
            range_proxy: Optional[str] = None) -> Decisao:
    """Etiqueta verdadeira do proxy a partir das tags do ORIGINAL e do PROXY.

    `original` aceita a linha da tabela `video` (resolution "WxH") ou um probe;
    `proxy` e o probe do arquivo do proxy ({} quando o proxy ainda vai nascer,
    e entao `range_proxy` diz o range que ele tera).
    """
    transf_orig = _v(original, "color_transfer")
    if transf_orig in _TRANSFER_HDR_OU_LOG:
        return Decisao("pular", f"original {transf_orig}: HDR/log e transformacao (G2c), nao etiqueta")

    matriz = _v(original, "color_space")
    origem = "tag"
    if matriz in ("bt2020nc", "bt2020c"):
        return Decisao("pular", f"original {matriz}: gama ampla fica para G2c")
    if not matriz:
        w, h = _dims(original)
        if not w or not h:
            return Decisao("pular", "original sem dimensoes nem matriz: nada a afirmar")
        matriz = "bt709" if matriz_entrada.assumir_bt709({"width": w, "height": h}) else "smpte170m"
        origem = "heuristica"
    if matriz not in _MATRIZ:
        return Decisao("pular", f"matriz {matriz} fora das familias suportadas")

    prim_pad, trc_pad = _FAMILIA_PADRAO[matriz]
    prim = _v(original, "color_primaries") or prim_pad
    trc = transf_orig or trc_pad
    if prim not in _PRIMARIAS or trc not in _TRANSFERENCIA:
        return Decisao("pular", f"primarias/transferencia {prim}/{trc} fora das familias suportadas")

    if range_proxy is None:
        range_proxy, _ = deteccao.resolver_range(proxy)
    alvo = {"color_space": matriz, "color_primaries": prim, "color_transfer": trc,
            "color_range": range_proxy}

    declarado = {k: _v(proxy, k) for k in _CHAVES}
    divergentes = [k for k in _CHAVES if declarado[k] and declarado[k] != alvo[k]]
    if divergentes:
        return Decisao("conflito", "proxy declara " + ", ".join(
            f"{k}={declarado[k]} (alvo {alvo[k]})" for k in divergentes), alvo, origem)
    if all(declarado[k] for k in _CHAVES):
        return Decisao("ja_etiquetado", "proxy ja declara as 4 propriedades", alvo, origem)
    faltam = [k for k in _CHAVES if not declarado[k]]
    return Decisao("etiquetar", "faltam " + ", ".join(faltam), alvo, origem)


# ---------------------------------------------------------------------------
# Aplicacao no arquivo (copia de bitstream + verificacao + troca atomica)
# ---------------------------------------------------------------------------

QUADROS_CONFERIDOS = 48


def _rodar(cmd: List[str], timeout: float = 900) -> subprocess.CompletedProcess:
    kw: Dict[str, Any] = {}
    if os.name == "nt":
        si = subprocess.STARTUPINFO()
        si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        kw["startupinfo"] = si
    return subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8",
                          errors="replace", timeout=timeout, **kw)


def _probe_sem_cache(caminho: Path, contar: bool = False) -> Dict[str, Any]:
    """Probe do 1o stream de video. `contar` le o arquivo todo (-count_packets)."""
    proc = _rodar(["ffprobe", "-v", "error", "-select_streams", "v:0",
                   *(["-count_packets"] if contar else []),
                   "-show_entries", "stream=codec_name,width,height,pix_fmt,nb_read_packets,"
                   "color_space,color_primaries,color_transfer,color_range",
                   "-of", "json", str(caminho)], timeout=300)
    if proc.returncode != 0:
        return {}
    ss = json.loads(proc.stdout or "{}").get("streams") or []
    return dict(ss[0]) if ss else {}


def _hashes_quadros(caminho: Path) -> List[str]:
    """MD5 dos primeiros quadros DECODIFICADOS: a etiqueta nao pode mexer na imagem."""
    proc = _rodar(["ffmpeg", "-v", "error", "-i", str(caminho), "-map", "0:v:0",
                   "-frames:v", str(QUADROS_CONFERIDOS), "-f", "framemd5", "-"], timeout=300)
    return [ln.rsplit(",", 1)[-1].strip() for ln in proc.stdout.splitlines()
            if ln and not ln.startswith("#")]


def etiquetar_arquivo(proxy: Path, original: Dict[str, Any], *, aplicar: bool = True) -> Dict[str, Any]:
    """Etiqueta um proxy no lugar. Nunca levanta: o resultado diz o que aconteceu.

    `original`: linha da tabela `video` ou probe do original. `aplicar=False`
    so decide (simulacao). Estados finais: etiquetado, simulado, ja_etiquetado,
    conflito, pular, em_uso, falhou.
    """
    proxy = Path(proxy)
    res: Dict[str, Any] = {"proxy": str(proxy), "estado": "", "motivo": ""}
    if not proxy.is_file():
        return {**res, "estado": "pular", "motivo": "proxy nao existe"}
    meta = _probe_sem_cache(proxy, contar=aplicar)
    if not meta:
        return {**res, "estado": "falhou", "motivo": "ffprobe nao leu o proxy"}
    dec = decidir(original, meta)
    res.update(motivo=dec.motivo, alvo=dec.alvo, origem=dec.origem, codec=meta.get("codec_name"))
    if dec.acao != "etiquetar":
        return {**res, "estado": dec.acao}
    args = dec.args_bsf(meta.get("codec_name"))
    if not args:
        return {**res, "estado": "pular", "motivo": f"codec {meta.get('codec_name')} sem BSF de etiqueta"}
    if not aplicar:
        return {**res, "estado": "simulado"}

    tmp = proxy.with_name(proxy.stem + ".etq.tmp" + proxy.suffix)
    try:
        r = _rodar(["ffmpeg", "-v", "error", "-y", "-i", str(proxy), "-map", "0", "-c", "copy",
                    *args, "-movflags", "+faststart", str(tmp)])
        if r.returncode != 0 or not tmp.is_file():
            return {**res, "estado": "falhou", "motivo": f"ffmpeg: {r.stderr.strip()[-300:]}"}
        novo = _probe_sem_cache(tmp, contar=True)
        obtido = {k: _v(novo, k) for k in _CHAVES}
        if obtido != dec.alvo:
            return {**res, "estado": "falhou", "motivo": f"etiqueta nao pegou: {obtido}"}
        if novo.get("nb_read_packets") != meta.get("nb_read_packets"):
            return {**res, "estado": "falhou", "motivo":
                    f"pacotes {meta.get('nb_read_packets')} -> {novo.get('nb_read_packets')}"}
        h_antes, h_depois = _hashes_quadros(proxy), _hashes_quadros(tmp)
        if not h_antes or h_antes != h_depois:
            return {**res, "estado": "falhou", "motivo": "quadros decodificados mudaram"}
        try:
            os.replace(tmp, proxy)
        except PermissionError:
            return {**res, "estado": "em_uso", "motivo": "proxy aberto por outro processo (app rodando?)"}
        return {**res, "estado": "etiquetado"}
    except Exception as e:   # noqa: BLE001 -- contrato: nunca levanta
        return {**res, "estado": "falhou", "motivo": f"{type(e).__name__}: {e}"}
    finally:
        if tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass
