"""Resolucao de fonte de midia: original x proxy x WAV tratado (pacote C).

DECISAO DE PRODUTO DO DONO DO PROJETO (plano de exportação de vídeo, não versionado, secao 2),
que este modulo apenas executa -- nao reabre:

    master   = ORIGINAL
    rascunho = PROXY
    original ausente NUNCA cai calado para o proxy.

Contexto da maquina: os originais vivem num HD externo (drive F:) que pode
estar desconectado; os proxies sao locais (CONFIG.PROXIES_DIR). O preview do
player roda em proxy (`player.js:1954`: proxy_path || filepath), ou seja, a
tela mostra 720p. O master tem de sair MELHOR que a tela; quando nao puder,
este modulo RECUSA ou marca a queda para proxy -- nunca engole.

Guarda de disponibilidade (o cuidado mais fino daqui): consultar arquivo em
drive morto pode TRAVAR segundos por chamada. Um timeline com 40 clipes faria
40 consultas caras. Entao cada letra de drive e testada UMA vez por resolucao,
com timeout curto em thread separada; drive mudo => todos os originais dele
viram "indisponiveis" sem tentar arquivo por arquivo.

O WAV tratado segue `_bloco_audio_tratado` (src/export/otio_export.py),
INCLUSIVE o caso patologico: bloco declarado "ready" mas arquivo sumido volta
ao original E registra o motivo -- apontar para arquivo inexistente e pior que
nao tratar.

Este modulo NUNCA escreve em F: (guarda copiada de _assegurar_destino_seguro,
src/export/audio_stems.py:129).
"""
import os
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from src.config import CONFIG
from src.core.storage_guards import ensure_writable_destination

# Status possiveis de uma fonte resolvida
ST_OK = "ok"
ST_INDISPONIVEL = "original_indisponivel"   # master quis original, nao deu; ha proxy
ST_AUSENTE = "ausente"                       # nem original nem proxy
ST_SEM_REFERENCIA = "sem_referencia"         # clipe sem video_id/photo_id nenhum
ST_PISTA_IGNORADA = "pista_ignorada"         # pista de IA: regra P1 do modelo


# ---------------------------------------------------------------------------
# Estruturas de resposta
# ---------------------------------------------------------------------------

@dataclass
class FonteClipe:
    """A decisao de fonte para UM clipe, com o rastro do por que."""
    clipe_id: str
    tipo_midia: str                     # "video" | "foto"
    caminho: Optional[Path]             # o arquivo que vai no -i (None se ausente)
    classe: str                         # "original" | "proxy" | "tratado" | ""
    status: str                         # ST_*
    motivo: str                         # texto humano para log/banner
    wav_tratado: Optional[Path] = None  # quando audio_render ready E existe
    motivo_tratado: Optional[str] = None  # bloco ready mas ref quebrada, etc.
    # Frente G2b: transformacao tecnica de entrada desta fonte (HDR->SDR...).
    # `filtro_entrada` e o texto que o grafo poe na entrada [i:v] ("" = nada);
    # `aviso_cor` vai para o banner (PROXY_DESATUALIZADO, LUT ainda nao aplicada).
    midia_id: Optional[int] = None
    filtro_entrada: str = ""
    filtros_exigidos: Tuple[str, ...] = ()
    aviso_cor: Optional[str] = None


@dataclass
class RelatorioMidia:
    """Agregado por render: quem falta, quem caiu para proxy, o que recusa."""
    kind_render: str = "master"
    fontes: Dict[str, FonteClipe] = field(default_factory=dict)
    ausentes: List[str] = field(default_factory=list)               # ids de clipe
    originais_indisponiveis: List[str] = field(default_factory=list)
    sem_referencia: List[str] = field(default_factory=list)
    clipes_proxy: List[str] = field(default_factory=list)           # saem de proxy NESTE render
    usa_proxy_fallback: bool = False    # master aceitou cair para proxy (marca no nome)
    usa_proxies: bool = False           # usuario escolheu explicitamente exportar com proxies
    drives_fora: List[str] = field(default_factory=list)            # letras que nao responderam
    drives_verificados: Dict[str, bool] = field(default_factory=dict)
    recusas: List[str] = field(default_factory=list)                # nao vazio => RECUSADO
    avisos_cor: List[str] = field(default_factory=list)             # G2: FILTRO_AUSENTE, PROXY_DESATUALIZADO...

    @property
    def recusado(self) -> bool:
        return bool(self.recusas)

    def callback_tratado(self) -> Callable[[Any], Optional[Path]]:
        """Callable para grafo_audio_completo(resolver_tratado=...).

        Aceita tanto o objeto Clipe quanto o id em texto, porque o contrato do
        pacote B ainda nao esta em disco para cravar uma das duas formas.
        """
        def _resolver(alvo: Any) -> Optional[Path]:
            clipe_id = getattr(alvo, "id", None) or str(alvo)
            fonte = self.fontes.get(str(clipe_id))
            return fonte.wav_tratado if fonte else None
        return _resolver


# ---------------------------------------------------------------------------
# Caminhos convencionais (puros; usados aqui e nos testes)
# ---------------------------------------------------------------------------

def caminho_proxy_video(video_id: int) -> Path:
    return CONFIG.PROXIES_DIR / f"proxy_vid_{int(video_id)}.mp4"


def caminho_proxy_foto(photo_id: int) -> Path:
    return CONFIG.PROXIES_DIR / "photos" / f"proxy_photo_{int(photo_id)}.webp"


def assegurar_destino_seguro(destino) -> Path:
    """Valida e cria a pasta de destino, recusando locais somente leitura."""
    return ensure_writable_destination(destino)


# ---------------------------------------------------------------------------
# Guardas de disco
# ---------------------------------------------------------------------------

def _drive_de(caminho: Path) -> str:
    return (caminho.drive or "C").rstrip(":").upper()


def _probe_drive(letra: str, resultado: List[bool]) -> None:
    try:
        resultado.append(os.path.exists(f"{letra}:\\"))
    except OSError:
        resultado.append(False)


def drive_responde(letra: str, timeout_s: float = 1.5) -> bool:
    """True se a RAIZ do drive responde dentro do timeout.

    Em thread separada porque `os.path.exists` numa unidade morta pode bloquear
    por segundos (requisicao ao volume que nunca retorna). Estourou o timeout =>
    trata-se como fora. A thread daemon pode ficar presa na chamada nativa ate o
    SO desistir; ela morre com o processo e nao segura a resolucao.
    """
    letra = (letra or "").rstrip(":").upper()
    if not letra:
        return False
    resultado: List[bool] = []
    t = threading.Thread(target=_probe_drive, args=(letra, resultado), daemon=True)
    t.start()
    t.join(timeout_s)
    return bool(resultado and resultado[0])


# ---------------------------------------------------------------------------
# WAV tratado (contrato F3/H1, copiado de otio_export._bloco_audio_tratado)
# ---------------------------------------------------------------------------

def wav_tratado_do_clipe(clipe) -> Tuple[Optional[Path], Optional[str]]:
    """(caminho, None) se ha tratamento pronto NO DISCO; (None, motivo) se o
    bloco declara ready mas o arquivo sumiu; (None, None) se nao ha tratamento.

    O WAV contem SOMENTE o trecho [in,out] da fonte e comeca em ZERO: quem
    trocar a fonte precisa zerar os dois ranges (responsabilidade do grafo de
    audio, que recebe este caminho via resolver_tratado).
    """
    for e in (clipe.effects or []):
        if not isinstance(e, dict) or e.get("type") != "audio_render":
            continue
        if e.get("status") != "ready":
            continue
        ref = e.get("ref")
        if not isinstance(ref, str) or not ref.strip():
            return None, "audio_render pronto sem 'ref' no bloco de efeitos"
        candidato = Path(ref)
        if not candidato.is_absolute():
            # Contrato F3: ref relativa ao BASE_DIR (data/audio_tratado/<id>/<hash>.wav).
            candidato = CONFIG.BASE_DIR / candidato
        if not candidato.is_file():
            return None, f"ref de audio tratado nao encontrada no disco: {ref}"
        return candidato, None
    return None, None


# ---------------------------------------------------------------------------
# Carga de metadados (banco) com injecao para testes
# ---------------------------------------------------------------------------

def _decidir_cor_entrada(fonte: FonteClipe, linha: Optional[Dict[str, Any]],
                         original: Optional[Path], existe_original: Optional[bool],
                         master: bool) -> FonteClipe:
    """Frente G2b: transformacao tecnica da midia para ESTA fonte.

    Proxy assado com OUTRA especificacao nao tem volta (nao da para "desassar"
    um tonemap): rascunho/usar_proxies trocam para o original quando ele
    existe, como ja fazem sem proxy; sem original, seguem no proxy e avisam
    PROXY_DESATUALIZADO (nunca em silencio).
    """
    from src.color import transformacao

    if linha is None or fonte.caminho is None or fonte.classe not in ("original", "proxy"):
        return fonte
    fonte.midia_id = linha.get("id")
    info = transformacao.estado_proxy(linha)
    if fonte.classe == "proxy" and info["estado"] == "desatualizado" and existe_original and original:
        fonte.caminho = original
        fonte.classe = "original"
        fonte.motivo = (fonte.motivo + " Proxy com transformacao de cor antiga "
                        "(PROXY_DESATUALIZADO): usando o original.")
    filtro, aviso = transformacao.aplicar_no_grafo(fonte.classe, linha)
    fonte.filtro_entrada = filtro
    fonte.filtros_exigidos = transformacao.filtros_necessarios(info["spec"]) if filtro else ()
    if aviso == "PROXY_DESATUALIZADO":
        aviso = ("PROXY_DESATUALIZADO: o proxy foi gerado com outra transformacao de cor "
                 "e o original nao esta disponivel; regenere o proxy da midia.")
    elif fonte.classe == "original" and info["estado"] == "desatualizado" and not master:
        aviso = aviso or ("PROXY_DESATUALIZADO: rascunho saiu do original porque o proxy "
                          "tem transformacao de cor antiga.")
    if aviso is None and info["spec"] is None and transformacao.transfer_hdr(linha):
        nome = original.name if original else f"video {fonte.midia_id}"
        aviso = (f"HDR_SEM_CONVERSAO: {nome} é HDR e a conversão para SDR está desligada "
                 "nesta mídia; o clipe sai com o HDR cru (lavado ou estourado).")
    fonte.aviso_cor = aviso
    return fonte


def _revelar_foto_raw(fonte: FonteClipe, photo_id: Optional[int],
                     rel: "RelatorioMidia") -> FonteClipe:
    """Estágio 4A (CR2): o ffmpeg não revela RAW -- o master recebia o .CR2 cru
    enquanto a tela mostra a revelação do rawpy. Troca a entrada pelo JPEG em
    resolução total revelado com os MESMOS parâmetros do proxy (cache por
    hash dos parâmetros). Falhou a revelação: recusa, nunca manda o RAW cru.
    """
    if fonte.classe != "original" or fonte.caminho is None or photo_id is None:
        return fonte
    from src.media import image_processing as _img
    if not _img.e_raw(fonte.caminho):
        return fonte
    revelado = _img.raw_revelado_em_cache(int(photo_id), fonte.caminho)
    if revelado is None:
        rel.recusas.append(f"Foto RAW {fonte.caminho.name} não pôde ser revelada (rawpy); "
                           "o master não usa o RAW cru.")
        return fonte
    fonte.caminho = revelado
    fonte.motivo += " RAW revelado pelo rawpy (mesmos parâmetros da pré-visualização)."
    return fonte


def _carregar_do_banco(tipo: str, midia_id: int) -> Optional[Dict[str, Any]]:
    """Linha de video/photo pelo id; None se sumiu do banco. Import tardio:
    testes sem banco injetam `buscar_midia` e nunca chegam aqui."""
    from src.db.connection import get_db
    from src.db.repositories.media import MediaRepository
    with get_db() as conn:
        if tipo == "foto":
            return MediaRepository.get_photo(conn, int(midia_id))
        return MediaRepository.get_video(conn, int(midia_id))


# ---------------------------------------------------------------------------
# O resolver
# ---------------------------------------------------------------------------

def resolver_fontes(seq, pedido, *,
                    buscar_midia: Optional[Callable[[str, int], Optional[Dict[str, Any]]]] = None,
                    checar_drive: Optional[Callable[[str], bool]] = None,
                    timeout_drive_s: float = 1.5,
                    capacidades_ffmpeg: Optional[Dict[str, Any]] = None) -> RelatorioMidia:
    """Resolve original x proxy x tratado para todo clipe da sequencia.

    `buscar_midia(tipo, id)` e `checar_drive(letra)` existem para os testes
    simularem HD fora e midia apagada SEM tocar no banco nem depender de o F:
    estar conectado. Em producao vale a carga real.

    Politica (secao 2 do plano):
      - midia totalmente ausente (nem proxy)          -> RECUSADO, listando;
      - master, original indisponivel, sem permissao   -> RECUSADO (HD parece fora);
      - master, original indisponivel, COM permissao   -> proxy + sufixo _proxy;
      - rascunho                                        -> proxy; sem proxy, original
        (rascunho nao pode falhar por falta de proxy).
    """
    buscar = buscar_midia or _carregar_do_banco
    usar_proxies = bool(getattr(pedido, "usar_proxies", False))
    rel = RelatorioMidia(
        kind_render=str(getattr(pedido, "kind", "master")),
        usa_proxies=usar_proxies
    )
    master = rel.kind_render != "draft"

    cache_drives: Dict[str, bool] = {}

    def _drive_ok(letra: str) -> bool:
        letra = (letra or "").upper()
        if letra not in cache_drives:
            checa = checar_drive or (lambda l: drive_responde(l, timeout_drive_s))
            cache_drives[letra] = bool(checa(letra))
        return cache_drives[letra]

    cache_midias: Dict[Tuple[str, int], Optional[Dict[str, Any]]] = {}

    def _midia(tipo: str, midia_id: Optional[int]) -> Optional[Dict[str, Any]]:
        if midia_id is None:
            return None
        chave = (tipo, int(midia_id))
        if chave not in cache_midias:
            try:
                cache_midias[chave] = buscar(tipo, int(midia_id))
            except Exception as e:
                # Banco fora do ar e condicao de recusa, nao de crash: registra
                # como midia desconhecida e deixa a politica decidir.
                cache_midias[chave] = None
                rel.recusas.append(f"Falha ao consultar {tipo} {midia_id} no banco: {e}")
        return cache_midias[chave]

    pistas_ia = {p.id for p in seq.pistas if p.e_ia}

    for clipe in seq.clipes:
        if clipe.track in pistas_ia:
            rel.fontes[clipe.id] = FonteClipe(
                clipe.id, "video", None, "", ST_PISTA_IGNORADA,
                "Pista de IA nao entra no render (regra P1).")
            continue

        eh_matte = (
            getattr(clipe, "e_color_matte", False)
            or getattr(clipe, "kind", "") == "color_matte"
            or getattr(clipe, "tipo", "") in ("color_matte", "cor")
            or bool(getattr(clipe, "cor", None))
            or str(getattr(clipe, "id", "")).startswith(("cut_matte_", "matte_"))
        )
        if eh_matte:
            fonte_m = FonteClipe(
                clipe.id, "video", None, "gerador", ST_OK,
                "Cor sólida gerada sinteticamente (lavfi color).")
            rel.fontes[clipe.id] = fonte_m
            base_id = str(clipe.id).split("__", 1)[0]
            if base_id != str(clipe.id):
                rel.fontes[base_id] = fonte_m
            continue

        eh_ajuste = (
            getattr(clipe, "e_ajuste", False)
            or getattr(clipe, "kind", "") == "adjustment"
            or getattr(clipe, "tipo", "") == "adjustment"
            or str(getattr(clipe, "id", "")).startswith(("cut_adj_", "adj_"))
        )
        if eh_ajuste:
            fonte_a = FonteClipe(
                clipe.id, "video", None, "ajuste", ST_OK,
                "Camada de ajuste sintética (efeitos compostos sobre as pistas inferiores).")
            rel.fontes[clipe.id] = fonte_a
            base_id = str(clipe.id).split("__", 1)[0]
            if base_id != str(clipe.id):
                rel.fontes[base_id] = fonte_a
            continue

        if getattr(clipe, "tipo", "") == "text" or getattr(clipe, "kind", "") == "text":
            fonte_t = FonteClipe(
                clipe.id, "video", None, "titulo", ST_OK,
                "Título gerado sinteticamente.")
            rel.fontes[clipe.id] = fonte_t
            base_id = str(clipe.id).split("__", 1)[0]
            if base_id != str(clipe.id):
                rel.fontes[base_id] = fonte_t
            continue

        e_foto = clipe.e_foto
        tipo_midia = "foto" if e_foto else "video"
        midia_id = clipe.photo_id if e_foto else clipe.video_id

        if midia_id is None:
            # Sem referencia nenhuma: na tela o player tambem mostra nada
            # (player.js:_videoSrcForCut devolve null). Render preto aqui e
            # PARIDADE, nao mentira -- por isso WARN no banner, nao bloqueio.
            rel.sem_referencia.append(clipe.id)
            rel.fontes[clipe.id] = FonteClipe(
                clipe.id, tipo_midia, None, "", ST_SEM_REFERENCIA,
                "Clipe sem video_id/photo_id; na tela ele tambem aparece vazio.")
            continue

        linha = _midia(tipo_midia, midia_id)
        original_bruto = (linha or {}).get("filepath")
        original = Path(original_bruto) if original_bruto else None
        proxy = caminho_proxy_foto(midia_id) if e_foto else caminho_proxy_video(midia_id)

        # --- WAV tratado primeiro: quando pronto NO DISCO ele SUBSTITUI a fonte
        # inteira (original nem e consultado para tocar).
        wav, motivo_wav = wav_tratado_do_clipe(clipe)
        if wav is not None:
            rel.fontes[clipe.id] = FonteClipe(
                clipe.id, tipo_midia, wav, "tratado", ST_OK,
                "Fonte trocada pelo WAV tratado (audio_render ready); "
                "o WAV comeca em ZERO e cobre so [in,out].",
                wav_tratado=wav)
            continue
        # motivo_wav != None aqui: o bloco dizia ready e o arquivo sumiu. Mantem
        # a fonte normal e registra o motivo no campo abaixo -- apontar para
        # arquivo inexistente e pior que nao tratar (mesma decisao do OTIO).

        existe_original: Optional[bool]  # None = nao deu para perguntar (drive fora)
        if original is None:
            existe_original = False
            motivo_original = "clipe aponta para midia sem filepath no banco"
        else:
            letra = _drive_de(original)
            if not _drive_ok(letra):
                existe_original = None
                rel.drives_fora.append(letra)
                motivo_original = f"drive {letra}: nao respondeu (parece desconectado)"
            else:
                try:
                    existe_original = original.is_file()
                except OSError:
                    existe_original = None
                    motivo_original = f"consulta ao arquivo falhou ({original})"
                else:
                    motivo_original = "" if existe_original else \
                        f"arquivo original nao encontrado: {original}"

        proxy_existe = _arquivo_existe_local(proxy)

        if usar_proxies:
            if proxy_existe:
                fonte = FonteClipe(clipe.id, tipo_midia, proxy, "proxy", ST_OK,
                                   "Render sai do PROXY (escolha do usuário no modal).")
                rel.clipes_proxy.append(clipe.id)
            elif existe_original:
                fonte = FonteClipe(clipe.id, tipo_midia, original, "original", ST_OK,
                                   "Proxy não encontrado; usando original como fallback.")
            else:
                fonte = FonteClipe(clipe.id, tipo_midia, None, "", ST_AUSENTE,
                                   (motivo_original or "original indisponivel")
                                   + f"; e sem proxy ({proxy}).")
                rel.ausentes.append(clipe.id)
        elif master:
            if existe_original:
                fonte = FonteClipe(clipe.id, tipo_midia, original, "original", ST_OK,
                                   "Master sai do ORIGINAL.")
            elif proxy_existe:
                fonte = FonteClipe(clipe.id, tipo_midia, proxy, "proxy", ST_INDISPONIVEL,
                                   (motivo_original or "original indisponivel")
                                   + "; proxy local disponivel.")
                rel.originais_indisponiveis.append(clipe.id)
            else:
                fonte = FonteClipe(clipe.id, tipo_midia, None, "", ST_AUSENTE,
                                   (motivo_original or "original indisponivel")
                                   + f"; e sem proxy ({proxy}).")
                rel.ausentes.append(clipe.id)
        else:  # rascunho
            if proxy_existe:
                fonte = FonteClipe(clipe.id, tipo_midia, proxy, "proxy", ST_OK,
                                   "Rascunho sai do PROXY.")
                rel.clipes_proxy.append(clipe.id)
            elif existe_original:
                fonte = FonteClipe(clipe.id, tipo_midia, original, "original", ST_OK,
                                   "Rascunho sem proxy; usando o original "
                                   "(rascunho nao falha por falta de proxy).")
            else:  # original sumido ou drive mudo, e sem proxy
                fonte = FonteClipe(clipe.id, tipo_midia, None, "", ST_AUSENTE,
                                   (motivo_original or "original indisponivel")
                                   + f"; e sem proxy ({proxy}).")
                rel.ausentes.append(clipe.id)

        fonte.motivo_tratado = motivo_wav
        if not e_foto:
            fonte = _decidir_cor_entrada(fonte, linha, original, existe_original, master)
        else:
            fonte = _revelar_foto_raw(fonte, midia_id, rel)
        rel.fontes[clipe.id] = fonte

    # ---- Politica agregada -------------------------------------------------
    if rel.ausentes:
        rel.recusas.append(
            "Midia AUSENTE (nem original nem proxy) nos clipes: "
            + ", ".join(rel.ausentes)
            + ". Renderizar preto no lugar deles seria mentir.")

    if master and not usar_proxies and rel.originais_indisponiveis:
        if not bool(getattr(pedido, "permitir_fallback_proxy", False)):
            letras = sorted(set(rel.drives_fora)) or ["?"]
            rel.recusas.append(
                "MASTER sem original disponivel e fallback para proxy nao permitido "
                f"(permitir_fallback_proxy=False). Clipes afetados: "
                + ", ".join(rel.originais_indisponiveis)
                + f". Drive(s) envolvido(s): {', '.join(letras)} -- o HD dos originais "
                  "parece desconectado; conecte-o ou autorize o fallback para proxy.")
        else:
            rel.usa_proxy_fallback = True
            rel.clipes_proxy = sorted(set(rel.originais_indisponiveis))

    _politica_cor(rel, master, capacidades_ffmpeg)

    rel.clipes_proxy = sorted(set(rel.clipes_proxy))
    rel.drives_verificados = dict(cache_drives)
    rel.drives_fora = sorted(set(rel.drives_fora))
    return rel


def _politica_cor(rel: "RelatorioMidia", master: bool,
                  caps: Optional[Dict[str, Any]]) -> None:
    """Frente G2a/G2c: filtro de cor ausente RECUSA o master e AVISA o rascunho.

    Mesma regra do original ausente: o master nao sai "lavado" em silencio. No
    rascunho a transformacao e retirada da fonte (o clipe sai sem conversao) e
    o banner diz por que (FILTRO_AUSENTE).
    """
    from src.media import capacidades as _caps

    exigidos = sorted({f for fonte in rel.fontes.values() for f in fonte.filtros_exigidos})
    avisos = []
    if exigidos:
        snapshot = caps if caps is not None else _caps.capacidades()
        falta = _caps.faltantes(*exigidos, caps=snapshot)
        if falta:
            afetados = sorted({fid for fid, f in rel.fontes.items()
                               if set(f.filtros_exigidos) & set(falta)})
            msg = _caps.mensagem_ausente(falta, "converter HDR em SDR", snapshot.get("caminho", ""))
            if master:
                rel.recusas.append(f"FILTRO_AUSENTE: {msg} Clipes afetados: {', '.join(afetados)}.")
            else:
                avisos.append(f"FILTRO_AUSENTE: {msg} No rascunho os clipes "
                              f"{', '.join(afetados)} saem sem conversao de cor.")
                for fid in afetados:
                    rel.fontes[fid].filtro_entrada = ""
                    rel.fontes[fid].filtros_exigidos = ()
    for fonte in rel.fontes.values():
        if fonte.aviso_cor and fonte.aviso_cor not in avisos:
            avisos.append(fonte.aviso_cor)
    rel.avisos_cor = avisos


def _arquivo_existe_local(caminho: Path) -> bool:
    """exists() tolerante: proxies sao LOCAIS, entao consulta direta e barata."""
    try:
        return caminho.is_file()
    except OSError:
        return False
