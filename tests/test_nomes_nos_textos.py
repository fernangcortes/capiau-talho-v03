"""Dar nome a um rosto, ou corrigir um nome, chega sozinho aos textos já gravados.

Caso real: "Pessoa Desconhecida (Grupo 340)" ficava nas descrições depois de nomear a pessoa, e
"Bruno Zambier" voltava em todo resumo novo porque o apelido do cadastro mandava trocar o certo pelo errado.
"""
import json
from types import SimpleNamespace

import pytest

from src.nlp import enrichment_engine as M
from src.nlp import nomes_nos_textos as T
from src.nlp.name_fixer import carregar_regras, corrigir_texto
from src.services import nomes_sync as S
from tests.test_ordem_analises import banco  # noqa: F401 (fixture)

G1, G2 = "Pessoa Desconhecida (Grupo 1)", "Pessoa Desconhecida (Grupo 12)"


@pytest.mark.parametrize("antigo, novo, outros, texto, esperado", [
    ("Bruno Zambier Som", "Bruno Wambier Som", [], "Bruno Zambier e Bruno Zambier Som.", "Bruno Wambier e Bruno Wambier Som."),
    ("Suzana", "Suzana Maria", ["Suzana Mabel"], "Suzana, Suzana Mabel, Suzana Maria.", "Suzana Maria, Suzana Mabel, Suzana Maria."),
    ("Ana Luz Foto", "Ana Cruz Foto", ["Ana Luz Arte"], "Ana Luz ri.", "Ana Luz ri."),  # duas pessoas com o mesmo começo
    (G1, "Ana", [], f"Uma {G1} ao lado da {G1} e de {G2}.", f"Ana ao lado de Ana e de {G2}."),
    ("Rafa", "Rafael", [], "Rafaela viu Rafa.", "Rafaela viu Rafael."),
])
def test_troca_literal(antigo, novo, outros, texto, esperado):
    assert T.trocador(antigo, novo, outros)(texto) == esperado


ZS = "Bruno Zambier Som"


@pytest.mark.parametrize("antigo, novo, outros, texto, esperado", [
    # o novo tem menos palavras
    (ZS, "Bruno Wambier", [], "Bruno Zambier no som, com Bruno Zambier Som.", "Bruno Wambier no som, com Bruno Wambier."),
    ("Bruno Carlos Zambier Som", "Bruno Wambier", [], "Bruno Carlos Zambier ri.", "Bruno Wambier ri."),
    ("José Moyses Arte", "Jose Moisés", [], "José Moyses ri.", "Jose Moisés ri."),
    # o novo tem mais palavras
    (ZS, "Bruno Wambier Som Direto", [], "Bruno Zambier ri.", "Bruno Wambier ri."),
    (ZS, "Bruno Carlos Wambier Som", [], "Bruno Zambier ri.", "Bruno Carlos Wambier ri."),
    ("Bruno Zambier", "Bruno Carlos Wambier", [], "Bruno Zambier e Bruno Carlos Wambier.", "Bruno Carlos Wambier e Bruno Carlos Wambier."),
    ("Suzana", "Suzana Maria", [], "Suzana e Suzana Maria.", "Suzana Maria e Suzana Maria."),
    ("Ana Luz Foto", "Dona Ana Luz Reis", [], "Ana Luz e Dona Ana Luz.", "Dona Ana Luz e Dona Ana Luz."),  # o que já está certo fica
    # outra pessoa com o mesmo começo de nome
    (ZS, "Bruno Wambier", ["Bruno Zambier Arte"], "Bruno Zambier e Bruno Zambier Arte.", "Bruno Zambier e Bruno Zambier Arte."),
    (ZS, "Bruno Wambier", ["Bruno Zambier"], "Bruno Zambier e Bruno Zambier Som.", "Bruno Zambier e Bruno Wambier."),
    (ZS, "Bruno Wambier", ["Lia Bruno Zambier"], "Lia Bruno Zambier e Bruno Zambier.", "Lia Bruno Zambier e Bruno Wambier."),
    # na dúvida sobre qual palavra virou qual, só o nome inteiro é trocado
    ("Ana Luz Foto", "Ana Reis", [], "Ana Luz e Ana Luz Foto.", "Ana Luz e Ana Reis."),
    ("Bruno Carlos Zambier", "Bruno Wambier", [], "Bruno Carlos e Bruno.", "Bruno Carlos e Bruno."),
    ("Zambier Bruno Som", "Bruno Wambier", [], "Zambier Bruno ri.", "Zambier Bruno ri."),  # ordem trocada
    ("Bruno Carlos Som", "Carlos Reis", [], "Bruno Carlos ri.", "Bruno Carlos ri."),  # sobraria só "Carlos"
    ("Ana Maria Marina", "Ana Marina", [], "Ana Maria ri.", "Ana Maria ri."),  # "Maria" saiu; não virou "Marina"
    ("Ana Maria Foto", "Ana Mariah Marya Reis", [], "Ana Maria ri.", "Ana Maria ri."),  # duas candidatas
    ("João da Silva Som", "Joana da Silva", [], "João da Silveira e João da Silva.", "João da Silveira e Joana da Silva."),
])
def test_troca_com_numero_de_palavras_diferente(antigo, novo, outros, texto, esperado):
    assert T.trocador(antigo, novo, outros)(texto) == esperado


@pytest.mark.parametrize("texto, esperado", [
    (f"{G1} e {G2} posam. {G1} ri ao lado da {G2}.", "Uma pessoa e outra pessoa posam. Essa pessoa ri ao lado dessa pessoa."),
    (f"Fala com Ana e uma {G1} na sala.", "Fala com Ana e uma pessoa na sala."),
    ("Uma pessoa desconhecida acena.", "Uma pessoa desconhecida acena."),  # português comum, não é o rótulo
    ("Nada aqui.", "Nada aqui."), (None, None),
])
def test_provisorio_vira_termo_comum(texto, esperado):
    assert T.tirar_provisorios(texto) == esperado


def test_apelido_que_desfazia_a_correcao_se_inverte():
    velhos = [{"errado": "Wambier", "certo": "Zambier"}, {"errado": "Wambi", "certo": "Zambier"}, "Bruninho"]
    novos = T.apelidos_depois_de_renomear(velhos, "Bruno Zambier Som", "Bruno Wambier Som", ["Ana"])
    assert novos == [{"errado": "Wambi", "certo": "Wambier"}, "Bruninho", {"errado": "Zambier", "certo": "Wambier"}]
    # sobrenome que outra pessoa também tem não vira regra
    assert T.apelidos_depois_de_renomear([], "Bruno Zambier", "Bruno Wambier", ["Lia Zambier"]) == []


def _r(errado, certo, **mais):
    return {"errado": errado, "certo": certo, **mais}


@pytest.mark.parametrize("velhos, antigo, novo, outros, esperado", [
    # número de palavras diferente: o caso real, com o "Som" que os créditos não trazem
    ([_r("Wambier", "Zambier"), _r("Wambi", "Zambier"), "Bruninho"], "Bruno Zambier Som", "Bruno Wambier", ["Ana"],
     [_r("Wambi", "Wambier"), "Bruninho", _r("Zambier", "Wambier")]),
    ([_r("Wambier", "Zambier")], "Bruno Zambier", "Bruno Carlos Wambier", [], [_r("Zambier", "Wambier")]),
    # mesmo tamanho, com a regra no nome inteiro, em minúsculas ou em regex
    ([_r("Bruno Wambier", "Bruno Zambier"), _r("wambier", "Zambier Som")], "Bruno Zambier Som", "Bruno Wambier Som", [],
     [_r("wambier", "Wambier Som"), _r("Zambier", "Wambier")]),
    ([_r("Bruno Wambier", "Bruno Zambier"), _r("[WV]ambier", "Zambier", regex=True)], "Bruno Zambier Som", "Bruno Wambier", [], []),
    # apelido e grafia legítimos ficam, com ou sem o mesmo tamanho
    (["Bruninho", _r("Bruninho", "Bruno"), _r("Vambier", "Wambier")], "Bruno Zambier Som", "Bruno Wambier", [],
     ["Bruninho", _r("Bruninho", "Bruno"), _r("Vambier", "Wambier")]),
    ([_r("Johnny Schneider", "Jones Schneider")], "Jones Ator Schneider", "Jones Ator", [], [_r("Johnny Schneider", "Jones Schneider")]),
    # regra de outra pessoa não muda, e o sobrenome dela não vira regra
    ([_r("Emily", "Millie"), _r("Wambier", "Zambier")], "Bruno Zambier Som", "Bruno Wambier", ["Lia Zambier", "Millie Arte"], [_r("Emily", "Millie")]),
])
def test_nenhuma_regra_leva_do_nome_novo_para_o_antigo(velhos, antigo, novo, outros, esperado):
    copia = json.loads(json.dumps(velhos))
    regras = T.apelidos_depois_de_renomear(velhos, antigo, novo, outros)
    assert regras == esperado and velhos == copia


def test_lista_inicial_so_vale_para_quem_esta_no_projeto(banco):  # noqa: F811
    banco.execute("INSERT INTO person (project_id, name) VALUES (1, 'Bruno Wambier Som')"); banco.commit()
    assert corrigir_texto("Emília ouviu Bruno Zambier", regras=carregar_regras(1, banco))[0] == "Emília ouviu Bruno Wambier"


@pytest.fixture
def cena(banco, monkeypatch):  # noqa: F811
    """Vídeo 7 com dois quadros (dois provisórios no primeiro) e uma foto."""
    import src.db.connection as conexao
    if "raw_description" not in [r[1] for r in banco.execute("PRAGMA table_info(photo)")]:
        banco.execute("ALTER TABLE photo ADD COLUMN raw_description TEXT")  # no banco real vem por migração
    for mod in (S, M):
        monkeypatch.setattr(mod, "get_db", conexao.get_db)
    q = lambda ts, d, p: banco.execute(  # noqa: E731
        "INSERT INTO video_keyframe (project_id, video_id, timestamp, descricao, tags, pessoas) VALUES (1, 7, ?, ?, '[]', ?)", (ts, d, json.dumps(p)))
    q(2.0, f"{G1} fala com uma {G2}.", [G1, G2]); q(9.0, f"{G2} sai.", [G2])
    banco.execute("UPDATE video SET title = 'Conversa', description = ?, summary = ?, tags = '[]' WHERE id = 7", (f"{G1} fala.", f"- {G1} fala.\n- {G2} sai."))
    banco.execute("INSERT INTO photo (id, project_id, filename, filepath, hash, description, raw_description) VALUES (3, 1, 'f.jpg', 'f.jpg', 'h', ?, ?)", (f"{G1} sorri.",) * 2)
    ids = [banco.execute("INSERT INTO face (project_id, video_id, photo_id, timestamp, cluster_id, name, bounding_box) VALUES (1, ?, ?, ?, ?, ?, '[]')", r).lastrowid
           for r in ((7, None, 2.0, 0, G1), (7, None, 2.0, 11, G2), (7, None, 9.0, 11, G2), (None, 3, None, 0, G1))]
    banco.commit()
    fila = []
    monkeypatch.setattr(S, "agendar", lambda *a: fila.append(a))
    return SimpleNamespace(db=banco, ids=ids, fila=fila)


def _nomear(cena, ids, nome):
    antes = S.rostos(ids, cena.db)
    cena.db.executemany("UPDATE face SET name = ? WHERE id = ?", [(nome, i) for i in ids]); cena.db.commit()
    S.apos_nomear(1, antes, nome)


def _quadros(cena):
    return [r[0] for r in cena.db.execute("SELECT descricao FROM video_keyframe ORDER BY timestamp")]


def test_nomear_o_grupo_troca_em_foto_quadro_e_resumo(cena):
    _nomear(cena, [cena.ids[0], cena.ids[3]], "Ana")
    assert _quadros(cena) == [f"Ana fala com uma {G2}.", f"{G2} sai."]
    assert tuple(cena.db.execute("SELECT description, raw_description FROM photo WHERE id = 3").fetchone()) == ("Ana sorri.",) * 2
    d, s = cena.db.execute("SELECT description, summary FROM video WHERE id = 7").fetchone()
    assert d == "Ana fala." and s == f"- Ana fala.\n- {G2} sai."
    assert json.loads(cena.db.execute("SELECT pessoas FROM video_keyframe WHERE timestamp = 2").fetchone()[0]) == ["Ana", G2]
    _, busca, fotos, quadros = cena.fila[0]
    assert fotos == {3} and quadros == {7: {2.0}} and len(busca) == 2


def test_nomear_um_rosto_so_nao_mexe_no_resto_do_grupo(cena):
    _nomear(cena, [cena.ids[1]], "Rui")
    assert _quadros(cena) == [f"{G1} fala com Rui.", f"{G2} sai."]
    assert G2 in cena.db.execute("SELECT summary FROM video WHERE id = 7").fetchone()[0]  # ainda há rosto do grupo no vídeo


@pytest.mark.parametrize("novo", ["Bruno Wambier Som", "Bruno Wambier"])
def test_renomear_vale_no_projeto_todo_e_guarda_historico(cena, novo):
    cena.db.execute("UPDATE video SET title = 'Bruno Zambier no som', metadata_origem = 'humano' WHERE id = 7"); cena.db.commit()
    S.renomear(cena.db, 1, "Bruno Zambier Som", novo); cena.db.commit()
    assert tuple(cena.db.execute("SELECT title, metadata_origem FROM video WHERE id = 7").fetchone()) == ("Bruno Wambier no som", "humano")
    assert cena.db.execute("SELECT title FROM video_metadata_history WHERE video_id = 7").fetchone()[0] == "Bruno Zambier no som"


def test_provisorio_so_sai_quando_perdeu_o_dono(cena):
    velho = "Pessoa Desconhecida (Grupo 99)"  # número de um agrupamento anterior
    cena.db.execute("UPDATE photo SET description = ? WHERE id = 3", (f"{G1} e {velho} riem.",))
    busca = T.limpar_provisorios(cena.db, 1)
    assert cena.db.execute("SELECT description FROM photo WHERE id = 3").fetchone()[0] == f"{G1} e uma pessoa riem."
    assert [onde for _, onde in busca] == [{"photo_id": 3}] and _quadros(cena)[1] == f"{G2} sai."


def _revisar(cena, monkeypatch, resposta):
    pts = [SimpleNamespace(id="p", payload={"start_time": 2.0, "text": "Ana fala.", "entity_names": ["Ana"]})]
    monkeypatch.setattr("src.search.semantic.SemanticSearch.get_instance", lambda: SimpleNamespace(get_video_vision_points=lambda p, v: pts))
    monkeypatch.setattr("src.nlp.llm_text.call_text_llm", lambda *a, **k: (resposta, {}))
    cena.db.execute("UPDATE video SET title = 'Mulher ao microfone', description = 'Uma mulher fala.', summary = '- Uma mulher fala.' WHERE id = 7"); cena.db.commit()
    r = M.revisar_texto_do_video(1, 7)
    return r, tuple(cena.db.execute("SELECT title, description, summary FROM video WHERE id = 7").fetchone())


def test_revisao_poe_o_nome_e_recusa_resposta_estragada(cena, monkeypatch):
    ok = {"titulo": "Ana ao microfone", "descricao": "Ana fala.", "resumo": ["Ana fala."]}
    assert _revisar(cena, monkeypatch, ok) == (True, ("Ana ao microfone", "Ana fala.", "- Ana fala."))
    velho = ("Mulher ao microfone", "Uma mulher fala.", "- Uma mulher fala.")
    assert _revisar(cena, monkeypatch, None) == (False, velho)
    assert _revisar(cena, monkeypatch, {"titulo": "Ana " * 60, "descricao": "", "resumo": 3}) == (False, velho)


def test_texto_escrito_por_gente_nao_vai_para_a_ia(cena, monkeypatch):
    cena.db.execute("UPDATE video SET metadata_origem = 'humano' WHERE id = 7")
    assert _revisar(cena, monkeypatch, {"titulo": "X"})[0] is False


@pytest.mark.parametrize("atual, cru, anteriores, dispensa", [
    ("Ana ri.", "Ana ri.", None, True), ("Uma mulher ri.", "Uma mulher ri.", None, False),
    ("Ana ri.", "Uma mulher ri.", ["Ana"], True), ("Bia ri.", "Uma mulher ri.", ["Bia"], False)])
def test_ia_so_e_chamada_quando_ha_o_que_mudar(atual, cru, anteriores, dispensa):
    assert M._ja_tem_os_nomes(atual, cru, [{"name": "Ana"}], anteriores) is dispensa


def test_nome_de_rosto_nao_vai_para_quadro_distante(cena):
    from src.db.repositories.entities import EntityRepository as E
    e = cena.db.execute("INSERT INTO entity (project_id, name, entity_type) VALUES (1, 'Ana', 'person')").lastrowid
    E.add_mention(cena.db, e, 1, video_id=7, timestamp=2.0, source="face_recognition")
    nomes = lambda ts: [x["name"] for x in E.get_entities_for_media(cena.db, video_id=7, timestamp=ts)["entities"]]  # noqa: E731
    assert nomes(3.0) == ["Ana"] and nomes(5.0) == []


def test_fila_junta_varias_nomeacoes_numa_tarefa(monkeypatch):
    relogios = []
    monkeypatch.setattr(S.threading, "Timer", lambda t, f, a: relogios.append(a) or SimpleNamespace(start=lambda: None, cancel=lambda: relogios.pop(0)))
    S.agendar(91, [("f", {})], {1}, {7: {1.0}}); S.agendar(91, [("g", {})], {2}, {7: {2.0}})
    p = S._pendentes.pop(91); S._relogios.pop(91)
    assert relogios == [(91,)] and p["fotos"] == {1, 2} and p["quadros"] == {7: {1.0, 2.0}} and len(p["busca"]) == 2
