# -*- coding: utf-8 -*-
"""
Refaz o índice de busca dos documentos de produção a partir do SQLite.

Adiciona `para_idx`, `part_idx`, `char_start` e `char_end` aos payloads do Qdrant
para que o Leitor de Documentos (5J) destaque e navegue até cada trecho exato no
texto original. Não chama LLM e não altera o SQLite nem os pontos de vídeo, fala
ou foto.

O Qdrant aceita um processo só: feche o servidor antes de rodar. Pode ser
interrompido e repetido à vontade; cada documento é refeito por inteiro.

Uso:
    python -m scripts.reindexar_docs --project 2 --dry-run
    python -m scripts.reindexar_docs --project 2
    python -m scripts.reindexar_docs --project 2 --ids 3,7
"""
from __future__ import annotations

import argparse
import sys
import time

from src.db.connection import get_db


def docs_do_projeto(project_id: int, ids: list[int] | None = None) -> list:
    """Documentos de produção do projeto gravados em `production_doc`."""
    with get_db() as conn:
        linhas = conn.execute(
            "SELECT id, filename, doc_type, content "
            "FROM production_doc WHERE project_id = ? ORDER BY id",
            (project_id,),
        ).fetchall()
    return [r for r in linhas if (r["content"] or "").strip() and (ids is None or r["id"] in ids)]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--project", type=int, required=True)
    ap.add_argument("--ids", help="IDs de documento separados por vírgula; sem isso, o projeto inteiro")
    ap.add_argument("--dry-run", action="store_true", help="só lista os documentos, não abre o Qdrant")
    args = ap.parse_args(argv)

    try:
        ids = [int(x) for x in args.ids.split(",") if x.strip()] if args.ids else None
    except ValueError:
        ap.error("--ids aceita apenas números separados por vírgula")

    fila = docs_do_projeto(args.project, ids)
    print(f"{len(fila)} documentos com texto, {sum(len(r['content'] or '') for r in fila)} caracteres.")
    if args.dry_run:
        for r in fila:
            doc_type = r["doc_type"] or "other"
            print(f"  id={r['id']:<5} {doc_type:<10} {len(r['content'] or ''):>7} chars  {r['filename'][:50]}")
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
            total += busca.index_production_doc(args.project, r["id"], r["filename"], r["content"] or "")
        except Exception as e:  # noqa: BLE001 - um documento ruim não para o resto
            falhas.append(r["id"])
            print(f"  id={r['id']} falhou: {e}", file=sys.stderr)
        if n % 10 == 0 or n == len(fila):
            print(f"[{n}/{len(fila)}] {total} trechos, {time.time() - inicio:.0f}s", flush=True)

    if falhas:
        print(f"Falharam {len(falhas)} documentos: {falhas}", file=sys.stderr)
    return 1 if falhas else 0


if __name__ == "__main__":
    codigo = main()
    # Fecha o Qdrant aqui: deixado para a saída do Python, ele imprime um erro inofensivo.
    semantic = sys.modules.get("src.search.semantic")
    if semantic and semantic.SemanticSearch._instance and semantic.SemanticSearch._instance.client:
        semantic.SemanticSearch._instance.client.close()
    sys.exit(codigo)
