"""Elenco antes da transcrição: créditos conferidos contra o cadastro, gravação confirmada e prévia do lote."""
import json
import shutil
import sqlite3

import pytest

from src.config import CONFIG
from src.db.schema import init_db
from src.nlp import vocabulario as V
from src.services import elenco as E
from src.services.settings_registry import SETTINGS_REGISTRY
from src.services.settings_service import ResolvedSettings, SettingsService
from src.transcription import motores as M


AGENDADOS = []


@pytest.fixture(scope="module")
def banco_vazio(tmp_path_factory):
    caminho = tmp_path_factory.mktemp("elenco") / "vazio.db"
    init_db(caminho)
    return caminho


@pytest.fixture
def cad(banco_vazio, tmp_path, monkeypatch):
    """Banco temporário completo, com grafias no cadastro que os créditos contradizem."""
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "teste.db")
    shutil.copy(banco_vazio, CONFIG.DB_PATH)
    conn = sqlite3.connect(CONFIG.DB_PATH, isolation_level=None)  # grava na hora: as rotas abrem a própria conexão
    conn.row_factory = sqlite3.Row
    conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
    conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, status) "
                 "VALUES (7, 1, 'take.mp4', 'C:/nao/existe/take.mp4', 'h7', 3600, 'interview', 'ingested')")
    ent = "INSERT INTO entity (id, project_id, entity_type, name, aliases, status, realm, role, linked_entity_id) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?)"
    conn.execute(ent, (1, "person", "Felipe Lira", json.dumps(["Lipe", {"errado": "Fillipe", "certo": "Felipe"}]), "confirmed", "production", None, None))
    conn.execute(ent, (2, "person", "Radha Nunes", None, "confirmed", "production", "Montadora", None))
    conn.execute(ent, (3, "person", "JONATHAN", None, "suggested", "story", None, 1))
    conn.execute(ent, (4, "object", "Baú", None, "confirmed", "production", None, None))
    conn.execute(ent, (5, "person", "Otávio Reis", None, "rejected", "production", None, None))
    conn.executemany("INSERT INTO person (project_id, name, aliases) VALUES (1, ?, ?)", [("Felipe Lira", None), ("Daniel Foto", None), ("Rafael", None)])
    monkeypatch.setattr("src.search.semantic.SemanticSearch.get_instance", classmethod(lambda cls: None))
    AGENDADOS.clear()
    monkeypatch.setattr("src.services.nomes_sync.agendar", lambda pid, *a, **k: AGENDADOS.append(pid))
    yield conn
    conn.close()


CREDITOS = [
    {"nome": "Filipe Lira", "funcao": "Elenco", "personagem": "Johnatan"},
    {"nome": "Radha Nunes", "funcao": "Montagem", "personagem": ""},
    {"nome": "Raphael Seabra", "funcao": "Som", "personagem": ""},
    {"nome": "Daniel Moura", "funcao": "Direção de fotografia", "personagem": ""},
    {"nome": "Daniel Teles", "funcao": "Produção", "personagem": ""},
    {"nome": "Vitória Gris", "funcao": "Elenco", "personagem": "Karin"},
    {"nome": "Otávio Reis", "funcao": "Catering", "personagem": ""},
]


def _linhas(conn, itens=CREDITOS):
    return {(l["nome"], bool(l["candidatos"])): l for l in E.conferir(conn, 1, itens)["linhas"]}


def _gravar(conn, pessoas):
    from src.api.routes import entities as R
    return R.gravar_elenco(1, R.GravarElencoPayload(pessoas=pessoas))


def test_conferir_separa_novo_igual_grafia_e_duvida_sem_gravar(cad):
    antes = list(cad.iterdump())
    r = _linhas(cad)
    assert r["Vitória Gris", False]["situacao"] == "novo"
    igual = r["Radha Nunes", False]
    assert (igual["situacao"], igual["funcao"]) == ("igual", "Montadora")  # a função já escrita pela pessoa fica
    grafia = r["Filipe Lira", False]
    assert (grafia["situacao"], grafia["cadastro"]["nome"], grafia["apelidos"]) == ("grafia", "Felipe Lira", ["Lipe"])
    assert grafia["personagem"] == {"nome": "Johnatan", "no_roteiro": "JONATHAN", "ator_atual": "Felipe Lira"}
    assert (r["Raphael Seabra", False]["situacao"], r["Raphael Seabra", False]["cadastro"]["nome"]) == ("duvida", "Rafael")
    assert r["Daniel Foto", True]["candidatos"] == ["Daniel Moura", "Daniel Teles"]  # o da fotografia vem primeiro
    assert r["Otávio Reis", False]["rejeitado"] is True
    assert list(cad.iterdump()) == antes


@pytest.mark.parametrize("credito, personagem, cadastrado, esperado", [
    ("Filipe Lira", "", "Felipe Lira", "grafia"),
    ("JOÃO Melo", "", "Joao Melo", "grafia"),
    ("Paulo Pereira de Souza", "", "Paulo Souza", "grafia"),
    ("Timm Marques", "", "Tim", "duvida"),
    ("Bruno Wander", "", "Zander", "duvida"),
    ("Helena Prado", "Dora", "Helena Dora", "duvida"),   # sobrenome trocado pelo da personagem
    ("Daniel Moura", "", "Daniel Teles", None),
    ("Daniela Moura", "", "Daniel", None),
    ("Júlia Prado", "", "Júlio Prado", None),
    ("Vitória Gris", "", "motorista", None),
])
def test_comparar(credito, personagem, cadastrado, esperado):
    assert E.comparar(credito, personagem, cadastrado) == esperado


def test_gravar_corrige_a_grafia_em_tudo_e_ensina_ao_transcritor(cad):
    cad.execute("INSERT INTO face (project_id, name, video_id, timestamp, embedding) VALUES (1, 'Felipe Lira', 7, 1.0, '[]')")
    r = _gravar(cad, [
        {"nome": "Filipe Lira", "eram": ["Felipe Lira"], "funcao": "Elenco", "apelidos": ["Lipe", "Filó"], "personagem": "Johnatan", "personagem_era": "JONATHAN"},
        {"nome": "Vitória Gris", "funcao": "Elenco", "apelidos": [], "personagem": "Karin"},
    ])
    assert (r["criadas"], r["renomeadas"], r["personagens"], r["avisos"]) == (1, 1, 2, [])
    pessoas = {l["name"]: l for l in cad.execute("SELECT * FROM entity WHERE entity_type = 'person'")}
    assert "Felipe Lira" not in pessoas and pessoas["Filipe Lira"]["id"] == 1  # corrigida, não duplicada
    aliases = json.loads(pessoas["Filipe Lira"]["aliases"])
    assert aliases[:2] == ["Lipe", "Filó"]
    assert {"errado": "Fillipe", "certo": "Filipe"} in aliases and {"errado": "Felipe", "certo": "Filipe"} in aliases  # a regra antiga acompanha
    assert (pessoas["Johnatan"]["id"], pessoas["Johnatan"]["linked_entity_id"], pessoas["Johnatan"]["status"]) == (3, 1, "confirmed")
    assert (pessoas["Karin"]["realm"], pessoas["Karin"]["linked_entity_id"]) == ("story", pessoas["Vitória Gris"]["id"])
    assert cad.execute("SELECT name FROM face").fetchone()[0] == "Filipe Lira"
    termos = V.para_transcritor(cad, 1)
    assert {"Filipe Lira", "Lipe", "Filó", "Vitória Gris", "Karin", "Johnatan"} <= set(termos) and "Felipe Lira" not in termos
    assert r["nomes"]["ensinados"] == len(termos)
    assert AGENDADOS  # as falas já transcritas são conferidas depois


@pytest.mark.parametrize("pela_tela", [True, False])
def test_regra_velha_nao_desfaz_o_nome_dos_creditos(cad, pela_tela):
    """"Bruno Zambier Som" vira "Bruno Wambier": texto novo com o nome certo continua certo, e a regra da Lia não muda."""
    from src.api.routes.faces import RenameNameRequest, rename_project_name
    from src.nlp.name_fixer import carregar_regras, corrigir_texto
    da_lia = json.dumps([{"errado": "Zambié", "certo": "Zambier"}])
    cad.executemany("INSERT INTO person (project_id, name, aliases) VALUES (1, ?, ?)", [
        ("Bruno Zambier Som", json.dumps([{"errado": "Wambier", "certo": "Zambier"}])), ("Lia Zambier", da_lia)])
    if pela_tela:
        _gravar(cad, [{"nome": "Bruno Wambier", "eram": ["Bruno Zambier Som"], "funcao": "Som", "apelidos": None}])
    else:
        rename_project_name(1, RenameNameRequest(old_name="Bruno Zambier Som", new_name="Bruno Wambier"))
    texto = "Bruno Wambier e Lia Zambier"
    assert corrigir_texto(texto, regras=carregar_regras(1, cad))[0] == texto
    assert cad.execute("SELECT aliases FROM person WHERE name = 'Lia Zambier'").fetchone()[0] == da_lia


def test_gravar_de_novo_nao_duplica(cad):
    pedido = [{"nome": "Vitória Gris", "funcao": "Elenco", "apelidos": ["Vivi"], "personagem": "Karin"}]
    _gravar(cad, pedido)
    total = cad.execute("SELECT COUNT(*) FROM entity").fetchone()[0]
    r = _gravar(cad, pedido)
    assert (r["criadas"], r["atualizadas"]) == (0, 1)
    assert cad.execute("SELECT COUNT(*) FROM entity").fetchone()[0] == total
    assert _linhas(cad, [{"nome": "Vitória Gris", "funcao": "", "personagem": "Karin"}])["Vitória Gris", False]["situacao"] == "igual"


def test_cadastro_manual_de_quem_so_existe_como_rosto(cad):
    r = _gravar(cad, [{"nome": "Rafael", "funcao": None, "apelidos": ["Rafa"]}])
    linha = cad.execute("SELECT aliases, status FROM entity WHERE name = 'Rafael'").fetchone()
    assert (r["criadas"], json.loads(linha["aliases"]), linha["status"]) == (0, ["Rafa"], "confirmed")
    assert "Rafa" in V.para_transcritor(cad, 1)


def test_juntar_dois_cadastros_mantem_a_personagem_e_as_regras(cad):
    cad.execute("INSERT INTO entity (id, project_id, entity_type, name, status, realm) VALUES (9, 1, 'person', 'Filipe Lira', 'confirmed', 'production')")
    _gravar(cad, [{"nome": "Filipe Lira", "eram": ["Felipe Lira"], "apelidos": None}])
    assert cad.execute("SELECT id FROM entity WHERE name = 'Felipe Lira'").fetchone() is None
    assert cad.execute("SELECT linked_entity_id FROM entity WHERE id = 3").fetchone()[0] == 9
    aliases = json.loads(cad.execute("SELECT aliases FROM entity WHERE id = 9").fetchone()[0])
    assert "Lipe" in aliases and {"errado": "Fillipe", "certo": "Filipe"} in aliases


def test_sobrenome_de_outra_pessoa_nao_vira_regra_de_grafia(cad):
    cad.execute("INSERT INTO entity (project_id, entity_type, name, status, realm) VALUES (1, 'person', 'Thiago Tomás', 'confirmed', 'production')")
    _gravar(cad, [{"nome": "Thiago Tomas", "eram": ["Thiago Tomás"], "apelidos": []}, {"nome": "Cristina Tomás", "apelidos": []}])
    todas = [r[0] or "" for t in ("entity", "person") for r in cad.execute(f"SELECT aliases FROM {t}")]
    assert "Tomás" not in " ".join(todas)


def test_nome_de_objeto_ou_personagem_nao_e_tomado(cad):
    r = _gravar(cad, [{"nome": "Baú", "funcao": "Elenco"}, {"nome": "Vitória Gris", "personagem": "Radha Nunes"}])
    assert len(r["avisos"]) == 2 and r["criadas"] == 1
    assert cad.execute("SELECT entity_type FROM entity WHERE name = 'Baú'").fetchone()[0] == "object"
    assert cad.execute("SELECT realm FROM entity WHERE name = 'Radha Nunes'").fetchone()[0] == "production"


# ── Janela do lote ──

def _config(monkeypatch, **extra):
    valores = {e["key"]: e["default"] for e in SETTINGS_REGISTRY}
    valores.update(extra)
    monkeypatch.setattr(SettingsService, "get_settings", staticmethod(lambda project_id=None: ResolvedSettings(valores)))


def _previa():
    from src.api.routes.media import launch_transcription_worker
    return launch_transcription_worker(1, force=False, ids=None, dry_run=True)


def test_previa_conta_os_nomes_que_vao_mesmo(cad, monkeypatch):
    n = len(V.para_transcritor(cad, 1))
    _config(monkeypatch)
    com = _previa()
    assert com["nomes"] == {"ligado": True, "motor": "AssemblyAI Universal-3.5 Pro", "recebe": True, "no_projeto": n, "ensinados": n} and n > 0
    _config(monkeypatch, **{"asr.vocabulary": False})
    desligado = _previa()
    assert (desligado["nomes"]["ligado"], desligado["nomes"]["ensinados"], desligado["nomes"]["no_projeto"]) == (False, 0, n)
    _config(monkeypatch, **{"transcription.engine": M.MOTOR_PARAKEET})
    local = _previa()["nomes"]
    assert (local["recebe"], local["ensinados"], local["no_projeto"]) == (False, 0, n)
    # Sem nome para mandar, a AssemblyAI não cobra a lista
    cad.execute("DELETE FROM entity"); cad.execute("DELETE FROM person")
    _config(monkeypatch)
    sem = _previa()
    assert (sem["nomes"]["no_projeto"], sem["nomes"]["ensinados"]) == (0, 0)
    assert round(com["custo_estimado_usd"] - sem["custo_estimado_usd"], 2) == M.PRECO_HORA_USD[M.MOTOR_ASSEMBLYAI]["vocabulario"]


def test_previa_do_deepgram_desconta_o_que_nao_cabe(cad, monkeypatch):
    cad.executemany("INSERT INTO entity (project_id, entity_type, name, status, realm) VALUES (1, 'person', ?, 'confirmed', 'production')",
                    [(f"Fulano{i:03d} de Sobrenome Comprido",) for i in range(80)])
    _config(monkeypatch, **{"transcription.engine": M.MOTOR_DEEPGRAM})
    nomes = _previa()["nomes"]
    assert 0 < nomes["ensinados"] < nomes["no_projeto"]
    enviados = M.parametros_deepgram(M.resolver_motores(M.MOTOR_DEEPGRAM, None), M.OpcoesASR(vocabulario=V.para_transcritor(cad, 1)))["keyterm"]
    assert nomes["ensinados"] == len(enviados)


def test_documento_do_tipo_creditos_e_aceito(cad, monkeypatch):
    """A aba Docs oferece "Ficha Técnica / Créditos", que o CHECK do banco ainda recusa."""
    import asyncio
    import io

    from fastapi import UploadFile

    from src.api.routes import projects as P

    class Indice:
        def index_production_doc(self, *a):
            pass
    monkeypatch.setattr(P.SemanticSearch, "get_instance", classmethod(lambda cls: Indice()))
    _config(monkeypatch)
    asyncio.run(P.upload_document(1, "credits", None, UploadFile(io.BytesIO("Direção — ANA PRADO".encode()), filename="creditos.txt"), cad))
    assert cad.execute("SELECT doc_type FROM production_doc").fetchone()[0] == "credits"
