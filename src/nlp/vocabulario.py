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

def _corretor(conn: sqlite3.Connection, project_id: int) -> Tuple[Dict[str, str], GrafiaPeloSom]:
    from src.nlp.name_fixer import carregar_regras
    comuns = {t.lower() for (w,) in conn.execute("SELECT DISTINCT t.word FROM transcript t JOIN video v ON v.id = t.video_id WHERE v.project_id = ?",
                                                 (project_id,)) if w and w[0].islower() for t in _PALAVRA.findall(w)}
    return (carregar_regras(project_id, conn, so_grafia=True), GrafiaPeloSom([p["nome"] for p in pessoas(conn, project_id)], comuns))


def guardar_original(conn: sqlite3.Connection, video_id: int, antes: Sequence[Dict[str, Any]], depois: Sequence[Dict[str, Any]]) -> None:
    """Registra em transcript_correcao como o transcritor tinha escrito cada palavra trocada."""
    linhas = []
    for k, p in enumerate(depois):
        fim = depois[k + 1]["_i"] if k + 1 < len(depois) else len(antes)
        originais = antes[p["_i"]:fim]
        era = " ".join(str(o["word"]) for o in originais)
        if era != str(p["word"]):
            linhas.append((video_id, originais[0]["start_time"], originais[-1]["end_time"], era, p["word"]))
    conn.executemany("INSERT INTO transcript_correcao (video_id, start_time, end_time, antes, depois) VALUES (?, ?, ?, ?, ?)", linhas)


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
