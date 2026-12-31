"""Cópia de trabalho (proxy) mais curta que o original: medir, avisar e não pedir quadro além do fim.

Vídeos reais gerados pelo ffmpeg; só a IA é falsa. Banco temporário."""
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from src.api.server import app
from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.media import MediaRepository
from src.db.schema import init_db
from src.media import proxy_cortado as pc
from src.services import pipeline as mod
from src.services.ingest import IngestService
from src.services.settings_registry import SETTINGS_REGISTRY
from src.services.settings_service import ResolvedSettings, SettingsService
from tests.auth_helpers import auth_headers

DURACAO = 12.0
CORTE = 5.0


def _video(caminho: Path, duracao: float, audio: float = 0.0) -> Path:
    cmd = ["ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", f"testsrc=s=160x90:r=10:d={duracao}"]
    if audio:
        cmd += ["-f", "lavfi", "-i", f"sine=d={audio}", "-c:a", "aac"]
    subprocess.run(cmd + ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", str(caminho)], check=True)
    return caminho


@pytest.fixture
def cena(tmp_path, monkeypatch):
    """Vídeo 1: original de 12 s fora do ar e cópia de 5 s."""
    for nome in ("PROXIES_DIR", "CACHE_DIR", "THUMBNAILS_DIR"):
        pasta = tmp_path / nome.lower()
        pasta.mkdir()
        monkeypatch.setattr(CONFIG, nome, pasta)
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "proxy.db")
    init_db(tmp_path / "proxy.db")
    _novo(1, tmp_path / "hd_desligado.mp4")
    _video(pc.caminho(1), CORTE)
    return tmp_path


def _novo(vid, original, duracao=DURACAO):
    with get_db() as conn:
        conn.execute("INSERT OR IGNORE INTO project (id, name) VALUES (1, 'teste')")
        conn.execute("INSERT INTO video (id, project_id, filename, filepath, hash, duration, video_type, category, status) "
                     "VALUES (?, 1, ?, ?, ?, ?, 'broll', 'cena', 'ingested')",
                     (vid, original.name, str(original), f"h{vid}", duracao))
        conn.commit()


def _linha(vid):
    with get_db() as conn:
        return MediaRepository.get_video(conn, vid)


@pytest.fixture
def visao(cena, monkeypatch):
    """analyze_video_vision com a IA falsa. Devolve os instantes pedidos ao ffmpeg e o número de chamadas."""
    P, pedidos = mod.PipelineService, {"instantes": [], "ia": 0, "limpou": 0}

    class Busca:
        def delete_video_broll_points(self, *a, **k): pedidos["limpou"] += 1
        def index_broll_descriptions(self, *a, **k): pass

    valores = {e["key"]: e["default"] for e in SETTINGS_REGISTRY}
    valores.update({"vision.use_segments": False, "clip.enabled": False, "vision.frame_interval": 2,
                    "object.detector_engine": "none"})
    monkeypatch.setattr(SettingsService, "get_settings", lambda project_id=None: ResolvedSettings(valores))
    monkeypatch.setattr(mod.SemanticSearch, "get_instance", staticmethod(lambda: Busca()))
    monkeypatch.setattr(mod, "process_video_frame_faces", lambda *a, **k: None)
    monkeypatch.setattr(P, "_transcrever_antes_da_triagem", staticmethod(lambda *a: None))
    monkeypatch.setattr(P, "generate_video_summary", staticmethod(lambda *a, **k: True))
    monkeypatch.setattr("src.nlp.enrichment_engine.enrich_video_frames", lambda *a, **k: None)
    monkeypatch.setattr("src.nlp.theme_engine.assign_media_to_themes", lambda *a, **k: None)

    extrair = mod.extract_frame

    def extrair_anotando(fonte, instante, saida, **k):
        if "_probe_src_" not in saida.name:
            pedidos["instantes"].append(instante)
        return extrair(fonte, instante, saida, **k)

    def ia(*a, **k):
        pedidos["ia"] += 1
        return {"descricao": "barras coloridas", "tags": []}

    monkeypatch.setattr(mod, "extract_frame", extrair_anotando)
    monkeypatch.setattr(P, "call_openrouter_vision", staticmethod(ia))
    pedidos["valores"] = valores
    return pedidos


# --- medir e avaliar -------------------------------------------------------

def test_copia_cortada_inteira_ilegivel_e_ausente(cena):
    _novo(2, cena / "b.mp4")
    _novo(3, cena / "c.mp4")
    _novo(4, cena / "d.mp4")
    _video(pc.caminho(2), DURACAO)
    pc.caminho(3).write_bytes(b"\0" * 5000)
    cortada = pc.conferir(_linha(1))
    assert cortada["estado"] == "cortada" and cortada["copia_s"] == pytest.approx(CORTE, abs=0.1)
    assert "vai até 0:05" in cortada["mensagem"] and "0:12" in cortada["mensagem"]
    assert pc.conferir(_linha(2)) is None
    assert pc.conferir(_linha(3))["estado"] == "ilegivel"
    assert pc.conferir(_linha(4)) is None, "sem cópia não é cópia cortada"


@pytest.mark.parametrize("copia, avisa", [(DURACAO, False), (DURACAO - 0.9, False), (DURACAO - 1.1, True), (DURACAO + 3, False)])
def test_tolerancia_pequena(copia, avisa):
    assert bool(pc.avaliar(DURACAO, pc.Medida(copia, copia))) is avisa


def test_imagem_que_acaba_antes_do_som_conta_como_corte_menos_em_material_de_audio(cena):
    _video(pc.caminho(1), CORTE, audio=DURACAO)
    medida = pc.medir(pc.caminho(1))
    assert medida.duracao == pytest.approx(DURACAO, abs=0.2) and medida.imagem == pytest.approx(CORTE, abs=0.2)
    assert pc.avaliar(DURACAO, medida)["copia_s"] == pytest.approx(CORTE, abs=0.2)
    assert pc.avaliar(DURACAO, medida, "audio") is None


def test_refazer_a_copia_apaga_o_aviso_e_a_medida_guardada_nao_roda_o_ffprobe_de_novo(cena, monkeypatch):
    linha = _linha(1)
    assert list(pc.conferir_varios([linha])) == [1]
    monkeypatch.setattr(pc, "_carregado_de", None)  # como numa nova abertura do programa
    with monkeypatch.context() as m:
        m.setattr(pc, "_sondar", lambda arquivo: pytest.fail("a medida já estava guardada"))
        assert list(pc.conferir_varios([linha])) == [1]
    _video(pc.caminho(1), DURACAO)
    assert pc.conferir_varios([linha]) == {}


def test_ffprobe_ausente_nao_acusa_ninguem(cena, monkeypatch):
    def sem_ffprobe(*a, **k):
        raise FileNotFoundError("ffprobe")
    monkeypatch.setattr(pc, "_sondar", sem_ffprobe)
    assert pc.conferir(_linha(1)) is None


# --- gerar -----------------------------------------------------------------

def _original_com_buraco(caminho: Path) -> Path:
    """MPEG-TS partido ao meio: o ffmpeg converte o que há e sai com código 0, como nos .MTS do acervo."""
    inteiro = _video(caminho.with_name("inteiro.ts"), DURACAO)
    dados = inteiro.read_bytes()
    caminho.write_bytes(dados[: len(dados) // 2 // 188 * 188])
    return caminho


def test_gerar_copia_de_original_com_buraco_registra_o_corte(cena, capsys):
    original = _original_com_buraco(cena / "buraco.ts")
    _novo(5, original)
    assert IngestService._gerar_proxy_com_cor(5, original, pc.caminho(5), DURACAO) is True
    assert "cópia de trabalho está cortada" in capsys.readouterr().out
    assert pc.conferir(_linha(5))["estado"] == "cortada"


def test_copia_inteira_nao_e_trocada_por_uma_cortada(cena):
    original = _original_com_buraco(cena / "buraco.ts")
    _novo(5, original)
    _video(pc.caminho(5), DURACAO)
    antes = pc.caminho(5).read_bytes()
    assert IngestService._gerar_proxy_com_cor(5, original, pc.caminho(5), DURACAO) is False
    assert pc.caminho(5).read_bytes() == antes
    assert not list(CONFIG.PROXIES_DIR.glob("*.tmp.mp4"))


# --- analisar --------------------------------------------------------------

def test_analise_nao_pede_quadro_alem_do_fim_da_copia(cena, visao):
    assert mod.PipelineService.analyze_video_vision(1, cena / "hd_desligado.mp4", DURACAO) is True
    assert visao["instantes"] == [0.0, 2.0, 4.0], "antes pedia também 6, 8 e 10 s"
    assert visao["ia"] == 3
    v = _linha(1)
    assert v["status"] == "analyzed"
    assert "Análise parcial" in v["error_message"] and "0:05 de 0:12" in v["error_message"]


def test_analise_com_planos_tambem_para_no_fim_da_copia(cena, visao):
    visao["valores"]["vision.use_segments"] = True
    assert mod.PipelineService.analyze_video_vision(1, cena / "hd_desligado.mp4", DURACAO) is True
    assert visao["instantes"] and max(visao["instantes"]) < CORTE


def test_copia_que_nao_abre_para_antes_de_apagar_a_analise_antiga(cena, visao):
    pc.caminho(1).write_bytes(b"\0" * 5000)
    assert mod.PipelineService.analyze_video_vision(1, cena / "hd_desligado.mp4", DURACAO) is False
    assert (visao["instantes"], visao["ia"], visao["limpou"]) == ([], 0, 0)
    assert "não abre" in _linha(1)["error_message"]


def test_com_o_original_a_mao_a_copia_cortada_nao_encurta_a_analise(cena, visao):
    visao["valores"]["vision.use_segments"] = True
    original = _video(cena / "hd_desligado.mp4", DURACAO)
    assert mod.PipelineService.analyze_video_vision(1, original, DURACAO) is True
    assert max(visao["instantes"]) > CORTE
    assert _linha(1)["error_message"] is None


def test_triagem_so_olha_ate_o_fim_da_copia(cena, visao, monkeypatch):
    visto = {}
    monkeypatch.setattr(mod.PipelineService, "triage_video", staticmethod(
        lambda vid, fonte, duracao, projeto, shots=None: visto.update(fonte=fonte, duracao=duracao) or {}))
    mod.PipelineService.triar_video(1)
    assert visto["fonte"] == pc.caminho(1) and visto["duracao"] == pytest.approx(CORTE, abs=0.1)


def test_fala_nao_e_transcrita_pela_metade_quando_a_visao_passa_a_copia(cena):
    with pytest.raises(mod.PipelineError, match="cortada"):
        mod.PipelineService._fonte_da_fala(1, pc.caminho(1))


# --- mostrar ---------------------------------------------------------------

def test_rota_lista_so_os_videos_com_problema(cena):
    _novo(2, cena / "b.mp4")
    _video(pc.caminho(2), DURACAO)
    r = TestClient(app, headers=auth_headers()).get("/api/project/1/proxies-cortados")
    assert r.status_code == 200
    assert list(r.json()["avisos"]) == ["1"]
    assert r.json()["avisos"]["1"]["original_s"] == DURACAO
