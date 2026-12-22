# -*- coding: utf-8 -*-
"""
Refaz o índice de busca das falas a partir do SQLite.

Até 22/12/2026 cada bloco de fala virava um vetor só, e o modelo lia apenas os
primeiros 128 tokens: o fim dos blocos longos ficava fora da busca. Este script
regrava as falas em pedaços que cabem no modelo e apaga os pontos antigos de cada
vídeo. Não chama ASR nem LLM, e não altera o SQLite nem os pontos de imagem, foto
e documento.

O Qdrant aceita um processo só: feche o servidor antes de rodar. Pode ser
interrompido e repetido à vontade; cada vídeo é refeito por inteiro.

Uso:
    python -m scripts.reindexar_falas --project 2 --dry-run
    python -m scripts.reindexar_falas --project 2
    python -m scripts.reindexar_falas --project 2 --ids 5,8,551
"""
from __future__ import annotations

import argparse
import sys
import time

from src.db.connection import get_db
from src.db.repositories.narrative import NarrativeRepository


def videos_com_fala(project_id: int, ids: list[int] | None = None) -> list:
    """Vídeos do projeto que têm palavras gravadas em `transcript`."""
    with get_db() as conn:
        linhas = conn.execute(
            "SELECT id, filename, video_type, "
            "(SELECT COUNT(*) FROM transcript t WHERE t.video_id = v.id) AS palavras "
            "FROM video v WHERE project_id = ? ORDER BY id",
            (project_id,),
        ).fetchall()
    return [r for r in linhas if r["palavras"] and (ids is None or r["id"] in ids)]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", type=int, required=True)
    ap.add_argument("--ids", help="IDs de vídeo separados por vírgula; sem isso, o projeto inteiro")
    ap.add_argument("--dry-run", action="store_true", help="só lista os vídeos, não abre o Qdrant")
    args = ap.parse_args(argv)

    try:
        ids = [int(x) for x in args.ids.split(",") if x.strip()] if args.ids else None
    except ValueError:
        ap.error("--ids aceita apenas números separados por vírgula")

    fila = videos_com_fala(args.project, ids)
    print(f"{len(fila)} vídeos com fala, {sum(r['palavras'] for r in fila)} palavras.")
    if args.dry_run:
        for r in fila:
            print(f"  id={r['id']:<5} {r['video_type']:<10} {r['palavras']:>6} palavras  {r['filename'][:50]}")
        print("--dry-run: nada foi alterado.")
        return 0
    if not fila:
        return 0

    from src.search.semantic import SemanticSearch  # carrega o modelo: só quando vai indexar

    busca = SemanticSearch.get_instance()
    if not busca.is_available:
        print(f"Qdrant indisponível (o servidor está aberto?): {busca.error_message}", file=sys.stderr)
        return 1

    inicio, total, falhas = time.time(), 0, []
    for n, r in enumerate(fila, 1):
        try:
            with get_db() as conn:
                palavras = NarrativeRepository.get_transcript_words(conn, r["id"])
            total += busca.index_transcript_chunks(args.project, r["id"], palavras, r["video_type"])
        except Exception as e:  # noqa: BLE001 - um vídeo ruim não para o resto
            falhas.append(r["id"])
            print(f"  id={r['id']} falhou: {e}", file=sys.stderr)
        if n % 25 == 0 or n == len(fila):
            print(f"[{n}/{len(fila)}] {total} pedaços, {time.time() - inicio:.0f}s", flush=True)

    if falhas:
        print(f"Falharam {len(falhas)} vídeos: {falhas}", file=sys.stderr)
    return 1 if falhas else 0


if __name__ == "__main__":
    codigo = main()
    # Fecha o Qdrant aqui: deixado para a saída do Python, ele imprime um erro inofensivo.
    semantic = sys.modules.get("src.search.semantic")
    if semantic and semantic.SemanticSearch._instance and semantic.SemanticSearch._instance.client:
        semantic.SemanticSearch._instance.client.close()
    sys.exit(codigo)
