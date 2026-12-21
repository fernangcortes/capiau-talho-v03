"""MCP update_sequence_subtitles respeita a mesma regra do editor: dois clipes nunca ocupam o
mesmo tempo na mesma pista, e legenda nova nunca vai para a pista de GC."""
import json
import sqlite3
from contextlib import contextmanager

import pytest

from src.db.schema import init_db
from src.tools import handlers, registry

FPS = 29.97


def _leg(cid, track, ini, dur, texto="Fala.", palavras=None):
    leg = {"v": 1, "modo": "classica", "tipo": "fala", "posicao": "centro",
           "revisao": {"status": "pendente", "tag": "", "nota": ""}}
    if palavras:
        leg.update(modo="dinamica", palavras=palavras)
    return {"id": cid, "type": "text", "textCategory": "subtitle", "track": track,
            "timeline_start": ini, "in": 0.0, "out": dur, "text": texto, "legenda": leg}


@pytest.fixture()
def tl(tmp_path, monkeypatch):
    db = tmp_path / "mcp.db"
    init_db(db)
    seq = {
        "version": 2, "fps": FPS, "width": 1920, "height": 1080,
        # T1 = GCs vem ANTES da pista de legendas: antes a legenda nova caía nela.
        "tracks": [{"id": "T1", "name": "GCs", "kind": "text", "order": 0},
                   {"id": "T2", "name": "Legendas", "kind": "text", "order": 1},
                   {"id": "V1", "name": "V1", "kind": "video", "order": 2}],
        "clips": [
            {"id": "gc", "type": "text", "textCategory": "lower_third", "track": "T1",
             "timeline_start": 30.0, "in": 0.0, "out": 5.0, "text": "Felipe Lima Duran"},
            _leg("l1", "T2", 20.0, 2.0),
            _leg("l2", "T2", 22.1, 2.0),
            _leg("l3", "T2", 29.9, 3.0),
            _leg("k1", "T2", 40.0, 2.0, palavras=[{"t": "Oi", "i": 0.0, "f": 0.5}]),
        ],
    }
    c = sqlite3.connect(str(db))
    c.execute("INSERT INTO timeline (id, project_id, name, sequence_json) VALUES (1, 1, 'T', ?)", (json.dumps(seq),))
    c.commit()
    c.close()

    @contextmanager
    def _db():
        cc = sqlite3.connect(str(db))
        cc.row_factory = sqlite3.Row
        try:
            yield cc
        finally:
            cc.close()

    monkeypatch.setattr(handlers, "get_db", _db)

    def chamar(updates):
        return json.loads(registry.TOOL_REGISTRY.get("update_sequence_subtitles").handler(
            {"timeline_id": 1, "updates": updates}, None))

    def ler():
        with _db() as cc:
            return json.loads(cc.execute("SELECT sequence_json FROM timeline WHERE id = 1").fetchone()[0])

    return chamar, ler


def _sobreposicoes(seq):
    ini = lambda c: float(c.get("timeline_start", 0))
    fim = lambda c: ini(c) + float(c["out"]) - float(c["in"])
    por = {}
    for c in seq["clips"]:
        por.setdefault(c["track"], []).append(c)
    out = []
    for l in por.values():
        l.sort(key=ini)
        out += [(a["id"], b["id"]) for a, b in zip(l, l[1:]) if ini(b) < fim(a) - 1e-3]
    return out


def test_mover_para_cima_de_outra_legenda_e_recusado_sem_perder_o_resto(tl):
    chamar, ler = tl
    r = chamar([{"clip_id": "l2", "start_s": 20.5, "text": "Texto corrigido."}])
    assert r["ok"] and r["recusados_sobreposicao"] == [{"clip_id": "l2", "colidiria_com": ["l1"]}]
    seq = ler()
    l2 = next(c for c in seq["clips"] if c["id"] == "l2")
    assert l2["timeline_start"] == 22.1, "tempo recusado não pode ser aplicado"
    assert l2["text"] == "Texto corrigido.", "o resto do pedido (texto) segue valendo"
    assert _sobreposicoes(seq) == []


def test_choque_pequeno_no_fim_e_aparado(tl):
    chamar, ler = tl
    # l1 esticada até 22,3 s invade 0,2 s de l2 (<= 0,25 s): fica até 22,1 s.
    r = chamar([{"clip_id": "l1", "duration_s": 2.3}])
    assert r["aparados_para_nao_sobrepor"] == ["l1"]
    seq = ler()
    l1 = next(c for c in seq["clips"] if c["id"] == "l1")
    assert abs(l1["timeline_start"] + l1["out"] - l1["in"] - 22.1) < 1.5 / FPS
    assert _sobreposicoes(seq) == []


def test_karaoke_nunca_tem_o_inicio_aparado(tl):
    chamar, ler = tl
    # k1 movida para começar 0,1 s antes do fim de l3: aparar o início deslocaria as palavras.
    r = chamar([{"clip_id": "k1", "start_s": 32.8}])
    assert r["recusados_sobreposicao"] and r["recusados_sobreposicao"][0]["clip_id"] == "k1"
    assert next(c for c in ler()["clips"] if c["id"] == "k1")["timeline_start"] == 40.0


def test_legenda_nova_nunca_vai_para_a_pista_de_gc(tl):
    chamar, ler = tl
    r = chamar([{"text": "(risos)", "start_s": 26.0, "duration_s": 1.5, "tipo": "som"}])
    assert r["criados"] == 1 and r["criados_em_outra_pista"] == []
    novo = next(c for c in ler()["clips"] if str(c["id"]).startswith("leg_mcp_"))
    assert novo["track"] == "T2", "pista Legendas, não GCs"


def test_legenda_nova_sobre_outra_desce_para_legendas_2(tl):
    chamar, ler = tl
    r = chamar([{"text": "(risos)", "start_s": 31.0, "duration_s": 1.5, "tipo": "som"}])
    assert r["criados_em_outra_pista"] == ["Legendas 2"]
    seq = ler()
    novo = next(c for c in seq["clips"] if str(c["id"]).startswith("leg_mcp_"))
    pista = next(t for t in seq["tracks"] if t["id"] == novo["track"])
    assert pista["name"] == "Legendas 2" and pista["kind"] == "text"
    # Pista nova logo depois da última pista de texto, com a ordem renumerada.
    nomes = [t["name"] for t in sorted(seq["tracks"], key=lambda t: t["order"])]
    assert nomes == ["GCs", "Legendas", "Legendas 2", "V1"]
    assert _sobreposicoes(seq) == []


def test_mcp_realocacao_fala_para_legendas_2_usa_lado_oposto_e_pos_y(tl):
    chamar, ler = tl
    # l3 ocupa [29.9, 32.9] na base (centro). Fala nova colide -> Legendas 2 no topo (posY=-42).
    r1 = chamar([{"text": "Fala paralela base.", "tipo": "fala", "start_s": 30.5, "duration_s": 1.5}])
    assert r1["criados"] == 1 and r1["criados_em_outra_pista"] == ["Legendas 2"]
    seq = ler()
    nova_topo = next(c for c in seq["clips"] if c["text"] == "Fala paralela base.")
    assert nova_topo["legenda"]["posicao"] == "topo"
    assert nova_topo["legenda"]["ancora"] == "topo"
    assert nova_topo["posY"] == -42

    # Coloca uma legenda no topo em T2 [50.0, 52.0] via atualização e cria fala sobre ela -> centro/42.
    r_add = chamar([{"text": "Ocupante topo.", "tipo": "fala", "posicao": "topo", "start_s": 50.0, "duration_s": 2.0}])
    assert r_add["criados"] == 1
    r2 = chamar([{"text": "Fala paralela topo.", "tipo": "fala", "start_s": 50.2, "duration_s": 1.5}])
    assert r2["criados"] == 1 and r2["criados_em_outra_pista"] == ["Legendas 2"]
    seq2 = ler()
    nova_base = next(c for c in seq2["clips"] if c["text"] == "Fala paralela topo.")
    assert nova_base["legenda"]["posicao"] == "centro"
    assert nova_base["legenda"]["ancora"] == "baixo"
    assert nova_base["posY"] == 42

    # Evento CC/LSE (tipo="som") realocado mantém centro/42.
    r3 = chamar([{"text": "[sirene]", "tipo": "som", "start_s": 31.0, "duration_s": 1.0}])
    assert r3["criados"] == 1 and r3["criados_em_outra_pista"] == ["Legendas 3"]
    seq3 = ler()
    novo_som = next(c for c in seq3["clips"] if c["text"] == "[sirene]")
    assert novo_som["legenda"]["posicao"] == "centro" and novo_som["posY"] == 42
