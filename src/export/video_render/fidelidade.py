"""Relatorio pre-export de FIDELIDADE (pacote C): a peca de honestidade.

Responde, ANTES de renderizar: "o que, nesta timeline, o motor ainda nao sabe
reproduzir igual a tela?" Nada aqui impede ou conserta nada: so descreve. Quem
decide bloquear e a politica (nivel "block"); quem mostra o banner ambar e o
modal (pacote E), alimentado pelo preflight (pacote D).

A distincao que norteia este modulo (plano, secao 2 -- vale reler):

    FIDELIDADE = capacidade do motor. Limitacao => aviso explicito.
    ESCOPO     = escolha do editor. Toggle desligado / efeito `disabled:true`
                 e DELIBERADO => NUNCA vira banner.

Por isso os avisos abaixo checam SEMPRE o escopo antes de reclamar: um clipe
com `audio_dynamics` desligado na categoria "audio_fx" nao tem divergencia
nenhuma -- o editor pediu para sair, e sai.
"""
from typing import Any, Dict, List, Optional

from . import automacao
from . import grafo_audio
from .comando import (
    config_render,
    parametros_saida,
    tamanho_estimado_bytes,
    _clipes_em_cena,
)
from .modelo import EFEITOS_POR_CATEGORIA

# Tipos de efeito que o motor CONHECE. Fora desta lista = o grafo ignora o bloco,
# e ignorar em silencio e exatamente o que o plano proibe.
TIPOS_EFEITO_CONHECIDOS = frozenset(
    {t for tipos in EFEITOS_POR_CATEGORIA.values() for t in tipos} | {"audio_render"}
)

# Kinds de pista que o motor conhece (P1/P2/P3 do modelo.py).
KINDS_PISTA_CONHECIDOS = frozenset({"video", "audio", "ai", "text"})

# Chave de liberacao gradual (DA9 do plano Frente A):
# False = `auto` mantem a reserva FFmpeg ate que o usuario aprove as medicoes
# reais no Windows; `render.audio_cadeia=navegador` forca o uso da pagina.
AUDIO_NAVEGADOR_PARIDADE_MEDIDA = False

# ---------------------------------------------------------------------------
# TEXTOS EM PONTO UNICO (medidos em A_audio_paridade.md e scripts/medir_paridade_audio.py).
# ---------------------------------------------------------------------------

TEXTO_JOELHO_COMPRESSOR = (
    "Reserva FFmpeg ativa: o compressor WebAudio da tela tem joelho de 30 dB e "
    "ganho automatico interno; o acompressor do FFmpeg vai ate knee=8. Medido: "
    "em senoide o FFmpeg sai de 0,6 a 19,4 dB mais baixo que a tela conforme o "
    "nivel (-30 a 0 dBFS), e em fala sintetica de 10,5 a 15,9 dB mais baixo. "
    "Ative `render.audio_cadeia=navegador` para paridade bit-a-bit via WebAudio."
)

TEXTO_DETECTOR_GATE = (
    "Reserva FFmpeg ativa: o gate da tela decide por bloco de 128 amostras "
    "(AudioWorklet); o agate do FFmpeg decide por amostra (diferenca medida nas "
    "transicoes: pico -16,5 dBFS e RMS -61,2 dBFS; em pausa o worklet decai a "
    "~-73 dBFS enquanto o agate vai a -inf)."
)

# O aviso do gate segue o plano (secao 3.6: "duas divergencias conhecidas vao
# para o banner"). Se o dia-a-dia mostrar que ele so faz ruido, basta trocar
# para False -- num lugar so, como tudo neste modulo.
EXIBIR_AVISO_GATE = True


def _aviso(nivel: str, codigo: str, titulo: str, detalhe: str,
           clipes: Optional[List[str]] = None) -> Dict[str, Any]:
    return {
        "nivel": nivel,          # "block" | "warn"
        "codigo": codigo,
        "titulo": titulo,
        "detalhe": detalhe,
        "clipes": list(clipes or []),
    }


def _numero(valor) -> Optional[float]:
    try:
        n = float(valor)
    except (TypeError, ValueError):
        return None
    return None if n != n else n


def _faixa_efetiva(seq, pedido):
    try:
        return pedido.faixa.resolver(seq.duracao_s())
    except ValueError:
        # Faixa IN/OUT vazia: quem valida e execucao/midia; aqui o resumo
        # precisa de numeros plausiveis para o modal abrir sem quebrar.
        return 0.0, min(pedido.faixa.fim_s if pedido.faixa.fim_s else seq.duracao_s(),
                        seq.duracao_s())


def _ducking_desatualizado(clipe, seq) -> bool:
    meta = (getattr(clipe, "faixas_meta", None) or {}).get("volume")
    if not isinstance(meta, dict) or meta.get("origem") != "ducking":
        return False
    por_id = {str(c.id).split("__", 1)[0]: c for c in getattr(seq, "clipes", [])}
    fps = _numero(getattr(seq, "fps", None))
    fps_val = fps if (fps is not None and fps > 0.0) else 24.0
    snapshots = meta.get("fontes_snapshot")
    if isinstance(snapshots, list) and snapshots:
        for snap in snapshots:
            if not isinstance(snap, dict):
                continue
            cid = str(snap.get("id") or "")
            atual = por_id.get(cid.split("__", 1)[0])
            if atual is None or getattr(atual, "reverso", False):
                return True

            snap_inicio = _numero(snap.get("timeline_start_s"))
            if snap_inicio is None:
                snap_inicio = _numero(snap.get("timeline_start"))
            if snap_inicio is None:
                snap_frame = _numero(snap.get("timelineStartFrame"))
                if snap_frame is not None:
                    snap_inicio = snap_frame / fps_val
            if snap_inicio is not None and abs(float(atual.inicio_s) - snap_inicio) > 0.05:
                return True

            snap_in = _numero(snap.get("in_s"))
            if snap_in is None:
                snap_in = _numero(snap.get("in"))
            if snap_in is None:
                snap_in_f = _numero(snap.get("inFrame"))
                if snap_in_f is not None:
                    snap_in = snap_in_f / fps_val
            if snap_in is not None and abs(float(atual.in_s) - snap_in) > 0.05:
                return True

            snap_out = _numero(snap.get("out_s"))
            if snap_out is None:
                snap_out = _numero(snap.get("out"))
            if snap_out is None:
                snap_out_f = _numero(snap.get("outFrame"))
                if snap_out_f is not None:
                    snap_out = snap_out_f / fps_val
            if snap_out is not None and abs(float(atual.out_s) - snap_out) > 0.05:
                return True

            snap_speed = _numero(snap.get("speed"))
            if snap_speed is not None and abs(float(atual.velocidade) - snap_speed) > 1e-4:
                return True
        return False
    fontes = meta.get("fontes")
    if isinstance(fontes, list) and fontes:
        for fid in fontes:
            atual = por_id.get(str(fid).split("__", 1)[0])
            if atual is None or getattr(atual, "reverso", False):
                return True
    return False


def relatorio(seq, pedido, relatorio_midia, *, audio_navegador: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """Monta o relatorio completo do preflight.

    Devolve:
      {
        "pode_renderizar": bool,          # False quando ha aviso nivel block
        "avisos": [{nivel, codigo, titulo, detalhe, clipes}, ...],
        "resumo": {duracao_s, contagem_clipes, contagem_pistas_video/audio,
                   por_pista: {track_id: {"nome", "clipes"}}, fps,
                   largura, altura, largura_saida, altura_saida,
                   preset, rascunho, tamanho_estimado_bytes, tamanho_estimado_mb}
      }
    """
    cfg = config_render()
    param = parametros_saida(pedido, cfg)
    inicio, fim = _faixa_efetiva(seq, pedido)

    em_cena = [c for c in _clipes_em_cena(seq)
               if c.fim_s > inicio + 1e-9 and c.inicio_s < fim - 1e-9]

    avisos: List[Dict[str, Any]] = []

    # ------------------------------------------------------------------ BLOCK
    if getattr(relatorio_midia, "ausentes", None):
        ids = sorted(set(relatorio_midia.ausentes))
        avisos.append(_aviso(
            "block", "MIDIA_AUSENTE",
            "Midia ausente (nem original nem proxy)",
            "Os clipes abaixo nao tem arquivo nenhum no disco. Renderizar preto "
            "no lugar deles seria mentir: reconecte o HD, restaure os arquivos "
            "ou remova os clipes da timeline.",
            ids))

    if (relatorio_midia.originais_indisponiveis
            and not relatorio_midia.usa_proxy_fallback
            and str(getattr(pedido, "kind", "master")) == "master"):
        letras = sorted(set(getattr(relatorio_midia, "drives_fora", [])))
        avisos.append(_aviso(
            "block", "MASTER_SEM_ORIGINAL_SEM_FALLBACK",
            "Original indisponivel e fallback para proxy nao autorizado",
            "O master sai do ORIGINAL por decisao de produto. Os originais dos "
            "clipes listados nao responderam"
            + (f" (drive(s) {', '.join(letras)} parece(m) desconectado(s))"
               if letras else "")
            + ". Conecte o HD, ou refaca o pedido com permitir_fallback_proxy=true "
              "(o arquivo sai de proxy, com sufixo '_proxy' no nome e aviso no log).",
            sorted(set(relatorio_midia.originais_indisponiveis))))

    # ------------------------------------------------------------------- WARN
    if getattr(relatorio_midia, "usa_proxies", False):
        avisos.append(_aviso(
            "warn", "RENDER_COM_PROXIES",
            "Exportação configurada com PROXIES",
            "O render utilizará os arquivos de proxy (720p) conforme selecionado no modal. "
            "A geometria e os efeitos serão aplicados normalmente sobre os proxies locais.",
            sorted(set(relatorio_midia.clipes_proxy))))

    if getattr(relatorio_midia, "usa_proxy_fallback", False):
        avisos.append(_aviso(
            "warn", "MASTER_CAINDO_PARA_PROXY",
            "Master saindo de PROXY (original indisponivel)",
            "Com autorizacao explicita, estes clipes vao renderizar do proxy 720p "
            "em vez do original. O arquivo tera sufixo '_proxy' no nome e o log da "
            "tarefa registra a mesma lista. Geometrica e colorimetria sao as mesmas; "
            "a resolucao da fonte e que e menor.",
            sorted(set(relatorio_midia.clipes_proxy))))

    # audio_dynamics: so interessa em pistas de audio ativas (nao mudas e ligadas
    # no escopo) e quando a categoria audio_fx esta LIGADA. Campos omitidos usam
    # os mesmos defaults do player e de grafo_audio._parametros_fx.
    pistas_audio_ativas = {
        p.id for p in seq.pistas_audio()
        if not p.muted and pedido.escopo.pista_ligada(p.id)
    }
    clipes_comp: List[str] = []
    clipes_gate: List[str] = []
    for clipe in em_cena:
        if clipe.track not in pistas_audio_ativas:
            continue
        din = clipe.efeito("audio_dynamics")  # ja respeita disabled:true (regra P5)
        if din is None or not pedido.escopo.categoria_ligada("audio_fx"):
            continue
        ratio = _numero(din.get("comp_ratio"))
        if ratio is None:
            ratio = grafo_audio.DEFAULT_COMP_RATIO
        if ratio > 1.0:
            clipes_comp.append(clipe.id)
        gate_db = _numero(din.get("gate_db"))
        if gate_db is None:
            gate_db = grafo_audio.DEFAULT_GATE_DB
        if gate_db > grafo_audio.GATE_DB_DESLIGADO:
            clipes_gate.append(clipe.id)

    clipes_dinamica = sorted(set(clipes_comp) | set(clipes_gate))
    if clipes_dinamica:
        modo_audio = str(cfg.get("render.audio_cadeia") or "auto").strip().lower()
        quer_navegador = (
            (modo_audio == "navegador")
            or (modo_audio == "auto" and AUDIO_NAVEGADOR_PARIDADE_MEDIDA)
        )
        usar_reserva = True
        if quer_navegador:
            if audio_navegador is not None:
                diag_audio = dict(audio_navegador)
            else:
                from src.navegador import diagnostico_barato
                diag_audio = diagnostico_barato()
            if diag_audio.get("ok"):
                usar_reserva = False
                avisos.append(_aviso(
                    "info", "AUDIO_CADEIA_NAVEGADOR",
                    "Dinamica de audio sera processada pelo grafo WebAudio do player",
                    f"{len(clipes_dinamica)} clipe(s) com gate/compressor usarao "
                    "OfflineAudioContext via navegador headless (paridade com a tela).",
                    clipes_dinamica))
            else:
                avisos.append(_aviso(
                    "warn", "AUDIO_CADEIA_SEM_NAVEGADOR",
                    "Navegador indisponivel; dinamica de audio saira pela reserva FFmpeg",
                    str(diag_audio.get("motivo") or "Navegador headless indisponivel neste ambiente."),
                    clipes_dinamica))
        elif modo_audio == "ffmpeg":
            avisos.append(_aviso(
                "info", "AUDIO_CADEIA_RESERVA_FFMPEG",
                "Cadeia de audio configurada no modo FFmpeg",
                "render.audio_cadeia='ffmpeg': gate e compressor usam os filtros "
                "reserva do FFmpeg com as divergencias medidas abaixo.",
                clipes_dinamica))

        if usar_reserva:
            if clipes_comp:
                avisos.append(_aviso(
                    "warn", "JOELHO_COMPRESSOR_LIMITADO",
                    "Compressor com knee diferente do navegador",
                    TEXTO_JOELHO_COMPRESSOR,
                    sorted(set(clipes_comp))))
            if EXIBIR_AVISO_GATE and clipes_gate:
                avisos.append(_aviso(
                    "warn", "DETECTOR_GATE_DIVERGENTE",
                    "Gate com detector diferente do navegador",
                    TEXTO_DETECTOR_GATE,
                    sorted(set(clipes_gate))))

    # Automacao de volume / ducking / nivelador (Frente F §4.6)
    if pedido.escopo.categoria_ligada("audio_fx"):
        clipes_acima_0db: List[str] = []
        clipes_reduzidos: List[str] = []
        clipes_nivelador: List[str] = []
        clipes_duck_aprox: List[str] = []
        clipes_duck_desat: List[str] = []

        for clipe in em_cena:
            faixas_brutas = getattr(clipe, "faixas_brutas", None) or {}
            for pts_brutos in faixas_brutas.values():
                tempos_distintos = set()
                for pt in pts_brutos:
                    if not isinstance(pt, dict):
                        continue
                    v_pt = _numero(pt.get("value"))
                    if v_pt is not None and v_pt > 1.0 + 1e-12:
                        clipes_acima_0db.append(clipe.id)
                    t_raw = pt.get("time_offset_s") if pt.get("time_offset_s") is not None else pt.get("time")
                    t_pt = _numero(t_raw)
                    if t_pt is not None and v_pt is not None:
                        tempos_distintos.add(round(max(0.0, t_pt), 9))
                if len(tempos_distintos) > automacao.MAX_PONTOS_FAIXA:
                    clipes_reduzidos.append(clipe.id)
            faixas = getattr(clipe, "faixas", None) or {}
            if faixas.get("volume_nivelador"):
                clipes_nivelador.append(clipe.id)
            meta_vol = (getattr(clipe, "faixas_meta", None) or {}).get("volume")
            if isinstance(meta_vol, dict) and meta_vol.get("origem") == "ducking":
                if meta_vol.get("aproximado"):
                    clipes_duck_aprox.append(clipe.id)
                if _ducking_desatualizado(clipe, seq):
                    clipes_duck_desat.append(clipe.id)

        if clipes_acima_0db:
            avisos.append(_aviso(
                "warn", "AUTOMACAO_VOLUME_ACIMA_DE_0DB",
                "Pontos de automacao acima de 0 dB serao limitados a 1,0",
                "Na tela e no arquivo atual o teto de volume da faixa e 0 dB (1,0).",
                sorted(set(clipes_acima_0db))))
        if clipes_reduzidos:
            avisos.append(_aviso(
                "info", "AUTOMACAO_PONTOS_REDUZIDOS",
                "Faixa de automacao simplificada para <= 256 pontos",
                "Faixas acima de 256 pontos sao simplificadas em dB mantendo o contorno.",
                sorted(set(clipes_reduzidos))))
        if clipes_duck_aprox:
            avisos.append(_aviso(
                "warn", "DUCKING_SEM_TRANSCRICAO",
                "Ducking gerado por deteccao de silencio (sem transcricao)",
                "Nao havia transcricao para a voz; o ducking usou silencedetect aproximado.",
                sorted(set(clipes_duck_aprox))))
        if clipes_duck_desat:
            avisos.append(_aviso(
                "warn", "DUCKING_DESATUALIZADO",
                "Ducking pode estar desatualizado em relacao a voz",
                "Um ou mais clipes de voz usados neste ducking foram movidos, aparados ou removidos.",
                sorted(set(clipes_duck_desat))))
        if clipes_nivelador:
            avisos.append(_aviso(
                "info", "NIVELADOR_NAO_E_LUFS",
                "Nivelador por RMS em janelas (nao e normalizacao LUFS)",
                "A faixa volume_nivelador iguala frases por RMS simples (-12..0 dB), nao por EBU R128/LUFS.",
                sorted(set(clipes_nivelador))))

    # Pista com kind desconhecido (ex.: "text" do plano futuro): seus clipes
    # seriam simplesmente ignorados pelo grafo. Avisar, nunca engolir.
    clipes_pista_desconhecida: List[str] = []
    pistas_desconhecidas: List[str] = []
    for pista in seq.pistas:
        if str(pista.kind).lower() not in KINDS_PISTA_CONHECIDOS:
            pistas_desconhecidas.append(f"{pista.nome} (kind={pista.kind})")
            clipes_pista_desconhecida.extend(c.id for c in em_cena if c.track == pista.id)
    if clipes_pista_desconhecida:
        avisos.append(_aviso(
            "warn", "PISTA_KIND_DESCONHECIDO",
            "Pista de tipo desconhecido sera ignorada",
            "As pistas abaixo tem kind fora do que o motor conhece "
            f"({', '.join(sorted(KINDS_PISTA_CONHECIDOS))}): "
            f"{', '.join(pistas_desconhecidas)}. Os clipes delas NAO entram no "
            "arquivo -- mesmo comportamento da regra das pistas de IA (P1), mas "
            "declarado aqui em vez de ignorado em silencio.",
            sorted(set(clipes_pista_desconhecida))))

    # Titulos (pistas de texto): desenhados por navegador headless (titulos.py + src/navegador/).
    clipes_titulo = [c for c in em_cena if c.tipo == "text"
                     and pedido.escopo.pista_ligada(c.track)]
    if clipes_titulo:
        from src.navegador import diagnostico_barato
        from . import titulos as _titulos
        diag_nav = diagnostico_barato()
        if not diag_nav["ok"] or not _titulos.playwright_instalado():
            detalhe_nav = diag_nav.get("motivo") or (
                "O render desenha os titulos num navegador headless (pacote "
                "'playwright' + Edge/Chrome), indisponivel neste ambiente. "
                "O resto do video sai normalmente."
            )
            avisos.append(_aviso(
                "warn", "TITULOS_SEM_NAVEGADOR",
                "Titulos nao vao aparecer no arquivo",
                detalhe_nav,
                sorted({c.id for c in clipes_titulo})))
        # Caixa translucida: o desfoque do video atras (backdrop-filter) e reproduzido
        # no ffmpeg com a mascara da caixa (titulos.py), sem aviso.

    # Efeito de tipo desconhecido: seria descartado pelo grafo. disabled:true
    # NAO gera aviso (bypass deliberado, regra P5); categoria desmarcada tambem
    # nao aparece aqui porque tipos desconhecidos nao pertencem a categoria nenhuma.
    por_tipo: Dict[str, List[str]] = {}
    for clipe in em_cena:
        for e in clipe.effects or []:
            if not isinstance(e, dict):
                continue
            tipo = str(e.get("type") or "").strip()
            if not tipo or tipo in TIPOS_EFEITO_CONHECIDOS:
                continue
            if e.get("disabled"):
                continue  # bypass deliberado: escolha do editor, nao limitacao
            por_tipo.setdefault(tipo, []).append(clipe.id)
    if por_tipo:
        resumo_tipos = "; ".join(
            f"{tipo}: {', '.join(sorted(set(ids)))}" for tipo, ids in sorted(por_tipo.items()))
        avisos.append(_aviso(
            "warn", "EFEITO_TIPO_DESCONHECIDO",
            "Efeito desconhecido sera descartado",
            "Estes blocos de efeito nao existem no vocabulario do motor e serao "
            "ignorados no render (na tela o player tambem os ignora, entao e "
            "paridade -- mas o plano exige dizer, nao calar): " + resumo_tipos,
            sorted({cid for ids in por_tipo.values() for cid in ids})))

    # Clipe sem referencia nenhuma de midia: na tela ele tambem aparece vazio
    # (player.js:_videoSrcForCut devolve null), entao e PARIDADE, nao falha --
    # porem merece banner porque provavelmente e dado quebrado na timeline.
    if getattr(relatorio_midia, "sem_referencia", None):
        sem_ref = []
        for cid in relatorio_midia.sem_referencia:
            cid_str = str(cid)
            cid_base = cid_str.split("__", 1)[0]
            if cid_base.startswith(("cut_matte_", "matte_", "cut_adj_", "adj_")):
                continue
            eh_gerador = any(
                (c.id == cid or str(c.id).split("__", 1)[0] == cid_base) and (
                    getattr(c, "e_color_matte", False)
                    or getattr(c, "e_ajuste", False)
                    or getattr(c, "tipo", "") == "text"
                    or getattr(c, "kind", "") in ("color_matte", "adjustment", "text")
                    or getattr(c, "tipo", "") in ("color_matte", "adjustment", "cor")
                    or bool(getattr(c, "cor", None))
                    or str(c.id).startswith(("cut_matte_", "matte_", "cut_adj_", "adj_"))
                )
                for c in seq.clipes
            )
            if not eh_gerador:
                sem_ref.append(cid)
        if sem_ref:
            avisos.append(_aviso(
                "warn", "CLIPE_SEM_REFERENCIA_DE_MIDIA",
                "Clipe sem video_id/photo_id",
                "Estes clipes nao apontam para midia nenhuma e saem pretos no arquivo "
                "-- igual aparecem na tela. Provavelmente dado quebrado na timeline.",
                sorted(set(sem_ref))))

    # Bloco audio_render declarado ready mas o WAV sumiu do disco: fonte voltou
    # ao original (mesma decisao do export OTIO). O render segue CORRETO, porem
    # sem o tratamento -- o editor precisa saber disso antes de exportar.
    sem_tratamento = [
        (fonte.clipe_id, fonte.motivo_tratado)
        for fonte in (relatorio_midia.fontes or {}).values()
        if getattr(fonte, "motivo_tratado", None)
    ]
    if sem_tratamento:
        avisos.append(_aviso(
            "warn", "WAV_TRATADO_INDISPONIVEL",
            "Audio tratado declarado pronto sumiu do disco",
            "O bloco audio_render destes clipes diz 'ready', mas o arquivo nao "
            "esta mais no disco. A fonte volta ao ORIGINAL (apontar para arquivo "
            "inexistente seria pior) e o render sai SEM o tratamento: "
            + "; ".join(f"{cid} ({motivo})" for cid, motivo in sem_tratamento),
            [cid for cid, _ in sem_tratamento]))

    # ------------------------------------------------------------------ RESUMO
    duracao = max(0.0, fim - inicio)
    por_pista: Dict[str, Dict[str, Any]] = {}
    for pista in seq.pistas:
        if pista.e_ia:
            continue
        n = sum(1 for c in em_cena if c.track == pista.id)
        if n:
            por_pista[pista.id] = {"nome": pista.nome, "kind": pista.kind, "clipes": n}

    estimado = tamanho_estimado_bytes(seq, param, duracao)
    resumo = {
        "duracao_s": round(duracao, 3),
        "contagem_clipes": len(em_cena),
        "por_pista": por_pista,
        "fps": float(seq.fps),
        "largura": int(seq.largura),
        "altura": int(seq.altura),
        "largura_saida": param["largura"],
        "altura_saida": param["altura"],
        "preset": param["preset"],
        "rascunho": bool(param["rascunho"]),
        "encoder": param.get("encoder"),
        "tamanho_estimado_bytes": estimado,
        "tamanho_estimado_mb": round(estimado / (1024 * 1024), 1),
    }

    return {
        "pode_renderizar": not any(a["nivel"] == "block" for a in avisos),
        "avisos": avisos,
        "resumo": resumo,
    }
