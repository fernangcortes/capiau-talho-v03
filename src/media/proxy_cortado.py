"""Cópia de trabalho (proxy) mais curta que o original.

O FFmpeg pode sair com código 0 mesmo quando a leitura do original para no meio (download com
buraco, HD desligado durante a conversão). A cópia fica cortada: o player congela a imagem e a
visão pede quadros que não existem. Aqui fica a única conta que decide isso; quem gera, analisa,
transcreve ou mostra pergunta a este módulo. O aviso é medido no arquivo e nunca gravado no
banco: refazer a cópia faz o aviso sumir sozinho.
"""
import json
import os
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any, Dict, Iterable, NamedTuple, Optional, Tuple

from src.config import CONFIG
from src.media.natureza import NATUREZA_AUDIO

# Medido em 31/12/2026 nos 545 proxies do Making of Monstro: os inteiros diferem do original em
# no máximo 0,15 s; o menos cortado perde 7,6 s.
TOLERANCIA_S = 1.0


class Medida(NamedTuple):
    duracao: float  # do arquivo (a trilha mais longa); 0 = não abre
    imagem: float   # até onde há imagem; igual a `duracao` quando a trilha não informa


_medidas: Dict[str, Tuple[int, int, Medida]] = {}
_trava = threading.Lock()
_carregado_de: Optional[Path] = None


def caminho(video_id: int) -> Path:
    return CONFIG.PROXIES_DIR / f"proxy_vid_{video_id}.mp4"


def _sondar(arquivo: Path) -> Medida:
    cmd = ["ffprobe", "-v", "error", "-show_entries", "format=duration:stream=codec_type,duration",
           "-of", "json", str(arquivo)]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=60,
                       creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    try:
        dados = json.loads(r.stdout or "{}")
        duracao = float(dados.get("format", {}).get("duration") or 0.0)
        imagem = next((float(s.get("duration") or 0.0) for s in dados.get("streams", [])
                       if s.get("codec_type") == "video"), 0.0)
    except ValueError:
        return Medida(0.0, 0.0)
    return Medida(duracao, min(imagem, duracao) if imagem > 0 else duracao)


def _arquivo_de_medidas() -> Path:
    return CONFIG.CACHE_DIR / "proxy_duracoes.json"


def _carregar() -> None:
    """Medidas guardadas em disco: sem isto, cada abertura do programa rodaria o ffprobe em todo o acervo."""
    global _carregado_de
    arquivo = _arquivo_de_medidas()
    with _trava:
        if _carregado_de == arquivo:
            return
        _medidas.clear()
        _carregado_de = arquivo
        try:
            for nome, (mtime, tamanho, duracao, imagem) in json.loads(arquivo.read_text(encoding="utf-8")).items():
                _medidas[nome] = (mtime, tamanho, Medida(duracao, imagem))
        except (OSError, ValueError, TypeError, AttributeError):
            pass


def _guardar() -> None:
    arquivo = _arquivo_de_medidas()
    with _trava:
        dados = {n: [m, t, *medida] for n, (m, t, medida) in _medidas.items()
                 if not n.endswith(".tmp.mp4")}
        try:
            arquivo.parent.mkdir(parents=True, exist_ok=True)
            tmp = arquivo.with_suffix(f".{os.getpid()}.tmp")
            tmp.write_text(json.dumps(dados), encoding="utf-8")
            os.replace(tmp, arquivo)
        except OSError as e:
            print(f"[Proxy] Medidas não guardadas em disco: {e}")


def medir(proxy: Path) -> Optional[Medida]:
    """Duração da cópia; None se ela não existe ou se não deu para medir agora.
    Só mede de novo quando o arquivo muda."""
    try:
        st = proxy.stat()
    except OSError:
        return None
    _carregar()
    chave = str(proxy)
    guardada = _medidas.get(chave)
    if guardada and guardada[:2] == (st.st_mtime_ns, st.st_size):
        return guardada[2]
    try:
        medida = _sondar(proxy)
    except (OSError, subprocess.SubprocessError) as e:
        # Sem ffprobe ou arquivo preso: não saber não é o mesmo que estar cortada
        print(f"[Proxy] Não foi possível medir {proxy.name}: {e}")
        return None
    with _trava:
        _medidas[chave] = (st.st_mtime_ns, st.st_size, medida)
    return medida


def avaliar(original_s: float, medida: Optional[Medida], natureza: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """None = cópia inteira (ou nada a comparar). Senão {'estado', 'copia_s', 'original_s', 'mensagem'}."""
    if medida is None:
        return None
    original_s = float(original_s or 0.0)
    if medida.duracao <= 0:
        return {"estado": "ilegivel", "copia_s": 0.0, "original_s": round(original_s, 2),
                "mensagem": "A cópia de trabalho não abre: o arquivo está incompleto."}
    fim = medida.duracao if natureza == NATUREZA_AUDIO else medida.imagem
    if original_s <= 0 or fim >= original_s - TOLERANCIA_S:
        return None
    return {"estado": "cortada", "copia_s": round(fim, 2), "original_s": round(original_s, 2),
            "mensagem": f"A cópia de trabalho está cortada: vai até {relogio(fim)}, "
                        f"e o original tem {relogio(original_s)}."}


def conferir(video: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    """Aviso da cópia local deste vídeo (linha da tabela `video`)."""
    return avaliar(video.get("duration") or 0.0, medir(caminho(video["id"])), video.get("natureza"))


def conferir_varios(videos: Iterable[Dict[str, Any]]) -> Dict[int, Dict[str, Any]]:
    """{video_id: aviso} só dos vídeos com problema. A primeira vez mede o acervo; as seguintes são imediatas."""
    videos = list(videos)
    _carregar()
    antes = dict(_medidas)
    with ThreadPoolExecutor(max_workers=3) as ex:
        avisos = list(ex.map(conferir, videos))
    if _medidas != antes:
        _guardar()
    return {v["id"]: a for v, a in zip(videos, avisos) if a}


def relogio(segundos: float) -> str:
    s = int(segundos)
    h, m, s = s // 3600, s % 3600 // 60, s % 60
    return f"{h}:{m:02d}:{s:02d}" if h else f"{m}:{s:02d}"
