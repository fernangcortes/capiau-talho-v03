"""Catálogo central de configurações da IA (fonte da verdade do Painel de Configurações).

Cada entrada descreve uma configuração: tipo, default (idêntico ao valor que era
hardcoded no código — paridade obrigatória), limites, textos de ajuda e visibilidade
(modo simples vs. profissional). O painel da UI se auto-gera a partir deste catálogo
via GET /api/settings/registry.

IMPORTANTE: os defaults abaixo NÃO são copiados para o banco. As tabelas app_setting
e project_setting guardam apenas overrides; banco vazio = comportamento idêntico ao
que existia antes do painel.
"""
from typing import Any, Dict, List, Optional, Tuple

from src.config import CONFIG


def _ai_device_enum_labels() -> Dict[str, str]:
    """Rótulos dinâmicos de hardware.ai_device sinalizando aceleradores indisponíveis."""
    import importlib.util

    cuda_ok = False
    directml_ok = False
    try:
        import torch
        cuda_ok = bool(torch.cuda.is_available())
    except Exception:
        cuda_ok = False
    try:
        if importlib.util.find_spec("torch_directml") is not None:
            import torch_directml
            directml_ok = bool(getattr(torch_directml, "is_available", lambda: False)())
    except Exception:
        directml_ok = False

    return {
        "auto": "Automático (Seguro para economizar VRAM)",
        "cpu": "Processador CPU (Padrão 100% estável)",
        "directml": "DirectML (GPU DirectX 12)" if directml_ok else "DirectML (indisponível nesta máquina)",
        "cuda": "Nvidia CUDA" if cuda_ok else "Nvidia CUDA (indisponível nesta máquina)",
    }

# -- Categorias exibidas na navegação do painel -------------------------------

CATEGORIES = [
    {"id": "models_keys",   "label": "Modelos & Chaves",     "icon": "fa-key"},
    {"id": "objects_props", "label": "Objetos & Props",      "icon": "fa-shapes"},
    {"id": "transcription", "label": "Transcrição",          "icon": "fa-comment-dots"},
    {"id": "vision",        "label": "Visão & Resumos",      "icon": "fa-eye"},
    {"id": "timeline",      "label": "Timeline & Sugestões", "icon": "fa-film"},
    {"id": "audio",         "label": "Áudio",                "icon": "fa-volume-high"},
    {"id": "agent_chat",    "label": "Agente & Chat",        "icon": "fa-robot"},
    {"id": "themes_search", "label": "Temas & Busca",        "icon": "fa-brain"},
    {"id": "faces",         "label": "Rostos",               "icon": "fa-user"},
    {"id": "hardware",      "label": "Hardware & GPU",       "icon": "fa-microchip"},
    {"id": "appearance",    "label": "Aparência",            "icon": "fa-palette"},
    {"id": "color",         "label": "Cor",                  "icon": "fa-swatchbook"},
    {"id": "local_models",  "label": "Modelos locais",       "icon": "fa-download"},
    {"id": "prompts",       "label": "Prompts",              "icon": "fa-terminal", "pro_only": True},
]

# -- Catálogo de configurações ------------------------------------------------
# Campos: key, type (int|float|bool|string|enum|secret), default, min/max/step,
# enum (lista de opções, p/ type=enum), label, help (linguagem leiga),
# help_tech (detalhe técnico p/ modo pro), category, level (simple|pro),
# scope (both|global), requires_reprocess (True => só afeta novas análises).

SETTINGS_REGISTRY: List[Dict[str, Any]] = [
    # -- Modelos & Chaves -----------------------------------------------------
    {
        "key": "api.openrouter_key", "type": "secret", "default": "",
        "label": "Chave OpenRouter",
        "help": "Chave de API usada por toda a IA de texto e visão (chat, resumos, sugestões). Armazenada localmente no banco do app; se vazia, usa a do arquivo .env.",
        "help_tech": "Authorization Bearer em todas as chamadas https://openrouter.ai/api/v1/chat/completions.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "api.assemblyai_key", "type": "secret", "default": "",
        "label": "Chave AssemblyAI",
        "help": "Chave de API do serviço de transcrição de falas. Armazenada localmente; se vazia, usa a do arquivo .env.",
        "help_tech": "aai.settings.api_key no pipeline de transcrição.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "api.deepgram_key", "type": "secret", "default": "",
        "label": "Chave Deepgram",
        "help": "Chave do Deepgram (transcrição Nova-3 em nuvem). Armazenada localmente; se vazia, usa DEEPGRAM_API_KEY do .env.",
        "help_tech": "Authorization: Token no POST https://api.deepgram.com/v1/listen.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "api.auphonic_key", "type": "secret", "default": "",
        "label": "Chave Auphonic",
        "help": "Chave de API do serviço de nuvem Auphonic, que faz o que falta aqui dentro: tira reverb, equilibra o timbre e melhora voz de arquivo (plano gratuito de 2 h por mês). Fica guardada só neste computador; se ficar vazia, os recursos de nuvem ficam desligados.",
        "help_tech": "Bearer token no POST https://auphonic.com/api/simple/productions.json (AuphonicProvider em src/services/audio_cloud.py). Mesma política das demais secrets: exibição via mask_secret e o valor real nunca volta ao cliente nem vira override por máscara.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "api.gemini_key", "type": "secret", "default": "",
        "label": "Chave Google Gemini",
        "help": "Chave do Google AI Studio. Com ela, as análises com modelos Gemini gastam o seu crédito do Google, e o lote de fotos (metade do preço) fica disponível.",
        "help_tech": "GEMINI_API_KEY no .env também vale. Usada em services/gemini_direto.py e lote_fotos.py.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "api.deepseek_key", "type": "secret", "default": "",
        "label": "Chave DeepSeek",
        "help": "Chave da própria DeepSeek (platform.deepseek.com/api_keys). Só é usada se 'Modelos DeepSeek: por onde chamar' estiver em 'Direto na DeepSeek'.",
        "help_tech": "DEEPSEEK_API_KEY no .env também vale. Usada em services/deepseek_direto.py.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "api.typesafe_key", "type": "secret", "default": "",
        "label": "Chave TypeSafe AI",
        "help": "Chave para o Jev (Sistema 1 comercial de baixa latência e safety gatekeeper).",
        "help_tech": "Usado no System1JevClient para auditoria e triagem de baixa latência.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "llm.text_model", "type": "enum", "default": CONFIG.TEXT_MODEL,
        "enum": list(CONFIG.TEXT_MODELS), "enum_labels": CONFIG.MODEL_LABELS,
        "label": "Modelo de texto",
        "help": "Modelo de IA usado para resumos, temas, sugestões de timeline e a conversa do Welcome Hub, via OpenRouter. Padrão: DeepSeek V4.1 Flash (rápido e barato); DeepSeek V4 Pro entrega mais qualidade a um custo maior.",
        "help_tech": "Substitui CONFIG.TEXT_MODEL nas chamadas de rag, timeline_ai, summary, theme_engine e enrichment.",
        "category": "models_keys", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "llm.gemini_route", "type": "enum", "default": "auto",
        "enum": ["auto", "openrouter"],
        "enum_labels": {"auto": "Direto no Google, se houver chave", "openrouter": "Sempre pela OpenRouter"},
        "label": "Modelos Gemini: por onde chamar",
        "help": "Com a chave do Google cadastrada, visão, resumos, reescritas e detecção de objetos com modelos Gemini "
                "usam o seu crédito do AI Studio. Se o Google falhar, a chamada vai pela OpenRouter.",
        "help_tech": "services/gemini_direto.py. Chave recusada, saldo ou cota no fim pausam a rota direta por 10 min.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "llm.deepseek_route", "type": "enum", "default": "openrouter",
        "enum": ["openrouter", "direta"],
        "enum_labels": {"openrouter": "Pela OpenRouter", "direta": "Direto na DeepSeek, se houver chave"},
        "label": "Modelos DeepSeek: por onde chamar",
        "help": "Vale para resumos, reescritas e nomes. Direto na DeepSeek custa quase o mesmo, mas dobra de preço em dias úteis "
                "das 22h à 1h e das 3h às 7h (Brasília). Se ela falhar, a chamada vai pela OpenRouter.",
        "help_tech": "services/deepseek_direto.py. Chave recusada ou saldo no fim pausam a rota direta por 10 min.",
        "category": "models_keys", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "llm.text_reasoning", "type": "enum", "default": "none",
        "enum": ["none", "low", "medium", "high", "padrao"],
        "enum_labels": {"none": "Desligado (rápido e barato)", "low": "Baixo", "medium": "Médio",
                        "high": "Alto", "padrao": "Padrão de cada modelo"},
        "label": "Modelo de texto: raciocínio em resumos e reescritas",
        "help": "Quanto o modelo 'pensa' antes de escrever um resumo ou pôr os nomes numa descrição. "
                "Pensar é cobrado e gasta o limite da resposta: no padrão do DeepSeek, parte das "
                "descrições voltava vazia. Não afeta a conversa nem o agente de edição.",
        "help_tech": "reasoning.effort da OpenRouter em rewrite_description_llm e no resumo de vídeo "
                     "(ver raciocinio() em nlp/llm_text.py). Modelos Google e Anthropic usam 'low' "
                     "no lugar de 'none', que vários deles recusam.",
        "category": "models_keys", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "llm.vision_model", "type": "enum", "default": CONFIG.VISION_MODEL,
        "enum": list(CONFIG.VISION_MODELS), "enum_labels": CONFIG.MODEL_LABELS,
        "label": "Modelo de visão",
        "help": "Modelo de IA que descreve imagens (frames de B-roll e fotos de set). "
                "As opções ':free' não custam nada, mas têm limite de pedidos por dia "
                "da OpenRouter (1000/dia só se a conta já tiver US$10+ em compras "
                "acumuladas, senão 50/dia) e podem falhar com timeout sob carga — por "
                "isso o 'Modelo de reserva' abaixo existe.",
        "help_tech": "Substitui CONFIG.VISION_MODEL em analyze_video_vision/analyze_photo_vision.",
        "category": "models_keys", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "llm.vision_model_fallback", "type": "enum", "default": CONFIG.VISION_MODEL_FALLBACK,
        "enum": list(CONFIG.VISION_MODELS), "enum_labels": CONFIG.MODEL_LABELS,
        "label": "Modelo de visão: reserva",
        "help": "Entra em ação só depois que o modelo principal falhar 'Tentativas antes "
                "da reserva' vezes seguidas. Pensado para um modelo grátis como principal "
                "e um pago e confiável como rede de segurança.",
        "help_tech": "Usado em _call_vision_api após esgotar vision.max_retries no modelo primário.",
        "category": "models_keys", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "vision.max_retries", "type": "int", "default": CONFIG.VISION_MAX_RETRIES, "min": 1, "max": 5, "step": 1,
        "label": "Visão: tentativas antes da reserva",
        "help": "Quantas vezes tenta o modelo principal antes de cair para o modelo de reserva.",
        "help_tech": "Loop de retry em _call_vision_api.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "agent.model", "type": "enum", "default": CONFIG.AGENT_MODEL,
        "enum": list(CONFIG.AGENT_MODELS), "enum_labels": CONFIG.MODEL_LABELS,
        "label": "Modelo do Agente de Edição",
        "help": "Modelo de IA usado pelo agente que edita a timeline por comandos de chat.",
        "help_tech": "Default do payload do agente; pode ser sobreposto por requisição (agent_model).",
        "category": "models_keys", "level": "simple", "scope": "both", "requires_reprocess": False,
    },

    # -- Transcrição ----------------------------------------------------------
    {
        "key": "transcription.engine", "type": "enum", "default": "assemblyai_universal_35",
        "enum": ["assemblyai_universal_35", "nvidia_parakeet", "nvidia_canary", "whisper", "sensevoice", "deepgram_nova_3"],
        "enum_labels": {
            "assemblyai_universal_35": "AssemblyAI Universal-3.5 Pro (nuvem)",
            "nvidia_parakeet": "NVIDIA Parakeet TDT 0.6B v3 (local, CPU; não separa falantes)",
            "nvidia_canary": "NVIDIA Canary 1B v2 (local, CPU, lento; sem separar falantes por conta própria)",
            "whisper": "Whisper local (CPU; tamanho em 'Modelo do Whisper'; não separa falantes)",
            "sensevoice": "SenseVoice Small (local; só inglês, chinês, japonês, coreano, cantonês)",
            "deepgram_nova_3": "Deepgram Nova-3 (nuvem)",
        },
        "label": "Motor de Transcrição Primária",
        "help": "Motor de reconhecimento de fala. Os locais precisam do modelo baixado em Modelos locais; sem ele, a transcrição para com erro e instrução de download (apenas idioma sem suporte cai na AssemblyAI).",
        "help_tech": "Resolvido em src/transcription/motores.py (resolver_motores).",
        "category": "transcription", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "diarization.engine", "type": "enum", "default": "mesmo_motor",
        "enum": ["mesmo_motor", "nemotron_3_diarization", "pyannote_40", "none"],
        "enum_labels": {
            "mesmo_motor": "Do próprio motor de transcrição (AssemblyAI ou Deepgram)",
            "nemotron_3_diarization": "Nemotron 3 Diarization (local, CPU; até 8 falantes, fala sobreposta)",
            "pyannote_40": "pyannote 4 community-1 (local, CPU)",
            "none": "Sem separar falantes",
        },
        "label": "Motor de Diarização de Vozes",
        "help": "Separa e identifica quem está falando. Nemotron e pyannote rodam no computador e precisam do modelo baixado em Modelos locais.",
        "help_tech": "Resolvido em src/transcription/motores.py; valores antigos (assemblyai_universal_35) contam como mesmo_motor.",
        "category": "transcription", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "diarization.max_speakers", "type": "int", "default": 8, "min": 1, "max": 16, "step": 1,
        "label": "Número Máximo de Locutores",
        "help": "Limite superior de vozes distintas a procurar.",
        "help_tech": "speaker_options.max_speakers_expected da AssemblyAI (teto, não contagem exata).",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "asr.whisper_model", "type": "enum", "default": "large-v3-turbo",
        "enum": ["tiny", "base", "small", "medium", "large-v1", "large-v2", "large-v3", "large-v3-turbo",
                 "tiny.en", "base.en", "small.en", "medium.en",
                 "distil-small.en", "distil-medium.en", "distil-large-v2", "distil-large-v3", "distil-large-v3.5"],
        "label": "Modelo do Whisper",
        "help": "Tamanho do Whisper local: maior acerta mais e demora mais. Os terminados em .en e os distil só transcrevem inglês. Cada um é baixado em Modelos locais.",
        "help_tech": "Nome do faster-whisper (faster_whisper.utils._MODELS); só vale com o motor Whisper local.",
        "category": "transcription", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "asr.language", "type": "enum", "default": "pt",
        "enum": ["pt", "en", "es"],
        "label": "Idioma da transcrição",
        "help": "Idioma falado nos vídeos. Afeta apenas transcrições novas.",
        "help_tech": "language_code do aai.TranscriptionConfig.",
        "category": "transcription", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "asr.speaker_labels", "type": "bool", "default": True,
        "label": "Identificar falantes (diarização)",
        "help": "Separa automaticamente quem está falando (Falante A, Falante B...). Afeta apenas transcrições novas.",
        "help_tech": "speaker_labels do aai.TranscriptionConfig.",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "asr.entity_detection", "type": "bool", "default": True,
        "label": "Detectar nomes e lugares na fala",
        "help": "Marca nomes de pessoas, lugares e organizacoes ditos na entrevista. Ajuda a conferir grafia de nome proprio, que a transcricao costuma errar. Custa +$0,08 por hora de audio. Afeta apenas transcricoes novas.",
        "help_tech": "entity_detection do aai.TranscriptionConfig; resultado salvo em transcript_entity.",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "asr.vocabulary", "type": "bool", "default": True,
        "label": "Ensinar os nomes do projeto ao transcritor",
        "help": "Manda junto com o áudio os nomes de pessoas, apelidos e personagens do projeto, para saírem com a grafia certa. Vale na AssemblyAI (+US$ 0,05 por hora de áudio) e no Deepgram. Com qualquer motor, a grafia também é conferida depois, sem custo.",
        "help_tech": "nlp/vocabulario.py: keyterms_prompt (AssemblyAI) ou keyterm (Deepgram).",
        "category": "transcription", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "asr.parakeet_hotwords", "type": "bool", "default": False,
        "label": "Parakeet: usar hotwords de vocabulário (CPU pesada)",
        "help": "Desligado por padrão (greedy_search rápido). Ligado, ativa modified_beam_search com bpe.vocab para priorizar os nomes do projeto no Parakeet TDT — melhora grafia de nomes, mas tem alto custo em CPU.",
        "help_tech": "Ativa decoding_method='modified_beam_search', max_active_paths=4 e bpe.vocab gerado de tokens.txt em sherpa_worker.py.",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "asr.forced_aligner", "type": "enum", "default": "lcs_energia",
        "enum": ["lcs_energia", "ctc_ptbr"],
        "enum_labels": {
            "lcs_energia": "Híbrido LCS + energia acústica (rápido, sem download)",
            "ctc_ptbr": "Wav2Vec2 CTC Português BR (neural local; requer download em Modelos locais)",
        },
        "label": "Alinhamento forçado de palavras",
        "help": "Como os tempos das palavras são ajustados ao editar o texto de uma fala ou ao acionar Realinhar tempos. "
                "O modo híbrido LCS + energia (±80 ms) funciona imediatamente sem baixar nada; o modo neural Wav2Vec2 CTC "
                "usa o modelo opcional de Modelos locais (1,3 GB) e cai automaticamente para energia com aviso se não estiver baixado.",
        "help_tech": "Controla usar_neural=(valor == 'ctc_ptbr') nas chamadas a /api/video/{id}/edit-dialogue e /api/video/{id}/transcript/realign.",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "vocabulario.nunca_trocar", "type": "list", "default": [],
        "label": "Vocabulário: palavras que nunca devem ser trocadas",
        "help": "Lista de palavras ignoradas pela revisão automática de grafia e pelas sugestões de nomes suspeitos.",
        "help_tech": "Array JSON de strings consultado pelo motor de vocabulário (bloco 4G).",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "vad.energy_floor", "type": "float", "default": 250.0, "min": 50.0, "max": 1000.0, "step": 10.0,
        "label": "VAD: piso de energia",
        "help": "Sensibilidade mínima de volume para considerar que há fala num B-roll. Valores menores detectam falas mais baixas (mais transcrições).",
        "help_tech": "energy_threshold = max(piso, média*1.5) no detect_voice_activity_offline.",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "vad.speech_ratio_min", "type": "float", "default": 0.04, "min": 0.0, "max": 0.5, "step": 0.01,
        "label": "VAD: proporção mínima de fala",
        "help": "Fração mínima do vídeo com fala para o B-roll ser transcrito.",
        "help_tech": "speech_ratio > X no detect_voice_activity_offline.",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "vad.max_energy_min", "type": "float", "default": 350.0, "min": 50.0, "max": 2000.0, "step": 10.0,
        "label": "VAD: pico mínimo de energia",
        "help": "Volume de pico mínimo para o B-roll ser considerado com fala.",
        "help_tech": "max_energy > X no detect_voice_activity_offline.",
        "category": "transcription", "level": "pro", "scope": "both", "requires_reprocess": True,
    },

    # -- Objetos & Props ------------------------------------------------------
    {
        "key": "object.detector_engine", "type": "enum", "default": "none",
        "enum": ["gemini_spatial", "yolo_world", "owlv2", "grounding_dino", "florence_2", "dino_x", "none"],
        "enum_labels": {
            "gemini_spatial": "Gemini (nuvem, chave da OpenRouter)",
            "yolo_world": "YOLO-World v2 (local, CPU, rápido; notas baixas, use mínimo ~0,1)",
            "owlv2": "OWLv2 base (local, CPU)",
            "grounding_dino": "Grounding DINO tiny (local, CPU)",
            "florence_2": "Florence-2 base (local, CPU; sem confiança, marca toda classe pedida)",
            "dino_x": "DINO-X (nuvem; em teste: sem chave ainda)",
            "none": "Não detectar objetos",
        },
        "label": "Motor de Detecção de Props",
        "help": "Modelo que procura na imagem os objetos da lista de classes. Os locais rodam na CPU; baixe o modelo antes em Configurações > Modelos locais.",
        "help_tech": "src/vision/detectores.py; caixas no padrão canônico 0-1000.",
        "category": "objects_props", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "object.min_confidence", "type": "float", "default": 0.50, "min": 0.10, "max": 0.95, "step": 0.05,
        "label": "Confiança Mínima",
        "help": "Score mínimo para aceitar um objeto detectado.",
        "help_tech": "Filtro de probabilidade na detecção.",
        "category": "objects_props", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "object.classes_filter", "type": "string", "default": "camera,microfone boom,claquete,monitor,tripé,figurino,prop",
        "label": "Classes Alvo Padrão",
        "help": "Lista separada por vírgula de classes prioritárias para catalogação.",
        "help_tech": "Filtro de prompts zero-shot.",
        "category": "objects_props", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Visão & Resumos ------------------------------------------------------
    {
        "key": "audio.classificar_tipo", "type": "bool", "default": True,
        "label": "Classificar o tipo de som do material de áudio",
        "help": "Arquivo só de som (ou vídeo de imagem parada) ganha uma categoria de áudio: trilha, depoimento, locução, efeito, ambiente ou room tone. Local, na CPU, sem gastar crédito. Precisa do modelo PANNs Cnn10 (25 MB) em Modelos locais. Trilha, efeito, ambiente e room tone não vão para a transcrição.",
        "help_tech": "audio_classificador.classificar em PipelineService._analisar_material_audio; decisão em system1_decisao (tarefa 'tipo_de_som').",
        "category": "audio", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "triage.system1_enabled", "type": "bool", "default": True,
        "label": "Triagem Local (Sistema 1 - Laya)",
        "help": "Roda a Laya na CPU (~0,2 s por mídia, sem gastar crédito) antes da triagem por visão. Baixe antes em Configurações > Modelos locais (~650 MB).",
        "help_tech": "System1Service.evaluate_triage em analyze_video_vision; decisões em system1_decisao.",
        "category": "vision", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "triage.system1_mode", "type": "enum", "default": "sombra",
        "enum": ["sombra", "decide"],
        "enum_labels": {
            "sombra": "Sombra: só registra, a visão decide",
            "decide": "Decide: confiança acima do limiar pula a visão",
        },
        "label": "Modo da Triagem Local",
        "help": "Em sombra a Laya só é registrada para comparar e treinar. Em decide, quando ela está segura, a triagem por visão (que gasta crédito) não roda.",
        "help_tech": "modo gravado em system1_decisao.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "triage.jev_via", "type": "enum", "default": "typesafe",
        "enum": ["typesafe", "openrouter"],
        "label": "Jev: por onde chamar",
        "help": "TypeSafe (padrão) usa a chave e o crédito do TypeSafe, sempre na versão mais nova (a versão que respondeu fica registrada). OpenRouter usa a chave e o crédito da OpenRouter, na versão fixa jev-1.13, e informa o custo de cada chamada.",
        "help_tech": "openrouter: POST https://openrouter.ai/api/alpha/decisions, typesafe/jev-1.13. typesafe: POST https://api.typesafe.ai/v1/systemone, jev-latest.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "triage.system1_compare_jev", "type": "bool", "default": False,
        "label": "Comparar com o Jev (TypeSafe)",
        "help": "Manda a mesma pergunta ao Jev em nuvem e registra as duas respostas lado a lado. Gasta crédito do TypeSafe (ou da OpenRouter, uns US$ 0,00003 por mídia, se escolhida em Jev: por onde chamar).",
        "help_tech": "Ver triage.jev_via. Decisões em system1_decisao (motor jev-1.13 ou jev-latest).",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "triage.escalation_threshold", "type": "float", "default": 0.88, "min": 0.50, "max": 0.98, "step": 0.02,
        "label": "Limiar de Confiança da Triagem Local",
        "help": "No modo decide, abaixo deste valor a triagem por visão decide. A Laya sem treino costuma ficar abaixo.",
        "help_tech": "Compara com answers.categoria.confidence da Laya.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "vision.frame_interval", "type": "int", "default": 10, "min": 2, "max": 60, "step": 1,
        "label": "Intervalo entre frames analisados (s)",
        "help": "A cada quantos segundos a IA analisa um frame do B-roll. Menor = mais detalhe e mais custo. Afeta apenas análises novas.",
        "help_tech": "Substitui CONFIG.FRAME_INTERVAL na extração de frames para visão.",
        "category": "vision", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "context.script_block_enabled", "type": "bool", "default": False,
        "label": "Injetar universo do roteiro nas análises",
        "help": "Inclui um resumo curto (logline + personagens/locações/objetos confirmados na curadoria do roteiro) nos prompts de triagem e visão, como referência de nomes — nunca afirma que o material É uma cena do filme. Desligado até você validar numa reanálise A/B que ajuda mais do que confunde.",
        "help_tech": "_script_context_block() em prompt_templates.py, injetado via context_block em get_triage_prompt/get_vision_prompt (get_photo_vision_prompt herda via get_vision_prompt, sem duplicar).",
        "category": "vision", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "context.script_block_max_chars", "type": "int", "default": 6000, "min": 1000, "max": 12000, "step": 500,
        "label": "Roteiro: tamanho máximo do bloco de contexto",
        "help": "Teto de caracteres do resumo do roteiro injetado nas análises (~1,5-2k tokens no valor padrão). Menor = mais barato por chamada, mas cita menos personagens/locações.",
        "help_tech": "Corte por prioridade (mention_count) em _script_context_block(); corte duro final nunca corta no meio de uma linha.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "vision.use_segments", "type": "bool", "default": True,
        "label": "Visão: usar segmentação real (shots/beats)",
        "help": "Analisa 1 frame por trecho detectado (corte ou mudança visual) em vez do relógio fixo. Menos chamadas de API e janelas de busca precisas.",
        "help_tech": "analyze_video_vision usa segment_video() sobre o proxy; frame_interval vira só o teto de frames.",
        "category": "vision", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.detect_threshold", "type": "float", "default": 27.0, "min": 5.0, "max": 60.0, "step": 1.0,
        "label": "Segmentação: sensibilidade a cortes",
        "help": "Menor = mais cortes detectados (mais sensível). O padrão 27 funciona para a maioria do material.",
        "help_tech": "threshold do ContentDetector do PySceneDetect.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.keyframe_cut_min_diff", "type": "float", "default": 8.0, "min": 0.0, "max": 40.0, "step": 1.0,
        "label": "Segmentação: conferir cortes colados na compressão",
        "help": "O vídeo comprimido renova o grão da imagem de tempos em tempos, e isso pode parecer um corte. Um corte nesse ponto só vale se a imagem mudar de verdade. Maior = descarta mais; 0 = desliga a conferência e aceita todos os cortes.",
        "help_tech": "diferença média (0–255) entre miniaturas 32×18 em cinza, no quadro antes e depois de cada corte que cai num quadro-chave (ffprobe). Falsos medidos <= ~6; cortes reais >= 30.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.min_beat_shot_s", "type": "int", "default": 20, "min": 5, "max": 120, "step": 5,
        "label": "Segmentação: duração mín. p/ dividir em beats (s)",
        "help": "Planos mais longos que isso são subdivididos quando o conteúdo visual muda (câmera na mão, plano-sequência).",
        "help_tech": "min_beat_shot_s do detect_beats em segmentation.py.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.beat_embedder", "type": "enum", "default": "hsv", "enum": ["hsv", "clip"],
        "label": "Segmentação: método de deriva dos beats",
        "help": "Como medir a mudança visual dentro de planos longos. 'hsv' (cor) é rápido na CPU e é o padrão; 'clip' (IA visual) é mais preciso, porém bem mais lento. Você pode reanalisar um vídeo específico com CLIP sob demanda no inspetor.",
        "help_tech": "Escolhe o embed_fn do detect_beats: histograma HSV (local barato) ou ImageSearch.embed_frame_bgr (CLIP CPU).",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.beat_drift_threshold", "type": "float", "default": 0.35, "min": 0.05, "max": 0.9, "step": 0.05,
        "label": "Segmentação: deriva visual p/ novo beat",
        "help": "Quanto o visual precisa mudar para abrir um novo trecho dentro do mesmo plano. Menor = mais beats.",
        "help_tech": "Distância cosseno ao centróide corrente (limiar calibrado para HSV; com CLIP costuma pedir valor menor).",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.beat_sample_interval_s", "type": "float", "default": 1.5, "min": 0.5, "max": 5.0, "step": 0.5,
        "label": "Segmentação: intervalo de amostragem dos beats (s)",
        "help": "A cada quantos segundos um frame é amostrado para medir a deriva visual dentro de planos longos.",
        "help_tech": "sample_interval_s do detect_beats (processo local, sem custo de API).",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.min_keyframe_gap_s", "type": "float", "default": 2.0, "min": 0.0, "max": 15.0, "step": 0.5,
        "label": "Segmentação: distância mínima entre keyframes (s)",
        "help": "Keyframes mais próximos que isso são fundidos, evitando frames quase idênticos de cortes rápidos. 0 = não funde nada.",
        "help_tech": "min_gap do _plan_keyframes: dedup temporal após fatiar segmentos longos por vision.frame_interval.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.motion_enabled", "type": "bool", "default": False,
        "label": "Segmentação: classificar movimento de câmera",
        "help": "Rotula cada trecho como estável (tripé ou mão firme), na mão, provável deslocamento ou provável REC sem querer (movimento caótico). Desligado por padrão porque o fluxo óptico é lento na CPU; ligue quando quiser as facetas de movimento.",
        "help_tech": "classify_motion (fluxo óptico esparso LK, até 10 pares por trecho; regras calibradas em 21/12/2026) grava motion_label em media_segment: static|handheld|walk|chaotic.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "segment.motion_max_pairs", "type": "int", "default": 10, "min": 2, "max": 60, "step": 1,
        "label": "Segmentação: pares de quadros por trecho no movimento",
        "help": "Quantos pares de quadros o detector de movimento mede em cada trecho. 10 é o padrão leve para computador sem placa de vídeo; numa máquina mais forte, valores maiores medem o movimento mais de perto (60 chega perto de quadro a quadro). Os limites foram calibrados com 10.",
        "help_tech": "max_pares de motion_signals/classify_motion; o espaçamento entre pares é 0,5 s x 10 / max_pares. Regras de classify_motion_signals calibradas com 10 em 21/12/2026.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "analysis.effort_overrides", "type": "string", "default": "", "json_map": "effort_overrides",
        "label": "Análise: esforço por categoria (JSON)",
        "help": 'Quanto de análise cara cada tipo de material recebe. Vazio = padrão: cena/bastidor/depoimento/evento recebem análise completa; teste/terceiros/documento recebem 1 frame por plano; convivio recebe só 2 frames (e material marcado como fora do projeto também). Categoria incerta sempre recebe a completa. Para mudar, escreva um JSON como {"convivio": "completo", "terceiros": "triagem"}. Esforços válidos: completo | reduzido | triagem.',
        "help_tech": "Override do DEFAULT_EFFORT_BY_CATEGORY em analysis_policy.py; get_profile() controla beats, piso de cobertura e teto de keyframes em analyze_video_vision.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "clip.shot_scale_enabled", "type": "bool", "default": True,
        "label": "Escala de plano automática (CLIP)",
        "help": "Classifica cada quadro/foto por escala de plano (close, plano médio, plano geral...) usando o CLIP local. Custo zero de API; vira filtro na busca.",
        "help_tech": "ShotScaleClassifier (zero-shot, ensemble de prompts) chamado em ImageSearch.index_video_keyframe/index_photo; rótulo vai no payload Qdrant e em media_segment.shot_scale. Backfill: POST /api/project/{id}/facets/backfill-shot-scale.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "triage.feedback_examples", "type": "int", "default": 6, "min": 0, "max": 12, "step": 1,
        "label": "Triagem: exemplos de correções (few-shot)",
        "help": "Quantas correções manuais recentes de categoria entram nos prompts de triagem como exemplos do que a IA errou neste projeto. 0 desliga.",
        "help_tech": "_triage_feedback_block() em prompt_templates.py; consome triage_feedback (gravada pelo PATCH /api/{video|photo}/{id}/category do E2.C2). Vale para o prompt 'triage' (vídeos) e para o sufixo de triagem do get_photo_vision_prompt (fotos).",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "triage.min_confidence", "type": "float", "default": 0.55, "min": 0.0, "max": 1.0, "step": 0.05,
        "label": "Triagem: confiança mínima",
        "help": "Confiança mínima da IA de triagem para definir automaticamente o tipo do vídeo (entrevista/b-roll) a partir da categoria detectada.",
        "help_tech": "Limiar usado em PipelineService.triage_video para derivar video_type de 'unknown'. Com confiança >= 0.8 a triagem pode corrigir tipos definidos por nome de arquivo.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "vision.temperature", "type": "float", "default": 0.2, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Visão: criatividade (temperature)",
        "help": "Quanto maior, mais criativa (e menos previsível) a descrição das imagens.",
        "help_tech": "temperature do payload da chamada de visão.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "vision.timeout", "type": "int", "default": 20, "min": 5, "max": 180, "step": 5,
        "label": "Visão: timeout (s)",
        "help": "Tempo máximo de espera por análise de cada imagem.",
        "help_tech": "timeout do requests.post da visão.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "vision.max_tokens", "type": "int", "default": 800, "min": 100, "max": 4000, "step": 100,
        "label": "Visão: teto de tokens da resposta",
        "help": "Limite de tamanho da descrição gerada pela IA. Uma descrição curta cabe em poucas centenas de tokens.",
        "help_tech": "max_tokens do payload da chamada de visão. Sem isso, a OpenRouter reserva "
                      "crédito contra o teto de saída do MODELO inteiro (65k+ nos modelos Gemini Flash) "
                      "para cada chamada, e recusa com 402 mesmo havendo saldo real de sobra para o "
                      "uso de fato (achado em 17/07 — 66 triagens recusadas por falta de crédito "
                      "com a conta ainda com saldo).",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "summary.temperature", "type": "float", "default": 0.3, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Resumos: criatividade (temperature)",
        "help": "Criatividade da IA ao gerar descrição, sumário e tags dos vídeos.",
        "help_tech": "temperature do generate_video_summary.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "summary.timeout", "type": "int", "default": 30, "min": 5, "max": 300, "step": 5,
        "label": "Resumos: timeout (s)",
        "help": "Tempo máximo de espera pela geração de resumo de cada vídeo.",
        "help_tech": "timeout do requests.post do summary.",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "summary.transcript_max_chars", "type": "int", "default": 200000, "min": 2000, "max": 400000, "step": 1000,
        "label": "Resumos: máx. de caracteres enviados",
        "help": "Limite de texto da fala (e, à parte, da descrição dos quadros) enviado à IA por resumo. O padrão comporta mais de 3 horas de entrevista; acima dele vai uma amostra do vídeo inteiro, não só o começo. Uma entrevista de 1 hora custa menos de US$ 0,01.",
        "help_tech": "PipelineService._caber() em montar_resumo().",
        "category": "vision", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Timeline & Sugestões -------------------------------------------------
    {
        "key": "export.worker_python", "type": "string", "default": "",
        "label": "Exportação: Python do worker OTIO",
        "help": "Caminho do python.exe usado para exportar OTIO/XML/EDL quando o Python principal não tem o opentimelineio. Vazio = detectar automaticamente em data/venv312.",
        "help_tech": "Override de _resolve_worker_python() em otio_export.py. O worker roda 'python -m src.export.otio_export' num venv 3.12 (o opentimelineio 0.18.1 não tem wheel cp314; verificado em 19/07/2026).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "timeline.max_suggestions", "type": "int", "default": 5, "min": 1, "max": 10, "step": 1,
        "label": "Nº máximo de sugestões",
        "help": "Quantas edições a IA propõe de cada vez na pista de sugestões (ghost clips).",
        "help_tech": "Trunca validated[:N] no TimelineAIService.suggest.",
        "category": "timeline", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.default_persona", "type": "enum", "default": "diretora",
        "enum": ["montadora", "diretora", "sound_designer", "colorista"],
        "label": "Persona padrão",
        "help": "Estilo de olhar da IA pré-selecionado ao pedir sugestões de timeline.",
        "help_tech": "Fallback quando a persona enviada não existe em TIMELINE_PERSONAS.",
        "category": "timeline", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.temperature", "type": "float", "default": 0.4, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Sugestões: criatividade (temperature)",
        "help": "Quanto maior, mais ousadas as sugestões de corte.",
        "help_tech": "temperature do TimelineAIService.suggest.",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.timeout", "type": "int", "default": 60, "min": 10, "max": 300, "step": 5,
        "label": "Sugestões: timeout (s)",
        "help": "Tempo máximo de espera pelas sugestões da IA.",
        "help_tech": "timeout do requests.post do suggest.",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.max_candidate_videos", "type": "int", "default": 25, "min": 5, "max": 100, "step": 5,
        "label": "Máx. de vídeos candidatos",
        "help": "Quantos vídeos da biblioteca a IA considera ao sugerir inserções. Mais = melhor cobertura e mais custo.",
        "help_tech": "MAX_CANDIDATE_VIDEOS no build_candidates_context.",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.max_candidate_photos", "type": "int", "default": 15, "min": 0, "max": 60, "step": 5,
        "label": "Máx. de fotos candidatas",
        "help": "Quantas fotos de set a IA considera ao sugerir inserções.",
        "help_tech": "MAX_CANDIDATE_PHOTOS no build_candidates_context.",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.max_frames_per_clip", "type": "int", "default": 8, "min": 1, "max": 30, "step": 1,
        "label": "Máx. de frames descritos por clipe",
        "help": "Quantas descrições visuais por clipe entram no contexto enviado à IA.",
        "help_tech": "MAX_FRAMES_PER_CLIP no build_timeline_context.",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.min_gap_s", "type": "float", "default": 3.0, "min": 0.5, "max": 30.0, "step": 0.5,
        "label": "Lacuna mínima de cobertura (s)",
        "help": "Duração mínima de fala sem B-roll por cima para a IA apontar como lacuna a preencher.",
        "help_tech": "Filtro (g1-g0) >= X nas lacunas do build_timeline_context (e analyze_coverage do agente).",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "timeline.photo_default_duration", "type": "float", "default": 5.0, "min": 0.5, "max": 30.0, "step": 0.5,
        "label": "Duração padrão de foto (s)",
        "help": "Quanto tempo uma foto ocupa na timeline quando inserida sem duração definida.",
        "help_tech": "Substitui CONFIG.PHOTO_DEFAULT_DURATION.",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Timeline: motor de render de vídeo (plano de exportação de vídeo, não versionado,
    #    seção 9; dono = pacote D). Defaults = comportamento acordado no plano;
    #    os pacotes A/B/C leem estas chaves via SettingsService em vez de
    #    hardcode -- mesma disciplina das chaves de áudio. requires_reprocess
    #    é False em todas: afetam só renders futuros, nunca análise existente.
    {
        "key": "render.output_dir", "type": "string", "default": "data/exports/renders",
        "label": "Render de vídeo: pasta de destino",
        "help": "Onde ficam os vídeos exportados da timeline (rascunhos e finais). Você pode escolher outra pasta em cada exportação; esta aqui é a padrão, já selecionada ao abrir a janela.",
        "help_tech": "Pasta relativa é ancorada na raiz do app (CONFIG.BASE_DIR), como as demais de data/. O preflight devolve o caminho resolvido e o nome sugerido <timeline>_<aaaa-mm-dd_hhmm>.<ext>; a mesma pasta abriga o registro .ultimo_<timeline_id>.json lido por GET .../render/ultimo. Escopo global de propósito: é caminho desta máquina.",
        "category": "timeline", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "render.threads", "type": "int", "default": 0, "min": 0, "max": 64, "step": 1,
        "label": "Render: núcleos usados pelo ffmpeg",
        "help": "Quantos núcleos do processador o ffmpeg pode gastar durante um render de vídeo. Em 0 (padrão) ele usa o que houver e termina mais rápido; um número menor deixa a máquina mais livre para você continuar trabalhando enquanto renderiza.",
        "help_tech": "Vira -threads na linha do ffmpeg montada por comando.py/execucao.py (pacote C); 0 omite a flag (comportamento atual: o próprio ffmpeg distribui por frame-threading).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "render.segment_max_clips", "type": "int", "default": 40, "min": 5, "max": 1000, "step": 5,
        "label": "Render: dividir em pedaços a partir de (clipes)",
        "help": "Timelines muito longas são renderizadas em pedaços e depois emendados num arquivo só, para uma falha no fim não perder tudo que já foi renderizado. Este é o número de clipes a partir do qual isso acontece.",
        "help_tech": "Primeiro gatilho da segmentação do §4.2 do plano: acima disso o filter_complex é fatiado e os segmentos emendados com -f concat -c copy (parâmetros idênticos tornam a cópia segura). Um filter_complex cresce ~8 nós por clipe.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "render.segment_max_seconds", "type": "float", "default": 90.0, "min": 10.0, "max": 3600.0, "step": 10.0,
        "label": "Render: dividir em pedaços a partir de (segundos)",
        "help": "O mesmo critério do ajuste acima, medido em duração: trechos mais longos que isto viram mais de um pedaço no render. Vale o primeiro gatilho que acontecer (clipes OU segundos).",
        "help_tech": "Segundo gatilho (OU) da segmentação do §4.2; mede a duração efetiva da faixa pedida (full ou IN-OUT após resolver contra a duração da sequência).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "render.draft_height", "type": "int", "default": 540, "min": 144, "max": 2160, "step": 1,
        "label": "Rascunho: altura do vídeo (pixels)",
        "help": "Tamanho dos vídeos de prévia (rascunho). O padrão de 540 linhas é leve e rápido — bom para conferir cortes, cor e som antes de mandar o master, que ignora este ajuste e sai na resolução da timeline.",
        "help_tech": "Altura alvo do scale no rascunho; largura derivada preservando o aspecto width/height do sequence_json. O master não lê esta chave (§2 do plano: rascunho pelo mesmo grafo, parâmetros mais baratos).",
        "category": "timeline", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "render.draft_crf", "type": "int", "default": 30, "min": 0, "max": 51, "step": 1,
        "label": "Rascunho: qualidade (CRF)",
        "help": "Qualidade do vídeo de prévia. Número menor = melhor imagem e arquivo maior. Rascunho é para conferir, não para entregar: 30 já mostra tudo com arquivos pequenos e rápidos de gerar.",
        "help_tech": "-crf passado ao encoder H.264 no rascunho (pacote C); o grafo de filtros é o mesmo do master, muda apenas resolução e bitrate.",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "render.master_crf", "type": "int", "default": 18, "min": 0, "max": 51, "step": 1,
        "label": "Master: qualidade final (CRF)",
        "help": "Qualidade do arquivo final. Número menor = melhor imagem e arquivo maior. 18 é praticamente indistinguível do original; se precisar de arquivos menores, 23 reduz bastante o tamanho com perda quase invisível.",
        "help_tech": "-crf do encoder H.264 no master (libx264 ou equivalente por hardware quando resolve_encoder_pipeline escolher caminho HW); consumido pelo comando.py/execucao.py do pacote C.",
        "category": "timeline", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "render.audio_bitrate", "type": "int", "default": 192, "min": 64, "max": 512, "step": 32,
        "label": "Master: qualidade do som (kbps)",
        "help": "Qualidade do som no arquivo final, em kilobits por segundo. O padrão de 192 kbps já é transparência prática para voz e música; números maiores ocupam mais espaço sem diferença que se ouça.",
        "help_tech": "-b:a do AAC no mux final do render; lido pelo pacote C (comando/execucao). O mute_audio do pedido zera a faixa de áudio independentemente deste valor.",
        "category": "timeline", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "render.supersample_kenburns", "type": "int", "default": 2, "min": 1, "max": 4, "step": 1,
        "label": "Ken Burns: suavização do zoom (superamostragem)",
        "help": "Panorâmicas sobre fotos podem tremer quando o zoom é lento. Este fator desenha a foto maior antes de animar a janela de corte, tirando o tremor. 2 é o equilíbrio padrão; 1 desliga (mais rápido, pode tremer); valores maiores custam mais memória.",
        "help_tech": "Fator de supersampling antes do crop com expressões em t (§3.4 do plano): escala interna W*f x H*f para eliminar a quantização em pixel inteiro do zoompan/crop direto. Só afeta clipes type=photo com ken_burns ativo (regra P6).",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "render.allow_proxy_fallback", "type": "bool", "default": False,
        "label": "Permitir master usando proxy quando o original não estiver acessível",
        "help": "Se o HD dos arquivos originais estiver desconectado na hora de exportar o master, permite usar as versões leves (proxies) em vez de recusar. A saída vem com aviso e marca no nome do arquivo. Deixe desligado para garantir que o master saia sempre dos originais.",
        "help_tech": "Default do allow_proxy_fallback do POST .../render. false = preflight lista os órfãos e a rota recusa com 400 (decisão do plano: nunca cair calado para proxy); true = segue em proxy com marca no nome e aviso explícito. O checkbox do modal autoriza por export sem alterar este default.",
        "category": "timeline", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "render.audio_cadeia", "type": "enum", "default": "auto",
        "enum": ["auto", "navegador", "ffmpeg"],
        "enum_labels": {
            "auto": "Automático (navegador quando validado)",
            "navegador": "Navegador (mesmo grafo do player)",
            "ffmpeg": "FFmpeg (reserva local)",
        },
        "label": "Áudio do export: motor de EQ e dinâmica",
        "help": "Define como clipes com gate ou compressor são processados na exportação. No modo Automático, usa o mesmo motor de áudio do player no navegador quando validado; 'FFmpeg' força o processamento clássico sem navegador.",
        "help_tech": "Controla cadeia_audio.montar_cadeias: 'auto' usa navegador quando AUDIO_NAVEGADOR_PARIDADE_MEDIDA=True; 'navegador' força o uso da página OfflineAudioContext; 'ffmpeg' mantém o grafo FFmpeg como reserva.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    # -- Legendas Profissionais (Estágio 4B / Frente C) -----------------------
    {
        "key": "legendas.max_cpl", "type": "int", "default": 42, "min": 24, "max": 60, "step": 1,
        "label": "Legendas: máx. caracteres por linha",
        "help": "Limite padrão de caracteres por linha no modo clássico (streaming/cinema: 42).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.max_linhas", "type": "int", "default": 2, "min": 1, "max": 3, "step": 1,
        "label": "Legendas: máx. linhas por legenda",
        "help": "Quantidade máxima de linhas exibidas simultaneamente no modo clássico.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.max_cps", "type": "int", "default": 17, "min": 10, "max": 28, "step": 1,
        "label": "Legendas: ritmo máx. PT/ES (car./s)",
        "help": "Velocidade máxima confortável de leitura para português e espanhol (aviso acima do limite; erro acima de 20).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.max_cps_en", "type": "int", "default": 20, "min": 12, "max": 30, "step": 1,
        "label": "Legendas: ritmo máx. inglês (car./s)",
        "help": "Velocidade máxima de leitura para faixas em inglês.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.dur_min_s", "type": "float", "default": 0.833, "min": 0.4, "max": 2.0, "step": 0.05,
        "label": "Legendas: duração mínima (s)",
        "help": "Permanência mínima na tela (5/6 s = 20 quadros a 24 fps).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.dur_max_s", "type": "float", "default": 7.0, "min": 3.0, "max": 10.0, "step": 0.5,
        "label": "Legendas: duração máxima (s)",
        "help": "Permanência máxima de uma única legenda na tela.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.intervalo_quadros", "type": "int", "default": 2, "min": 1, "max": 6, "step": 1,
        "label": "Legendas: intervalo mínimo (quadros)",
        "help": "Folga mínima entre uma legenda e a seguinte na mesma pista.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.pausa_dura_s", "type": "float", "default": 0.8, "min": 0.2, "max": 3.0, "step": 0.1,
        "label": "Legendas: pausa que fecha bloco (s)",
        "help": "Silêncio entre palavras que força a abertura de um novo bloco de legenda.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.pre_roll_quadros", "type": "int", "default": 1, "min": 0, "max": 4, "step": 1,
        "label": "Legendas: antecipação na entrada (quadros)",
        "help": "Quantos quadros antes da voz a legenda entra (padrão profissional: 1 quadro).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.pos_roll_s", "type": "float", "default": 0.35, "min": 0.0, "max": 1.0, "step": 0.05,
        "label": "Legendas: folga após fim da fala (s)",
        "help": "Tempo extra que a legenda permanece após o término da última palavra.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.emenda_buraco_s", "type": "float", "default": 0.5, "min": 0.0, "max": 1.5, "step": 0.05,
        "label": "Legendas: emendar buracos curtos (s)",
        "help": "Fecha lacunas menores que este valor para evitar piscadas entre legendas consecutivas.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.snap_cortes", "type": "bool", "default": True,
        "label": "Legendas: colar nos cortes de vídeo",
        "help": "Ajusta automaticamente entradas e saídas próximas aos cortes das pistas de vídeo.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.desviar_gcs", "type": "bool", "default": True,
        "label": "Legendas: subir para o topo durante GCs",
        "help": "Move a legenda para o topo (8%) quando houver um Lower Third (GC) na mesma janela.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.dialogo_travessao", "type": "bool", "default": True,
        "label": "Legendas: diálogo com travessão em sobreposição",
        "help": "Usa '- fala A / - fala B' quando duas falas curtas se sobrepõem e cabem em 2 linhas.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.descartar_migalhas_corte", "type": "bool", "default": True,
        "label": "Legendas: descartar migalhas de corte (1–2 palavras)",
        "help": "Descarta sobras incompletas de 1–2 palavras coladas em corte de vídeo abaixo da duração mínima (frases terminadas em .?! são preservadas).",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.dinamico_max_palavras", "type": "int", "default": 4, "min": 1, "max": 8, "step": 1,
        "label": "Legendas dinâmicas: máx. palavras",
        "help": "Quantidade máxima de palavras por grupo no modo karaokê.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.dinamico_pausa_s", "type": "float", "default": 0.15, "min": 0.05, "max": 1.0, "step": 0.05,
        "label": "Legendas dinâmicas: pausa de fechamento (s)",
        "help": "Pausa mínima que encerra o grupo no modo karaokê.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.filtrar_alucinacao", "type": "bool", "default": True,
        "label": "Legendas: filtrar alucinação no silêncio final",
        "help": "Remove (reversivelmente na prévia) palavras que começam no silêncio final do arquivo.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.auditar_voz", "type": "bool", "default": True,
        "label": "Legendas: auditar sincronia na onda de voz",
        "help": "Detecta inícios adiantados (+12 dB) e fins esticados (>1,2 s) marcando como CONFIRMAR.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.silencio_db", "type": "float", "default": -35.0, "min": -60.0, "max": -15.0, "step": 1.0,
        "label": "Legendas: limiar de silêncio (dB)",
        "help": "Limiar usado pelo silencedetect do FFmpeg para detectar silêncio final.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.silencio_min_s", "type": "float", "default": 0.6, "min": 0.2, "max": 3.0, "step": 0.1,
        "label": "Legendas: duração mín. do silêncio final (s)",
        "help": "Duração mínima do silêncio final para acionar o filtro de alucinação.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.preset_classico", "type": "str", "default": "subtitle_documentario",
        "label": "Legendas: preset clássico padrão",
        "help": "ID do preset visual aplicado às legendas geradas no modo clássico.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.preset_dinamico", "type": "str", "default": "subtitle_dinamica_palavra",
        "label": "Legendas: preset dinâmico padrão",
        "help": "ID do preset visual aplicado às legendas geradas no modo karaokê.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.srt_ao_lado", "type": "bool", "default": True,
        "label": "Legendas: salvar SRT ao lado do OTIO/XML",
        "help": "Quando ativo, gera <nome>_legendas.srt junto da exportação OTIO/XML se houver legendas.",
        "category": "timeline", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "legendas.regras_estilo_desativadas", "type": "list", "default": [],
        "label": "Legendas: regras de estilo desativadas",
        "help": "IDs de regras de estilo padrão desligadas pelo usuário ou projeto.",
        "help_tech": "Array JSON de IDs aplicado antes de compilarRegrasEstilo() (bloco 4G).",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "legendas.regras_estilo_ativadas", "type": "list", "default": [],
        "label": "Legendas: regras de estilo opcionais ativadas",
        "help": "IDs de regras de estilo opcionais (como palavra_repetida_asr ou ne_duplicado) ligadas manualmente.",
        "help_tech": "Array JSON de IDs aplicado antes de compilarRegrasEstilo() (bloco 4G).",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "legendas.regras_estilo_extras", "type": "list", "default": [],
        "label": "Legendas: regras de estilo customizadas",
        "help": "Lista de regras de substituição extras adicionadas pelo usuário ou projeto.",
        "help_tech": "Array JSON de objetos {id, de, para, ...} consumido por compilarRegrasEstilo() (bloco 4G).",
        "category": "timeline", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Agente & Chat --------------------------------------------------------
    {
        "key": "agent.max_steps", "type": "int", "default": 8, "min": 1, "max": 25, "step": 1,
        "label": "Agente: máx. de passos",
        "help": "Quantas ações em sequência o agente pode executar por comando. Mais passos = tarefas mais complexas e mais custo.",
        "help_tech": "max_steps do loop de function-calling do chat_with_agent.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "agent.temperature", "type": "float", "default": 0.3, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Agente: criatividade (temperature)",
        "help": "Criatividade do agente de edição. Valores baixos deixam as ações mais previsíveis.",
        "help_tech": "temperature do payload do agente.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "agent.timeout", "type": "int", "default": 40, "min": 10, "max": 300, "step": 5,
        "label": "Agente: timeout por passo (s)",
        "help": "Tempo máximo de espera por cada passo do agente.",
        "help_tech": "timeout do requests.post no loop do agente.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "agent.history_window", "type": "int", "default": 6, "min": 0, "max": 30, "step": 1,
        "label": "Agente: janela de histórico",
        "help": "Quantas mensagens anteriores do chat o agente relembra a cada comando.",
        "help_tech": "history[-N:] no chat_with_agent.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "agent.jev_audit", "type": "bool", "default": False,
        "label": "Agente: segunda opinião do Jev nos cortes",
        "help": "Antes de mostrar uma proposta que remove ou substitui trechos, pergunta ao Jev (TypeSafe) se sai fala importante. Só pode subir o alerta, nunca baixar. Gasta crédito do TypeSafe.",
        "help_tech": "System1Service.auditar_cortes_jev; resultado em safety_audit['jev'].",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "chat.temperature", "type": "float", "default": 0.5, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Chat: criatividade (temperature)",
        "help": "Criatividade das respostas do assistente de chat (RAG).",
        "help_tech": "temperature do RAGService.chat.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "chat.timeout", "type": "int", "default": 30, "min": 5, "max": 300, "step": 5,
        "label": "Chat: timeout (s)",
        "help": "Tempo máximo de espera por resposta do chat.",
        "help_tech": "timeout do requests.post do RAGService.chat.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "chat.history_window", "type": "int", "default": 8, "min": 0, "max": 30, "step": 1,
        "label": "Chat: janela de histórico",
        "help": "Quantas mensagens anteriores o chat relembra em cada resposta.",
        "help_tech": "history[-N:] no RAGService.chat.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "chat.search_limit", "type": "int", "default": 15, "min": 3, "max": 50, "step": 1,
        "label": "Chat: resultados de busca no contexto",
        "help": "Quantos trechos do acervo são buscados para embasar cada resposta do chat.",
        "help_tech": "limit do search_hybrid no RAGService.chat.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "chat.categorize_temperature", "type": "float", "default": 0.3, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Categorização de busca: temperature",
        "help": "Criatividade da IA ao agrupar resultados de busca em categorias.",
        "help_tech": "temperature do categorize_results_with_llm.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "chat.categorize_timeout", "type": "int", "default": 20, "min": 5, "max": 120, "step": 5,
        "label": "Categorização de busca: timeout (s)",
        "help": "Tempo máximo de espera pela categorização dos resultados de busca.",
        "help_tech": "timeout do categorize_results_with_llm.",
        "category": "agent_chat", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Temas & Busca --------------------------------------------------------
    {
        "key": "clip.enabled", "type": "bool", "default": True,
        "label": "Busca visual local (CLIP)",
        "help": "Indexa keyframes e fotos com um modelo visual local: busca por conceito de imagem ('contraluz na janela') sem custo de API. Usa ~1GB de RAM quando ativo.",
        "help_tech": "Liga a indexação em capiau_images (ImageSearch) e a fusão visual no search_hybrid.",
        "category": "themes_search", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "burst.enabled", "type": "bool", "default": True,
        "label": "Agrupar rajadas de fotos",
        "help": "Fotos quase idênticas tiradas em sequência viram um grupo: a IA analisa só uma e as demais herdam a descrição. Uma rajada de 20 fotos custa 1 chamada em vez de 20. Todas continuam visíveis na biblioteca.",
        "help_tech": "Liga o group_photo_bursts (CLIP local) no analyze-all-vision; grava photo.burst_group_id.",
        "category": "themes_search", "level": "simple", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "burst.similarity_threshold", "type": "float", "default": 0.91, "min": 0.80, "max": 0.999, "step": 0.005,
        "label": "Rajadas: similaridade mínima",
        "help": "Quão parecidas duas fotos precisam ser para entrarem na mesma rajada. Menor = agrupa mais (e arrisca juntar fotos diferentes); maior = só quadros praticamente idênticos.",
        "help_tech": "Cosseno mínimo entre embeddings CLIP da foto e da líder do grupo corrente. Padrão 0,91 (era 0,80), medido em 26/12/2026 nas 1.424 fotos de MONSTRO (docs/planos/REVISAO_CATEGORIAS.md, seção 10): junta 26% das fotos e a descrição herdada não serve em cerca de 2% delas; em 0,80 seriam 17%. Foto sem data usa no mínimo LIMIAR_SEM_DATA, em burst_service.py.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "burst.time_window_s", "type": "int", "default": 30, "min": 0, "max": 600, "step": 5,
        "label": "Rajadas: janela de tempo (s)",
        "help": "Intervalo máximo entre duas fotos da mesma pasta para que possam formar uma rajada. 0 = ignora o tempo e agrupa só por semelhança visual. Foto sem data é agrupada pelo número do arquivo e por uma semelhança de no mínimo 0,91 (0,95 se o nome não tiver numeração).",
        "help_tech": "Diferença máxima entre a hora da foto e a da líder do grupo (photo.recorded_at; na falta, EXIF ou mtime do original); 0 desliga o critério temporal.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "burst.max_group_size", "type": "int", "default": 10, "min": 2, "max": 200, "step": 1,
        "label": "Rajadas: tamanho máximo do grupo",
        "help": "Teto de fotos por rajada. Atingido o limite, a próxima foto abre um grupo novo (e é analisada): com 10, uma sequência longa recebe uma análise a mais a cada 10 fotos.",
        "help_tech": "Corta o encadeamento em group_photo_bursts. Padrão 10 (era 30) desde 06/10/2026: grupos grandes não ficam com uma descrição só.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "docs.version_similarity_threshold", "type": "float", "default": 0.90, "min": 0.50, "max": 0.99, "step": 0.01,
        "label": "Documentos: limiar de nova versão",
        "help": "Quão parecido um documento novo precisa ser de um já cadastrado para o upload perguntar se é uma nova versão (em vez de cadastrar duplicado). Maior = só avisa quando é quase idêntico.",
        "help_tech": "Razão de SequenceMatcher.quick_ratio() sobre o texto normalizado contra os docs existentes do projeto.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "script.anchor_strategy", "type": "enum", "default": "auto",
        "enum": ["auto", "fdx", "fountain", "sluglines", "cena_numerada", "markdown", "prose"],
        "label": "Roteiro: como identificar o começo de cada cena",
        "help": "Deixe em 'auto' para o programa descobrir sozinho o formato do roteiro. Só mude se a detecção automática errar num roteiro de formatação incomum: 'sluglines' = cabeçalhos INT./EXT., 'cena_numerada' = CENA 1/CENA 2, 'fdx' = arquivo do Final Draft, 'prose' = documento sem cenas (tratamento, escaleta).",
        "help_tech": "Pula a cascata de detect_structure() em script_format.py e força um dos CANDIDATE_PATTERNS.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "script.min_coverage", "type": "float", "default": 0.6, "min": 0.1, "max": 1.0, "step": 0.05,
        "label": "Roteiro: cobertura mínima do texto",
        "help": "Que fração do roteiro precisa ficar dentro de alguma cena para a detecção ser aceita. Serve de alarme: se o programa só reconheceu cabeçalhos numa parte do arquivo, é sinal de que o formato não foi entendido.",
        "help_tech": "validate_segmentation(): soma dos tamanhos de cena / len(content).",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "script.max_median_chars", "type": "int", "default": 4000, "min": 800, "max": 20000, "step": 100,
        "label": "Roteiro: tamanho máximo típico de uma cena",
        "help": "Se as 'cenas' detectadas forem grandes demais, é porque o programa não reconheceu o padrão de cabeçalho e juntou várias cenas num bloco só. No roteiro deste projeto a cena mediana tem ~610 caracteres.",
        "help_tech": "validate_segmentation(): mediana dos tamanhos de segmento. Discriminador principal (medido: 610 chars segmentado certo vs. 10.810 chars quando o padrão falha). A dispersão max/mediana NÃO separa os dois casos.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "script.max_scene_ratio", "type": "float", "default": 25.0, "min": 3.0, "max": 100.0, "step": 1.0,
        "label": "Roteiro: desigualdade máxima entre cenas",
        "help": "Rede secundária: pega o caso de um trecho inteiro do roteiro cujos cabeçalhos não foram reconhecidos, o que produz uma cena gigante no meio de cenas normais.",
        "help_tech": "validate_segmentation(): max_len/median_len. Limite folgado de propósito — o roteiro real saudável já dá 9,3.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "script.llm_format_detection", "type": "bool", "default": True,
        "label": "Roteiro: pedir ajuda à IA em formato desconhecido",
        "help": "Quando nenhum padrão conhecido funciona, envia um trecho do documento para a IA identificar como aquele roteiro marca as cenas. Custa uma chamada barata, uma única vez por documento.",
        "help_tech": "Camada 3 de detect_structure(): prompt 'script_format_detect' devolve uma regex, que passa pela mesma validação das camadas anteriores.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "script_extract.chunk_chars", "type": "int", "default": 24000, "min": 8000, "max": 60000, "step": 1000,
        "label": "Roteiro: tamanho do trecho enviado à IA",
        "help": "Quantos caracteres do roteiro entram em cada chamada de extração. Menor = mais chamadas (mais lento, mais caro) mas com menos risco de a resposta da IA ser cortada. No roteiro deste projeto (~130k chars), o padrão gera 6 trechos.",
        "help_tech": "build_chunks() em script_extract.py — fronteira sempre em limite de cena, nunca corta uma cena ao meio.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "script_extract.max_tokens", "type": "int", "default": 4000, "min": 1000, "max": 8000, "step": 500,
        "label": "Roteiro: teto de tokens de saída por trecho",
        "help": "Teto de tamanho da resposta da IA por trecho extraído. Se a extração falhar por corte, o sistema tenta dividir o trecho em dois automaticamente antes de desistir.",
        "help_tech": "max_tokens do payload OpenRouter em call_text_llm(); truncamento aciona split_chunk() no executor.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "script_extract.temperature", "type": "float", "default": 0.1, "min": 0.0, "max": 1.0, "step": 0.05,
        "label": "Roteiro: criatividade da extração",
        "help": "Mantenha baixo: extração estruturada deve ser fiel ao texto, não criativa.",
        "help_tech": "temperature do payload OpenRouter em call_text_llm().",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "script_extract.timeout", "type": "int", "default": 120, "min": 30, "max": 300, "step": 10,
        "label": "Roteiro: tempo limite por chamada (s)",
        "help": "Quanto tempo esperar a resposta da IA antes de considerar falha e tentar de novo.",
        "help_tech": "timeout do requests.post em call_text_llm().",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "script_extract.max_retries", "type": "int", "default": 2, "min": 1, "max": 5, "step": 1,
        "label": "Roteiro: tentativas por trecho",
        "help": "Quantas vezes tentar o modelo principal antes de cair no modelo de reserva.",
        "help_tech": "retries de call_text_llm() no modelo llm.text_model antes do fallback llm.text_model_fallback.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "search.image_weight", "type": "float", "default": 0.5, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Busca: peso dos resultados visuais",
        "help": "Quanto os matches visuais (CLIP) pesam na fusão com os resultados de texto. 0 = ignora busca visual.",
        "help_tech": "Peso do ranking visual na fusão do search_hybrid (antes do MMR).",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "search.mmr_lambda", "type": "float", "default": 0.7, "min": 0.0, "max": 1.0, "step": 0.05,
        "label": "Busca: relevância × diversidade (MMR)",
        "help": "Equilíbrio dos resultados de busca: 1.0 = só relevância (resultados podem se repetir), 0.0 = máxima variedade. O padrão 0.7 evita listas de resultados quase idênticos.",
        "help_tech": "Lambda do re-ranking MMR aplicado em RAGService.search_hybrid antes da paginação.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.match_threshold", "type": "float", "default": 0.60, "min": 0.3, "max": 0.95, "step": 0.01,
        "label": "Temas: similaridade p/ atribuição",
        "help": "Semelhança mínima para um trecho novo entrar num tema já existente. Maior = temas mais rígidos.",
        "help_tech": "THEME_MATCH_THRESHOLD do theme_engine v2.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.cluster_distance", "type": "float", "default": 0.45, "min": 0.1, "max": 0.9, "step": 0.01,
        "label": "Temas: distância máx. de agrupamento",
        "help": "Distância máxima entre trechos para caírem no mesmo grupo. Menor = mais temas, menores.",
        "help_tech": "CLUSTER_DISTANCE_THRESHOLD (1 - similaridade cosseno). Vale para imagem e fala de B-roll.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.cluster_distance_interview", "type": "float", "default": 0.50, "min": 0.1, "max": 0.9, "step": 0.01,
        "label": "Temas: distância máx. entre falas de entrevista",
        "help": "Distância máxima entre falas de entrevista para caírem no mesmo grupo. Acima de 0,60 os assuntos se misturam.",
        "help_tech": "Distância (1 - similaridade cosseno) dos itens dialogue em _group_by_source.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.min_item_chars", "type": "int", "default": 40, "min": 0, "max": 500, "step": 10,
        "label": "Temas: mín. de caracteres por trecho",
        "help": "Trechos mais curtos que isso são ignorados como ruído.",
        "help_tech": "MIN_ITEM_CHARS do theme_engine v2.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.max_clusters", "type": "int", "default": 40, "min": 5, "max": 200, "step": 5,
        "label": "Temas: vagas para grupos de imagem",
        "help": "Quantos grupos de quadros e fotos viram tema a cada recálculo (ficam os maiores).",
        "help_tech": "MAX_CLUSTERS do theme_engine v2 (itens broll e photo).",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.max_clusters_interview", "type": "int", "default": 20, "min": 0, "max": 200, "step": 5,
        "label": "Temas: vagas para grupos de entrevista",
        "help": "Quantos grupos de falas de entrevista viram tema a cada recálculo (ficam os maiores). 0 = entrevistas não criam temas.",
        "help_tech": "Vagas dos itens dialogue em _group_by_source (theme_engine v2).",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.max_clusters_broll_speech", "type": "int", "default": 10, "min": 0, "max": 200, "step": 5,
        "label": "Temas: vagas para grupos de fala de B-roll",
        "help": "Quantos grupos da conversa gravada nos B-rolls viram tema a cada recálculo (ficam os maiores). 0 = essa fala não cria temas.",
        "help_tech": "Vagas dos itens broll_dialogue em _group_by_source (theme_engine v2). Usa themes.cluster_distance.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.naming_batch_size", "type": "int", "default": 18, "min": 4, "max": 60, "step": 2,
        "label": "Temas: grupos por chamada de nomeação",
        "help": "Quantos grupos são nomeados pela IA por chamada. Maior = menos chamadas e mais custo por chamada.",
        "help_tech": "NAMING_BATCH_SIZE do theme_engine v2.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.title_merge_threshold", "type": "float", "default": 0.82, "min": 0.5, "max": 0.99, "step": 0.01,
        "label": "Temas: fusão por título",
        "help": "Semelhança mínima entre títulos para dois temas serem fundidos.",
        "help_tech": "TITLE_MERGE_THRESHOLD (embeddings dos títulos).",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.centroid_merge_threshold", "type": "float", "default": 0.90, "min": 0.5, "max": 0.99, "step": 0.01,
        "label": "Temas: fusão por conteúdo",
        "help": "Semelhança mínima entre conteúdos para dois temas serem fundidos.",
        "help_tech": "CENTROID_MERGE_THRESHOLD (centroides de conteúdo).",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.naming_temperature", "type": "float", "default": 0.3, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Temas: criatividade da nomeação",
        "help": "Criatividade da IA ao dar títulos e descrições aos temas.",
        "help_tech": "temperature da chamada de nomeação de clusters.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "themes.naming_timeout", "type": "int", "default": 90, "min": 10, "max": 300, "step": 10,
        "label": "Temas: timeout da nomeação (s)",
        "help": "Tempo máximo de espera por lote de nomeação de temas.",
        "help_tech": "timeout do requests.post da nomeação.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "enrichment.temperature", "type": "float", "default": 0.1, "min": 0.0, "max": 2.0, "step": 0.05,
        "label": "Enriquecimento: temperature",
        "help": "Criatividade da IA ao reescrever descrições com nomes reais. Baixo = mais fiel ao original.",
        "help_tech": "temperature do rewrite_description_llm.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "enrichment.max_tokens", "type": "int", "default": 2000, "min": 100, "max": 4000, "step": 100,
        "label": "Enriquecimento: teto de tokens da resposta",
        "help": "Limite de tamanho da descrição reescrita. É só uma frase reescrita, cabe em poucas centenas de tokens.",
        "help_tech": "max_tokens do rewrite_description_llm. Mesma causa do vision.max_tokens: sem "
                      "isso a OpenRouter reserva contra o teto do modelo de texto inteiro por chamada. "
                      "Folga acima do observado (69 tokens numa reescrita típica) — a falha real medida "
                      "em 17/07 foi transitória (finish_reason='stop', não corte por tamanho), por isso "
                      "o retry+fallback abaixo é a defesa principal, não o teto em si.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "llm.text_model_fallback", "type": "string", "default": CONFIG.TEXT_MODEL_FALLBACK,
        "label": "Modelo de texto: reserva",
        "help": "Entra em ação para reescritas de enriquecimento (nomes reais nas descrições) "
                "quando o modelo de texto principal falha 'Tentativas antes da reserva' vezes seguidas.",
        "help_tech": "Usado em rewrite_description_llm após esgotar enrichment.max_retries no modelo primário.",
        "category": "models_keys", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "enrichment.max_retries", "type": "int", "default": 2, "min": 1, "max": 5, "step": 1,
        "label": "Enriquecimento: tentativas antes da reserva",
        "help": "Quantas vezes tenta o modelo de texto principal antes de cair para o modelo de reserva.",
        "help_tech": "Loop de retry em rewrite_description_llm.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "enrichment.timeout", "type": "int", "default": 25, "min": 5, "max": 120, "step": 5,
        "label": "Enriquecimento: timeout (s)",
        "help": "Tempo máximo de espera por reescrita de descrição.",
        "help_tech": "timeout do rewrite_description_llm.",
        "category": "themes_search", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Rostos ---------------------------------------------------------------
    {
        "key": "enrichment.auto_names", "type": "bool", "default": True,
        "label": "Levar o nome às descrições sozinho",
        "help": "Ao dar nome a um rosto ou grupo, a IA reescreve em segundo plano as descrições em que a pessoa aparece, "
                "e também título e resumo do vídeo. Desligado, só o nome antigo ou provisório é trocado (sem custo), "
                "e o resto espera o botão 'Sincronizar Nomes nas Descrições'.",
        "help_tech": "services/nomes_sync.py: fila com 20 s de espera; usa llm.text_model.",
        "category": "faces", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "faces.detector_score", "type": "float", "default": 0.6, "min": 0.1, "max": 0.95, "step": 0.05,
        "label": "Confiança mínima de detecção",
        "help": "Quão confiante o detector precisa estar para registrar um rosto. Menor = detecta mais rostos (e mais falsos positivos). Afeta apenas novas detecções.",
        "help_tech": "score_threshold do YuNet e filtro confidence < X no detect_and_embed_faces.",
        "category": "faces", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "faces.nms_threshold", "type": "float", "default": 0.3, "min": 0.1, "max": 0.9, "step": 0.05,
        "label": "Supressão de detecções sobrepostas (NMS)",
        "help": "Controle técnico de como detecções sobrepostas do mesmo rosto são fundidas. Afeta apenas novas detecções.",
        "help_tech": "nms_threshold do YuNet (FaceDetectorYN).",
        "category": "faces", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "faces.blur_threshold", "type": "float", "default": 15.0, "min": 1.0, "max": 100.0, "step": 1.0,
        "label": "Limite de desfoque",
        "help": "Rostos mais borrados que este limite podem ser descartados em cenas com multidão. Afeta apenas novas detecções.",
        "help_tech": "Variância do Laplaciano em is_blurry.",
        "category": "faces", "level": "pro", "scope": "both", "requires_reprocess": True,
    },
    {
        "key": "faces.dbscan_eps", "type": "float", "default": 0.38, "min": 0.1, "max": 0.9, "step": 0.01,
        "label": "Agrupamento: distância máxima (eps)",
        "help": "Distância máxima entre rostos para caírem no mesmo grupo de pessoa. Menor = grupos mais rígidos.",
        "help_tech": "eps do cluster_faces_dbscan (também ajustável no painel de Rostos).",
        "category": "faces", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "faces.dbscan_min_samples", "type": "int", "default": 3, "min": 1, "max": 15, "step": 1,
        "label": "Agrupamento: mín. de rostos por grupo",
        "help": "Quantos rostos parecidos são necessários para formar um grupo de pessoa.",
        "help_tech": "min_samples do cluster_faces_dbscan.",
        "category": "faces", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Hardware & GPU -------------------------------------------------------
    {
        "key": "hardware.video_encoder", "type": "enum", "default": "auto",
        "enum": ["auto", "qsv", "amf", "nvenc", "cpu"],
        "label": "Codificador de Vídeo (Proxies / Exportação)",
        "help": "Define qual chip de aceleração gráfica processará a conversão de vídeos e criação de proxies. O modo 'Automático' (recomendado) identifica sua GPU automaticamente (Intel QuickSync, AMD AMF ou Nvidia NVENC). Se a sua GPU ficar sobrecarregada ou atingir o limite de conversões simultâneas, o sistema transfere o trabalho para a CPU (libx264) de forma transparente e sem travar.",
        "help_tech": "Configura o encoder do FFmpeg (-c:v). 'auto' executa probe_hw_encoder() e seleciona h264_qsv, h264_amf ou h264_nvenc com fallback automático para libx264. O modo 'cpu' força codificação por software via x264.",
        "category": "hardware", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "hardware.hwaccel_decode", "type": "enum", "default": "auto",
        "enum": ["auto", "d3d11va", "dxva2", "cuda", "off"],
        "label": "Decodificação de Vídeo por Hardware",
        "help": "Usa a placa de vídeo para descompactar e ler vídeos pesados (1080p, 4K, arquivos RAW) durante a extração de miniaturas e visualização de frames. Isso evita que o processador (CPU) trabalhe a 100% apenas para abrir o vídeo.",
        "help_tech": "Controla o argumento -hwaccel no FFmpeg. 'auto' utiliza Direct3D 11 (d3d11va) ou DirectX 9 (dxva2) no Windows, delegando a decodificação para a GPU sem sobrecarregar barramentos de memória do sistema.",
        "category": "hardware", "level": "simple", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "hardware.opencv_opencl", "type": "bool", "default": True,
        "label": "Aceleração OpenCL no OpenCV",
        "help": "Permite que cálculos pesados de imagem (como filtros de nitidez, realce de contraste CLAHE, detecção de cortes de cena e redimensionamentos) rodem nos núcleos paralelos da sua placa de vídeo sem consumir a memória de vídeo dedicada (VRAM).",
        "help_tech": "Ativa cv2.ocl.setUseOpenCL(True) no OpenCV. Transfere operações de matrizes para o pipeline OpenCL da GPU (Intel HD/UHD ou AMD Radeon) com fallback automático para instruções SIMD AVX2 da CPU.",
        "category": "hardware", "level": "pro", "scope": "global", "requires_reprocess": False,
    },
    {
        "key": "hardware.ai_device", "type": "enum", "default": "auto",
        "enum": ["auto", "cpu", "directml", "cuda"],
        "enum_labels": _ai_device_enum_labels(),
        "label": "Dispositivo para Modelos de IA (CLIP / Embeddings)",
        "help": "Controla onde os modelos de busca semântica e visão local (CLIP para busca por texto de fotos e MiniLM para falas) serão carregados. No modo 'Automático', os modelos rodam na CPU para economizar os 2.0 GB de VRAM da GPU para a renderização de vídeo, garantindo estabilidade máxima sem riscos de estouro de memória.",
        "help_tech": "Define a string de dispositivo enviada ao PyTorch / SentenceTransformer ('cpu', 'directml', 'cuda'). Com 2.0 GB de VRAM, a CPU preserva memória dedicada livre para o decodificador/codificador de hardware do FFmpeg.",
        "category": "hardware", "level": "pro", "scope": "global", "requires_reprocess": False,
    },

    # -- Cor técnica (Estágio 4A; docs/planos/PLANO_COR_OCIO.md §0.3/§1.2) ----------
    {
        "key": "color.raw_auto_bright", "type": "bool", "default": False,
        "label": "Clarear fotos RAW automaticamente",
        "help": "Desligado (recomendado), cada foto RAW (.CR2) aparece com a exposição real em que foi tirada, e duas fotos da mesma cena ficam iguais. Ligado, o programa clareia cada foto por conta própria, de um jeito diferente em cada uma (era o comportamento antigo). Vale para fotos importadas ou refeitas depois da mudança; as que já existem só mudam quando a pré-visualização é refeita.",
        "help_tech": "rawpy.postprocess(no_auto_bright=not valor) em src/media/image_processing.revelar_raw; parâmetros gravados em photo.raw_params_json. auto_bright_thr do rawpy estica a exposição até clipar 1% dos pixels, calculado foto a foto.",
        "category": "color", "level": "simple", "scope": "global", "requires_reprocess": True,
    },

    # -- Aparência da interface (docs/planos/PLANO_TEMA_NEUTRO.md) ------------------------
    # Só a UI: nada disso muda o vídeo exportado. Aplicado ao vivo por src/ui/js/themeManager.js.
    {
        "key": "ui.theme", "type": "enum", "default": "neutro",
        "enum": ["neutro", "classico", "custom"],
        "label": "Tema da interface",
        "help": "Neutro: fundos quase pretos, sem cor, para não competir com a imagem. Clássico: o visual violeta original. Personalizado: você ajusta o brilho, o contraste entre áreas, as linhas e o tom logo abaixo.",
        "help_tech": "data-theme no <html>; os presets definem os tokens --t-* de src/ui/theme.css. Cache em localStorage 'capiau.themeState' para aplicar antes do primeiro paint.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.custom_base", "type": "float", "default": 3.0, "min": 0.0, "max": 12.0, "step": 0.5,
        "label": "Personalizado: brilho do fundo",
        "help": "Quão escuro é o fundo mais profundo da interface. 0 é preto puro; valores maiores clareiam tudo por igual. Só vale no tema Personalizado.",
        "help_tech": "Luminosidade HSL (%) de --t-surface-0; os demais níveis somam a distância entre níveis.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.custom_step", "type": "float", "default": 1.5, "min": 0.0, "max": 5.0, "step": 0.25,
        "label": "Personalizado: diferença entre áreas",
        "help": "Quanto um painel, um cabeçalho ou um botão se destacam do fundo. Pouco deixa tudo chapado; muito deixa as divisões bem marcadas.",
        "help_tech": "Passo de luminosidade HSL (%) entre --t-surface-0..4; também escala os véus --t-tint-1..3.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.custom_lines", "type": "float", "default": 0.06, "min": 0.0, "max": 0.25, "step": 0.01,
        "label": "Personalizado: intensidade das linhas",
        "help": "Quão visíveis ficam as linhas que separam painéis e contornam campos. 0 some com elas.",
        "help_tech": "Alfa branco de --t-line-weak; --t-line-strong usa o dobro.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.custom_hue", "type": "int", "default": 0, "min": 0, "max": 360, "step": 1,
        "label": "Personalizado: tom",
        "help": "A cor que tinge os fundos, em graus do círculo de cores (0 vermelho, 120 verde, 240 azul). Só aparece se a saturação for maior que zero.",
        "help_tech": "Matiz HSL das superfícies --t-surface-*.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.custom_saturation", "type": "int", "default": 0, "min": 0, "max": 40, "step": 1,
        "label": "Personalizado: saturação do tom",
        "help": "Quanto de cor entra nos fundos. 0 é cinza puro, sem cor nenhuma.",
        "help_tech": "Saturação HSL (%) das superfícies --t-surface-*.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.font_family", "type": "enum", "default": "padrao",
        "enum": ["padrao", "inter", "plex_condensed", "roboto_flex", "barlow_semi_condensed"],
        "label": "Fonte da interface",
        "help": "Padrão: Inter no texto e Outfit nos títulos. As outras usam uma fonte só em tudo; as condensadas (IBM Plex Condensed, Barlow Semi Condensed) cabem mais em painéis estreitos. Não muda os títulos do vídeo.",
        "help_tech": "Redefine --font-body e --font-heading. Fontes OFL empacotadas em src/ui/fonts (offline). Timecodes seguem em monospace.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.font_weight", "type": "int", "default": 400, "min": 300, "max": 500, "step": 10,
        "label": "Peso do texto",
        "help": "Espessura do texto comum. Menos que 400 deixa a letra mais fina e leve; negritos e títulos continuam destacados.",
        "help_tech": "font-weight do <body> (--font-weight-ui). Inter e Roboto Flex são variáveis (qualquer valor); Plex e Barlow arredondam para 300/400/500.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.font_scale", "type": "float", "default": 1.0, "min": 0.9, "max": 1.2, "step": 0.05,
        "label": "Tamanho do texto",
        "help": "Aumenta ou diminui todo o texto da interface de uma vez. 1 é o tamanho original.",
        "help_tech": "--font-scale; todo font-size da UI é var(--fs-N) = calc(Npx * var(--font-scale, 1)) (theme.css).",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.accent", "type": "enum", "default": "padrao",
        "enum": ["padrao", "ciano", "azul", "verde_agua", "lima", "laranja", "gelo"],
        "label": "Cor de interação",
        "help": "A cor do que está ativo agora: aba aberta, agulha da timeline, clipe selecionado e campo em foco. Padrão mantém as cores de sempre. Violeta, verde e rosa ficam de fora porque já querem dizer outra coisa (seleção na biblioteca, ok, erro).",
        "help_tech": "Define --accent (CSS) e --t-accent (canvas via js/themeTokens.js). Paleta em js/themeManager.js (ACCENTS).",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.track_mode", "type": "enum", "default": "coloridas",
        "enum": ["coloridas", "dessaturadas", "mono"],
        "label": "Cor das trilhas",
        "help": "Coloridas: cada tipo de trilha com sua cor, como sempre. Dessaturadas: as mesmas cores, apagadas, para a imagem e a seleção saltarem. Mono: tudo em cinza, diferenciado pelo tom.",
        "help_tech": "--t-track-mode lido pelo js/timelineRenderer.js (getTrackStyle) e convertido por js/trackColors.js.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.text_contrast", "type": "enum", "default": "padrao",
        "enum": ["padrao", "medio", "alto"],
        "label": "Contraste do texto secundário",
        "help": "O cinza de horários, legendas e rótulos. Padrão é o de sempre; Médio e Alto clareiam o cinza para ler melhor em texto pequeno.",
        "help_tech": "Redefine --text-muted: padrão #6E6C7A (3,7:1 sobre #101010), médio #7D7B88 (4,6:1), alto #8C8A96 (5,6:1). Paleta em js/themeManager.js (TEXT_CONTRASTS).",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "ui.tabs_mode", "type": "enum", "default": "linha",
        "enum": ["linha", "pe"],
        "label": "Abas dos painéis",
        "help": "Em linha: as abas ficam no topo do painel aberto, como sempre. Em pé: o painel aberto usa a mesma barra de ícones do estado recolhido, ao lado; recolher só esconde o conteúdo e os ícones não mudam de lugar.",
        "help_tech": "--t-tabs-mode lido por js/panelRail.js; vale para Biblioteca e Painel Lateral numa coluna do editor.",
        "category": "appearance", "level": "simple", "scope": "both", "requires_reprocess": False,
    },

    # -- Áudio: limiares da pré-análise (plano de ajustes de áudio, não versionado, seção 7) --
    {
        "key": "audio.analise.alvo_lufs", "type": "float", "default": -16.0, "min": -31.0, "max": -9.0, "step": 0.5,
        "label": "Áudio: alvo de loudness (LUFS)",
        "help": "Volume final desejado do áudio tratado. O padrão -16 LUFS é o uso comum na web; números menores deixam o som mais baixo, maiores mais alto.",
        "help_tech": "Alvo do loudnorm de 2 passes e referência do diagnóstico: LUFS-I fora de +-1 LU desse alvo marca o clipe como fora de alvo.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.teto_dbtp", "type": "float", "default": -1.5, "min": -6.0, "max": 0.0, "step": 0.1,
        "label": "Áudio: teto de pico real (dBTP)",
        "help": "Limite para os picos mais altos do áudio tratado. O padrão -1,5 dBTP evita distorção em qualquer aparelho, do fone de ouvido ao alto-falante da TV.",
        "help_tech": "Teto do alimiter aplicado apos o loudnorm; true peak medido acima desse valor marca o clipe como ESTOUROU no diagnóstico.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.clip_pct_grave", "type": "float", "default": 0.05, "min": 0.0, "max": 5.0, "step": 0.01,
        "label": "Áudio: clipping grave (% das amostras)",
        "help": "Porcentagem de amostras estouradas que já indica dano real na captação. Acima disso o diagnóstico recomenda reparar o clipping antes de qualquer outro ajuste.",
        "help_tech": "clip_pct = 100 * peak_count / n_samples (astats); acima do limiar liga adeclip + adeclick no início da cadeia sugerida.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.piso_ruido_alto", "type": "float", "default": -35.0, "min": -90.0, "max": 0.0, "step": 1.0,
        "label": "Áudio: ruído de fundo alto (dB)",
        "help": "Se o silêncio entre falas ficar acima desse volume, o local era barulhento e o diagnóstico recomenda redução de ruído forte.",
        "help_tech": "noise_floor_db > X liga denoise IA com atenuação pedida = clamp(noise_floor - (-45), 6, 18) dB (alvo fixo de -45 dB em _PISO_ALVO_DENOISE_DB).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.piso_ruido_medio", "type": "float", "default": -45.0, "min": -90.0, "max": 0.0, "step": 1.0,
        "label": "Áudio: ruído de fundo moderado (dB)",
        "help": "Faixa intermediária de barulho: entre esse valor e o limite de ruído alto, o diagnóstico sugere apenas uma limpeza leve e opcional, que preserva a ambiência do lugar.",
        "help_tech": "noise_floor_db entre piso_ruido_medio e piso_ruido_alto sugere denoise leve (6 dB) como opcional.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.lra_esmagado", "type": "float", "default": 5.0, "min": 1.0, "max": 20.0, "step": 0.5,
        "label": "Áudio: dinâmica esmagada (LRA)",
        "help": "Abaixo desse alcance dinâmico, o áudio já foi muito comprimido; o diagnóstico então evita comprimir de novo, porque isso piora o som.",
        "help_tech": "LRA < X bloqueia speechnorm forte na cadeia sugerida.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.lra_amplo", "type": "float", "default": 12.0, "min": 1.0, "max": 30.0, "step": 0.5,
        "label": "Áudio: dinâmica ampla (LRA)",
        "help": "Acima desse alcance dinâmico, a diferença entre falas baixas e altas fica grande demais; o diagnóstico sugere nivelar o volume da fala.",
        "help_tech": "LRA > X liga speechnorm/leveler na cadeia sugerida.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.correlacao_estereo", "type": "float", "default": 0.95, "min": 0.0, "max": 1.0, "step": 0.01,
        "label": "Áudio: semelhança entre os canais estéreo",
        "help": "Mede se os dois canais tocam a mesma coisa. Bem perto de 100% é mono gravado duas vezes (dá para somar num canal só); abaixo disso são duas fontes distintas e cada canal precisa ser tratado separadamente.",
        "help_tech": "Correlação L/R < X => processar canais separados (modelo mono) e avisar 'duas fontes detectadas'.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.analise.teto_intervalo_s", "type": "float", "default": 2400.0, "min": 60.0, "max": 7200.0, "step": 60.0,
        "label": "Áudio: trecho máximo que o diagnóstico aceita de uma vez (segundos)",
        "help": "O diagnóstico roda na hora, enquanto você espera. Acima deste tamanho ele recusa e pede para analisar por partes. O padrão de 2400 s (40 min) cobre a entrevista mais longa do acervo com folga.",
        "help_tech": "Teto do intervalo em GET /api/video/{id}/audio/analysis. Medido ~31x tempo real nesta maquina (90 s de audio em 2,9 s), entao 2400 s levam ~80 s de chamada sincrona. Acima do teto: HTTP 400.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Áudio: denoise por IA local (plano de ajustes de áudio, não versionado, Etapa 4) --
    {
        "key": "audio.denoise.motor", "type": "enum", "default": "dpdfnet",
        "enum": ["dpdfnet", "gtcrn"],
        "label": "Denoise IA: motor",
        "help": "Qual inteligência artificial limpa o ruído de fundo. O padrão (DPDFNet) trabalha com o áudio em qualidade cheia e é o único indicado para a versão final. O GTCRN é bem mais rápido e serve para ouvir uma prévia do resultado e ajudar na transcrição — ele entrega o som com qualidade bem reduzida, então nunca use na entrega.",
        "help_tech": "sherpa-onnx: dpdfnet2_48khz_hr.onnx (48 kHz, cadeia de entrega final) x GTCRN (saída 16 kHz => restrito a prévia e ASR, nunca na entrega). Na interface só o DPDFNet é usado; o GTCRN roda pela linha de comando do worker (--motor gtcrn). O preset 'previa_rapida' hoje só faz loudnorm.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.denoise.atenuacao_db", "type": "float", "default": 12.0, "min": 6.0, "max": 18.0, "step": 1.0,
        "label": "Denoise IA: força da limpeza (dB)",
        "help": "Quanto volume de barulho constante a IA tira do fundo (chiado, ventilador, rua). O padrão de 12 dB limpa bem sem estragar o som; perto do máximo ela já começa a engolir pedaços da ambiência e, em excesso, até da própria voz.",
        "help_tech": "attenuation_limit_db passado ao denoise sherpa-onnx. O diagnóstico sugere o valor pela regra da seção 7 do plano (faixa operacional 6-18 dB); preset 'resgate_estourado' pede 12 dB.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.denoise.atenuacao_sem_limite", "type": "bool", "default": False,
        "label": "Denoise IA: remover ruído sem limite",
        "help": "RISCO SÉRIO: mantenha desligado. Ligado, a IA persegue o ruído sem nenhum teto e leva o fundo ao menos infinito: entre uma fala e outra sobra silêncio digital absoluto, morto, e a ambiência do lugar (a sala, a rua, o vento, o clima da gravação) é DESTRUÍDA sem volta. O limite de força existe exatamente para impedir isso; só ligue em caso extremo, sabendo que todo o som de fundo do lugar será sacrificado por completo.",
        "help_tech": "Remove o teto attenuation_limit_db e deixa o denoise suprimir tudo abaixo da fala (piso de ruído => -inf dB). Tratado como risco no plano (seção Riscos): 'modo sem limite escondido atrás de aviso explícito'; presets automáticos nunca devem ligá-lo.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.denoise.por_canal_auto", "type": "bool", "default": True,
        "label": "Denoise IA: tratar canais separados quando necessário",
        "help": "Quando os dois lados do estéreo gravam coisas diferentes (duas pessoas, dois microfones), cada canal é limpo separadamente, para o tratamento de um lado não apagar o som do outro. Quando os dois lados tocam a mesma coisa, são tratados juntos, como se fossem um canal só.",
        "help_tech": "Correlação L/R < audio.analise.correlacao_estereo => processar canais separados (modelo mono por canal) + aviso 'duas fontes detectadas'; caso contrário, processa mixado.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.denoise.rtf_medido", "type": "float", "default": 0.71, "min": 0.1, "max": 5.0, "step": 0.01,
        "label": "Denoise IA: velocidade medida do motor",
        "help": "Número usado só para estimar, antes de processar, quanto tempo a limpeza vai levar. Medido nesta máquina em 23/08/2026: 0,71, ou seja a limpeza leva cerca de 70% da duração do áudio — uma entrevista de 22 minutos fica pronta em uns 16. Se trocar de computador, meça de novo e atualize aqui para a estimativa continuar honesta.",
        "help_tech": "RTF medido nesta máquina (tempo de processo / duração): 0,71 no caminho ponta a ponta do worker (15,0 s de áudio em 10,7 s) e 0,68 na chamada direta. O 0,82 que constava antes vinha da tabela do plano e nunca foi medido aqui. Alimenta a estimativa de tempo da UI; não afeta o áudio processado.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Áudio: nuvem Auphonic (plano de ajustes de áudio, não versionado, seção 8/Etapa 5) --
    {
        "key": "audio.nuvem.alvo_minutos_mes", "type": "float", "default": 120.0, "step": 10.0,
        "label": "Nuvem (Auphonic): minutos grátis do mês",
        "help": "O plano gratuito do serviço de nuvem processa 120 minutos (2 horas) por mês, de graça, renovando todo mês. Este número diz ao programa qual é essa cota, para ele controlar quanto já foi usado.",
        "help_tech": "Free tier recorrente do Auphonic (2 h/mês, seção 8 do plano); base do controle de cota consultado antes de submeter produções à nuvem.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.nuvem.avisar_em_pct", "type": "float", "default": 80.0, "min": 50.0, "max": 100.0, "step": 1.0,
        "label": "Nuvem: avisar quando a cota estiver acabando (%)",
        "help": "Quando você consumir esta porcentagem dos minutos grátis do mês, o programa passa a avisar antes de mandar algo para a nuvem, para a cota não acabar sem você perceber.",
        "help_tech": "Gatilho percentual do aviso de cota (uso/alvo_minutos_mes >= X) na submissão Auphonic; 80% deixa ~24 min de folga no free tier.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Áudio: ponte com DAW (plano de ajustes de áudio, não versionado, seção 9/Etapa 6) --
    {
        "key": "audio.daw.pasta_retorno", "type": "string", "default": "watch/audio_daw",
        "label": "DAW: pasta de retorno dos arquivos tratados",
        "help": "Pasta que o programa fica observando: você envia o áudio para tratar num programa de edição (Reaper, Audition etc.) e salva o resultado tratado nesta pasta, com o mesmo nome — ele volta sozinho para o projeto.",
        "help_tech": "watch/audio_daw/ vigiada pelo watcher (src/ingest/watcher.py); match pelo mesmo nome-base cria {type:'audio_render', engine:'daw'} (plano, seção 9).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.daw.formato_stem", "type": "enum", "default": "wav48_24",
        "enum": ["wav48_24", "wav48_16"],
        "label": "DAW: formato dos stems enviados",
        "help": "Qualidade do WAV enviado para o programa de edição. O padrão (48 kHz, 24 bits) é o formato de estúdio recomendado; a opção de 16 bits gera arquivos mais leves, para quando a sua ferramenta preferir.",
        "help_tech": "Stems WAV PCM 48 kHz com timecode preservado; 24 bits é o padrão da ponte com DAW (seção 9), 16 bits opcional para compatibilidade.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },

    # -- Áudio: defaults do ajuste ao vivo no player (plano de ajustes de áudio, não versionado,
    #    contrato E4/Etapa 2). Estes valores são só o PONTO DE PARTIDA quando o usuário
    #    liga o ajuste num clipe; o ajuste de cada clipe fica salvo no próprio clipe
    #    (clip.effects), não aqui. Alterá-los não muda clipe já ajustado. --
    {
        "key": "audio.aovivo.hpf_hz", "type": "float", "default": 80.0, "min": 0.0, "max": 300.0, "step": 5.0,
        "label": "Ajuste ao vivo: corte de graves (Hz)",
        "help": "Corta a parte mais grave do som antes de você ouvir qualquer outra coisa. O padrão de 80 Hz tira ruído de mesa batendo, vento e passadas no chão sem afetar a voz, que mora bem acima disso. Zero desliga o corte.",
        "help_tech": "Filtro highpass na entrada do grafo WebAudio (BiquadFilterNode type='highpass'); 0 = bypass. Valor default do campo hpf do efeito audio_eq (contrato E1); cada clipe guarda o seu valor em clip.effects.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.eq_low_db", "type": "float", "default": 0.0, "min": -12.0, "max": 12.0, "step": 0.5,
        "label": "Ajuste ao vivo: graves (dB)",
        "help": "Engorda ou emagrece o corpo grave da voz ao vivo. Positivo dá mais encorpado; negativo tira o peso quando a voz soa 'de peito' demais. Este número é o padrão inicial ao ligar o ajuste no clipe; o valor de cada clipe fica salvo no próprio clipe.",
        "help_tech": "Ganho do low shelf do EQ de 3 bandas (BiquadFilterNode type='lowshelf'), em dB, -12 a +12. Default do campo low do efeito audio_eq (contrato E1).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.eq_mid_db", "type": "float", "default": 0.0, "min": -12.0, "max": 12.0, "step": 0.5,
        "label": "Ajuste ao vivo: médios (dB)",
        "help": "Reforça ou atenua a região central da fala, onde fica a presença da voz. Negativo ajuda quando a fala soa abafada ou 'nariz tapado'; positivo devolve corpo a uma voz fina. É o padrão inicial de cada clipe novo com ajuste ligado.",
        "help_tech": "Ganho do filtro peaking do EQ de 3 bandas, em dB, -12 a +12, centrado na frequência de audio.aovivo.eq_mid_hz. Default do campo mid do efeito audio_eq (contrato E1).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.eq_mid_hz", "type": "float", "default": 1000.0, "min": 200.0, "max": 6000.0, "step": 50.0,
        "label": "Ajuste ao vivo: centro dos médios (Hz)",
        "help": "Define qual região da voz o controle de 'médios' acima mexe. O padrão de 1000 Hz cobre o miolo da fala; números maiores chegam perto dos sons de 'sss' e 'tch'. Raramente precisa mudar.",
        "help_tech": "Frequência central (frequency) do BiquadFilterNode type='peaking' do EQ ao vivo; 200 a 6000 Hz. Não é salva por clipe: o grafo usa este valor como centro fixo da banda de médios.",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.eq_high_db", "type": "float", "default": 0.0, "min": -12.0, "max": 12.0, "step": 0.5,
        "label": "Ajuste ao vivo: agudos (dB)",
        "help": "Clareia ou suaviza a parte mais fina do som. Positivo tira o véu e dá definição à voz; negativo amortece chiados e sibilância excessiva. Padrão inicial ao ligar o ajuste no clipe; o valor de cada clipe fica salvo no próprio clipe.",
        "help_tech": "Ganho do high shelf do EQ de 3 bandas (BiquadFilterNode type='highshelf'), em dB, -12 a +12. Default do campo high do efeito audio_eq (contrato E1).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.gate_db", "type": "float", "default": -45.0, "min": -90.0, "max": 0.0, "step": 1.0,
        "label": "Ajuste ao vivo: portão de ruído (dB)",
        "help": "Fecha o som automaticamente quando ninguém está falando, cortando o barulho de fundo entre uma frase e outra. Quanto mais perto de zero, mais agressivo (corta pedaços baixos da própria fala). -90 desliga o portão.",
        "help_tech": "Limiar do gate implementado em AudioWorklet (audioGateWorklet.js), em dBFS; -90 = desligado. Se o AudioWorklet não carregar, o gate fica fora e a UI avisa. Default do campo gate_db do efeito audio_dynamics (contrato E1).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.comp_ratio", "type": "float", "default": 2.0, "min": 1.0, "max": 20.0, "step": 0.1,
        "label": "Ajuste ao vivo: compressão (taxa)",
        "help": "Nivela a diferença entre as partes baixas e altas da fala ao vivo: quem fala variando muito de volume soa mais uniforme. 1 = sem compressão; o padrão 2 é leve, para nivelar sem esmagar a naturalidade.",
        "help_tech": "ratio do DynamicsCompressorNode do grafo WebAudio; 1 = bypass efetivo, até 20. Default do campo comp_ratio do efeito audio_dynamics (contrato E1).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.comp_thresh_db", "type": "float", "default": -18.0, "min": -60.0, "max": 0.0, "step": 1.0,
        "label": "Ajuste ao vivo: compressão (limiar, dB)",
        "help": "A partir de que volume a compressão começa a atuar. Perto de zero, ela pega só os picos mais altos da fala; bem negativo, ela comprime quase tudo (som mais constante e mais 'apertado').",
        "help_tech": "threshold do DynamicsCompressorNode, em dBFS, -60 a 0. Default do campo comp_thresh_db do efeito audio_dynamics (contrato E1).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
    {
        "key": "audio.aovivo.makeup_db", "type": "float", "default": 0.0, "min": -12.0, "max": 12.0, "step": 0.5,
        "label": "Ajuste ao vivo: ganho de compensação (dB)",
        "help": "Volume extra somado no final da cadeia, para devolver a força que o portão e a compressão tiraram (ou baixar o resultado se ficou alto demais). Padrão inicial ao ligar o ajuste no clipe; o valor de cada clipe fica salvo no próprio clipe.",
        "help_tech": "GainNode após o compressor no grafo ao vivo; -12 a +12 dB. Default do campo makeup_db do efeito audio_dynamics (contrato E1).",
        "category": "audio", "level": "pro", "scope": "both", "requires_reprocess": False,
    },
]

# -- Presets do modo simples --------------------------------------------------
# "equilibrado" = defaults do código: aplicá-lo equivale a remover os overrides
# das chaves cobertas pelos demais presets.

PRESETS = {
    "economico": {
        "label": "Econômico",
        "description": "Menos chamadas de IA e contextos menores: mais barato, análises mais grosseiras.",
        "values": {
            "vision.frame_interval": 20,
            "timeline.max_suggestions": 3,
            "timeline.max_candidate_videos": 15,
            "timeline.max_candidate_photos": 8,
            "timeline.max_frames_per_clip": 5,
            "chat.search_limit": 10,
            "agent.max_steps": 5,
            "agent.history_window": 4,
            "chat.history_window": 6,
            "summary.transcript_max_chars": 60000,
            "themes.naming_batch_size": 24,
            "burst.similarity_threshold": 0.95,
        },
    },
    "equilibrado": {
        "label": "Equilibrado",
        "description": "Comportamento padrão do app: bom custo-benefício.",
        "values": {},
    },
    "maxima_qualidade": {
        "label": "Máxima Qualidade",
        "description": "Mais contexto, mais candidatos e análise mais fina: melhores resultados, maior custo.",
        "values": {
            "vision.frame_interval": 5,
            "timeline.max_suggestions": 5,
            "timeline.max_candidate_videos": 40,
            "timeline.max_candidate_photos": 25,
            "timeline.max_frames_per_clip": 12,
            "chat.search_limit": 20,
            "agent.max_steps": 12,
            "agent.history_window": 10,
            "chat.history_window": 12,
            "summary.transcript_max_chars": 400000,
            "themes.naming_batch_size": 12,
            "burst.similarity_threshold": 0.985,
        },
    },
}

# -- Catálogo dos presets de áudio (plano de ajustes de áudio, não versionado, seção 7) --
# Somente catálogo: nomes + cadeia de cada preset em texto, para as Etapas 3/4
# consumirem (montagem da cadeia ffmpeg/IA). NAO entram no PRESETS acima porque
# esse dicionario alimenta /api/settings/preset, que grava os "values" como
# overrides reais — entradas sem chaves de configuração virariam botões que
# apagam overrides alheios em vez de aplicar nada.

AUDIO_PRESETS = {
    "voz_limpa": {
        "label": "Voz Limpa",
        "description": "Entrevista já bem captada: corte de graves, denoise leve e nivelamento de loudness.",
        "chain": ["hpf:80", "denoise:6", "loudnorm:-16"],
    },
    "resgate_estourado": {
        "label": "Resgate de Captação Estourada",
        "description": "Áudio clipado e barulhento: reparo de clipping, denoise forte (12-18 dB), nivelamento e teto de pico.",
        "chain": ["adeclip", "adeclick", "denoise_ia:12", "speechnorm", "loudnorm:-16", "alimiter:-1.5"],
    },
    "ambiencia_preservada": {
        "label": "Ambiência Preservada",
        "description": "Plano de rua, feira, som direto: só uma limpeza leve; sem compressor de fala nem limitador.",
        "chain": ["denoise:6"],
    },
    "so_entrega": {
        "label": "Só Entrega",
        "description": "Não toca no timbre: apenas normaliza loudness em 2 passes e aplica o teto de pico.",
        "chain": ["loudnorm:-16", "alimiter:-1.5"],
    },
    "previa_rapida": {
        "label": "Prévia Rápida",
        "description": "Denoise leve com modelo pequeno + loudnorm, para ouvir o resultado em segundos antes do render completo.",
        "chain": ["gtcrn", "loudnorm:-16"],
    },
}

# -- Helpers ------------------------------------------------------------------

_REGISTRY_MAP: Optional[Dict[str, Dict[str, Any]]] = None


def get_registry_map() -> Dict[str, Dict[str, Any]]:
    """Índice memoizado key -> entrada do catálogo."""
    global _REGISTRY_MAP
    if _REGISTRY_MAP is None:
        _REGISTRY_MAP = {e["key"]: e for e in SETTINGS_REGISTRY}
    return _REGISTRY_MAP


def preset_covered_keys() -> set:
    """União das chaves tocadas por qualquer preset (usada na detecção de preset ativo)."""
    keys = set()
    for p in PRESETS.values():
        keys.update(p["values"].keys())
    return keys


def mask_secret(value: str) -> str:
    """Mascara uma chave de API para exibição (o valor real nunca volta ao cliente)."""
    if not value:
        return ""
    if len(value) > 14:
        return value[:7] + "…" + value[-4:]
    return "•••"


def validate_value(key: str, value: Any) -> Tuple[bool, Any]:
    """Valida e coage um valor vindo do cliente para o tipo/limites do catálogo.

    Retorna (True, valor_coagido) ou (False, mensagem_de_erro). Nunca confia no
    cliente: number inputs mandam strings, sliders mandam floats para ints etc.
    """
    entry = get_registry_map().get(key)
    if entry is None:
        return False, f"Configuração desconhecida: '{key}'"

    stype = entry["type"]
    try:
        if stype == "bool":
            if isinstance(value, bool):
                coerced = value
            elif isinstance(value, str):
                coerced = value.strip().lower() in ("true", "1", "yes", "on")
            else:
                coerced = bool(value)
        elif stype == "int":
            coerced = int(float(value))
        elif stype == "float":
            coerced = float(value)
        elif stype in ("string", "secret"):
            if not isinstance(value, str):
                return False, f"'{key}' deve ser texto"
            coerced = value.strip()
        elif stype == "enum":
            coerced = str(value)
            if coerced not in (entry.get("enum") or []):
                return False, f"'{key}': valor '{coerced}' fora das opções permitidas"
        elif stype == "list":
            if isinstance(value, list):
                coerced = list(value)
            elif isinstance(value, str):
                import json
                parsed = json.loads(value)
                if not isinstance(parsed, list):
                    return False, f"'{key}' deve ser uma lista JSON"
                coerced = parsed
            else:
                return False, f"'{key}' deve ser uma lista"
        else:
            return False, f"'{key}': tipo de configuração inválido no catálogo"
    except (TypeError, ValueError):
        return False, f"'{key}': valor '{value}' inválido para o tipo {stype}"

    if stype in ("int", "float"):
        if entry.get("min") is not None and coerced < entry["min"]:
            return False, f"'{key}': mínimo permitido é {entry['min']}"
        if entry.get("max") is not None and coerced > entry["max"]:
            return False, f"'{key}': máximo permitido é {entry['max']}"

    # Settings que carregam JSON: rejeitar na escrita em vez de ignorar em silêncio
    # na hora da análise (um typo aqui viraria "o perfil não pegou e ninguém viu").
    if entry.get("json_map") == "effort_overrides":
        from src.services.analysis_policy import validate_overrides
        ok, err = validate_overrides(coerced)
        if not ok:
            return False, f"'{key}': {err}"

    return True, coerced
