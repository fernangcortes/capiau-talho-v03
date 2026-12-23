"""Efeitos de imagem do Kdenlive (posição, zoom, brilho, contraste, desfoque) nos do Talho.

Geometria: o "Transformar" do Kdenlive (`qtblend`) encaixa a imagem num retângulo em pixels do
quadro; o Talho encaixa no quadro e depois aplica escala e deslocamento (% do quadro, a partir
do centro). Cor: cada filtro é uma reta `a * i + d` sobre o canal RGB, e o Talho tem duas em
sequência: brilho (`kb * i`) e contraste (gira em 127,5). Só stdlib.
"""
import re
from functools import lru_cache
from math import cos, radians, sin
from typing import Any, Callable, Dict, List, Optional, Tuple

EFEITOS = {"qtblend", "brightness", "frei0r.brightness", "frei0r.contrast0r", "avfilter.gblur"}
FATOR_SIGMA = 1.05  # sigma = 1,05 x blur: FATOR_SIGMA_DESFOQUE de video_render/titulos.py

Pontos = List[Tuple[int, List[float]]]


def ler_pontos(texto: str, quadros: Callable[[str], int], tela: Tuple[int, int]) -> Pontos:
    """Animação do MLT ("tempo=x y w h o;...") em (quadro, números). `%` vale sobre a tela."""
    saida = []
    for parte in (texto or "").split(";"):
        tempo, igual, valor = parte.rpartition("=")
        nums = [float(n) * (tela[i % 2] / 100 if pct and i < 4 else 1.0)
                for i, (n, pct) in enumerate(re.findall(r"(-?\d+(?:\.\d+)?(?:e-?\d+)?)(%?)", valor))]
        if nums:
            saida.append((quadros(re.sub(r"[^\d:.,-].*$", "", tempo.strip())) if igual else 0, nums))
    return sorted(saida, key=lambda p: p[0] if p[0] >= 0 else float("inf"))  # -1 = último quadro


def no_quadro(pontos: Pontos, quadro: float) -> List[float]:
    """Valor no quadro; antes do primeiro ponto e depois do último, o da ponta."""
    if quadro <= pontos[0][0]:
        return pontos[0][1]
    for (a, va), (b, vb) in zip(pontos, pontos[1:]):
        if quadro <= b:
            return [x + (y - x) * (quadro - a) / ((b - a) or 1) for x, y in zip(va, vb)]
    return pontos[-1][1]


def muda(pontos: Pontos, ini: int, fim: int) -> bool:
    valores = [no_quadro(pontos, q) for q in (ini, fim - 1, *(q for q, _ in pontos if ini < q < fim))]
    return any(abs(x - y) > 1e-3 for v in valores for x, y in zip(v, valores[0]))


def enquadrar(rect: List[float], giro: float, no_centro: bool, proporcao: float, tela: Tuple[int, int]) -> Dict[str, float]:
    """{"scale", "x", "y", "rotation", "opacity"} do Talho para o retângulo do Kdenlive."""
    x, y, w, h, opacidade = (list(rect) + [1.0])[:5]
    larg, alt = tela
    cx, cy = w / 2, h / 2
    if giro and not no_centro:  # projeto antigo: gira em torno do canto de cima, à esquerda
        a = radians(giro)
        cx, cy = cx * cos(a) - cy * sin(a), cx * sin(a) + cy * cos(a)
    escala = min(w / proporcao, h) / min(larg / proporcao, alt)
    return {"scale": round(max(escala, 0.001), 4), "x": round(((x + cx) / larg - 0.5) * 100, 3),
            "y": round(((y + cy) / alt - 0.5) * 100, 3), "rotation": round(giro, 3),
            "opacity": round(min(1.0, max(0.0, opacidade)), 4)}


def reta_do_filtro(nome: str, valor: float) -> Tuple[float, float]:
    """(a, d) de `a * i + d`, com i de 0 a 255. As contas são as do código do frei0r e do MLT."""
    if nome == "brightness":
        return max(0.0, valor), 0.0
    k = int((valor - 0.5) * 512) / 256
    if nome == "frei0r.contrast0r":
        return 1 + k, -128 * k
    return (1 + k, 0.0) if k < 0 else (1 - k, 256 * k)


@lru_cache(maxsize=256)
def brilho_e_contraste(a: float, d: float) -> Tuple[float, float, float]:
    """(brightness, contrast) do Talho, de -100 a 100, mais próximos de `a * i + d`, e o erro médio (0 a 255)."""
    def limitar(v):
        return min(255.0, max(0.0, v))

    def erro(kb, kc):
        return sum(abs(limitar(kc * limitar(kb * i) + 127.5 * (1 - kc)) - limitar(a * i + d)) for i in range(0, 256, 15)) / 18

    kc = 1 - d / 127.5
    exatos = [(a / kc, kc)] if kc > 0.01 else []
    grade = [(b / 50, c / 50) for b in range(0, 101) for c in range(0, 101)]
    kb, kc = min(exatos + (grade if not exatos or erro(*exatos[0]) > 1 else []), key=lambda p: erro(*p))
    brilho, contraste = (round(min(100.0, max(-100.0, (k - 1) * 100)), 1) + 0.0 for k in (kb, kc))
    return brilho, contraste, erro(1 + brilho / 100, 1 + contraste / 100)


def converter(filtros: List[Tuple[str, Dict[str, str]]], ini: int, fim: int, *, foto: bool, proporcao: float,
              tela: Tuple[int, int], quadros: Callable[[str], int]) -> Tuple[List[Dict[str, Any]], int, List[str]]:
    """(efeitos do Talho, quantos filtros viraram efeito, avisos), na ordem em que o Kdenlive aplica.

    `ini` e `fim` são os quadros da mídia que aparecem. Movimento só existe em foto (Ken Burns);
    em vídeo e título fica o enquadramento que dura mais.
    """
    efeitos: List[Dict[str, Any]] = []
    avisos: List[str] = []
    geo: Optional[Dict[str, float]] = None
    feitos, a, d, sigma = 0, 1.0, 0.0, 0.0
    for nome, f in filtros:
        if nome == "qtblend":
            pontos = ler_pontos(f.get("rect", ""), quadros, tela) or [(0, [0.0, 0.0, *map(float, tela), 1.0])]
            giros = ler_pontos(f.get("rotation", ""), quadros, tela) or [(0, [0.0])]
            w, h = (pontos[0][1] + [0.0] * 4)[2:4]
            esticado = f.get("distort") == "1" and h and abs(w / h / proporcao - 1) > 0.01
            if geo or esticado or min(w, h) <= 0 or f.get("compositing", "0") not in ("", "0"):
                continue  # segundo Transformar, imagem esticada ou modo de mesclagem

            def em(q):
                return enquadrar(no_quadro(pontos, q), no_quadro(giros, q)[0], f.get("rotate_center") == "1", proporcao, tela)

            anima = muda(pontos, ini, fim) or muda(giros, ini, fim)
            if not anima:
                geo = em(ini)
            elif foto:
                de, para = em(ini), em(fim)
                meio = {q: em(q) for q, _ in pontos if ini < q < fim - 1}
                if any(abs(m[k] - de[k] - (para[k] - de[k]) * (q - ini) / (fim - ini)) > t
                       for q, m in meio.items() for k, t in (("scale", 0.01), ("x", 1.0), ("y", 1.0))):
                    avisos.append("{n} foto(s) tinham um movimento com paradas; entrou um movimento contínuo do começo ao fim.")
                efeitos.append({"type": "ken_burns", "preset": "zoomIn" if para["scale"] >= de["scale"] else "zoomOut",
                                "easing": "linear", "disabled": False,
                                **{lado: {k: v[k] for k in ("scale", "x", "y")} for lado, v in (("from", de), ("to", para))}})
                geo = {**de, "scale": 1.0, "x": 0.0, "y": 0.0}
            else:
                marcos = sorted({ini, fim, *(q for q, _ in pontos if ini < q < fim)})
                p, q = max(zip(marcos, marcos[1:]), key=lambda t: t[1] - t[0])
                geo = em((p + q) / 2)
                avisos.append("{n} clipe(s) tinham posição ou zoom animado; entrou um enquadramento fixo.")
        elif nome == "avfilter.gblur":
            if f.get("av.planes", "7") not in ("7", "15"):
                continue
            eixos = [no_quadro(p, (ini + fim) / 2)[0] for p in
                     (ler_pontos(f.get(k, ""), quadros, tela) for k in ("av.sigma", "av.sigmaV")) if p]
            kb = next((e for e in efeitos if e["type"] == "ken_burns"), None)
            zoom = (kb["from"]["scale"] + kb["to"]["scale"]) / 2 if kb else geo["scale"] if geo else 1.0
            sigma += sum(eixos) / len(eixos) / zoom if eixos else 0.0  # o Talho desfoca antes do zoom
        else:
            chave = {"brightness": "level", "frei0r.brightness": "Brightness"}.get(nome, "Contrast")
            pontos = ler_pontos(f.get(chave, ""), quadros, tela)
            if not pontos:
                continue
            if muda(pontos, ini, fim):
                avisos.append("{n} clipe(s) tinham brilho ou contraste animado; entrou o valor do meio.")
            a1, d1 = reta_do_filtro(nome, no_quadro(pontos, (ini + fim) / 2)[0])
            a, d = a * a1, d * a1 + d1
        feitos += 1
    if geo and geo != {"scale": 1.0, "x": 0.0, "y": 0.0, "rotation": 0.0, "opacity": 1.0}:
        # Sem giro, `rotation` fica de fora: 0 anularia a orientação do vídeo de celular
        efeitos.insert(0, {"type": "transform", "disabled": False, **{k: v for k, v in geo.items() if k != "rotation" or v}})
    if (a, d) != (1.0, 0.0) or sigma:
        brilho, contraste, erro = brilho_e_contraste(round(a, 5), round(d, 3))
        if erro > 5:
            avisos.append("{n} clipe(s) com brilho muito alto ficaram com a luz parecida, não igual.")
        efeitos.append({"type": "color", "brightness": brilho, "contrast": contraste, "saturation": 100, "hue": 0,
                        "sepia": 0, "grayscale": 0, "blur": round(sigma / FATOR_SIGMA, 2), "disabled": False})
    return efeitos, feitos, avisos


def mover_titulo(estilo: Dict[str, Any], tf: Dict[str, Any], tela: Tuple[int, int]) -> None:
    """Aplica um `transform` do Talho ao estilo de um título (posição do bloco, escala e giro)."""
    larg, alt = tela
    dx, dy = estilo["posX"] * larg / 100 * tf["scale"], estilo["posY"] * alt / 100 * tf["scale"]
    g = radians(tf.get("rotation", 0.0))
    estilo["posX"] = round((dx * cos(g) - dy * sin(g)) / larg * 100 + tf["x"], 2)
    estilo["posY"] = round((dx * sin(g) + dy * cos(g)) / alt * 100 + tf["y"], 2)
    estilo.update(scale=tf["scale"], rotation=tf.get("rotation", 0), opacity=tf["opacity"])
