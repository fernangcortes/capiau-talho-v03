"""Testes completos dos exportadores de legenda e acessibilidade (Estagio 4B E5)."""
import re
import shutil
import subprocess
import xml.etree.ElementTree as ET

from src.export import subtitles_export as se


def _seq_exemplo(fps=23.976):
    return {
        "version": 2,
        "fps": fps,
        "width": 1920,
        "height": 1080,
        "tracks": [
            {"id": "T1", "kind": "text", "hidden": False},
            {"id": "T_HID", "kind": "text", "hidden": True},
        ],
        "clips": [
            {
                "id": "gc_1",
                "type": "text",
                "textCategory": "lower_third",
                "track": "T1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 4.0,
                "text": "Thiago Moisés",
                "subtext": "Diretor",
            },
            {
                "id": "leg_off",
                "type": "text",
                "track": "T1",
                "disabled": True,
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 2.0,
                "text": "Desativada",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
            },
            {
                "id": "leg_hid",
                "type": "text",
                "track": "T_HID",
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 2.0,
                "text": "Pista oculta",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
            },
            {
                "id": "leg_1",
                "type": "text",
                "track": "T1",
                "timeline_start": 1.0,
                "in": 0.0,
                "out": 3.0,
                "text": "Olá, eu sou o diretor do filme\ne este é o nosso making of.",
                "legenda": {
                    "v": 1,
                    "modo": "classica",
                    "tipo": "fala",
                    "posicao": "topo",
                    "ancora": "topo",
                    "falante_tag": "[Thiago]",
                    "revisao": {"status": "pendente", "tag": "ESCUTAR", "nota": "Confirmar nome"},
                },
            },
            {
                "id": "leg_som",
                "type": "text",
                "track": "T1",
                "timeline_start": 4.2,
                "in": 0.0,
                "out": 1.5,
                "text": "[música de tensão]",
                "legenda": {
                    "v": 1,
                    "modo": "classica",
                    "tipo": "som",
                    "posicao": "centro",
                    "ancora": "baixo",
                    "revisao": {"status": "revisado", "tag": "CONFIRMAR", "nota": "Já visto"},
                },
            },
            {
                "id": "leg_kara",
                "type": "text",
                "track": "T1",
                "timeline_start": 10.0,
                "in": 0.0,
                "out": 2.0,
                "text": "Um dois três quatro",
                "fontFamily": "Montserrat",
                "fontSize": 72,
                "legenda": {
                    "v": 1,
                    "modo": "dinamica",
                    "tipo": "fala",
                    "posicao": "dir",
                    "ancora": "baixo",
                    "palavras": [
                        {"t": "Um", "i": 0.0, "f": 0.4},
                        {"t": "dois", "i": 0.4, "f": 0.9},
                        {"t": "três", "i": 0.9, "f": 1.4},
                        {"t": "quatro", "i": 1.4, "f": 1.9},
                    ],
                    "cores": {"ativa": "#facc15", "apagada": "#ffffffb3"},
                    "revisao": {"status": "pendente", "tag": "CONFIRMAR", "nota": "Checar onset"},
                },
            },
        ],
    }


def test_srt_filtra_legendas_e_cc_requebra():
    seq = _seq_exemplo()
    srt = se.generate_srt(seq, somente_legendas=True, incluir_cc=False)
    assert "Thiago Moisés" not in srt
    assert "Desativada" not in srt
    assert "Pista oculta" not in srt
    assert "[música de tensão]" not in srt
    assert "[Thiago]" not in srt
    assert "00:00:01,000 --> 00:00:04,000" in srt

    srt_cc = se.generate_srt(seq, somente_legendas=True, incluir_cc=True, max_cpl=42)
    assert "[Thiago]" in srt_cc
    assert "[música de tensão]" in srt_cc


def test_vtt_escapes_e_por_palavra():
    seq = {
        "fps": 24,
        "clips": [
            {
                "id": "l1", "type": "text", "timeline_start": 0.0, "in": 0.0, "out": 2.0,
                "text": "A & B < C --> D",
                "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
            },
            _seq_exemplo()["clips"][-1],
        ],
    }
    vtt = se.generate_vtt(seq, por_palavra=True)
    assert vtt.startswith("WEBVTT")
    assert "A &amp; B &lt; C --&gt; D" in vtt
    assert "<00:00:10.400>dois" in vtt


def test_ass_sem_fade_alignment_e_soma_k():
    seq = _seq_exemplo()
    ass = se.generate_ass(seq, somente_legendas=True)
    assert "\\fad(" not in ass
    assert "LegendaTopo" in ass
    assert "\\pos(" in ass  # posição dir (Libras à direita)
    ks = [int(m) for m in re.findall(r"\{\\k(\d+)\}", ass)]
    assert len(ks) == 4
    assert abs(sum(ks) - 200) <= 1  # 2.0 s == 200 cs


def test_srv3_xml_valido_com_posicoes():
    seq = _seq_exemplo()
    srv3 = se.generate_srv3(seq, somente_legendas=True, incluir_cc=True)
    root = ET.fromstring(srv3)
    assert root.tag == "timedtext"
    assert root.attrib["format"] == "3"
    wps = {el.attrib["id"]: el.attrib for el in root.findall("./head/wp")}
    assert wps["0"]["ah"] == "42"  # dir
    assert wps["1"]["ah"] == "58"  # esq
    assert wps["2"]["ah"] == "50"  # centro
    assert wps["3"]["av"] == "8" and wps["3"]["ap"] == "1"  # topo


def test_dcp_retemporizacao_quadro_a_quadro_e_xmls():
    seq = _seq_exemplo(fps=23.976)
    # Em 23.976 fps, t=10.0 s é o quadro 240 -> em 24 fps, exatamente 10.000 s (00:00:10,000 / 00:00:10:00).
    # Vamos testar 1000.0 s para ver a aceleração de 0,1% (quadro 23976 -> 999.000 s a 24 fps).
    seq_long = {
        "fps": 23.976,
        "clips": [{
            "id": "fim", "type": "text", "timeline_start": 1000.0, "in": 0.0, "out": 2.0,
            "text": "Última fala", "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
        }],
    }
    dcp_srt = se.generate_dcp_srt(seq_long, fps_origem=23.976, fps_destino=24)
    assert "00:16:39,000 --> 00:16:41,000" in dcp_srt  # 23976/24 = 999.0 s

    smpte = se.generate_smpte_xml(seq, titulo="Monstro", idioma="pt-BR", fps_origem=23.976, fps_destino=24)
    ET.fromstring(smpte)
    assert "<EditRate>24 1</EditRate>" in smpte
    assert 'FadeUpTime="00:00:00:00"' in smpte

    interop = se.generate_interop_xml(seq, titulo="Monstro", idioma="pt-BR", fps_origem=23.976, fps_destino=24)
    ET.fromstring(interop)
    assert "<Language>Portuguese</Language>" in interop


def test_revisao_md_omite_revisado():
    md = se.generate_revisao_md(_seq_exemplo(), titulo="Monstro")
    assert "Confirmar nome" in md
    assert "Checar onset" in md
    assert "Já visto" not in md

    limpa = {
        "fps": 24,
        "clips": [{
            "id": "ok", "type": "text", "timeline_start": 0, "in": 0, "out": 2, "text": "Tudo certo",
            "legenda": {"v": 1, "revisao": {"status": "revisado", "tag": "ESCUTAR", "nota": "ok"}},
        }],
    }
    assert "Nenhuma pendência" in se.generate_revisao_md(limpa, titulo="Monstro")


def test_ffmpeg_abre_srt_vtt_e_ass(tmp_path):
    if shutil.which("ffprobe") is None:
        return
    seq = _seq_exemplo()
    esperado = {"srt": "subrip", "vtt": "webvtt", "ass": "ass"}
    for ext, content in [
        ("srt", se.generate_srt(seq)),
        ("vtt", se.generate_vtt(seq)),
        ("ass", se.generate_ass(seq)),
    ]:
        p = tmp_path / f"teste.{ext}"
        p.write_text(content, encoding="utf-8")
        r = subprocess.run(
            ["ffprobe", "-v", "error", "-show_entries", "stream=codec_name", "-of", "default=noprint_wrappers=1:nokey=1", str(p)],
            capture_output=True, text=True,
        )
        assert r.returncode == 0, f"ffprobe recusou .{ext}: {r.stderr}"
        assert esperado[ext] in r.stdout.strip().lower(), f"codec inesperado para .{ext}: {r.stdout!r}"
