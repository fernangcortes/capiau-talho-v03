"""Medicao base da Frente C / Estagio 4B (Etapa E0).

Mede com dados sinteticos:
1. Tempo por foto (p50, p90) no GeradorTitulos atual (`src/navegador/`).
2. Tamanho real da linha de comando (`" ".join(cmd)`) em `montar_comando` com 70 clipes
   de legenda numa janela de 90 s (mesmo com `-/filter_complex` ativo em `comando.py`).
3. Tempo de `JSON.parse(JSON.stringify(...))` (equivalente a `TIMELINE_HISTORY._capture()`)
   em Node com 600 e 2 700 clipes de legenda (classica sem `palavras` e dinamica com `palavras`).

Uso:
    PYTHONUTF8=1 c:\\Users\\FGC\\dev\\capiau\\talho\\.venv\\Scripts\\python.exe scripts/legendas_medir.py
"""
from __future__ import annotations

import json
import statistics
import subprocess
import sys
import tempfile
import time
from pathlib import Path

RAIZ = Path(__file__).resolve().parents[1]
if str(RAIZ) not in sys.path:
    sys.path.insert(0, str(RAIZ))

from src.export.video_render import comando, modelo, titulos


def _clipe_legenda(idx: int, ini_s: float, dur_s: float, modo: str = "classica") -> dict:
    base = {
        "id": f"leg_med_{idx:04d}",
        "type": "text",
        "track": "T1",
        "textCategory": "subtitle",
        "presetId": "subtitle_documentario",
        "text": f"Linha de legenda numero {idx}\npara medicao de desempenho.",
        "timeline_start": ini_s,
        "in": 0.0,
        "out": dur_s,
        "fontFamily": "Inter",
        "fontSize": 44,
        "fontWeight": "600",
        "fontStyle": "normal",
        "color": "#ffffff",
        "backgroundColor": "transparent",
        "alignment": "center",
        "posX": 0,
        "posY": 42,
        "scale": 1.0,
        "rotation": 0,
        "opacity": 1.0,
        "tracking": 0,
        "legenda": {
            "v": 1,
            "modo": modo,
            "tipo": "fala",
            "ancora": "baixo",
            "posicao": "centro",
            "idioma": "pt-BR",
            "chave": f"1:{int(ini_s * 1000)}:{int((ini_s + dur_s) * 1000)}",
            "editada": False,
            "regras": {"cpl": 42, "linhas": 2, "cps": 17},
        },
    }
    if modo == "dinamica":
        base["legenda"]["palavras"] = [
            {"t": p, "i": round(k * 0.28, 3), "f": round((k + 1) * 0.28, 3)}
            for k, p in enumerate(["Linha", "de", "legenda", "ativa"])
        ]
        base["legenda"]["cores"] = {"ativa": "#facc15", "apagada": "#ffffffb3"}
    return base


def medir_fotos(n_clipes: int = 12) -> dict:
    if not titulos.playwright_instalado():
        return {"disponivel": False, "motivo": "playwright ou navegador indisponivel"}
    tempos_ms: list[float] = []
    with tempfile.TemporaryDirectory(prefix="capiau_leg_e0_") as tmp:
        pasta = Path(tmp)
        with titulos.GeradorTitulos(pasta) as g:
            # Aquecimento do navegador (fora da estatistica)
            g.grupos(_clipe_legenda(0, 0.0, 1.0), 1920, 1080, 24.0, 0, 24)
            for i in range(1, n_clipes + 1):
                c = _clipe_legenda(i, i * 1.2, 1.0)
                t0 = time.perf_counter()
                g.grupos(c, 1920, 1080, 24.0, 0, 24)
                tempos_ms.append((time.perf_counter() - t0) * 1000.0)
    tempos_sorted = sorted(tempos_ms)
    p50 = statistics.median(tempos_sorted)
    p90 = tempos_sorted[min(len(tempos_sorted) - 1, int(0.9 * len(tempos_sorted)))]
    return {
        "disponivel": True,
        "amostras": len(tempos_ms),
        "p50_ms": round(p50, 1),
        "p90_ms": round(p90, 1),
        "min_ms": round(tempos_sorted[0], 1),
        "max_ms": round(tempos_sorted[-1], 1),
    }


def medir_comando_70_legendas() -> dict:
    with tempfile.TemporaryDirectory(prefix="capiau_leg_cmd_") as tmp:
        pasta = Path(tmp)
        png_falso = pasta / "dummy.png"
        png_falso.write_bytes(b"\x89PNG\r\n\x1a\n")
        clipes_txt = [_clipe_legenda(i, i * 1.25, 1.1) for i in range(70)]
        clipes = [
            {
                "id": "v1",
                "type": "video",
                "video_id": 1,
                "track": "V1",
                "timeline_start": 0.0,
                "in": 0.0,
                "out": 90.0,
            }
        ] + clipes_txt
        seq = modelo.normalizar({
            "version": 2,
            "fps": 24,
            "width": 1920,
            "height": 1080,
            "tracks": [
                {"id": "T1", "kind": "text", "order": 0},
                {"id": "V1", "kind": "video", "order": 1},
            ],
            "clips": clipes,
        })
        pedido = modelo.Pedido(
            timeline_id=1,
            kind="master",
            preset="master_1080",
            escopo=modelo.Escopo(),
        )

        from types import SimpleNamespace
        fake_vid = pasta / "fake_vid.mp4"
        fake_vid.write_bytes(b"")

        class _RelFake:
            fontes = {
                "v1": SimpleNamespace(
                    caminho=str(fake_vid),
                    wav_tratado=None,
                    e_proxy=False,
                    cor_origem=None,
                    espaco_cor=None,
                )
            }
            avisos_cor = []
            avisos = []

        def _titulos_fake(seq_arg, escopo_arg, ini_s, fim_s):
            entradas = []
            camadas = []
            for idx, c in enumerate(clipes_txt):
                ff = pasta / f"leg_{idx:03d}.ffconcat"
                ff.write_text(f"ffconcat version 1.0\nfile '{png_falso.as_posix()}'\nduration 1.100000\nfile '{png_falso.as_posix()}'\n", encoding="utf-8")
                entradas.append({
                    "tipo": "titulo",
                    "caminho": str(ff),
                    "ss": 0.0,
                    "t": 1.1,
                    "clipe_id": c["id"],
                    "pista_id": "T1",
                })
                camadas.append((idx, c["timeline_start"], 1.1, None))
            return {"entradas": entradas, "camadas": camadas, "avisos": []}

        destino = pasta / "out.mp4"
        res = comando.montar_comando(
            seq,
            pedido,
            destino,
            rel_midia=_RelFake(),
            inicio_s=0.0,
            fim_s=90.0,
            titulos=_titulos_fake,
        )
        cmd = res["cmd"]
        cmd_str = " ".join(cmd)
        fc_path = destino.with_name(destino.name + ".filter_complex.txt")
        fc_len = len(fc_path.read_text(encoding="utf-8")) if fc_path.exists() else 0
        return {
            "n_legendas": len(clipes_txt),
            "cmd_chars": len(cmd_str),
            "cmd_args": len(cmd),
            "usou_filter_complex_arquivo": fc_path.exists(),
            "filter_complex_chars": fc_len,
            "avisos": res.get("avisos", []),
        }


def medir_undo_node() -> dict:
    js = r"""
const makeClip = (i, modo) => {
  const c = {
    id: `leg_${i}`, type: "text", track: "T1", textCategory: "subtitle",
    presetId: "subtitle_documentario", text: `Linha de exemplo ${i}\nsegunda linha`,
    timeline_start: i * 2.5, timelineStartFrame: i * 60, in: 0, out: 2.2, inFrame: 0, outFrame: 53,
    fontFamily: "Inter", fontSize: 44, fontWeight: "600", color: "#fff",
    backgroundColor: "transparent", posX: 0, posY: 42, scale: 1, rotation: 0, opacity: 1,
    legenda: {
      v: 1, modo, tipo: "fala", ancora: "baixo", posicao: "centro", idioma: "pt-BR",
      fonte: { video_id: 551, ini_s: i * 2.5, fim_s: i * 2.5 + 2.2, falante: "Falante A", min_conf: 0.92 },
      chave: `551:${i * 2500}:${i * 2500 + 2200}`, editada: false,
      regras: { cpl: 42, linhas: 2, cps: 17, dur_min: 0.833, dur_max: 7.0, gap_quadros: 2 }
    }
  };
  if (modo === "dinamica") {
    c.legenda.palavras = [
      { t: "Linha", i: 0, f: 0.3 }, { t: "de", i: 0.3, f: 0.45 },
      { t: "exemplo", i: 0.45, f: 0.9 }, { t: String(i), i: 0.9, f: 1.2 }
    ];
    c.legenda.cores = { ativa: "#facc15", apagada: "#ffffffb3" };
  }
  return c;
};
const bench = (n, modo) => {
  const state = { cuts: Array.from({ length: n }, (_, i) => makeClip(i, modo)), tracks: [], transitions: [], markers: [] };
  const t0 = performance.now();
  let bytes = 0;
  for (let k = 0; k < 5; k++) {
    const s = JSON.stringify(state);
    bytes = s.length;
    JSON.parse(s);
  }
  const dt = (performance.now() - t0) / 5;
  return { n, modo, ms: Number(dt.toFixed(2)), kb: Number((bytes / 1024).toFixed(1)) };
};
console.log(JSON.stringify([
  bench(600, "classica"),
  bench(2700, "classica"),
  bench(600, "dinamica"),
  bench(2700, "dinamica"),
]));
"""
    proc = subprocess.run(["node", "-e", js], capture_output=True, text=True, check=True)
    return {"resultados": json.loads(proc.stdout.strip())}


def main() -> None:
    print("=== E0: Medição base — Estágio 4B (Legendas Profissionais) ===")
    undo = medir_undo_node()
    print("Undo _capture() (Node):", json.dumps(undo, ensure_ascii=False))
    cmd = medir_comando_70_legendas()
    print("Comando 70 legendas/90s:", json.dumps(cmd, ensure_ascii=False))
    fotos = medir_fotos(12)
    print("Fotos GeradorTitulos:", json.dumps(fotos, ensure_ascii=False))
    precisa_e7 = (
        cmd["cmd_chars"] > 24000
        or (fotos.get("disponivel") and fotos.get("p50_ms", 0) > 150.0)
    )
    print(f"Decisão E7 (camada contínua): {'ATIVAR E7' if precisa_e7 else 'NAO NECESSARIA (dentro da meta)'}")


if __name__ == "__main__":
    main()
