"""Legenda de 42 caracteres por linha nunca quebra de novo no desenho (player e export).

O agrupamento entrega no maximo 2 linhas de 42 caracteres. O desenho (tituloRender.js,
o MESMO codigo do preview e do render do arquivo) tem de mostrar exatamente essas linhas.
Bug de 20/12/2026 (timeline 70, 84,7 s): a caixa da legenda e absoluta com left:50%, entao
o navegador so a deixava crescer ate a borda direita (960 px num quadro de 1920); a linha
"Mas a Amabel eu pensei mais um pouco nela," mede ~965 px em Inter 600 44 px e virava 2.

Mede no navegador de verdade: quantas linhas o texto ocupa e a largura da caixa.
"""
import pytest

from src.export.video_render import titulos

AMABEL = "Mas a Amabel eu pensei mais um pouco nela,\ntipo, porque ela tinha uma coisa de\u2014"
# 42 caracteres largos (maiusculas): pior caso realista de uma linha cheia
LARGA = "MAS A AMABEL EU PENSEI MAIS UM POUCO NELA,\nTIPO, PORQUE ELA TINHA UMA COISA DE"


def _navegador_ok():
    from src.navegador import navegador_utilizavel
    return navegador_utilizavel()


def _legenda(texto, posicao="centro", ancora="baixo"):
    # Mesmo estilo que legendaClipes.cuesParaClipes grava (preset subtitle_documentario)
    return {
        "id": "leg", "type": "text", "track": "T1", "timeline_start": 0.0, "in": 0.0, "out": 2.0,
        "text": texto, "fontFamily": "Inter", "fontSize": 44, "fontWeight": "600",
        "fontStyle": "normal", "color": "#ffffff", "backgroundColor": "transparent",
        "boxPadding": 0, "boxBorderRadius": 0, "strokeWidth": 3, "strokeColor": "#000000",
        "alignment": "center", "posX": 0, "posY": 42, "lineHeight": 1.2,
        "legenda": {"v": 1, "modo": "classica", "ancora": ancora, "posicao": posicao},
    }


_MEDIR = """async ([clip, larg, alt, escala]) => {
    const { montarElementoTitulo } = await import('./js/tituloRender.js');
    const palco = document.getElementById('palco');
    palco.style.width = `${larg}px`; palco.style.height = `${alt}px`;
    palco.innerHTML = '';
    const el = montarElementoTitulo(document, clip, 0, escala);
    palco.appendChild(el);
    const corpo = el.querySelector('.text-main-body');
    const rg = document.createRange(); rg.selectNodeContents(corpo);
    const topos = new Set([...rg.getClientRects()].map(r => Math.round(r.top)));
    const cs = getComputedStyle(el);
    const cv = document.createElement('canvas').getContext('2d');
    cv.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const linhas = clip.text.split('\\n');
    const caixa = el.getBoundingClientRect();
    return {
        linhas_desenhadas: topos.size,
        largura_caixa: caixa.width,
        maior_linha_px: Math.max(...linhas.map(l => cv.measureText(l).width)),
        esq: caixa.left, dir: caixa.right, palco: larg,
    };
}"""


@pytest.fixture(scope="module")
def pagina(tmp_path_factory):
    if not _navegador_ok():
        pytest.skip("playwright/Edge/Chrome indisponivel")
    pasta = tmp_path_factory.mktemp("leg_largura")
    with titulos.GeradorTitulos(pasta) as g:
        # Abre render_titulos.html e carrega a Inter 600 (o mesmo caminho do export)
        g.grupos(_legenda(AMABEL), 1920, 1080, 24.0, 0, 1)
        yield g._pagina


@pytest.mark.parametrize("texto", [AMABEL, LARGA], ids=["amabel", "maiusculas"])
@pytest.mark.parametrize("posicao", ["centro", "esq", "dir", "topo"])
@pytest.mark.parametrize("larg,alt,escala", [
    (1920, 1080, 1.0),        # render do arquivo
    (960, 540, 0.5),          # monitor do player
    (480, 270, 0.25),         # monitor pequeno
], ids=["export", "player960", "player480"])
def test_legenda_42x2_nao_quebra_de_novo(pagina, texto, posicao, larg, alt, escala):
    r = pagina.evaluate(_MEDIR, [_legenda(texto, posicao), larg, alt, escala])
    assert r["linhas_desenhadas"] == 2, r
    # a caixa comporta a linha mais larga (tolerancia de arredondamento subpixel)
    assert r["largura_caixa"] + 0.5 >= r["maior_linha_px"], r
    # e continua inteira dentro do quadro
    assert r["esq"] >= -0.5 and r["dir"] <= r["palco"] + 0.5, r


def test_legenda_longa_demais_ainda_quebra_dentro_do_quadro(pagina):
    """Texto editado a mao maior que o quadro: quebra em 90% da largura, nao vaza."""
    longa = " ".join(["palavra"] * 40)
    r = pagina.evaluate(_MEDIR, [_legenda(longa), 1920, 1080, 1.0])
    assert r["linhas_desenhadas"] >= 2, r
    assert r["largura_caixa"] <= 0.9 * 1920 + 0.5, r
    assert r["esq"] >= -0.5 and r["dir"] <= 1920.5, r
