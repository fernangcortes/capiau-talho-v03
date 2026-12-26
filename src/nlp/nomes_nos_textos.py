"""Troca de nome nos textos já gravados, sem IA e sem custo.

Quando alguém dá nome a um rosto (ou corrige um nome), o texto antigo ainda diz
"Pessoa Desconhecida (Grupo 12)" ou a grafia errada. Aqui a troca é literal, em título,
descrição, resumo, tags, quadros, fotos e índice de busca. O que depende de entender a
frase ("um homem de barba" virar "Rafael") fica para nlp/enrichment_engine.py.

A fala transcrita não é tocada aqui: ali vale o que foi dito. Só a grafia dela é conferida, em
nlp/vocabulario.py.
"""
import json
import re
import sqlite3
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Set, Tuple

from src.db.repositories.entities import PLACEHOLDER_NAME_PREFIX, is_identifying_name

Trocador = Callable[[Any], Any]
_PROVISORIO = re.compile(
    r"(?P<antes>\b(?i:uma|a|da|na|à|pela|com a|de|em|por|e a)\s+)?" + PLACEHOLDER_NAME_PREFIX + r"(?:\s*\(Grupo\s*(?P<n>\d+)\))?")
_PREPOSICAO = {"da": "de ", "de": "de ", "na": "em ", "em": "em ", "à": "a ", "pela": "por ", "por": "por ",
               "com a": "com ", "e a": "e "}


def _mesmas_palavras(a: Sequence[str], n: Sequence[str]) -> Dict[int, int]:
    """Qual palavra do nome antigo (posição) é qual do novo: primeiro as iguais, depois as de grafia
    parecida. Com mais de uma candidata, nenhuma."""
    from src.nlp.vocabulario import sem_acento
    from src.services.elenco import _parecidas
    pares: Dict[int, int] = {}
    for mesma in (lambda x, y: sem_acento(x) == sem_acento(y), _parecidas):
        achados = [(i, j) for i, x in enumerate(a) for j, y in enumerate(n)
                   if i not in pares and j not in pares.values() and mesma(x, y)]
        pares.update({i: j for i, j in achados if sum(i == p or j == q for p, q in achados) == 1})
    return pares


def _partes_trocadas(antigo: str, novo: str) -> List[Tuple[str, str]]:
    """O nome inteiro e os começos dele: o cadastro diz "Bruno Zambier Som" e o texto só "Bruno Zambier".

    Com número de palavras diferente, o começo só é trocado quando a última palavra dele tem par certo
    no nome novo e nenhuma outra cruza esse ponto; na dúvida, só o nome inteiro."""
    pares = [(antigo, novo)]
    a, n = antigo.split(), novo.split()
    if is_identifying_name(antigo) and len(a) == len(n):
        pares += [(" ".join(a[:k]), " ".join(n[:k])) for k in range(len(a) - 1, 1, -1) if a[:k] != n[:k]]
    elif is_identifying_name(antigo):
        par = _mesmas_palavras(a, n)
        for k in range(len(a) - 1, 1, -1):
            fim = par.get(k - 1)
            if fim is None or a[k - 1].lower() in ("de", "da", "do", "das", "dos", "e"):  # "João da" também começa "João da Silveira"
                continue
            if fim == 0 and len(n) > 1:  # sobraria uma palavra só do nome novo
                continue
            if all((i < k) == (j <= fim) for i, j in par.items()) and a[:k] != n[:fim + 1]:
                pares.append((" ".join(a[:k]), " ".join(n[:fim + 1])))
    return pares


def trocador(antigo: str, novo: str, outros: Iterable[str] = ()) -> Trocador:
    """Função que troca `antigo` por `novo` num texto ou lista. `outros` são os demais nomes do
    projeto: "Suzana" não mexe em "Suzana Mabel", que é outra pessoa."""
    antigo, novo = antigo.strip(), novo.strip()
    if antigo.startswith(PLACEHOLDER_NAME_PREFIX):
        return _trocador_de_provisorio(antigo, novo)
    outros = [o.strip() for o in outros if o and o.strip() not in (antigo, novo)]
    pares = [(a, n) for a, n in _partes_trocadas(antigo, novo)
             if a == antigo or not any(o == a or o.startswith(a + " ") for o in outros)]
    mapa: Dict[str, str] = dict(pares)
    for o in [*outros, *(n for _, n in pares)]:  # achado inteiro, fica como está
        if any(o != a and re.search(rf"(?<!\w){re.escape(a)}(?!\w)", o) for a, _ in pares):
            mapa.setdefault(o, o)
    padrao = re.compile(r"(?<!\w)(?:" + "|".join(re.escape(k) for k in sorted(mapa, key=len, reverse=True)) + r")(?!\w)")

    def trocar(valor: Any) -> Any:
        if isinstance(valor, str):
            return padrao.sub(lambda m: mapa[m.group()], valor)
        if isinstance(valor, list):
            return list(dict.fromkeys(trocar(v) if isinstance(v, str) else v for v in valor)) \
                if all(isinstance(v, (str, int, float)) for v in valor) else [trocar(v) for v in valor]
        return valor
    return trocar


def _trocador_de_provisorio(antigo: str, novo: str) -> Trocador:
    """"uma Pessoa Desconhecida (Grupo 3)" vira "Ana", sem o artigo que sobraria."""
    grupo = re.search(r"\(Grupo\s*(\d+)\)", antigo)
    alvo = grupo.group(1) if grupo else None

    def um(m: "re.Match[str]") -> str:
        if m.group("n") != alvo:
            return m.group()
        return _PREPOSICAO.get((m.group("antes") or "").strip().lower(), "") + novo

    def trocar(valor: Any) -> Any:
        if isinstance(valor, list):
            return [trocar(v) for v in valor]
        return _PROVISORIO.sub(um, valor) if isinstance(valor, str) else valor
    return trocar


def tirar_provisorios(texto: Any, manter: Optional[Set[str]] = None) -> Any:
    """"Pessoa Desconhecida (Grupo 12)" vira "uma pessoa". `manter`: provisórios que ainda são o nome
    de um rosto desta mídia (ficam, para serem trocados quando a pessoa ganhar nome)."""
    if isinstance(texto, list):
        return [tirar_provisorios(t, manter) for t in texto]
    if not isinstance(texto, str) or PLACEHOLDER_NAME_PREFIX not in texto:
        return texto
    vistos: List[Optional[str]] = []

    def troca(m: "re.Match[str]") -> str:
        n = m.group("n")
        if manter and n and f"{PLACEHOLDER_NAME_PREFIX} (Grupo {n})" in manter:
            return m.group()
        if n is not None and n in vistos:
            nucleo = "essa pessoa"
        else:
            nucleo = "outra pessoa" if vistos else "uma pessoa"
            vistos.append(n)
        saida = _PREPOSICAO.get((m.group("antes") or "").strip().lower(), "") + nucleo
        saida = saida.replace("de essa", "dessa").replace("em essa", "nessa")
        inicio = not texto[:m.start()].strip() or texto[:m.start()].rstrip()[-1:] in ".!?:"
        return saida[0].upper() + saida[1:] if inicio else saida
    return _PROVISORIO.sub(troca, texto)


def _json(bruto: Any) -> Any:
    try:
        return json.loads(bruto) if bruto else None
    except (ValueError, TypeError):
        return None


def _aplicar_json(bruto: Any, f: Trocador) -> Any:
    dados = _json(bruto)
    if not isinstance(dados, list):
        return bruto
    novo = f(dados)
    return bruto if novo == dados else json.dumps(novo, ensure_ascii=False)


def _marcas(ids: Any) -> str:
    return ",".join("?" * len(ids))


def aplicar_nas_fotos(conn: sqlite3.Connection, project_id: int, f: Trocador, ids: Optional[Sequence[int]] = None) -> List[int]:
    sql, args = "SELECT id, title, description, raw_description, tags FROM photo WHERE project_id = ?", [project_id]
    if ids is not None:
        sql, args = sql + f" AND id IN ({_marcas(ids)})", args + list(ids)
    mudou = []
    for pid, titulo, desc, cru, tags in conn.execute(sql, args).fetchall():
        novo = (f(titulo), f(desc), f(cru), _aplicar_json(tags, f))
        if novo != (titulo, desc, cru, tags):
            conn.execute("UPDATE photo SET title = ?, description = ?, raw_description = ?, tags = ? WHERE id = ?", (*novo, pid))
            mudou.append(pid)
    return mudou


def aplicar_nos_quadros(conn: sqlite3.Connection, project_id: int, f: Trocador,
                        onde: Optional[Dict[int, Optional[Sequence[float]]]] = None, tolerancia: float = 0.6) -> Set[int]:
    """`onde`: {vídeo: tempos} (None = todos os quadros dele); sem `onde`, o projeto todo."""
    sql, args = "SELECT id, video_id, timestamp, descricao, tags, pessoas FROM video_keyframe WHERE project_id = ?", [project_id]
    if onde is not None:
        sql, args = sql + f" AND video_id IN ({_marcas(onde)})", args + list(onde)
    videos = set()
    for kid, vid, ts, desc, tags, pessoas in conn.execute(sql, args).fetchall():
        tempos = onde.get(vid) if onde else None
        if tempos is not None and not any(abs((ts or 0.0) - t) <= tolerancia for t in tempos):
            continue
        novo = (f(desc), _aplicar_json(tags, f), _aplicar_json(pessoas, f))
        if novo != (desc, tags, pessoas):
            conn.execute("UPDATE video_keyframe SET descricao = ?, tags = ?, pessoas = ? WHERE id = ?", (*novo, kid))
            videos.add(vid)
    return videos


def aplicar_nos_videos(conn: sqlite3.Connection, project_id: int, f: Trocador, ids: Optional[Sequence[int]] = None) -> List[int]:
    """Título, descrição, resumo e tags do vídeo. A versão anterior vai para o histórico."""
    from src.db.repositories.media import MediaRepository
    sql = "SELECT id, title, description, summary, tags, metadata_origem FROM video WHERE project_id = ?"
    args: List[Any] = [project_id]
    if ids is not None:
        sql, args = sql + f" AND id IN ({_marcas(ids)})", args + list(ids)
    mudou = []
    for vid, titulo, desc, resumo, tags, origem in conn.execute(sql, args).fetchall():
        lista = _json(tags)
        lista = lista if isinstance(lista, list) else []
        novo = (f(titulo), f(desc), f(resumo), f(lista))
        if novo != (titulo, desc, resumo, lista):
            MediaRepository.update_video_metadata(conn, vid, novo[1], novo[2], novo[3], title=novo[0], origem=origem or "ia")
            mudou.append(vid)
    return mudou


def aplicar_nos_temas(conn: sqlite3.Connection, project_id: int, f: Trocador, fotos: Optional[Sequence[int]] = None,
                      video_id: Optional[int] = None) -> int:
    """Trechos de tema que são descrição de imagem (com falante é fala: não se toca)."""
    sql = ("SELECT id, text_excerpt FROM theme_segment WHERE project_id = ? AND text_excerpt IS NOT NULL "
           "AND (speaker_id IS NULL OR speaker_id = '')")
    args: List[Any] = [project_id]
    if fotos is not None:
        sql, args = sql + f" AND photo_id IN ({_marcas(fotos)})", args + list(fotos)
    if video_id is not None:
        sql, args = sql + " AND video_id = ?", args + [video_id]
    n = 0
    for sid, texto in conn.execute(sql, args).fetchall():
        novo = f(texto)
        if novo != texto:
            conn.execute("UPDATE theme_segment SET text_excerpt = ? WHERE id = ?", (novo, sid))
            n += 1
    return n


def nomes_do_projeto(conn: sqlite3.Connection, project_id: int) -> List[str]:
    return [r[0] for r in conn.execute(
        "SELECT name FROM person WHERE project_id = ? AND name IS NOT NULL UNION "
        "SELECT name FROM entity WHERE project_id = ? UNION "
        "SELECT DISTINCT name FROM face WHERE project_id = ? AND name IS NOT NULL", (project_id,) * 3)]


def limpar_provisorios(conn: sqlite3.Connection, project_id: int) -> List[Tuple[Trocador, Dict[str, int]]]:
    """Tira dos textos o "Pessoa Desconhecida (Grupo 12)" que perdeu o dono (o número muda a cada
    agrupamento). O que ainda é o nome de um rosto da mesma mídia fica: ao nomear a pessoa, vira o
    nome certo. Devolve o que repetir no índice de busca."""
    like = f"%{PLACEHOLDER_NAME_PREFIX}%"
    busca: List[Tuple[Trocador, Dict[str, int]]] = []

    def funcao(coluna: str, mid: int) -> Trocador:
        donos = {r[0] for r in conn.execute(f"SELECT DISTINCT name FROM face WHERE {coluna} = ? AND name LIKE ?", (mid, like))}
        return lambda valor: tirar_provisorios(valor, donos)

    for (pid,) in conn.execute("SELECT id FROM photo WHERE project_id = ? AND (description LIKE ? OR raw_description LIKE ? "
                               "OR id IN (SELECT photo_id FROM theme_segment WHERE text_excerpt LIKE ?))", (project_id, like, like, like)).fetchall():
        f = funcao("photo_id", pid)
        if len(aplicar_nas_fotos(conn, project_id, f, [pid])) + aplicar_nos_temas(conn, project_id, f, fotos=[pid]):
            busca.append((f, {"photo_id": pid}))
    for (vid,) in conn.execute("SELECT id FROM video WHERE project_id = ? AND (title LIKE ? OR description LIKE ? OR summary LIKE ? "
                               "OR id IN (SELECT video_id FROM video_keyframe WHERE descricao LIKE ? OR pessoas LIKE ?) "
                               "OR id IN (SELECT video_id FROM theme_segment WHERE text_excerpt LIKE ?))", (project_id, *[like] * 6)).fetchall():
        f = funcao("video_id", vid)
        if (len(aplicar_nos_quadros(conn, project_id, f, {vid: None})) + len(aplicar_nos_videos(conn, project_id, f, [vid]))
                + aplicar_nos_temas(conn, project_id, f, video_id=vid)):
            busca.append((f, {"video_id": vid}))
    return busca


def trocar_no_projeto(conn: sqlite3.Connection, project_id: int, antigo: str, novo: str) -> Tuple[Trocador, Dict[str, int]]:
    """Nome trocado no projeto inteiro (renomear ou juntar). Devolve a função usada, para o índice de busca."""
    f = trocador(antigo, novo, nomes_do_projeto(conn, project_id))
    feito = {"fotos": len(aplicar_nas_fotos(conn, project_id, f)),
             "videos_com_quadros": len(aplicar_nos_quadros(conn, project_id, f)),
             "videos": len(aplicar_nos_videos(conn, project_id, f)),
             "temas": aplicar_nos_temas(conn, project_id, f)}
    for rid, alvo in conn.execute("SELECT id, object_id FROM relation WHERE project_id = ? AND object_type = 'theme' "
                                  "AND predicate = 'features_element'", (project_id,)).fetchall():
        if f(alvo) != alvo:
            conn.execute("UPDATE relation SET object_id = ? WHERE id = ?", (f(alvo), rid))
    return f, feito


def _traz_de_volta(item: Any, antigo: str, novo: str) -> bool:
    """A regra, aplicada ao nome novo como em todo texto gerado, repõe palavra que só o antigo tinha?"""
    from src.nlp.name_fixer import _regra_de_alias, corrigir_texto
    regra = _regra_de_alias(item, novo)
    if not regra:
        return False
    palavras = lambda t: set(t.casefold().split())  # noqa: E731
    return bool(palavras(corrigir_texto(novo, regras=dict([regra]))[0]) & (palavras(antigo) - palavras(novo)))


def apelidos_depois_de_renomear(atuais: Any, antigo: str, novo: str, outros: Iterable[str]) -> List[Any]:
    """Vocabulário da pessoa depois da correção do nome.

    Sem isto a regra velha ("Wambier" -> "Zambier") continua desfazendo a correção em todo resumo novo.
    """
    a, n = antigo.split(), novo.split()
    pares = [(x, y) for x, y in zip(a, n) if x != y] if len(a) == len(n) and is_identifying_name(antigo) else []
    lista = [i for i in atuais if i] if isinstance(atuais, list) else []
    if len(a) != len(n):  # sem posição para comparar, a própria regra velha diz qual palavra virou qual
        pares = list(dict.fromkeys((i["certo"], i["errado"]) for i in lista if isinstance(i, dict)
                                   and i.get("certo") in a and i["certo"] not in n and i.get("errado") in n and i["errado"] not in a))
    saida: List[Any] = []
    for item in lista:
        if isinstance(item, dict) and isinstance(item.get("certo"), str):
            certo = item["certo"]
            for x, y in pares:
                certo = re.sub(rf"(?<!\w){re.escape(x)}(?!\w)", y, certo)
            item = {**item, "certo": certo}
            if item.get("errado") == certo:
                continue
        elif item in (novo, *[y for _, y in pares]):
            continue
        if item not in saida and not _traz_de_volta(item, antigo, novo):
            saida.append(item)
    usadas = {p for o in outros if o not in (antigo, novo) for p in (o or "").split()}
    for x, y in pares:
        regra = {"errado": x, "certo": y}
        # Palavra curta ou que faz parte do nome de outra pessoa trocaria texto certo
        if len(x) >= 5 and x not in usadas and regra not in saida:
            saida.append(regra)
    return saida
