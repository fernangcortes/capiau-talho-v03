"""Testes da ponte MCP de legendas (Estagio 4B E8)."""
import json
import sqlite3
from contextlib import contextmanager

from src.db.schema import init_db
from src.tools import handlers, registry


def test_mcp_legendas_fluxo_completo(tmp_path, monkeypatch):
    db_path = tmp_path / "mcp_leg.db"
    init_db(db_path)

    seq = {
        "version": 2,
        "fps": 24,
        "width": 1920,
        "height": 1080,
        "tracks": [{"id": "T1", "name": "Legendas", "kind": "text", "hidden": False}],
        "clips": [
            {
                "id": "leg_1",
                "type": "text",
                "textCategory": "subtitle",
                "track": "T1",
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 2.5,
                "text": "Fala original.",
                "legenda": {
                    "v": 1, "modo": "classica", "tipo": "fala", "posicao": "centro",
                    "falante_tag": "[Thiago]",
                    "revisao": {"status": "pendente", "tag": "ESCUTAR", "nota": "Confirmar"},
                },
            }
        ],
    }
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.execute(
        "INSERT INTO timeline (id, project_id, name, sequence_json) VALUES (1, 1, 'Doc Teste', ?)",
        (json.dumps(seq, ensure_ascii=False),),
    )
    conn.commit()
    conn.close()

    @contextmanager
    def _fake_db():
        c = sqlite3.connect(str(db_path))
        c.row_factory = sqlite3.Row
        try:
            yield c
        finally:
            c.close()

    monkeypatch.setattr(handlers, "get_db", _fake_db)
    monkeypatch.setattr("src.config.CONFIG.EXPORTS_DIR", tmp_path / "exports")

    # 1. Registro e perfis
    spec_get = registry.TOOL_REGISTRY.get("get_sequence_subtitles")
    spec_upd = registry.TOOL_REGISTRY.get("update_sequence_subtitles")
    spec_exp = registry.TOOL_REGISTRY.get("export_sequence_subtitles")
    assert spec_get is not None and spec_get.read_only is True and "lite" in spec_get.profiles
    assert spec_upd is not None and spec_upd.read_only is False and "full" in spec_upd.profiles and "lite" not in spec_upd.profiles
    assert spec_exp is not None and spec_exp.read_only is True and "full" in spec_exp.profiles

    # 2. Listar legendas
    ok, raw = registry.TOOL_REGISTRY.validate_and_execute("get_sequence_subtitles", {"timeline_id": 1})
    assert ok is True
    data = json.loads(raw)
    assert data["ok"] is True and data["total"] == 1 and data["pendentes"] == 1

    # 3. Atualizar revisão + criar evento de som CC/LSE
    ok, raw = registry.TOOL_REGISTRY.validate_and_execute(
        "update_sequence_subtitles",
        {
            "timeline_id": 1,
            "updates": [
                {"clip_id": "leg_1", "text": "Fala revisada.", "revisao_status": "revisado", "posicao": "topo"},
                {"text": "[aplausos]", "tipo": "som", "start_s": 4.0, "duration_s": 1.5, "revisao_tag": "CONFIRMAR", "revisao_nota": "Checar som"},
            ],
        },
    )
    assert ok is True
    upd = json.loads(raw)
    assert upd["ok"] is True and upd["atualizados"] == 1 and upd["criados"] == 1

    # 4. Exportar pacote
    ok, raw = registry.TOOL_REGISTRY.validate_and_execute(
        "export_sequence_subtitles",
        {"timeline_id": 1, "formats": ["srt", "srv3", "smpte_xml", "revisao_md"], "cc": True},
    )
    assert ok is True
    exp = json.loads(raw)
    assert exp["ok"] is True and len(exp["files"]) == 4
    for f in exp["files"]:
        assert f["bytes"] > 0


def test_mcp_posicao_topo_e_base_sincroniza_pos_y(tmp_path, monkeypatch):
    """Regressão #3 (Lote 2 T4): posicao=='topo' grava posY=-42; voltar para 'centro' grava posY=42."""
    db_path = tmp_path / "mcp_posy.db"
    init_db(db_path)

    seq = {
        "version": 2,
        "fps": 24,
        "width": 1920,
        "height": 1080,
        "tracks": [{"id": "T1", "name": "Legendas", "kind": "text", "hidden": False}],
        "clips": [
            {
                "id": "leg_base",
                "type": "text",
                "textCategory": "subtitle",
                "track": "T1",
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 2.0,
                "posX": 0,
                "posY": 12,
                "y": 12,
                "effects": [{"type": "transform", "x": 0, "y": 12, "posY": 12, "scale": 1}],
                "text": "Fala arrastada.",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala", "posicao": "centro", "ancora": "baixo"},
            }
        ],
    }
    conn = sqlite3.connect(str(db_path))
    conn.execute(
        "INSERT INTO timeline (id, project_id, name, sequence_json) VALUES (1, 1, 'Doc PosY', ?)",
        (json.dumps(seq, ensure_ascii=False),),
    )
    conn.commit()
    conn.close()

    @contextmanager
    def _fake_db():
        c = sqlite3.connect(str(db_path))
        c.row_factory = sqlite3.Row
        try:
            yield c
        finally:
            c.close()

    monkeypatch.setattr(handlers, "get_db", _fake_db)

    ok, raw = registry.TOOL_REGISTRY.validate_and_execute(
        "update_sequence_subtitles",
        {
            "timeline_id": 1,
            "updates": [
                {"clip_id": "leg_base", "posicao": "topo"},
                {"text": "Nova no topo", "tipo": "fala", "posicao": "topo", "start_s": 5.0, "duration_s": 2.0},
                {"text": "Nova na base", "tipo": "fala", "posicao": "centro", "start_s": 9.0, "duration_s": 2.0},
            ],
        },
    )
    assert ok is True and json.loads(raw)["ok"] is True

    with _fake_db() as c:
        clips = json.loads(c.execute("SELECT sequence_json FROM timeline WHERE id = 1").fetchone()[0])["clips"]
    by_id = {x["id"]: x for x in clips}
    assert by_id["leg_base"]["posY"] == -42
    assert by_id["leg_base"]["y"] == -42
    assert by_id["leg_base"]["effects"][0]["y"] == -42
    assert by_id["leg_base"]["effects"][0]["posY"] == -42
    assert by_id["leg_base"]["legenda"]["ancora"] == "topo"
    nova_topo = next(x for x in clips if x["text"] == "Nova no topo")
    nova_base = next(x for x in clips if x["text"] == "Nova na base")
    assert nova_topo["posY"] == -42 and nova_topo["legenda"]["ancora"] == "topo"
    assert nova_base["posY"] == 42 and nova_base["legenda"]["ancora"] == "baixo"

    # Voltar para centro deve restaurar posY/y/transform para 42.
    ok, raw = registry.TOOL_REGISTRY.validate_and_execute(
        "update_sequence_subtitles",
        {"timeline_id": 1, "updates": [{"clip_id": "leg_base", "posicao": "centro"}]},
    )
    assert ok is True and json.loads(raw)["ok"] is True
    with _fake_db() as c:
        clips = json.loads(c.execute("SELECT sequence_json FROM timeline WHERE id = 1").fetchone()[0])["clips"]
    leg_base = next(x for x in clips if x["id"] == "leg_base")
    assert leg_base["posY"] == 42 and leg_base["y"] == 42
    assert leg_base["effects"][0]["y"] == 42 and leg_base["effects"][0]["posY"] == 42
    assert leg_base["legenda"]["ancora"] == "baixo"
