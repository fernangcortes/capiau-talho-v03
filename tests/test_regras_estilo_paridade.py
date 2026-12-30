"""Testes de paridade 100% entre regras_estilo.json, estilo.py, legendaAgrupamento.js e subtitles_export.py."""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path
from typing import Any, Dict, List

from src.export import subtitles_export as se
from src.legendas.estilo import (
    CAMINHO_REGRAS_PADRAO,
    aplicar_estilo_legenda,
    carregar_regras_estilo,
    carregar_regras_padrao,
)

REPO_ROOT = Path(__file__).resolve().parents[1]
JS_MODULE_URL = (REPO_ROOT / "src" / "ui" / "js" / "legendaAgrupamento.js").as_uri()

FRASES_TESTE = [
    "uma coisa de—",
    "espera....",
    "oi , tudo bem ?",
    "eu  fui",
    "ele ele disse",
    "pois né né",
    "a gente vai—",
    "teste  de , pontuação....",
    "né né",
]


def _rodar_node(codigo_esm: str) -> Any:
    proc = subprocess.run(
        ["node", "--input-type=module", "-e", codigo_esm],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    return json.loads(proc.stdout)


def _aplicar_pipeline_py(frase: str, regras: List[Dict[str, Any]], *, somente_automaticas: bool) -> str:
    partes = re.split(r"(\s+)", frase)
    est = [
        p if (not p or p.isspace()) else aplicar_estilo_legenda(
            p, regras, escopo="palavra", somente_automaticas=somente_automaticas
        )[0]
        for p in partes
    ]
    final, _ = aplicar_estilo_legenda(
        "".join(est), regras, escopo="cue", somente_automaticas=somente_automaticas
    )
    return final


def _extrair_texto_srt(srt: str) -> str:
    blocos = [b.strip() for b in srt.strip().split("\n\n") if b.strip()]
    assert len(blocos) == 1
    return "\n".join(blocos[0].splitlines()[2:])


def _extrair_texto_vtt(vtt: str) -> str:
    blocos = [b.strip() for b in vtt.strip().split("\n\n") if b.strip()]
    assert blocos[0] == "WEBVTT" and len(blocos) == 2
    return "\n".join(blocos[1].splitlines()[2:])


def _extrair_texto_ass(ass: str) -> str:
    dial = [ln for ln in ass.splitlines() if ln.startswith("Dialogue: ")]
    assert len(dial) == 1
    return dial[0].split(",", 9)[9].replace("\\N", "\n")


def test_todas_regras_json_produzem_exemplo_depois_em_python_e_js():
    regras = carregar_regras_padrao()
    assert CAMINHO_REGRAS_PADRAO.exists()
    assert len(regras) == 6

    for r in regras:
        regra_ativa = {**r, "ativo": True}
        out_py, apl = aplicar_estilo_legenda(
            r["exemplo_antes"], [regra_ativa], escopo=r["escopo"], somente_automaticas=False
        )
        assert out_py == r["exemplo_depois"], f"Python falhou em {r['id']}: {out_py!r}"
        assert len(apl) == 1 and apl[0]["id"] == r["id"] and apl[0]["nivel"] == r["nivel"]

    # Testa explicitamente "né né" com fronteira acentuada em Python e JS
    regras_asr = [{**r, "ativo": True} for r in regras if r["id"] in ("palavra_repetida_asr", "ne_duplicado")]
    for r in regras_asr:
        out_ne, _ = aplicar_estilo_legenda("né né", [r], escopo="cue", somente_automaticas=False)
        assert out_ne == "né", f"Python falhou em 'né né' com {r['id']}: {out_ne!r}"

    script = f"""
import {{ compilarRegrasEstilo, aplicarEstiloLegenda }} from {json.dumps(JS_MODULE_URL)};
const regras = {json.dumps(regras, ensure_ascii=False)};
const resultados = regras.map(r => {{
    const comp = compilarRegrasEstilo([{{ ...r, ativo: true }}]);
    return {{
        id: r.id,
        out: aplicarEstiloLegenda(r.exemplo_antes, comp, {{ escopo: r.escopo }}),
        ne: r.categoria === "asr" ? aplicarEstiloLegenda("né né", comp, {{ escopo: "cue" }}) : null,
    }};
}});
console.log(JSON.stringify(resultados));
"""
    res_js = _rodar_node(script)
    for r, item in zip(regras, res_js):
        assert item["out"] == r["exemplo_depois"], f"JS falhou em {r['id']}: {item['out']!r}"
        if r["categoria"] == "asr":
            assert item["ne"] == "né", f"JS falhou em 'né né' com {r['id']}: {item['ne']!r}"


def test_regras_estilo_legenda_js_coincide_com_automaticas_do_json():
    automaticas_json = [r for r in carregar_regras_padrao() if r.get("ativo_padrao")]
    script = f"""
import {{ REGRAS_ESTILO_LEGENDA }} from {json.dumps(JS_MODULE_URL)};
console.log(JSON.stringify(REGRAS_ESTILO_LEGENDA.map(r => ({{
    id: r.id,
    de: r.de.source,
    flags: r.de.flags,
    para: r.para,
    escopo: r.escopo,
    nivel: r.nivel,
    ativo: r.ativo,
}}))));
"""
    regras_js = _rodar_node(script)
    assert len(regras_js) == len(automaticas_json) == 4
    for rj, rjson in zip(regras_js, automaticas_json):
        assert rj["id"] == rjson["id"]
        assert rj["para"] == rjson["para"]
        assert rj["escopo"] == rjson["escopo"]
        assert rj["nivel"] == rjson["nivel"]
        assert rj["ativo"] is True
        assert sorted(rj["flags"]) == sorted(rjson["flags"])
        assert rj["de"] == rjson["de"]


def test_carregar_regras_estilo_overrides_e_extras():
    regras = carregar_regras_estilo(
        settings={
            "legendas.regras_estilo_desativadas": ["espacos_multiplos"],
            "legendas.regras_estilo_ativadas": ["palavra_repetida_asr", "ne_duplicado"],
            "legendas.regras_estilo_extras": [
                {
                    "id": "custom_ok",
                    "de": "\\bok\\b",
                    "flags": "giu",
                    "para": "OK",
                    "escopo": "cue",
                    "nivel": "automatica",
                    "ativo": True,
                }
            ],
        }
    )
    por_id = {r["id"]: r for r in regras}
    assert por_id["espacos_multiplos"]["ativo"] is False
    assert por_id["palavra_repetida_asr"]["ativo"] is True
    assert por_id["ne_duplicado"]["ativo"] is True
    assert por_id["custom_ok"]["ativo"] is True

    out, apl = aplicar_estilo_legenda("ok  pois né né", regras, escopo="cue", somente_automaticas=False)
    assert out == "OK  pois né"
    # palavra_repetida_asr vem antes de ne_duplicado e já cobre palavras acentuadas como "né né"
    assert [a["id"] for a in apl] == ["palavra_repetida_asr", "custom_ok"]

    regras_so_ne = carregar_regras_estilo(
        settings={"legendas.regras_estilo_ativadas": ["ne_duplicado"]}
    )
    out_ne, apl_ne = aplicar_estilo_legenda("pois né né", regras_so_ne, escopo="cue", somente_automaticas=False)
    assert out_ne == "pois né"
    assert [a["id"] for a in apl_ne] == ["ne_duplicado"]


def test_paridade_100_porcento_python_js_e_exportadores():
    regras_auto = carregar_regras_estilo(settings={})
    regras_todas = carregar_regras_estilo(
        settings={"legendas.regras_estilo_ativadas": ["palavra_repetida_asr", "ne_duplicado"]}
    )

    script = f"""
import {{ compilarRegrasEstilo, aplicarEstiloLegenda }} from {json.dumps(JS_MODULE_URL)};
const frases = {json.dumps(FRASES_TESTE, ensure_ascii=False)};
const autoRegras = compilarRegrasEstilo({json.dumps(regras_auto, ensure_ascii=False)});
const todasRegras = compilarRegrasEstilo({json.dumps(regras_todas, ensure_ascii=False)});

function aplicarPipeline(frase, regras) {{
    const partes = frase.split(/(\\s+)/);
    const est = partes.map(p => (!p || /^\\s+$/.test(p)) ? p : aplicarEstiloLegenda(p, regras, {{ escopo: "palavra" }}));
    return aplicarEstiloLegenda(est.join(""), regras, {{ escopo: "cue" }});
}}

console.log(JSON.stringify({{
    auto: frases.map(f => aplicarPipeline(f, autoRegras)),
    todas: frases.map(f => aplicarPipeline(f, todasRegras)),
}}));
"""
    js_out = _rodar_node(script)

    for modo, regras_py, somente_auto, js_lista in [
        ("auto", regras_auto, True, js_out["auto"]),
        ("todas", regras_todas, False, js_out["todas"]),
    ]:
        for frase, esperado_js in zip(FRASES_TESTE, js_lista):
            out_py = _aplicar_pipeline_py(frase, regras_py, somente_automaticas=somente_auto)
            assert out_py == esperado_js, f"[{modo}] Python != JS para {frase!r}: {out_py!r} != {esperado_js!r}"

            seq = {
                "fps": 24,
                "width": 1920,
                "height": 1080,
                "clips": [
                    {
                        "id": "c1",
                        "type": "text",
                        "timeline_start": 0.0,
                        "in": 0.0,
                        "out": 2.0,
                        "text": frase,
                        "legenda": {"v": 1, "modo": "classica", "tipo": "fala"},
                    }
                ],
            }
            regras_export = None if modo == "auto" else regras_py
            out_srt = _extrair_texto_srt(se.generate_srt(seq, regras_estilo=regras_export))
            out_vtt = _extrair_texto_vtt(se.generate_vtt(seq, regras_estilo=regras_export))
            out_ass = _extrair_texto_ass(se.generate_ass(seq, regras_estilo=regras_export))

            assert out_srt == esperado_js, f"[{modo}] SRT != JS para {frase!r}: {out_srt!r} != {esperado_js!r}"
            assert out_vtt == esperado_js, f"[{modo}] VTT != JS para {frase!r}: {out_vtt!r} != {esperado_js!r}"
            assert out_ass == esperado_js, f"[{modo}] ASS != JS para {frase!r}: {out_ass!r} != {esperado_js!r}"


def test_export_preserva_falante_tag_quebras_e_dinamico():
    regras_todas = carregar_regras_estilo(
        settings={"legendas.regras_estilo_ativadas": ["palavra_repetida_asr", "ne_duplicado"]}
    )
    seq = {
        "fps": 24,
        "clips": [
            {
                "id": "c_cls",
                "type": "text",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 2.0,
                "text": "oi , tudo bem ?\npois né né—",
                "legenda": {
                    "v": 1,
                    "modo": "classica",
                    "tipo": "fala",
                    "falante_tag": "[Thiago]",
                },
            },
            {
                "id": "c_din",
                "type": "text",
                "timeline_start": 3.0,
                "in": 0.0,
                "out": 2.0,
                "text": "espera....\nvai—",
                "legenda": {
                    "v": 1,
                    "modo": "dinamica",
                    "tipo": "fala",
                    "falante_tag": "[Ana]",
                    "palavras": [
                        {"t": "espera....", "i": 0.0, "f": 1.0},
                        {"t": "vai—", "i": 1.0, "f": 2.0},
                    ],
                },
            },
        ],
    }

    srt_cc = se.generate_srt(seq, incluir_cc=True, regras_estilo=regras_todas)
    assert "[Thiago] oi, tudo bem?\npois né..." in srt_cc

    vtt_cc = se.generate_vtt(seq, incluir_cc=True, por_palavra=True, regras_estilo=regras_todas)
    assert "[Ana] espera...\n<00:00:04.000>vai..." in vtt_cc

    ass_cc = se.generate_ass(seq, incluir_cc=True, regras_estilo=regras_todas)
    assert "[Ana] {\\k100}espera...\\N{\\k100}vai..." in ass_cc


def test_js_retrocompat_compilar_regex_invalida_e_agrupamento_sem_mutar_transcricao():
    regras_todas = carregar_regras_estilo(
        settings={"legendas.regras_estilo_ativadas": ["palavra_repetida_asr", "ne_duplicado"]}
    )
    script = f"""
import {{
    REGRAS_ESTILO_LEGENDA,
    aplicarEstiloLegenda,
    compilarRegrasEstilo,
    agruparClassico,
    agruparDinamico,
}} from {json.dumps(JS_MODULE_URL)};

const comp = compilarRegrasEstilo([
    {{ id: "invalida", de: "[unclosed", flags: "gu", para: "", escopo: "cue", ativo: true }},
    ...{json.dumps(regras_todas, ensure_ascii=False)},
]);

const palavrasOrig = [
    {{ texto: "pois", ini: 1.0, fim: 1.3, falante: "A", conf: 1, video_id: 1, fonte_ini: 1.0, fonte_fim: 1.3 }},
    {{ texto: "né", ini: 1.31, fim: 1.5, falante: "A", conf: 1, video_id: 1, fonte_ini: 1.31, fonte_fim: 1.5 }},
    {{ texto: "né—", ini: 1.51, fim: 1.8, falante: "A", conf: 1, video_id: 1, fonte_ini: 1.51, fonte_fim: 1.8 }},
];
const cuesCls = agruparClassico(palavrasOrig, {{ fps: 24, regras_estilo: comp }});
const cuesDin = agruparDinamico(palavrasOrig, {{ fps: 24, regras_estilo: comp }});

console.log(JSON.stringify({{
    retro1: aplicarEstiloLegenda("de—"),
    retro2: aplicarEstiloLegenda("de—", REGRAS_ESTILO_LEGENDA),
    compLen: comp.length,
    clsTexto: cuesCls[0].texto,
    dinTexto: cuesDin[0].texto,
    origIntacta: palavrasOrig.map(p => p.texto),
}}));
"""
    res = _rodar_node(script)
    assert res["retro1"] == "de..."
    assert res["retro2"] == "de..."
    assert res["compLen"] == 6
    assert res["clsTexto"] == "pois né..."
    assert res["dinTexto"] == "pois né..."
    assert res["origIntacta"] == ["pois", "né", "né—"]
