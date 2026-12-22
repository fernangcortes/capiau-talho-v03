"""Configurações centralizadas do CapIAu-Talho MVP."""
import os
from pathlib import Path
from dotenv import load_dotenv

# Carregar variáveis de ambiente do arquivo .env
load_dotenv()

class Config:
    # ── API Keys ───────────────────────────────────────────────
    OPENROUTER_API_KEY = os.getenv("OPENROUTER_API_KEY", "")
    ASSEMBLYAI_API_KEY = os.getenv("ASSEMBLYAI_API_KEY", "")
    
    # ── Modelos OpenRouter (Customizáveis via .env) ─────────────
    # IDs conferidos na lista ao vivo da OpenRouter (/api/v1/models) em 30/09/2026.
    # Um ID que não existe lá faz toda chamada falhar e cair no assistente local.
    # Modelos que saíram da OpenRouter -> substituto. Vale para o .env e para o que já está
    # salvo no painel: sem isto, quem escolheu um deles fica com toda chamada em erro 404.
    MODELOS_APOSENTADOS = {
        "google/gemini-2.5-flash": "google/gemini-3.1-flash-lite",
        "nvidia/nemotron-nano-12b-v2-vl:free": "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    }
    TEXT_MODEL = os.getenv("TEXT_MODEL", "deepseek/deepseek-v4.1-flash")
    # Reserva do texto. O 3.1 Flash Lite não serve aqui: inventou nomes de pessoas ao
    # reescrever descrições (teste de 21/12/2026).
    TEXT_MODEL_FALLBACK = "google/gemini-3.5-flash-lite"
    TEXT_MODELS = [
        "deepseek/deepseek-v4.1-flash",
        "deepseek-flash",
        "~deepseek/deepseek-flash-latest",
        "deepseek/deepseek-flash",
        "deepseek/deepseek-v4-pro",
        "google/gemini-3.5-flash-lite",
        "google/gemini-3.8-flash",
        "openai/gpt-6-luna",
        "anthropic/claude-sonnet-5.5",
        "openai/gpt-5.5",
        "deepseek/deepseek-v4-flash",
    ]
    # Nome legível de cada ID, mostrado nas listas das Configurações.
    MODEL_LABELS = {
        "deepseek/deepseek-v4.1-flash": "DeepSeek V4.1 Flash (rápido e barato)",
        "deepseek-flash": "DeepSeek Flash (oficial api-docs.deepseek.com)",
        "~deepseek/deepseek-flash-latest": "DeepSeek Flash, sempre o mais novo (OpenRouter)",
        "deepseek/deepseek-flash": "DeepSeek Flash (OpenRouter)",
        "deepseek/deepseek-v4-pro": "DeepSeek V4 Pro (mais qualidade, mais caro)",
        "deepseek/deepseek-v4-flash": "DeepSeek V4 Flash (geração anterior)",
        "google/gemini-3.1-flash-lite": "Gemini 3.1 Flash Lite",
        "google/gemini-3.5-flash-lite": "Gemini 3.5 Flash Lite",
        "google/gemini-3.5-flash": "Gemini 3.5 Flash",
        "google/gemini-3.8-flash": "Gemini 3.8 Flash",
        "google/gemini-3.1-pro-preview": "Gemini 3.1 Pro (prévia)",
        "anthropic/claude-sonnet-5.5": "Claude Sonnet 5.5",
        "anthropic/claude-fable-5.1": "Claude Fable 5.1",
        "openai/gpt-5.5": "GPT-5.5",
        "openai/gpt-6-luna": "GPT-6 Luna (barato)",
        "openai/gpt-4o-mini": "GPT-4o mini",
        "perceptron/perceptron-mk1": "Perceptron MK1",
        "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free": "Nemotron 3 Nano Omni (grátis)",
    }
    # Padrão pago e confiável, com um gratuito como reserva (ver VISION_MODEL_FALLBACK).
    # Testado ao vivo em 17/07/2026 com o Nemotron como principal: qualidade equivalente
    # ao Gemini em amostra pequena, mas em produção real ~30% das chamadas bateram em
    # "Upstream idle timeout exceeded" (504, o próprio gateway da OpenRouter esperando o
    # upstream do modelo ':free') -- isso sozinho projetava ~5,7 dias só p/ as fotos
    # restantes, contra poucas horas com o Gemini. Decisão do usuário: Gemini de volta
    # como padrão; o Nemotron continua selecionável (dropdown) e como reserva.
    VISION_MODEL = os.getenv("VISION_MODEL", "google/gemini-3.1-flash-lite")
    VISION_MODEL = MODELOS_APOSENTADOS.get(VISION_MODEL, VISION_MODEL)
    VISION_MODEL_FALLBACK = os.getenv("VISION_MODEL_FALLBACK", "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free")
    VISION_MODEL_FALLBACK = MODELOS_APOSENTADOS.get(VISION_MODEL_FALLBACK, VISION_MODEL_FALLBACK)
    VISION_MAX_RETRIES = int(os.getenv("VISION_MAX_RETRIES", "2"))
    # Opções gratuitas ficam por último de propósito: rate limit da OpenRouter é
    # 20 req/min sempre, e 1000/dia só com >= US$10 em compras acumuladas na conta
    # (senão 50/dia) — vale conferir isso antes de escolher uma delas para um lote
    # grande. DeepSeek NÃO aparece aqui: nenhum modelo da linha aceita imagem hoje
    # na OpenRouter (conferido ao vivo em 17/07/2026).
    VISION_MODELS = [
        "google/gemini-3.1-flash-lite",
        "google/gemini-3.5-flash-lite",
        "google/gemini-3.8-flash",
        "google/gemini-3.1-pro-preview",
        "perceptron/perceptron-mk1",
        "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
    ]
    
    # ── Configurações do Agente de Edição (Fase 1 - Julho 2026) ──
    AGENT_MODEL = os.getenv("AGENT_MODEL", "deepseek/deepseek-v4.1-flash")
    AGENT_MODELS = [
        "deepseek/deepseek-v4.1-flash",
        "deepseek-flash",
        "~deepseek/deepseek-flash-latest",
        "deepseek/deepseek-flash",
        "deepseek/deepseek-v4-pro",
        "google/gemini-3.8-flash",
        "google/gemini-3.5-flash",
        "google/gemini-3.1-pro-preview",
        "anthropic/claude-sonnet-5.5",
        "anthropic/claude-fable-5.1",
        "openai/gpt-4o-mini",
        "deepseek/deepseek-v4-flash",
    ]

    @classmethod
    def resolve_model_for_openrouter(cls, model_name: str) -> str:
        """Resolve aliases de modelos (ex.: 'deepseek-flash') para o slug OpenRouter compatível.
        
        Permite que o usuário use 'deepseek-flash' diretamente (conforme api-docs.deepseek.com)
        sem que a OpenRouter retorne erro 404 por falta do namespace.
        """
        if not model_name:
            return "deepseek/deepseek-v4.1-flash"
        m = str(model_name).strip()
        m = cls.MODELOS_APOSENTADOS.get(m, m)
        if m in ("deepseek-flash", "deepseek/deepseek-flash"):
            return "~deepseek/deepseek-flash-latest"
        if m.startswith("deepseek-v"):
            return f"deepseek/{m}"
        return m
    
    # ── Paths locais ───────────────────────────────────────────
    BASE_DIR = Path(__file__).resolve().parent.parent
    
    DB_PATH = BASE_DIR / (os.getenv("CAPIAU_DB_PATH") or os.getenv("CAPIAU_DB") or os.getenv("capiau_DB") or "data/capiau.db")
    WATCH_FOLDER = BASE_DIR / (os.getenv("CAPIAU_WATCH") or os.getenv("CAPIAU_WATCH_FOLDER") or os.getenv("capiau_WATCH") or "watch")
    ORIGINALS_DIR = BASE_DIR / (os.getenv("CAPIAU_ORIGINALS") or os.getenv("CAPIAU_ORIGINALS_DIR") or os.getenv("capiau_ORIGINALS") or "data/originals")
    PROXIES_DIR = BASE_DIR / (os.getenv("CAPIAU_PROXIES") or os.getenv("CAPIAU_PROXIES_DIR") or os.getenv("capiau_PROXIES") or "data/proxies")
    CACHE_DIR = BASE_DIR / (os.getenv("CAPIAU_CACHE") or os.getenv("CAPIAU_CACHE_DIR") or os.getenv("capiau_CACHE") or "data/cache")
    WAVEFORMS_DIR = CACHE_DIR / "waveforms"
    EXPORTS_DIR = BASE_DIR / (os.getenv("CAPIAU_EXPORTS_DIR") or os.getenv("CAPIAU_EXPORTS") or os.getenv("capiau_EXPORTS") or "data/exports")
    QDRANT_DB_PATH = BASE_DIR / (os.getenv("CAPIAU_QDRANT_DB") or os.getenv("capiau_QDRANT_DB") or "data/qdrant.db")
    THUMBNAILS_DIR = PROXIES_DIR / "thumbnails"
    
    # ── Configurações de Ingestão e Proxy ──────────────────────
    MAX_CONVERSION_WORKERS = int(os.getenv("MAX_CONVERSION_WORKERS", "2"))
    PROXY_RESOLUTION = "1280x720" # HD 720p para preview suave
    PROXY_CRF = 23
    PROXY_PRESET = "fast"
    FRAME_INTERVAL = 10  # Extrair frame a cada 10 segundos para visão multimodal
    # Duração padrão (segundos) de uma foto (still) ao ser inserida na timeline.
    PHOTO_DEFAULT_DURATION = 5.0
    # Modelo de embeddings local (384 dims). O multilíngue entende Português de verdade;
    # o antigo all-MiniLM-L6-v2 é focado em inglês e ranqueava mal buscas em PT.
    # Após trocar de modelo, rode POST /api/search/reindex para re-embedar o acervo.
    embedding_model = os.getenv("EMBEDDING_MODEL", "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2")
    
    def __init__(self):
        # Garantir a criação de todos os diretórios físicos necessários
        for directory in [
            self.WATCH_FOLDER,
            self.ORIGINALS_DIR,
            self.PROXIES_DIR,
            self.PROXIES_DIR / "photos",
            self.THUMBNAILS_DIR,
            self.CACHE_DIR,
            self.WAVEFORMS_DIR,
            self.EXPORTS_DIR,
            self.QDRANT_DB_PATH.parent,
            self.DB_PATH.parent
        ]:
            directory.mkdir(parents=True, exist_ok=True)

            
CONFIG = Config()
