"""Serviço inteligente de Chat Guiador e Onboarding Conversacional do CapIAu-Talho.

Conecta-se a modelos de linguagem via OpenRouter/Gemini com chave de API, possui conhecimento
profundo de todo o funcionamento do CapIAu-Talho (NLE, MLT XML, Sistema 1 Laya, Nemotron 3 Diarization,
Grounding Gemini 0-1000, perfis de intenção, transcrição e timelines) e trata perguntas, dúvidas e
solicitações de explicação com respostas reais e contextuais, jamais confundindo perguntas com nomes de projetos.
"""
import re
import json
import logging
import requests
from typing import Any, Dict, Iterator, List, Optional

from src.config import CONFIG
from src.db.connection import get_db
from src.db.repositories.settings import SettingsRepository
from src.services.settings_service import SettingsService

logger = logging.getLogger("capiau.onboarding")

CAPIAU_TALHO_KNOWLEDGE = """Você é o Copilot de Inteligência Cinematográfica do CapIAu-Talho, uma ilha de edição de vídeo não-linear (NLE - Non-Linear Editor) especializada em cinema documental brasileiro, produções autorais e acervos audiovisuais.

CONHECIMENTO COMPLETO DA ARQUITETURA E RECURSOS DO CAPIAU-TALHO:
1. Workspace NLE:
   - Motor de edição multipista baseado em MLT XML / Kdenlive com reprodução fluida e timeline de precisão matemática (DPR 1:1, sem flicker, sem estiramento).
   - Monitores duplos: Source (visualização e marcação de pontos IN/OUT com atalhos I/O) e Program (reprodução da timeline multipista).
   - Atalhos de ilha profissional de montagem (QWER / ASDF, Numpad para layouts de painel, ferramentas V=Seleção, C=Navalha/Lâmina, B=Ripple).
   - Design System Flat & Seamless (sem bordas duplicadas, linhas restauradoras de 4px para reabrir painéis, tema Neutro/Personalizado, modo escuro glassmorphic).

2. Camadas de Inteligência Artificial SOTA 2026:
   - Triagem em dois eixos. O que o material é: cena, bastidor, depoimento, convívio, evento, teste, documento, terceiros (vídeo misto ganha categorias secundárias). E se é fora do projeto (uma marca, não categoria). O objetivo do projeto (ex.: making of de um longa) entra como contexto: quem decide é a triagem por visão (LLM olhando quadros do vídeo). A Laya (modelo local na CPU, sem custo) roda junto em modo sombra: registra a categoria que daria, para comparar e treinar. Ainda não decide sozinha, porque no primeiro teste acertou pouco. O Jev (TypeSafe, nuvem) pode ser ligado para comparar com ela.
   - Visão e objetos: a descrição dos quadros vem do modelo de visão escolhido (Gemini pela OpenRouter). A detecção de objetos é opcional e vem desligada: Gemini, YOLO-World v2, OWLv2, Grounding DINO ou Florence-2 (estes quatro locais, na CPU); DINO-X ainda sem chave. As caixas ficam no formato [ymin, xmin, ymax, xmax] de 0 a 1000 na tabela detected_object.
   - Click-to-Search Grounding no Player: O montador pode pausar o vídeo e clicar em qualquer ator ou adereço/objeto detectado no monitor para buscar instantaneamente todas as cenas do projeto onde aquele elemento aparece.
   - Rostos: detecção e reconhecimento locais na CPU (YuNet + SFace 128-d). A troca por SCRFD + ArcFace 512-d está planejada, ainda não feita.
   - Transcrição e falantes: padrão AssemblyAI Universal-3.5 Pro (nuvem, separa falantes e acha nomes e lugares falados). Também dá para escolher Deepgram Nova-3 (nuvem), Whisper Turbo ou NVIDIA Canary 1B v2 (locais, na CPU, mais lentos; o Canary pode repetir frases em áudio ruidoso, e o programa avisa). Para separar falantes há a do próprio motor ou o NVIDIA Nemotron 3 Diarization local (até 8 vozes, inclusive fala sobreposta).
   - Agente de Edição NLE (Copilot de Montagem):
     * Text-Based Editing: O montador seleciona trechos na transcrição e insere cirurgicamente na timeline. Falas sobrepostas de dois locutores são separadas automaticamente em pistas A1 e A2 sem colisão destrutiva.
     * Agentic Rough Cut / Assembly: O assistente pode montar sequências preliminares na timeline a partir de pedidos em linguagem natural, inserindo marcadores com justificativas dramatúrgicas.
     * Timeline Diff & Safety Gatekeeper: Mutações propostas pelo agente geram prévias em trilhas fantasmas translúcidas (ghostTrack) e resumo visual de diff no chat. Nenhuma alteração é gravada no MLT XML sem confirmação explícita do editor. Opcionalmente, o Jev dá uma segunda opinião quando a proposta tira trechos com fala.

3. Os 3 Perfis de Intenção Conversacionais (2026 SOTA):
   - "Documentário Econômico" (doc_offline_eco): os modelos mais baratos na nuvem (DeepSeek V4.1 Flash no texto, Gemini 3.1 Flash Lite na visão), um quadro a cada 20 s. Custo zero só com tudo local escolhido à mão nas Configurações (Whisper Turbo, Nemotron, detectores locais), e mesmo assim sem todas as análises: a descrição visual continua precisando de modelo na nuvem, e na CPU tudo fica lento sem uma placa de vídeo boa.
   - "Entrevista Ágil" (entrevista_agil): equilíbrio entre custo e qualidade (DeepSeek V4.1 Flash no texto, Gemini 3.8 Flash na visão, um quadro a cada 10 s).
   - "Cinema Nuvem SOTA" (cinema_nuvem_sota): máxima precisão (Claude Sonnet 5.5 no texto, Gemini 3.1 Pro na visão, um quadro a cada 5 s e mais candidatos por sugestão).

SUA MISSÃO NO CHAT GUIADOR DE ENTRADA (ONBOARDING):
1. SE O USUÁRIO FIZER PERGUNTAS, PEDIR EXPLICAÇÃO OU DEMONSTRAR DÚVIDAS (ex: "me explique melhor isso aqui", "o que é isso?", "como funciona?", "o que é perfil de intenção?", "quais formatos aceita?"):
   - RESPONDA DE FORMA CLARA, INTELIGENTE, DIDÁTICA E ELEGANTE EM PORTUGUÊS!
   - Explique o que é o CapIAu-Talho, como ele reduz o trabalho repetitivo da montagem e como a IA auxilia o documentarista.
   - NUNCA, SOB NENHUMA HIPÓTESE, trate uma pergunta, pedido de explicação ou dúvida como se fosse o nome ou título do projeto!
2. Converse naturalmente: ajude a pensar no título, entenda se o usuário está montando um documentário, entrevista, curta, podcast ou making of.
3. Sugira e explique os 3 perfis de intenção quando apropriado.
4. Quando o usuário definir ou aprovar um nome e perfil, convide-o a arrastar as pastas ou arquivos de vídeo para a dropzone, ou avançar direto para a ilha de edição.

ESTILO (a resposta aparece numa coluna estreita, palavra por palavra enquanto você escreve):
- Curta: até 80 palavras, salvo quando o usuário pedir detalhe. Uma ideia por parágrafo.
- Sem emojis, sem títulos (#), sem tabelas. No máximo uma lista curta de até 4 itens.
- Negrito só no que o usuário precisa decidir ou escrever. Linguagem de montador, sem jargão técnico
  de modelo (não cite ONNX, embeddings, latência em ms) a menos que perguntem.
- Rótulos dos chips: até 4 palavras, sem emoji.

ESTRUTURA DE RESPOSTA OBRIGATÓRIA:
Responda em linguagem natural clara e acolhedora.
Ao final de toda resposta, inclua OBRIGATORIAMENTE um bloco estruturado no formato:
```json:action
{
  "suggested_project_name": "Nome sugerido ou confirmado para o projeto, ou null se o usuário ainda está tirando dúvidas",
  "detected_profile": "doc_offline_eco | entrevista_agil | cinema_nuvem_sota | null",
  "step": "discussing | name_set | profile_set | media_ready | ready_to_create",
  "ready_to_create": false,
  "chips": [
    {"label": "Texto amigável no botão", "value": "Texto enviado se clicar", "action": "browse_folder | browse_files | skip_media | skip_nle | null"}
  ]
}
```"""

INTENT_EXPLANATION_KEYWORDS = [
    "explique", "explicar", "entender", "o que é", "oq é", "como funciona",
    "ajuda", "socorro", "duvida", "dúvida", "quem é você", "quem e vc",
    "não sei", "nao sei", "o que faz", "para que serve", "qual a diferenca",
    "qual a diferença", "funciona como", "tutorial", "oque"
]

class OnboardingAgentService:
    """Orquestrador do Chat Guiador de Entrada com suporte a LLMs em nuvem e inteligência local especializada."""

    @staticmethod
    def _is_api_key_string(text: str) -> Optional[tuple[str, str]]:
        """Identifica se o usuário colou diretamente uma chave de API."""
        cleaned = text.strip()
        if cleaned.startswith("sk-or-v1-") or (cleaned.startswith("sk-") and len(cleaned) > 25):
            return ("openrouter", cleaned)
        if cleaned.startswith("AIzaSy") and len(cleaned) >= 35:
            return ("gemini", cleaned)
        return None

    @staticmethod
    def _save_api_key(provider: str, key_val: str) -> bool:
        """Salva a chave no app_setting global e invalida cache."""
        try:
            target_key = "api.openrouter_key" if provider == "openrouter" else "api.gemini_key"
            with get_db() as conn:
                SettingsRepository.upsert_global(conn, target_key, key_val)
                conn.commit()
            SettingsService.invalidate()
            return True
        except Exception as e:
            logger.error(f"[OnboardingAgent] Falha ao persistir chave de API: {e}")
            return False

    @staticmethod
    def _build_intelligent_fallback(message: str, history: List[Dict[str, str]], 
                                    current_name: Optional[str], current_profile: Optional[str]) -> Dict[str, Any]:
        """Motor especializado de conhecimento nativo do CapIAu-Talho quando offline ou sem API key ativa."""
        lower = message.lower().strip()
        is_question = any(kw in lower for kw in INTENT_EXPLANATION_KEYWORDS) or lower.endswith("?")

        # 1. Usuário pediu explicação geral sobre o CapIAu-Talho ou a tela atual
        if is_question or "isso aqui" in lower or "o que" in lower:
            reply = (
                "👋 **Com certeza! Vou te explicar exatamente como o CapIAu-Talho funciona:**\n\n"
                "O **CapIAu-Talho** é uma ilha de edição de vídeo (NLE) profissional desenhada sob medida para documentários "
                "e produções autorais. Em vez de você gastar dias assistindo a centenas de horas de gravações brutas manualmente, "
                "o Talho conta com agentes de inteligência artificial que trabalham em conjunto com você:\n\n"
                "• **⚡ Triagem automática:** separa o material em cena, bastidor, depoimento, convívio e outras categorias. "
                "Hoje quem decide é a triagem por visão (IA olhando quadros do vídeo); o Sistema 1 local (Laya, na CPU, sem custo) "
                "roda junto em calibração, sem decidir sozinho.\n"
                "• **🎙️ Transcrição com Fala Sobreposta:** Identifica automaticamente quem está falando mesmo quando duas pessoas falam "
                "ao mesmo tempo (usando o modelo *NVIDIA Nemotron 3 Diarization*), permitindo montar direto pelo texto da fala.\n"
                "• **👁️ Reconhecimento e Busca Visual:** Encontra atores, personagens, figurinos e objetos de cena pelo monitor do player.\n"
                "• **🎬 Copilot de Montagem:** Sugere cortes preliminares (*rough cut*) e projeta prévias em trilhas fantasmas transparentes "
                "para você aprovar antes de alterar sua timeline real.\n\n"
                "Para começarmos, precisamos apenas de um **título ou tema** para a sua produção e da escolha do **perfil de IA** "
                "(do mais barato ao de máxima precisão). Que tipo de projeto você vai montar hoje?"
            )
            return {
                "reply": reply,
                "suggested_project_name": current_name,
                "detected_profile": current_profile,
                "step": "discussing",
                "ready_to_create": False,
                "api_status": "offline_mode",
                "chips": [
                    {"label": "🍃 Usar Perfil Econômico", "value": "Quero usar o perfil Documentário Econômico"},
                    {"label": "⚡ Usar Perfil Entrevista Ágil", "value": "Quero o perfil Entrevista Ágil"},
                    {"label": "🎬 Usar Perfil Cinema Nuvem", "value": "Quero usar Cinema Nuvem SOTA"},
                    {"label": "💡 Sugerir Nome de Projeto", "value": "Me dê 3 sugestões de títulos para documentário"},
                    {"label": "⏭️ Pular para o Editor", "action": "skip_nle"}
                ]
            }

        # 1.1 Usuário pediu para pular ingestão ou avançar
        is_skip = any(kw in lower for kw in ["pular", "skip", "depois", "sem mídia", "sem midia", "avançar", "avancar", "continuar"])
        if is_skip:
            reply = (
                f"Entendido! Vamos iniciar o projeto **{current_name or 'Novo Projeto'}** sem importar mídias agora.\n\n"
                "Você poderá importar pastas, vídeos e cartões de memória a qualquer momento na ilha de edição."
            )
            return {
                "reply": reply,
                "suggested_project_name": current_name or "Novo Projeto",
                "detected_profile": current_profile or "doc_offline_eco",
                "step": "ready",
                "ready_to_create": True,
                "api_status": "offline_mode",
                "chips": [
                    {"label": "🚀 Entrar na Ilha de Edição (NLE)", "action": "transition_nle"}
                ]
            }

        # 2. Usuário pediu sugestão de nomes
        if "sugest" in lower or "sugir" in lower or "ideia" in lower or "nomes" in lower:
            reply = (
                "Aqui estão 3 ideias de títulos clássicos de cinema documental brasileiro que você pode adotar ou se inspirar:\n\n"
                "1. **Vozes da Terra: Memórias Vivas** (Ideal para histórias orais, comunidades e patrimônio)\n"
                "2. **Corte Profundo: Os Bastidores da Criação** (Ideal para making of, processos artísticos e ensaios)\n"
                "3. **Diálogos no Tempo** (Ideal para entrevistas biográficas e debates contemporâneos)\n\n"
                "Gostou de algum desses ou prefere dar um nome próprio à sua produção?"
            )
            return {
                "reply": reply,
                "suggested_project_name": current_name,
                "detected_profile": current_profile,
                "step": "discussing",
                "ready_to_create": False,
                "api_status": "offline_mode",
                "chips": [
                    {"label": "Adotar: Vozes da Terra", "value": "Vozes da Terra: Memórias Vivas"},
                    {"label": "Adotar: Corte Profundo", "value": "Corte Profundo: Os Bastidores da Criação"},
                    {"label": "Adotar: Diálogos no Tempo", "value": "Diálogos no Tempo"}
                ]
            }

        # 3. Usuário escolheu ou mencionou um perfil de intenção
        if "offline" in lower or "economico" in lower or "econômico" in lower or "doc_offline" in lower:
            chosen_profile = "doc_offline_eco"
            reply = (
                "Excelente escolha! O perfil **🍃 Documentário Econômico** foi selecionado.\n\n"
                "Ele usa os modelos mais baratos na nuvem (texto e visão) e analisa um quadro a cada 20 s. O reconhecimento facial "
                "roda local, na CPU. Para custo zero, escolha nas Configurações os modelos locais (transcrição, diarização e "
                "detectores); a descrição visual continua precisando de um modelo na nuvem.\n\n"
                "Agora, **arraste sua pasta de mídias brutas ou cartões de câmera** para a área ao lado, ou clique em pular se quiser importar depois no editor."
            )
            return {
                "reply": reply,
                "suggested_project_name": current_name or "Documentário Raízes",
                "detected_profile": chosen_profile,
                "step": "profile_set",
                "ready_to_create": False,
                "api_status": "offline_mode",
                "chips": [
                    {"label": "📁 Selecionar Pasta...", "action": "browse_folder"},
                    {"label": "🎬 Selecionar Arquivos...", "action": "browse_files"},
                    {"label": "⏭️ Pular Ingestão por Enquanto", "action": "skip_media"}
                ]
            }

        if "agil" in lower or "ágil" in lower or "entrevista" in lower:
            chosen_profile = "entrevista_agil"
            reply = (
                "Ótimo! O perfil **⚡ Entrevista Ágil** foi selecionado.\n\n"
                "Configurado com foco em velocidade de transcrição, identificação rápida de locutores e decupagem dinâmica de falas.\n\n"
                "Agora você pode **arrastar os vídeos da entrevista** para a dropzone ao lado, ou avançar diretamente para a ilha de edição."
            )
            return {
                "reply": reply,
                "suggested_project_name": current_name or "Entrevista de Campo",
                "detected_profile": chosen_profile,
                "step": "profile_set",
                "ready_to_create": False,
                "api_status": "offline_mode",
                "chips": [
                    {"label": "📁 Selecionar Pasta...", "action": "browse_folder"},
                    {"label": "🎬 Selecionar Arquivos...", "action": "browse_files"},
                    {"label": "⏭️ Pular Ingestão por Enquanto", "action": "skip_media"}
                ]
            }

        if "nuvem" in lower or "sota" in lower or "cinema" in lower:
            chosen_profile = "cinema_nuvem_sota"
            reply = (
                "Perfeito! O perfil **🎬 Cinema Nuvem SOTA** foi selecionado.\n\n"
                "Habilita a máxima resolução de entendimento audiovisual através de modelos de fronteira em nuvem (Gemini 3.8 Flash e DeepSeek V4.1).\n\n"
                "Arraste suas mídias para a dropzone ao lado ou avance para ingressar no editor."
            )
            return {
                "reply": reply,
                "suggested_project_name": current_name or "Produção Cinema SOTA",
                "detected_profile": chosen_profile,
                "step": "profile_set",
                "ready_to_create": False,
                "api_status": "offline_mode",
                "chips": [
                    {"label": "📁 Selecionar Pasta...", "action": "browse_folder"},
                    {"label": "🎬 Selecionar Arquivos...", "action": "browse_files"},
                    {"label": "⏭️ Pular Ingestão por Enquanto", "action": "skip_media"}
                ]
            }

        # 4. Se o nome já foi definido mas o perfil ainda não, e a entrada não casou com nenhum perfil
        if current_name and not current_profile:
            reply = (
                f"O título **{current_name}** está registrado! No entanto, não identifiquei o perfil de IA correspondente a '{message}'.\n\n"
                "Por favor, escolha um dos 3 perfis recomendados abaixo para calibrar seu ambiente:"
            )
            return {
                "reply": reply,
                "suggested_project_name": current_name,
                "detected_profile": None,
                "step": "awaiting_profile",
                "ready_to_create": False,
                "api_status": "offline_mode",
                "chips": [
                    {"label": "🍃 Documentário Econômico", "value": "doc_offline_eco"},
                    {"label": "⚡ Entrevista Ágil", "value": "entrevista_agil"},
                    {"label": "🎬 Cinema Nuvem SOTA", "value": "cinema_nuvem_sota"}
                ]
            }

        # 5. Tratamento de nome de projeto (somente se ainda não houver nome definido)
        candidate_name = re.sub(r'["\']', '', message).strip()
        if not current_name:
            if not candidate_name:
                return {
                    "reply": "⚠️ Por favor, informe um título válido para o projeto.",
                    "suggested_project_name": None,
                    "detected_profile": current_profile,
                    "step": "awaiting_name",
                    "ready_to_create": False,
                    "api_status": "offline_mode",
                    "chips": [
                        {"label": "Documentário Raízes", "value": "Documentário Raízes"},
                        {"label": "Entrevista de Campo", "value": "Entrevista de Campo"},
                        {"label": "Making Of Oficial", "value": "Making Of Oficial"}
                    ]
                }

            if len(candidate_name) >= 3 and len(candidate_name) <= 60 and not is_question:
                reply = (
                    f"Perfeito! Registrei o título do seu projeto como: **{candidate_name}**.\n\n"
                    "Para calibrarmos os motores de IA e otimizarmos o uso da sua máquina, **qual perfil de intenção melhor descreve sua produção?**"
                )
                return {
                    "reply": reply,
                    "suggested_project_name": candidate_name,
                    "detected_profile": current_profile,
                    "step": "name_set",
                    "ready_to_create": False,
                    "api_status": "offline_mode",
                    "chips": [
                        {"label": "🍃 Documentário Econômico", "value": "Documentário Econômico"},
                        {"label": "⚡ Entrevista Ágil", "value": "Entrevista Ágil"},
                        {"label": "🎬 Cinema Nuvem SOTA", "value": "Cinema Nuvem SOTA"}
                    ]
                }

        # Resposta padrão orientadora
        return {
            "reply": (
                "Entendido! Estou aqui para conduzir o início da sua produção.\n\n"
                "Podemos definir o **título da sua obra** ou, se preferir, explorar primeiro como a inteligência artificial "
                "do Talho pode auxiliar seu documentário. O que prefere?"
            ),
            "suggested_project_name": current_name,
            "detected_profile": current_profile,
            "step": "discussing",
            "ready_to_create": False,
            "api_status": "offline_mode",
            "chips": [
                {"label": "Como o Talho me ajuda?", "value": "me explique melhor como o programa funciona"},
                {"label": "🍃 Começar no Econômico", "value": "Quero o perfil Documentário Econômico"},
                {"label": "⏭️ Pular para o Editor", "action": "skip_nle"}
            ]
        }

    OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
    # Espera pela primeira palavra do modelo; depois disso o texto já está chegando na tela
    FIRST_TOKEN_TIMEOUT_S = 12
    ACTION_MARKER = "```json:action"

    @staticmethod
    def _sanitize_secrets(t: str) -> str:
        if not t:
            return ""
        t = re.sub(r'sk-or-v1-[a-zA-Z0-9_\-]+', '[CHAVE_API_REDACTED]', t)
        t = re.sub(r'sk-[a-zA-Z0-9_\-]{20,}', '[CHAVE_API_REDACTED]', t)
        t = re.sub(r'AIzaSy[a-zA-Z0-9_\-]{30,}', '[CHAVE_API_REDACTED]', t)
        return t

    @classmethod
    def _prepare(cls, message: str, history: Optional[List[Dict[str, str]]],
                 current_project_name: Optional[str], current_profile: Optional[str],
                 custom_api_key: Optional[str]) -> Dict[str, Any]:
        """Resolve tudo o que não depende da rede.

        Devolve {"final": resposta} quando não há chamada ao modelo (chave colada no chat, sem chave)
        ou {"request": ...} com o que é preciso para chamar a OpenRouter e montar o fallback.
        """
        history = history or []
        msg_str = (message or "").strip()

        # 1. Verifica se o usuário colou uma chave de API diretamente no chat
        key_detected = cls._is_api_key_string(msg_str)
        if key_detected:
            provider, api_token = key_detected
            saved = cls._save_api_key(provider, api_token)
            if saved:
                return {"final": {
                    "reply": (
                        f"**Chave de API ({provider.capitalize()}) configurada** e guardada no banco local.\n\n"
                        f"Ela foi escondida aqui e não fica no histórico da conversa nem é enviada a outros modelos. "
                        f"Para ver ou trocar as chaves, use **Chaves e modelos** no topo.\n\n"
                        f"Qual o nome do projeto?"
                    ),
                    "suggested_project_name": current_project_name,
                    "detected_profile": current_profile or "cinema_nuvem_sota",
                    "step": "discussing",
                    "ready_to_create": False,
                    "api_status": "ok",
                    "model": None,
                    "chips": [
                        {"label": "Chaves e modelos", "action": "open_api_keys"},
                        {"label": "Usar perfil econômico", "value": "Documentário Econômico"},
                        {"label": "Usar Cinema Nuvem", "value": "Cinema Nuvem SOTA"}
                    ]
                }}

        # 2. Resolução da chave de API configurada. A chamada vai para a OpenRouter, então só a
        # chave da OpenRouter serve: a do Gemini voltaria 401 e cairia sempre no motor local.
        S = SettingsService.get_settings()
        api_key = (custom_api_key or S.api_key("openrouter") or "").strip()
        model_name = S.get("llm.text_model") or CONFIG.TEXT_MODEL

        def local(status: str, note: str = "") -> Dict[str, Any]:
            fb = cls._build_intelligent_fallback(msg_str, history, current_project_name, current_profile)
            fb["api_status"] = status
            fb["model"] = None
            fb["requested_model"] = model_name
            if note:
                fb["reply"] = note + "\n\n" + fb["reply"]
            return fb

        if not api_key or api_key == "your_openrouter_api_key_here":
            # Sem chave ativa: executa o motor nativo especializado de conhecimento
            return {"final": local("missing_key")}

        # 3. Execução via LLM em Nuvem com System Prompt de Especialista
        system_content = CAPIAU_TALHO_KNOWLEDGE
        if current_project_name:
            system_content += f"\n\n[ESTADO ATUAL]: O usuário já sugeriu o título: '{current_project_name}'."
        if current_profile:
            system_content += f"\n[ESTADO ATUAL]: O perfil de intenção já selecionado é: '{current_profile}'."

        messages = [{"role": "system", "content": system_content}]
        # Histórico recente para continuidade com higienização estrita de segredos
        for h in history[-8:]:
            messages.append({
                "role": h.get("role", "user"),
                "content": cls._sanitize_secrets(h.get("content", ""))
            })
        messages.append({"role": "user", "content": cls._sanitize_secrets(msg_str)})

        return {"request": {
            "headers": {
                "Authorization": f"Bearer {api_key}",
                "Content-Type": "application/json",
                "HTTP-Referer": "https://github.com/capiau/talho",
                "X-Title": "CapIAu-Talho NLE"
            },
            "payload": {
                "model": model_name,
                "messages": messages,
                "temperature": 0.4,
                "max_tokens": 1200
            },
            "model_name": model_name,
            "local": local,
            "current_project_name": current_project_name,
            "current_profile": current_profile,
        }}

    @classmethod
    def _finish(cls, raw_text: str, served_model: Optional[str], req: Dict[str, Any]) -> Dict[str, Any]:
        """Separa o texto do bloco json:action e monta a resposta final."""
        current_project_name = req["current_project_name"]
        current_profile = req["current_profile"]
        raw_text = (raw_text or "").strip()

        action_data = {}
        clean_reply = raw_text
        action_match = re.search(r"```json:action\s*([\s\S]*?)\s*```", raw_text)
        if action_match:
            try:
                action_data = json.loads(action_match.group(1))
            except Exception as json_err:
                logger.warning(f"[OnboardingAgent] Falha ao parsear json:action da IA: {json_err}")
        # O texto mostrado nunca leva o bloco, nem quando ele veio incompleto
        marker = raw_text.find(cls.ACTION_MARKER)
        if marker >= 0:
            clean_reply = raw_text[:marker].strip()

        suggested_name = action_data.get("suggested_project_name") or current_project_name
        detected_prof = action_data.get("detected_profile") or current_profile
        chips = action_data.get("chips") or []
        step = action_data.get("step") or "discussing"
        ready_to_create = bool(action_data.get("ready_to_create"))

        # Fallback de chips se a IA não gerou
        if not chips:
            if not current_project_name and not suggested_name:
                chips = [
                    {"label": "Como o Talho me ajuda?", "value": "me explique melhor como o programa funciona"},
                    {"label": "Usar perfil econômico", "value": "Quero o perfil Documentário Econômico"},
                    {"label": "Pular para o editor", "action": "skip_nle"}
                ]
            elif not current_profile and not detected_prof:
                chips = [
                    {"label": "Documentário Econômico", "value": "Documentário Econômico"},
                    {"label": "Entrevista Ágil", "value": "Entrevista Ágil"},
                    {"label": "Cinema Nuvem SOTA", "value": "Cinema Nuvem SOTA"}
                ]

        return {
            "reply": clean_reply,
            "suggested_project_name": suggested_name,
            "detected_profile": detected_prof,
            "step": step,
            "chips": chips,
            "ready_to_create": ready_to_create,
            "api_status": "ok",
            # Modelo que de fato respondeu (a OpenRouter devolve o ID resolvido, útil com aliases ~…-latest)
            "model": served_model or req["model_name"],
            "requested_model": req["model_name"],
        }

    @classmethod
    def _http_error(cls, status_code: int, body: str, req: Dict[str, Any]) -> Dict[str, Any]:
        model_name = req["model_name"]
        if status_code == 401:
            logger.warning("[OnboardingAgent] Chave OpenRouter expirada ou inválida (401). Recorrendo ao motor nativo.")
            return req["local"](
                "expired_key",
                "**A chave da OpenRouter foi recusada** (expirada ou inválida), então quem responde é o assistente local. "
                "Cole uma chave nova aqui na conversa ou em Chaves e modelos."
            )
        logger.warning(f"[OnboardingAgent] Erro na API OpenRouter ({status_code}) com {model_name}: {body[:120]}")
        return req["local"](
            "model_error",
            f"**O modelo {model_name} não respondeu** (erro {status_code} da OpenRouter), então quem responde é o assistente local. "
            "Confira o modelo de texto em Chaves e modelos."
        )

    @classmethod
    def _timeout(cls, req: Dict[str, Any]) -> Dict[str, Any]:
        logger.error(f"[OnboardingAgent] {req['model_name']} passou de {cls.FIRST_TOKEN_TIMEOUT_S} s sem responder.")
        return req["local"](
            "timeout",
            f"**O modelo {req['model_name']} demorou mais de {cls.FIRST_TOKEN_TIMEOUT_S} s**, então quem responde é o assistente local."
        )

    @classmethod
    def chat(cls, message: str, history: List[Dict[str, str]] = None,
             current_project_name: Optional[str] = None,
             current_profile: Optional[str] = None,
             custom_api_key: Optional[str] = None) -> Dict[str, Any]:
        """Ponto de entrada do chat guiador com resolução de chave de API e inteligência profunda."""
        prep = cls._prepare(message, history, current_project_name, current_profile, custom_api_key)
        if "final" in prep:
            return prep["final"]
        req = prep["request"]

        try:
            resp = requests.post(cls.OPENROUTER_URL, headers=req["headers"], json=req["payload"],
                                 timeout=cls.FIRST_TOKEN_TIMEOUT_S)
            if resp.status_code != 200:
                return cls._http_error(resp.status_code, resp.text, req)
            res_data = resp.json()
            raw_text = res_data.get("choices", [{}])[0].get("message", {}).get("content", "")
            return cls._finish(raw_text, res_data.get("model"), req)
        except requests.Timeout:
            return cls._timeout(req)
        except Exception as e:
            logger.error(f"[OnboardingAgent] Exceção na chamada LLM: {e}")
            return req["local"]("offline_mode")

    @classmethod
    def chat_stream(cls, message: str, history: List[Dict[str, str]] = None,
                    current_project_name: Optional[str] = None,
                    current_profile: Optional[str] = None,
                    custom_api_key: Optional[str] = None) -> Iterator[Dict[str, Any]]:
        """Mesma conversa de chat(), mas o texto sai aos poucos.

        Eventos: {"type": "start", "model"} quando a chamada sai; {"type": "delta", "text"} a cada
        trecho novo; {"type": "done", **resposta} no fim (mesmo formato de chat()). Quando não há
        chamada ao modelo, ou ela falha antes da primeira palavra, sai só o "done" com o fallback.
        O bloco json:action nunca vai nos deltas.
        """
        prep = cls._prepare(message, history, current_project_name, current_profile, custom_api_key)
        if "final" in prep:
            yield {"type": "done", **prep["final"]}
            return
        req = prep["request"]
        yield {"type": "start", "model": req["model_name"]}

        raw = ""
        sent = 0          # quantos caracteres de raw já foram mandados como delta
        served_model = None
        try:
            payload = dict(req["payload"], stream=True)
            with requests.post(cls.OPENROUTER_URL, headers=req["headers"], json=payload,
                               stream=True, timeout=cls.FIRST_TOKEN_TIMEOUT_S) as resp:
                if resp.status_code != 200:
                    yield {"type": "done", **cls._http_error(resp.status_code, resp.text, req)}
                    return
                # SSE sem charset no cabeçalho: o requests assumiria Latin-1 e quebraria os acentos
                resp.encoding = "utf-8"
                for line in resp.iter_lines(decode_unicode=True):
                    if not line or not line.startswith("data:"):
                        continue  # linhas ": OPENROUTER PROCESSING" mantêm a conexão viva
                    data = line[5:].strip()
                    if data == "[DONE]":
                        break
                    try:
                        chunk = json.loads(data)
                    except ValueError:
                        continue
                    if chunk.get("error"):
                        raise RuntimeError(chunk["error"].get("message", "erro no meio da resposta"))
                    served_model = served_model or chunk.get("model")
                    piece = (chunk.get("choices") or [{}])[0].get("delta", {}).get("content") or ""
                    if not piece:
                        continue
                    raw += piece
                    # Segura o fim do texto enquanto ele puder ser o começo do bloco json:action
                    marker = raw.find(cls.ACTION_MARKER)
                    if marker >= 0:
                        safe_end = marker
                    else:
                        safe_end = len(raw)
                        for k in range(min(len(cls.ACTION_MARKER) - 1, len(raw)), 0, -1):
                            if cls.ACTION_MARKER.startswith(raw[-k:]):
                                safe_end = len(raw) - k
                                break
                    if safe_end > sent:
                        yield {"type": "delta", "text": raw[sent:safe_end]}
                        sent = safe_end
        except requests.Timeout:
            if not raw:
                yield {"type": "done", **cls._timeout(req)}
                return
            logger.warning(f"[OnboardingAgent] {req['model_name']} parou no meio da resposta (timeout).")
        except Exception as e:
            logger.error(f"[OnboardingAgent] Exceção no streaming: {e}")
            if not raw:
                yield {"type": "done", **req["local"]("offline_mode")}
                return

        yield {"type": "done", **cls._finish(raw, served_model, req)}
