"""Vocabulário do projeto: "Rada" vira "Radha" na fala, e procurar "Suzana" acha quem a chamou de "Suzy"."""
import json

import pytest

from src.nlp import vocabulario as V
from src.nlp.name_fixer import carregar_regras, corrigir_texto
from src.search import pessoas as B
from src.services.pipeline import PipelineService
from src.transcription import motores as M
from tests.test_ordem_analises import banco  # noqa: F401 (fixture)


@pytest.mark.parametrize("a, b", [("Radha", "Rada"), ("Thiago", "Tiago"), ("Moyses", "Moisés"), ("Wambier", "Vambier"),
                                  ("Suzana", "Susana"), ("Yasmim", "Yasmin"), ("Philipe", "Filipe"), ("Helena", "Elena")])
def test_som_igual(a, b):
    assert V.som(a) == V.som(b)


@pytest.mark.parametrize("a, b", [("Radha", "Rara"), ("Titus", "Tito"), ("Suzana", "Suzane"), ("Marta", "Marcos")])
def test_som_diferente(a, b):
    assert V.som(a) != V.som(b)


NOMES = ["Radha", "Thiago Moyses", "Thiago Ramos Produção", "Suzana", "Daniel Foto", "Luis Prado", "Luiz Costa", "Joâo Antonio Ator"]


@pytest.mark.parametrize("texto, esperado", [
    ("A Rada, montadora.", "A Radha, montadora."),
    ("Tiago Ramos e Tiago Moisés.", "Thiago Ramos e Thiago Moyses."),
    ("Tiago Leifert ligou.", "Tiago Leifert ligou."),        # o sobrenome diz que é outra pessoa
    ("Falei com Tiago. Ontem não.", "Falei com Thiago. Ontem não."),
    ("O Moisés abriu o mar com Maria Moisés.", "O Moyses abriu o mar com Maria Moisés."),
    ("uma rada qualquer", "uma rada qualquer"),              # minúscula: palavra comum
    ("O Luís chegou.", "O Luís chegou."),                    # dois nomes do projeto soam igual
    ("João Antonio e Daniel.", "João Antonio e Daniel."),    # só acento: o cadastro é que está errado
])
def test_grafia_pelo_som(texto, esperado):
    assert V.GrafiaPeloSom(NOMES).trocar(texto)[0] == esperado


def _palavras(texto, passo=0.5, falante="Falante A"):
    return [{"word": w, "start_time": i * passo, "end_time": i * passo + 0.4, "speaker_id": falante} for i, w in enumerate(texto.split())]


def test_fala_corrige_sem_perder_tempo_nem_pontuacao():
    regras = {r"\bEmily\ Montenegro\b": "Millie", r"\bTonho\b": "Antônio Reis"}
    novas, trocas = V.corrigir_palavras(_palavras("Oi, Rada! Emily Montenegro, veja: Tonho? (Rada)"), regras, V.GrafiaPeloSom(NOMES))
    assert [p["word"] for p in novas] == ["Oi,", "Radha!", "Millie,", "veja:", "Antônio Reis?", "(Radha)"]
    assert (novas[2]["start_time"], novas[2]["end_time"]) == (1.0, 1.9)  # herdou o tempo das duas palavras
    assert [p["start_time"] for p in novas] == [0.0, 0.5, 1.0, 2.0, 2.5, 3.0]
    assert len(trocas) == 4


def test_nome_partido_entre_dois_falantes_nao_se_junta():
    p = _palavras("Emily") + [{"word": "Montenegro", "start_time": 1, "end_time": 2, "speaker_id": "Falante B"}]
    assert V.corrigir_palavras(p, {r"\bEmily\ Montenegro\b": "Millie"}, V.GrafiaPeloSom([]))[1] == []


@pytest.fixture
def projeto(banco):  # noqa: F811
    for col in ("status TEXT DEFAULT 'confirmed'", "realm TEXT DEFAULT 'production'", "role TEXT", "linked_entity_id INTEGER"):
        if col.split()[0] not in [r[1] for r in banco.execute("PRAGMA table_info(entity)")]:
            banco.execute(f"ALTER TABLE entity ADD COLUMN {col}")
    ent = "INSERT INTO entity (id, project_id, entity_type, name, aliases, status, realm, linked_entity_id) VALUES (?, 1, 'person', ?, ?, ?, ?, ?)"
    banco.execute(ent, (1, "Suzana", json.dumps(["Suzy", {"errado": "Zuzana", "certo": "Suzana", "fala": True}, {"errado": "Hum", "certo": "Radha"}]), "confirmed", "production", None))
    banco.execute(ent, (2, "MABEL", None, "suggested", "story", 1))
    banco.execute(ent, (3, "Radha", None, "confirmed", "production", None))
    banco.execute(ent, (4, "Daniel Foto", None, "confirmed", "production", None))
    banco.execute(ent, (5, "Daniel Ator", None, "confirmed", "production", None))
    banco.execute("INSERT INTO person (project_id, name) VALUES (1, 'motorista 01')")
    fala = _palavras("Tem a Suzy, que é a dublê." + " hum" * 40 + " A Mabel some e a Rada monta." + " hum" * 40 + " O Daniel e a Zuzana riem.")
    banco.executemany("INSERT INTO transcript (video_id, word, start_time, end_time, speaker_id) VALUES (7, ?, ?, ?, ?)",
                      [(p["word"], p["start_time"], p["end_time"], p["speaker_id"]) for p in fala])
    banco.commit()
    return banco


def test_vocabulario_para_o_transcritor(projeto):
    assert V.para_transcritor(projeto, 1) == ["Suzana", "Suzy", "Radha", "Daniel", "Mabel"]


def test_projeto_corrige_a_grafia_mas_respeita_o_apelido_dito(projeto):
    projeto.execute("UPDATE video SET summary = 'A Rada monta com a Zuzana.', title = 'Humano' WHERE id = 7"); projeto.commit()
    r = V.corrigir_projeto(projeto, 1)
    fala = " ".join(x[0] for x in projeto.execute("SELECT word FROM transcript ORDER BY start_time"))
    assert "Suzy," in fala and "Radha monta" in fala and "a Suzana riem" in fala
    assert projeto.execute("SELECT summary FROM video WHERE id = 7").fetchone()[0] == "A Radha monta com a Suzana."
    assert set(r["falas"]) == set(r["textos"]) == {7}
    # o que o transcritor escreveu continua guardado, com o tempo
    antes = [tuple(x) for x in projeto.execute("SELECT antes, depois, status FROM transcript_correcao ORDER BY start_time")]
    assert antes == [("Rada", "Radha", "aplicada"), ("Zuzana", "Suzana", "aplicada")]
    assert V.corrigir_projeto(projeto, 1) == {"falas": {}, "textos": {}}  # segunda vez não muda nada


def test_regra_que_troca_o_nome_so_vale_na_fala_depois_de_conferida(projeto):
    projeto.execute("INSERT INTO person (project_id, name, aliases) VALUES (1, 'Jones Ator', ?)", (json.dumps([{"errado": "Mabel", "certo": "Jones"}]),))
    assert V.sugestoes(projeto, 1) == {("hum", "Radha"): 80, ("Mabel", "Jones"): 1}
    V.corrigir_projeto(projeto, 1)
    fala = " ".join(x[0] for x in projeto.execute("SELECT word FROM transcript ORDER BY start_time"))
    assert "Mabel some" in fala and "hum hum" in fala
    projeto.execute("UPDATE person SET aliases = ? WHERE name = 'Jones Ator'", (json.dumps([{"errado": "Mabel", "certo": "Jones", "fala": True}]),))
    V.corrigir_projeto(projeto, 1)
    assert "A Jones some" in " ".join(x[0] for x in projeto.execute("SELECT word FROM transcript ORDER BY start_time"))


def test_palavra_que_o_material_usa_em_minuscula_nunca_vira_nome():
    g = V.GrafiaPeloSom(["Clara", "Mayra"], comuns={"maira"})
    assert g.trocar("A Maira e a Klara.")[0] == "A Maira e a Clara."


def test_original_guardado_quando_duas_palavras_viram_uma(projeto):
    antes = _palavras("Oi Emily Montenegro tudo")
    novas, _ = V.corrigir_palavras(antes, {r"\bEmily\ Montenegro\b": "Millie"}, V.GrafiaPeloSom([]))
    V.guardar_original(projeto, 7, antes, novas)
    assert tuple(projeto.execute("SELECT antes, depois, start_time, end_time FROM transcript_correcao").fetchone()) == ("Emily Montenegro", "Millie", 0.5, 1.4)


def test_texto_escrito_por_gente_nao_muda(projeto):
    projeto.execute("UPDATE video SET summary = 'A Rada.', metadata_origem = 'humano' WHERE id = 7"); projeto.commit()
    V.corrigir_projeto(projeto, 1)
    assert projeto.execute("SELECT summary FROM video WHERE id = 7").fetchone()[0] == "A Rada."


def test_no_resumo_o_apelido_vira_o_nome(projeto):
    assert corrigir_texto("A dublê Suzy caiu.", regras=carregar_regras(1, projeto))[0] == "A dublê Suzana caiu."


@pytest.mark.parametrize("consulta, quem", [("suzana", ["Suzana"]), ("Suzy", ["Suzana"]), ("mabel", ["Suzana"]), ("Rada", ["Radha"]),
                                            ("Daniel", ["Daniel Foto", "Daniel Ator"]), ("Daniel Foto", ["Daniel Foto"]),
                                            ("Suzana na escada", []), ("lente", []), ("", [])])
def test_quem_a_consulta_nomeia(projeto, consulta, quem):
    assert [p["nome"] for p in B.resolver(projeto, 1, consulta)] == quem


def test_falas_que_citam_por_nome_apelido_e_personagem(projeto):
    r = B.falas_que_citam(projeto, 1, B.resolver(projeto, 1, "Suzana"))
    assert [(x["score"], x["payload"]["porque"]) for x in r] == [
        (0.95, 'Fala que cita Suzana pelo apelido "Suzy".'), (0.6, "Fala que cita Mabel, personagem de Suzana.")]
    assert "a Suzy, que é a dublê." in r[0]["payload"]["text"]
    assert r[0]["payload"]["match_source"] == "mention" and r[0]["payload"]["start_time"] == 0.0
    # procurando a personagem, a ordem se inverte
    assert B.falas_que_citam(projeto, 1, B.resolver(projeto, 1, "Mabel"))[0]["payload"]["porque"].startswith("Fala que cita Mabel")


def test_primeiro_nome_de_duas_pessoas_avisa_a_duvida(projeto):
    r = B.falas_que_citam(projeto, 1, B.resolver(projeto, 1, "Daniel Foto"))
    assert r[0]["score"] == 0.6 and "mais de uma pessoa" in r[0]["payload"]["porque"]


def test_transcritores_recebem_o_vocabulario():
    plano = M.resolver_motores(M.MOTOR_ASSEMBLYAI, "mesmo_motor")
    assert "keyterms_prompt" not in M.montar_config_assemblyai(plano, "pt", True, False, None)
    assert M.montar_config_assemblyai(plano, "pt", True, False, None, ["Radha"])["keyterms_prompt"] == ["Radha"]
    dg = M.resolver_motores(M.MOTOR_DEEPGRAM, "none")
    assert "keyterm" not in M.parametros_deepgram(dg, M.OpcoesASR())
    enviados = M.parametros_deepgram(dg, M.OpcoesASR(vocabulario=["Radha", "Thiago Moyses"] + ["x" * 99] * 50))["keyterm"]
    assert enviados[:2] == ["Radha", "Thiago Moyses"] and sum(map(len, enviados)) <= M.DEEPGRAM_MAX_LETRAS
    assert M.preco_hora_usd(plano, M.OpcoesASR(vocabulario=["a"])) == pytest.approx(M.preco_hora_usd(plano, M.OpcoesASR()) + 0.05)


def test_fala_longa_vai_inteira_e_acima_do_teto_vira_amostra(capsys):
    fala = "".join(f"{i:05d} " for i in range(10000))  # 60 mil caracteres, um falante só
    assert PipelineService._caber([fala], 200000, 1, "a fala") == fala
    parte = PipelineService._caber([fala], 12000, 1, "a fala")
    assert len(parte) <= 12000 and parte.startswith("00000") and parte.endswith("09999")
    vistos = [int(x) for x in parte.replace("[...]", "").split()]
    assert max(b - a for a, b in zip(vistos, vistos[1:])) < 700  # sem buraco grande no meio
    assert "amostra do vídeo inteiro" in capsys.readouterr().out
