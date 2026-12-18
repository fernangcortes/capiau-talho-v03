"""Capacidades do ffmpeg instalado (Frente G2a, Estagio 4A).

Ate aqui o Talho so sondava ENCODERS (ffmpeg.get_available_hw_encoders), nunca
FILTROS. A cor tecnica depende de filtros que nem toda build tem: `zscale`
(libzimg) e `tonemap` para HDR->SDR (G2c), `lut3d`/`lut1d` para LUT e curvas
(G3/G5). Os dois PCs do projeto rodam builds diferentes; sem esta sondagem, um
clipe HLG renderizaria "lavado" em silencio numa maquina sem `zscale`.

Regras:
- Uma sondagem por binario, com cache por (caminho real, mtime, tamanho): trocar
  o ffmpeg invalida o cache sozinho, sem reiniciar o servidor.
- `-filters` e `-buildconf` sao lidos como TEXTO (parsers puros, testados com a
  saida real das builds como fixture em tests/dados/ffmpeg/).
- `exigir()` levanta `FiltroAusente` com mensagem em portugues; quem decide se
  isso recusa (master) ou so avisa (rascunho) e o chamador (regra I7: nada e
  ignorado em silencio).
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
from functools import lru_cache
from pathlib import Path
from typing import Any, Dict, FrozenSet, Iterable, List, Optional, Tuple

# Filtros que a cor tecnica usa ou vai usar, com o que cada um destrava. Sao os
# unicos que a API mostra por padrao (o resto da lista e ruido para o usuario).
FILTROS_COR: Dict[str, str] = {
    "zscale": "HDR->SDR e conversao de transferencia (libzimg)",
    "tonemap": "mapeamento de tons HDR->SDR",
    "tonemapx": "mapeamento de tons SIMD (so builds Jellyfin)",
    "lut3d": "LUT tecnica/criativa .cube",
    "lut1d": "curvas por canal",
    "colorspace": "conversao de espaco de cor",
    "signalstats": "medicao de niveis (sugestao de correcao)",
    "libplacebo": "filtros de GPU (Vulkan)",
}

# Cabecalho de `-filters`: " TS  nome   V->V   descricao". Os flags variam entre
# versoes (6.x tem 3 colunas "TSC", 7/8 tem 2 "TS"); o "|" marca fonte/sumidouro.
_RE_FILTRO = re.compile(r"^\s*([A-Z.|]{2,3})\s+([A-Za-z0-9_]+)\s+(\S*->\S*)\s")
_RE_ENABLE = re.compile(r"--enable-([A-Za-z0-9_-]+)")
_RE_VERSAO = re.compile(r"ffmpeg version (\S+)")


class FiltroAusente(RuntimeError):
    """Filtro necessario que a build do ffmpeg nao tem."""

    def __init__(self, faltando: Iterable[str], motivo: str = "", caminho: str = ""):
        self.faltando = sorted(set(faltando))
        self.motivo = motivo
        self.caminho = caminho
        super().__init__(mensagem_ausente(self.faltando, motivo, caminho))


def mensagem_ausente(faltando: Iterable[str], motivo: str = "", caminho: str = "") -> str:
    nomes = ", ".join(f"'{n}'" for n in sorted(set(faltando)))
    alvo = f" ({caminho})" if caminho else ""
    para = f" para {motivo}" if motivo else ""
    return (f"O ffmpeg instalado{alvo} nao tem o(s) filtro(s) {nomes}{para}. "
            "Instale uma build com libzimg (ex.: jellyfin-ffmpeg ou a build "
            "'full' do gyan.dev) e reabra o app.")


# ---------------------------------------------------------------------------
# Parsers puros
# ---------------------------------------------------------------------------

def parse_filtros(texto: str) -> FrozenSet[str]:
    """Nomes de filtros listados por `ffmpeg -hide_banner -filters`."""
    nomes = set()
    for linha in (texto or "").splitlines():
        m = _RE_FILTRO.match(linha)
        if m:
            nomes.add(m.group(2))
    return frozenset(nomes)


def parse_buildconf(texto: str) -> FrozenSet[str]:
    """Bibliotecas habilitadas (`--enable-libzimg` -> 'libzimg')."""
    return frozenset(_RE_ENABLE.findall(texto or ""))


def parse_versao(texto: str) -> str:
    m = _RE_VERSAO.search(texto or "")
    return m.group(1) if m else ""


# ---------------------------------------------------------------------------
# Sondagem com cache
# ---------------------------------------------------------------------------

def _rodar(binario: str, *args: str) -> str:
    startupinfo = None
    if os.name == "nt":
        startupinfo = subprocess.STARTUPINFO()
        startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    try:
        res = subprocess.run([binario, "-hide_banner", *args], capture_output=True,
                             text=True, encoding="utf-8", errors="replace",
                             timeout=20, startupinfo=startupinfo)
    except (OSError, subprocess.SubprocessError):
        return ""
    return (res.stdout or "") + (res.stderr or "")


def _resolver_binario(binario: str = "ffmpeg") -> Optional[Path]:
    achado = shutil.which(binario)
    return Path(achado).resolve() if achado else None


@lru_cache(maxsize=8)
def _sondar(caminho: str, _mtime_ns: int, _tamanho: int) -> Dict[str, Any]:
    filtros = parse_filtros(_rodar(caminho, "-filters"))
    libs = parse_buildconf(_rodar(caminho, "-buildconf"))
    versao = parse_versao(_rodar(caminho, "-version"))
    return {"caminho": caminho, "versao": versao,
            "filtros": filtros, "bibliotecas": libs}


def capacidades(binario: str = "ffmpeg") -> Dict[str, Any]:
    """Snapshot das capacidades. Nunca levanta: sem ffmpeg, listas vazias."""
    caminho = _resolver_binario(binario)
    if caminho is None:
        return {"caminho": "", "versao": "", "filtros": frozenset(),
                "bibliotecas": frozenset(), "encontrado": False}
    try:
        st = caminho.stat()
        chave = (str(caminho), st.st_mtime_ns, st.st_size)
    except OSError:
        chave = (str(caminho), 0, 0)
    dados = dict(_sondar(*chave))
    dados["encontrado"] = bool(dados["filtros"])
    return dados


def limpar_cache() -> None:
    _sondar.cache_clear()


def tem_filtro(nome: str, *, caps: Optional[Dict[str, Any]] = None) -> bool:
    caps = caps if caps is not None else capacidades()
    return nome in caps.get("filtros", ())


def faltantes(*nomes: str, caps: Optional[Dict[str, Any]] = None) -> List[str]:
    caps = caps if caps is not None else capacidades()
    disponiveis = caps.get("filtros", ())
    return [n for n in nomes if n not in disponiveis]


def exigir(*nomes: str, motivo: str = "", caps: Optional[Dict[str, Any]] = None) -> None:
    """Levanta FiltroAusente se algum filtro faltar."""
    caps = caps if caps is not None else capacidades()
    falta = faltantes(*nomes, caps=caps)
    if falta:
        raise FiltroAusente(falta, motivo, caps.get("caminho", ""))


def resumo_cor(caps: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Payload da API: so os filtros de cor, com o que cada um destrava."""
    caps = caps if caps is not None else capacidades()
    filtros = caps.get("filtros", ())
    return {
        "encontrado": bool(caps.get("encontrado")),
        "caminho": caps.get("caminho", ""),
        "versao": caps.get("versao", ""),
        "filtros": [{"nome": n, "disponivel": n in filtros, "para": para}
                    for n, para in FILTROS_COR.items()],
        "bibliotecas": sorted(b for b in caps.get("bibliotecas", ())
                              if b in ("libzimg", "libplacebo", "libvmaf", "vulkan")),
        "hdr_sdr": all(n in filtros for n in ("zscale", "tonemap")),
    }


def caps_de_texto(filtros_txt: str, buildconf_txt: str = "", versao_txt: str = "",
                  caminho: str = "fixture") -> Dict[str, Any]:
    """Monta um snapshot a partir de textos (testes e diagnostico remoto)."""
    filtros = parse_filtros(filtros_txt)
    return {"caminho": caminho, "versao": parse_versao(versao_txt),
            "filtros": filtros, "bibliotecas": parse_buildconf(buildconf_txt),
            "encontrado": bool(filtros)}


__all__: Tuple[str, ...] = (
    "FILTROS_COR", "FiltroAusente", "mensagem_ausente", "parse_filtros",
    "parse_buildconf", "parse_versao", "capacidades", "limpar_cache",
    "tem_filtro", "faltantes", "exigir", "resumo_cor", "caps_de_texto",
)
