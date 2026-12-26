"""Plano INVERTIDO numa fusão: usa a imagem que sobra no arquivo e só congela o que faltar.

Num plano que usa [in, out) e toca de `out - 1` até `in`:
- quando ele ENTRA, a sobra está DEPOIS de `out` no arquivo;
- quando ele SAI, a sobra está ANTES de `in`.

A mídia é numerada (`barras_a.mp4`: 144 quadros a 24 fps, cada um com o próprio número em
código de barras). O outro lado da fusão é cor sólida preta, para o número continuar legível
no meio da mistura.
"""
from __future__ import annotations

import math
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pytest

from src.export.video_render import modelo

from . import ajudantes
from .fontes import (
    BARCODE_CELULA_W,
    BARCODE_TOTAL_BITS,
    BARCODE_X0,
    BARCODE_Y0,
    BARCODE_Y1,
)

pytestmark = [pytest.mark.needs_ffmpeg, pytest.mark.render_golden]

FPS = 24
N_ARQUIVO = 144      # quadros de barras_a.mp4
MEIA = 12            # meia fusão, em quadros da timeline
CORTE = 24           # quadro do corte (cada plano ocupa 24 quadros da timeline)
VAGA = 2 * CORTE     # cada caso ocupa a sua vaga na linha do tempo


def _s(quadros: float) -> float:
    return quadros / FPS


def _fx(lado: str, tid: str, meia: int) -> List[Dict[str, Any]]:
    return [{"type": "crossfade", "side": lado, "duration_s": _s(meia), "transitionId": tid,
             "transitionType": "video_cross_dissolve"}]


def _par(caso, vaga: int = 0) -> List[Dict[str, Any]]:
    """Os dois planos de um caso, na sua vaga da linha do tempo. O invertido usa [ini, fim) do arquivo."""
    nome, papel, ini, fim, vel, extra = caso
    extra = dict(extra)
    meia = extra.pop("meia", MEIA)
    base = vaga * VAGA
    invertido = {"id": f"inv_{nome}", "type": "video", "track": "V1", "video_id": 1, "reverse": True,
                 "speed": vel, "in": _s(ini), "out": _s(fim), **extra}
    preto = {"id": f"cor_{nome}", "type": "video", "track": "V1", "kind": "color_matte", "color": "#000000",
             "in": 0.0, "out": _s(CORTE)}
    primeiro, segundo = (preto, invertido) if papel == "entra" else (invertido, preto)
    return [{**primeiro, "timeline_start": _s(base), "effects": _fx("out", nome, meia)},
            {**segundo, "timeline_start": _s(base + CORTE), "effects": _fx("in", nome, meia)}]


def _cenario(casos, faixa=None) -> Dict[str, Any]:
    clipes = [c for vaga, caso in enumerate(casos) for c in _par(caso, vaga)]
    return {
        "id": "fusao_invertida", "fps": FPS, "resolucao": [320, 180], "fontes": {"1": "barras_a.mp4"},
        "sequencia": {"version": 2, "fps": FPS, "width": 320, "height": 180,
                      "tracks": [{"id": "V1", "kind": "video", "order": 0}], "clips": clipes},
        "pedido": {"kind": "master", "faixa": faixa, "overrides": {"mute_audio": True}},
    }


def ler_numero(quadro: np.ndarray) -> Optional[int]:
    """Número do quadro mesmo escurecido pela fusão com o preto (limiar no meio do contraste)."""
    luma = quadro.astype(np.float32) @ np.array([0.2126, 0.7152, 0.0722], np.float32)
    celulas = [float(luma[BARCODE_Y0 + 3:BARCODE_Y1 - 3,
                          BARCODE_X0 + i * BARCODE_CELULA_W + 4:BARCODE_X0 + (i + 1) * BARCODE_CELULA_W - 4].mean())
               for i in range(BARCODE_TOTAL_BITS)]
    if max(celulas) - min(celulas) < 4.0:
        return None
    meio = (max(celulas) + min(celulas)) / 2
    n = 0
    for c in celulas[:10]:
        n = (n << 1) | (c > meio)
    return n


def ler_opacidade(quadro: np.ndarray) -> float:
    """Opacidade do plano sobre o preto, pelo marcador magenta (255, 64, 255) do canto da mídia."""
    return float(quadro[168:176, 4:12, 0][2:6, 2:6].mean()) / 255.0


def _quadros(cenario: Dict[str, Any], tmp_path: Path) -> np.ndarray:
    res = ajudantes.renderizar_cenario(cenario, tmp_path, modo="intermediario")
    return ajudantes.extrair_quadros(res["caminho"])


def medir(cenario: Dict[str, Any], tmp_path: Path) -> List[Optional[int]]:
    return [ler_numero(q) for q in _quadros(cenario, tmp_path)]


def esperado(caso) -> Dict[int, float]:
    """{quadro da vaga: posição no arquivo}: anda para trás e para no limite do que existe."""
    _nome, papel, ini, fim, vel, extra = caso
    meia = extra.get("meia", MEIA)
    comeco = CORTE if papel == "entra" else 0
    piso, teto = (ini, fim - 1) if extra.get("hard_boundaries") else (0, N_ARQUIVO - 1)
    quadros = range(CORTE - meia, VAGA) if papel == "entra" else range(0, CORTE + meia)
    return {q: min(teto, max(piso, fim - 1 - (q - comeco) * vel)) for q in quadros}


CASOS = [
    # id, papel, in, out, velocidade, extra
    ("entra_sobra_inteira", "entra", 60, 84, 1.0, {}),
    ("entra_sobra_parcial", "entra", 115, 139, 1.0, {}),
    ("entra_sem_sobra", "entra", 120, 144, 1.0, {}),
    ("entra_travado", "entra", 60, 84, 1.0, {"hard_boundaries": True}),
    ("entra_2x_inteira", "entra", 60, 108, 2.0, {}),
    ("entra_2x_parcial", "entra", 86, 134, 2.0, {}),
    ("entra_2x_parcial_impar", "entra", 87, 135, 2.0, {}),
    ("entra_1_5x_meia_impar", "entra", 60, 96, 1.5, {"meia": 11}),
    ("entra_meia_velocidade_inteira", "entra", 60, 72, 0.5, {}),
    ("entra_meia_velocidade_meia_impar", "entra", 60, 72, 0.5, {"meia": 11}),
    ("entra_meia_velocidade_parcial", "entra", 129, 141, 0.5, {}),
    ("sai_sobra_inteira", "sai", 60, 84, 1.0, {}),
    ("sai_sobra_parcial", "sai", 5, 29, 1.0, {}),
    ("sai_sem_sobra", "sai", 0, 24, 1.0, {}),
    ("sai_travado", "sai", 60, 84, 1.0, {"hard_boundaries": True}),
    ("sai_2x_inteira", "sai", 40, 88, 2.0, {}),
    ("sai_2x_parcial", "sai", 10, 58, 2.0, {}),
    ("sai_2x_parcial_impar", "sai", 9, 57, 2.0, {}),
    ("sai_meia_velocidade_inteira", "sai", 60, 72, 0.5, {}),
    ("sai_meia_velocidade_meia_impar", "sai", 60, 72, 0.5, {"meia": 11}),
    ("sai_meia_velocidade_parcial", "sai", 3, 15, 0.5, {}),
    ("sai_1_5x_meia_impar", "sai", 60, 96, 1.5, {"meia": 11}),
]


def conferir(obtidos: List[Optional[int]], caso, inicio: int = 0) -> List[tuple]:
    """[(quadro da vaga, saiu, esperado)] do que está errado. `obtidos[0]` é o quadro `inicio` da vaga.

    Fora de 1x e 2x a posição cai entre dois quadros do arquivo: para trás, fica no ar o de cima até o
    seguinte começar.
    """
    vel = caso[4]
    erros, ilegiveis = [], []
    for q, e in esperado(caso).items():
        if not 0 <= q - inicio < len(obtidos):
            continue
        n = obtidos[q - inicio]
        if n is None:
            ilegiveis.append((q, n, e))
        elif n != math.ceil(e):
            erros.append((q, n, e))
    # O número só some no quadro 0 (nenhum bit aceso) ou enquanto a mistura está em zero: o 1º quadro da
    # entrada, e o 2º a meia velocidade, em que a mistura anda junto com o quadro do arquivo.
    transparentes = min(esperado(caso)) + math.ceil(1 / vel) if caso[1] == "entra" else 0
    erros += [x for x in ilegiveis if x[2] >= 1 and x[0] >= transparentes]
    return erros


@pytest.fixture(scope="module")
def filme(tmp_path_factory) -> Dict[str, np.ndarray]:
    """Todos os casos num filme só. O ajudante diz que o arquivo de 6 s tem 60 s: vale o arquivo, não a anotação."""
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("src.media.ffmpeg.get_hardware_settings", lambda *_a, **_k: ("cpu", "none"))
        quadros = _quadros(_cenario(CASOS), tmp_path_factory.mktemp("fusao_invertida"))
    assert len(quadros) == VAGA * len(CASOS)
    return {caso[0]: quadros[i * VAGA:(i + 1) * VAGA] for i, caso in enumerate(CASOS)}


@pytest.mark.parametrize("caso", CASOS, ids=[c[0] for c in CASOS])
def test_invertido_usa_a_sobra_e_congela_so_o_que_falta(filme, caso):
    assert conferir([ler_numero(q) for q in filme[caso[0]]], caso) == []


@pytest.mark.parametrize("caso", CASOS, ids=[c[0] for c in CASOS])
def test_a_mistura_da_fusao_nao_muda(filme, caso):
    """O plano que entra sobe de 0 a 1 ao longo da fusão; o que sai perde na mesma medida. A sobra não mexe nisso."""
    meia = caso[5].get("meia", MEIA)
    # Fora de 1x a mistura anda junto com o quadro do arquivo: abaixo de 1x, em degraus de mais de um quadro.
    folga = (0.6 + max(1.0, 1 / caso[4])) / (2 * meia) if caso[4] != 1 else 0.02
    erros = []
    for q in range(CORTE - meia, CORTE + meia):
        subida = (q - (CORTE - meia)) / (2 * meia)
        certo = subida if caso[1] == "entra" else 1 - subida
        obtido = ler_opacidade(filme[caso[0]][q])
        if abs(obtido - certo) > folga:
            erros.append((q, round(obtido, 2), round(certo, 2)))
    assert erros == []


FAIXAS = [
    # caso, primeiro e último+1 quadro exportados -- segmento de filme longo ou marcação de In/Out
    ("entra_sobra_parcial", 12, 15),            # só a parte congelada: a leitura cairia toda depois do fim do arquivo
    ("entra_sobra_inteira", 0, 24),             # segmento que acaba na emenda
    ("entra_sobra_inteira", 17, 34),            # começa no meio da sobra
    ("entra_meia_velocidade_meia_impar", 13, 30),
    ("sai_sobra_inteira", 24, 48),              # segmento que começa na emenda: só a cauda
    ("sai_sobra_parcial", 24, 48),
    ("sai_sobra_parcial", 30, 34),              # só a cauda congelada
    ("sai_travado", 24, 48),                    # idem, com os limites travados
    ("sai_2x_parcial_impar", 24, 48),
    ("sai_meia_velocidade_inteira", 7, 30),     # abre no meio de um quadro do arquivo
]


@pytest.mark.parametrize("nome,de,ate", FAIXAS, ids=[f"{n}_{a}_{b}" for n, a, b in FAIXAS])
def test_janela_que_abre_ou_fecha_no_meio_da_fusao(tmp_path, nome, de, ate):
    caso = next(c for c in CASOS if c[0] == nome)
    obtidos = medir(_cenario([caso], faixa={"modo": modelo.MODO_FAIXA_IN_OUT, "inicio_s": _s(de), "fim_s": _s(ate)}), tmp_path)
    assert len(obtidos) == ate - de
    assert conferir(obtidos, caso, inicio=de) == []


def test_invertido_no_meio_de_duas_fusoes(tmp_path):
    """Entra e sai com fusão, com sobra parcial dos dois lados: cada ponta usa a sua sem mexer na outra."""
    fim = N_ARQUIVO - 5                         # sobram 5 quadros depois de `out`...
    ini = 3                                     # ...e 3 antes de `in`
    dur = fim - ini
    cor = {"type": "video", "track": "V1", "kind": "color_matte", "color": "#000000", "in": 0.0, "out": _s(CORTE)}
    cenario = _cenario([])
    cenario["sequencia"]["clips"] = [
        {**cor, "id": "cor1", "timeline_start": 0.0, "effects": _fx("out", "t1", MEIA)},
        {"id": "inv", "type": "video", "track": "V1", "video_id": 1, "reverse": True, "timeline_start": _s(CORTE),
         "in": _s(ini), "out": _s(fim), "effects": _fx("in", "t1", MEIA) + _fx("out", "t2", MEIA)},
        {**cor, "id": "cor2", "timeline_start": _s(CORTE + dur), "effects": _fx("in", "t2", MEIA)},
    ]
    numeros = medir(cenario, tmp_path)
    erros = []
    for q in range(CORTE - MEIA + 1, CORTE + dur + MEIA):
        certo = min(N_ARQUIVO - 1, max(0, fim - 1 - (q - CORTE)))
        if (numeros[q] or 0) != certo:          # no quadro 0 nenhum bit acende: a leitura vem vazia
            erros.append((q, numeros[q], certo))
    assert erros == []
