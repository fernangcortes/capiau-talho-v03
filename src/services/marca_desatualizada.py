"""Motivos da marca `video.analise_desatualizada`.

A coluna guarda UM texto, mas hoje tem dois motivos possíveis, que não podem se confundir:

* **categoria**: a categoria mudou e pede mais esforço de análise (`media.py`, `pipeline.py`);
* **fala corrigida**: a transcrição foi corrigida depois que o resumo e as etiquetas
  foram feitos (`edit_dialogue`, defeito 20 de 25/12/2026).

Os motivos ficam separados por " | ". A marca só pede ao usuário que refaça a análise: nada
roda sozinho. Reanalisar o vídeo (`analyze-vision`) limpa a marca inteira.
"""
import re
import unicodedata
from typing import Optional

SEPARADOR = " | "
MOTIVO_FALA_CORRIGIDA = "fala corrigida depois da análise: o resumo e as etiquetas vieram do texto antigo"
_INICIO_FALA = "fala corrigida"


def _partes(marca: Optional[str]) -> list:
    return [p.strip() for p in (marca or "").split(SEPARADOR) if p.strip()]


def tem_motivo_da_fala(marca: Optional[str]) -> bool:
    return any(p.startswith(_INICIO_FALA) for p in _partes(marca))


def motivo_da_fala(marca: Optional[str]) -> Optional[str]:
    """Só a parte da marca que fala da fala corrigida (ou None)."""
    achado = [p for p in _partes(marca) if p.startswith(_INICIO_FALA)]
    return achado[0] if achado else None


def sem_motivo_da_fala(marca: Optional[str]) -> Optional[str]:
    """A marca sem o motivo da fala corrigida (None se não sobrar nada). Usado quando o resumo
    é refeito: ele já vem do texto corrigido, então esse motivo deixou de valer."""
    partes = [p for p in _partes(marca) if not p.startswith(_INICIO_FALA)]
    return SEPARADOR.join(partes) if partes else None


def somar_motivo_da_fala(marca: Optional[str]) -> str:
    """A marca atual (qualquer motivo) mais o da fala corrigida, sem repetir."""
    if tem_motivo_da_fala(marca):
        return marca  # type: ignore[return-value]
    return SEPARADOR.join(_partes(marca) + [MOTIVO_FALA_CORRIGIDA])


def trocar_motivo_da_categoria(marca_atual: Optional[str], motivo_categoria: Optional[str]) -> Optional[str]:
    """Nova marca depois de a categoria ser corrigida: o motivo da categoria é recalculado,
    mas o da fala corrigida (que a troca de categoria não resolve) é mantido."""
    partes = ([motivo_categoria] if motivo_categoria else [])
    fala = motivo_da_fala(marca_atual)
    if fala:
        partes.append(fala)
    return SEPARADOR.join(partes) if partes else None


def assinatura_do_texto(palavras) -> str:
    """Texto da transcrição sem caixa, acento, pontuação nem espaço repetido: serve para saber
    se uma correção mudou o TEXTO (trocar só maiúscula ou vírgula não muda)."""
    juntas = " ".join(str(p.get("word", "")) for p in palavras)
    t = unicodedata.normalize("NFKD", juntas.lower())
    t = "".join(ch for ch in t if not unicodedata.combining(ch))
    t = re.sub(r"[^\w\s]+", " ", t)
    return re.sub(r"\s+", " ", t).strip()
