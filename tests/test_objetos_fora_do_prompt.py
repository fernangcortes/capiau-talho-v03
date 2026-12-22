"""Objetos cadastrados não entram no pedido à visão: o modelo os "via" onde não existiam."""
import sqlite3

from src.nlp.prompt_templates import get_photo_vision_prompt, get_triage_prompt, get_vision_prompt
from src.services.pipeline import PipelineService

CADASTRO = [{"name": "Lente 33mm", "entity_type": "object"}, {"name": "Casa da colina", "entity_type": "location"},
            {"name": "Fulana", "entity_type": "person"}]


def test_visao_e_triagem_nao_recebem_objetos_nem_locais():
    for prompt in (get_vision_prompt(CADASTRO, []), get_photo_vision_prompt(CADASTRO, []), get_triage_prompt(known_entities=CADASTRO)):
        assert "Lente 33mm" not in prompt and "Casa da colina" not in prompt
        assert "listados no contexto" not in prompt


def test_rosto_reconhecido_continua_no_pedido():
    prompt = get_vision_prompt(CADASTRO, [{"name": "Fulana", "bbox": [0.1, 0.2, 0.3, 0.4]}])
    assert "'Fulana': rosto localizado" in prompt


def test_triagem_continua_com_as_pessoas():
    assert "Pessoas já catalogadas no projeto: Fulana" in get_triage_prompt(known_entities=CADASTRO)
    assert "já catalogadas" not in get_triage_prompt(known_entities=CADASTRO[:2])


def test_regra_de_duvida_nao_cita_nenhum_objeto():
    """Exemplo concreto no pedido vira sugestão (foi o caso de "Lente 33mm")."""
    for prompt in (get_vision_prompt([], []), get_photo_vision_prompt([], [])):
        assert "sem adivinhar o que é" in prompt and "marca ou modelo se estiver escrito" in prompt
        for item in ("celular", "monitor", "lente", "Pyxis", "Blackmagic"):
            assert item.lower() not in prompt.split("Responda estritamente")[0].lower()


def test_nome_provisorio_de_grupo_nao_entra_no_pedido():
    """"Pessoa Desconhecida (Grupo 327)" virava o nome da pessoa na descrição."""
    conn = sqlite3.connect(":memory:")
    conn.row_factory = sqlite3.Row
    conn.execute("CREATE TABLE face (photo_id INTEGER, name TEXT, bounding_box TEXT)")
    conn.executemany("INSERT INTO face VALUES (1, ?, ?)", [
        ("Fulana", "[0.1, 0.2, 0.3, 0.4]"), ("Pessoa Desconhecida (Grupo 327)", None),
        ("Não Relevante", None), ("Não é Rosto", None), ("", None), (None, None), ("Beltrano", "caixa ilegível")])
    assert PipelineService._rostos_com_nome(conn, "photo_id = ?", (1,)) == [
        {"name": "Fulana", "bbox": [0.1, 0.2, 0.3, 0.4]}, {"name": "Beltrano", "bbox": None}]
