"""A hora da mídia vem do banco; o original só é lido quando ela ainda não foi guardada."""
import os
import shutil
from datetime import datetime
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from src.config import CONFIG
from src.db.connection import get_db
from src.db.schema import init_db
from src.services import burst_service as B
from src.services import vision_batch as V
from src.services.settings_registry import SETTINGS_REGISTRY
from src.services.settings_service import ResolvedSettings

AJUSTES = {"burst.enabled": True, "clip.enabled": True, "burst.similarity_threshold": 0.8,
           "burst.time_window_s": 30, "burst.max_group_size": 10}
EXIF_IFD, ORIGINAL, MODIFICADA = 0x8769, 36867, 306


@pytest.fixture(scope="module")
def banco_vazio(tmp_path_factory):
    """Criar o banco custa segundos; cada teste recebe uma cópia deste."""
    modelo, original = tmp_path_factory.mktemp("modelo") / "t.db", CONFIG.DB_PATH
    CONFIG.DB_PATH = modelo
    try:
        init_db()  # já cria o projeto 1
        with get_db() as conn:
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")
    finally:
        CONFIG.DB_PATH = original
    return modelo


@pytest.fixture
def banco(tmp_path, monkeypatch, banco_vazio):
    shutil.copy(banco_vazio, tmp_path / "t.db")
    monkeypatch.setattr(CONFIG, "DB_PATH", tmp_path / "t.db")
    monkeypatch.setattr(CONFIG, "PROXIES_DIR", tmp_path / "proxies")
    return tmp_path


@pytest.fixture
def iguais(monkeypatch):
    """Todas as fotos idênticas para o CLIP: só a hora pode separar os grupos."""
    from src.search import image_semantic

    class Motor:
        def embed_image_file(self, _):
            return np.ones(4)
    monkeypatch.setattr(image_semantic.ImageSearch, "get_instance", classmethod(lambda c: Motor()))
    monkeypatch.setattr(B.SettingsService, "get_settings", lambda pid=None: ResolvedSettings(dict(AJUSTES)))


def foto(pasta: Path, nome: str, quando: str = None, arquivo_em: str = None, modificada: str = None) -> Path:
    """Foto de teste. `quando` vai no EXIF; `arquivo_em` é a hora do arquivo no disco."""
    pasta.mkdir(parents=True, exist_ok=True)
    img, exif = Image.new("RGB", (8, 8)), Image.Exif()
    if quando:
        exif.get_ifd(EXIF_IFD)[ORIGINAL] = quando.replace("-", ":")
    if modificada:
        exif[MODIFICADA] = modificada.replace("-", ":")
    destino = pasta / nome
    if destino.suffix.lower() == ".cr2":
        destino.write_bytes(exif.tobytes()[6:])  # RAW: começa como TIFF, e a imagem o Pillow não entende
    else:
        img.save(destino, exif=exif)
    if arquivo_em:
        t = datetime.fromisoformat(arquivo_em).timestamp()
        os.utime(destino, (t, t))
    return destino


def cadastrar(caminhos, tabela="photo", datas=None):
    with get_db() as conn:
        for i, c in enumerate(caminhos):
            conn.execute(f"INSERT INTO {tabela} (project_id, filename, filepath, hash, status, recorded_at) "
                         "VALUES (1, ?, ?, ?, 'ingested', ?)", (Path(c).name, str(c), f"h{i}", (datas or {}).get(i)))


def datas(tabela="photo"):
    with get_db() as conn:
        return [r[0] for r in conn.execute(f"SELECT recorded_at FROM {tabela} ORDER BY id")]


def grupos():
    with get_db() as conn:
        fotos = V.fotos_para_rajada(conn, V._select_photos(conn, 1, True))
    return [[g.leader["id"], *(m["id"] for m in g.members)] for g in B.group_photo_bursts(1, fotos)]


def dois_dias(pasta):
    return [foto(pasta, "IMG_1.jpg", "2025-03-01 10:00:00"), foto(pasta, "IMG_2.cr2", "2025-03-01 10:00:05"),
            foto(pasta, "IMG_3.jpg", "2025-03-02 10:00:00"), foto(pasta, "IMG_4.cr2", "2025-03-02 10:00:05")]


# ── Grupos ──────────────────────────────────────────────────────────────────

def test_dias_diferentes_na_mesma_pasta_com_o_hd_desligado(banco, iguais):
    """O defeito: sem o HD a hora virava 0 para todas e os dois dias se juntavam."""
    cadastrar(dois_dias(banco / "hd"))
    ligado = grupos()
    shutil.move(banco / "hd", banco / "desligado")
    assert ligado == [[1, 2], [3, 4]]
    assert grupos() == ligado


def test_data_guardada_vale_sem_o_original(banco, iguais):
    cadastrar(["Z:/hd/a.jpg", "Z:/hd/b.jpg", "Z:/hd/c.jpg"],
              datas={0: "2025-03-01 10:00:00", 1: "2025-03-01 10:00:08", 2: "2025-03-02 10:00:00"})
    assert grupos() == [[1, 2], [3]]


def cos(c):
    """Vetor cuja semelhança com o de `cos(1)` é exatamente `c`."""
    return np.array([c, np.sqrt(1 - c * c), 0.0])


@pytest.fixture
def semelhanca(iguais, monkeypatch):
    """Deixa cada teste dizer o vetor de cada arquivo; quem não for citado é cos(1)."""
    from src.search import image_semantic
    vetores = {}

    class Motor:
        def embed_image_file(self, caminho):
            return vetores.get(Path(caminho).name, cos(1))
    monkeypatch.setattr(image_semantic.ImageSearch, "get_instance", classmethod(lambda c: Motor()))
    return vetores


def nomes(*lista, pasta="Z:/hd"):
    cadastrar([f"{pasta}/{n}" for n in lista])


def test_sem_data_junta_numero_vizinho_e_exige_mais_semelhanca(banco, semelhanca, capsys):
    """Com o limiar do projeto em 0,80, sem a hora para conferir, o piso sobe para 0,91."""
    nomes("IMG_1.jpg", "IMG_2.jpg", "IMG_3.jpg", "IMG_9.jpg")
    semelhanca.update({"IMG_2.jpg": cos(.92), "IMG_3.jpg": cos(.90)})
    assert grupos() == [[1, 2], [3], [4]]  # 3 pouco parecida; 4 idêntica, mas longe no número
    assert "4 de 4 fotos sem data" in capsys.readouterr().out


def test_limiar_padrao_com_data_junta_092_e_separa_090(banco, semelhanca, monkeypatch):
    """O padrão do programa é 0,91, medido em 26/12/2026: abaixo dele some gente da descrição."""
    padrao = next(s["default"] for s in SETTINGS_REGISTRY if s["key"] == "burst.similarity_threshold")
    monkeypatch.setitem(AJUSTES, "burst.similarity_threshold", padrao)
    cadastrar(["Z:/hd/IMG_1.jpg", "Z:/hd/IMG_2.jpg", "Z:/hd/IMG_3.jpg"],
              datas={i: f"2025-03-01 10:00:0{i}" for i in range(3)})
    semelhanca.update({"IMG_2.jpg": cos(.92), "IMG_3.jpg": cos(.90)})
    assert grupos() == [[1, 2], [3]]


def test_sem_data_tolera_uma_foto_apagada_no_meio(banco, semelhanca):
    nomes("IMG_1.jpg", "IMG_3.jpg", "IMG_6.jpg")
    assert grupos() == [[1, 2], [3]]


def test_contador_da_camera_que_volta_ao_comeco(banco, semelhanca):
    nomes("IMG_0001.jpg", "IMG_0002.jpg", "IMG_9998.jpg", "IMG_9999.jpg")
    assert grupos() == [[3, 4, 1, 2]]


def test_raw_e_jpg_do_mesmo_clique_ficam_juntos(banco, semelhanca):
    nomes("IMG_1.cr2", "IMG_1.jpg", "IMG_2.cr2")
    assert grupos() == [[1, 2, 3]]


def test_outra_camera_ou_outra_pasta_nao_e_vizinha(banco, semelhanca):
    cadastrar(["Z:/hd/IMG_1.jpg", "Z:/hd/IMG_2.jpg", "Z:/hd/DSC_3.jpg", "Z:/hd/DSC_4.jpg", "Z:/outra/IMG_3.jpg"])
    assert sorted(grupos()) == [[1, 2], [3, 4], [5]]


def test_nome_sem_numeracao_procura_na_pasta_com_limite_mais_alto(banco, semelhanca):
    nomes("praia.jpg", "a81f.jpg", "x7c2.jpg", "zzz.jpg")
    semelhanca.update({"a81f.jpg": cos(-.5), "x7c2.jpg": cos(.96), "zzz.jpg": cos(.94)})
    # na ordem do nome a praia vem primeiro; a zzz (0,94) passaria com número vizinho, aqui não
    assert sorted(grupos()) == [[1, 3], [2]] + [[4]]


def test_limiar_do_usuario_mais_exigente_vale_tambem_sem_data(banco, semelhanca, monkeypatch):
    monkeypatch.setitem(AJUSTES, "burst.similarity_threshold", 0.985)
    nomes("IMG_1.jpg", "IMG_2.jpg")
    semelhanca["IMG_2.jpg"] = cos(.97)
    assert grupos() == [[1], [2]]


def test_foto_sem_data_nao_entra_em_grupo_com_data(banco, semelhanca):
    cadastrar(["Z:/hd/IMG_1.jpg", "Z:/hd/IMG_2.jpg", "Z:/hd/IMG_3.jpg"],
              datas={0: "2025-03-01 10:00:00", 1: "2025-03-01 10:00:05"})
    assert grupos() == [[1, 2], [3]]


@pytest.mark.parametrize("data,aviso", [(None, True), ("2025-03-01 10:00:00", False)])
def test_descricao_diz_quando_o_grupo_foi_feito_sem_data(banco, semelhanca, monkeypatch, data, aviso):
    class Indice:
        def __getattr__(self, _):
            return lambda *a, **k: None
    monkeypatch.setattr(B.SemanticSearch, "get_instance", classmethod(lambda c: Indice()))
    cadastrar(["Z:/hd/IMG_1.jpg", "Z:/hd/IMG_2.jpg"], datas={0: data, 1: data})
    with get_db() as conn:
        conn.execute("UPDATE photo SET status = 'analyzed', description = 'Carro.' WHERE id = 1")
        g = B.group_photo_bursts(1, V.fotos_para_rajada(conn, V._select_photos(conn, 1, True)))[0]
    assert B.replicate_to_members(1, g) == 1
    with get_db() as conn:
        texto = conn.execute("SELECT description FROM photo WHERE id = 2").fetchone()[0]
    assert ("sem data" in texto) is aviso


def test_janela_zero_continua_ignorando_o_tempo(banco, iguais, monkeypatch):
    monkeypatch.setitem(AJUSTES, "burst.time_window_s", 0)
    cadastrar(["Z:/hd/a.jpg", "Z:/hd/b.jpg"])
    assert grupos() == [[1, 2]]


# ── A função única ──────────────────────────────────────────────────────────

def test_ordem_das_fontes(banco):
    from src.services.hora_midia import hora_da_midia
    p = foto(banco / "hd", "a.jpg", "2025-03-01 10:00:00", arquivo_em="2025-06-01 09:00:00", modificada="2025-05-01 08:00:00")
    sem_exif = foto(banco / "hd", "b.jpg", arquivo_em="2025-06-01 09:00:00")
    assert (lambda h: (h.texto, h.origem))(hora_da_midia("2024-01-01 07:00:00", p, "photo")) == ("2024-01-01 07:00:00", "banco")
    assert (lambda h: (h.texto, h.origem))(hora_da_midia(None, p, "photo")) == ("2025-03-01 10:00:00", "exif")
    assert (lambda h: (h.texto, h.origem))(hora_da_midia("", sem_exif, "photo")) == ("2025-06-01 09:00:00", "arquivo")
    assert hora_da_midia(None, "Z:/hd/nao_existe.jpg", "photo") is None
    assert hora_da_midia(None, None, "photo") is None


def test_exif_zerado_ou_so_o_dia_nao_vira_hora(banco):
    from src.services.hora_midia import hora_da_midia, ler_hora
    p = foto(banco / "hd", "a.jpg", "0000-00-00 00:00:00", arquivo_em="2025-06-01 09:00:00")
    assert hora_da_midia(None, p, "photo").origem == "arquivo"
    assert ler_hora("2025-03-01") is None and ler_hora("1904-01-01T00:00:00Z") is None and ler_hora("qualquer") is None


def test_video_usa_a_data_de_gravacao(banco, monkeypatch):
    from src.services import hora_midia as H
    v = banco / "a.mp4"
    v.write_bytes(b"x")
    meta = {"creation_time": "2025-03-01T13:00:00.000000Z", "codec": "h264", "duration": 3.0}
    monkeypatch.setattr(H, "get_media_metadata", lambda p: meta)
    h = H.hora_da_midia(None, v, "video")
    assert h.origem == "gravacao" and h.instante == datetime.fromisoformat("2025-03-01T13:00:00+00:00").timestamp()
    # ffprobe falhou: não sabe, em vez de guardar para sempre a hora do arquivo
    meta.update(creation_time=None, codec="unknown", duration=0.0)
    assert H.hora_da_midia(None, v, "video") is None


# ── Guardar a data uma vez ──────────────────────────────────────────────────

def test_preencher_repete_sem_apagar_nada(banco):
    from src.services.hora_midia import preencher_datas
    hd = banco / "hd"
    cadastrar([foto(hd, "a.jpg", "2025-03-01 10:00:00"), foto(hd, "b.jpg", "2025-03-01 11:00:00"),
               foto(hd, "c.jpg", arquivo_em="2025-06-01 09:00:00"), "Z:/hd/d.jpg"], datas={1: "2020-01-01 00:00:00"})
    ensaio = preencher_datas(1, gravar=False)
    assert datas() == [None, "2020-01-01 00:00:00", None, None]
    r = preencher_datas(1, gravar=True)
    assert ensaio["fotos"] == r["fotos"] == {"ja_tinham": 1, "exif": 1, "arquivo": 1, "sem_acesso": 1}
    esperado = ["2025-03-01 10:00:00", "2020-01-01 00:00:00", "2025-06-01 09:00:00", None]
    assert datas() == esperado
    assert {i["id"]: i["origem"] for i in r["itens"]} == {1: "exif", 3: "arquivo"}
    shutil.rmtree(hd)
    assert preencher_datas(1, gravar=True)["fotos"] == {"ja_tinham": 3, "sem_acesso": 1}
    assert datas() == esperado


def test_guardar_nao_passa_por_cima_de_data_escrita_no_meio_tempo(banco):
    from src.services.hora_midia import guardar_datas
    cadastrar(["Z:/a.jpg"], datas={0: "2020-01-01 00:00:00"})
    with get_db() as conn:
        assert guardar_datas(conn, "photo", [("2025-03-01 10:00:00", 1)]) == 0
    assert datas() == ["2020-01-01 00:00:00"]


# ── Importação ──────────────────────────────────────────────────────────────

def test_importar_raw_le_a_data_da_foto_e_nao_a_da_edicao(banco, monkeypatch):
    from src.services import ingest as I
    monkeypatch.setattr(I.TASK_MANAGER.executor, "submit", lambda *a, **k: None)
    p = foto(banco / "hd", "a.cr2", "2025-03-01 10:00:00", arquivo_em="2025-06-01 09:00:00", modificada="2025-05-01 08:00:00")
    I.IngestService.ingest_file(p, 1, copy_original=False)
    assert datas() == ["2025-03-01 10:00:00"]


# ── Vizinhas do rosto ───────────────────────────────────────────────────────

def test_vizinhas_do_rosto_nao_inventam_zero_segundo(banco, monkeypatch):
    from src.services.face_service import FaceService
    cadastrar(["Z:/a.jpg", "Z:/b.jpg", "Z:/c.jpg"], datas={0: "2025-03-01 10:00:00", 1: "2025-03-01 10:00:07"})
    servico = FaceService.__new__(FaceService)
    monkeypatch.setattr(servico, "get_face_detail", lambda _: {"id": 9, "project_id": 1, "photo_id": 1}, raising=False)
    r = servico.get_context_media(9)
    assert [p["delta_seconds"] for p in r["photos"]] == [0.0, 7.0, None]


def test_rostos_sem_nome_em_ordem_de_gravacao(banco):
    """A ordem segue a data guardada; quem não tem hora vai para o fim."""
    from src.api.routes.faces import list_unlabeled_faces
    cadastrar(["Z:/a.jpg", "Z:/b.jpg", "Z:/c.jpg"], datas={1: "2025-03-02 10:00:00", 2: "2025-03-01 10:00:00"})
    with get_db() as conn:
        for pid in (1, 2, 3):
            conn.execute("INSERT INTO face (project_id, photo_id, bounding_box) VALUES (1, ?, '[0,0,1,1]')", (pid,))
    r = list_unlabeled_faces(1)
    assert [(f["photo_id"], f["capture_known"]) for f in r] == [(3, True), (2, True), (1, False)]
