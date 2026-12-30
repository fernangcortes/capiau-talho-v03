"""Pacote de utilitários de legendas (regras de estilo e vocabulário)."""
from src.legendas.estilo import (
    CAMINHO_REGRAS_PADRAO,
    aplicar_estilo_legenda,
    carregar_regras_estilo,
    carregar_regras_padrao,
)

__all__ = [
    "CAMINHO_REGRAS_PADRAO",
    "aplicar_estilo_legenda",
    "carregar_regras_estilo",
    "carregar_regras_padrao",
]
