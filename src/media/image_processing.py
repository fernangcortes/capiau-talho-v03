"""Utilitários de processamento de imagem para conversão e compressão de fotos.

RAW (CR2/NEF/...): toda revelação passa por `revelar_raw` (Estágio 4A,
PLANO_COR_OCIO §1.2). Antes, cada chamada usava os defaults do rawpy, que
LIGAM o auto-brilho (`no_auto_bright=False`): cada foto era esticada até
clipar 1 % dos pixels, calculado sobre ela mesma -- duas fotos da mesma cena
saíam com exposições diferentes, e a paleta/CLIP mediam o rawpy, não a luz.
Agora o padrão é a exposição real; `color.raw_auto_bright` religa.

Uma função só para a pré-visualização (proxy WebP), a foto em resolução total
(visualizador e rostos) e o render master: a tela e o arquivo revelam igual.
"""
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

RAW_EXTENSIONS = {'.arw', '.cr2', '.cr3', '.nef', '.dng', '.pef', '.raf', '.orf', '.rw2', '.raw'}

# Versão da receita de revelação: sobe quando os parâmetros fixos mudam, para
# o cache de resolução total não servir uma revelação antiga.
VERSAO_REVELACAO = 1


def e_raw(caminho: Any) -> bool:
    return Path(str(caminho)).suffix.lower() in RAW_EXTENSIONS


def parametros_raw(auto_bright: Optional[bool] = None) -> Dict[str, Any]:
    """Parâmetros do rawpy.postprocess, em forma serializável (vão para raw_params_json).

    auto_bright None = lê `color.raw_auto_bright` (padrão False).
    """
    if auto_bright is None:
        try:
            from src.services.settings_service import SettingsService
            auto_bright = bool(SettingsService.get_settings(None).get("color.raw_auto_bright"))
        except Exception:
            auto_bright = False
    return {
        "use_camera_wb": True,
        "no_auto_bright": not auto_bright,
        "output_color": "sRGB",
        "gamma": [2.222, 4.5],
        "output_bps": 8,
        "v": VERSAO_REVELACAO,
    }


def hash_parametros(params: Dict[str, Any]) -> str:
    canon = json.dumps(params, sort_keys=True, separators=(",", ":"))
    return hashlib.sha1(canon.encode("ascii")).hexdigest()[:8]


def revelar_raw(raw_path: Path, params: Optional[Dict[str, Any]] = None):
    """Revela um RAW em RGB 8 bits (numpy HxWx3) com os parâmetros dados."""
    import rawpy
    params = params or parametros_raw()
    with rawpy.imread(str(raw_path)) as raw:
        return raw.postprocess(
            use_camera_wb=params["use_camera_wb"],
            no_auto_bright=params["no_auto_bright"],
            output_color=getattr(rawpy.ColorSpace, params["output_color"]),
            gamma=tuple(params["gamma"]),
            output_bps=params["output_bps"],
        )


def decode_raw_to_jpeg(raw_path: Path, out_path: Path, quality: int = 92,
                       params: Optional[Dict[str, Any]] = None) -> bool:
    """Revela um RAW (CR2/NEF/…) em resolução total e salva como JPEG."""
    try:
        from PIL import Image
        rgb = revelar_raw(raw_path, params)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = out_path.with_name(out_path.stem + ".tmp" + out_path.suffix)
        Image.fromarray(rgb).save(str(tmp), 'JPEG', quality=quality)
        tmp.replace(out_path)
        return True
    except Exception as e:
        print(f"[ImageProc] Falha ao decodificar RAW {raw_path.name}: {e}")
        return False


def caminho_raw_revelado(photo_id: int, params: Optional[Dict[str, Any]] = None) -> Path:
    """Cache da revelação em resolução total: o nome carrega o hash dos parâmetros,
    então mudar a configuração nunca serve a revelação antiga."""
    from src.config import CONFIG
    params = params or parametros_raw()
    return CONFIG.BASE_DIR / "data" / "cache" / "raw" / f"full_photo_{int(photo_id)}_{hash_parametros(params)}.jpg"


def raw_revelado_em_cache(photo_id: int, raw_path: Path,
                          params: Optional[Dict[str, Any]] = None) -> Optional[Path]:
    """JPEG em resolução total da foto RAW (gera na primeira vez). None se falhar."""
    params = params or parametros_raw()
    destino = caminho_raw_revelado(photo_id, params)
    if destino.is_file() and destino.stat().st_size > 0:
        return destino
    if decode_raw_to_jpeg(Path(raw_path), destino, quality=95, params=params):
        return destino
    return None


def generate_photo_proxy(original_path: Path, proxy_path: Path, max_size: int = 1024,
                         params: Optional[Dict[str, Any]] = None) -> bool:
    """Gera um proxy leve WebP (1024px no maior eixo) a partir de fotos (incluindo formatos RAW)."""
    ok, _ = generate_photo_proxy_com_parametros(original_path, proxy_path, max_size, params)
    return ok


def generate_photo_proxy_com_parametros(original_path: Path, proxy_path: Path, max_size: int = 1024,
                                        params: Optional[Dict[str, Any]] = None
                                        ) -> Tuple[bool, Optional[Dict[str, Any]]]:
    """Como generate_photo_proxy, devolvendo também os parâmetros RAW usados (None se não é RAW)."""
    usados: Optional[Dict[str, Any]] = None
    try:
        from PIL import Image
        if e_raw(original_path):
            usados = params or parametros_raw()
            print(f"[ImageProc] Processando foto RAW via rawpy: {original_path.name}")
            img = Image.fromarray(revelar_raw(original_path, usados))
        else:
            print(f"[ImageProc] Processando foto normal via Pillow: {original_path.name}")
            img = Image.open(str(original_path))

        # Redimensiona mantendo a proporção (thumbnail)
        img.thumbnail((max_size, max_size), Image.Resampling.LANCZOS)

        # Converte para RGB se necessário (ex: PNG com canal alpha)
        if img.mode != 'RGB':
            img = img.convert('RGB')

        # Salva como WebP otimizado no diretório destino
        proxy_path.parent.mkdir(parents=True, exist_ok=True)
        img.save(str(proxy_path), 'WEBP', quality=85)
        print(f"  [OK] Proxy de foto gerado em: {proxy_path.name}")
        return True, usados
    except ImportError as ie:
        print(f"[ImageProc] Erro de importação: Para processar RAW, instale rawpy/pillow. Detalhe: {ie}")
        return False, None
    except Exception as e:
        print(f"[ImageProc] Falha ao processar imagem {original_path.name}: {e}")
        return False, None
