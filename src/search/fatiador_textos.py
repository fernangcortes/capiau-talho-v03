"""Divide um texto corrido (parágrafo de documento) em partes que cabem no modelo
de embeddings. Para falas com tempo e falante, ver fatiador_falas.py."""
import copy
from typing import Any, Callable, List

_FIM_DE_FRASE = (".", "!", "?", "…", ":", '"', "”", ")")


def contador_de_tokens(encoder: Any) -> Callable[[str], int]:
    """Função que conta os tokens de um texto, sem truncar, para o modelo `encoder`.

    Conta numa cópia do tokenizer: desligar o truncamento no original mudaria o estado
    que uma busca em outra thread pode estar usando. A cópia leva segundos, então fica
    guardada no próprio encoder e some junto com ele quando o modelo é trocado.
    """
    contar = getattr(encoder, "_contar_tokens", None)
    if contar is None:
        tokenizer = copy.deepcopy(encoder.tokenizer)

        def contar(texto: str) -> int:
            return len(tokenizer(texto, truncation=False)["input_ids"])

        encoder._contar_tokens = contar
    return contar


def fatiar_texto(texto: str, cabe: Callable[[str], bool]) -> List[str]:
    """Devolve `texto` inteiro se couber; senão divide ao meio até tudo caber.

    Corta entre linhas, de preferência onde uma frase termina; uma linha que sozinha
    não cabe é cortada entre palavras. Nenhuma palavra é descartada nem repetida.
    """
    if cabe(texto):
        return [texto]
    separador, unidades = "\n", texto.split("\n")
    if len(unidades) == 1:
        separador, unidades = " ", texto.split()
    if len(unidades) < 2:
        return [texto]

    meio = len(unidades) / 2
    cortes = range(1, len(unidades))
    # Só vale procurar o fim de frase perto do meio: longe dele sobraria uma ponta minúscula.
    bons = [c for c in cortes
            if abs(c - meio) <= meio / 2 and unidades[c - 1].rstrip().endswith(_FIM_DE_FRASE)]
    corte = min(bons or cortes, key=lambda c: abs(c - meio))
    partes = (separador.join(unidades[:corte]), separador.join(unidades[corte:]))
    return [p for parte in partes if parte.strip() for p in fatiar_texto(parte.strip(), cabe)]
