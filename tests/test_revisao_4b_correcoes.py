"""Regressão das correções da revisão do 4B (itens 1 e 5 do REVISAO_4B_CLAUDE_2026-12-18).

1. Exportar OTIO/XML com legenda não pode dar 500 (import de função inexistente).
5. ASS e VTT por palavra usam o texto EDITADO do karaokê, não `legenda.palavras[].t`.
"""
import re

import pytest

from src.api.routes import narrative
from src.export import subtitles_export as se


def _seq_karaoke(texto):
    return {
        "fps": 24,
        "clips": [
            {
                "id": "k1", "type": "text", "timeline_start": 0.0, "in": 0.0, "out": 3.0,
                "text": texto,
                "legenda": {
                    "v": 1, "modo": "dinamica", "tipo": "fala", "editada": True,
                    "palavras": [
                        {"t": "eu", "i": 0.0, "f": 1.0},
                        {"t": "sou", "i": 1.0, "f": 2.0},
                        {"t": "virginia", "i": 2.0, "f": 3.0},
                    ],
                },
            }
        ],
    }


# ---------------------------------------------------------------- item 1
@pytest.mark.parametrize("fmt", ["otio", "xml"])
@pytest.mark.parametrize("srt_cfg", [True, False, None])
def test_export_otio_xml_com_legenda_nao_da_500(tmp_path, monkeypatch, fmt, srt_cfg):
    arquivo = tmp_path / f"tl_7.{fmt}"
    arquivo.write_text("<x/>", encoding="utf-8")
    monkeypatch.setattr(narrative, "export_timeline_file", lambda *a, **k: arquivo)
    monkeypatch.setattr(narrative, "_carregar_sequencia_para_relatorio",
                        lambda tid: _seq_karaoke("eu sou Virshna"))

    from src.services import settings_service

    class _Cfg(dict):
        pass

    monkeypatch.setattr(settings_service.SettingsService, "get_settings",
                        staticmethod(lambda project_id=None: _Cfg({"legendas.srt_ao_lado": srt_cfg})))

    resp = narrative.export_timeline(7, fmt)
    assert resp.status_code == 200
    srt = tmp_path / "tl_7_legendas.srt"
    if srt_cfg is False:
        assert not srt.exists()
        assert "X-Capiau-Legendas-Srt" not in resp.headers
    else:  # True ou ausente (padrão do registro é True)
        assert srt.exists() and "Virshna" in srt.read_text(encoding="utf-8")
        assert resp.headers["X-Capiau-Legendas-Srt"] == srt.name


# ---------------------------------------------------------------- item 5
def test_palavras_efetivas_mesma_contagem_troca_texto_mantem_tempos():
    clip = _seq_karaoke("eu sou Virshna")["clips"][0]
    pal = se.palavras_karaoke_efetivas(clip)
    assert [p["t"] for p in pal] == ["eu", "sou", "Virshna"]
    assert [p["i"] for p in pal] == [0.0, 1.0, 2.0]


def test_palavras_efetivas_contagem_diferente_redistribui_na_mesma_janela():
    clip = _seq_karaoke("eu sou a Virshna")["clips"][0]
    pal = se.palavras_karaoke_efetivas(clip)
    assert [p["t"] for p in pal] == ["eu", "sou", "a", "Virshna"]
    assert pal[0]["i"] == pytest.approx(0.0)
    assert pal[-1]["f"] == pytest.approx(3.0)
    assert all(b["i"] > a["i"] for a, b in zip(pal, pal[1:]))


def test_ass_karaoke_usa_texto_editado_e_soma_k():
    ass = se.generate_ass(_seq_karaoke("eu sou a Virshna"), somente_legendas=True)
    assert "virginia" not in ass
    palavras = re.findall(r"\{\\k\d+\}(\S+)", ass)
    assert palavras == ["eu", "sou", "a", "Virshna"]
    ks = [int(m) for m in re.findall(r"\{\\k(\d+)\}", ass)]
    assert abs(sum(ks) - 300) <= 1


def test_vtt_por_palavra_usa_texto_editado():
    vtt = se.generate_vtt(_seq_karaoke("eu sou a Virshna"), por_palavra=True)
    assert "virginia" not in vtt
    assert "Virshna" in vtt
    assert vtt.count("<00:00:") == 3  # 4 palavras -> 3 marcas de tempo


# ---------------------------------------------------------------- item 6
@pytest.mark.parametrize("idioma", ["x/../../../evil", "..\\evil", "pt BR", "", "português", "p"])
def test_idioma_invalido_e_recusado(idioma):
    with pytest.raises(ValueError):
        se.exportar_formato_legenda(_seq_karaoke("a b c"), "srt", idioma=idioma)


@pytest.mark.parametrize("idioma", ["pt-BR", "en", "es", "spa", "zh-Hans"])
def test_idioma_valido_entra_no_nome(idioma):
    _, sufixo, _ = se.exportar_formato_legenda(_seq_karaoke("a b c"), "srt", idioma=idioma)
    assert sufixo == f"_{idioma}.srt"


def test_rota_legenda_com_idioma_invalido_da_400(monkeypatch):
    from fastapi import HTTPException

    monkeypatch.setattr(narrative.ProjectRepository, "get_timeline", staticmethod(lambda conn, tid: {"name": "tl"}))
    monkeypatch.setattr(narrative, "_carregar_sequencia_para_relatorio", lambda tid: _seq_karaoke("a b c"))
    with pytest.raises(HTTPException) as exc:
        narrative.export_timeline(1, "srt", idioma="x/../../evil")
    assert exc.value.status_code == 400


def test_schema_mcp_recusa_idioma_com_barra():
    from pydantic import ValidationError

    from src.tools import registry

    with pytest.raises(ValidationError):
        registry.TOOL_REGISTRY.validate_and_execute(
            "export_sequence_subtitles", {"timeline_id": 1, "idioma": "x/../../evil"})


def test_rota_export_legenda_com_banco_real(tmp_path, monkeypatch):
    """Regressão: a rota chamava ProjectRepository.get_timeline_by_id (não existe) -> 500."""
    import json
    import sqlite3
    from contextlib import contextmanager

    from src.db.schema import init_db

    db_path = tmp_path / "rota.db"
    init_db(db_path)
    c = sqlite3.connect(str(db_path))
    c.execute("INSERT INTO timeline (id, project_id, name, sequence_json) VALUES (3, 1, 'Doc', ?)",
              (json.dumps(_seq_karaoke("eu sou Virshna")),))
    c.commit()
    c.close()

    @contextmanager
    def _fake_db():
        cc = sqlite3.connect(str(db_path))
        cc.row_factory = sqlite3.Row
        try:
            yield cc
        finally:
            cc.close()

    monkeypatch.setattr(narrative, "get_db", _fake_db)
    monkeypatch.setattr(narrative, "_carregar_sequencia_para_relatorio", lambda tid: _seq_karaoke("eu sou Virshna"))
    monkeypatch.setattr(narrative.CONFIG, "EXPORTS_DIR", tmp_path / "exports")
    resp = narrative.export_timeline(3, "srt")
    assert resp.status_code == 200
    assert "Virshna" in (tmp_path / "exports" / "Doc_pt-BR.srt").read_text(encoding="utf-8")


# ---------------------------------------------------------------- item 10
@pytest.mark.parametrize("fps,esperado", [(23.976, 24), (24, 24), (25, 25), (29.97, 30), (30, 30), (59.94, 60), (None, 24)])
def test_fps_dcp_segue_a_sequencia(fps, esperado):
    assert se.fps_dcp_para_sequencia(fps) == esperado


def test_dcp_sem_fps_destino_usa_o_da_sequencia():
    seq = _seq_karaoke("a b c")
    seq["fps"] = 29.97
    _, sufixo, _ = se.exportar_formato_legenda(seq, "dcp_srt")
    assert sufixo.endswith("_DCP30.srt")
    _, sufixo24, _ = se.exportar_formato_legenda(seq, "dcp_srt", fps_destino=24)
    assert sufixo24.endswith("_DCP24.srt")


# ---------------------------------------------------------------- itens 11 e 12
def _db_mcp(tmp_path, monkeypatch):
    import json
    import sqlite3
    from contextlib import contextmanager

    from src.db.schema import init_db
    from src.tools import handlers

    db_path = tmp_path / "mcp.db"
    init_db(db_path)
    seq = {
        "fps": 24,
        "tracks": [{"id": "T1", "kind": "text"}],
        "clips": [
            {"id": "gc_1", "type": "text", "textCategory": "lower_third", "track": "T1",
             "timeline_start": 0.0, "in": 0.0, "out": 4.0, "text": "Thiago Moisés"},
            {"id": "leg_1", "type": "text", "textCategory": "subtitle", "track": "T1",
             "timeline_start": 5.0, "in": 0.0, "out": 2.0, "text": "Fala.",
             "legenda": {"v": 1, "modo": "classica", "tipo": "fala"}},
        ],
    }
    c = sqlite3.connect(str(db_path))
    c.execute("INSERT INTO timeline (id, project_id, name, sequence_json, updated_at) "
              "VALUES (1, 1, 't', ?, '2000-01-01 00:00:00')", (json.dumps(seq),))
    c.commit()
    c.close()

    @contextmanager
    def _fake_db():
        cc = sqlite3.connect(str(db_path))
        cc.row_factory = sqlite3.Row
        try:
            yield cc
        finally:
            cc.close()

    monkeypatch.setattr(handlers, "get_db", _fake_db)
    return db_path


def test_mcp_recusa_gc_cria_legenda_na_base_e_avanca_updated_at(tmp_path, monkeypatch):
    import json
    import sqlite3

    from src.tools import registry

    db_path = _db_mcp(tmp_path, monkeypatch)
    ok, raw = registry.TOOL_REGISTRY.validate_and_execute("update_sequence_subtitles", {
        "timeline_id": 1,
        "updates": [
            {"clip_id": "gc_1", "text": "Nome trocado pela IA"},
            {"clip_id": "leg_1", "text": "Fala revisada."},
            {"text": "[música]", "tipo": "som", "start_s": 8.0, "duration_s": 1.0},
        ],
    })
    assert ok is True, raw
    res = json.loads(raw)
    assert res["recusados_nao_legenda"] == ["gc_1"]
    assert res["atualizados"] == 1 and res["criados"] == 1

    c = sqlite3.connect(str(db_path))
    seq_json, updated_at = c.execute("SELECT sequence_json, updated_at FROM timeline WHERE id = 1").fetchone()
    c.close()
    clips = {x["id"]: x for x in json.loads(seq_json)["clips"]}
    assert clips["gc_1"]["text"] == "Thiago Moisés"           # GC intocado
    assert "legenda" not in clips["gc_1"]
    novo = next(x for x in clips.values() if x["id"].startswith("leg_mcp_"))
    assert novo["posY"] == 42 and novo["posX"] == 0            # base da tela, não o centro
    assert updated_at > "2000-01-01 00:00:00"


# ------------------------------------------- karaokê editado no ritmo da fala
# Palavras reais da entrevista (vídeo 6, 23,92 s a 25,97 s), relativas ao início do clipe.
_FALA_VIRGINIA = [
    {"t": "E", "i": 0.046, "f": 0.196}, {"t": "eu", "i": 0.776, "f": 0.806},
    {"t": "sou", "i": 1.006, "f": 1.096}, {"t": "a", "i": 1.096, "f": 1.276},
    {"t": "Virgínia", "i": 1.326, "f": 1.756}, {"t": "Cunha,", "i": 1.756, "f": 2.096},
]

_CASOS_ALINHAMENTO = [
    ("troca_e_apaga", _FALA_VIRGINIA, "Eu sou a Virshna Cunha,"),
    ("sem_edicao", _FALA_VIRGINIA, "E eu sou a Virgínia Cunha,"),
    ("insere_no_silencio", _FALA_VIRGINIA, "E então eu sou a Virgínia Cunha,"),
    ("insere_sem_folga", _FALA_VIRGINIA, "E eu sou a jovem Virgínia Cunha,"),
    ("insere_no_comeco", _FALA_VIRGINIA, "Oi E eu sou a Virgínia Cunha,"),
    ("apaga_no_fim", _FALA_VIRGINIA, "E eu sou a Virgínia"),
    ("reescreve_tudo", _FALA_VIRGINIA, "Meu nome é Virshna"),
    ("insere_no_fim", _FALA_VIRGINIA, "E eu sou a Virgínia Cunha, viu"),
]


def _clip_dinamico(palavras, texto, dur=2.4):
    return {"type": "text", "text": texto, "in": 0.0, "out": dur,
            "legenda": {"modo": "dinamica", "editada": True, "palavras": palavras}}


def test_karaoke_editado_mantem_o_tempo_de_cada_palavra_falada():
    """"E eu sou a Virgínia Cunha," -> "Eu sou a Virshna Cunha,": cada palavra mantida acende
    quando é dita; antes a janela era repartida por letras e "Eu" acendia 0,7 s antes da fala."""
    pal = se.palavras_karaoke_efetivas(_clip_dinamico(_FALA_VIRGINIA, "Eu sou a Virshna Cunha,"))
    assert [p["t"] for p in pal] == ["Eu", "sou", "a", "Virshna", "Cunha,"]
    assert [round(p["i"], 3) for p in pal] == [0.776, 1.006, 1.096, 1.326, 1.756]
    assert [round(p["f"], 3) for p in pal] == [0.806, 1.096, 1.276, 1.756, 2.096]


def test_karaoke_insercao_sem_folga_divide_a_vizinha_e_nunca_volta_no_tempo():
    for _nome, fala, texto in _CASOS_ALINHAMENTO:
        pal = se.palavras_karaoke_efetivas(_clip_dinamico(fala, texto))
        assert [p["t"] for p in pal] == texto.split()
        assert all(p["f"] >= p["i"] for p in pal)
        assert all(b["i"] >= a["i"] - 1e-9 for a, b in zip(pal, pal[1:])), _nome


def test_karaoke_alinhamento_igual_no_player_e_no_export():
    """Paridade: tituloRender.js (preview/render) e subtitles_export.py (ASS/VTT) dão os mesmos tempos."""
    import json
    import shutil
    import subprocess
    from pathlib import Path

    node = shutil.which("node")
    if not node:
        pytest.skip("node não encontrado")
    raiz = Path(__file__).resolve().parent.parent
    casos = [{"nome": n, "clip": _clip_dinamico(f, t)} for n, f, t in _CASOS_ALINHAMENTO]
    script = (
        "const m = await import(process.argv[1]);"
        "const casos = JSON.parse(require('fs').readFileSync(0, 'utf8'));"
        "console.log(JSON.stringify(casos.map(c => m.palavrasKaraokeEfetivas(c.clip))));"
    )
    url = (raiz / "src" / "ui" / "js" / "tituloRender.js").as_uri()
    proc = subprocess.run([node, "--input-type=commonjs", "-e",
                           f"(async()=>{{{script}}})()", url],
                          input=json.dumps(casos), capture_output=True, text=True,
                          encoding="utf-8", timeout=60)
    assert proc.returncode == 0, proc.stderr
    js = json.loads(proc.stdout)
    for caso, saida_js in zip(casos, js):
        py = se.palavras_karaoke_efetivas(caso["clip"])
        assert [p["t"] for p in py] == [p["t"] for p in saida_js], caso["nome"]
        for a, b in zip(py, saida_js):
            assert a["i"] == pytest.approx(b["i"], abs=1e-9), caso["nome"]
            assert a["f"] == pytest.approx(b["f"], abs=1e-9), caso["nome"]
