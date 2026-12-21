"""Refino dos tempos das palavras do ASR pela voz do áudio (Estágio 4B).

O ASR às vezes entrega tempos errados de dois jeitos que a legenda herda:

1. **Colapso**: várias palavras seguidas espremidas em ~20 ms cada ("de uma história de atriz"
   inteiro em 0,26 s), quando a fala real dura mais de um segundo.
2. **Início no silêncio**: a palavra começa antes da voz ("Porque" 0,38 s antes; o "E" numa pausa
   de 0,5 s antes do "eu"). A legenda aparece antes de a pessoa falar.

Este módulo é puro (sem I/O): recebe as palavras e o envelope de energia em dB a cada 10 ms
(`calcular_energia_db_10ms`) e devolve cópias com os tempos ajustados. Os tempos originais ficam em
`start_time_asr`/`end_time_asr` e o motivo em `tempo_refinado`. Regras de segurança:

- só **atrasa** inícios (nunca adianta): o erro medido é sempre a legenda antes da voz;
- só age onde a voz se distingue bem do fundo (contraste local p90 − p10 ≥ 15 dB);
- uma palavra inteira no silêncio só é movida se a voz começar colada na palavra seguinte e se
  ela não terminar com pontuação (pontuação = fim da frase anterior, não começo da seguinte).
"""
from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Sequence, Tuple

import numpy as np

PASSO_S = 0.01

# Máscara de voz
MARGEM_VOZ_DB = 10.0          # voz forte = energia > piso local (p10) + margem
MARGEM_VOZ_FRACA_DB = 6.0     # voz fraca, aceita só colada a um trecho de voz forte
JANELA_PISO_S = 4.0           # piso e contraste medidos em ±4 s
CONTRASTE_MIN_DB = 15.0       # abaixo disso a região é "sem confiança" e nada é mexido
FECHAR_BURACO_S = 0.08        # oclusões de consoante (p, t, k) dentro da palavra
ILHA_MIN_S = 0.06             # estalos/respiros isolados não contam como voz

# Colapso
DUR_COLAPSO_S = 0.04          # palavra com até 40 ms é suspeita de colapso
MIN_COLAPSADAS = 3            # 3+ seguidas = colapso
JANELA_MAX_COLAPSO_S = 6.0

# Início na voz
SILENCIO_MIN_INICIO_S = 0.10  # só vale a pena mover se a voz vier ≥ 100 ms depois
BUSCA_MAX_INICIO_S = 0.80
ANTECIPACAO_S = 0.03          # legenda ~1 quadro antes da voz (padrão de legendagem)
COLADA_NA_SEGUINTE_S = 0.15
FRACAO_FORTE_MAX_SEM_VOZ = 0.20  # palavra falada é quase toda voz forte; cauda/silêncio não


def _ini(p: Dict[str, Any]) -> float:
    return float(p.get("start_time", p.get("start", 0.0)) or 0.0)


def _fim(p: Dict[str, Any]) -> float:
    s = _ini(p)
    return float(p.get("end_time", p.get("end", s)) or s)


def _letras(p: Dict[str, Any]) -> int:
    txt = str(p.get("word") or p.get("text") or "")
    return len(re.sub(r"[\W_]+", "", txt, flags=re.UNICODE))


def _termina_com_pontuacao(p: Dict[str, Any]) -> bool:
    txt = str(p.get("word") or p.get("text") or "").strip()
    return bool(re.search(r"[.,;:!?…]['\")»”]*$", txt))


def _falante(p: Dict[str, Any]) -> str:
    return str(p.get("speaker_id") or "").strip()


def _mesmo_falante(a: Dict[str, Any], b: Dict[str, Any]) -> bool:
    fa, fb = _falante(a), _falante(b)
    if not fa or not fb:
        return True
    return fa == fb


def _preencher_runs(mask: np.ndarray, valor: bool, max_len: int, so_internos: bool) -> np.ndarray:
    """Inverte runs de `valor` com comprimento <= max_len (internos = cercados pelo valor oposto)."""
    out = mask.copy()
    n = out.size
    i = 0
    while i < n:
        if out[i] == valor:
            j = i
            while j < n and out[j] == valor:
                j += 1
            interno = i > 0 and j < n
            if (j - i) <= max_len and (interno or not so_internos):
                out[i:j] = not valor
            i = j
        else:
            i += 1
    return out


def mascara_voz(
    energia_db_10ms: np.ndarray,
    passo_s: float = PASSO_S,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Retorna `(voz, forte, confiavel)` por quadro de 10 ms.

    `voz` é a fala (com histerese, buracos curtos fechados e estalos removidos); `forte` marca os
    quadros acima de piso + 10 dB, que toda palavra realmente falada tem.

    O piso (p10) e o contraste (p90 − p10) são locais, em blocos de 1 s com janela de ±4 s,
    para aguentar ruído de fundo que muda ao longo da entrevista.
    """
    en = np.asarray(energia_db_10ms, dtype=np.float32)
    n = int(en.size)
    if n == 0:
        vazio = np.zeros(0, dtype=bool)
        return vazio, vazio, vazio
    bloco = max(1, int(round(1.0 / passo_s)))
    meia = max(1, int(round(JANELA_PISO_S / passo_s)))
    n_blocos = (n + bloco - 1) // bloco
    pisos = np.empty(n_blocos, dtype=np.float32)
    contrastes = np.empty(n_blocos, dtype=np.float32)
    for b in range(n_blocos):
        c = b * bloco + bloco // 2
        jan = en[max(0, c - meia): min(n, c + meia)]
        p10, p90 = np.percentile(jan, [10, 90])
        pisos[b] = p10
        contrastes[b] = p90 - p10
    idx_bloco = np.minimum(np.arange(n) // bloco, n_blocos - 1)
    piso = pisos[idx_bloco]
    confiavel = contrastes[idx_bloco] >= CONTRASTE_MIN_DB
    # Histerese: voz forte (+10 dB) puxa os quadros fracos (+6 dB) colados a ela. Assim o começo
    # baixinho da fala ("es" de "estamos", fricativas) conta como voz, mas ruído solto não.
    forte = en > (piso + MARGEM_VOZ_DB)
    fraco = en > (piso + MARGEM_VOZ_FRACA_DB)
    voz = np.zeros(n, dtype=bool)
    i = 0
    while i < n:
        if fraco[i]:
            j = i
            while j < n and fraco[j]:
                j += 1
            if forte[i:j].any():
                voz[i:j] = True
            i = j
        else:
            i += 1
    voz = _preencher_runs(voz, False, int(round(FECHAR_BURACO_S / passo_s)), so_internos=True)
    voz = _preencher_runs(voz, True, int(round(ILHA_MIN_S / passo_s)) - 1, so_internos=False)
    return voz, forte & voz, confiavel


class _Eixo:
    """Converte tempo absoluto (s) <-> índice de quadro da energia."""

    def __init__(self, n: int, offset_s: float, passo_s: float):
        self.n = n
        self.offset_s = offset_s
        self.passo_s = passo_s

    def q(self, t: float) -> int:
        return int(np.floor((t - self.offset_s) / self.passo_s + 1e-6))

    def t(self, q: int) -> float:
        return self.offset_s + q * self.passo_s

    def dentro(self, t: float) -> bool:
        return 0 <= self.q(t) < self.n


def _fracao_voz(voz: np.ndarray, eixo: _Eixo, a: float, b: float) -> float:
    qa, qb = max(0, eixo.q(a)), min(eixo.n, max(eixo.q(a) + 1, eixo.q(b)))
    if qb <= qa:
        return 0.0
    return float(voz[qa:qb].mean())


def _marcar(p: Dict[str, Any], s: float, e: float, motivo: str) -> None:
    if "start_time_asr" not in p:
        p["start_time_asr"] = _ini(p)
        p["end_time_asr"] = _fim(p)
    p["start_time"] = round(float(s), 3)
    p["end_time"] = round(float(max(e, s)), 3)
    p["tempo_refinado"] = motivo


def _redistribuir_colapsos(
    out: List[Dict[str, Any]], voz: np.ndarray, conf: np.ndarray, eixo: _Eixo, ajustes: List[Dict[str, Any]]
) -> set:
    tocados: set = set()
    n = len(out)
    i = 0
    while i < n:
        if i in tocados or (_fim(out[i]) - _ini(out[i])) > DUR_COLAPSO_S:
            i += 1
            continue
        j = i
        while (
            j < n
            and j not in tocados
            and (_fim(out[j]) - _ini(out[j])) <= DUR_COLAPSO_S
            and _mesmo_falante(out[i], out[j])
        ):
            j += 1
        if (j - i) < MIN_COLAPSADAS:
            i = j
            continue
        a = i
        # Inclui à esquerda palavras coladas ao bloco que estão no silêncio ("de" na pausa), menos
        # as que terminam com pontuação ("né?"): essas fecham a frase anterior.
        while (
            a > 0
            and (a - 1) not in tocados
            and _mesmo_falante(out[a - 1], out[i])
            and abs(_ini(out[a]) - _fim(out[a - 1])) <= 0.02
            and not _termina_com_pontuacao(out[a - 1])
            and _fracao_voz(voz, eixo, _ini(out[a - 1]), _fim(out[a - 1])) < 0.3
        ):
            a -= 1
        L = _ini(out[a])
        R = _ini(out[j]) if j < n else _fim(out[j - 1]) + 2.0
        R = min(R, L + JANELA_MAX_COLAPSO_S, eixo.t(eixo.n))
        qa, qb = max(0, eixo.q(L)), min(eixo.n, eixo.q(R))
        idx = np.where(voz[qa:qb])[0] + qa if qb > qa else np.array([], dtype=int)
        grupo = list(range(a, j))
        if (idx.size == 0 or idx.size * eixo.passo_s < 0.05 * len(grupo)
                or not bool(conf[qa:qb].mean() >= 0.5)):
            i = j
            continue
        pesos = np.array([max(1, _letras(out[k])) + 1 for k in grupo], dtype=np.float64)
        acum = np.concatenate([[0.0], np.cumsum(pesos)]) / pesos.sum() * idx.size
        novos: List[Tuple[float, float]] = []
        for pos in range(len(grupo)):
            k0 = min(int(np.floor(acum[pos] + 1e-9)), idx.size - 1)
            k1 = max(k0 + 1, min(int(np.ceil(acum[pos + 1] - 1e-9)), idx.size))
            novos.append((eixo.t(int(idx[k0])), eixo.t(int(idx[k1 - 1]) + 1)))
        for pos, k in enumerate(grupo):
            s_ant, e_ant = _ini(out[k]), _fim(out[k])
            s_novo, e_novo = novos[pos]
            if pos + 1 < len(novos):
                e_novo = min(e_novo, novos[pos + 1][0])  # sem sobreposição entre vizinhas
            _marcar(out[k], s_novo, e_novo, "COLAPSO_REDISTRIBUIDO")
            tocados.add(k)
            ajustes.append({"indice": k, "motivo": "COLAPSO_REDISTRIBUIDO",
                            "de": [round(s_ant, 3), round(e_ant, 3)],
                            "para": [out[k]["start_time"], out[k]["end_time"]]})
        i = j
    return tocados


def _ancorar_inicios(
    out: List[Dict[str, Any]], voz: np.ndarray, forte: np.ndarray, conf: np.ndarray, eixo: _Eixo,
    ajustes: List[Dict[str, Any]], tocados: set,
) -> None:
    """Leva ao início da voz as palavras que começam no silêncio.

    Caso A: começa no silêncio e a voz começa DENTRO da palavra ("Porque" 0,38 s antes) → o início
    vai para a voz. Caso B: no máximo 20% da palavra é voz forte e ela está no silêncio ou na
    cauda da voz da palavra anterior (não numa voz baixinha que começa nela) e, depois de um silêncio real, a voz recomeça colada na palavra
    seguinte ("E" 0,6 s antes do "eu") → a palavra vai para esse recomeço e divide o trecho com a
    seguinte, se precisar.
    """
    n = len(out)
    min_q = int(round(SILENCIO_MIN_INICIO_S / eixo.passo_s))
    max_q = int(round(BUSCA_MAX_INICIO_S / eixo.passo_s))

    def _registrar(k: int, s_novo: float, e_novo: float) -> None:
        s_ant, e_ant = _ini(out[k]), _fim(out[k])
        _marcar(out[k], s_novo, e_novo, "INICIO_NA_VOZ")
        tocados.add(k)
        ajustes.append({"indice": k, "motivo": "INICIO_NA_VOZ",
                        "de": [round(s_ant, 3), round(e_ant, 3)],
                        "para": [out[k]["start_time"], out[k]["end_time"]]})

    for i in range(n):
        if i in tocados:
            continue
        s, e = _ini(out[i]), _fim(out[i])
        qs, qe = eixo.q(s), max(eixo.q(s) + 1, eixo.q(e))
        if qs < 0 or qe > eixo.n or not conf[qs]:
            continue
        fim_busca = min(eixo.n, qs + max_q + 1)

        # Caso A: silêncio no começo da palavra e voz antes do fim dela.
        if not voz[qs: qs + 3].any():
            prox = np.where(voz[qs:fim_busca])[0]
            if prox.size and prox[0] >= min_q:
                o = eixo.t(qs + int(prox[0]))
                if o < e - ANTECIPACAO_S:
                    _registrar(i, max(s, o - ANTECIPACAO_S), e)
                    continue

        # Caso B: (quase) nenhuma voz forte dentro da palavra. Palavra com pontuação no fim ("Bi,",
        # "inclusive,") fecha a frase ANTERIOR: o ASR a jogou no silêncio depois da fala dela, e
        # empurrá-la para a voz seguinte atrasaria a palavra seguinte. Essas ficam como estão.
        if (
            i + 1 >= n
            or (i + 1) in tocados
            or not _mesmo_falante(out[i], out[i + 1])
            or _termina_com_pontuacao(out[i])
            or float(forte[qs:qe].mean()) > FRACAO_FORTE_MAX_SEM_VOZ
        ):
            continue
        # Se há voz no começo da palavra, ela tem de ser a cauda da ANTERIOR (o trecho de voz começou
        # antes da anterior começar). Voz que nasce na própria palavra é ela falada baixinho ("alguns").
        if voz[qs]:
            if i == 0:
                continue
            r = qs
            while r > 0 and voz[r - 1]:
                r -= 1
            if r > eixo.q(_ini(out[i - 1])) + 2:
                continue
        # Fim dessa cauda, depois silêncio real.
        q = qs
        while q < fim_busca and voz[q]:
            q += 1
        q_sil = q
        while q < fim_busca and not voz[q]:
            q += 1
        if q >= fim_busca or (q - q_sil) < min_q or q < qe:
            continue
        o = eixo.t(q)
        seg = out[i + 1]
        s_seg, e_seg = _ini(seg), _fim(seg)
        if not (o <= s_seg + COLADA_NA_SEGUINTE_S and o < e_seg):
            continue
        s_novo = max(s, o - ANTECIPACAO_S)
        e_novo = min(s_novo + (e - s), s_seg)
        if e_novo < s_novo + 0.03:
            # A voz começa junto com a seguinte: as duas dividem o trecho da seguinte.
            li, ls = max(1, _letras(out[i])), max(1, _letras(seg))
            e_novo = s_novo + (e_seg - s_novo) * li / (li + ls)
            _registrar(i + 1, e_novo, e_seg)
        _registrar(i, s_novo, e_novo)


def refinar_tempos_palavras(
    palavras: Sequence[Dict[str, Any]],
    energia_db_10ms: Optional[np.ndarray],
    offset_s: float = 0.0,
    passo_s: float = PASSO_S,
) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Devolve `(palavras_refinadas, ajustes)`; `palavras` de entrada não é alterada.

    `offset_s` é o instante da fonte no quadro 0 da energia (extração com `-ss`).
    Sem energia (ou curta demais), devolve cópias sem mudança.
    """
    out = [dict(p) for p in palavras]
    ajustes: List[Dict[str, Any]] = []
    if energia_db_10ms is None or len(energia_db_10ms) < 50 or not out:
        return out, ajustes
    voz, forte, conf = mascara_voz(np.asarray(energia_db_10ms), passo_s=passo_s)
    eixo = _Eixo(int(voz.size), float(offset_s), float(passo_s))
    tocados = _redistribuir_colapsos(out, voz, conf, eixo, ajustes)
    _ancorar_inicios(out, voz, forte, conf, eixo, ajustes, tocados)
    ajustes.sort(key=lambda a: a["indice"])
    return out, ajustes
