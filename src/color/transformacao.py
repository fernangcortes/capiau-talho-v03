"""Transformacao tecnica de ENTRADA por midia (Frente G2b/G2c, Estagio 4A).

Uma funcao so -- `filtro_entrada` -- converte a midia para o espaco de trabalho
(SDR Rec.709). O gerador de proxy e o render master chamam a MESMA funcao, no
mesmo ponto da cadeia (antes de escala/cor/composicao), e por isso a tela e o
arquivo saem iguais. Hoje so existe o tipo `hdr_sdr` (HLG/PQ de celular e
drone); `lut` (camera log, G3) ja tem lugar no contrato mas ainda nao e
aplicado -- vira aviso, nunca silencio.

Contrato da coluna `video.input_transform` (JSON):
    NULL                                  -> automatico: HDR (HLG/PQ) vira SDR
    {"tipo": "nenhum"}                    -> desligado pelo usuario
    {"tipo": "hdr_sdr", "tonemap": "..."} -> explicito (tonemap opcional)
    {"tipo": "lut", "lut_id": "..."}      -> reservado para G3 (nao aplicado)

`video.proxy_transform_hash` guarda o hash da especificacao ASSADA no proxy
(NULL = proxy cru, sem transformacao). A decisao proxy x original fica em
`decidir_fonte`: o rascunho nunca converte duas vezes.

Cadeia HDR->SDR (medida em 13/12/2026, ffmpeg 8.1.3 Jellyfin, HLG sintetico
gerado por zscale com o branco de referencia em 75 % do sinal, BT.2408):
    zscale (entrada EXPLICITA: transferencia/primarias/matriz/range da midia,
    para nao depender de etiqueta no stream) -> linear, npl=203 (branco de
    referencia HDR, BT.2408) -> gbrpf32le -> primarias bt709 -> tonemap ->
    transferencia/matriz bt709.
    | tonemap                          | sinal 75 % -> | barras (ref 126) |
    | hable (receita do wiki, plano)   | 157           | 80,9             |
    | mobius param=0.5 peak=1000/203   | 228           | 116,7            |
    `mobius` mantem o branco de referencia perto do branco SDR e comprime so os
    realces (satura em 97 % do sinal); `hable` escurece o plano todo. Padrao:
    mobius. `hable` continua disponivel por midia ({"tonemap": "hable"}).
"""
from __future__ import annotations

import hashlib
import json
from typing import Any, Dict, List, Optional, Tuple

# Sobe quando a CADEIA muda (mesma especificacao, pixels diferentes): todo
# proxy assado com a versao anterior passa a ser "desatualizado".
VERSAO_GERADOR = 1

TIPO_NENHUM = "nenhum"
TIPO_HDR_SDR = "hdr_sdr"
TIPO_LUT = "lut"

TRANSFER_HDR = {"arib-std-b67": "hlg", "smpte2084": "pq"}
_TIN = {"hlg": "arib-std-b67", "pq": "smpte2084"}

NPL_REFERENCIA = 203.0          # cd/m2 do branco de referencia HDR (BT.2408)
PICO_HLG_NITS = 1000.0          # pico nominal de exibicao HLG
PICO_PQ_NITS = 1000.0           # HDR10 de celular/drone: masterizado ~1000
TONEMAPS = ("mobius", "hable", "reinhard", "clip")
TONEMAP_PADRAO = "mobius"

# Etiqueta que a saida da transformacao carrega (o grafo e o navegador leem).
SETPARAMS_BT709 = "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv"


# ---------------------------------------------------------------------------
# Especificacao desejada
# ---------------------------------------------------------------------------

def _carregar(valor: Any) -> Optional[Dict[str, Any]]:
    if valor is None or valor == "":
        return None
    if isinstance(valor, dict):
        return valor
    try:
        dado = json.loads(valor)
    except (TypeError, ValueError):
        return {"tipo": "invalido", "bruto": str(valor)[:200]}
    return dado if isinstance(dado, dict) else {"tipo": "invalido", "bruto": str(valor)[:200]}


def transfer_hdr(video: Dict[str, Any]) -> Optional[str]:
    """'hlg' | 'pq' | None, a partir das colunas de cor da midia."""
    perfil = (video.get("color_profile") or "").strip().lower()
    if perfil in ("hlg", "pq"):
        return perfil
    transfer = (video.get("color_transfer") or "").strip().lower()
    return TRANSFER_HDR.get(transfer)


def especificacao(video: Optional[Dict[str, Any]]) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """(spec, aviso) da transformacao DESEJADA para a midia.

    spec None = nada a aplicar. aviso != None = algo foi pedido e nao sera
    aplicado (tipo desconhecido, LUT ainda nao suportada, HDR sem transferencia).
    """
    if not video:
        return None, None
    pedido = _carregar(video.get("input_transform"))
    hdr = transfer_hdr(video)
    rng = "pc" if (video.get("color_range") or "").lower() in ("pc", "full", "jpeg") else "tv"

    if pedido is None:  # automatico
        if hdr:
            return {"tipo": TIPO_HDR_SDR, "transfer": hdr, "range": rng,
                    "tonemap": TONEMAP_PADRAO}, None
        return None, None

    tipo = str(pedido.get("tipo") or "").lower()
    if tipo == TIPO_NENHUM:
        return None, None
    if tipo == TIPO_HDR_SDR:
        transfer = str(pedido.get("transfer") or hdr or "").lower()
        if transfer not in _TIN:
            return None, ("HDR->SDR pedido, mas a midia nao declara HLG nem PQ; "
                          "informe a transferencia ou desligue a conversao.")
        tm = str(pedido.get("tonemap") or TONEMAP_PADRAO).lower()
        if tm not in TONEMAPS:
            tm = TONEMAP_PADRAO
        return {"tipo": TIPO_HDR_SDR, "transfer": transfer, "range": rng, "tonemap": tm}, None
    if tipo == TIPO_LUT:
        return None, ("LUT tecnica de entrada ainda nao e aplicada (Frente G3); "
                      "a midia sai sem a LUT no preview e no master.")
    return None, f"Transformacao de entrada desconhecida ({tipo or 'vazia'}); ignorada com aviso."


def hash_spec(spec: Optional[Dict[str, Any]]) -> Optional[str]:
    """Hash estavel da especificacao + versao do gerador (None = nada)."""
    if not spec:
        return None
    canonico = json.dumps({"spec": spec, "v": VERSAO_GERADOR}, sort_keys=True,
                          separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha1(canonico.encode("ascii")).hexdigest()[:16]


# ---------------------------------------------------------------------------
# O filtro
# ---------------------------------------------------------------------------

def filtros_necessarios(spec: Optional[Dict[str, Any]]) -> Tuple[str, ...]:
    if spec and spec.get("tipo") == TIPO_HDR_SDR:
        return ("zscale", "tonemap")
    return ()


def _num(x: float) -> str:
    return f"{x:.4f}".rstrip("0").rstrip(".")


def _cadeia_hdr_sdr(spec: Dict[str, Any]) -> List[str]:
    transfer = spec["transfer"]
    tin = _TIN[transfer]
    rin = "full" if spec.get("range") == "pc" else "limited"
    pico = (PICO_HLG_NITS if transfer == "hlg" else PICO_PQ_NITS) / NPL_REFERENCIA
    tm = spec.get("tonemap") or TONEMAP_PADRAO
    if tm == "mobius":
        tonemap = f"tonemap=tonemap=mobius:param=0.5:desat=0:peak={_num(pico)}"
    elif tm == "clip":
        tonemap = "tonemap=tonemap=clip:desat=0"
    else:
        tonemap = f"tonemap=tonemap={tm}:desat=0:peak={_num(pico)}"
    # A SAIDA do 1o zscale tambem e declarada (p/m/r): sem isso o zimg herda as
    # primarias do QUADRO e, em fonte sem etiqueta, falha com "no path between
    # colorspaces" [medido 13/12/2026]. Com tudo explicito, quadro com e sem
    # etiqueta saem identicos (max_abs 0).
    return [
        f"zscale=tin={tin}:pin=bt2020:min=bt2020nc:rin={rin}:t=linear:npl={_num(NPL_REFERENCIA)}"
        ":p=bt2020:m=bt2020nc:r=full",
        "format=gbrpf32le",
        "zscale=p=bt709",
        tonemap,
        "zscale=t=bt709:m=bt709:r=limited",
    ]


def filtro_entrada(spec: Optional[Dict[str, Any]], alvo: str = "master") -> str:
    """Cadeia de filtros (texto, sem rotulos) que leva a midia ao SDR Rec.709.

    alvo="proxy": termina em yuv420p 8 bits etiquetado bt709 (o navegador nao
    decide nada; fonte 10 bits nunca vira H.264 High 10, que o Edge nao toca).
    alvo="master": termina em gbrp etiquetado bt709 -- o `format=rgba` da cadeia
    do clipe converte RGB->RGB, sem matriz no caminho.
    "" = nada a fazer.
    """
    if not spec or spec.get("tipo") != TIPO_HDR_SDR:
        return ""
    partes = _cadeia_hdr_sdr(spec)
    partes.append("format=yuv420p" if alvo == "proxy" else "format=gbrp")
    partes.append(SETPARAMS_BT709)
    return ",".join(partes)


# Metadados que o proxy transformado declara (usados pela etiqueta BSF do G1b
# no lugar das tags HDR do original).
META_SAIDA_BT709: Dict[str, Any] = {
    "color_space": "bt709", "color_transfer": "bt709",
    "color_primaries": "bt709", "color_range": "tv", "pix_fmt": "yuv420p",
}


# ---------------------------------------------------------------------------
# Proxy x original
# ---------------------------------------------------------------------------

def estado_proxy(video: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Compara o desejado com o assado. estado:
    'sem_transformacao' | 'em_dia' | 'cru' (proxy sem nada, transformacao
    pendente -- o grafo aplica por cima) | 'desatualizado' (assado com outra
    especificacao: nao da para desfazer, precisa regenerar)."""
    spec, aviso = especificacao(video)
    desejado = hash_spec(spec)
    assado = (video or {}).get("proxy_transform_hash") or None
    if desejado is None and assado is None:
        estado = "sem_transformacao"
    elif desejado == assado:
        estado = "em_dia"
    elif assado is None:
        estado = "cru"
    else:
        estado = "desatualizado"
    return {"estado": estado, "spec": spec, "hash_desejado": desejado,
            "hash_assado": assado, "aviso": aviso}


def aplicar_no_grafo(classe_fonte: str, video: Optional[Dict[str, Any]]) -> Tuple[str, Optional[str]]:
    """(filtro, aviso) que o grafo do render poe na entrada desta fonte.

    - original: aplica a especificacao desejada;
    - proxy em dia: nada (ja esta assado -- nunca converte duas vezes);
    - proxy cru: aplica por cima (o proxy cru carrega as etiquetas HDR da fonte);
    - proxy desatualizado: nada e avisa (resolver_fontes ja tentou o original).
    """
    if video is None:
        return "", None
    info = estado_proxy(video)
    spec = info["spec"]
    if classe_fonte == "original":
        return filtro_entrada(spec, "master"), info["aviso"]
    if classe_fonte != "proxy":
        return "", None
    if info["estado"] in ("em_dia", "sem_transformacao"):
        return "", info["aviso"]
    if info["estado"] == "cru":
        return filtro_entrada(spec, "master"), info["aviso"]
    return "", "PROXY_DESATUALIZADO"


__all__ = (
    "VERSAO_GERADOR", "TIPO_NENHUM", "TIPO_HDR_SDR", "TIPO_LUT", "TONEMAPS",
    "TONEMAP_PADRAO", "SETPARAMS_BT709", "META_SAIDA_BT709", "transfer_hdr",
    "especificacao", "hash_spec", "filtros_necessarios", "filtro_entrada",
    "estado_proxy", "aplicar_no_grafo",
)
