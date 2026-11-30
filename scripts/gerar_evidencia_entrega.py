#!/usr/bin/env python3
"""Gera pacote conciso de evidências pré-commit (MP4, prints PNG, waveform e métricas)."""
from __future__ import annotations

import argparse
import copy
import json
import math
import re
import subprocess
import sys
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
from PIL import Image, ImageDraw

RAIZ = Path(__file__).resolve().parent.parent
if str(RAIZ) not in sys.path:
    sys.path.insert(0, str(RAIZ))

from src.export.video_render import execucao, midia, modelo
from src.navegador import navegador_utilizavel
from tests.render_regressao import ajudantes, metricas, referencias


def _link_md(caminho: Path, rotulo: Optional[str] = None) -> str:
    p = Path(caminho).resolve()
    nome = rotulo or p.name
    return f"[{nome}](file:///{p.as_posix()})"


def medir_loudness_ffmpeg(caminho_midia: Path) -> Dict[str, Optional[float]]:
    """Mede LUFS integrado, LRA e True Peak (dBTP) via `ffmpeg -af ebur128=peak=true`."""
    vazio: Dict[str, Optional[float]] = {
        "lufs_i": None,
        "lra_lu": None,
        "true_peak_dbtp": None,
    }
    alvo = Path(caminho_midia)
    if not alvo.is_file():
        return vazio

    cmd = [
        "ffmpeg",
        "-hide_banner",
        "-nostdin",
        "-i",
        str(alvo),
        "-af",
        "ebur128=peak=true",
        "-f",
        "null",
        "-",
    ]
    proc = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
    if proc.returncode != 0:
        return vazio

    texto = proc.stderr or ""
    idx_sum = texto.rfind("Summary:")
    bloco = texto[idx_sum:] if idx_sum >= 0 else texto

    m_i = re.search(r"\bI:\s*([+-]?\d+(?:\.\d+)?)\s*LUFS", bloco)
    m_lra = re.search(r"\bLRA:\s*([+-]?\d+(?:\.\d+)?)\s*LU", bloco)
    m_tp = re.search(
        r"True peak:\s*[\r\n]+\s*Peak:\s*([+-]?\d+(?:\.\d+)?)\s*dBFS",
        bloco,
        flags=re.IGNORECASE,
    )
    if m_tp is None:
        m_tp = re.search(r"\bPeak:\s*([+-]?\d+(?:\.\d+)?)\s*dBFS", bloco)

    return {
        "lufs_i": round(float(m_i.group(1)), 2) if m_i else None,
        "lra_lu": round(float(m_lra.group(1)), 2) if m_lra else None,
        "true_peak_dbtp": round(float(m_tp.group(1)), 2) if m_tp else None,
    }


def renderizar_waveform_png(
    samples: np.ndarray,
    *,
    sr: int,
    destino_png: Path,
    titulo: str,
    metricas_audio: Dict[str, Any],
) -> Path:
    """Desenha PNG compacto dark-mode com waveform min/max, envelope RMS e métricas."""
    largura, altura = 840, 220
    img = Image.new("RGB", (largura, altura), (15, 17, 23))
    draw = ImageDraw.Draw(img)

    # Cabeçalho
    draw.rectangle([0, 0, largura, 44], fill=(22, 26, 36))
    draw.line([0, 44, largura, 44], fill=(48, 54, 70), width=1)

    lufs_txt = f"{metricas_audio.get('lufs_i')} LUFS" if metricas_audio.get("lufs_i") is not None else "N/D"
    tp_txt = (
        f"{metricas_audio.get('true_peak_dbtp')} dBTP"
        if metricas_audio.get("true_peak_dbtp") is not None
        else "N/D"
    )
    pk_txt = (
        f"{metricas_audio.get('pico_dbfs'):.2f} dBFS"
        if metricas_audio.get("pico_dbfs") is not None
        else "N/D"
    )
    titulo_limpo = str(titulo).replace("\u2014", "-").replace("\u2013", "-")
    draw.text((14, 7), titulo_limpo, fill=(235, 240, 248))
    draw.text(
        (14, 24),
        f"LUFS-I: {lufs_txt}   |   True Peak: {tp_txt}   |   Peak: {pk_txt}",
        fill=(148, 197, 255),
    )

    # Área do gráfico
    x0, x1 = 16, largura - 16
    y_top, y_bot = 54, altura - 14
    y_mid = (y_top + y_bot) // 2
    meia_alt = max(10, (y_bot - y_top) // 2 - 2)

    draw.rectangle([x0 - 1, y_top - 1, x1 + 1, y_bot + 1], outline=(42, 48, 62), width=1)
    draw.line([x0, y_mid, x1, y_mid], fill=(55, 63, 82), width=1)

    arr = np.asarray(samples, dtype=np.float64)
    if arr.ndim > 1:
        mono = np.mean(arr, axis=1)
    else:
        mono = arr

    n_cols = max(1, x1 - x0)
    if len(mono) > 0:
        edges = np.linspace(0, len(mono), n_cols + 1, dtype=int)
        for col in range(n_cols):
            i0, i1 = int(edges[col]), int(edges[col + 1])
            if i1 <= i0:
                i1 = min(len(mono), i0 + 1)
            fatia = mono[i0:i1]
            v_min = float(np.min(fatia))
            v_max = float(np.max(fatia))
            rms = math.sqrt(float(np.mean(fatia * fatia)))
            px = x0 + col
            py_top = int(round(y_mid - max(-1.0, min(1.0, v_max)) * meia_alt))
            py_bot = int(round(y_mid - max(-1.0, min(1.0, v_min)) * meia_alt))
            draw.line([px, py_top, px, py_bot], fill=(64, 156, 255), width=1)
            r_px = int(round(min(1.0, rms) * meia_alt))
            if r_px > 0:
                draw.line([px, y_mid - r_px, px, y_mid + r_px], fill=(125, 224, 196), width=1)

    destino_png = Path(destino_png)
    destino_png.parent.mkdir(parents=True, exist_ok=True)
    img.save(destino_png, format="PNG")
    return destino_png


def montar_folha_contato_quadros(
    quadros_por_indice: List[Tuple[int, np.ndarray]],
    destino_png: Path,
    *,
    fps: float = 24.0,
    colunas: int = 3,
) -> Path:
    """Monta grade PNG rotulada (`qXXXX (t.tts)`) com os quadros-chave da vitrine."""
    if not quadros_por_indice:
        destino_png = Path(destino_png)
        destino_png.parent.mkdir(parents=True, exist_ok=True)
        Image.new("RGB", (320, 180), (15, 17, 23)).save(destino_png, format="PNG")
        return destino_png

    cols = max(1, int(colunas))
    linhas = math.ceil(len(quadros_por_indice) / cols)
    _, primeiro = quadros_por_indice[0]
    h0, w0 = primeiro.shape[:2]
    cell_w = min(320, max(160, int(w0)))
    cell_h = max(90, int(round(cell_w * (h0 / max(1, w0)))))
    pad = 10
    header_h = 20

    total_w = cols * (cell_w + pad) + pad
    total_h = linhas * (cell_h + header_h + pad) + pad
    folha = Image.new("RGB", (total_w, total_h), (15, 17, 23))
    draw = ImageDraw.Draw(folha)

    for pos, (q_idx, rgb) in enumerate(quadros_por_indice):
        r = pos // cols
        c = pos % cols
        ox = pad + c * (cell_w + pad)
        oy = pad + r * (cell_h + header_h + pad)
        draw.rectangle([ox - 1, oy - 1, ox + cell_w, oy + header_h + cell_h], outline=(48, 54, 70))
        draw.rectangle([ox, oy, ox + cell_w - 1, oy + header_h - 1], fill=(24, 28, 38))
        tempo_s = float(q_idx) / max(1e-6, float(fps))
        draw.text((ox + 6, oy + 4), f"q{q_idx:04d} ({tempo_s:.2f}s)", fill=(226, 232, 240))
        tile = Image.fromarray(np.asarray(rgb, dtype=np.uint8), "RGB").resize(
            (cell_w, cell_h),
            Image.Resampling.BILINEAR,
        )
        folha.paste(tile, (ox, oy + header_h))

    destino_png = Path(destino_png)
    destino_png.parent.mkdir(parents=True, exist_ok=True)
    folha.save(destino_png, format="PNG")
    return destino_png


def _gerar_markdown_relatorio(
    *,
    cenario_id: str,
    titulo_entrega: str,
    tipo: str,
    titulo_html_ativo: bool,
    video_principal: Path,
    caminho_recibo: Optional[Path],
    recibo_dados: Optional[Dict[str, Any]],
    sonda: Dict[str, Any],
    quadros_png: List[Path],
    folha_contato: Path,
    audio_info: Optional[Dict[str, Any]],
    waveform_png: Optional[Path],
    comparacao_ref: Optional[Dict[str, Any]],
) -> str:
    linhas: List[str] = [
        f"# Relatório de Evidências — {titulo_entrega}",
        "",
        f"- **Cenário:** `{cenario_id}` | **Tipo:** `{tipo}`",
        f"- **Títulos HTML (`D1`):** {'Ativo' if titulo_html_ativo else 'Desativado (sem navegador ou `--sem-titulo`)'}",
        f"- **Vídeo gerado:** {_link_md(video_principal)}",
    ]
    if caminho_recibo and caminho_recibo.is_file():
        linhas.append(f"- **Video Receipt:** {_link_md(caminho_recibo)}")
    linhas.append(f"- **Folha de contato:** {_link_md(folha_contato)}")
    if waveform_png and waveform_png.is_file():
        linhas.append(f"- **Waveform de áudio:** {_link_md(waveform_png)}")

    linhas.extend(
        [
            "",
            "## Métricas de Vídeo (`ffprobe` + Receipt)",
            "",
            "| Métrica | Valor |",
            "|---|---|",
            f"| Codec / Pixel Format | `{sonda.get('codec_name')}` / `{sonda.get('pix_fmt')}` |",
            f"| Resolução | `{sonda.get('width')}x{sonda.get('height')}` |",
            f"| Quadros (`nb_read_frames`) | `{sonda.get('nb_read_frames')}` |",
            f"| Duração | `{sonda.get('duration')}` s |",
            f"| Color Space | `{sonda.get('color_space')}` |",
        ]
    )
    if recibo_dados:
        seq_sha = ((recibo_dados.get("timeline") or {}).get("sequence_sha256")) or ""
        enc = ((recibo_dados.get("execucao") or {}).get("encoder")) or ""
        linhas.append(f"| Encoder (Receipt) | `{enc}` |")
        linhas.append(f"| `sequence_sha256` | `{seq_sha}` |")

    if audio_info:
        linhas.extend(
            [
                "",
                "## Métricas de Áudio",
                "",
                "| Métrica | Valor |",
                "|---|---|",
                f"| Sample Rate / Canais | `{audio_info.get('sr')} Hz` / `{audio_info.get('canais')}` |",
                f"| Peak dBFS | `{audio_info.get('pico_dbfs')}` dBFS |",
                f"| RMS médio | `{audio_info.get('rms_medio_db')}` dBFS |",
                f"| LUFS integrado (`LUFS-I`) | `{audio_info.get('lufs_i')}` LUFS |",
                f"| Loudness Range (`LRA`) | `{audio_info.get('lra_lu')}` LU |",
                f"| True Peak (`dBTP`) | `{audio_info.get('true_peak_dbtp')}` dBTP |",
            ]
        )

    if quadros_png:
        linhas.extend(["", "## Quadros-Chave PNG", ""])
        for q in quadros_png:
            linhas.append(f"- {_link_md(q)}")

    if comparacao_ref:
        linhas.extend(
            [
                "",
                "## Comparação contra Referência Dourada",
                "",
                f"- **Status:** `{'APROVADO' if comparacao_ref.get('ok') else 'DIVERGENTE'}` (`perfil={comparacao_ref.get('perfil')}`)",
            ]
        )
        for qitem in comparacao_ref.get("quadros") or []:
            linhas.append(
                f"- Quadro `{qitem.get('quadro')}`: PSNR=`{qitem.get('psnr_db')}` dB, "
                f"max_abs=`{qitem.get('max_abs')}`, SSIM=`{qitem.get('ssim_luma')}`"
            )

    linhas.append("")
    return "\n".join(linhas)


def gerar_evidencia(
    cenario_id: str = "19_vitrine_ampla_integrada",
    *,
    pasta_saida: Optional[Path] = None,
    tipo: str = "render",
    titulo_entrega: Optional[str] = None,
    incluir_titulo: Optional[bool] = None,
    gerar_mp4: bool = True,
) -> Dict[str, Any]:
    """Executa o render do cenário de vitrine e gera pacote completo de evidências."""
    import src.media.ffmpeg as ff

    cen_orig = referencias.carregar_cenario(cenario_id)
    cid = str(cen_orig["id"])
    cen_exec = copy.deepcopy(cen_orig)

    clips = cen_exec["sequencia"].get("clips") or []
    tem_texto = any(c.get("type") == "text" for c in clips)
    if incluir_titulo is False:
        usar_titulo = False
    elif incluir_titulo is True:
        usar_titulo = True
    else:
        usar_titulo = tem_texto and navegador_utilizavel()

    titulo_html_ativo = bool(tem_texto and usar_titulo)
    if tem_texto and not usar_titulo:
        cen_exec["sequencia"]["clips"] = [c for c in clips if c.get("type") != "text"]

    pasta_out = Path(pasta_saida) if pasta_saida else (referencias.PASTA_SAIDA / "evidencias" / cid)
    pasta_out.mkdir(parents=True, exist_ok=True)

    mapa_fontes = ajudantes.resolver_caminhos_fontes(
        cen_exec,
        pasta_audio_sintetico=pasta_out / "_fontes",
    )
    seq, pedido = ajudantes.construir_seq_e_pedido(cen_exec)

    orig_hw = ff.get_hardware_settings
    ff.get_hardware_settings = lambda *_a, **_kw: ("cpu", "none")  # type: ignore[assignment]
    caminho_recibo: Optional[Path] = None
    recibo_dados: Optional[Dict[str, Any]] = None
    try:
        if gerar_mp4:
            pedido.saida = modelo.Saida(diretorio=str(pasta_out), nome_arquivo=f"{cid}.mp4")
            orig_resolver = midia.resolver_fontes

            def _resolver_local(s, p, **kw):
                return orig_resolver(
                    s,
                    p,
                    buscar_midia=lambda _t, mid: (
                        {
                            "id": int(mid),
                            "filepath": str(mapa_fontes[str(mid)]),
                            "proxy_path": str(mapa_fontes[str(mid)]),
                            "duration": 60.0,
                        }
                        if str(mid) in mapa_fontes
                        else None
                    ),
                    checar_drive=lambda _l: True,
                )

            midia.resolver_fontes = _resolver_local  # type: ignore[assignment]
            try:
                res_exec = execucao.executar_agora(seq, pedido)
            finally:
                midia.resolver_fontes = orig_resolver  # type: ignore[assignment]

            if not res_exec.get("ok"):
                raise RuntimeError(f"Falha no render real de {cid}: {res_exec.get('erro')}")
            video_principal = Path(res_exec["caminho"])
            if res_exec.get("caminho_recibo"):
                caminho_recibo = Path(res_exec["caminho_recibo"])
            recibo_dados = res_exec.get("recibo")
        else:
            res_interm = ajudantes.renderizar_cenario(
                cen_exec,
                pasta_out / "_render_interm",
                modo="intermediario",
                fontes_override=mapa_fontes,
            )
            video_principal = Path(res_interm["caminho"])
    finally:
        ff.get_hardware_settings = orig_hw  # type: ignore[assignment]

    sonda = ajudantes.sondar_video(video_principal)
    total_q = int(sonda.get("nb_read_frames") or 0)
    chave_indices = [int(i) for i in (cen_exec.get("quadros_chave") or [])]
    if not chave_indices and total_q > 0:
        chave_indices = sorted({0, total_q // 4, total_q // 2, (3 * total_q) // 4, total_q - 1})
    chave_validos = [i for i in chave_indices if 0 <= i < total_q] if total_q > 0 else chave_indices

    quadros_sel = ajudantes.extrair_quadros(video_principal, indices=chave_validos)
    quadros_png: List[Path] = []
    quadros_para_folha: List[Tuple[int, np.ndarray]] = []
    for pos, idx in enumerate(chave_validos):
        rgb = quadros_sel[pos]
        q_path = pasta_out / f"quadro_{idx:04d}.png"
        Image.fromarray(rgb, "RGB").save(q_path, format="PNG")
        quadros_png.append(q_path)
        quadros_para_folha.append((idx, rgb))

    fps_val = float(cen_exec.get("fps") or seq.fps or 24.0)
    folha_contato = montar_folha_contato_quadros(
        quadros_para_folha,
        pasta_out / "vitrine_tira_quadros.png",
        fps=fps_val,
        colunas=3,
    )

    comparacao_ref: Optional[Dict[str, Any]] = None
    if (referencias.pasta_referencia(cid) / "APROVADO.json").is_file():
        res_ref_interm = ajudantes.renderizar_cenario(
            cen_exec,
            pasta_out / "_intermediario_ref",
            modo="intermediario",
            fontes_override=mapa_fontes,
        )
        quadros_todos = ajudantes.extrair_quadros(res_ref_interm["caminho"])
        comparacao_ref = referencias.comparar_contra_referencia(
            cen_exec,
            quadros_todos,
            pasta_saida_cenario=pasta_out / "comparacao_ref",
        )

    audio_info: Optional[Dict[str, Any]] = None
    waveform_png: Optional[Path] = None
    if sonda.get("tem_audio"):
        samples = ajudantes.extrair_audio(video_principal, sr=48000, canais=2)
        rms_total = (
            math.sqrt(float(np.mean(samples.astype(np.float64) ** 2))) if len(samples) > 0 else 0.0
        )
        loud = medir_loudness_ffmpeg(video_principal)
        audio_info = {
            "sr": 48000,
            "canais": 2,
            "amostras": int(len(samples)),
            "pico_dbfs": round(metricas.pico_dbfs(samples), 3),
            "rms_medio_db": round(20.0 * math.log10(max(rms_total, 1e-12)), 3),
            **loud,
        }
        waveform_png = renderizar_waveform_png(
            samples,
            sr=48000,
            destino_png=pasta_out / "audio_waveform.png",
            titulo=f"{cid} - Waveform & Loudness",
            metricas_audio=audio_info,
        )

    titulo_final = titulo_entrega or f"{cid} ({tipo})"
    relatorio_md = _gerar_markdown_relatorio(
        cenario_id=cid,
        titulo_entrega=titulo_final,
        tipo=tipo,
        titulo_html_ativo=titulo_html_ativo,
        video_principal=video_principal,
        caminho_recibo=caminho_recibo,
        recibo_dados=recibo_dados,
        sonda=sonda,
        quadros_png=quadros_png,
        folha_contato=folha_contato,
        audio_info=audio_info,
        waveform_png=waveform_png,
        comparacao_ref=comparacao_ref,
    )
    relatorio_path = pasta_out / "relatorio_evidencias.md"
    relatorio_path.write_text(relatorio_md, encoding="utf-8")

    payload: Dict[str, Any] = {
        "ok": True,
        "cenario_id": cid,
        "tipo": tipo,
        "titulo_entrega": titulo_final,
        "titulo_html_ativo": titulo_html_ativo,
        "pasta_saida": str(pasta_out),
        "video": str(video_principal),
        "caminho_recibo": str(caminho_recibo) if caminho_recibo else None,
        "sequence_sha256": ((recibo_dados or {}).get("timeline") or {}).get("sequence_sha256"),
        "sonda": sonda,
        "quadros_png": [str(p) for p in quadros_png],
        "folha_contato": str(folha_contato),
        "audio": audio_info,
        "waveform_png": str(waveform_png) if waveform_png else None,
        "comparacao_ref": comparacao_ref,
        "relatorio_md": str(relatorio_path),
    }
    (pasta_out / "evidencia.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2, default=str),
        encoding="utf-8",
    )
    return payload


def main() -> int:
    ap = argparse.ArgumentParser(
        description="Gera pacote conciso de evidências pré-commit para o CapIAu-Talho."
    )
    ap.add_argument("--cenario", default="19_vitrine_ampla_integrada", help="ID ou caminho do cenário")
    ap.add_argument(
        "--tipo",
        choices=["render", "audio", "ui", "backend"],
        default="render",
        help="Tipo da entrega para o relatório",
    )
    ap.add_argument("--saida", default=None, help="Diretório de saída das evidências")
    ap.add_argument("--titulo-entrega", default=None, help="Título exibido no relatório Markdown")
    ap.add_argument("--sem-titulo", action="store_true", help="Remove clipes de texto HTML (D1)")
    ap.add_argument(
        "--sem-mp4",
        action="store_true",
        help="Gera apenas intermediário lossless em vez de MP4 H.264/AAC",
    )
    ap.add_argument("--json", action="store_true", help="Imprime o JSON completo de saída")
    args = ap.parse_args()

    res = gerar_evidencia(
        cenario_id=args.cenario,
        pasta_saida=Path(args.saida) if args.saida else None,
        tipo=args.tipo,
        titulo_entrega=args.titulo_entrega,
        incluir_titulo=False if args.sem_titulo else None,
        gerar_mp4=not bool(args.sem_mp4),
    )
    if args.json:
        print(json.dumps(res, ensure_ascii=False, indent=2, default=str))
    else:
        print(res["relatorio_md"])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
