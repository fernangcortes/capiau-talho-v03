"""Schema de Banco de Dados SQLite para o CapIAu-Talho Making Of MVP."""
import re
import sqlite3
from datetime import datetime
from pathlib import Path
from src.config import CONFIG
from src.db.backup import create_consistent_sqlite_backup

SCHEMA_VERSION = 4


def get_schema_version(conn: sqlite3.Connection) -> int:
    """Retorna a versão atual do schema SQLite via PRAGMA user_version."""
    row = conn.execute("PRAGMA user_version").fetchone()
    return int(row[0]) if row else 0


def set_schema_version(conn: sqlite3.Connection, version: int) -> None:
    """Define a versão do schema SQLite via PRAGMA user_version."""
    conn.execute(f"PRAGMA user_version = {int(version)}")

SCHEMA_SQL = """
-- Projetos (Making Of de Documentario)
CREATE TABLE IF NOT EXISTS project (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    drive_link TEXT,
    objetivo TEXT, -- o que o projeto produz (ex.: 'making of do longa MONSTRO'); contexto da triagem
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Pastas Virtuais / Bins do Projeto (desacopladas do disco)
CREATE TABLE IF NOT EXISTS media_bin (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    path TEXT NOT NULL,
    parent_path TEXT NOT NULL DEFAULT 'root',
    color TEXT DEFAULT '#8b5cf6',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(project_id, path)
);

-- Videos (Entrevistas e B-rolls de bastidores)
CREATE TABLE IF NOT EXISTS video (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    filepath TEXT NOT NULL,
    hash TEXT NOT NULL,
    video_type TEXT CHECK(video_type IN ('interview', 'broll', 'unknown')) DEFAULT 'unknown',
    virtual_folder TEXT DEFAULT 'root',
    recorded_at TIMESTAMP,
    
    -- Metadados tecnicos (FFprobe)
    duration REAL,
    fps REAL,
    resolution TEXT,
    codec TEXT,
    bitrate INTEGER,
    
    -- Metadados editoriais / de IA
    title TEXT,       -- titulo curto (3-6 palavras) gerado pela IA
    category TEXT,    -- categoria de triagem (Eixo A: obra, processo, depoimento, ...)
    category_confidence REAL,
    description TEXT,
    summary TEXT,
    tags TEXT, -- JSON array de tags gerais
    esforco_analisado TEXT,       -- perfil de esforço da última análise de visão (completo|reduzido|triagem)
    categorias_secundarias TEXT,  -- JSON: outras categorias com trecho relevante; não vazio = vídeo misto
    fora_do_projeto INTEGER DEFAULT 0, -- eixo 2 da triagem: material sem relação com o projeto
    categoria_resumo TEXT,        -- categoria que o resumo final (com imagem) julgou, sem ver a da triagem
    analise_desatualizada TEXT,   -- motivo quando a categoria mudou e pede mais esforço; NULL = em dia
    natureza TEXT DEFAULT 'video', -- 'video' | 'audio' (sem imagem ou imagem parada): áudio não passa pela visão
    triagem_detalhe TEXT,         -- JSON da última triagem por visão: distribuicao, margem, justificativa, modelo
    fala_resultado TEXT,          -- última tentativa de transcrição: com_fala | sem_fala | sem_audio | falhou; NULL = não se sabe
    fala_motivo TEXT,             -- por que não há fala, ou o erro da tentativa
    fala_em TIMESTAMP,            -- quando (UTC)

    -- Status no pipeline
    status TEXT CHECK(status IN ('pending', 'ingested', 'transcribing', 'transcribed', 'analyzing', 'analyzed', 'error')) DEFAULT 'pending',
    error_message TEXT,
    
    -- Modo Galeria Clean & Momentos Cruciais
    crucial_moments TEXT,          -- JSON array de timestamps float [12.5, 45.0]
    hover_loop_duration REAL,      -- Duracao customizada de hover play unitario em segundos (NULL = usa global)
    rotation INTEGER DEFAULT 0,    -- Rotacao em graus (0, 90, 180, 270)
    thumbnail_time REAL DEFAULT NULL, -- Timestamp da miniatura principal escolhida

    -- Transformação técnica de cor por mídia (Frente G / Estágio 4A G2b)
    input_transform TEXT,          -- JSON: {"tipo":"lut","lut_id":"...","interp":"tetrahedral"} | {"tipo":"hdr_sdr","tonemap":"hable"} | NULL
    proxy_transform_hash TEXT,     -- hash do que está assado no proxy (NULL = nada)

    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(project_id, hash)
);

-- Fotos de Set (Bastidores)
CREATE TABLE IF NOT EXISTS photo (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    filepath TEXT NOT NULL,
    hash TEXT NOT NULL,
    virtual_folder TEXT DEFAULT 'root',
    recorded_at TIMESTAMP,
    title TEXT,       -- titulo curto (3-6 palavras) gerado pela IA
    category TEXT,    -- categoria de triagem (Eixo A)
    category_confidence REAL,
    description TEXT,
    tags TEXT, -- JSON array de tags visuais
    burst_group_id INTEGER, -- id da foto lider da rajada (a unica analisada por API); NULL = foto isolada
    status TEXT CHECK(status IN ('pending', 'ingested', 'analyzed', 'error')) DEFAULT 'pending',
    rotation INTEGER DEFAULT 0,    -- Rotacao em graus (0, 90, 180, 270)
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(project_id, hash)
);

-- Documentos de Contexto de Producao (Roteiros, Pautas, Fountain, FDX, etc.)
CREATE TABLE IF NOT EXISTS production_doc (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    filename TEXT NOT NULL,
    filepath TEXT,
    content TEXT NOT NULL,
    doc_type TEXT CHECK(doc_type IN ('script', 'outline', 'notes', 'credits', 'other')) DEFAULT 'other',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Rostos Detectados (Face Detection) - ENTIDADE FISICA, independente do modelo
-- Cada rosto eh uma deteccao fisica em um frame/foto
CREATE TABLE IF NOT EXISTS face (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    cluster_id INTEGER, -- ID do grupo similar (DBSCAN), NULL se ruido ou nao clusterizado
    name TEXT, -- Nome da pessoa (cache de exibicao), NULL se nao rotulado
    bounding_box TEXT, -- JSON com coordenadas [x, y, w, h] relativas
    photo_id INTEGER REFERENCES photo(id) ON DELETE CASCADE,
    video_id INTEGER REFERENCES video(id) ON DELETE CASCADE,
    timestamp REAL, -- Timestamp do frame para videos, NULL para fotos
    
    -- Quality metrics (pre-computados na deteccao)
    quality_score REAL, -- score de qualidade da imagem (0-1)
    blur_score REAL, -- variancia do Laplaciano
    face_size_px INTEGER, -- tamanho do rosto em pixels
    
    -- Crop do rosto (path para arquivo recortado)
    crop_path TEXT,
    embedding BLOB,
    
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Reconhecimentos Faciais (Face Recognitions) - EVENTOS VERSIONADOS
-- Cada face pode ter MULTIPLOS reconhecimentos (um por tier/modelo)
-- Essa tabela evita conflitos entre diferentes APIs e modelos
CREATE TABLE IF NOT EXISTS face_recognition (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    face_id INTEGER NOT NULL REFERENCES face(id) ON DELETE CASCADE,
    
    -- QUAL TIER/MODEL/API FOI USADO
    tier INTEGER CHECK(tier BETWEEN 0 AND 4),
    model TEXT, -- 'yunet_sface', 'azure_face', 'aws_rekognition', 'insightface_buffalo_l', 'manual'
    model_version TEXT, -- 'v1.0', '2025-01', etc.
    
    -- RESULTADO
    person_id INTEGER REFERENCES person(id), -- NULL se nao identificado
    embedding TEXT, -- JSON array do vetor de embedding (dimensao varia por modelo)
    similarity REAL, -- score de match (0-1)
    confidence REAL, -- confianca do modelo (0-1)
    
    -- METADADOS DO RECONHECIMENTO
    status TEXT CHECK(status IN ('auto', 'reviewed', 'confirmed', 'rejected', 'superseded')) DEFAULT 'auto',
    recognized_by TEXT, -- user_id ou NULL (sistema)
    recognized_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    -- RAW RESPONSE (para debug/audit)
    raw_response TEXT, -- JSON string
    
    -- Custo (para tracking de gastos com APIs pagas)
    cost_usd REAL DEFAULT 0.0,
    processing_time_ms INTEGER -- tempo de processamento em milissegundos
);

-- Pessoas Identificadas (entidade consolidada)
CREATE TABLE IF NOT EXISTS person (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name TEXT,
    aliases TEXT, -- JSON array de apelidos
    bio TEXT,
    profile_image_path TEXT,
    metadata TEXT, -- JSON com dados diversos
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Transcricao Palavra-a-Palavra (diarizada e indexada)
CREATE TABLE IF NOT EXISTS transcript (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    word TEXT NOT NULL,
    start_time REAL NOT NULL, -- em segundos
    end_time REAL NOT NULL,   -- em segundos
    speaker_id TEXT NOT NULL, -- ID do falante diarizado (ex: "Speaker A")
    confidence REAL DEFAULT 1.0,
    search_text TEXT -- normalizada para buscas rapidas
);

-- Temas e Topicos narrativos extraidos por clustering
CREATE TABLE IF NOT EXISTS theme (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(project_id, title)
);

-- Tabela de ligacao Muitos-para-Muitos: Segmento de transcricao <-> Tema
CREATE TABLE IF NOT EXISTS transcript_theme (
    transcript_id INTEGER NOT NULL REFERENCES transcript(id) ON DELETE CASCADE,
    theme_id INTEGER NOT NULL REFERENCES theme(id) ON DELETE CASCADE,
    relevance REAL DEFAULT 1.0,
    PRIMARY KEY (transcript_id, theme_id)
);

-- Linha de Tempo / Timeline (Pre-edicoes / Rascunhos de corte / Abas e Clones IA)
CREATE TABLE IF NOT EXISTS timeline (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    description TEXT,
    sequence_json TEXT NOT NULL, -- JSON contendo a sequencia ordenada: [{video_id, in, out, track}, ...]
    kind TEXT CHECK(kind IN ('sequence', 'ai_clone')) DEFAULT 'sequence',
    parent_timeline_id INTEGER REFERENCES timeline(id) ON DELETE SET NULL,
    is_open INTEGER DEFAULT 0,
    tab_order INTEGER DEFAULT 0,
    is_active INTEGER DEFAULT 0,
    ui_state_json TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Entidades Nomeadas (Pessoas, Objetos/Equipamentos, Locacoes)
-- Registro canonico usado para enriquecer descricoes de visao e busca
CREATE TABLE IF NOT EXISTS entity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    entity_type TEXT CHECK(entity_type IN ('person','object','location','other')) DEFAULT 'other',
    name TEXT NOT NULL,
    aliases TEXT, -- JSON array de apelidos/sinonimos
    description TEXT,
    status TEXT DEFAULT 'confirmed',
    realm TEXT CHECK(realm IN ('production','story','referencia')) DEFAULT 'production',
    role TEXT,
    linked_entity_id INTEGER REFERENCES entity(id) ON DELETE SET NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(project_id, name)
);

-- Mencoes de Entidades em midias (fotos, frames de video)
-- Cada mencao registra ONDE e COMO a entidade foi vista/identificada
CREATE TABLE IF NOT EXISTS entity_mention (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity_id INTEGER NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL,
    photo_id INTEGER REFERENCES photo(id) ON DELETE CASCADE,
    video_id INTEGER REFERENCES video(id) ON DELETE CASCADE,
    timestamp REAL, -- timestamp do frame para videos, NULL para fotos
    source TEXT CHECK(source IN ('vision_auto','face_recognition','human_audit','text_link')) DEFAULT 'human_audit',
    status TEXT CHECK(status IN ('auto','confirmed','rejected')) DEFAULT 'confirmed',
    text_to_replace TEXT, -- trecho literal da descricao a substituir pelo nome (opcional)
    bounding_box TEXT,
    confidence REAL DEFAULT 1.0,
    detected_label TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Segmentos Tematicos: liga um tema a um TRECHO exato de midia (nao ao video inteiro)
CREATE TABLE IF NOT EXISTS theme_segment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    theme_id INTEGER NOT NULL REFERENCES theme(id) ON DELETE CASCADE,
    project_id INTEGER NOT NULL,
    video_id INTEGER REFERENCES video(id) ON DELETE CASCADE,
    photo_id INTEGER REFERENCES photo(id) ON DELETE CASCADE,
    start_time REAL, -- inicio do trecho em segundos (NULL para fotos)
    end_time REAL,
    speaker_id TEXT,
    text_excerpt TEXT, -- amostra do texto do segmento para exibicao
    relevance REAL DEFAULT 1.0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    origem TEXT NOT NULL DEFAULT 'auto' CHECK(origem IN ('auto', 'manual')) -- 'manual' = a pessoa pos; sobrevive ao reagrupar
);

-- Trechos que a pessoa TIROU de um tema: o agrupamento automatico nao os devolve ao mesmo tema
CREATE TABLE IF NOT EXISTS theme_segment_exclusao (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    theme_id INTEGER NOT NULL REFERENCES theme(id) ON DELETE CASCADE,
    video_id INTEGER REFERENCES video(id) ON DELETE CASCADE,
    photo_id INTEGER REFERENCES photo(id) ON DELETE CASCADE,
    start_time REAL,
    end_time REAL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Segmentos de Mídia (Shots/Cortes e Beats de Decupagem)
CREATE TABLE IF NOT EXISTS media_segment (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    kind TEXT CHECK(kind IN ('shot', 'beat')) NOT NULL,
    start_time REAL NOT NULL,
    end_time REAL NOT NULL,
    reason TEXT,
    motion_label TEXT,
    shot_scale TEXT,        -- escala de plano zero-shot CLIP (E2.D1): detalhe|close|plano_medio|plano_americano|plano_geral|aereo
    shot_scale_score REAL,  -- similaridade cosseno do rotulo vencedor (diagnostico/calibracao)
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Descricao da visao por keyframe. Antes so existia no Qdrant (unica copia de um
-- dado pago); aqui alimenta o resumo mesclado fala+imagem e a reindexacao sem API
-- (ex.: docs/planos/PLANO_EMBEDDINGGEMMA2.md, 1.4). Saida da IA: a reanalise substitui.
CREATE TABLE IF NOT EXISTS video_keyframe (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    timestamp REAL NOT NULL,
    start_time REAL,
    end_time REAL,
    segment_id INTEGER,
    descricao TEXT,
    tags TEXT,      -- JSON array
    pessoas TEXT,   -- JSON array
    objetos TEXT,   -- JSON array
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_video_keyframe_video ON video_keyframe(video_id, timestamp);

-- Correcoes humanas de triagem (E2.C2): registro do erro -> acerto.
-- O E2.C3 consome as ultimas correcoes como few-shot no prompt de triagem.
CREATE TABLE IF NOT EXISTS triage_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    media_kind TEXT CHECK(media_kind IN ('video', 'photo')) NOT NULL,
    media_id INTEGER NOT NULL,
    wrong_category TEXT,          -- categoria que a IA tinha dado (NULL = triagem falhou/sem categoria)
    right_category TEXT NOT NULL, -- categoria corrigida pelo humano
    note TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Decisoes do Sistema 1 (Laya local, Jev em nuvem), gravadas para comparar os
-- motores entre si, com a triagem por visao e com a correcao humana
-- (triage_feedback), e para virar dado de treino. Uma linha por motor por midia.
CREATE TABLE IF NOT EXISTS system1_decisao (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES project(id) ON DELETE CASCADE,
    media_kind TEXT CHECK(media_kind IN ('video', 'photo')) NOT NULL,
    media_id INTEGER NOT NULL,
    tarefa TEXT NOT NULL,          -- 'triagem'
    motor TEXT NOT NULL,           -- 'laya-multilingual', 'jev-latest'
    modo TEXT NOT NULL,            -- 'sombra' (so registra), 'decide' (valeu como categoria), 'avaliacao' (script)
    modelo_resposta TEXT,          -- versao que o motor informou (ex.: jev-1.13.0)
    estado_json TEXT NOT NULL,
    perguntas_json TEXT NOT NULL,
    resposta_json TEXT,
    categoria TEXT,
    confianca REAL,
    latencia_ms REAL,              -- medida de verdade; NULL quando o motor nao rodou
    erro TEXT,                     -- motivo quando o motor nao respondeu
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Cenas extraidas de um roteiro (P2). O numero NAO vem do LLM: e atribuido
-- deterministicamente pela posicao da cena no documento (script_format.py), porque
-- roteiros reais frequentemente nao tem numeracao no texto e headings se repetem.
CREATE TABLE IF NOT EXISTS scene (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    doc_id INTEGER NOT NULL REFERENCES production_doc(id) ON DELETE CASCADE,
    number INTEGER NOT NULL,
    heading TEXT,
    synopsis TEXT,
    characters_json TEXT, -- JSON array de nomes
    props_json TEXT,      -- JSON array de objetos manipulados na cena
    location TEXT,
    status TEXT CHECK(status IN ('suggested','confirmed','rejected')) DEFAULT 'suggested',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(doc_id, number)
);

-- Rodada de extracao de roteiro: serve de cache (por content_hash, P2.3) e de
-- registro de custo (convencao "custo visivel" do plano).
CREATE TABLE IF NOT EXISTS script_extraction (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    doc_id INTEGER NOT NULL REFERENCES production_doc(id) ON DELETE CASCADE,
    content_hash TEXT NOT NULL,
    status TEXT CHECK(status IN ('running','done','error')) DEFAULT 'running',
    strategy TEXT,  -- qual detector segmentou o documento (auditoria)
    model TEXT,
    chunks INTEGER DEFAULT 0,
    calls INTEGER DEFAULT 0,
    prompt_tokens INTEGER DEFAULT 0,
    completion_tokens INTEGER DEFAULT 0,
    error TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Grafo Relacional (Triplas RDF-like para matches, continuidades e tags)
CREATE TABLE IF NOT EXISTS relation (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    subject_type TEXT CHECK(subject_type IN ('video', 'photo', 'theme', 'speaker')) NOT NULL,
    subject_id TEXT NOT NULL, -- ID do objeto (pode ser o ID numerico ou string como "Speaker A")
    predicate TEXT NOT NULL,   -- ex: 'features_speaker', 'matches_broll', 'belongs_to_theme'
    object_type TEXT CHECK(object_type IN ('video', 'photo', 'theme', 'speaker')) NOT NULL,
    object_id TEXT NOT NULL,
    weight REAL DEFAULT 1.0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Indices de performance
CREATE INDEX IF NOT EXISTS idx_segment_video ON media_segment(video_id);
CREATE INDEX IF NOT EXISTS idx_video_project ON video(project_id);
CREATE INDEX IF NOT EXISTS idx_video_hash ON video(hash);
CREATE INDEX IF NOT EXISTS idx_photo_project ON photo(project_id);
CREATE INDEX IF NOT EXISTS idx_face_project ON face(project_id);
CREATE INDEX IF NOT EXISTS idx_face_cluster ON face(project_id, cluster_id);
CREATE INDEX IF NOT EXISTS idx_face_video ON face(video_id);
CREATE INDEX IF NOT EXISTS idx_face_photo ON face(photo_id);
CREATE INDEX IF NOT EXISTS idx_recognition_face ON face_recognition(face_id);
CREATE INDEX IF NOT EXISTS idx_recognition_tier ON face_recognition(tier, model);
CREATE INDEX IF NOT EXISTS idx_recognition_person ON face_recognition(person_id) WHERE person_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_recognition_status ON face_recognition(status);
CREATE INDEX IF NOT EXISTS idx_person_project ON person(project_id);
CREATE INDEX IF NOT EXISTS idx_transcript_video ON transcript(video_id);
CREATE INDEX IF NOT EXISTS idx_transcript_time ON transcript(start_time, end_time);
CREATE INDEX IF NOT EXISTS idx_relation_subject ON relation(project_id, subject_type, subject_id);
CREATE INDEX IF NOT EXISTS idx_relation_object ON relation(project_id, object_type, object_id);
CREATE INDEX IF NOT EXISTS idx_entity_project ON entity(project_id);
CREATE INDEX IF NOT EXISTS idx_mention_entity ON entity_mention(entity_id);
CREATE INDEX IF NOT EXISTS idx_mention_video ON entity_mention(video_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_mention_photo ON entity_mention(photo_id);
CREATE INDEX IF NOT EXISTS idx_theme_segment_theme ON theme_segment(theme_id);
CREATE INDEX IF NOT EXISTS idx_theme_segment_video ON theme_segment(video_id);
CREATE INDEX IF NOT EXISTS idx_theme_segment_exclusao_theme ON theme_segment_exclusao(theme_id);
CREATE INDEX IF NOT EXISTS idx_triage_feedback_project ON triage_feedback(project_id, created_at);
CREATE INDEX IF NOT EXISTS idx_system1_decisao_media ON system1_decisao(project_id, media_kind, media_id, motor);
CREATE INDEX IF NOT EXISTS idx_scene_project ON scene(project_id, doc_id, number);
CREATE INDEX IF NOT EXISTS idx_script_extraction_cache ON script_extraction(doc_id, content_hash, status);

-- Configurações da IA: apenas OVERRIDES (ausência de linha = default do código).
-- Resolução em camadas: default -> app_setting (global) -> project_setting (projeto).
CREATE TABLE IF NOT EXISTS app_setting (
    key        TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS project_setting (
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    key        TEXT NOT NULL,
    value_json TEXT NOT NULL,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (project_id, key)
);

-- Entidades detectadas na FALA pelo ASR (AssemblyAI entity_detection).
-- Separada de entity/entity_mention, que pertencem ao pipeline de visao/rostos
-- e usam um vocabulario proprio de 4 tipos. Aqui guardamos o rotulo cru da
-- AssemblyAI (50+ tipos) sem forcar traducao.
CREATE TABLE IF NOT EXISTS transcript_entity (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    entity_type TEXT NOT NULL, -- rotulo cru da AssemblyAI (person_name, location, ...)
    text TEXT NOT NULL,        -- trecho literal como foi falado
    start_time REAL,           -- em segundos
    end_time REAL,             -- em segundos
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Historico da decupagem editorial (titulo/descricao/resumo/tags) de cada video.
-- Cada linha e uma versao ANTERIOR, arquivada automaticamente por
-- MediaRepository antes de qualquer sobrescrita. So a versao corrente vive na
-- tabela video -- e so ela alimenta a busca. Ver plano de histórico de metadados e worker ASR (não versionado)
CREATE TABLE IF NOT EXISTS video_metadata_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    title TEXT,
    description TEXT,
    summary TEXT,
    tags TEXT,                 -- JSON, mesmo formato de video.tags
    origem TEXT CHECK(origem IN ('ia','humano','importado')) DEFAULT 'ia',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_vmh_video ON video_metadata_history(video_id, created_at DESC);

-- Nome corrigido na fala transcrita (nlp/vocabulario.py): `transcript` guarda a palavra
-- certa e aqui fica como o transcritor escreveu, para conferir e desfazer. Plano 4G.
CREATE TABLE IF NOT EXISTS transcript_correcao (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    start_time REAL NOT NULL,
    end_time REAL NOT NULL,
    antes TEXT NOT NULL,
    depois TEXT NOT NULL,
    origem TEXT NOT NULL DEFAULT 'local',      -- quem corrigiu: local, api, mcp, humano, motor
    status TEXT NOT NULL CHECK(status IN ('aplicada','sugerida','rejeitada','desfeita')) DEFAULT 'aplicada',
    regra TEXT,
    nivel TEXT DEFAULT 'certeza',
    criado_em TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_transcript_correcao_video ON transcript_correcao(video_id, start_time);

-- Renderizacoes e analises de audio por intervalo de clipe
-- (plano de ajustes de áudio, não versionado, secao 3 e Etapa 1). Na ETAPA 1 a linha guarda
-- so o diagnostico: chain_json='[]', status='ready' e
-- chain_hash = sha256("analysis|<video_id>|<in>|<out>") em hexdigest.
-- Da Etapa 3 em diante a mesma tabela passa a apontar o WAV tratado em path.
-- O indice unico garante uma linha por (video, cadeia): reaplicar a mesma
-- cadeia reusa o resultado em vez de reprocessar (mesma ideia dos proxies).
CREATE TABLE IF NOT EXISTS audio_render (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    in_s REAL,                -- inicio do intervalo analisado/renderizado (s); NULL = arquivo inteiro
    out_s REAL,               -- fim do intervalo (s)
    chain_hash TEXT NOT NULL, -- sha256 hexdigest que identifica (video, intervalo, cadeia)
    chain_json TEXT,          -- JSON array com a cadeia aplicada ('[]' na analise pura)
    path TEXT,                -- caminho do WAV derivado quando houver renderizacao
    status TEXT NOT NULL DEFAULT 'pending', -- pending|running|ready|failed
    analysis_json TEXT,       -- JSON com o diagnostico (lufs_i, lra, true_peak_db, ...)
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_audio_render_hash ON audio_render(video_id, chain_hash);

-- Detecções Espaciais de Objetos e Props de Cena (Grounding Canônico Gemini 2026)
CREATE TABLE IF NOT EXISTS detected_object (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    photo_id INTEGER REFERENCES photo(id) ON DELETE CASCADE,
    video_id INTEGER REFERENCES video(id) ON DELETE CASCADE,
    timestamp REAL,                          -- Timestamp no vídeo em segundos (NULL para fotos still)
    
    -- Identificação e Classificação
    label TEXT NOT NULL,                     -- Rótulo detectado (ex: "câmera", "claquete", "chapéu", "revólver")
    category TEXT CHECK(category IN ('equipamento', 'prop_cena', 'figurino', 'veiculo', 'documento', 'cenario', 'outro')) DEFAULT 'outro',
    realm TEXT CHECK(realm IN ('production', 'story')) DEFAULT 'production', -- Isolamento ficção vs realidade
    
    -- Geometria Espacial Canônica (0 a 1000)
    bounding_box TEXT NOT NULL,              -- JSON [ymin, xmin, ymax, xmax] estritamente no padrão canônico inteiro Gemini (0-1000)
    confidence REAL NOT NULL,                -- Score de certeza (0.0 a 1.0)
    
    -- Rastreabilidade de Inferência
    detector_model TEXT NOT NULL,            -- 'gemini_spatial', 'yolo_world_onnx', 'florence_2', 'grounding_dino'
    detector_version TEXT,                   -- Versão/tag do modelo
    execution_mode TEXT CHECK(execution_mode IN ('local_cpu', 'local_gpu', 'cloud_api')) DEFAULT 'cloud_api',
    
    -- Vínculo Canônico e Curadoria Humana
    entity_id INTEGER REFERENCES entity(id) ON DELETE SET NULL,
    scene_id INTEGER REFERENCES scene(id) ON DELETE SET NULL,
    crop_path TEXT,
    status TEXT CHECK(status IN ('auto', 'confirmed', 'rejected')) DEFAULT 'auto',
    
    -- Telemetria e Auditoria
    raw_payload TEXT,
    cost_usd REAL DEFAULT 0.0,
    processing_time_ms INTEGER,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_obj_project ON detected_object(project_id);
CREATE INDEX IF NOT EXISTS idx_obj_video ON detected_object(video_id, timestamp);
CREATE INDEX IF NOT EXISTS idx_obj_photo ON detected_object(photo_id);
CREATE INDEX IF NOT EXISTS idx_obj_label ON detected_object(project_id, label);
CREATE INDEX IF NOT EXISTS idx_obj_entity ON detected_object(entity_id);
CREATE INDEX IF NOT EXISTS idx_obj_scene ON detected_object(scene_id);
CREATE INDEX IF NOT EXISTS idx_obj_realm ON detected_object(project_id, realm);

-- Modelagem Relacional de Falas Sobrepostas (Overlapping Speech)
CREATE TABLE IF NOT EXISTS dialogue_utterance (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    speaker_id TEXT NOT NULL,
    start_s REAL NOT NULL,
    end_s REAL NOT NULL,
    text TEXT NOT NULL,
    confidence REAL DEFAULT 1.0,
    audio_channel INTEGER DEFAULT 0, -- 0=mix/padrão, 1=A1, 2=A2
    is_overlapping BOOLEAN DEFAULT 0,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_utterance_video ON dialogue_utterance(video_id, start_s, end_s);
CREATE INDEX IF NOT EXISTS idx_utterance_speaker ON dialogue_utterance(video_id, speaker_id);

CREATE TABLE IF NOT EXISTS dialogue_word (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    utterance_id INTEGER REFERENCES dialogue_utterance(id) ON DELETE CASCADE,
    video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
    word TEXT NOT NULL,
    start_s REAL NOT NULL,
    end_s REAL NOT NULL,
    confidence REAL DEFAULT 1.0
);
CREATE INDEX IF NOT EXISTS idx_dialogue_word_time ON dialogue_word(video_id, start_s, end_s);
CREATE INDEX IF NOT EXISTS idx_dialogue_word_utt ON dialogue_word(utterance_id);

-- Fila operacional (outbox) para reconciliação de indexação no Qdrant
CREATE TABLE IF NOT EXISTS qdrant_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
    media_kind TEXT NOT NULL,
    media_id INTEGER,
    operation TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER DEFAULT 0,
    last_error TEXT,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_qdrant_outbox_status_project ON qdrant_outbox(status, project_id);

-- Catálogo de LUTs .cube importadas (Frente G / Estágio 4A G3a / 6B)
CREATE TABLE IF NOT EXISTS lut (
    id TEXT PRIMARY KEY,
    nome TEXT NOT NULL,
    dimensao INTEGER,
    tamanho INTEGER,
    dominio_min TEXT,
    dominio_max TEXT,
    papel TEXT CHECK(papel IN ('tecnica', 'criativa', 'ambas')) DEFAULT 'criativa',
    entrada TEXT,
    saida TEXT,
    bytes INTEGER,
    importada_em TEXT
);
"""


def migrate_storage_schema(conn: sqlite3.Connection) -> None:
    """Aplica migrações dinâmicas de schema no SQLite com retrocompatibilidade garantida."""
    cursor = conn.cursor()

    # 1. Criação da tabela detected_object e índices se não existirem
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='detected_object'")
    if not cursor.fetchone():
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS detected_object (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
                photo_id INTEGER REFERENCES photo(id) ON DELETE CASCADE,
                video_id INTEGER REFERENCES video(id) ON DELETE CASCADE,
                timestamp REAL,
                label TEXT NOT NULL,
                category TEXT CHECK(category IN ('equipamento', 'prop_cena', 'figurino', 'veiculo', 'documento', 'cenario', 'outro')) DEFAULT 'outro',
                realm TEXT CHECK(realm IN ('production', 'story')) DEFAULT 'production',
                bounding_box TEXT NOT NULL,
                confidence REAL NOT NULL,
                detector_model TEXT NOT NULL,
                detector_version TEXT,
                execution_mode TEXT CHECK(execution_mode IN ('local_cpu', 'local_gpu', 'cloud_api')) DEFAULT 'cloud_api',
                entity_id INTEGER REFERENCES entity(id) ON DELETE SET NULL,
                scene_id INTEGER REFERENCES scene(id) ON DELETE SET NULL,
                crop_path TEXT,
                status TEXT CHECK(status IN ('auto', 'confirmed', 'rejected')) DEFAULT 'auto',
                raw_payload TEXT,
                cost_usd REAL DEFAULT 0.0,
                processing_time_ms INTEGER,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_obj_project ON detected_object(project_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_obj_video ON detected_object(video_id, timestamp)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_obj_photo ON detected_object(photo_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_obj_label ON detected_object(project_id, label)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_obj_entity ON detected_object(entity_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_obj_scene ON detected_object(scene_id)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_obj_realm ON detected_object(project_id, realm)")

    # 2. Criação das tabelas de diálogo / fala sobreposta se não existirem
    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='dialogue_utterance'")
    if not cursor.fetchone():
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS dialogue_utterance (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
                speaker_id TEXT NOT NULL,
                start_s REAL NOT NULL,
                end_s REAL NOT NULL,
                text TEXT NOT NULL,
                confidence REAL DEFAULT 1.0,
                audio_channel INTEGER DEFAULT 0,
                is_overlapping BOOLEAN DEFAULT 0,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
            )
        """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_utterance_video ON dialogue_utterance(video_id, start_s, end_s)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_utterance_speaker ON dialogue_utterance(video_id, speaker_id)")

    cursor.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='dialogue_word'")
    if not cursor.fetchone():
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS dialogue_word (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                utterance_id INTEGER REFERENCES dialogue_utterance(id) ON DELETE CASCADE,
                video_id INTEGER NOT NULL REFERENCES video(id) ON DELETE CASCADE,
                word TEXT NOT NULL,
                start_s REAL NOT NULL,
                end_s REAL NOT NULL,
                confidence REAL DEFAULT 1.0
            )
        """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_dialogue_word_time ON dialogue_word(video_id, start_s, end_s)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_dialogue_word_utt ON dialogue_word(utterance_id)")

    # 3. Extensão condicional de colunas em entity_mention
    cursor.execute("PRAGMA table_info(entity_mention)")
    existing_cols = {row[1] for row in cursor.fetchall()}
    if "bounding_box" not in existing_cols:
        cursor.execute("ALTER TABLE entity_mention ADD COLUMN bounding_box TEXT")
        print("[MIGRATION] Coluna 'bounding_box' adicionada em entity_mention.")
    if "confidence" not in existing_cols:
        cursor.execute("ALTER TABLE entity_mention ADD COLUMN confidence REAL DEFAULT 1.0")
        print("[MIGRATION] Coluna 'confidence' adicionada em entity_mention.")
    if "detected_label" not in existing_cols:
        cursor.execute("ALTER TABLE entity_mention ADD COLUMN detected_label TEXT")
        print("[MIGRATION] Coluna 'detected_label' adicionada em entity_mention.")

    conn.commit()


def migrar_taxonomia_categorias(conn: sqlite3.Connection) -> None:
    """Chaves antigas de categoria -> novas (docs/planos/REVISAO_CATEGORIAS.md, proposta B).

    Idempotente: só toca linhas que ainda têm o nome antigo. 'pessoal' deixa de ser
    categoria: no vídeo vira a marca fora_do_projeto (categoria vazia, para a triagem
    dizer o que é); na foto a categoria só fica vazia. As decisões da Laya
    (system1_decisao) também são traduzidas, para a comparação com a triagem valer.
    """
    from src.nlp.prompt_registry import CATEGORIAS_ANTIGAS
    cur = conn.cursor()
    total = 0
    for antiga, nova in CATEGORIAS_ANTIGAS.items():
        for sql in ("UPDATE video SET category = ? WHERE category = ?",
                    "UPDATE photo SET category = ? WHERE category = ?",
                    "UPDATE triage_feedback SET right_category = ? WHERE right_category = ?",
                    "UPDATE triage_feedback SET wrong_category = ? WHERE wrong_category = ?",
                    "UPDATE system1_decisao SET categoria = ? WHERE categoria = ?"):
            cur.execute(sql, (nova, antiga))
            total += cur.rowcount
    cur.execute("UPDATE video SET fora_do_projeto = 1, category = NULL, category_confidence = NULL "
                "WHERE category = 'pessoal'")
    total += cur.rowcount
    cur.execute("UPDATE photo SET category = NULL, category_confidence = NULL WHERE category = 'pessoal'")
    total += cur.rowcount
    if total:
        print(f"[MIGRATION] Taxonomia de categorias: {total} valores traduzidos para as chaves novas.")


def migrar_natureza(conn: sqlite3.Connection) -> None:
    """Coluna video.natureza (docs/planos/PLANO_AUDIO_CATEGORIAS.md, camada 1).

    Idempotente. Ao criar a coluna, marca como áudio o que a extensão já diz que é;
    imagem parada (como o vídeo 555) só a análise descobre, porque pede ler quadros.
    """
    from src.media.natureza import EXTENSOES_AUDIO
    cur = conn.cursor()
    cols = [r[1] for r in cur.execute("PRAGMA table_info(video)").fetchall()]
    if "natureza" in cols:
        return
    cur.execute("ALTER TABLE video ADD COLUMN natureza TEXT DEFAULT 'video'")
    filtro = " OR ".join("lower(filename) LIKE ?" for _ in EXTENSOES_AUDIO)
    cur.execute(f"UPDATE video SET natureza = 'audio' WHERE {filtro}", [f"%{e}" for e in EXTENSOES_AUDIO])
    print(f"[MIGRATION] Coluna 'natureza' adicionada a tabela video ({cur.rowcount} arquivos de áudio pela extensão).")


_VIDEO_CANONICAL_COLUMNS = [
    ("id", "INTEGER PRIMARY KEY AUTOINCREMENT"),
    ("project_id", "INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE"),
    ("filename", "TEXT NOT NULL"),
    ("filepath", "TEXT NOT NULL"),
    ("hash", "TEXT NOT NULL"),
    ("video_type", "TEXT CHECK(video_type IN ('interview', 'broll', 'unknown')) DEFAULT 'unknown'"),
    ("virtual_folder", "TEXT DEFAULT 'root'"),
    ("recorded_at", "TIMESTAMP"),
    ("duration", "REAL"),
    ("fps", "REAL"),
    ("resolution", "TEXT"),
    ("codec", "TEXT"),
    ("bitrate", "INTEGER"),
    ("title", "TEXT"),
    ("category", "TEXT"),
    ("category_confidence", "REAL"),
    ("description", "TEXT"),
    ("summary", "TEXT"),
    ("tags", "TEXT"),
    ("esforco_analisado", "TEXT"),
    ("categorias_secundarias", "TEXT"),
    ("fora_do_projeto", "INTEGER DEFAULT 0"),
    ("categoria_resumo", "TEXT"),
    ("analise_desatualizada", "TEXT"),
    ("natureza", "TEXT DEFAULT 'video'"),
    ("triagem_detalhe", "TEXT"),
    ("fala_resultado", "TEXT"),
    ("fala_motivo", "TEXT"),
    ("fala_em", "TIMESTAMP"),
    ("metadata_origem", "TEXT DEFAULT 'ia'"),
    ("color_range", "TEXT"),
    ("color_space", "TEXT"),
    ("color_transfer", "TEXT"),
    ("color_primaries", "TEXT"),
    ("pix_fmt", "TEXT"),
    ("field_order", "TEXT"),
    ("color_profile", "TEXT"),
    ("color_profile_origem", "TEXT"),
    ("proxy_color_range", "TEXT"),
    ("proxy_pix_fmt", "TEXT"),
    ("input_transform", "TEXT"),
    ("proxy_transform_hash", "TEXT"),
    ("color_auditado_em", "TIMESTAMP"),
    ("palette_temp", "TEXT"),
    ("palette_hex", "TEXT"),
    ("status", "TEXT CHECK(status IN ('pending', 'ingested', 'transcribing', 'transcribed', 'analyzing', 'analyzed', 'error')) DEFAULT 'pending'"),
    ("error_message", "TEXT"),
    ("crucial_moments", "TEXT"),
    ("hover_loop_duration", "REAL"),
    ("rotation", "INTEGER DEFAULT 0"),
    ("thumbnail_time", "REAL DEFAULT NULL"),
    ("created_at", "TIMESTAMP DEFAULT CURRENT_TIMESTAMP"),
]

_PHOTO_CANONICAL_COLUMNS = [
    ("id", "INTEGER PRIMARY KEY AUTOINCREMENT"),
    ("project_id", "INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE"),
    ("filename", "TEXT NOT NULL"),
    ("filepath", "TEXT NOT NULL"),
    ("hash", "TEXT NOT NULL"),
    ("virtual_folder", "TEXT DEFAULT 'root'"),
    ("recorded_at", "TIMESTAMP"),
    ("title", "TEXT"),
    ("category", "TEXT"),
    ("category_confidence", "REAL"),
    ("description", "TEXT"),
    ("raw_description", "TEXT"),
    ("tags", "TEXT"),
    ("burst_group_id", "INTEGER"),
    ("status", "TEXT CHECK(status IN ('pending', 'ingested', 'analyzed', 'error')) DEFAULT 'pending'"),
    ("palette_temp", "TEXT"),
    ("palette_hex", "TEXT"),
    ("color_profile", "TEXT"),
    ("color_profile_origem", "TEXT"),
    ("raw_params_json", "TEXT"),
    ("color_auditado_em", "TIMESTAMP"),
    ("rotation", "INTEGER DEFAULT 0"),
    ("created_at", "TIMESTAMP DEFAULT CURRENT_TIMESTAMP"),
]

_THEME_CANONICAL_COLUMNS = [
    ("id", "INTEGER PRIMARY KEY AUTOINCREMENT"),
    ("project_id", "INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE"),
    ("title", "TEXT NOT NULL"),
    ("description", "TEXT"),
    ("embedding", "TEXT"),
    ("pinned", "INTEGER DEFAULT 0"),
    ("created_at", "TIMESTAMP DEFAULT CURRENT_TIMESTAMP"),
]


def _table_has_global_unique(conn: sqlite3.Connection, table_name: str, column_name: str) -> bool:
    """Detecta via sqlite_master (e PRAGMA index_list) se a tabela ainda possui UNIQUE global."""
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
        (table_name,),
    ).fetchone()
    if not row or not row[0]:
        return False
    ddl = row[0]
    inline_pattern = rf"(?i)(?:^|[(,])\s*{re.escape(column_name)}\b[^,)]*\bUNIQUE\b"
    table_unique_pattern = rf"(?i)\bUNIQUE\s*\(\s*{re.escape(column_name)}\s*\)"
    if re.search(inline_pattern, ddl) or re.search(table_unique_pattern, ddl):
        return True

    for idx_row in conn.execute(f"PRAGMA index_list({table_name})").fetchall():
        idx_name = idx_row[1]
        is_unique = bool(idx_row[2])
        if not is_unique:
            continue
        cols = [c[2] for c in conn.execute(f"PRAGMA index_info('{idx_name}')").fetchall()]
        if cols == [column_name]:
            return True
    return False


def _rebuild_table_scoped_unique(
    conn: sqlite3.Connection,
    table_name: str,
    canonical_cols: list[tuple[str, str]],
    unique_expr: str,
) -> None:
    """Reconstrói `table_name` com `UNIQUE(project_id, ...)` preservando todas as colunas existentes."""
    existing_info = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    existing_cols = [r[1] for r in existing_info]
    canonical_map = dict(canonical_cols)

    col_defs = [f"{name} {defn}" for name, defn in canonical_cols]
    target_col_names = list(canonical_map.keys())
    for info in existing_info:
        col_name = info[1]
        col_type = info[2] or "TEXT"
        if col_name not in canonical_map:
            col_defs.append(f'"{col_name}" {col_type}')
            target_col_names.append(col_name)

    tmp_table = f"__{table_name}_v1_rebuild"
    conn.execute(f'DROP TABLE IF EXISTS "{tmp_table}"')
    create_sql = f'CREATE TABLE "{tmp_table}" (\n    ' + ",\n    ".join(col_defs + [unique_expr]) + "\n)"

    copy_cols = [c for c in existing_cols if c in target_col_names]
    cols_csv = ", ".join(f'"{c}"' for c in copy_cols)

    conn.execute("BEGIN")
    try:
        conn.execute(create_sql)
        if copy_cols:
            conn.execute(
                f'INSERT INTO "{tmp_table}" ({cols_csv}) SELECT {cols_csv} FROM "{table_name}"'
            )
        conn.execute(f'DROP TABLE "{table_name}"')
        conn.execute(f'ALTER TABLE "{tmp_table}" RENAME TO "{table_name}"')
        conn.commit()
    except Exception:
        conn.rollback()
        raise


def _ensure_v1_indexes(conn: sqlite3.Connection) -> None:
    """Garante os índices de video e photo após reconstrução de tabelas."""
    conn.execute("CREATE INDEX IF NOT EXISTS idx_video_project ON video(project_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_video_hash ON video(hash)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_video_virtual_folder ON video(project_id, virtual_folder)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_video_color_profile ON video(project_id, color_profile)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_photo_project ON photo(project_id)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_photo_virtual_folder ON photo(project_id, virtual_folder)")
    conn.execute("CREATE INDEX IF NOT EXISTS idx_photo_burst_group ON photo(project_id, burst_group_id)")


def _migrate_v0_to_v1(conn: sqlite3.Connection) -> None:
    """Migração versionada 0 -> 1: remove UNIQUE global de video/photo/theme em favor de escopo por projeto."""
    affected: list[tuple[str, list[tuple[str, str]], str]] = []
    if _table_has_global_unique(conn, "video", "hash"):
        affected.append(("video", _VIDEO_CANONICAL_COLUMNS, "UNIQUE(project_id, hash)"))
    if _table_has_global_unique(conn, "photo", "hash"):
        affected.append(("photo", _PHOTO_CANONICAL_COLUMNS, "UNIQUE(project_id, hash)"))
    if _table_has_global_unique(conn, "theme", "title"):
        affected.append(("theme", _THEME_CANONICAL_COLUMNS, "UNIQUE(project_id, title)"))

    if affected:
        if conn.in_transaction:
            conn.commit()
        prev_fk = conn.execute("PRAGMA foreign_keys").fetchone()[0]
        conn.execute("PRAGMA foreign_keys = OFF")
        try:
            for tbl, cols_spec, uniq_expr in affected:
                _rebuild_table_scoped_unique(conn, tbl, cols_spec, uniq_expr)
                print(f"[MIGRATION] Tabela '{tbl}' reconstruída com unicidade por projeto.")
            _ensure_v1_indexes(conn)
            conn.commit()
        finally:
            conn.execute("PRAGMA foreign_keys = ON")
        fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
        if fk_errors:
            raise RuntimeError(
                f"Falha na verificação de chaves estrangeiras após migração 0->1: {[tuple(r) for r in fk_errors]}"
            )
        if not prev_fk:
            conn.execute("PRAGMA foreign_keys = OFF")
    else:
        _ensure_v1_indexes(conn)

    set_schema_version(conn, 1)
    conn.commit()


def _migrate_v1_to_v2(conn: sqlite3.Connection) -> None:
    """Migração versionada 1 -> 2 (Gate H3): colunas de cor técnica em video, tabela lut e abas/clones em timeline."""
    cursor = conn.cursor()

    # 1. Colunas de transformação técnica de entrada na tabela video (Frente G / 4A G2b)
    cursor.execute("PRAGMA table_info(video)")
    video_cols = {row[1] for row in cursor.fetchall()}
    if "input_transform" not in video_cols:
        cursor.execute("ALTER TABLE video ADD COLUMN input_transform TEXT")
        print("[MIGRATION v2] Coluna 'input_transform' adicionada à tabela video.")
    if "proxy_transform_hash" not in video_cols:
        cursor.execute("ALTER TABLE video ADD COLUMN proxy_transform_hash TEXT")
        print("[MIGRATION v2] Coluna 'proxy_transform_hash' adicionada à tabela video.")

    # 2. Colunas de múltiplas abas (Task 25 / 2D) e timeline clone (3B) em timeline
    cursor.execute("PRAGMA table_info(timeline)")
    timeline_cols = {row[1] for row in cursor.fetchall()}
    timeline_additions = (
        ("kind", "TEXT CHECK(kind IN ('sequence', 'ai_clone')) DEFAULT 'sequence'"),
        ("parent_timeline_id", "INTEGER REFERENCES timeline(id) ON DELETE SET NULL"),
        ("is_open", "INTEGER DEFAULT 0"),
        ("tab_order", "INTEGER DEFAULT 0"),
        ("is_active", "INTEGER DEFAULT 0"),
        ("ui_state_json", "TEXT"),
    )
    for col_name, col_def in timeline_additions:
        if col_name not in timeline_cols:
            cursor.execute(f"ALTER TABLE timeline ADD COLUMN {col_name} {col_def}")
            print(f"[MIGRATION v2] Coluna '{col_name}' adicionada à tabela timeline.")

    # SQLite proíbe DEFAULT CURRENT_TIMESTAMP em ALTER TABLE ADD COLUMN; usar backfill separado.
    if "updated_at" not in timeline_cols:
        cursor.execute("ALTER TABLE timeline ADD COLUMN updated_at TIMESTAMP")
        cursor.execute(
            "UPDATE timeline SET updated_at = COALESCE(updated_at, created_at, CURRENT_TIMESTAMP) WHERE updated_at IS NULL"
        )
        print("[MIGRATION v2] Coluna 'updated_at' adicionada e preenchida na tabela timeline.")

    cursor.execute("CREATE INDEX IF NOT EXISTS idx_timeline_project_tabs ON timeline(project_id, is_open, tab_order)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_timeline_parent ON timeline(parent_timeline_id)")

    # 3. Tabela lut (Frente G / G3a / 6B)
    cursor.execute(
        """
        CREATE TABLE IF NOT EXISTS lut (
            id TEXT PRIMARY KEY,
            nome TEXT NOT NULL,
            dimensao INTEGER,
            tamanho INTEGER,
            dominio_min TEXT,
            dominio_max TEXT,
            papel TEXT CHECK(papel IN ('tecnica', 'criativa', 'ambas')) DEFAULT 'criativa',
            entrada TEXT,
            saida TEXT,
            bytes INTEGER,
            importada_em TEXT
        )
        """
    )

    fk_errors = conn.execute("PRAGMA foreign_key_check").fetchall()
    if fk_errors:
        raise RuntimeError(
            f"Falha na verificação de chaves estrangeiras após migração 1->2: {[tuple(r) for r in fk_errors]}"
        )

    set_schema_version(conn, 2)
    conn.commit()


def _migrate_v2_to_v3(conn: sqlite3.Connection) -> None:
    """Migração versionada 2 -> 3 (só acréscimos): origem dos vínculos de tema e exclusões manuais.

    - theme_segment.origem ('auto' | 'manual'): o reagrupamento só refaz os 'auto'.
      Vínculos anteriores a esta versão não têm como ser distinguidos e entram como 'auto'.
    - theme_segment_exclusao: o que a pessoa tirou de um tema (não volta ao mesmo tema).
    Idempotente: rodar duas vezes não muda nada.
    """
    cursor = conn.cursor()
    cursor.execute("PRAGMA table_info(theme_segment)")
    seg_cols = {row[1] for row in cursor.fetchall()}
    if "origem" not in seg_cols:
        cursor.execute(
            "ALTER TABLE theme_segment ADD COLUMN origem TEXT NOT NULL DEFAULT 'auto' "
            "CHECK(origem IN ('auto', 'manual'))"
        )
        print("[MIGRATION v3] Coluna 'origem' adicionada à tabela theme_segment (vínculos antigos = 'auto').")

    cursor.execute(
        """
        CREATE TABLE IF NOT EXISTS theme_segment_exclusao (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            project_id INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE,
            theme_id INTEGER NOT NULL REFERENCES theme(id) ON DELETE CASCADE,
            video_id INTEGER REFERENCES video(id) ON DELETE CASCADE,
            photo_id INTEGER REFERENCES photo(id) ON DELETE CASCADE,
            start_time REAL,
            end_time REAL,
            created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )
        """
    )
    cursor.execute(
        "CREATE INDEX IF NOT EXISTS idx_theme_segment_exclusao_theme ON theme_segment_exclusao(theme_id)"
    )

    # Sem foreign_key_check aqui: a migração só acrescenta coluna e tabela vazia, e uma
    # sujeira antiga de chave estrangeira no banco não pode impedir o app de abrir.
    set_schema_version(conn, 3)
    conn.commit()


_PRODUCTION_DOC_V4_CANONICAL = {
    "id": "INTEGER PRIMARY KEY AUTOINCREMENT",
    "project_id": "INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE",
    "filename": "TEXT NOT NULL",
    "filepath": "TEXT",
    "content": "TEXT NOT NULL",
    "doc_type": "TEXT CHECK(doc_type IN ('script', 'outline', 'notes', 'credits', 'other')) DEFAULT 'other'",
    "created_at": "TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
    "byte_hash": "TEXT",
    "content_hash": "TEXT",
}

_ENTITY_V4_CANONICAL = {
    "id": "INTEGER PRIMARY KEY AUTOINCREMENT",
    "project_id": "INTEGER NOT NULL REFERENCES project(id) ON DELETE CASCADE",
    "entity_type": "TEXT CHECK(entity_type IN ('person','object','location','other')) DEFAULT 'other'",
    "name": "TEXT NOT NULL",
    "aliases": "TEXT",
    "description": "TEXT",
    "status": "TEXT DEFAULT 'confirmed'",
    "realm": "TEXT CHECK(realm IN ('production','story','referencia')) DEFAULT 'production'",
    "role": "TEXT",
    "linked_entity_id": "INTEGER REFERENCES entity(id) ON DELETE SET NULL",
    "created_at": "TIMESTAMP DEFAULT CURRENT_TIMESTAMP",
}


def _build_col_def_from_pragma(info: tuple) -> str:
    """Reconstrói definição SQLite de coluna extra a partir de uma linha de PRAGMA table_info."""
    col_name = info[1]
    col_type = info[2] or "TEXT"
    notnull = bool(info[3])
    default_val = info[4]
    parts = [f'"{col_name}"', col_type]
    if notnull:
        parts.append("NOT NULL")
    if default_val is not None:
        parts.append(f"DEFAULT {default_val}")
    return " ".join(parts)


def _migrate_v3_to_v4(conn: sqlite3.Connection) -> None:
    """Migração versionada 3 -> 4 (Gate H3 / Bloco 4G):
    - production_doc.doc_type passa a aceitar 'credits'
    - entity.realm passa a aceitar 'referencia'
    - transcript_correcao ganha colunas 'regra' e 'nivel'

    Idempotente: pode rodar repetidas vezes sem perda de dados nem corrupção de FKs.
    Usa PRAGMA legacy_alter_table = ON para impedir que o SQLite 3.26+ reescreva
    REFERENCES nas tabelas filhas (scene, script_extraction, entity_mention, detected_object).
    """
    if conn.in_transaction:
        conn.commit()

    pre_existing_fk = {tuple(r) for r in conn.execute("PRAGMA foreign_key_check").fetchall()}
    prev_fk = conn.execute("PRAGMA foreign_keys").fetchone()[0]
    conn.execute("PRAGMA foreign_keys = OFF")
    conn.execute("PRAGMA legacy_alter_table = ON")

    rebuilt_tables: list[str] = []
    try:
        # 1. production_doc -> aceitar doc_type = 'credits'
        doc_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='production_doc'"
        ).fetchone()
        if doc_row and doc_row[0] and "'credits'" not in doc_row[0]:
            existing_info = conn.execute("PRAGMA table_info(production_doc)").fetchall()
            existing_cols = [r[1] for r in existing_info]
            col_defs: list[str] = []
            for info in existing_info:
                cname = info[1]
                if cname in _PRODUCTION_DOC_V4_CANONICAL:
                    col_defs.append(f"{cname} {_PRODUCTION_DOC_V4_CANONICAL[cname]}")
                else:
                    col_defs.append(_build_col_def_from_pragma(info))
            cols_csv = ", ".join(f'"{c}"' for c in existing_cols)
            conn.execute("BEGIN")
            try:
                conn.execute("DROP TABLE IF EXISTS production_doc_v4")
                conn.execute(
                    "CREATE TABLE production_doc_v4 (\n    " + ",\n    ".join(col_defs) + "\n)"
                )
                if existing_cols:
                    conn.execute(
                        f"INSERT INTO production_doc_v4 ({cols_csv}) SELECT {cols_csv} FROM production_doc"
                    )
                conn.execute("DROP TABLE production_doc")
                conn.execute("ALTER TABLE production_doc_v4 RENAME TO production_doc")
                if "byte_hash" in existing_cols:
                    conn.execute(
                        "CREATE INDEX IF NOT EXISTS idx_production_doc_byte_hash "
                        "ON production_doc(project_id, byte_hash)"
                    )
                if "content_hash" in existing_cols:
                    conn.execute(
                        "CREATE INDEX IF NOT EXISTS idx_production_doc_content_hash "
                        "ON production_doc(project_id, content_hash)"
                    )
                conn.commit()
                rebuilt_tables.append("production_doc")
                print("[MIGRATION v4] Tabela 'production_doc' reconstruída para aceitar doc_type='credits'.")
            except Exception:
                conn.rollback()
                raise

        # 2. entity -> aceitar realm = 'referencia'
        ent_row = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='entity'"
        ).fetchone()
        if ent_row and ent_row[0] and "'referencia'" not in ent_row[0]:
            existing_info = conn.execute("PRAGMA table_info(entity)").fetchall()
            existing_cols = [r[1] for r in existing_info]
            col_defs = []
            target_cols: list[str] = []
            for cname, cdef in _ENTITY_V4_CANONICAL.items():
                col_defs.append(f"{cname} {cdef}")
                target_cols.append(cname)
            for info in existing_info:
                cname = info[1]
                if cname not in _ENTITY_V4_CANONICAL:
                    col_defs.append(_build_col_def_from_pragma(info))
                    target_cols.append(cname)
            copy_cols = [c for c in existing_cols if c in target_cols]
            cols_csv = ", ".join(f'"{c}"' for c in copy_cols)
            conn.execute("BEGIN")
            try:
                conn.execute("DROP TABLE IF EXISTS entity_v4")
                conn.execute(
                    "CREATE TABLE entity_v4 (\n    "
                    + ",\n    ".join(col_defs + ["UNIQUE(project_id, name)"])
                    + "\n)"
                )
                if copy_cols:
                    conn.execute(
                        f"INSERT INTO entity_v4 ({cols_csv}) SELECT {cols_csv} FROM entity"
                    )
                conn.execute("DROP TABLE entity")
                conn.execute("ALTER TABLE entity_v4 RENAME TO entity")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_entity_project ON entity(project_id)")
                conn.commit()
                rebuilt_tables.append("entity")
                print("[MIGRATION v4] Tabela 'entity' reconstruída para aceitar realm='referencia'.")
            except Exception:
                conn.rollback()
                raise

        # 3. transcript_correcao -> colunas 'regra' e 'nivel'
        tc_cols = {r[1] for r in conn.execute("PRAGMA table_info(transcript_correcao)").fetchall()}
        if tc_cols:
            if "regra" not in tc_cols:
                conn.execute("ALTER TABLE transcript_correcao ADD COLUMN regra TEXT")
                print("[MIGRATION v4] Coluna 'regra' adicionada à tabela transcript_correcao.")
            if "nivel" not in tc_cols:
                conn.execute("ALTER TABLE transcript_correcao ADD COLUMN nivel TEXT DEFAULT 'certeza'")
                print("[MIGRATION v4] Coluna 'nivel' adicionada à tabela transcript_correcao.")

        # 4. Garante que nenhuma tabela filha foi reescrita para *_v4
        bad_refs = []
        for tbl_name, ddl in conn.execute(
            "SELECT name, sql FROM sqlite_master WHERE type='table' AND sql IS NOT NULL"
        ).fetchall():
            if "production_doc_v4" in ddl or "entity_v4" in ddl:
                bad_refs.append(tbl_name)
        if bad_refs:
            raise RuntimeError(
                f"Falha na migração 3->4: tabelas com referência quebrada para *_v4: {bad_refs}"
            )
    finally:
        conn.execute("PRAGMA legacy_alter_table = OFF")
        conn.execute(f"PRAGMA foreign_keys = {'ON' if prev_fk else 'OFF'}")

    # 5. Verifica integridade de chaves estrangeiras (falha apenas se surgirem violações novas)
    post_fk = [tuple(r) for r in conn.execute("PRAGMA foreign_key_check").fetchall()]
    new_fk_errors = [r for r in post_fk if r not in pre_existing_fk]
    if new_fk_errors:
        raise RuntimeError(
            f"Falha na verificação de chaves estrangeiras após migração 3->4: {new_fk_errors}"
        )
    if pre_existing_fk and rebuilt_tables:
        print(
            f"[MIGRATION v4] Aviso: {len(pre_existing_fk)} violação(ões) legada(s) de FK já existiam antes da v4."
        )

    set_schema_version(conn, 4)
    conn.commit()


def init_db(db_path: Path = None):
    """Inicializa o banco de dados SQLite com as tabelas do schema e realiza migracoes dinamicas."""
    if db_path is None:
        db_path = CONFIG.DB_PATH

    is_memory = str(db_path) == ":memory:"
    if not is_memory:
        db_path = Path(db_path)
        db_path.parent.mkdir(parents=True, exist_ok=True)
        if db_path.exists() and db_path.stat().st_size > 0:
            probe = sqlite3.connect(db_path, timeout=30.0)
            try:
                probe.execute("PRAGMA busy_timeout = 30000")
                has_tables = probe.execute(
                    "SELECT 1 FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' LIMIT 1"
                ).fetchone() is not None
                probe_version = get_schema_version(probe)
            finally:
                probe.close()
            if has_tables and probe_version < SCHEMA_VERSION:
                ts = datetime.now().strftime("%Y%m%d_%H%M%S_%f")
                backup_path = db_path.parent / f"{db_path.name}.pre_v{SCHEMA_VERSION}_{ts}.bak"
                create_consistent_sqlite_backup(db_path, backup_path)
                print(f"[MIGRATION] Backup pré-migração criado em: {backup_path}")

    conn = sqlite3.connect(db_path, timeout=30.0)
    conn.execute("PRAGMA busy_timeout = 30000")
    if not is_memory:
        conn.execute("PRAGMA journal_mode = WAL")
    try:
        conn.executescript(SCHEMA_SQL)
        conn.commit()
        
        # Migracao dinamica de colunas para o banco de dados existente
        cursor = conn.cursor()
        migrate_storage_schema(conn)
        
        # Migracoes para tabela project
        cursor.execute("PRAGMA table_info(project)")
        project_cols = [row[1] for row in cursor.fetchall()]
        if "drive_link" not in project_cols:
            cursor.execute("ALTER TABLE project ADD COLUMN drive_link TEXT")
            print("[MIGRATION] Coluna 'drive_link' adicionada a tabela project.")
        if "objetivo" not in project_cols:
            cursor.execute("ALTER TABLE project ADD COLUMN objetivo TEXT")
            print("[MIGRATION] Coluna 'objetivo' adicionada a tabela project.")
            
        # Migracao: tabela face (nova estrutura versionada)
        cursor.execute("PRAGMA table_info(face)")
        face_cols = [row[1] for row in cursor.fetchall()]
        
        # Migracao legacy: embedding e name movidos de 'face' para 'face_recognition'
        if "embedding" in face_cols:
            # Embeddings antigos ainda estao na tabela face - vamos mante-los como legacy
            # mas a nova arquitetura usa face_recognition
            print("[MIGRATION] Detectada coluna 'embedding' legacy na tabela face.")
            print("[MIGRATION] Os embeddings existentes serao mantidos. A nova arquitetura versionada usa face_recognition.")
        else:
            cursor.execute("ALTER TABLE face ADD COLUMN embedding BLOB")
            print("[MIGRATION] Coluna 'embedding' adicionada a tabela face.")
        
        if "cluster_id" not in face_cols:
            cursor.execute("ALTER TABLE face ADD COLUMN cluster_id INTEGER")
            print("[MIGRATION] Coluna 'cluster_id' adicionada a tabela face.")
        
        # Novas colunas de quality na tabela face
        if "quality_score" not in face_cols:
            cursor.execute("ALTER TABLE face ADD COLUMN quality_score REAL")
            print("[MIGRATION] Coluna 'quality_score' adicionada a tabela face.")
        if "blur_score" not in face_cols:
            cursor.execute("ALTER TABLE face ADD COLUMN blur_score REAL")
            print("[MIGRATION] Coluna 'blur_score' adicionada a tabela face.")
        if "face_size_px" not in face_cols:
            cursor.execute("ALTER TABLE face ADD COLUMN face_size_px INTEGER")
            print("[MIGRATION] Coluna 'face_size_px' adicionada a tabela face.")
        if "crop_path" not in face_cols:
            cursor.execute("ALTER TABLE face ADD COLUMN crop_path TEXT")
            print("[MIGRATION] Coluna 'crop_path' adicionada a tabela face.")
            
        # Migracoes para tabela video
        cursor.execute("PRAGMA table_info(video)")
        video_cols = [row[1] for row in cursor.fetchall()]
        
        if "virtual_folder" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN virtual_folder TEXT DEFAULT 'root'")
            print("[MIGRATION] Coluna 'virtual_folder' adicionada a tabela video.")
        if "recorded_at" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN recorded_at TIMESTAMP")
            print("[MIGRATION] Coluna 'recorded_at' adicionada a tabela video.")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_video_virtual_folder ON video(project_id, virtual_folder)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_media_bin_project ON media_bin(project_id, path)")
            
        if "description" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN description TEXT")
            print("[MIGRATION] Coluna 'description' adicionada a tabela video.")
        if "summary" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN summary TEXT")
            print("[MIGRATION] Coluna 'summary' adicionada a tabela video.")
        if "tags" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN tags TEXT")
            print("[MIGRATION] Coluna 'tags' adicionada a tabela video.")
        # Triagem por categoria (Eixo A) e titulo curto gerado por IA
        if "title" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN title TEXT")
            print("[MIGRATION] Coluna 'title' adicionada a tabela video.")
        if "category" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN category TEXT")
            print("[MIGRATION] Coluna 'category' adicionada a tabela video.")
        if "category_confidence" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN category_confidence REAL")
            print("[MIGRATION] Coluna 'category_confidence' adicionada a tabela video.")
        # Perfil de esforço com que a visão rodou e aviso de análise desatualizada
        # (docs/planos/ORDEM_DAS_ANALISES.md, item 5)
        if "esforco_analisado" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN esforco_analisado TEXT")
            print("[MIGRATION] Coluna 'esforco_analisado' adicionada a tabela video.")
        if "analise_desatualizada" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN analise_desatualizada TEXT")
            print("[MIGRATION] Coluna 'analise_desatualizada' adicionada a tabela video.")
        # Resultado da última tentativa de transcrição. O status do vídeo guarda só a última
        # etapa: depois da análise de imagem, "sem fala" e "falhou" ficavam iguais.
        for coluna, tipo in (("fala_resultado", "TEXT"), ("fala_motivo", "TEXT"), ("fala_em", "TIMESTAMP")):
            if coluna not in video_cols:
                cursor.execute(f"ALTER TABLE video ADD COLUMN {coluna} {tipo}")
                print(f"[MIGRATION] Coluna '{coluna}' adicionada a tabela video.")
                if coluna == "fala_resultado":
                    interrompido = "status = 'transcribing'" if "status" in video_cols else "0"
                    cursor.execute(f"UPDATE video SET fala_resultado = 'com_fala' WHERE NOT ({interrompido}) "
                                   "AND EXISTS (SELECT 1 FROM transcript t WHERE t.video_id = video.id)")
        # Triagem em dois eixos (docs/planos/REVISAO_CATEGORIAS.md): misto e fora do projeto
        if "categorias_secundarias" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN categorias_secundarias TEXT")
            print("[MIGRATION] Coluna 'categorias_secundarias' adicionada a tabela video.")
        if "fora_do_projeto" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN fora_do_projeto INTEGER DEFAULT 0")
            print("[MIGRATION] Coluna 'fora_do_projeto' adicionada a tabela video.")
        if "triagem_detalhe" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN triagem_detalhe TEXT")
            print("[MIGRATION] Coluna 'triagem_detalhe' adicionada a tabela video.")
        if "categoria_resumo" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN categoria_resumo TEXT")
            print("[MIGRATION] Coluna 'categoria_resumo' adicionada a tabela video.")
        migrar_natureza(conn)
        # Origem da decupagem CORRENTE ('ia' | 'humano' | 'importado'). Serve para
        # que video_metadata_history registre corretamente quem escreveu a versao
        # que esta sendo arquivada.
        if "metadata_origem" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN metadata_origem TEXT DEFAULT 'ia'")
            print("[MIGRATION] Coluna 'metadata_origem' adicionada a tabela video.")

        # Gerenciamento de cor -- Fase 0 de docs/planos/PLANO_COR_OCIO.md.
        # As cinco primeiras guardam a tag CRUA do FFprobe (NULL = o arquivo nao
        # declarou nada, que e o caso dos 259 .MTS do acervo). color_profile e
        # color_profile_origem sao a INTERPRETACAO de src/color/deteccao.py: o
        # perfil nunca e NULL, e a origem diz se veio de tag, de heuristica ou do
        # humano -- assim nada adivinha em silencio. field_order e brinde da mesma
        # leitura (revela material entrelacado); proxy_color_range registra em que
        # convencao o PROXY ficou, que hoje nao esta escrito em lugar nenhum.
        for _col, _tipo in (
            ("color_range", "TEXT"),
            ("color_space", "TEXT"),
            ("color_transfer", "TEXT"),
            ("color_primaries", "TEXT"),
            ("pix_fmt", "TEXT"),
            ("field_order", "TEXT"),
            ("color_profile", "TEXT"),
            ("color_profile_origem", "TEXT"),
            ("proxy_color_range", "TEXT"),
            ("proxy_pix_fmt", "TEXT"),
            ("color_auditado_em", "TIMESTAMP"),
            ("palette_temp", "TEXT"),
            ("palette_hex", "TEXT"),
        ):
            if _col not in video_cols:
                cursor.execute(f"ALTER TABLE video ADD COLUMN {_col} {_tipo}")
                print(f"[MIGRATION] Coluna '{_col}' adicionada a tabela video.")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_video_color_profile ON video(project_id, color_profile)")

        # Modo Galeria Clean & Momentos Cruciais
        if "crucial_moments" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN crucial_moments TEXT")
            print("[MIGRATION] Coluna 'crucial_moments' adicionada a tabela video.")
        if "hover_loop_duration" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN hover_loop_duration REAL")
            print("[MIGRATION] Coluna 'hover_loop_duration' adicionada a tabela video.")
        if "rotation" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN rotation INTEGER DEFAULT 0")
            print("[MIGRATION] Coluna 'rotation' adicionada a tabela video.")
        if "thumbnail_time" not in video_cols:
            cursor.execute("ALTER TABLE video ADD COLUMN thumbnail_time REAL DEFAULT NULL")
            print("[MIGRATION] Coluna 'thumbnail_time' adicionada a tabela video.")

        # Backfill seguro: sincroniza thumbnail_time com a miniatura inicial padrão do ingest (10% ou 1s) para registros nulos
        if "duration" in video_cols:
            cursor.execute("""
                UPDATE video
                SET thumbnail_time = ROUND(MAX(1.0, duration * 0.1), 2)
                WHERE thumbnail_time IS NULL AND duration IS NOT NULL AND duration > 0
            """)

        # Migracoes para tabela photo (descricao original preservada antes do enriquecimento)
        cursor.execute("PRAGMA table_info(photo)")
        photo_cols = [row[1] for row in cursor.fetchall()]
        if "virtual_folder" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN virtual_folder TEXT DEFAULT 'root'")
            print("[MIGRATION] Coluna 'virtual_folder' adicionada a tabela photo.")
        if "recorded_at" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN recorded_at TIMESTAMP")
            print("[MIGRATION] Coluna 'recorded_at' adicionada a tabela photo.")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_photo_virtual_folder ON photo(project_id, virtual_folder)")
        
        if "raw_description" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN raw_description TEXT")
            print("[MIGRATION] Coluna 'raw_description' adicionada a tabela photo.")
        if "title" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN title TEXT")
            print("[MIGRATION] Coluna 'title' adicionada a tabela photo.")
        if "category" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN category TEXT")
            print("[MIGRATION] Coluna 'category' adicionada a tabela photo.")
        if "category_confidence" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN category_confidence REAL")
            print("[MIGRATION] Coluna 'category_confidence' adicionada a tabela photo.")
        if "burst_group_id" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN burst_group_id INTEGER")
            print("[MIGRATION] Coluna 'burst_group_id' adicionada a tabela photo.")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_photo_burst_group ON photo(project_id, burst_group_id)")
        if "palette_temp" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN palette_temp TEXT")
            print("[MIGRATION] Coluna 'palette_temp' adicionada a tabela photo.")
        if "palette_hex" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN palette_hex TEXT")
            print("[MIGRATION] Coluna 'palette_hex' adicionada a tabela photo.")

        # Cor da foto -- Fase 0 de docs/planos/PLANO_COR_OCIO.md. color_profile aqui e
        # 'raw' (CR2: a cor final e decidida pelo rawpy, nao pelo arquivo) ou o
        # espaco declarado no EXIF (JPEG). raw_params_json fica NULL ate a Fase 1.2
        # passar parametros EXPLICITOS ao rawpy -- hoje ele roda com os defaults,
        # incluindo no_auto_bright=False, e nada registra isso.
        for _col, _tipo in (
            ("color_profile", "TEXT"),
            ("color_profile_origem", "TEXT"),
            ("raw_params_json", "TEXT"),
            ("color_auditado_em", "TIMESTAMP"),
        ):
            if _col not in photo_cols:
                cursor.execute(f"ALTER TABLE photo ADD COLUMN {_col} {_tipo}")
                print(f"[MIGRATION] Coluna '{_col}' adicionada a tabela photo.")

        if "rotation" not in photo_cols:
            cursor.execute("ALTER TABLE photo ADD COLUMN rotation INTEGER DEFAULT 0")
            print("[MIGRATION] Coluna 'rotation' adicionada a tabela photo.")

        migrar_taxonomia_categorias(conn)

        # Migracoes para tabela theme (centroide de embedding e temas fixados pelo usuario)
        cursor.execute("PRAGMA table_info(theme)")
        theme_cols = [row[1] for row in cursor.fetchall()]
        if "embedding" not in theme_cols:
            cursor.execute("ALTER TABLE theme ADD COLUMN embedding TEXT")
            print("[MIGRATION] Coluna 'embedding' adicionada a tabela theme.")
        if "pinned" not in theme_cols:
            cursor.execute("ALTER TABLE theme ADD COLUMN pinned INTEGER DEFAULT 0")
            print("[MIGRATION] Coluna 'pinned' adicionada a tabela theme.")

        # Migracoes para tabela media_segment (escala de plano zero-shot, E2.D1)
        cursor.execute("PRAGMA table_info(media_segment)")
        segment_cols = [row[1] for row in cursor.fetchall()]
        if "shot_scale" not in segment_cols:
            cursor.execute("ALTER TABLE media_segment ADD COLUMN shot_scale TEXT")
            print("[MIGRATION] Coluna 'shot_scale' adicionada a tabela media_segment.")
        if "shot_scale_score" not in segment_cols:
            cursor.execute("ALTER TABLE media_segment ADD COLUMN shot_scale_score REAL")
            print("[MIGRATION] Coluna 'shot_scale_score' adicionada a tabela media_segment.")

        # Migracoes para tabela production_doc (dedupe/versao no upload, P1.1)
        cursor.execute("PRAGMA table_info(production_doc)")
        doc_cols = [row[1] for row in cursor.fetchall()]
        if "byte_hash" not in doc_cols:
            cursor.execute("ALTER TABLE production_doc ADD COLUMN byte_hash TEXT")
            print("[MIGRATION] Coluna 'byte_hash' adicionada a tabela production_doc.")
        if "content_hash" not in doc_cols:
            cursor.execute("ALTER TABLE production_doc ADD COLUMN content_hash TEXT")
            print("[MIGRATION] Coluna 'content_hash' adicionada a tabela production_doc.")
            # Backfill: docs existentes ganham content_hash calculado agora a partir do texto
            # ja persistido (os bytes originais nao foram guardados, entao byte_hash fica NULL
            # para linhas legadas - so vale para uploads novos).
            from src.db.repositories.projects import ProjectRepository
            cursor.execute("SELECT id, content FROM production_doc WHERE content IS NOT NULL")
            legacy_docs = cursor.fetchall()
            for legacy_id, legacy_content in legacy_docs:
                cursor.execute(
                    "UPDATE production_doc SET content_hash = ? WHERE id = ?",
                    (ProjectRepository.hash_doc_content(legacy_content), legacy_id)
                )
            if legacy_docs:
                print(f"[MIGRATION] content_hash calculado para {len(legacy_docs)} documento(s) existente(s) de production_doc.")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_production_doc_byte_hash ON production_doc(project_id, byte_hash)")
        cursor.execute("CREATE INDEX IF NOT EXISTS idx_production_doc_content_hash ON production_doc(project_id, content_hash)")

        # Migracao para tabela entity (curadoria de entidades sugeridas pelo roteiro, P2.2).
        # Default 'confirmed' de proposito: as entidades que ja existem no banco vieram de
        # auditoria humana e devem continuar entrando nos prompts de visao/triagem. Apenas
        # o que o extrator de roteiro sugerir nasce como 'suggested'.
        cursor.execute("PRAGMA table_info(entity)")
        entity_cols = [row[1] for row in cursor.fetchall()]
        if "status" not in entity_cols:
            cursor.execute("ALTER TABLE entity ADD COLUMN status TEXT DEFAULT 'confirmed'")
            print("[MIGRATION] Coluna 'status' adicionada a tabela entity.")

        # Migracao E3.C (21/07): universo (producao real x obra ficcional), funcao na
        # producao e vinculo personagem->pessoa real. 'realm' e ortogonal a entity_type:
        # vale para pessoa (equipe x personagem), objeto (equipamento x prop diegetico)
        # e locacao (locacao fisica x cenario da obra) -- por isso e coluna propria, nao
        # um entity_type novo (o CHECK existente nao aceitaria valor novo sem recriar
        # a tabela).
        cursor.execute("PRAGMA table_info(entity)")
        entity_cols = [row[1] for row in cursor.fetchall()]
        if "realm" not in entity_cols:
            cursor.execute(
                "ALTER TABLE entity ADD COLUMN realm TEXT CHECK(realm IN ('production','story','referencia')) DEFAULT 'production'"
            )
            print("[MIGRATION] Coluna 'realm' adicionada a tabela entity.")
            # Backfill: toda entidade 'suggested' ate aqui veio do extrator de roteiro
            # (unica fonte que grava suggested) e representa elemento da OBRA, nao da
            # producao real. ALTER...DEFAULT preenche todas as linhas com 'production';
            # este UPDATE promove as suggested para 'story'.
            cursor.execute("UPDATE entity SET realm = 'story' WHERE status = 'suggested'")
            promoted = cursor.rowcount
            if promoted:
                print(f"[MIGRATION] {promoted} entidade(s) 'suggested' promovida(s) para realm='story'.")
        if "role" not in entity_cols:
            cursor.execute("ALTER TABLE entity ADD COLUMN role TEXT")
            print("[MIGRATION] Coluna 'role' adicionada a tabela entity.")
        if "linked_entity_id" not in entity_cols:
            cursor.execute("ALTER TABLE entity ADD COLUMN linked_entity_id INTEGER REFERENCES entity(id) ON DELETE SET NULL")
            print("[MIGRATION] Coluna 'linked_entity_id' adicionada a tabela entity.")

        conn.commit()

        # Migrações versionadas de schema (0 -> 1 -> 2 -> 3 -> 4)
        current_version = get_schema_version(conn)
        if current_version < 1:
            _migrate_v0_to_v1(conn)
            current_version = 1
        if current_version < 2:
            _migrate_v1_to_v2(conn)
            current_version = 2
        if current_version < 3:
            _migrate_v2_to_v3(conn)
            current_version = 3
        if current_version < 4:
            _migrate_v3_to_v4(conn)
        
        # Limpeza automática de menções órfãs/stale de rostos que foram renomeados/mesclados no passado
        try:
            cursor.execute("""
                DELETE FROM entity_mention
                WHERE source IN ('face_recognition', 'human_audit')
                  AND (
                    -- Para fotos: não existe nenhuma face na mesma foto com o mesmo nome da entidade
                    (photo_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM face f
                        JOIN entity e ON e.id = entity_mention.entity_id
                        WHERE f.photo_id = entity_mention.photo_id
                          AND f.name IS NOT NULL
                          AND f.name != ''
                          AND f.name = e.name COLLATE NOCASE
                    ))
                    OR
                    -- Para vídeos: não existe nenhuma face no mesmo vídeo e timestamp aproximado com o mesmo nome da entidade
                    (video_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM face f
                        JOIN entity e ON e.id = entity_mention.entity_id
                        WHERE f.video_id = entity_mention.video_id
                          AND ABS(f.timestamp - entity_mention.timestamp) <= 0.1
                          AND f.name IS NOT NULL
                          AND f.name != ''
                          AND f.name = e.name COLLATE NOCASE
                    ))
                  )
            """)
            deleted_rows = cursor.rowcount
            if deleted_rows > 0:
                print(f"[MIGRATION] Limpeza do banco concluída: {deleted_rows} menções órfãs/stale de rostos foram removidas.")
                conn.commit()
        except Exception as cleanup_err:
            print(f"[MIGRATION] Falha ao executar limpeza automática de menções: {cleanup_err}")
        
        # Inserir projeto padrao se a tabela estiver vazia
        cursor.execute("SELECT COUNT(*) FROM project")
        if cursor.fetchone()[0] == 0:
            cursor.execute("INSERT INTO project (name, description) VALUES (?, ?)", 
                           ("Making Of MVP", "Projeto principal de decupagem e edicao do making of."))
            conn.commit()
            print("[DB] Projeto inicial 'Making Of MVP' criado com sucesso.")
            
        print(f"[DB] Banco de dados inicializado em: {db_path}")
    except Exception as e:
        print(f"[DB] Erro critico ao inicializar o banco de dados: {e}")
        raise e
    finally:
        conn.close()

if __name__ == "__main__":
    init_db()
