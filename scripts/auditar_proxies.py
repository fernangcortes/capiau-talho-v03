"""Audita se cada proxy tem a MESMA linha do tempo do original.

O player toca o proxy; transcrição, miniaturas, visão e o render final usam o original.
Se os dois divergem, tudo que vem da análise cai fora do lugar no player, e o que se vê
editando não é o que sai no arquivo final. Caso real (20/12/2026): o proxy do vídeo 8
(entrevista-ator-felipe.mov) tinha 124 quadros (4,14 s) a mais no começo — as legendas
automáticas do Felipe saíam 4 s adiantadas.

Sinal barato e sem o original montado: duração do proxy x `video.duration` (medida do
original na ingestão). Diferença maior que a tolerância = proxy truncado (conversão
interrompida) ou com material a mais.

Uso:
    python scripts/auditar_proxies.py                # todos
    python scripts/auditar_proxies.py --projeto 2    # só um projeto
    python scripts/auditar_proxies.py --json         # saída em JSON
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import subprocess
import sys
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(RAIZ))

from src.config import CONFIG  # noqa: E402


def duracao(arquivo: Path) -> float | None:
    r = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(arquivo)],
        capture_output=True, text=True,
    )
    try:
        return float(r.stdout.strip())
    except ValueError:
        return None


def auditar(projeto: int | None = None, tolerancia_s: float = 0.1) -> list[dict]:
    conn = sqlite3.connect(str(CONFIG.DB_PATH))
    conn.row_factory = sqlite3.Row
    sql = "SELECT id, project_id, filename, duration, fps FROM video WHERE duration > 0"
    args: tuple = ()
    if projeto is not None:
        sql += " AND project_id = ?"
        args = (projeto,)
    problemas = []
    for v in conn.execute(sql, args):
        proxy = Path(CONFIG.PROXIES_DIR) / f"proxy_vid_{v['id']}.mp4"
        if not proxy.exists():
            continue
        dp = duracao(proxy)
        if dp is None:
            problemas.append({**dict(v), "proxy_s": None, "diferenca_s": None, "tipo": "ilegivel"})
            continue
        dif = dp - float(v["duration"])
        if abs(dif) > tolerancia_s:
            fps = float(v["fps"] or 0) or None
            problemas.append({
                **dict(v),
                "proxy_s": round(dp, 3),
                "diferenca_s": round(dif, 4),
                "diferenca_quadros": round(dif * fps, 1) if fps else None,
                "tipo": "truncado" if dif < 0 else "material_a_mais",
            })
    return problemas


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--projeto", type=int)
    ap.add_argument("--tolerancia", type=float, default=0.1, help="segundos (padrão 0,1)")
    ap.add_argument("--json", action="store_true")
    a = ap.parse_args()
    probs = auditar(a.projeto, a.tolerancia)
    if a.json:
        print(json.dumps(probs, ensure_ascii=False, indent=1))
    else:
        if not probs:
            print("Todos os proxies batem com a duração do original.")
        for p in sorted(probs, key=lambda x: -abs(x["diferenca_s"] or 0)):
            print(f"vídeo {p['id']:>4} | {p['tipo']:<15} | original {p['duration']:.2f} s | "
                  f"proxy {p['proxy_s']} s | dif {p['diferenca_s']} s ({p.get('diferenca_quadros')} quadros) | {p['filename']}")
        print(f"\n{len(probs)} proxy(s) com linha do tempo diferente do original.")
    return 1 if probs else 0


if __name__ == "__main__":
    raise SystemExit(main())
