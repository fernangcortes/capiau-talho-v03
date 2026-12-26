"""Cada plano entra no quadro certo da timeline, com o quadro certo do arquivo (26/12/2026).

O defeito: a timeline anda a 29,97 exatos e o arquivo a 30000/1001, cada um com seu relógio. O começo do
plano era arredondado para o tique mais próximo do relógio do arquivo; quando caía DEPOIS do quadro da
timeline (29,97 a partir do quadro 500, foto em quase qualquer lugar), a composição ainda não tinha o que
mostrar: um quadro preto e o plano todo atrasado em um. As mídias trazem o número do quadro num código de barras.
"""
from __future__ import annotations

import math
import subprocess
from fractions import Fraction
from pathlib import Path
from typing import Any, Dict, List, Optional

import numpy as np
import pytest
from PIL import Image

from src.export.video_render import comando, modelo
from src.export.video_render import fade as curvas
from src.export.video_render import titulos as mod_titulos

from . import ajudantes
from .fontes import _codificar_video_barras, ler_codigo_barras

pytestmark = pytest.mark.needs_ffmpeg

DUR = 8                 # quadros de cada plano
ENTRADA = 20            # quadro do arquivo em que o plano começa

# timeline -> (fps gravado na sequência, taxa verdadeira do arquivo)
TAXAS = {
    "23,976": (23.976, Fraction(24000, 1001)), "24": (24.0, Fraction(24)), "25": (25.0, Fraction(25)),
    "29,97": (29.97, Fraction(30000, 1001)), "30": (30.0, Fraction(30)), "59,94": (59.94, Fraction(60000, 1001)),
}
# 400 e 1100 já saíam certos em 29,97; 600, 965, 999 e 1500 não. 2700 é a posição bem longe.
POSICOES = (400, 600, 965, 999, 1100, 1500, 2700)
VARIANTES = {"1x": (0, 1.0, False), "2x": (10, 2.0, False), "invertido": (20, 1.0, True)}   # desvio, velocidade, invertido


@pytest.fixture(scope="module", autouse=True)
def _cpu():
    with pytest.MonkeyPatch.context() as mp:
        mp.setattr("src.media.ffmpeg.get_hardware_settings", lambda *_a, **_k: ("cpu", "none"))
        yield


@pytest.fixture(scope="module")
def midia(tmp_path_factory):
    pasta, feitas = tmp_path_factory.mktemp("relogio_midia"), {}

    def _pegar(taxa: str, ext: str = "mp4", repetir: int = 0) -> Path:
        chave = (taxa, ext, repetir)
        if chave not in feitas:
            r = TAXAS[taxa][1]
            alvo = pasta / f"b{r.numerator}_{r.denominator}_{repetir}.{ext}"
            if repetir:          # arquivo comprido sem recodificar: o número recomeça a cada 120 quadros
                subprocess.run(["ffmpeg", "-v", "error", "-y", "-stream_loop", str(repetir), "-i", str(_pegar(taxa, ext)),
                                "-c", "copy", str(alvo)], check=True, capture_output=True)
            else:
                _codificar_video_barras(alvo, fonte_id=0, fps_str=f"{r.numerator}/{r.denominator}", n_quadros=120)
            feitas[chave] = alvo
        return feitas[chave]
    return _pegar


def _clipe(tipo: str, pos: int, fps: float, dur: int = DUR, **extra) -> Dict[str, Any]:
    c = {"id": f"{tipo}_{pos}", "type": "video", "track": "V1", "timeline_start": pos / fps, "in": 0.0, "out": dur / fps}
    c.update({"foto": {"type": "photo", "photo_id": 2}, "cor": {"kind": "color_matte", "color": "#ff8040"},
              "video": {"video_id": 1, "in": ENTRADA / fps, "out": (ENTRADA + dur) / fps},
              "titulo": {"type": "text", "track": "T1", "text": "x"}}[tipo])
    return {**c, **extra}


def _cauda(pos: int, fps: float) -> Dict[str, Any]:
    """Preto no fim, para o último plano medido também ter um quadro seguinte."""
    return _clipe("cor", pos, fps, color="#000000")


def _render(tmp_path: Path, fps: float, clipes, fonte: Optional[Path] = None, pistas=("V1",), faixa=None, recorte="") -> np.ndarray:
    cenario = {
        "id": "relogio", "fps": fps, "resolucao": [320, 180],
        "fontes": {"1": str(fonte) if fonte else "barras_2997.mp4", "2": "foto.png"},
        "sequencia": {"version": 2, "fps": fps, "width": 320, "height": 180, "clips": clipes,
                      "tracks": [{"id": p, "kind": "text" if p[0] == "T" else "video", "order": i} for i, p in enumerate(pistas)]},
        "pedido": {"kind": "master", "overrides": {"mute_audio": True},
                   "faixa": faixa and {"modo": modelo.MODO_FAIXA_IN_OUT, "inicio_s": faixa[0] / fps, "fim_s": faixa[1] / fps}},
    }
    arq = ajudantes.renderizar_cenario(cenario, tmp_path, com_titulos=False)["caminho"]
    altura = 20 if recorte else 180            # filme comprido: só a faixa do código de barras vai para a memória
    bruto = subprocess.run(["ffmpeg", "-v", "error", "-i", str(arq), "-vf", f"{recorte}format=rgb24", "-f", "rawvideo", "-"],
                           check=True, capture_output=True).stdout
    return np.frombuffer(bruto, np.uint8).reshape(-1, altura, 320, 3)


SO_CODIGO = "crop=320:20:0:0,"


def _numero(quadro: np.ndarray):
    return "preto" if quadro.max() < 20 else ler_codigo_barras(quadro)[0]


def _saiu(filme: np.ndarray, pos: int, dur: int = DUR) -> List[Any]:
    """Números do quadro anterior ao plano, dos quadros dele e do seguinte."""
    return [_numero(q) for q in filme[pos - 1:pos + dur + 1]]


# --- posição na timeline -----------------------------------------------------

@pytest.fixture(scope="module")
def filmes(midia, tmp_path_factory):
    """Um filme por taxa. Em cada posição, as três variantes em fila, com respiro preto entre elas."""
    prontos: Dict[str, np.ndarray] = {}

    def _filme(taxa: str) -> np.ndarray:
        if taxa not in prontos:
            fps = TAXAS[taxa][0]
            clipes = [_clipe("video", p + desvio, fps, speed=vel, reverse=rev, out=(ENTRADA + DUR * vel) / fps)
                      for p in POSICOES for desvio, vel, rev in VARIANTES.values()]
            clipes.append(_cauda(POSICOES[-1] + 30, fps))
            prontos[taxa] = _render(tmp_path_factory.mktemp("filme"), fps, clipes, midia(taxa), recorte=SO_CODIGO)
        return prontos[taxa]
    return _filme


@pytest.mark.parametrize("variante", VARIANTES)
@pytest.mark.parametrize("taxa", TAXAS)
def test_plano_entra_no_quadro_certo(filmes, taxa, variante):
    desvio, vel, rev = VARIANTES[variante]
    certo = [int(ENTRADA + DUR - 1 - k if rev else ENTRADA + k * vel) for k in range(DUR)]
    filme = filmes(taxa)
    assert {p: _saiu(filme, p + desvio) for p in POSICOES} == {p: ["preto", *certo, "preto"] for p in POSICOES}


@pytest.mark.parametrize("taxa,arquivo", [("30", "25"), ("30", "24"), ("29,97", "23,976"), ("24", "25")])
def test_material_de_outra_taxa_nao_abre_com_preto(midia, tmp_path, taxa, arquivo):
    fps, real = TAXAS[taxa]
    posicoes = range(100, 230, 11)
    filme = _render(tmp_path, fps, [_clipe("video", p, fps, **{"in": float(ENTRADA / TAXAS[arquivo][1]),
                    "out": float(ENTRADA / TAXAS[arquivo][1]) + DUR / fps}) for p in posicoes] + [_cauda(250, fps)], midia(arquivo), recorte=SO_CODIGO)
    # Um quadro do arquivo que começa até 2 ms depois do da timeline já vale como o da vez.
    aceitos = [{math.floor(ENTRADA + (k / real + folga) * TAXAS[arquivo][1]) for folga in (0, Fraction(3, 1000))} for k in range(DUR)]
    erros = {p: _saiu(filme, p)[:-1] for p in posicoes
             if filme[p - 1].max() >= 20 or any(_numero(filme[p + k]) not in aceitos[k] for k in range(DUR))}
    assert erros == {}


@pytest.mark.parametrize("taxa", ["24", "29,97"])
def test_arquivo_com_relogio_em_milissegundos(midia, tmp_path, taxa):
    """MKV e WebM só guardam milissegundos: 41,67 ms vira 42 e chegava depois do quadro da timeline."""
    fps = TAXAS[taxa][0]
    posicoes = range(100, 230, 11)
    filme = _render(tmp_path, fps, [_clipe("video", p, fps) for p in (0, *posicoes)] + [_cauda(250, fps)], midia(taxa, "mkv"), recorte=SO_CODIGO)
    certo = list(range(ENTRADA, ENTRADA + DUR))
    assert [_numero(q) for q in filme[:DUR]] == certo
    assert {p: _saiu(filme, p)[:-1] for p in posicoes} == {p: ["preto"] + certo for p in posicoes}


# --- ponto de entrada no arquivo ----------------------------------------------

@pytest.mark.parametrize("invertido", [False, True], ids=["direto", "invertido"])
@pytest.mark.parametrize("taxa", ["24", "29,97"])
def test_corte_bem_dentro_do_arquivo_usa_o_quadro_marcado(midia, tmp_path, taxa, invertido):
    """Mesma conta do outro lado: o corte no quadro 600 do arquivo saía do 601. O player mostra o 600."""
    fps = TAXAS[taxa][0]
    entradas = (0, 20, 400, 600, 625, 700)
    filme = _render(tmp_path, fps, [
        _clipe("video", 10 + 12 * i, fps, reverse=invertido, **{"in": e / fps, "out": (e + DUR) / fps})
        for i, e in enumerate(entradas)] + [_cauda(90, fps)], midia(taxa, repetir=6), recorte=SO_CODIGO)
    certo = {e: [(e + (DUR - 1 - k if invertido else k)) % 120 for k in range(DUR)] for e in entradas}
    assert {e: _saiu(filme, 10 + 12 * i)[1:-1] for i, e in enumerate(entradas)} == certo


# --- o que não é vídeo ---------------------------------------------------------

@pytest.mark.parametrize("mistura", ["normal", "screen"])
@pytest.mark.parametrize("tipo", ["foto", "cor", "video"])
@pytest.mark.parametrize("taxa", ["24", "29,97", "30"])
def test_foto_cor_e_mistura_ocupam_os_quadros_certos(midia, tmp_path, taxa, tipo, mistura):
    fps = TAXAS[taxa][0]
    posicoes = (13, 43, 97, 133, 600, 621)
    filme = _render(tmp_path, fps, [_clipe(tipo, p, fps, blend_mode=mistura) for p in posicoes], midia(taxa))
    no_ar = {p: [k for k in range(-2, DUR + 2) if p + k < len(filme) and filme[p + k][80:100, 150:170].max() > 40] for p in posicoes}
    assert no_ar == {p: list(range(DUR)) for p in posicoes}
    if tipo == "video":
        assert {p: _saiu(filme, p)[1:-1] for p in posicoes[:-1]} == {p: list(range(ENTRADA, ENTRADA + DUR)) for p in posicoes[:-1]}


@pytest.mark.parametrize("taxa", ["24", "29,97", "30", "59,94"])
def test_titulo_animado_mostra_cada_desenho_no_seu_quadro(tmp_path, monkeypatch, taxa):
    """Um desenho por quadro, sem navegador: a lista ffconcat é a de verdade."""
    fps = TAXAS[taxa][0]
    posicoes = (13, 43, 97, 133, 600, 621)
    desenhos = []
    for k in range(DUR):
        desenhos.append(tmp_path / f"d{k}.png")
        Image.new("RGBA", (320, 180), (80 + k * 20, 0, 0, 255)).save(desenhos[-1])

    class Gerador:
        avisos: List[str] = []

        def grupos(self, _clipe, _l, _a, _fps, ini, fim):
            return [{"png": desenhos[k], "n": 1, "mascara": None, "sigma": None} for k in range(ini, fim)]

    original = comando.montar_comando
    monkeypatch.setattr(comando, "montar_comando", lambda *a, **k: original(*a, **{
        **k, "titulos": lambda seq, esc, ini, fim: mod_titulos.preparar_titulos(seq, esc, ini, fim, Gerador(), tmp_path / "listas")}))
    filme = _render(tmp_path, fps, [_clipe("titulo", p, fps) for p in posicoes] + [_cauda(640, fps)], pistas=("T1", "V1"))
    ler = lambda q: None if q[90, 160, 0] < 40 else round((int(q[90, 160, 0]) - 80) / 20)   # noqa: E731
    certo = [None, *range(DUR), None]
    assert {p: [ler(filme[p + k]) for k in range(-1, DUR + 1)] for p in posicoes} == {p: certo for p in posicoes}


@pytest.mark.parametrize("mistura", ["normal", "screen"])
@pytest.mark.parametrize("curva,tensao", [("linear", 0.0), ("s_curve", 0.5)])
def test_camada_de_ajuste_nao_desloca_o_que_esta_embaixo(midia, tmp_path, curva, tensao, mistura):
    fps, pos, dur = TAXAS["29,97"][0], 611, 30
    fades = [{"type": "crossfade", "side": lado, "duration_s": 8 / fps, "curve": curva, "tension": tensao} for lado in ("in", "out")]
    ajuste = {"id": "adj_1", "type": "video", "kind": "adjustment", "track": "V2", "timeline_start": pos / fps, "in": 0.0,
              "out": dur / fps, "blend_mode": mistura, "effects": [{"type": "color", "brightness": 1.2, "contrast": 1, "saturation": 1}, *fades]}
    filme = _render(tmp_path, fps, [_clipe("video", pos - 5, fps, dur=50, **{"in": 10 / fps, "out": 60 / fps}), ajuste],
                    midia("29,97"), pistas=("V2", "V1"), recorte=SO_CODIGO)
    assert [_numero(q) for q in filme[pos - 6:pos + 45]] == ["preto", *range(10, 60)]


# --- máscara de fade -----------------------------------------------------------

CURVAS = [("linear", 0.0), ("linear", 0.5), ("s_curve", 0.0), ("exponential", 0.3), ("equal_power", 0.0)]


@pytest.mark.parametrize("curva,tensao", CURVAS)
@pytest.mark.parametrize("lados", [("in",), ("out",), ("in", "out")], ids="+".join)
def test_fade_segue_a_curva_do_player(tmp_path, lados, curva, tensao):
    """Fade de saída com curva, sem outro de entrada, simplesmente não acontecia no arquivo."""
    fps, total, d = 24.0, 40, 10
    efeitos = [{"type": "crossfade", "side": lado, "duration_s": d / fps, "curve": curva, "tension": tensao} for lado in lados]
    filme = _render(tmp_path, fps, [_clipe("cor", 0, fps, dur=total, color="#ffffff", effects=efeitos)])
    obtido = np.array([int(q[90, 160, 0]) for q in filme])
    certo = np.array([255 * curvas.fator_combinado(efeitos, k / fps, (total - k) / fps) for k in range(total)])
    assert np.abs(obtido - certo).max() <= 3, list(zip(obtido, certo.round()))


@pytest.mark.parametrize("lado,de", [("in", 0), ("in", 5), ("in", 18), ("in", 19), ("in", 30), ("out", 0), ("out", 19), ("out", 25)])
@pytest.mark.parametrize("curva,tensao", [("linear", 0.0), ("s_curve", 0.5)])
def test_in_out_aberto_no_meio_do_fade_nao_repete_quadro(midia, tmp_path, lado, de, curva, tensao):
    """Fade de 20 quadros num plano de 40; `de` é o primeiro quadro exportado."""
    from .test_fusao_invertida import ler_numero
    fps, total = TAXAS["29,97"][0], 40
    efeito = {"type": "crossfade", "side": lado, "duration_s": 20 / fps, "curve": curva, "tension": tensao}
    filme = _render(tmp_path, fps, [_clipe("video", 0, fps, dur=total, effects=[efeito])], midia("29,97"), faixa=(de, total))
    assert len(filme) == total - de
    numeros = [(k, ler_numero(q), ENTRADA + de + k) for k, q in enumerate(filme)]
    # Só o quadro em que o fade está em zero não tem número para ler.
    assert [x for x in numeros if x[1] != x[2] and not (x[1] is None and lado == "in" and de + x[0] <= 1)] == []
