"""Grafo de AUDIO do render: cadeia por clipe + mixagem por pista (pacote B).

CONTRATO E2 (src/ui/js/audioCadeia.js, `topologiaCadeia`) - ordem FECHADA:

    fonte -> volume (com reforco) -> hpf -> low -> mid -> high -> gate -> comp -> makeup -> destino

e blocos desligados simplesmente SAEM da lista (nao viram filtro identidade):

    hpf          so com audio_eq ativo E hpf > 0        (hpf 0 = desligado na tela)
    low/mid/high so com audio_eq ativo                  (ganho 0 = neutro: sai tambem,
                                                         ver _filtros_eq)
    gate         so com audio_dynamics ativo E gate_db > -90   (-90 = desligado)
    comp         so com audio_dynamics ativo E comp_ratio > 1  (ratio 1 = transparente)
    makeup       ganho 0 dB e identidade: filtro omitido

AS TRES REGRAS QUE ESTE MODULO EXISTE PARA NAO ERRAR
----------------------------------------------------
1. P3 - audio NAO sai de pista de video. Os <video> do player levam
   `el.muted = true` (player.js:1925 e 2051); TODO o som vem das pistas
   kind:"audio" (syncAudioTracks, player.js:2285), tocadas pelo clipe parceiro
   (`link_id`) que aponta para a MESMA midia. Iterar tambem sobre as pistas de
   video dobraria o audio inteiro. Aqui a unica fonte de clipes e
   `Sequencia.pistas_audio()`.

2. O fade vem ANTES da cadeia de EQ/dinamica, nao depois. Na tela o ganho da
   entrada do grafo e `clamp(pista.volume x volume.do.clipe x fator de fade,
   0, max(1, volume.do.clipe))` (`el.volume` + no `reforco`) e atua ANTES do grafo WebAudio (comentario
   em player.js:2406: "el.volume atua ANTES do grafo e nao e duplicado"). O
   fade ENTRA no gate e no compressor; po-lo no fim muda como a dinamica reage.

3. O WAV tratado (`audio_render` status ready) comeca em ZERO e contem SOMENTE
   o trecho [in,out] da fonte. Trocar a referencia sem zerar os dois ranges toca
   o trecho errado (o player faz `baseFonte = tratado ? 0 : cut.in` em
   player.js:2345). Aqui a troca acontece ao montar as ENTRADAS (ss/t devolvidos
   em "entradas"); a string do filtro e identica nos dois casos. E quando um
   recorte da regra P4 perdeu o comeco, o offset dentro do WAV avanca o mesmo
   tanto que o player avancaria na tela (ver `_recortes_da_pista`).

PUREZA
------
Nenhuma funcao abre arquivo, chama subprocesso ou consulta banco. Os unicos
caminhos que aparecem aqui chegam PRONTOS por callback, injetados pelo pacote C:

    resolver_midia(clipe)   -> str|None   caminho da midia ORIGINAL do clipe
                                           (midia.py resolve original/proxy)
    resolver_tratado(clipe) -> Path|None  caminho do WAV tratado, JA validado no
                                           disco (mesma semantica de
                                           `_bloco_audio_tratado` em
                                           src/export/otio_export.py: bloco
                                           ready + arquivo existente; caso
                                           contrario None e o render segue no
                                           ORIGINAL - apontar para arquivo
                                           sumido e pior que nao tratar)

Nos testes passamos lambda; nada toca no sistema de arquivos por conta propia.

DIVERGENCIAS DE PARIDADE CONHECIDAS (medidas; ver scratch/render_agentes/audio_b/)
-----------------------------------------------------------------------------------
- Joelho do compressor: o DynamicsCompressorNode usa joelho de 30 dB; o
  acompressor do ffmpeg aceita no maximo 8. Implementa-se knee=8 e a diferenca
  fica VISIVEL no banner de fidelidade (medicao 5 do relatorio).
- Detector do gate: o worklet decide pelo pico de cada BLOCO de 128 amostras;
  o agate decide por amostra. Medicao 4 do relatorio quantifica.
"""
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from src.export.ir_timeline import NIVEL_MAXIMO_CLIPE

from . import automacao
from . import fade
from . import modelo

# ---------------------------------------------------------------------------
# Limites copiados DE _efeitosAudioAoVivo (player.js:5254-5275). Mudar qualquer
# um deles cria divergencia silenciosa com a tela.
# ---------------------------------------------------------------------------
HPF_MAX_HZ = 20000.0
EQ_GAIN_MIN_DB = -12.0
EQ_GAIN_MAX_DB = 12.0
GATE_DB_MIN = -90.0          # clamp inferior...
GATE_DB_DESLIGADO = -90.0    # ...e o valor que desliga o bloco na topologia
COMP_RATIO_MIN = 1.0         # ratio 1 = compressor transparente (sai da cadeia)
COMP_RATIO_MAX = 20.0
COMP_THRESH_MIN_DB = -60.0
COMP_THRESH_MAX_DB = 0.0
MAKEUP_MIN_DB = -12.0
MAKEUP_MAX_DB = 12.0

# Defaults quando o campo falta (mesmos do player.js:2551-2554).
DEFAULT_GATE_DB = -45.0
DEFAULT_COMP_RATIO = 2.0
DEFAULT_COMP_THRESH_DB = -18.0
DEFAULT_MAKEUP_DB = 0.0

# Formato de saida do motor (secao 4 da tarefa): 48 kHz estereo fltp.
SAMPLE_RATE_SAIDA = 48000

# Guarda de estouro do mix final: somar pistas pode passar de 0 dBFS e clipping
# digital e IRREVERSIVEL. alimiter no fim, em -0.2 dBTP (limit linear 0.977).
# Se a soma nao passa de 0, ele e transparente (medido). level=disabled porque
# o "auto level" padrao REERGUE o sinal ate o limite - desfaria a paridade de
# volume de tudo que esta abaixo do teto; latency=1 compensa o lookahead interno
# para nao atrasar o audio contra o video.
TETO_MIX_DBTP = -0.2
LIMITE_MIX_LINEAR = 0.977

# Tolerancia temporal (evita adelay/apad disparados por erro de 1e-13).
_EPS_TEMPO = 1e-9


# ---------------------------------------------------------------------------
# Formatadores (numeros para dentro de opcao/expression do ffmpeg)
# ---------------------------------------------------------------------------

def _num(valor: float) -> str:
    """Numero para dentro de expressao ffmpeg: ponto decimal, sem notacao cientifica.

    Mesmo criterio do fade._n (contrato): notacao 1e-05 quebra o parser de
    expressoes do ffmpeg em varias versoes. Duplicado aqui de proposito: `_n`
    e privado do contrato congelado e este modulo nao deve espiar privados dele.
    """
    texto = f"{float(valor):.9f}".rstrip("0").rstrip(".")
    return texto if texto not in ("", "-") else "0"


def _linear_de_db(db: float) -> str:
    """dBFS -> amplitude linear como OPCAO de filtro (strtod aceita exponencial).

    O threshold de agate/acompressor e LINEAR no ffmpeg (10^(dB/20)); o worklet
    e o DynamicsCompressor recebem dB. Formato round-trip (repr): arredondar
    aqui seria trocar silenciosamente o limiar escolhido pelo usuario.
    """
    valor = 10.0 ** (float(db) / 20.0)
    return repr(valor)


def _clamp(valor: float, minimo: float, maximo: float) -> float:
    return max(minimo, min(maximo, valor))


def _numero(valor, padrao: float) -> float:
    """Espelho do `num(v, def)` do player (player.js:2537): numero finito ou default."""
    try:
        v = float(valor)
    except (TypeError, ValueError):
        return float(padrao)
    if v != v or v in (float("inf"), float("-inf")):  # NaN / infinito
        return float(padrao)
    return v


def _rotulo_seguro(texto: str) -> str:
    """Texto vira rotulo ffmpeg seguro (so [a-zA-Z0-9_])."""
    limpo = "".join(ch if ch.isalnum() else "_" for ch in str(texto))[:40]
    return limpo or "p"


# ---------------------------------------------------------------------------
# Blocos de efeito: ativo = existe, sem disabled (P5) e categoria ligada no escopo
# ---------------------------------------------------------------------------

def _bloco_ativo(clipe: modelo.Clipe, tipo_efeito: str,
                 escopo: modelo.Escopo) -> Optional[Dict[str, Any]]:
    """Primeiro bloco ATIVO do tipo pedido, ou None.

    Os dois desligadores caem no mesmo ponto, como na tela: `disabled: true` e
    decisao do clipe (regra P5); categoria desmarcada no escopo e escolha do
    editor. Qualquer dos dois = bloco fora da cadeia SEM aviso.
    """
    if not escopo.efeito_ligado(tipo_efeito):
        return None
    return clipe.efeito(tipo_efeito)


def _parametros_fx(clipe: modelo.Clipe, escopo: modelo.Escopo) -> Dict[str, Any]:
    """Porte de _efeitosAudioAoVivo (player.js:2537-2555) + escopo.

    Devolve os parametros JA normalizados/clampados, com os mesmos defaults do
    player quando o campo falta. eq_on/dyn_on falsos deixam os valores no estado
    "desligado" da topologia (hpf 0, gate_db -90, ratio 1, makeup 0), que e o
    que faz os blocos sairem da cadeia.
    """
    eq = _bloco_ativo(clipe, "audio_eq", escopo)
    dyn = _bloco_ativo(clipe, "audio_dynamics", escopo)
    eq_on = eq is not None
    dyn_on = dyn is not None
    return {
        "eq_on": eq_on,
        "dyn_on": dyn_on,
        "hpf_hz": _clamp(_numero(eq.get("hpf"), 0.0), 0.0, HPF_MAX_HZ) if eq_on else 0.0,
        "low_db": _clamp(_numero(eq.get("low"), 0.0), EQ_GAIN_MIN_DB, EQ_GAIN_MAX_DB) if eq_on else 0.0,
        "mid_db": _clamp(_numero(eq.get("mid"), 0.0), EQ_GAIN_MIN_DB, EQ_GAIN_MAX_DB) if eq_on else 0.0,
        "high_db": _clamp(_numero(eq.get("high"), 0.0), EQ_GAIN_MIN_DB, EQ_GAIN_MAX_DB) if eq_on else 0.0,
        "gate_db": _clamp(_numero(dyn.get("gate_db"), DEFAULT_GATE_DB), GATE_DB_MIN, 0.0) if dyn_on else GATE_DB_DESLIGADO,
        "comp_ratio": _clamp(_numero(dyn.get("comp_ratio"), DEFAULT_COMP_RATIO), COMP_RATIO_MIN, COMP_RATIO_MAX) if dyn_on else 1.0,
        "comp_thresh_db": _clamp(_numero(dyn.get("comp_thresh_db"), DEFAULT_COMP_THRESH_DB), COMP_THRESH_MIN_DB, COMP_THRESH_MAX_DB) if dyn_on else 0.0,
        "makeup_db": _clamp(_numero(dyn.get("makeup_db"), DEFAULT_MAKEUP_DB), MAKEUP_MIN_DB, MAKEUP_MAX_DB) if dyn_on else 0.0,
    }


# ---------------------------------------------------------------------------
# Volume + fades (o estagio que vem ANTES do EQ/dinamica - armadilha 2)
# ---------------------------------------------------------------------------

def _fades_ativos(clipe: modelo.Clipe) -> List[Dict[str, Any]]:
    """Fades de BORDA validos do clipe: sem disabled, side conhecido, sem transitionId.

    Crossfade com `transitionId` e metade de uma transicao entre dois clipes, e
    o player NAO o toca como fade de borda (player.js, `_syncSingleAudioElement`:
    filtra `!e.transitionId`): ele toca os DOIS clipes juntos na janela da
    transicao. Isso mora em `_transicoes_da_pista`; tratar aqui tambem faria o
    clipe A sumir antes do corte e o B nascer do silencio depois dele.
    """
    resultado: List[Dict[str, Any]] = []
    for efeito in clipe.effects:
        if not isinstance(efeito, dict) or efeito.get("type") != "crossfade":
            continue
        if efeito.get("disabled") or efeito.get("transitionId"):
            continue
        lado = str(efeito.get("side") or "").lower()
        if lado not in ("in", "out"):
            continue
        resultado.append(efeito)
    return resultado


def _expressao_progresso_local(lado: str, d_norm: float, offset_ini_s: float,
                               offset_fim_s: float) -> str:
    """Progresso p em [0,1] em funcao de t (segundos no stream JA cortado).

    O fade ancora no CLIPE na timeline, nao no recorte da janela de render:
    num render por segmentos que entra no meio de um fade, a expressao precisa
    CONTINUAR a curva, nao recomecala - por isso o offset pode ser negativo e
    entra com parenteses proprias: `(t-(-0.3))` e valido para o parser.
    """
    if lado == "out":
        bruto = f"(({_num(offset_fim_s)}-t)/{_num(d_norm)})"
    else:
        bruto = f"((t-({_num(offset_ini_s)}))/{_num(d_norm)})"
    return f"clip({bruto},0,1)"


def _expressao_fade_combinada(fades: List[Dict[str, Any]], offset_ini_s: float,
                              offset_fim_s: float) -> str:
    """Fator combinado dos crossfades como expressao ffmpeg.

    O player pega o MENOR fator entre os fades ativos no instante
    (`fadeVol = Math.min(...)`, player.js:2387/2392), NAO o produto -
    fade.fator_combinado() e o gabarito numerico disso. Com dois lados ativos
    no MESMO instante (clipe curto com in+out sobrepostos) min e produto
    divergem de verdade, entao compomos com min(), que o avaliador do ffmpeg
    tem. Cada curva individual vem de fade.expressao() (contrato congelado).
    """
    exprs: List[str] = []
    for efeito in fades:
        d = fade.normalizar_duracao(efeito.get("duration_s"))
        lado = str(efeito.get("side") or "").lower()
        p_expr = _expressao_progresso_local(lado, d, offset_ini_s, offset_fim_s)
        exprs.append(fade.expressao(str(efeito.get("curve") or "linear"),
                                    efeito.get("tension"), p_expr))
    if len(exprs) == 1:
        return exprs[0]
    return "min(" + ",".join(exprs) + ")"


def _atalhos_afade(fades: List[Dict[str, Any]], produto: float,
                   offset_ini_s: float, offset_fim_s: float,
                   teto: float = 1.0) -> Optional[List[str]]:
    """Quando TODOS os fades sao reta pura, devolve [volume?, afade...]; senao None.

    afade=curve=tri e matematicamente identico a curva linear sem tensao
    (fade.usa_atalho_linear diz isso) e muito mais barato que eval=frame.
    Condicoes, todas obrigatorias:

    - produto <= teto: com afade o clamp cai sobre o ganho fixo ANTES do fade;
      na tela ele cai sobre o produto COM fade. Com produto <= teto e fator
      em [0,1] o clamp nunca age nos dois casos; acima do teto diverge, e o
      caminho certo e a expressao com clip() envolvendo tudo (_estagio_volume).
    - janelas validas: st >= 0 (afade nao aceita inicio negativo; fade que ja
      estava no meio quando a janela de render abriu precisa de expressao).
    - sem sobreposicao in/out: afades encadeados se MULTIPLICAM e a tela faz
      min; janelas disjuntas <=> um dos fatores vale exatamente 1 em cada
      instante <=> produto == min.
    """
    if not fades or produto > teto:
        return None
    fim_janela_in: Optional[float] = None
    inicio_janela_out: Optional[float] = None
    filtros: List[str] = []
    for efeito in fades:
        if not fade.usa_atalho_linear(str(efeito.get("curve") or "linear"),
                                      efeito.get("tension")):
            return None
        d = fade.normalizar_duracao(efeito.get("duration_s"))
        lado = str(efeito.get("side") or "").lower()
        if lado == "in":
            if offset_ini_s < 0.0:
                return None
            fim_janela_in = offset_ini_s + d
            filtros.append(f"afade=t=in:st={_num(offset_ini_s)}:d={_num(d)}:curve=tri")
        else:
            st = offset_fim_s - d
            if st < 0.0:
                return None
            inicio_janela_out = st
            filtros.append(f"afade=t=out:st={_num(st)}:d={_num(d)}:curve=tri")
    if (fim_janela_in is not None and inicio_janela_out is not None
            and inicio_janela_out < fim_janela_in - _EPS_TEMPO):
        return None  # in e out se sobrepoe: min != produto, vai de expressao
    return filtros


def _expressoes_transicao(transicoes: List[Dict[str, Any]], t0_s: float) -> List[str]:
    """Ganho de cada transicao em que o clipe participa, em funcao do t LOCAL.

    Espelho de syncAudioTracks (player.js): na janela [corte - halfA, corte +
    halfB] o progresso e p = (agora - inicio_janela) / (halfA + halfB); o clipe
    que sai toca com curva(1 - p) e o que entra com curva(p). Fora da janela o
    clip() prende p em 0 ou 1 e o ganho vale 1 (ou 0 no lado ja encerrado, onde
    o ramo nem tem amostras). `t0_s` e o instante da timeline em que t=0.
    """
    exprs: List[str] = []
    for tr in transicoes:
        p = (f"clip(((t-({_num(tr['inicio_s'] - t0_s)}))/{_num(tr['span_s'])}),0,1)")
        if tr["papel"] == "sai":
            p = f"(1-{p})"
        exprs.append(fade.expressao(tr["curve"], tr["tension"], p))
    return exprs


def _nivel_do_clipe(clipe: modelo.Clipe, escopo: modelo.Escopo) -> float:
    """Volume linear do clipe em [0, NIVEL_MAXIMO_CLIPE] (`nivelVolumeClipe` em audioCadeia.js)."""
    bloco = _bloco_ativo(clipe, "volume", escopo)
    if bloco is None:
        return 1.0
    valor = bloco.get("level") if bloco.get("level") is not None else bloco.get("gain")
    return _clamp(_numero(valor, 1.0), 0.0, NIVEL_MAXIMO_CLIPE)


def _estagio_volume(clipe: modelo.Clipe, pista: modelo.Pista, escopo: modelo.Escopo,
                    offset_ini_s: float, offset_fim_s: float,
                    extras: Optional[List[str]] = None,
                    dur_stream: Optional[float] = None) -> List[str]:
    """O ganho de ENTRADA do grafo: pista x clipe x fade, com o clamp da tela.

    Na tela (`_syncSingleAudioElement`, player.js) o clamp cai sobre o PRODUTO,
    inclusive o fade, e o teto e `max(1, volume do clipe)`: so o reforco do
    clipe passa de 0 dB (no `reforco` do WebAudio); pista acima de 1 com clipe
    a 0 dB continua parando em 1. Casos, do barato para o caro:

    - sem volume e sem fade: nenhum filtro (transparencia bit-a-bit);
    - sem fade: constante ja clampada;
    - fades lineares simples: volume fixo + afade(s) (_atalhos_afade);
    - caso geral: UMA expressao `clip(produto*fator,0,teto)` avaliada por frame -
      reproduz o clamp da tela exatamente, inclusive com produto > teto.
    """
    vol_clipe = _nivel_do_clipe(clipe, escopo)
    teto = max(1.0, vol_clipe)
    vol_pista = _numero(pista.volume, 1.0)
    produto = vol_pista * vol_clipe

    todos_fades = _fades_ativos(clipe)
    fades: List[Dict[str, Any]] = []
    for f in todos_fades:
        d = fade.normalizar_duracao(f.get("duration_s"))
        lado = str(f.get("side") or "").lower()
        if lado == "in":
            if offset_ini_s + d <= 1e-9:
                continue  # fade-in ja terminou antes do inicio do stream
        elif lado == "out":
            if dur_stream is not None and (offset_fim_s - d) >= dur_stream - 1e-9:
                continue  # fade-out so comeca apos o fim do stream
            if offset_fim_s <= 1e-9:
                continue  # clipe ja terminou antes do inicio do stream
        fades.append(f)

    extras = list(extras or [])
    if not fades and not extras:
        if produto == 1.0:
            return []
        # O teto e do CLIPE: pista 2.0 com clipe 1.0 toca a 1.0
        # NA TELA, e o arquivo tem de bater com a tela, nao com a intencao.
        return [f"volume={_num(_clamp(produto, 0.0, teto))}"]

    if not extras:
        atalho = _atalhos_afade(fades, produto, offset_ini_s, offset_fim_s, teto)
        if atalho is not None:
            prefixo: List[str] = []
            if produto != 1.0:
                prefixo.append(f"volume={_num(_clamp(produto, 0.0, teto))}")
            return prefixo + atalho

    # O player MULTIPLICA o ganho da transicao (forcedGain) pelo fadeVol dos
    # fades de borda: `vol * clipVol * fadeVol * forcedGain` (player.js).
    exprs = ([_expressao_fade_combinada(fades, offset_ini_s, offset_fim_s)] if fades else [])
    exprs += extras
    expr = "*".join(f"({e})" for e in exprs)
    return [f"volume=volume='clip(({_num(produto)})*({expr}),0,{_num(teto)})':eval=frame"]


# ---------------------------------------------------------------------------
# EQ e dinamica (traducao WebAudio -> ffmpeg, tabela 3.6 do plano)
# ---------------------------------------------------------------------------

def _filtros_eq(params: Dict[str, Any]) -> List[str]:
    """hpf/low/mid/high na ordem da topologia.

    Ganho 0 sai da cadeia: shelf/pico com ganho 0 tem resposta plana
    (identidade matematica) e sair encurta o grafo sem mudar audio. O hpf 0 ja
    e "desligado" por regra da propria topologia (player.js:5342-5350).

    Width do highpass: WebAudio interpreta Q em dB (padrao 1 dB = 10**(1/20)
    ~ 1.122018 linear). Width dos shelves: no FFmpeg (af_biquads), S=1 do
    WebAudio equivale a width_type=q:width=0.5. Mid peaking Q=1.0.
    """
    if not params["eq_on"]:
        return []
    filtros: List[str] = []
    if params["hpf_hz"] > 0:
        filtros.append(f"highpass=f={_num(params['hpf_hz'])}:width_type=q:width=1.122018")
    if params["low_db"] != 0.0:
        filtros.append(f"bass=g={_num(params['low_db'])}:f=250:width_type=q:width=0.5")
    if params["mid_db"] != 0.0:
        filtros.append(f"equalizer=f=1000:width_type=q:width=1:g={_num(params['mid_db'])}")
    if params["high_db"] != 0.0:
        filtros.append(f"treble=g={_num(params['high_db'])}:f=3000:width_type=q:width=0.5")
    return filtros


def _filtros_dinamica(params: Dict[str, Any]) -> List[str]:
    """gate (worklet proprio da casa) -> comp -> makeup, nessa ordem.

    gate: o worklet (src/ui/js/audioGateWorklet.js) tem alvo BINARIO (1 acima
    do limiar, 0 abaixo), detector de PICO absoluto e suavizacao one-pole de
    5 ms/80 ms. No agate: detection=peak, range=0 (range e o GANHO RESIDUAL
    minimo do gate fechado: zero = pode fechar de vez), ratio alto aproximando
    o alvo binario, knee no minimo permitido (1). threshold em LINEAR;
    attack/release em MILISSEGUNDOS (5/80 = 0.005 s / 0.080 s do worklet).

    comp: DynamicsCompressorNode com joelho padrao de 30 dB; o acompressor
    aceita no maximo 8 - implementa-se knee=8 e a diferenca MEDIDA (medicao 5)
    vai para o banner de fidelidade. attack/release sao os defaults WebAudio
    que o player nao muda (0.003 s / 0.25 s -> 3 ms / 250 ms).

    makeup: GainNode linear -> volume=<dB>dB; 0 dB sai da cadeia (identidade).
    """
    filtros: List[str] = []
    if params["gate_db"] > GATE_DB_DESLIGADO:
        filtros.append(
            f"agate=threshold={_linear_de_db(params['gate_db'])}"
            ":ratio=9000:attack=5:release=80:knee=1:detection=peak:range=0"
        )
    if params["comp_ratio"] > 1.0:
        filtros.append(
            f"acompressor=threshold={_linear_de_db(params['comp_thresh_db'])}"
            f":ratio={_num(params['comp_ratio'])}:attack=3:release=250:knee=8"
        )
    if params["makeup_db"] != 0.0:
        filtros.append(f"volume={_num(params['makeup_db'])}dB")
    return filtros


# ---------------------------------------------------------------------------
# Velocidade e reverso (Task 13/14)
# ---------------------------------------------------------------------------

# atempo aceita 0.5..2.0 em qualquer versao do ffmpeg (as novas vao alem, mas
# encadear mantem o grafo portavel e a qualidade melhor em fatores extremos).
_ATEMPO_MIN, _ATEMPO_MAX = 0.5, 2.0


def _fatores_atempo(velocidade: float) -> List[float]:
    """Quebra a velocidade em fatores de atempo dentro de [0.5, 2.0]."""
    fatores: List[float] = []
    resto = float(velocidade)
    while resto > _ATEMPO_MAX + 1e-9:
        fatores.append(_ATEMPO_MAX)
        resto /= _ATEMPO_MAX
    while resto < _ATEMPO_MIN - 1e-9:
        fatores.append(_ATEMPO_MIN)
        resto /= _ATEMPO_MIN
    fatores.append(resto)
    return fatores


def _filtros_retime(clipe: modelo.Clipe) -> List[str]:
    """areverse + mudanca de velocidade, levando o ramo ao tempo da timeline.

    O player CALA o audio de clipe reverso ou acima de 200% (isHighSpeedOrReverse
    em player.js): limitacao do elemento <audio>, nao escolha do editor. O
    arquivo faz o que o editor pediu. pitch_correction (padrao) = atempo, que
    preserva o tom (el.preservesPitch); desligado = asetrate, que muda o tom
    junto com a velocidade, como a fita.
    """
    filtros: List[str] = []
    if clipe.reverso:
        filtros.append("areverse")
    v = clipe.velocidade
    if abs(v - 1.0) <= 1e-9:
        return filtros
    if clipe.corrigir_tom:
        filtros += [f"atempo={_num(f)}" for f in _fatores_atempo(v)]
    else:
        filtros += [f"aresample={SAMPLE_RATE_SAIDA}",
                    f"asetrate={_num(SAMPLE_RATE_SAIDA * v)}",
                    f"aresample={SAMPLE_RATE_SAIDA}"]
    return filtros


# ---------------------------------------------------------------------------
# Cadeia por clipe
# ---------------------------------------------------------------------------

def _automacao_extras(clipe: modelo.Clipe, escopo: modelo.Escopo,
                      offset_ini_s: float) -> Tuple[List[str], bool]:
    """Gera expressoes de automacao (volume e volume_nivelador) e indica se precisa asetnsamples."""
    if not escopo.efeito_ligado("volume"):
        return [], False
    faixas = getattr(clipe, "faixas", None) or {}
    exprs: List[str] = []
    precisa_asetnsamples = False
    for chave in ("volume", "volume_nivelador"):
        pts = faixas.get(chave)
        if not pts:
            continue
        expr = automacao.expressao_volume(pts, offset_ini_s)
        if expr is None:
            continue
        exprs.append(expr)
        if "t" in expr:
            precisa_asetnsamples = True
    return exprs, precisa_asetnsamples


def _filtros_volume_com_automacao(clipe: modelo.Clipe, pista: modelo.Pista,
                                  escopo: modelo.Escopo, offset_ini_s: float,
                                  offset_fim_s: float,
                                  transicoes: Optional[List[Dict[str, Any]]] = None,
                                  t0: float = 0.0,
                                  dur_stream: Optional[float] = None) -> List[str]:
    """Aplica asetnsamples=n=256:p=0 quando ha rampa de automacao e soma ao estagio de volume.

    Com reforco, fades e cruzamentos tambem ganham o passo fino: `eval=frame` faz um
    degrau por quadro de audio (85 ms num WAV), e acima de 0 dB ele chega a 2 dB. Sem
    reforco o grafo fica como sempre foi, para projeto antigo exportar igual.
    """
    auto_exprs, precisa_asetnsamples = _automacao_extras(clipe, escopo, offset_ini_s)
    extras = _expressoes_transicao(transicoes or [], t0) + auto_exprs
    vol_filtros = _estagio_volume(
        clipe, pista, escopo,
        offset_ini_s, offset_fim_s,
        extras, dur_stream=dur_stream,
    )
    com_reforco = ":eval=frame" in "".join(vol_filtros) and _nivel_do_clipe(clipe, escopo) > 1.0
    if (precisa_asetnsamples or com_reforco) and vol_filtros:
        return ["asetnsamples=n=256:p=0"] + vol_filtros
    return vol_filtros


def filtros_prepasse_clipe(clipe: modelo.Clipe, pista: modelo.Pista,
                           escopo: modelo.Escopo,
                           inicio_render_s: float = 0.0, *,
                           fim_render_s: Optional[float] = None,
                           transicoes: Optional[List[Dict[str, Any]]] = None,
                           bordas_s: Optional[Tuple[float, float]] = None) -> List[str]:
    """Filtros de entrada (atrim -> asetpts -> retime -> automacao/volume/fade) para um ramo."""
    ini_render = float(inicio_render_s)
    fim_render = float(fim_render_s) if fim_render_s is not None else clipe.fim_s
    head = max(0.0, ini_render - clipe.inicio_s)
    tail = max(0.0, clipe.fim_s - fim_render)
    duracao = clipe.duracao_s - head - tail
    if duracao <= _EPS_TEMPO:
        raise ValueError(
            f"clipe {clipe.id!r} fora da janela de render "
            f"[{ini_render}, {fim_render}] (duracao efetiva {duracao}).")
    _ss, dur_fonte = clipe.trecho_fonte(head, duracao)
    partes: List[str] = [
        f"atrim=start=0:end={_num(dur_fonte)}",
        "asetpts=PTS-STARTPTS",
    ]
    partes += _filtros_retime(clipe)
    t0 = clipe.inicio_s + head
    borda_ini, borda_fim = bordas_s if bordas_s is not None else (clipe.inicio_s, clipe.fim_s)
    partes += _filtros_volume_com_automacao(
        clipe, pista, escopo,
        borda_ini - t0, borda_fim - t0,
        transicoes=transicoes, t0=t0, dur_stream=duracao,
    )
    return partes


def cadeia_clipe_audio(clipe: modelo.Clipe, pista: modelo.Pista, seq: modelo.Sequencia,
                       escopo: modelo.Escopo, rotulo_entrada: str, rotulo_saida: str,
                       inicio_render_s: float = 0.0, *,
                       fim_render_s: Optional[float] = None,
                       transicoes: Optional[List[Dict[str, Any]]] = None,
                       bordas_s: Optional[Tuple[float, float]] = None,
                       cadeia_pronta: bool = False) -> str:
    """Ramo completo de UM clipe (ja resolvido pela regra P4) em uma string.

        [entrada]atrim -> asetpts -> volume/fade -> eq -> dinamica
                  -> adelay -> apad? -> [saida]

    - atrim trabalha em tempo RELATIVO a entrada: o contrato com o pacote C e
      que cada entrada seja aberta com `-ss <ss> -t <t>` (como anunciamos em
      entradas[]), o que rebasa os carimbos em zero. O atrim existe para aparar
      a folga de container do -t e garantir comprimento deterministico.
    - adelay posiciona o ramo na timeline (ms inteiros; all=1 aplica a TODOS os
      canais sem depender do layout da fonte); 0 ms = filtro omitido.
    - apad=whole_dur iguala o comprimento de todos os ramos ao da janela (amix
      soma por PTS e o duration=longest cobre o maior; apadar todo ramo que
      acaba antes evita surpresa com inputs vazios). Omitido quando o ramo ja
      termina exatamente na borda: assim um clipe unico sem efeitos atravessa o
      grafo sem NENHUM filtro que toque nas amostras - e a transparencia
      bit-a-bit da medicao 1 fica alcancavel.
    - Clipe totalmente fora da janela levanta ValueError; quem monta a camada
      pula esses antes (render por segmentos faz isso o tempo inteiro).
    - A STRING e identica para fonte original e WAV tratado: a troca acontece
      nas ENTRADAS (ss/t), nunca aqui (armadilha 3).
    - `transicoes`/`bordas_s` vem de `_transicoes_da_pista`: o clipe chega JA
      estendido para dentro da janela da transicao, e `bordas_s` guarda o
      inicio/fim AUTORADOS, que e onde os fades de borda continuam ancorados.
    """
    ini_render = float(inicio_render_s)
    fim_render = float(fim_render_s) if fim_render_s is not None else clipe.fim_s
    head = max(0.0, ini_render - clipe.inicio_s)
    tail = max(0.0, clipe.fim_s - fim_render)
    duracao = clipe.duracao_s - head - tail
    if duracao <= _EPS_TEMPO:
        raise ValueError(
            f"clipe {clipe.id!r} fora da janela de render "
            f"[{ini_render}, {fim_render}] (duracao efetiva {duracao}).")

    params = _parametros_fx(clipe, escopo)
    if cadeia_pronta:
        partes = [
            f"{rotulo_entrada}atrim=start=0:end={_num(duracao)}",
            "asetpts=PTS-STARTPTS",
        ]
    else:
        _ss, dur_fonte = clipe.trecho_fonte(head, duracao)
        partes = [
            f"{rotulo_entrada}atrim=start=0:end={_num(dur_fonte)}",
            "asetpts=PTS-STARTPTS",
        ]
        # Retime ANTES do volume: fades e transicoes medem no tempo da TIMELINE.
        partes += _filtros_retime(clipe)
        # Depois do atrim+asetpts, t=0 e o instante da timeline em que ESTE ramo
        # comeca (o adelay vem depois do volume). Medir os fades a partir do inicio
        # da janela de render punha o fade-in de um clipe no meio da janela em t
        # negativo: fator 0 no clipe inteiro, que saia mudo no arquivo.
        t0 = clipe.inicio_s + head
        borda_ini, borda_fim = bordas_s if bordas_s is not None else (clipe.inicio_s, clipe.fim_s)
        partes += _filtros_volume_com_automacao(
            clipe, pista, escopo,
            borda_ini - t0, borda_fim - t0,
            transicoes=transicoes, t0=t0, dur_stream=duracao,
        )
        partes += _filtros_eq(params)
        partes += _filtros_dinamica(params)

    delay_ms = int(round(max(0.0, clipe.inicio_s + head - ini_render) * 1000.0))
    if delay_ms > 0:
        partes.append(f"adelay=delays={delay_ms}:all=1")
    fim_ramo_s = delay_ms / 1000.0 + duracao
    duracao_janela = fim_render - ini_render
    if fim_ramo_s < duracao_janela - _EPS_TEMPO:
        partes.append(f"apad=whole_dur={_num(duracao_janela)}")
    # O rotulo de saida COLA no ultimo filtro, sem virgula. Juntar com virgula
    # cria um filtro vazio antes do rotulo e o ffmpeg recusa o grafo inteiro com
    # "No such filter: ''" -- medido em 24/08/2026.
    return ",".join(partes) + rotulo_saida


# ---------------------------------------------------------------------------
# Recortes por pista (P4) e pareamento com o clipe original
# ---------------------------------------------------------------------------

def _recortes_da_pista(seq: modelo.Sequencia,
                       pista: modelo.Pista) -> List[Tuple[modelo.Clipe, modelo.Clipe]]:
    """Clipes audiveis da pista ja resolvidos pela regra P4, pareados com o ORIGINAL.

    Devolve pares (recorte, clipe_bruto): o recorte e o que toca (intervalos
    aparados por resolver_sobreposicoes) e o bruto e o clipe como foi AUTORADO.
    O par existe por causa do WAV tratado + P4: quando um recorte perdeu o
    comeco para um clipe de indice menor, o player continua ancorando a fonte
    no corte original (targetSeconds = baseFonte + frame - timelineStartFrame
    do corte original, player.js:2344-2349). Logo o offset dentro do WAV e
    recorte.in_s - bruto.in_s, que vale 0 no caso comum e avanca o tanto
    perdido nos raros recortes "sem cabeca". Sem isso, trocar a fonte pelo WAV
    num recorte aparado tocaria o trecho errado.

    O pareamento usa o id: recortes inalterados mantem o id; recortes aparados
    recebem "<id>__<ms>" em resolver_sobreposicoes. Ids repetidos sao casados
    na ordem dos indices, sem consumir o mesmo bruto duas vezes.
    """
    brutos = sorted([c for c in seq.clipes if c.track == str(pista.id)],
                    key=lambda c: c.indice)
    recortes = modelo.resolver_sobreposicoes(brutos)
    disponiveis = list(brutos)
    return _parear(recortes, disponiveis)


def _parear(recortes, brutos):
    pares = []
    usados = set()
    for recorte in recortes:
        base_id = recorte.id.split("__", 1)[0]
        bruto = next((b for b in brutos
                      if id(b) not in usados and b.id == recorte.id), None)
        if bruto is None:
            bruto = next((b for b in brutos
                          if id(b) not in usados and b.id == base_id), None)
        if bruto is not None:
            usados.add(id(bruto))
        pares.append((recorte, bruto))
    return pares


# ---------------------------------------------------------------------------
# Camada de uma pista e mixagem final
# ---------------------------------------------------------------------------

def _entrada_do_recorte(recorte: modelo.Clipe, bruto: Optional[modelo.Clipe],
                        pista: modelo.Pista, inicio_s: float, fim_s: float,
                        resolver_tratado: Optional[Callable]) -> Optional[Dict[str, Any]]:
    """Descreve o `-i` de um recorte, ja com a janela de render aplicada.

    Aqui mora a armadilha 3 (WAV tratado). O WAV derivado cobre exatamente o
    trecho [in, out] do corte ORIGINAL e comeca em ZERO; o arquivo original e a
    midia inteira. Logo o ponto de entrada e:

        original -> recorte.in_s
        tratado  -> recorte.in_s - bruto.in_s   (0 no caso comum; avanca o
                                                 tanto perdido quando a regra
                                                 P4 comeu a cabeca do recorte)

    E o mesmo mapa que o player faz com `baseFonte` (player.js:2345).

    Devolve None quando o recorte esta inteiramente fora da janela do render --
    quem chama simplesmente nao cria ramo para ele (render por segmentos passa
    por esse caso o tempo todo).
    """
    head = max(0.0, inicio_s - recorte.inicio_s)
    tail = max(0.0, recorte.fim_s - fim_s)
    duracao = recorte.duracao_s - head - tail
    if duracao <= _EPS_TEMPO:
        return None

    caminho, tratado = None, False
    if resolver_tratado is not None:
        alvo = resolver_tratado(bruto if bruto is not None else recorte)
        if alvo:
            caminho, tratado = str(alvo), True

    # Trecho da FONTE (velocidade e reverso inclusos); o WAV tratado comeca no
    # IN autorado do corte original, entao desloca por bruto.in_s.
    ss_fonte, t_fonte = recorte.trecho_fonte(head, duracao)
    if tratado:
        ss_fonte -= (bruto.in_s if bruto is not None else recorte.in_s)

    return {
        "tipo": "audio",
        "caminho": caminho,
        "ss": round(max(0.0, ss_fonte), 9),
        "t": round(t_fonte, 9),
        "tratado": tratado,
        "clipe_id": recorte.id,
        "video_id": recorte.video_id,
        "photo_id": recorte.photo_id,
        "pista_id": pista.id,
    }


# Folga para reconhecer que A termina onde B comeca (o player grava o corte em
# frames; em segundos os dois lados podem divergir por arredondamento).
_TOLERANCIA_CORTE_S = 0.1


def _transicoes_da_pista(pares, escopo: modelo.Escopo,
                         resolver_tratado: Optional[Callable] = None):
    """Casa os dois lados de cada transicao de audio da pista.

    O player cria a transicao gravando um crossfade `side: out` no clipe que
    sai (duracao = halfA, a parte ANTES do corte) e um `side: in` no que entra
    (duracao = halfB, a parte DEPOIS), com o mesmo `transitionId`. Na tela a
    janela [corte - halfA, corte + halfB] toca os DOIS clipes juntos: o que
    sai continua alem do seu OUT e o que entra comeca antes do seu IN, lendo
    a sobra da midia (syncAudioTracks em player.js).

    Devolve (recorte, bruto, transicoes) para cada par de entrada, onde cada
    transicao e {papel, inicio_s, span_s, curve, tension, estende_ini_s,
    estende_fim_s}. Lado sem parceiro nao vira nada: o player tambem nao toca
    fade de borda para crossfade com transitionId.
    """
    lados: Dict[str, Dict[str, Tuple[int, Dict[str, Any]]]] = {}
    if escopo.efeito_ligado("crossfade"):
        for i, (recorte, _bruto) in enumerate(pares):
            for ef in recorte.effects:
                if (not isinstance(ef, dict) or ef.get("type") != "crossfade"
                        or ef.get("disabled") or not ef.get("transitionId")):
                    continue
                lado = str(ef.get("side") or "").lower()
                if lado in ("in", "out"):
                    lados.setdefault(str(ef["transitionId"]), {})[lado] = (i, ef)

    por_indice: Dict[int, List[Dict[str, Any]]] = {}
    for tid, par in lados.items():
        if "out" not in par or "in" not in par:
            continue
        ia, ef_a = par["out"]
        ib, ef_b = par["in"]
        a, bruto_a = pares[ia]
        b, bruto_b = pares[ib]
        if ia == ib or abs(a.fim_s - b.inicio_s) > _TOLERANCIA_CORTE_S:
            continue
        corte = b.inicio_s
        half_a = min(max(0.0, _numero(ef_a.get("duration_s"), 0.0)), a.duracao_s, b.duracao_s)
        half_b = min(max(0.0, _numero(ef_b.get("duration_s"), 0.0)), b.duracao_s, a.duracao_s)
        if half_a + half_b <= _EPS_TEMPO:
            continue
        # B so pode comecar antes do IN se a fonte TEM esse trecho: midia
        # original a partir de 0; WAV tratado comeca no IN autorado (armadilha 3).
        tratado_b = bool(resolver_tratado and resolver_tratado(bruto_b if bruto_b is not None else b))
        if b.reverso:
            # Cabeca de um reverso le DEPOIS do OUT: a duracao da midia nao e
            # conhecida aqui, e o WAV tratado acaba no OUT. Sem folga garantida.
            folga_b = float("inf") if not tratado_b else 0.0
        else:
            folga_b = ((b.in_s - (bruto_b.in_s if bruto_b is not None else b.in_s))
                       if tratado_b else b.in_s) / b.velocidade
        base = {"inicio_s": corte - half_a, "span_s": half_a + half_b,
                "curve": str(ef_a.get("curve") or "equal_power"),
                "tension": ef_a.get("tension")}
        por_indice.setdefault(ia, []).append(
            {**base, "papel": "sai", "estende_ini_s": 0.0, "estende_fim_s": half_b})
        por_indice.setdefault(ib, []).append(
            {**base, "papel": "entra", "estende_ini_s": min(half_a, max(0.0, folga_b)),
             "estende_fim_s": 0.0})

    return [(recorte, bruto, por_indice.get(i, []))
            for i, (recorte, bruto) in enumerate(pares)]


def _estender(clipe: modelo.Clipe, transicoes: List[Dict[str, Any]]) -> modelo.Clipe:
    """Copia do clipe alongada para cobrir as janelas das suas transicoes.

    Estender o comeco recua a posicao na timeline E o ponto de entrada na midia
    juntos (o trecho continua alinhado); estender o fim so avanca o OUT. Fonte
    que acaba antes do OUT estendido so entrega menos amostras - o apad do ramo
    cobre, e na tela o player tambem cala nesse caso.
    """
    ini = max((t["estende_ini_s"] for t in transicoes), default=0.0)
    fim = max((t["estende_fim_s"] for t in transicoes), default=0.0)
    if ini <= _EPS_TEMPO and fim <= _EPS_TEMPO:
        return clipe
    import dataclasses
    # Segundos de TIMELINE viram segundos de FONTE pela velocidade; no reverso a
    # cabeca da timeline e o FIM da fonte, entao os lados trocam.
    v = clipe.velocidade
    mais_cedo, mais_tarde = (fim * v, ini * v) if clipe.reverso else (ini * v, fim * v)
    return dataclasses.replace(clipe, inicio_s=clipe.inicio_s - ini,
                               in_s=clipe.in_s - mais_cedo, out_s=clipe.out_s + mais_tarde)


def ramos_da_pista(pista: modelo.Pista, seq: modelo.Sequencia,
                   escopo: modelo.Escopo, inicio_s: float, fim_s: float,
                   resolver_tratado: Optional[Callable] = None) -> List[Dict[str, Any]]:
    """Extrai os ramos audiveis da pista na janela [inicio_s, fim_s], com filtros de pre-passe."""
    ini_r = float(inicio_s)
    fim_r = float(fim_s)
    pares = [(r, b) for (r, b) in _recortes_da_pista(seq, pista)
             if not r.congelado
             and not getattr(r, 'e_color_matte', False)
             and not getattr(r, 'e_ajuste', False)
             and getattr(r, 'tipo', '') != 'text'
             and getattr(r, 'kind', '') not in ('color_matte', 'adjustment', 'text')
             and not str(getattr(r, 'id', '')).startswith(('cut_matte_', 'matte_', 'cut_adj_', 'adj_'))]
    ramos_info: List[Dict[str, Any]] = []
    for (recorte, bruto, transicoes) in _transicoes_da_pista(pares, escopo, resolver_tratado):
        bordas = (recorte.inicio_s, recorte.fim_s)
        tocado = _estender(recorte, transicoes)
        entrada = _entrada_do_recorte(tocado, bruto, pista, ini_r, fim_r, resolver_tratado)
        if entrada is None:
            continue
        head = max(0.0, ini_r - tocado.inicio_s)
        tail = max(0.0, tocado.fim_s - fim_r)
        duracao = max(0.0, tocado.duracao_s - head - tail)
        filtros_pre = filtros_prepasse_clipe(
            tocado, pista, escopo,
            ini_r, fim_render_s=fim_r,
            transicoes=transicoes, bordas_s=bordas,
        )
        ramos_info.append({
            "clipe": tocado,
            "recorte": recorte,
            "bruto": bruto,
            "pista": pista,
            "clipe_id": entrada["clipe_id"],
            "ss": entrada["ss"],
            "t": entrada["t"],
            "tratado": entrada["tratado"],
            "caminho": entrada["caminho"],
            "entrada": entrada,
            "transicoes": transicoes,
            "bordas": bordas,
            "head": head,
            "duracao_s": duracao,
            "filtros_pre": filtros_pre,
        })
    return ramos_info


def _resolver_cadeia_entrada(resolver_cadeia: Optional[Callable],
                             recorte: modelo.Clipe, tocado: modelo.Clipe,
                             head: float, duracao: float) -> Optional[Tuple[str, float]]:
    if resolver_cadeia is None:
        return None
    res = resolver_cadeia(recorte)
    if not res:
        return None
    if isinstance(res, dict):
        caminho = res.get("caminho")
        if not caminho:
            return None
        inicio_wav = float(res.get("inicio_wav_s", tocado.inicio_s))
        ss_wav = max(0.0, (tocado.inicio_s + head) - inicio_wav)
        return str(caminho), round(ss_wav, 9)
    return str(res), round(head, 9)


def camada_pista_audio(pista: modelo.Pista, seq: modelo.Sequencia,
                       escopo: modelo.Escopo, inicio_s: float, fim_s: float,
                       indice_base: int,
                       resolver_tratado: Optional[Callable] = None,
                       resolver_cadeia: Optional[Callable] = None
                       ) -> Tuple[List[Dict[str, Any]], List[str], Optional[str]]:
    """Uma pista de audio inteira em (entradas, filtros, rotulo).

    Rotulo None = a pista nao produz som nenhum nesta janela (sem clipe, ou
    todos fora da faixa). Quem chama ignora a pista; um ramo mudo a mais so
    custaria CPU.

    amix com normalize=0 -- SEMPRE. O default do filtro e normalize=1, que
    DIVIDE pelo numero de entradas: com ele, dois clipes em sequencia na mesma
    pista sairiam 6 dB abaixo da fonte, e um trecho com um clipe so nao bateria
    com a tela. Com um ramo unico o amix nem entra: o ramo vira a saida direta,
    para o caso simples atravessar sem nenhum filtro tocando as amostras.
    """
    entradas: List[Dict[str, Any]] = []
    filtros: List[str] = []
    ramos: List[str] = []
    marca = _rotulo_seguro(pista.id)

    for info in ramos_da_pista(pista, seq, escopo, inicio_s, fim_s, resolver_tratado):
        recorte = info["recorte"]
        tocado = info["clipe"]
        bordas = info["bordas"]
        transicoes = info["transicoes"]
        head = info["head"]
        duracao = info["duracao_s"]
        entrada = dict(info["entrada"])

        cadeia_info = _resolver_cadeia_entrada(resolver_cadeia, recorte, tocado, head, duracao)
        cadeia_pronta = cadeia_info is not None
        if cadeia_info is not None:
            caminho_cad, ss_cad = cadeia_info
            entrada["tipo"] = "audio_cadeia"
            entrada["caminho"] = caminho_cad
            entrada["ss"] = ss_cad
            entrada["t"] = round(duracao, 9)
            entrada["tratado"] = False

        indice = indice_base + len(entradas)
        rotulo_saida = f"[a{marca}_{len(ramos)}]"
        filtros.append(cadeia_clipe_audio(
            tocado, pista, seq, escopo,
            f"[{indice}:a]", rotulo_saida,
            inicio_s, fim_render_s=fim_s,
            transicoes=transicoes, bordas_s=bordas,
            cadeia_pronta=cadeia_pronta))
        entradas.append(entrada)
        ramos.append(rotulo_saida)

    if not ramos:
        return [], [], None

    rotulo_pista = f"[apista_{marca}]"
    if len(ramos) == 1:
        # pan converte mono (FC) em estereo (c0=FC, c1=FC) sem perda de -3 dB
        # e preserva estereo (FL, FR) intacto antes de eventual amix entre pistas.
        filtros.append(f"{ramos[0]}pan=stereo|c0=FL+FC|c1=FR+FC{rotulo_pista}")
    else:
        ramos_st: List[str] = []
        for idx_r, r_lbl in enumerate(ramos):
            st_lbl = f"[a{marca}_{idx_r}_st]"
            filtros.append(f"{r_lbl}pan=stereo|c0=FL+FC|c1=FR+FC{st_lbl}")
            ramos_st.append(st_lbl)
        filtros.append(f"{''.join(ramos_st)}amix=inputs={len(ramos_st)}"
                       f":normalize=0:duration=longest{rotulo_pista}")
    return entradas, filtros, rotulo_pista


def grafo_audio_completo(seq: modelo.Sequencia, escopo: modelo.Escopo,
                         inicio_s: float, fim_s: float,
                         resolver_tratado: Optional[Callable] = None,
                         indice_base: int = 0,
                         resolver_cadeia: Optional[Callable] = None) -> Dict[str, Any]:
    """Grafo de audio da timeline inteira na janela [inicio_s, fim_s].

    Regra P3: itera SO `seq.pistas_audio()`. Um clipe de video e seu parceiro de
    `link_id` na pista de audio apontam para a MESMA midia -- os <video> do
    player sao muted (player.js:1925 e 2051) e todo o som vem da pista de audio.
    Somar os dois dobraria o audio inteiro.

    Pista muda ou desligada no escopo sai da mixagem INTEIRA, em vez de entrar
    com volume 0: ramo a menos nao custa CPU nem acumula ruido de mistura.

    Timeline sem nenhuma pista audivel devolve silencio de `anullsrc` com a
    duracao da janela. Um MP4 com trilha muda e melhor que um MP4 sem trilha
    nenhuma: varios players engasgam quando o arquivo nao tem o stream que o
    resto do fluxo espera.
    """
    duracao = max(0.0, float(fim_s) - float(inicio_s))
    entradas: List[Dict[str, Any]] = []
    filtros: List[str] = []
    rotulos_pista: List[str] = []

    for pista in seq.pistas_audio():
        if pista.muted or not escopo.pista_ligada(pista.id):
            continue
        ent, filt, rotulo = camada_pista_audio(
            pista, seq, escopo, inicio_s, fim_s,
            indice_base + len(entradas), resolver_tratado,
            resolver_cadeia=resolver_cadeia)
        if rotulo is None:
            continue
        entradas.extend(ent)
        filtros.extend(filt)
        rotulos_pista.append(rotulo)

    rotulo_saida = "[aout]"
    if not rotulos_pista:
        filtros.append(
            f"anullsrc=r={SAMPLE_RATE_SAIDA}:cl=stereo,"
            f"atrim=start=0:end={_num(duracao)},asetpts=PTS-STARTPTS{rotulo_saida}")
        return {"filter_complex": ";".join(filtros),
                "entradas": entradas, "rotulo_audio": rotulo_saida,
                "silencio": True}

    if len(rotulos_pista) == 1:
        entrada_final = rotulos_pista[0]
    else:
        entrada_final = "[amixado]"
        filtros.append(f"{''.join(rotulos_pista)}amix=inputs={len(rotulos_pista)}"
                       f":normalize=0:duration=longest{entrada_final}")

    filtros.append(
        f"{entrada_final}aresample={SAMPLE_RATE_SAIDA},"
        f"pan=stereo|c0=FL+FC|c1=FR+FC,"
        f"aformat=sample_fmts=fltp:channel_layouts=stereo,"
        f"alimiter=limit={LIMITE_MIX_LINEAR}:level=disabled:latency=1{rotulo_saida}")

    return {"filter_complex": ";".join(filtros),
            "entradas": entradas, "rotulo_audio": rotulo_saida,
            "silencio": False}
