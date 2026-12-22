"""Fatia a transcrição em pedaços que cabem inteiros no modelo de embeddings.

O MiniLM lê só os primeiros 128 tokens: um bloco de fala maior que isso entrava
na busca sem o fim. Aqui cada pedaço cabe no limite, já com o prefixo do falante,
e carrega o tempo das próprias palavras.
"""
from typing import Any, Callable, Dict, List, Mapping, Sequence

# Mesmas regras de corte da bancada de embeddings (bloco 5I).
PAUSA_S = 2.0
MAX_PALAVRAS = 45

_PONTUACAO = {".", ",", "!", "?", ";", ":"}


def texto_para_embedding(falante: Any, texto: str) -> str:
    """Formato canônico da fala no vetor (usado ao indexar e ao reindexar)."""
    return f"{falante}: \"{texto}\"" if falante else texto


def _palavras(falas: Sequence[Mapping[str, Any]]) -> List[Dict[str, Any]]:
    """Uma entrada por palavra. Aceita linhas de `transcript` ("word") ou blocos
    prontos ("text"); no bloco, o tempo de cada palavra é estimado por proporção."""
    saida = []
    for fala in falas:
        partes = str(fala["word"] if "word" in fala else fala["text"]).split()
        inicio, fim = float(fala["start_time"]), float(fala["end_time"])
        passo = (fim - inicio) / len(partes) if partes else 0.0
        for i, parte in enumerate(partes):
            saida.append({
                "falante": fala["speaker_id"],
                "texto": parte,
                "inicio": inicio + i * passo,
                "fim": fim if i == len(partes) - 1 else inicio + (i + 1) * passo,
            })
    return saida


def _montar(palavras: List[Dict[str, Any]]) -> Dict[str, Any]:
    texto = ""
    for p in palavras:
        texto += p["texto"] if p["texto"] in _PONTUACAO or not texto else " " + p["texto"]
    return {
        "speaker_id": palavras[0]["falante"],
        "start_time": palavras[0]["inicio"],
        "end_time": max(p["fim"] for p in palavras),
        "text": texto,
    }


def fatiar_falas(
    falas: Sequence[Mapping[str, Any]],
    contar_tokens: Callable[[str], int],
    max_tokens: int,
) -> List[Dict[str, Any]]:
    """Devolve pedaços {'speaker_id', 'start_time', 'end_time', 'text'} em ordem.

    Abre pedaço novo quando muda o falante, quando há pausa maior que PAUSA_S ou
    quando chega a MAX_PALAVRAS; o que ainda passar de `max_tokens` é dividido ao
    meio até caber. Nenhuma palavra é descartada nem repetida.
    """
    grupos: List[List[Dict[str, Any]]] = []
    n_palavras = 0
    for p in _palavras(falas):
        pontuacao = p["texto"] in _PONTUACAO
        anterior = grupos[-1][-1] if grupos else None
        if (
            anterior is None
            or p["falante"] != anterior["falante"]
            or p["inicio"] - anterior["fim"] > PAUSA_S
            or (n_palavras >= MAX_PALAVRAS and not pontuacao)
        ):
            grupos.append([])
            n_palavras = 0
        grupos[-1].append(p)
        n_palavras += not pontuacao

    pedacos: List[Dict[str, Any]] = []
    fila = grupos[::-1]
    while fila:
        grupo = fila.pop()
        pedaco = _montar(grupo)
        if len(grupo) > 1 and contar_tokens(texto_para_embedding(pedaco["speaker_id"], pedaco["text"])) > max_tokens:
            meio = len(grupo) // 2
            fila += [grupo[meio:], grupo[:meio]]
        else:
            pedacos.append(pedaco)
    return pedacos
