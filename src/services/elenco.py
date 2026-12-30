"""Elenco e equipe antes da transcrição: confere os créditos contra o cadastro e grava o que a pessoa confirmou.

`conferir` só lê. `gravar` recebe a lista já decidida na tela (src/ui/js/elencoPainel.js); nada
aqui escolhe sozinho entre duas grafias nem junta duas pessoas. Sem IA e sem custo.
"""
import json
import sqlite3
from difflib import SequenceMatcher
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence

from src.db.repositories.entities import EntityRepository, is_identifying_name
from src.nlp.nomes_nos_textos import apelidos_depois_de_renomear, nomes_do_projeto
from src.nlp.vocabulario import nome_falado, para_transcritor, sem_acento, som

_PARTICULAS = frozenset("de da do das dos e".split())


def _lista(bruto: Any) -> List[Any]:
    try:
        lido = json.loads(bruto) if isinstance(bruto, str) else bruto
    except ValueError:
        return []
    return [i for i in lido if i] if isinstance(lido, list) else []


def _limpo(texto: Any) -> str:
    return " ".join(str(texto or "").split())


def _partes(nome: str) -> List[str]:
    return [p for p in nome_falado(nome) if p.lower() not in _PARTICULAS]


def _parecidas(a: str, b: str) -> bool:
    """Mesma palavra com outra grafia: "Felipe" e "Filipe", "Rafael" e "Raphael". "Daniel" e "Daniela" não."""
    x, y = sorted((sem_acento(a), sem_acento(b)), key=len)
    if x == y:
        return True
    if y == x + "a" or (x[:-1] == y[:-1] and {x[-1:], y[-1:]} == {"a", "o"}):
        return False  # masculino e feminino são duas pessoas
    return som(a) == som(b) or (len(x) >= 4 and SequenceMatcher(None, x, y).ratio() >= 0.8)


def comparar(credito: str, personagem: str, cadastrado: str) -> Optional[str]:
    """"grafia": a mesma pessoa escrita diferente. "duvida": pode ser ela (só o primeiro nome,
    ou o sobrenome trocado pelo da personagem). None: outra pessoa."""
    c, k = _partes(credito), _partes(cadastrado)
    if not c or not k:
        return None
    if sem_acento(" ".join(c)) == sem_acento(" ".join(k)):
        return "grafia"
    if len(c) > 1 and len(k) > 1:
        if not _parecidas(c[0], k[0]):
            return None
        if _parecidas(c[-1], k[-1]):
            return "grafia"
        conhecidas = c[1:] + _partes(personagem)
        return "duvida" if all(any(_parecidas(p, x) for x in conhecidas) for p in k[1:]) else None
    curto, longo = (k, c) if len(k) == 1 else (c, k)
    return "duvida" if _parecidas(curto[0], longo[0]) or _parecidas(curto[0], longo[-1]) else None


def cadastro(conn: sqlite3.Connection, project_id: int) -> Dict[str, Dict[str, Any]]:
    """Pessoas reais já cadastradas, person e entity juntas pelo nome: {nome: {...}}. Rejeitadas ficam de fora."""
    achadas: Dict[str, Dict[str, Any]] = {}

    def pessoa(nome: str) -> Dict[str, Any]:
        return achadas.setdefault(nome, {"nome": nome, "entity_id": None, "funcao": "", "apelidos": [], "personagem": "", "status": "confirmed"})

    def juntar(p: Dict[str, Any], aliases: Any) -> None:
        p["apelidos"] += [a.strip() for a in _lista(aliases) if isinstance(a, str) and a.strip() and a.strip() not in p["apelidos"]]

    for r in conn.execute("SELECT id, name, aliases, role, IFNULL(status, 'confirmed') FROM entity WHERE project_id = ? AND entity_type = 'person' "
                          "AND IFNULL(realm, 'production') = 'production' AND IFNULL(status, 'confirmed') != 'rejected' ORDER BY id", (project_id,)):
        if is_identifying_name(r[1]):
            p = pessoa(r[1].strip())
            p.update(entity_id=r[0], funcao=r[3] or "", status=r[4])
            juntar(p, r[2])
    for r in conn.execute("SELECT name, aliases FROM person WHERE project_id = ? ORDER BY id", (project_id,)):
        if is_identifying_name(r[0]):
            juntar(pessoa(r[0].strip()), r[1])
    por_id = {p["entity_id"]: p for p in achadas.values() if p["entity_id"]}
    for p in _personagens(conn, project_id):
        dono = por_id.get(p["ator_id"])
        if dono and not dono["personagem"]:
            dono["personagem"] = p["nome"]
    return achadas


def _personagens(conn: sqlite3.Connection, project_id: int) -> List[Dict[str, Any]]:
    return [{"id": r[0], "nome": r[1], "ator_id": r[2], "ator": r[3]} for r in conn.execute(
        "SELECT s.id, s.name, s.linked_entity_id, p.name FROM entity s LEFT JOIN entity p ON p.id = s.linked_entity_id "
        "WHERE s.project_id = ? AND s.entity_type = 'person' AND s.realm = 'story' AND IFNULL(s.status, '') != 'rejected' ORDER BY s.id", (project_id,))]


def _personagem_da_linha(nome: str, existentes: Sequence[Dict[str, Any]]) -> Dict[str, Any]:
    """A personagem dos créditos e, quando o roteiro a escreve diferente, como está lá."""
    saida = {"nome": nome, "no_roteiro": None, "ator_atual": None}
    igual = next((p for p in existentes if p["nome"].casefold() == nome.casefold()), None)
    parecidos = [] if igual else [p for p in existentes if len(_partes(p["nome"])) == len(_partes(nome))
                                  and all(_parecidas(a, b) for a, b in zip(_partes(p["nome"]), _partes(nome)))]
    achado = igual or (parecidos[0] if len(parecidos) == 1 else None)
    if achado:
        saida["ator_atual"] = achado["ator"]
        if not igual:
            saida["no_roteiro"] = achado["nome"]
    return saida


def conferir(conn: sqlite3.Connection, project_id: int, itens: Iterable[Dict[str, Any]] = ()) -> Dict[str, Any]:
    """Cruza os nomes lidos dos créditos (ou digitados) com o cadastro. Não grava nada.

    Cada linha tem `situacao`:
      novo      só está nos créditos
      igual     já cadastrado com a mesma grafia
      grafia    a mesma pessoa com outra grafia: `cadastro` traz a versão de lá
      duvida    pode ser a mesma pessoa; quem sabe é o usuário (`candidatos` quando há mais de uma)
      cadastro  já cadastrado e fora dos créditos
    """
    ja = cadastro(conn, project_id)
    personagens = _personagens(conn, project_id)
    rejeitados = {r[0].casefold() for r in conn.execute("SELECT name FROM entity WHERE project_id = ? AND entity_type = 'person' "
                                                        "AND status = 'rejected'", (project_id,))}
    creditos: Dict[str, Dict[str, Any]] = {}
    for item in itens:
        nome = _limpo(item.get("nome"))
        if nome and is_identifying_name(nome):
            creditos.setdefault(sem_acento(nome), {"nome": nome, "funcao": _limpo(item.get("funcao")), "personagem": _limpo(item.get("personagem"))})

    linhas: Dict[str, Dict[str, Any]] = {}
    for c in creditos.values():
        existe = ja.get(c["nome"])
        linhas[c["nome"]] = {
            "nome": c["nome"], "funcao": (existe or {}).get("funcao") or c["funcao"], "situacao": "igual" if existe else "novo",
            "apelidos": list((existe or {}).get("apelidos", [])), "cadastro": existe, "candidatos": [],
            "personagem": _personagem_da_linha(c["personagem"] or (existe or {}).get("personagem", ""), personagens),
            "rejeitado": not existe and c["nome"].casefold() in rejeitados,
        }
    for k in ja.values():
        if k["nome"] in linhas:
            continue
        graus = {c["nome"]: comparar(c["nome"], c["personagem"], k["nome"]) for c in creditos.values()} if k["nome"][:1].isupper() else {}
        for c in creditos.values():  # quem é chamado assim já está na lista de apelidos do cadastro
            if sem_acento(c["nome"]) in {sem_acento(a) for a in k["apelidos"]}:
                graus[c["nome"]] = "grafia"
        certos = [n for n, g in graus.items() if g == "grafia"]
        possiveis = certos or [n for n, g in graus.items() if g]
        alvo = linhas[possiveis[0]] if len(possiveis) == 1 else None
        if alvo and alvo["situacao"] == "novo":
            alvo.update(situacao="grafia" if certos else "duvida", cadastro=k, funcao=k["funcao"] or alvo["funcao"], apelidos=list(k["apelidos"]))
            if not alvo["personagem"]["nome"]:
                alvo["personagem"] = _personagem_da_linha(k["personagem"], personagens)
            continue
        funcao = sem_acento(k["nome"].split()[-1])[:4]  # "Daniel Foto": quem é da fotografia vem primeiro
        possiveis.sort(key=lambda n: funcao not in sem_acento(linhas[n]["funcao"]))
        linhas["\0" + k["nome"]] = {
            "nome": k["nome"], "funcao": k["funcao"], "situacao": "duvida" if possiveis else "cadastro", "apelidos": list(k["apelidos"]),
            "cadastro": k, "candidatos": possiveis, "personagem": _personagem_da_linha(k["personagem"], personagens), "rejeitado": False,
        }
    return {"linhas": list(linhas.values()), "personagens_sem_ator": sum(1 for p in personagens if not p["ator_id"])}


def gravar(abrir: Callable[[], Any], project_id: int, pessoas: Sequence[Dict[str, Any]],
           renomear_pessoa: Callable[[str, str], Any]) -> Dict[str, Any]:
    """Grava a lista confirmada: [{"nome", "eram": [...], "funcao", "apelidos", "personagem", "personagem_era"}].

    `eram` são os nomes do cadastro que passam a ser `nome`. `renomear_pessoa(antigo, novo)` leva a
    troca a rostos, falas e busca (POST /names/rename) e abre a própria conexão: por isso entra entre
    as duas gravações daqui. `None` em função ou apelidos = não mexer.
    """
    from src.services import nomes_sync

    feito: Dict[str, Any] = {"criadas": 0, "atualizadas": 0, "renomeadas": 0, "personagens": 0, "avisos": []}
    lista, vistos = [], set()
    for p in pessoas:
        nome = _limpo(p.get("nome"))
        if not is_identifying_name(nome) or nome.casefold() in vistos:
            continue
        vistos.add(nome.casefold())
        lista.append({**p, "nome": nome, "eram": [e for e in dict.fromkeys(p.get("eram") or []) if e and e != nome]})
    if not lista:
        return feito

    # 1. Quem é novo entra antes das trocas: assim a regra "Tomás -> Tomas" não nasce quando há uma Cristina Tomás
    with abrir() as conn:
        outros_tipos = {r[0]: r[1] for r in conn.execute("SELECT name, entity_type FROM entity WHERE project_id = ? AND "
                                                         "(entity_type != 'person' OR IFNULL(realm, 'production') != 'production')", (project_id,))}
        ocupadas = [p for p in lista if p["nome"] in outros_tipos or any(e in outros_tipos for e in p["eram"])]
        for p in ocupadas:
            feito["avisos"].append(f"{p['nome']} não foi gravado: esse nome já é de uma personagem, um objeto ou um lugar em Entidades do Projeto.")
        lista = [p for p in lista if p not in ocupadas]
        antes = cadastro(conn, project_id)
        regras_de: Dict[str, List[Any]] = {}
        for tabela in ("entity", "person"):
            for r in conn.execute(f"SELECT name, aliases FROM {tabela} WHERE project_id = ?", (project_id,)):
                regras_de.setdefault((r[0] or "").strip(), []).extend(a for a in _lista(r[1]) if isinstance(a, dict))
        papeis: Dict[int, List[int]] = {}
        for x in _personagens(conn, project_id):
            papeis.setdefault(x["ator_id"], []).append(x["id"])
        for p in lista:
            if not p["eram"]:
                _entidade(conn, project_id, p["nome"], feito)
        conn.commit()

    # 2. Trocas de nome
    for p in lista:
        for era in p["eram"]:
            renomear_pessoa(era, p["nome"])
            feito["renomeadas"] += 1

    # 3. Função, apelidos, regras de grafia e personagem
    with abrir() as conn:
        todos = nomes_do_projeto(conn, project_id)
        for p in lista:
            nome = p["nome"]
            eid = _entidade(conn, project_id, nome, feito)
            guardadas = [r for n in (nome, *p["eram"]) for r in regras_de.get(n, [])]
            regras: List[Any] = list(guardadas)
            for era in p["eram"]:
                regras = apelidos_depois_de_renomear(regras, era, nome, todos)
            # A rota de renomear roda uma pessoa por vez e pode ter criado regra com o sobrenome de outra
            alheias = {parte for n in todos if n not in (nome, *p["eram"]) for parte in (n or "").split()}
            regras = [r for r in regras if r in guardadas or r.get("errado") not in alheias]
            velhos = [a for n in (nome, *p["eram"]) for a in antes.get(n, {}).get("apelidos", [])]
            apelidos = velhos if p.get("apelidos") is None else [_limpo(a) for a in p["apelidos"]]
            apelidos = [a for a in dict.fromkeys(apelidos) if a and a != nome]
            campos: Dict[str, Any] = {"aliases": apelidos + [r for i, r in enumerate(regras) if r not in regras[:i]]}
            if p.get("funcao") is not None:
                campos["role"] = _limpo(p["funcao"]) or None
            EntityRepository.update_entity_fields(conn, eid, **campos)
            # A lista completa mora na entidade; na pessoa fica só o que não a contradiz
            conn.execute("UPDATE person SET aliases = ? WHERE project_id = ? AND name = ? AND aliases IS NOT NULL",
                         (json.dumps(campos["aliases"], ensure_ascii=False), project_id, nome))
            # Ao juntar duas entidades a antiga é apagada, e a personagem dela perderia o ator
            for era in p["eram"]:
                for sid in papeis.get(antes.get(era, {}).get("entity_id") or -1, []):
                    conn.execute("UPDATE entity SET linked_entity_id = ? WHERE id = ? AND linked_entity_id IS NULL", (eid, sid))
            if _limpo(p.get("personagem")):
                _gravar_personagem(conn, project_id, eid, _limpo(p["personagem"]), p.get("personagem_era"), feito)
        conn.commit()
    feito["atualizadas"] = len(lista) - feito["criadas"]
    if lista:
        nomes_sync.agendar(project_id)  # confere a grafia nas falas já transcritas, sem IA
    return feito


def _entidade(conn: sqlite3.Connection, project_id: int, nome: str, feito: Dict[str, Any]) -> int:
    """Id da pessoa com este nome; cria se não houver. Confirmada pelo usuário: deixa de ser sugestão ou rejeitada."""
    linhas = conn.execute("SELECT id, name FROM entity WHERE project_id = ? AND entity_type = 'person' "
                          "AND IFNULL(realm, 'production') = 'production'", (project_id,)).fetchall()
    achada = next((r for r in linhas if r[1] == nome), None) or next((r for r in linhas if r[1].casefold() == nome.casefold()), None)
    if achada:
        conn.execute("UPDATE entity SET name = ?, status = 'confirmed', realm = 'production' WHERE id = ?", (nome, achada[0]))
        return achada[0]
    # Sem upsert_entity: ele acharia a personagem "DANIEL" ao cadastrar a pessoa "Daniel"
    eid = conn.execute("INSERT INTO entity (project_id, entity_type, name, status, realm) VALUES (?, 'person', ?, 'confirmed', 'production')",
                       (project_id, nome)).lastrowid
    if conn.execute("SELECT 1 FROM person WHERE project_id = ? AND name = ?", (project_id, nome)).fetchone() is None:
        feito["criadas"] += 1
    return eid


def _gravar_personagem(conn: sqlite3.Connection, project_id: int, ator_id: int, nome: str, era: Optional[str], feito: Dict[str, Any]) -> None:
    from src.services import nomes_sync
    existentes = _personagens(conn, project_id)
    achada = next((p for p in existentes if p["nome"].casefold() in {nome.casefold(), (era or nome).casefold()}), None)
    ocupado = conn.execute("SELECT id FROM entity WHERE project_id = ? AND name = ?", (project_id, nome)).fetchone()
    if ocupado and (not achada or ocupado[0] != achada["id"]):
        feito["avisos"].append(f"A personagem {nome} não foi gravada: esse nome já é de outra pessoa, objeto ou lugar em Entidades do Projeto.")
        return
    if not achada:
        conn.execute("INSERT INTO entity (project_id, entity_type, name, status, realm, linked_entity_id) VALUES (?, 'person', ?, 'confirmed', 'story', ?)",
                     (project_id, nome, ator_id))
        feito["personagens"] += 1
        return
    if achada["nome"].casefold() != nome.casefold():
        nomes_sync.renomear(conn, project_id, achada["nome"], nome)
        conn.execute("UPDATE entity SET name = ? WHERE id = ?", (nome, achada["id"]))
    conn.execute("UPDATE entity SET linked_entity_id = ?, status = 'confirmed' WHERE id = ?", (ator_id, achada["id"]))
    feito["personagens"] += 1


def nomes_para_transcrever(conn: sqlite3.Connection, project_id: int, settings: Any) -> Dict[str, Any]:
    """O que a tela avisa antes de transcrever: quantos nomes o motor escolhido vai mesmo receber.

    {"ligado", "motor", "recebe", "no_projeto", "ensinados"}; `ensinados` já desconta o limite do motor.
    """
    from src.services.settings_registry import SETTINGS_REGISTRY
    from src.transcription.motores import MOTOR_PARAKEET, resolver_motores, vocabulario_do_motor
    plano = resolver_motores(settings.get("transcription.engine"), settings.get("diarization.engine"), settings.get("asr.language"),
                             settings.get("asr.whisper_model"))
    termos = para_transcritor(conn, project_id)
    ligado = bool(settings.get("asr.vocabulary"))
    parakeet_hw = bool(settings.get("asr.parakeet_hotwords")) if plano.transcricao == MOTOR_PARAKEET else True
    aceitos = vocabulario_do_motor(plano.transcricao, termos) if parakeet_hw else None
    rotulos = next(s["enum_labels"] for s in SETTINGS_REGISTRY if s["key"] == "transcription.engine")
    return {"ligado": ligado, "motor": rotulos.get(plano.transcricao, plano.transcricao).split(" (")[0], "recebe": aceitos is not None,
            "no_projeto": len(termos), "ensinados": len(aceitos or []) if ligado else 0}
