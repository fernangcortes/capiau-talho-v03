"""Vocabulário de nomes do projeto: quem existe, como se escreve e como é chamado.

Sai do cadastro (tabelas person e entity), sem lista à parte para manter. Serve para:
  - ensinar os nomes ao transcritor antes de ele ouvir (para_transcritor);
  - corrigir a grafia na fala já transcrita (corrigir_projeto), sem IA e sem custo;
  - achar a pessoa na busca pelo nome, pelo apelido ou pela personagem (search/pessoas.py).

Em `aliases` há dois tipos de item, e a diferença importa:
  "Suzy"                               apelido: a pessoa é mesmo chamada assim. Vale na busca;
                                       na fala fica como foi dito.
  {"errado": "Wambi", "certo": "..."}  grafia errada: corrigida em todo lugar, na fala também.
"""
import difflib
import json
import re
import sqlite3
import unicodedata
from functools import lru_cache
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from src.db.repositories.entities import is_identifying_name

# Palavra que o cadastro usa para dizer o que a pessoa faz ("Daniel Foto", "Júlia Arte")
FUNCOES = frozenset("""ator atriz arte som foto fotografia figurino maquiagem produção producao set direção direcao
diretor diretora roteiro montador montadora montagem edição edicao editor editora assistente estagiário estagiario
estagiária estagiaria motorista psicóloga psicologa psicólogo psicologo dublê duble câmera camera elétrica eletrica
maquinária maquinaria luz platô plato cenografia cenógrafo cenografo técnico tecnico de da do das dos e""".split())

_PALAVRA = re.compile(r"[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’-][A-Za-zÀ-ÖØ-öø-ÿ]+)*")
MIN_LETRAS = 4  # abaixo disso a coincidência de som é fácil demais ("Tim", "Bee")


def sem_acento(texto: str) -> str:
    return unicodedata.normalize("NFKD", texto or "").encode("ascii", "ignore").decode().lower()


def som(palavra: str) -> str:
    """Chave do som em português: "Radha" e "Rada", "Moyses" e "Moisés", "Wambier" e "Vambier" dão a mesma."""
    p = re.sub(r"[^a-zç]", "", unicodedata.normalize("NFKD", (palavra or "").lower().replace("ç", "ss"))
               .encode("ascii", "ignore").decode())
    for de, para in (("ph", "f"), ("ch", "x"), ("sh", "x"), ("lh", "li"), ("nh", "ni"), ("th", "t"), ("dh", "d"),
                     ("h", ""), ("y", "i"), ("w", "v"), ("qu", "k"), ("ck", "k"), ("k", "c")):
        p = p.replace(de, para)
    p = re.sub(r"c(?=[ei])", "s", p)
    p = re.sub(r"g(?=[ei])", "j", p)
    p = re.sub(r"(?<=[aeiou])s(?=[aeiou])", "z", p)
    p = re.sub(r"(.)\1+", r"\1", p)
    p = re.sub(r"z$", "s", p)
    return re.sub(r"[mn]$", "n", p)


def _itens(bruto: Any) -> List[Any]:
    try:
        lido = json.loads(bruto) if isinstance(bruto, str) else bruto
    except ValueError:
        return []
    return lido if isinstance(lido, list) else []


def nome_falado(nome: str) -> List[str]:
    """O nome sem a função do cadastro: "Vitor Produção" -> ["Vitor"]; "Beto Produção de Set" -> ["Beto"]."""
    partes = (nome or "").split()
    while len(partes) > 1 and partes[-1].lower() in FUNCOES:
        partes.pop()
    return partes


def pessoas(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
    """Pessoas reais do projeto: {"nome", "falado", "apelidos", "personagens"}, person e entity juntas."""
    achadas: Dict[str, Dict[str, Any]] = {}

    def juntar(nome: Any, aliases: Any) -> None:
        nome = (nome or "").strip()
        if not is_identifying_name(nome) or not nome[:1].isupper():
            return  # "motorista 01", "pendrive roxo": rótulo, não nome próprio
        p = achadas.setdefault(nome, {"nome": nome, "falado": nome_falado(nome), "apelidos": [], "personagens": []})
        p["apelidos"] += [a.strip() for a in _itens(aliases) if isinstance(a, str) and a.strip() and a.strip() not in p["apelidos"]]

    try:
        for r in conn.execute("SELECT name, aliases FROM person WHERE project_id = ?", (project_id,)):
            juntar(r[0], r[1])
    except sqlite3.Error:
        pass
    try:
        for r in conn.execute("SELECT name, aliases FROM entity WHERE project_id = ? AND entity_type = 'person' AND status = 'confirmed' "
                              "AND IFNULL(realm, 'production') = 'production'", (project_id,)):
            juntar(r[0], r[1])
        for r in conn.execute("SELECT s.name, s.aliases, p.name FROM entity s JOIN entity p ON p.id = s.linked_entity_id "
                              "WHERE s.project_id = ? AND s.realm = 'story' AND IFNULL(s.status, '') != 'rejected'", (project_id,)):
            if r[2] in achadas:
                achadas[r[2]]["personagens"] += [r[0], *[a for a in _itens(r[1]) if isinstance(a, str)]]
    except sqlite3.Error:
        pass  # banco antigo, sem as colunas de curadoria
    return list(achadas.values())


def para_transcritor(conn: sqlite3.Connection, project_id: int, max_termos: int = 200) -> List[str]:
    """Nomes que o transcritor deve reconhecer: pessoas, apelidos e personagens do roteiro."""
    termos: List[str] = []
    for p in pessoas(conn, project_id):
        termos += [" ".join(p["falado"]), *p["apelidos"]]
    try:
        termos += [r[0] for r in conn.execute("SELECT name FROM entity WHERE project_id = ? AND entity_type = 'person' "
                                              "AND realm = 'story' AND IFNULL(status, '') != 'rejected'", (project_id,))]
    except sqlite3.Error:
        pass
    vistos, saida = set(), []
    for t in termos:
        t = " ".join(str(t).split()[:6])  # limite da AssemblyAI: 6 palavras por termo
        t = (t.title() if t.isupper() else t).replace("âo", "ão")  # personagem vem em maiúsculas; "Joâo" é erro de digitação
        if len(t) >= 3 and t.lower() not in FUNCOES and t.lower() not in vistos:
            vistos.add(t.lower())
            saida.append(t)
    return saida[:max_termos]


# ── Grafia pelo som ─────────────────────────────────────────────────────────

_LIGACAO = frozenset("as os um uma do da dos das de no na nos nas ao com por pra para que mas se então aí ele ela seu sua oi tem foi é".split())


class GrafiaPeloSom:
    """Troca a palavra que soa igual a um nome do cadastro pela grafia do cadastro.

    Só palavra com inicial maiúscula e 4+ letras. Diferença só de acento fica (o cadastro também
    erra acento). Se dois nomes do projeto soam igual ("Luis" e "Luiz"), não escolhe. "Tiago
    Leifert" não vira "Thiago": o sobrenome diz que é outra pessoa.
    """

    def __init__(self, nomes: Iterable[str], comuns: Iterable[str] = ()):
        """`comuns`: palavras que o próprio material usa em minúscula; essas nunca viram nome."""
        self.comuns = frozenset(comuns)
        self._sons: Dict[str, str] = {}
        self.por_som: Dict[str, Dict[str, List[Tuple[int, List[str]]]]] = {}
        for nome in nomes:
            partes = nome_falado(nome)
            for i, parte in enumerate(partes):
                if len(parte) >= MIN_LETRAS and parte[0].isupper() and parte.lower() not in FUNCOES:
                    self.por_som.setdefault(som(parte), {}).setdefault(parte, []).append((i, partes))

    def trocar(self, texto: str) -> Tuple[str, List[Tuple[str, str]]]:
        if not self.por_som or not isinstance(texto, str):
            return texto, []
        palavras = list(_PALAVRA.finditer(texto))
        saida, feitas = texto, []
        for i in range(len(palavras) - 1, -1, -1):
            m = palavras[i]
            nova = self._grafia(texto, palavras, i)
            if nova:
                saida = saida[:m.start()] + nova + saida[m.end():]
                feitas.append((m.group(), nova))
        return saida, feitas[::-1]

    def _grafia(self, texto: str, palavras: Sequence[Any], i: int) -> Optional[str]:
        p = palavras[i].group()
        if len(p) < MIN_LETRAS or not p[0].isupper() or p.lower() in self.comuns:
            return None
        chave = self._sons.get(p) or self._sons.setdefault(p, som(p))
        opcoes = self.por_som.get(chave) or {}
        if len({sem_acento(o) for o in opcoes}) != 1:
            return None
        certa, donos = next(iter(opcoes.items()))
        if sem_acento(certa) == sem_acento(p):
            return None

        def vizinha(j: int) -> Optional[str]:
            """Palavra colada (só espaço no meio) que também parece nome próprio."""
            if not 0 <= j < len(palavras):
                return None
            a, b = sorted((i, j))
            entre = texto[palavras[a].end():palavras[b].start()]
            v = palavras[j].group()
            # "O Moisés abriu": artigo em começo de frase tem maiúscula, mas não é nome
            return v if entre.isspace() and v[0].isupper() and len(v) > 1 and v.lower() not in FUNCOES | _LIGACAO else None

        for pos, partes in donos:
            if pos == 0:
                seguinte = vizinha(i + 1)
                if not seguinte or len(partes) == 1 or som(seguinte) == som(partes[1]):
                    return certa.upper() if p.isupper() else certa
            else:
                anterior = vizinha(i - 1)
                if anterior is None or som(anterior) == som(partes[pos - 1]):
                    return certa.upper() if p.isupper() else certa
        return None


@lru_cache(maxsize=8)
def grafia_pelo_som(nomes: Tuple[str, ...]) -> GrafiaPeloSom:
    return GrafiaPeloSom(nomes)


# ── Fala transcrita ─────────────────────────────────────────────────────────

_CABECALHOS_CREDITOS = frozenset("""creditos créditos elenco equipe tecnica técnica ficha realizacao realização
producao produção direcao direção elenco principal participacao participação especial agradecimentos
apoio patrocinio patrocínio distribuicao distribuição musica música trilha sonora pos-producao pós-produção
finalizacao finalização casting equipe de producao equipe de produção""".split("\n")[0:1] + [
    "créditos", "creditos", "elenco", "equipe", "equipe técnica", "equipe tecnica",
    "ficha técnica", "ficha tecnica", "realização", "realizacao", "produção", "producao",
    "direção", "direcao", "agradecimentos", "apoio", "patrocínio", "patrocinio",
    "participação especial", "participacao especial", "elenco principal", "finalização", "finalizacao",
])


def _tc_tem_regra_nivel(conn: sqlite3.Connection) -> bool:
    try:
        cols = {r[1] for r in conn.execute("PRAGMA table_info(transcript_correcao)").fetchall()}
        return "regra" in cols and "nivel" in cols
    except sqlite3.Error:
        return False


def _normalizar_lista_str(bruto: Any) -> List[str]:
    if bruto is None:
        return []
    if isinstance(bruto, str):
        try:
            bruto = json.loads(bruto)
        except ValueError:
            bruto = [p.strip() for p in re.split(r"[\n,;]+", bruto) if p.strip()]
    if not isinstance(bruto, (list, tuple, set)):
        return []
    out: List[str] = []
    vistos = set()
    for item in bruto:
        s = str(item or "").strip().lower()
        if s and s not in vistos:
            vistos.add(s)
            out.append(s)
    return out


def _ler_nunca_trocar_config(conn: sqlite3.Connection, project_id: int) -> List[str]:
    """Lê `vocabulario.nunca_trocar` com precedência project_setting -> app_setting -> SettingsService."""
    for sql, params in (
        ("SELECT value_json FROM project_setting WHERE project_id = ? AND key = ?", (project_id, "vocabulario.nunca_trocar")),
        ("SELECT value_json FROM app_setting WHERE key = ?", ("vocabulario.nunca_trocar",)),
    ):
        try:
            row = conn.execute(sql, params).fetchone()
            if row is not None and row[0] is not None:
                return _normalizar_lista_str(row[0])
        except sqlite3.Error:
            pass
    try:
        from src.services.settings_service import SettingsService
        return _normalizar_lista_str(SettingsService.get_settings(project_id).get("vocabulario.nunca_trocar"))
    except Exception:
        return []


def _palavras_comuns_projeto(conn: sqlite3.Connection, project_id: int) -> set[str]:
    try:
        rows = conn.execute(
            "SELECT DISTINCT t.word FROM transcript t JOIN video v ON v.id = t.video_id WHERE v.project_id = ?",
            (project_id,),
        ).fetchall()
    except sqlite3.Error:
        return set()
    return {
        tok.lower()
        for (w,) in rows
        if w and str(w)[0].islower()
        for tok in _PALAVRA.findall(str(w))
    }


def _corretor(conn: sqlite3.Connection, project_id: int) -> Tuple[Dict[str, str], GrafiaPeloSom]:
    from src.nlp.name_fixer import carregar_regras
    comuns = _palavras_comuns_projeto(conn, project_id) | set(_ler_nunca_trocar_config(conn, project_id))
    return (carregar_regras(project_id, conn, so_grafia=True), GrafiaPeloSom([p["nome"] for p in pessoas(conn, project_id)], comuns))


def guardar_original(
    conn: sqlite3.Connection,
    video_id: int,
    antes: Sequence[Dict[str, Any]],
    depois: Sequence[Dict[str, Any]],
    *,
    origem: str = "local",
    regra: Optional[str] = None,
    nivel: str = "certeza",
) -> None:
    """Registra em transcript_correcao como o transcritor tinha escrito cada palavra trocada."""
    tem_extras = _tc_tem_regra_nivel(conn)
    linhas = []
    for k, p in enumerate(depois):
        fim = depois[k + 1]["_i"] if k + 1 < len(depois) else len(antes)
        originais = antes[p["_i"]:fim]
        era = " ".join(str(o["word"]) for o in originais)
        if era != str(p["word"]):
            if tem_extras:
                linhas.append((video_id, originais[0]["start_time"], originais[-1]["end_time"], era, p["word"], origem, regra, nivel))
            else:
                linhas.append((video_id, originais[0]["start_time"], originais[-1]["end_time"], era, p["word"], origem))
    if not linhas:
        return
    if tem_extras:
        conn.executemany(
            "INSERT INTO transcript_correcao (video_id, start_time, end_time, antes, depois, origem, regra, nivel) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
            linhas,
        )
    else:
        conn.executemany(
            "INSERT INTO transcript_correcao (video_id, start_time, end_time, antes, depois, origem) "
            "VALUES (?, ?, ?, ?, ?, ?)",
            linhas,
        )


def sugestoes(conn: sqlite3.Connection, project_id: int) -> Dict[Tuple[str, str], int]:
    """Trocas que o dicionário do projeto pede na fala, mas que mudam o nome e ninguém conferiu: {(era, ficaria): vezes}."""
    from src.nlp.name_fixer import _aliases_da_tabela
    certas = {r for t in ("entity", "person") for r in _aliases_da_tabela(conn, t, project_id, True)}
    apelidos = {re.escape(a).lower() for p in pessoas(conn, project_id) for a in p["apelidos"]}
    duvida = {p: c for t in ("entity", "person") for p, c in _aliases_da_tabela(conn, t, project_id)
              if (p, c) not in certas and p.lower().replace("\\b", "") not in apelidos}
    contagem: Dict[Tuple[str, str], int] = {}
    regras = dict(sorted(duvida.items(), key=lambda r: -len(r[0])))
    nada = GrafiaPeloSom([])
    por_video: Dict[int, List[Dict[str, Any]]] = {}
    for vid, w, s in conn.execute("SELECT t.video_id, t.word, t.speaker_id FROM transcript t JOIN video v ON v.id = t.video_id "
                                  "WHERE v.project_id = ? ORDER BY t.video_id, t.start_time, t.id", (project_id,)):
        por_video.setdefault(vid, []).append({"word": w, "start_time": 0.0, "end_time": 0.0, "speaker_id": s})
    for palavras in por_video.values() if regras else ():
        for t in corrigir_palavras(palavras, regras, nada)[1]:
            contagem[tuple(t)] = contagem.get(tuple(t), 0) + 1
    return contagem


def corrigir_palavras(palavras: Sequence[Dict[str, Any]], regras: Dict[str, str],
                      pelo_som: GrafiaPeloSom) -> Tuple[List[Dict[str, Any]], List[Tuple[str, str]]]:
    """Corrige nomes numa lista de palavras com tempo ({"word", "start_time", "end_time", ...}).

    Os tempos ficam. Se a grafia certa tem menos palavras, a primeira herda o intervalo das outras;
    se tem mais, entra inteira na última palavra trocada.
    """
    saida = [dict(p, _i=k) for k, p in enumerate(palavras)]  # _i: posição original, para guardar_original
    feitas: List[Tuple[str, str]] = []
    if not saida:
        return saida, feitas

    def juntar() -> Tuple[str, List[int]]:
        inicio, n = [], 0
        for p in saida:
            inicio.append(n)
            n += len(str(p["word"])) + 1
        return "".join(str(p["word"]) + " " for p in saida), inicio

    texto, inicio = juntar()
    for padrao, certo in regras.items():
        try:
            achados = list(re.finditer(padrao, texto, flags=re.IGNORECASE))
        except re.error:
            continue
        mudou = False
        for m in reversed(achados):
            if not m.group().strip() or not certo.strip() or m.group() == certo:
                continue
            idx = [k for k, ini in enumerate(inicio) if ini < m.end() and ini + len(str(saida[k]["word"])) > m.start()]
            if not idx or len({saida[k].get("speaker_id") for k in idx}) > 1:
                continue
            a, z = idx[0], idx[-1]
            prefixo = texto[inicio[a]:m.start()]
            sufixo = texto[m.end():inicio[z] + len(str(saida[z]["word"]))]
            novas = certo.split()
            if len(novas) > len(idx):
                novas = novas[:len(idx) - 1] + [" ".join(novas[len(idx) - 1:])]
            novas[0], novas[-1] = prefixo + novas[0], novas[-1] + sufixo
            fim = saida[z]["end_time"]
            for k, nova in zip(idx, novas):
                saida[k]["word"] = nova
            saida[idx[len(novas) - 1]]["end_time"] = fim
            for k in reversed(idx[len(novas):]):
                del saida[k]
            feitas.append((m.group(), certo))
            mudou = True
            # as posições do que vem ANTES continuam valendo: a volta é de trás para a frente
        if mudou:
            texto, inicio = juntar()

    # Pelo som: precisa da frase para olhar o vizinho, mas troca palavra por palavra
    achadas = list(_PALAVRA.finditer(texto))
    k = len(saida) - 1
    for i in range(len(achadas) - 1, -1, -1):
        nova = pelo_som._grafia(texto, achadas, i) if pelo_som.por_som else None
        if not nova:
            continue
        m = achadas[i]
        while inicio[k] > m.start():
            k -= 1
        w = str(saida[k]["word"])
        d = m.start() - inicio[k]
        saida[k]["word"] = w[:d] + nova + w[d + len(m.group()):]
        feitas.append((m.group(), nova))
    return saida, feitas


def corrigir_transcricao(conn: sqlite3.Connection, project_id: int, palavras: Sequence[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], List[Tuple[str, str]]]:
    """Para a transcrição que acabou de chegar, antes de gravar. Falha nunca derruba a transcrição."""
    try:
        return corrigir_palavras(palavras, *_corretor(conn, project_id))
    except Exception as e:
        print(f"[Vocabulário] Nomes da transcrição não conferidos ({type(e).__name__}: {e}).")
        return [dict(p, _i=k) for k, p in enumerate(palavras)], []


def _corrigir_trechos(conn: sqlite3.Connection, video_id: int, regras: Dict[str, str], pelo_som: GrafiaPeloSom) -> None:
    """Trechos de fala copiados para os temas."""
    from src.nlp.name_fixer import corrigir_texto
    try:
        linhas = conn.execute("SELECT id, text_excerpt FROM theme_segment WHERE video_id = ? AND text_excerpt IS NOT NULL", (video_id,)).fetchall()
    except sqlite3.Error:
        return
    for i, texto in linhas:
        novo = pelo_som.trocar(corrigir_texto(texto, "tema", regras)[0])[0]
        if novo != texto:
            conn.execute("UPDATE theme_segment SET text_excerpt = ? WHERE id = ?", (novo, i))


def corrigir_projeto(conn: sqlite3.Connection, project_id: int, gravar: bool = True) -> Dict[str, Any]:
    """Confere a fala e os textos de vídeo já gravados. Devolve {"falas": {vídeo: trocas}, "textos": {vídeo: trocas}}.

    Texto escrito por uma pessoa (metadata_origem = 'humano') não é tocado. O índice de busca é
    com quem chama: os vídeos de "falas" precisam ser reindexados.
    """
    from src.db.repositories.media import MediaRepository
    from src.db.repositories.narrative import NarrativeRepository
    from src.nlp.name_fixer import carregar_regras, corrigir_decupagem, nomes_do_cadastro

    regras, pelo_som = _corretor(conn, project_id)
    falas: Dict[int, List[Tuple[str, str]]] = {}
    por_video: Dict[int, List[Dict[str, Any]]] = {}
    for r in conn.execute("SELECT t.id, t.video_id, t.word, t.start_time, t.end_time, t.speaker_id FROM transcript t JOIN video v ON v.id = t.video_id "
                          "WHERE v.project_id = ? ORDER BY t.video_id, t.start_time, t.id", (project_id,)):
        por_video.setdefault(r[1], []).append(dict(zip(("id", "video_id", "word", "start_time", "end_time", "speaker_id"), tuple(r))))
    for vid, palavras in por_video.items():
        novas, trocas = corrigir_palavras(palavras, regras, pelo_som)
        if not trocas:
            continue
        falas[vid] = trocas
        if gravar:
            guardar_original(conn, vid, palavras, novas)
            antes = {p["id"]: p for p in palavras}
            for p in novas:
                a = antes.pop(p["id"])
                if p["word"] != a["word"] or p["end_time"] != a["end_time"]:
                    conn.execute("UPDATE transcript SET word = ?, end_time = ?, search_text = ? WHERE id = ?",
                                 (p["word"], p["end_time"], p["word"].lower().strip(), p["id"]))
            conn.executemany("DELETE FROM transcript WHERE id = ?", [(i,) for i in antes])
            NarrativeRepository.sync_dialogue_utterances(conn, vid)
            _corrigir_trechos(conn, vid, regras, pelo_som)

    textos: Dict[int, List[Tuple[str, str]]] = {}
    todas, nomes = carregar_regras(project_id, conn), nomes_do_cadastro(project_id, conn)
    for r in conn.execute("SELECT id, title, description, summary, tags FROM video WHERE project_id = ? "
                          "AND IFNULL(metadata_origem, '') != 'humano'", (project_id,)).fetchall():
        tags = _itens(r[4])
        t, d, s, g, trocas = corrigir_decupagem(r[1], r[2], r[3], tags, todas, nomes=nomes)
        if (t, d, s, g) != (r[1], r[2], r[3], tags):
            textos[r[0]] = [(a, b) for _, a, b in trocas]
            if gravar:
                MediaRepository.update_video_metadata(conn, r[0], d, s, g, title=t)
    return {"falas": falas, "textos": textos}


# ── Vocabulário estruturado, suspeitos determinísticos e curadoria (4G) ─────

def _limpar_nome_exibicao(nome: str) -> str:
    n = " ".join(str(nome or "").split()).strip()
    if n.isupper():
        n = n.title()
    return n.replace("âo", "ão")


def _parece_funcao(texto: str) -> bool:
    tokens = [t.lower() for t in _PALAVRA.findall(texto or "")]
    if not tokens:
        return False
    return any(t in FUNCOES for t in tokens)


def _limpar_candidato_credito(bruto: str) -> str:
    s = re.sub(r"\([^)]*\)", "", bruto or "").strip(" \t-–—•·|.;:,")
    return " ".join(s.split())


def _eh_nome_proprio_valido(nome: str) -> bool:
    n = (nome or "").strip()
    if len(n) < 3 or not is_identifying_name(n):
        return False
    if n.lower() in _CABECALHOS_CREDITOS:
        return False
    partes = _PALAVRA.findall(n)
    if not partes or len(partes) > 6:
        return False
    if not partes[0][0].isupper():
        return False
    # Rejeita expressões compostas só de palavras de função/ligação
    significativas = [p for p in partes if p.lower() not in FUNCOES and p.lower() not in _LIGACAO]
    return bool(significativas)


def _extrair_nomes_creditos(texto: str) -> List[Tuple[str, str]]:
    """Extrai pares (nome, papel) de um documento de créditos de forma determinística (sem LLM)."""
    resultados: List[Tuple[str, str]] = []
    vistos = set()

    def _add(nome_bruto: str, papel: str) -> None:
        nome = _limpar_nome_exibicao(_limpar_candidato_credito(nome_bruto))
        if not _eh_nome_proprio_valido(nome):
            return
        chave = sem_acento(nome)
        if chave in vistos:
            return
        vistos.add(chave)
        resultados.append((nome, (papel or "").strip()))

    for linha in (texto or "").splitlines():
        linha = linha.strip()
        if not linha or linha.lower() in _CABECALHOS_CREDITOS:
            continue
        sep = re.split(r"\s*(?::|\s+[–—-]\s+|\t+)\s*", linha, maxsplit=1)
        if len(sep) == 2:
            esq, dir_ = sep[0].strip(), sep[1].strip()
            if _parece_funcao(esq) or esq.isupper():
                for parte in re.split(r"\s*(?:,|;|/|\be\b)\s*", dir_):
                    _add(parte, esq)
            else:
                _add(esq, dir_)
        else:
            if not linha.isupper():
                for parte in re.split(r"\s*(?:,|;|/)\s*", linha):
                    _add(parte, "")
    return resultados


def vocabulario_do_projeto(conn: sqlite3.Connection, project_id: int) -> Dict[str, Any]:
    """Monta o vocabulário consolidado do projeto com pesos por fonte e lista `nunca_trocar`.

    Pesos:
      - créditos (`production_doc` com `doc_type='credits'`): 1.0
      - cadastro confirmado (`entity` `realm='production'`, `person`): 0.9
      - personagens/roteiro (`entity` `realm='story'`): 0.85
      - regras explícitas de dicionário sem dono cadastrado: 0.95
    Entidades com `realm='referencia'` ficam fora do vocabulário ativo.
    """
    por_chave: Dict[str, Dict[str, Any]] = {}
    fontes = {"creditos": 0, "cadastro": 0, "roteiro": 0, "dicionario": 0}

    def _registrar(nome: str, origem: str, papel: str, peso: float, variacoes: Iterable[str] = ()) -> None:
        nome_limpo = _limpar_nome_exibicao(nome)
        if not is_identifying_name(nome_limpo) or not nome_limpo[:1].isupper():
            return
        chave = sem_acento(nome_limpo)
        existente = por_chave.get(chave)
        novas_vars = [str(v).strip() for v in variacoes if isinstance(v, str) and str(v).strip()]
        if existente is None:
            dedup_vars: List[str] = []
            for v in novas_vars:
                if v not in dedup_vars and v.lower() != nome_limpo.lower():
                    dedup_vars.append(v)
            por_chave[chave] = {
                "nome": nome_limpo,
                "origem": origem,
                "papel": (papel or "").strip(),
                "peso": float(peso),
                "variacoes": dedup_vars,
            }
        else:
            if float(peso) > existente["peso"]:
                existente["peso"] = float(peso)
                existente["origem"] = origem
                existente["nome"] = nome_limpo
            if papel and not existente["papel"]:
                existente["papel"] = papel.strip()
            for v in novas_vars:
                if v not in existente["variacoes"] and v.lower() != existente["nome"].lower():
                    existente["variacoes"].append(v)

    # 1. Créditos (peso 1.0)
    try:
        doc_rows = conn.execute(
            "SELECT content FROM production_doc WHERE project_id = ? AND doc_type = 'credits' ORDER BY id",
            (project_id,),
        ).fetchall()
        for (content,) in doc_rows:
            for nome, papel in _extrair_nomes_creditos(content or ""):
                fontes["creditos"] += 1
                _registrar(nome, "creditos", papel, 1.0)
    except sqlite3.Error:
        pass

    # 2. Cadastro confirmado (entity production + person, peso 0.9) e regras de dicionário
    regras_dicionario: List[Tuple[str, str]] = []
    try:
        ent_rows = conn.execute(
            "SELECT name, aliases, role FROM entity "
            "WHERE project_id = ? AND entity_type = 'person' AND IFNULL(status, 'confirmed') = 'confirmed' "
            "AND IFNULL(realm, 'production') = 'production' ORDER BY id",
            (project_id,),
        ).fetchall()
    except sqlite3.Error:
        ent_rows = []
    for name, aliases_raw, role in ent_rows:
        itens = _itens(aliases_raw)
        apelidos = [a.strip() for a in itens if isinstance(a, str) and a.strip()]
        erros = []
        for a in itens:
            if isinstance(a, dict):
                err = str(a.get("errado") or a.get("wrong") or a.get("de") or "").strip()
                cer = str(a.get("certo") or a.get("right") or a.get("para") or name or "").strip()
                if err and cer:
                    regras_dicionario.append((err, cer))
                    erros.append(err)
        fontes["cadastro"] += 1
        _registrar(name or "", "cadastro", role or "", 0.9, [*apelidos, *erros])

    try:
        person_rows = conn.execute(
            "SELECT name, aliases FROM person WHERE project_id = ? ORDER BY id",
            (project_id,),
        ).fetchall()
    except sqlite3.Error:
        person_rows = []
    for name, aliases_raw in person_rows:
        itens = _itens(aliases_raw)
        apelidos = [a.strip() for a in itens if isinstance(a, str) and a.strip()]
        erros = []
        for a in itens:
            if isinstance(a, dict):
                err = str(a.get("errado") or a.get("wrong") or a.get("de") or "").strip()
                cer = str(a.get("certo") or a.get("right") or a.get("para") or name or "").strip()
                if err and cer:
                    regras_dicionario.append((err, cer))
                    erros.append(err)
        if name and sem_acento(name) not in por_chave and is_identifying_name(name) and str(name).strip()[:1].isupper():
            fontes["cadastro"] += 1
        _registrar(name or "", "cadastro", "", 0.9, [*apelidos, *erros])

    # 3. Personagens / Roteiro (entity realm='story', peso 0.85)
    try:
        story_rows = conn.execute(
            "SELECT name, aliases, role FROM entity "
            "WHERE project_id = ? AND entity_type = 'person' AND realm = 'story' "
            "AND IFNULL(status, '') != 'rejected' ORDER BY id",
            (project_id,),
        ).fetchall()
    except sqlite3.Error:
        story_rows = []
    for name, aliases_raw, role in story_rows:
        apelidos = [a.strip() for a in _itens(aliases_raw) if isinstance(a, str) and a.strip()]
        fontes["roteiro"] += 1
        _registrar(name or "", "roteiro", role or "Personagem", 0.85, apelidos)

    # 4. Dicionário (regras explícitas errado -> certo)
    fontes["dicionario"] = len(regras_dicionario)
    for err, cer in regras_dicionario:
        _registrar(cer, "dicionario", "", 0.95, [err])

    termos = sorted(por_chave.values(), key=lambda t: (-t["peso"], t["nome"].lower()))
    nunca_config = _ler_nunca_trocar_config(conn, project_id)
    comuns = _palavras_comuns_projeto(conn, project_id)
    nunca_trocar = sorted(comuns | set(nunca_config))

    return {
        "project_id": project_id,
        "termos": termos,
        "fontes": fontes,
        "nunca_trocar": nunca_trocar,
        "nunca_trocar_config": nunca_config,
    }


def detectar_nomes_suspeitos_video(
    conn: sqlite3.Connection,
    project_id: int,
    video_id: int,
) -> Dict[str, Any]:
    """Lista correções aplicadas, desfeitas e nomes suspeitos (sugeridas) de um vídeo.

    `sugeridas` combina linhas `status='sugerida'` persistidas em `transcript_correcao`
    com detecção determinística nível `'provavel'` (SequenceMatcher >= 0.85 sobre palavras
    capitalizadas >= 4 letras fora de FUNCOES, comuns, nunca_trocar e nomes exatos).
    """
    tem_extras = _tc_tem_regra_nivel(conn)
    if tem_extras:
        tc_rows = conn.execute(
            "SELECT id, video_id, start_time, end_time, antes, depois, origem, status, regra, nivel, criado_em "
            "FROM transcript_correcao WHERE video_id = ? ORDER BY start_time, id",
            (video_id,),
        ).fetchall()
    else:
        tc_rows = conn.execute(
            "SELECT id, video_id, start_time, end_time, antes, depois, origem, status, NULL, 'certeza', criado_em "
            "FROM transcript_correcao WHERE video_id = ? ORDER BY start_time, id",
            (video_id,),
        ).fetchall()

    aplicadas: List[Dict[str, Any]] = []
    desfeitas: List[Dict[str, Any]] = []
    sugeridas: List[Dict[str, Any]] = []
    rejeitadas_keys = set()
    sugeridas_keys = set()

    for r in tc_rows:
        item = {
            "id": int(r[0]),
            "video_id": int(r[1]),
            "start_time": float(r[2]),
            "end_time": float(r[3]),
            "antes": str(r[4]),
            "depois": str(r[5]),
            "origem": str(r[6]),
            "status": str(r[7]),
            "regra": r[8],
            "nivel": r[9] or "certeza",
            "criado_em": r[10],
        }
        st = item["status"]
        chave_oc = (round(item["start_time"], 2), item["antes"].strip().lower())
        if st == "aplicada":
            aplicadas.append(item)
        elif st == "desfeita":
            desfeitas.append(item)
        elif st == "rejeitada":
            rejeitadas_keys.add(chave_oc)
        elif st == "sugerida":
            sugeridas_keys.add(chave_oc)
            sugeridas.append(item)

    vocab = vocabulario_do_projeto(conn, project_id)
    nunca_trocar = set(vocab["nunca_trocar"])

    # Candidatos canônicos do vocabulário: (token_canonico, token_sem_acento, peso)
    candidatos_map: Dict[str, Tuple[str, float]] = {}
    exatos_vocab: set[str] = set()
    for termo in vocab["termos"]:
        peso = float(termo.get("peso") or 0.9)
        nome = str(termo.get("nome") or "")
        exatos_vocab.add(sem_acento(nome))
        for parte in nome_falado(nome):
            if len(parte) >= MIN_LETRAS and parte[:1].isupper() and parte.lower() not in FUNCOES:
                sa = sem_acento(parte)
                exatos_vocab.add(sa)
                atual = candidatos_map.get(sa)
                if atual is None or peso > atual[1]:
                    candidatos_map[sa] = (parte, peso)
        for var in termo.get("variacoes") or []:
            for parte in _PALAVRA.findall(str(var)):
                if len(parte) >= MIN_LETRAS:
                    exatos_vocab.add(sem_acento(parte))

    candidatos = [(sa, canon, peso) for sa, (canon, peso) in candidatos_map.items()]

    if candidatos:
        t_rows = conn.execute(
            "SELECT id, word, start_time, end_time, speaker_id "
            "FROM transcript WHERE video_id = ? ORDER BY start_time, id",
            (video_id,),
        ).fetchall()
        palavras_texto = [str(r[1] or "") for r in t_rows]
        for idx, r in enumerate(t_rows):
            word = str(r[1] or "")
            st_time = float(r[2])
            en_time = float(r[3])
            spk = str(r[4] or "")
            for tok in _PALAVRA.findall(word):
                if len(tok) < MIN_LETRAS or not tok[0].isupper():
                    continue
                low = tok.lower()
                if low in FUNCOES or low in _LIGACAO or low in nunca_trocar:
                    continue
                sa_tok = sem_acento(tok)
                if sa_tok in exatos_vocab:
                    continue
                chave_oc = (round(st_time, 2), low)
                if chave_oc in rejeitadas_keys or chave_oc in sugeridas_keys:
                    continue

                melhor_ratio = 0.0
                melhor_peso = -1.0
                melhor_canon = None
                for sa_cand, canon, peso in candidatos:
                    if sa_cand == sa_tok:
                        continue
                    ratio = difflib.SequenceMatcher(None, sa_tok, sa_cand).ratio()
                    if ratio >= 0.85 and (ratio > melhor_ratio or (ratio == melhor_ratio and peso > melhor_peso)):
                        melhor_ratio = ratio
                        melhor_peso = peso
                        melhor_canon = canon

                if melhor_canon is not None:
                    sugeridas_keys.add(chave_oc)
                    ctx_ini = max(0, idx - 3)
                    ctx_fim = min(len(palavras_texto), idx + 4)
                    sugeridas.append({
                        "id": None,
                        "video_id": int(video_id),
                        "start_time": st_time,
                        "end_time": en_time,
                        "antes": tok,
                        "depois": melhor_canon,
                        "origem": "local",
                        "status": "sugerida",
                        "regra": "similaridade_provavel",
                        "nivel": "provavel",
                        "similaridade": round(melhor_ratio, 3),
                        "contexto": " ".join(palavras_texto[ctx_ini:ctx_fim]),
                        "speaker_id": spk,
                    })

    sugeridas.sort(key=lambda item: (float(item["start_time"]), str(item["antes"]).lower()))
    return {
        "video_id": int(video_id),
        "project_id": int(project_id),
        "aplicadas": aplicadas,
        "desfeitas": desfeitas,
        "sugeridas": sugeridas,
    }


def _substituir_palavra_inteira(texto: str, alvo: str, novo: str) -> Tuple[str, bool]:
    padrao = re.compile(rf"(?<!\w){re.escape(alvo)}(?!\w)", flags=re.IGNORECASE)
    trocado, n = padrao.subn(novo, texto)
    return trocado, (n > 0 and trocado != texto)


def _registrar_correcao_linha(
    conn: sqlite3.Connection,
    video_id: int,
    start_time: float,
    end_time: float,
    antes: str,
    depois: str,
    origem: str,
    status: str,
    regra: Optional[str],
    nivel: str,
    correcao_id: Optional[int] = None,
) -> int:
    tem_extras = _tc_tem_regra_nivel(conn)
    if correcao_id is not None:
        existe = conn.execute("SELECT id FROM transcript_correcao WHERE id = ?", (int(correcao_id),)).fetchone()
        if existe:
            if tem_extras:
                conn.execute(
                    "UPDATE transcript_correcao SET start_time = ?, end_time = ?, antes = ?, depois = ?, "
                    "origem = ?, status = ?, regra = ?, nivel = ? WHERE id = ?",
                    (start_time, end_time, antes, depois, origem, status, regra, nivel, int(correcao_id)),
                )
            else:
                conn.execute(
                    "UPDATE transcript_correcao SET start_time = ?, end_time = ?, antes = ?, depois = ?, "
                    "origem = ?, status = ? WHERE id = ?",
                    (start_time, end_time, antes, depois, origem, status, int(correcao_id)),
                )
            return int(correcao_id)

    if tem_extras:
        cur = conn.execute(
            "INSERT INTO transcript_correcao (video_id, start_time, end_time, antes, depois, origem, status, regra, nivel) "
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
            (video_id, start_time, end_time, antes, depois, origem, status, regra, nivel),
        )
    else:
        cur = conn.execute(
            "INSERT INTO transcript_correcao (video_id, start_time, end_time, antes, depois, origem, status) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (video_id, start_time, end_time, antes, depois, origem, status),
        )
    return int(cur.lastrowid)


def desfazer_correcao(conn: sqlite3.Connection, correcao_id: int) -> Dict[str, Any]:
    """Desfaz uma correção aplicada em `transcript_correcao`, restaurando `transcript` e `dialogue_utterance`.

    Suporta restauração 1->1 e N->1 (ex.: 'a Mabel' -> 'Mabel', dividindo o intervalo
    [start_time, end_time] proporcionalmente e preservando speaker_id/confidence).
    """
    from src.db.repositories.narrative import NarrativeRepository

    row = conn.execute(
        "SELECT id, video_id, start_time, end_time, antes, depois, status "
        "FROM transcript_correcao WHERE id = ?",
        (int(correcao_id),),
    ).fetchone()
    if row is None:
        raise ValueError(f"Correção {correcao_id} não encontrada.")
    video_id = int(row[1])
    start_time = float(row[2])
    end_time = float(row[3])
    antes = str(row[4])
    depois = str(row[5])
    status = str(row[6])
    if status != "aplicada":
        raise ValueError(f"Correção {correcao_id} não está aplicada (status atual: '{status}').")

    tol = 0.02
    alvo_rows = conn.execute(
        "SELECT id, word, start_time, end_time, speaker_id, confidence "
        "FROM transcript WHERE video_id = ? AND start_time >= ? AND end_time <= ? "
        "ORDER BY start_time, id",
        (video_id, start_time - tol, end_time + tol),
    ).fetchall()
    if not alvo_rows:
        alvo_rows = conn.execute(
            "SELECT id, word, start_time, end_time, speaker_id, confidence "
            "FROM transcript WHERE video_id = ? AND end_time >= ? AND start_time <= ? "
            "ORDER BY start_time, id",
            (video_id, start_time - tol, end_time + tol),
        ).fetchall()

    # Se mais de uma palavra caiu na margem de tolerância, prioriza a que casa com `depois`
    if len(alvo_rows) > 1 and len(depois.split()) == 1:
        exatas = [
            r for r in alvo_rows
            if str(r[1]) == depois or _substituir_palavra_inteira(str(r[1]), depois, antes)[1]
        ]
        if len(exatas) == 1:
            alvo_rows = exatas

    orig_tokens = antes.split()
    if not orig_tokens:
        orig_tokens = [antes]

    if len(orig_tokens) == 1 and len(alvo_rows) == 1:
        tid = int(alvo_rows[0][0])
        word_atual = str(alvo_rows[0][1])
        if word_atual == depois:
            restaurada = antes
        else:
            trocada, mudou = _substituir_palavra_inteira(word_atual, depois, antes)
            restaurada = trocada if mudou else antes
        conn.execute(
            "UPDATE transcript SET word = ?, search_text = ? WHERE id = ?",
            (restaurada, restaurada.lower().strip(), tid),
        )
    else:
        speaker_id = str(alvo_rows[0][4]) if alvo_rows else "Desconhecido"
        confidence = float(alvo_rows[0][5]) if alvo_rows and alvo_rows[0][5] is not None else 1.0
        t0 = start_time
        t1 = end_time
        if t1 <= t0:
            t1 = max(t0 + 0.05 * len(orig_tokens), max((float(r[3]) for r in alvo_rows), default=t0 + 0.1))

        pesos = [max(1, len(tok)) for tok in orig_tokens]
        soma = float(sum(pesos))
        cursor_t = t0
        novas_linhas = []
        for idx_tok, (tok, peso) in enumerate(zip(orig_tokens, pesos)):
            fim_tok = t1 if idx_tok == len(orig_tokens) - 1 else round(cursor_t + (t1 - t0) * (peso / soma), 4)
            novas_linhas.append((video_id, tok, round(cursor_t, 4), round(fim_tok, 4), speaker_id, confidence, tok.lower().strip()))
            cursor_t = fim_tok

        if alvo_rows:
            conn.executemany("DELETE FROM transcript WHERE id = ?", [(int(r[0]),) for r in alvo_rows])
        conn.executemany(
            "INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id, confidence, search_text) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            novas_linhas,
        )

    conn.execute("UPDATE transcript_correcao SET status = 'desfeita' WHERE id = ?", (int(correcao_id),))
    NarrativeRepository.sync_dialogue_utterances(conn, video_id)
    return {
        "correcao_id": int(correcao_id),
        "video_id": video_id,
        "antes": antes,
        "depois": depois,
    }


def _trocar_ocorrencia_em_video(
    conn: sqlite3.Connection,
    video_id: int,
    antes: str,
    depois: str,
    *,
    janela: Optional[Tuple[float, float]] = None,
    correcao_id: Optional[int] = None,
) -> int:
    """Aplica troca de palavra inteira (1 ou N tokens) em `transcript` e grava `transcript_correcao`."""
    rows = conn.execute(
        "SELECT id, word, start_time, end_time, speaker_id, confidence "
        "FROM transcript WHERE video_id = ? ORDER BY start_time, id",
        (video_id,),
    ).fetchall()
    if not rows:
        return 0

    antes_tokens = antes.split()
    trocados = 0
    usou_correcao_id = False

    if len(antes_tokens) == 1:
        for r in rows:
            tid, word, st_t, en_t = int(r[0]), str(r[1]), float(r[2]), float(r[3])
            if janela is not None:
                if en_t < janela[0] - 0.05 or st_t > janela[1] + 0.05:
                    continue
            nova, mudou = _substituir_palavra_inteira(word, antes, depois)
            if not mudou:
                continue
            conn.execute(
                "UPDATE transcript SET word = ?, search_text = ? WHERE id = ?",
                (nova, nova.lower().strip(), tid),
            )
            cid_usar = correcao_id if (correcao_id is not None and not usou_correcao_id) else None
            _registrar_correcao_linha(
                conn, video_id, st_t, en_t, antes, depois,
                origem="humano", status="aplicada", regra="decisao_humana", nivel="humano",
                correcao_id=cid_usar,
            )
            usou_correcao_id = True
            trocados += 1
            if janela is not None:
                break
        return trocados

    # Caso multi-palavra (ex.: "Emily Montenegro" -> "Millie")
    n_tok = len(antes_tokens)
    padroes = [re.compile(rf"(?<!\w){re.escape(t)}(?!\w)", flags=re.IGNORECASE) for t in antes_tokens]
    i = 0
    while i <= len(rows) - n_tok:
        bloco = rows[i:i + n_tok]
        st_bloco, en_bloco = float(bloco[0][2]), float(bloco[-1][3])
        if janela is not None and (en_bloco < janela[0] - 0.05 or st_bloco > janela[1] + 0.05):
            i += 1
            continue
        if len({str(b[4]) for b in bloco}) > 1:
            i += 1
            continue
        if all(pad.search(str(b[1])) for pad, b in zip(padroes, bloco)):
            # Preserva pontuação inicial da primeira palavra e final da última
            w0 = str(bloco[0][1])
            wz = str(bloco[-1][1])
            m0 = padroes[0].search(w0)
            mz = padroes[-1].search(wz)
            prefixo = w0[:m0.start()] if m0 else ""
            sufixo = wz[mz.end():] if mz else ""
            novas = depois.split() or [depois]
            if len(novas) > n_tok:
                novas = novas[:n_tok - 1] + [" ".join(novas[n_tok - 1:])]
            novas[0] = prefixo + novas[0]
            novas[-1] = novas[-1] + sufixo
            for b, nova in zip(bloco, novas):
                conn.execute(
                    "UPDATE transcript SET word = ?, search_text = ? WHERE id = ?",
                    (nova, nova.lower().strip(), int(b[0])),
                )
            conn.execute("UPDATE transcript SET end_time = ? WHERE id = ?", (en_bloco, int(bloco[len(novas) - 1][0])))
            for extra in bloco[len(novas):]:
                conn.execute("DELETE FROM transcript WHERE id = ?", (int(extra[0]),))
            cid_usar = correcao_id if (correcao_id is not None and not usou_correcao_id) else None
            _registrar_correcao_linha(
                conn, video_id, st_bloco, en_bloco, antes, depois,
                origem="humano", status="aplicada", regra="decisao_humana", nivel="humano",
                correcao_id=cid_usar,
            )
            usou_correcao_id = True
            trocados += 1
            i += n_tok
            if janela is not None:
                break
        else:
            i += 1
    return trocados


def decidir_nome_suspeito(
    conn: sqlite3.Connection,
    project_id: int,
    video_id: int,
    start_time: float,
    end_time: float,
    antes: str,
    depois: str,
    acao: str,
    correcao_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Aplica decisão humana sobre um nome suspeito:
    - 'trocar_aqui': troca apenas esta ocorrência
    - 'trocar_todas': troca todas as ocorrências equivalentes no projeto
    - 'manter': marca ocorrência como rejeitada (não volta a incomodar)
    - 'nao_e_nome': adiciona `antes.lower()` em `vocabulario.nunca_trocar` do projeto e rejeita
    """
    from src.db.repositories.narrative import NarrativeRepository
    from src.db.repositories.settings import SettingsRepository
    from src.services.settings_service import SettingsService

    if acao not in ("trocar_aqui", "trocar_todas", "manter", "nao_e_nome"):
        raise ValueError(f"Ação inválida: '{acao}'.")

    antes_limpo = (antes or "").strip()
    depois_limpo = (depois or "").strip()
    if not antes_limpo:
        raise ValueError("Campo 'antes' não pode ser vazio.")
    if acao in ("trocar_aqui", "trocar_todas") and not depois_limpo:
        raise ValueError("Campo 'depois' não pode ser vazio para troca.")

    afetados = 0
    video_ids_afetados: List[int] = []

    if acao == "trocar_aqui":
        n = _trocar_ocorrencia_em_video(
            conn, int(video_id), antes_limpo, depois_limpo,
            janela=(float(start_time), float(end_time)),
            correcao_id=correcao_id,
        )
        afetados = n
        if n > 0:
            NarrativeRepository.sync_dialogue_utterances(conn, int(video_id))
            video_ids_afetados = [int(video_id)]
    elif acao == "trocar_todas":
        vids = [int(r[0]) for r in conn.execute("SELECT id FROM video WHERE project_id = ? ORDER BY id", (project_id,)).fetchall()]
        if int(video_id) not in vids:
            vids.insert(0, int(video_id))
        for vid in vids:
            cid_arg = correcao_id if vid == int(video_id) else None
            n = _trocar_ocorrencia_em_video(conn, vid, antes_limpo, depois_limpo, janela=None, correcao_id=cid_arg)
            if n > 0:
                afetados += n
                video_ids_afetados.append(vid)
                NarrativeRepository.sync_dialogue_utterances(conn, vid)
    elif acao == "manter":
        _registrar_correcao_linha(
            conn, int(video_id), float(start_time), float(end_time),
            antes_limpo, depois_limpo or antes_limpo,
            origem="humano", status="rejeitada", regra="decisao_humana", nivel="humano",
            correcao_id=correcao_id,
        )
    elif acao == "nao_e_nome":
        lista_atual = _ler_nunca_trocar_config(conn, project_id)
        termo_low = antes_limpo.lower()
        if termo_low not in lista_atual:
            lista_atual.append(termo_low)
        SettingsRepository.upsert_project(conn, int(project_id), "vocabulario.nunca_trocar", lista_atual)
        SettingsService.invalidate(int(project_id))
        _registrar_correcao_linha(
            conn, int(video_id), float(start_time), float(end_time),
            antes_limpo, depois_limpo or antes_limpo,
            origem="humano", status="rejeitada", regra="nao_e_nome", nivel="humano",
            correcao_id=correcao_id,
        )

    total_aceites_par = 0
    propor_regra = False
    if acao in ("trocar_aqui", "trocar_todas"):
        row_cnt = conn.execute(
            "SELECT COUNT(*) FROM transcript_correcao tc "
            "JOIN video v ON v.id = tc.video_id "
            "WHERE v.project_id = ? AND tc.origem = 'humano' AND tc.status = 'aplicada' "
            "AND LOWER(tc.antes) = LOWER(?) AND tc.depois = ?",
            (int(project_id), antes_limpo, depois_limpo),
        ).fetchone()
        total_aceites_par = int(row_cnt[0]) if row_cnt else 0
        propor_regra = total_aceites_par >= 3

    return {
        "status": "ok",
        "acao": acao,
        "afetados": afetados,
        "propor_regra": propor_regra,
        "total_aceites_par": total_aceites_par,
        "video_ids_afetados": video_ids_afetados,
    }


def confirmar_regra_vocabulario(
    conn: sqlite3.Connection,
    project_id: int,
    antes: str,
    depois: str,
) -> Dict[str, Any]:
    """Salva `{"errado": antes, "certo": depois, "fala": true}` em `entity.aliases` sem duplicar."""
    from src.nlp.name_fixer import _melhor_dono

    antes_limpo = (antes or "").strip()
    depois_limpo = (depois or "").strip()
    if not antes_limpo or not depois_limpo:
        raise ValueError("Os campos 'antes' e 'depois' são obrigatórios.")

    # 1. Procura entidade exata (preferindo person + production)
    row = conn.execute(
        "SELECT id, name, aliases FROM entity "
        "WHERE project_id = ? AND name = ? COLLATE NOCASE "
        "ORDER BY (entity_type = 'person') DESC, (IFNULL(realm, 'production') = 'production') DESC, id ASC LIMIT 1",
        (int(project_id), depois_limpo),
    ).fetchone()

    # 2. Se não houver exata, busca melhor dono por tokens em comum (ex.: "Wambier" -> "Bruno Wambier Som")
    if row is None:
        catalogo = [
            (int(r[0]), str(r[1]))
            for r in conn.execute(
                "SELECT id, name FROM entity WHERE project_id = ? AND entity_type = 'person' "
                "AND IFNULL(status, 'confirmed') != 'rejected' ORDER BY id",
                (int(project_id),),
            ).fetchall()
            if r[1]
        ]
        dono = _melhor_dono(depois_limpo, catalogo)
        if dono is not None:
            row = conn.execute("SELECT id, name, aliases FROM entity WHERE id = ?", (dono[0],)).fetchone()

    # 3. Se ainda não existe, cria entidade segura
    if row is None:
        if not is_identifying_name(depois_limpo):
            raise ValueError(f"Nome inválido para criar entidade: '{depois_limpo}'.")
        regra = {"errado": antes_limpo, "certo": depois_limpo, "fala": True}
        cur = conn.execute(
            "INSERT INTO entity (project_id, entity_type, name, aliases, status, realm) "
            "VALUES (?, 'person', ?, ?, 'confirmed', 'production')",
            (int(project_id), depois_limpo, json.dumps([regra], ensure_ascii=False)),
        )
        return {
            "status": "ok",
            "entity_id": int(cur.lastrowid),
            "entity_name": depois_limpo,
            "regra": regra,
            "adicionada": True,
        }

    eid, ename, aliases_raw = int(row[0]), str(row[1]), row[2]
    atuais = _itens(aliases_raw)
    regra = {"errado": antes_limpo, "certo": depois_limpo, "fala": True}

    adicionada = False
    encontrada = False
    for item in atuais:
        if isinstance(item, dict):
            err = str(item.get("errado") or "").strip()
            cer = str(item.get("certo") or "").strip()
            if err.lower() == antes_limpo.lower() and cer == depois_limpo:
                encontrada = True
                if not item.get("fala"):
                    item["fala"] = True
                    adicionada = True
                break
    if not encontrada:
        atuais.append(regra)
        adicionada = True

    conn.execute(
        "UPDATE entity SET aliases = ? WHERE id = ?",
        (json.dumps(atuais, ensure_ascii=False), eid),
    )
    return {
        "status": "ok",
        "entity_id": eid,
        "entity_name": ename,
        "regra": regra,
        "adicionada": adicionada,
    }
