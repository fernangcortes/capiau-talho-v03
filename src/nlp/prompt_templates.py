"""Templates de prompt centralizados para chamadas de IA do CapIAu-Talho.

Delegam a resolução dos templates para o PromptRegistry para suportar
prompts editáveis pelo painel de configurações.
"""
from typing import Optional
from src.nlp.prompt_registry import get_prompt, PROMPT_REGISTRY, TRIAGE_CATEGORIES, _triage_categories_block, normalizar_categoria

# Rótulos amigáveis das categorias de triagem (para injetar em prompts e UI)
CATEGORY_LABELS = {
    "cena": "Cena",
    "bastidor": "Bastidor",
    "depoimento": "Depoimento",
    "convivio": "Convívio",
    "evento": "Evento",
    "teste": "Teste",
    "documento": "Documento",
    "terceiros": "Terceiros",
}

# Mantido para retrocompatibilidade com chamadores legados
VISION_PROMPT = PROMPT_REGISTRY["vision"]["default"]
TIMELINE_PERSONAS = {
    "montadora": PROMPT_REGISTRY["persona.montadora"]["default"],
    "diretora": PROMPT_REGISTRY["persona.diretora"]["default"],
    "sound_designer": PROMPT_REGISTRY["persona.sound_designer"]["default"],
    "colorista": PROMPT_REGISTRY["persona.colorista"]["default"],
}


def objetivo_do_projeto(project_id: Optional[int]) -> str:
    """O que o projeto está produzindo (ex.: 'making of do longa MONSTRO'). A mesma cena
    vale diferente num filme e no making of dele; a triagem precisa saber qual é o caso.
    Vazio quando não definido ou em falha (a triagem segue sem)."""
    if not project_id:
        return ""
    try:
        from src.db.connection import get_db
        with get_db() as conn:
            row = conn.execute("SELECT objetivo FROM project WHERE id = ?", (project_id,)).fetchone()
        return (row[0] or "").strip() if row else ""
    except Exception:
        return ""


def _triage_feedback_block(project_id: Optional[int]) -> str:
    """Últimas correções humanas de categoria viram exemplos no prompt (few-shot, E2.C3).

    Lê a tabela triage_feedback (alimentada pelos PATCH /category do E2.C2).
    Qualquer falha aqui degrada para prompt sem exemplos — nunca derruba a triagem.
    """
    if not project_id:
        return ""
    try:
        from src.services.settings_service import SettingsService
        limit = int(SettingsService.get_settings(project_id).get("triage.feedback_examples"))
    except Exception:
        limit = 6
    if limit <= 0:
        return ""

    try:
        from src.db.connection import get_db
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute(
                """SELECT f.media_kind, f.media_id, f.wrong_category, f.right_category, f.note,
                          COALESCE(v.title, v.filename, p.title, p.filename) AS label
                   FROM triage_feedback f
                   LEFT JOIN video v ON f.media_kind = 'video' AND v.id = f.media_id
                   LEFT JOIN photo p ON f.media_kind = 'photo' AND p.id = f.media_id
                   WHERE f.project_id = ?
                   ORDER BY f.id DESC LIMIT ?""",
                (project_id, limit)
            )
            rows = cursor.fetchall()
    except Exception:
        return ""

    if not rows:
        return ""

    lines = []
    for r in rows:
        label = r["label"] or f"{r['media_kind']} {r['media_id']}"
        wrong = r["wrong_category"] or "sem categoria"
        line = f'- "{label}": a IA classificou como \'{wrong}\' e o usuário corrigiu para \'{r["right_category"]}\''
        if r["note"]:
            line += f" (motivo: {r['note']})"
        lines.append(line)
    return (
        "\nCORREÇÕES RECENTES DO USUÁRIO NESTE PROJETO (respeite estes padrões em casos parecidos; "
        "a imagem continua mandando):\n" + "\n".join(lines) + "\n"
    )


def _script_context_block(project_id: Optional[int]) -> str:
    """Bloco compacto do UNIVERSO DA OBRA (P2.4/E3.C): personagens/locações/objetos
    CONFIRMADOS e de realm='story' (E-A3), para dar vocabulário de nomes às análises
    de visão/triagem — SEM nunca afirmar que o material analisado é uma cena do
    filme (o roteiro é só fonte de vocabulário, não um vínculo automático; convenção
    anti-viés do projeto).

    O filtro realm='story' é essencial e não é opcional: sem ele, as ~44 pessoas
    reais da equipe/elenco (realm='production', confirmadas pela desambiguação de
    rostos) apareceriam listadas como "personagens" do filme — o próprio Fernando
    segurando uma câmera virando "vocabulário da ficção". Objeto/locação de
    realm='story' (props e cenários do roteiro) entram normalmente: representam o
    universo narrativo, que é exatamente o que este bloco existe para descrever.

    Personagem com `linked_entity_id` (vínculo humano feito no painel de curadoria)
    ganha o sufixo "(interpretado por X)" — dá ao modelo de visão uma ponte honesta
    entre o nome fictício e a pessoa real que pode aparecer de verdade na imagem.

    Desligado por padrão (context.script_block_enabled) até o usuário validar num
    A/B que o bloco melhora a especificidade sem inventar vínculo. Qualquer falha
    aqui degrada para string vazia — nunca derruba a análise (mesma regra do
    _triage_feedback_block).
    """
    if not project_id:
        return ""
    try:
        from src.services.settings_service import SettingsService
        S = SettingsService.get_settings(project_id)
        if not S.get("context.script_block_enabled"):
            return ""
        max_chars = int(S.get("context.script_block_max_chars"))
    except Exception:
        return ""

    try:
        from src.db.connection import get_db
        with get_db() as conn:
            cursor = conn.cursor()
            cursor.execute("SELECT description FROM project WHERE id = ?", (project_id,))
            proj_row = cursor.fetchone()
            cursor.execute("""
                SELECT e.entity_type, e.name, e.description, COUNT(m.id) as mention_count,
                       le.name as linked_entity_name
                FROM entity e
                LEFT JOIN entity_mention m ON m.entity_id = e.id AND m.status != 'rejected'
                LEFT JOIN entity le ON le.id = e.linked_entity_id
                WHERE e.project_id = ? AND (e.status IS NULL OR e.status = 'confirmed')
                  AND e.realm = 'story'
                  AND e.entity_type IN ('person', 'location', 'object')
                GROUP BY e.id
                ORDER BY mention_count DESC, e.name
            """, (project_id,))
            rows = [dict(r) for r in cursor.fetchall()]
    except Exception:
        return ""

    if not rows:
        return ""

    def _fmt(r):
        extras = []
        if r.get("description"):
            extras.append(r["description"])
        if r.get("linked_entity_name"):
            extras.append(f"interpretado por {r['linked_entity_name']}")
        if extras:
            return f"{r['name']} ({'; '.join(extras)})"
        return r["name"]

    lines = []
    if proj_row and proj_row["description"]:
        first_sentence = proj_row["description"].strip().split(".")[0].strip()
        if first_sentence:
            lines.append(first_sentence + ".")

    # Já ordenado por mention_count DESC (a prioridade do corte); o teto por item
    # evita um elenco grande sozinho estourar o orçamento antes de somar o resto.
    for label, etype, cap in (("Personagens", "person", 40), ("Locações", "location", 25), ("Objetos/props", "object", 25)):
        names = [_fmt(r) for r in rows if r["entity_type"] == etype][:cap]
        if names:
            lines.append(f"{label}: " + ", ".join(names))

    if not lines:
        return ""

    header = (
        "\nUNIVERSO DO FILME (referência de nomes e termos do projeto — o material "
        "analisado PODE OU NÃO ter relação com o filme; NÃO afirme que a imagem é uma "
        "cena do filme; use estes nomes apenas quando a imagem os confirmar):\n"
    )
    block = header + "\n".join(lines) + "\n"

    if len(block) > max_chars:
        # Corte duro num limite de linha — nunca no meio de uma palavra.
        block = block[:max_chars].rsplit("\n", 1)[0] + "\n"
    return block


def get_triage_prompt(filename: str = "", folder_hint: str = "", transcript_snippet: str = "", known_entities: list = None, project_id: Optional[int] = None) -> str:
    """Gera o prompt de triagem (categoria Eixo A + título) com o contexto barato disponível."""
    context_lines = []
    objetivo = objetivo_do_projeto(project_id)
    if objetivo:
        context_lines.append(f"- Objetivo do projeto: {objetivo}")
    if filename:
        context_lines.append(f"- Nome do arquivo: {filename}")
    if folder_hint:
        context_lines.append(f"- Pasta de origem: {folder_hint}")
    if transcript_snippet:
        context_lines.append(f"- Trecho da transcrição do áudio: \"{transcript_snippet[:800]}\"")
    # Só pessoas: objeto citado aqui vira objeto "visto" (ver get_vision_prompt)
    pessoas = [e["name"] for e in (known_entities or []) if e.get("entity_type", "person") == "person"]
    if pessoas:
        context_lines.append(f"- Pessoas já catalogadas no projeto: {', '.join(pessoas[:30])}")

    context_block = ""
    if context_lines:
        context_block = "\nCONTEXTO DISPONÍVEL (pistas, não verdades absolutas — a imagem manda):\n" + "\n".join(context_lines) + "\n"

    # Few-shot com correções humanas (E2.C3) — entra pelo context_block para não
    # exigir mudança em templates 'triage' customizados pelo usuário.
    context_block += _triage_feedback_block(project_id)
    # Bloco compacto do roteiro (P2.4), mesma jogada — desligado por padrão.
    context_block += _script_context_block(project_id)

    return get_prompt(
        "triage",
        project_id=project_id,
        categories_block=_triage_categories_block(),
        context_block=context_block
    )


def get_vision_prompt(known_entities: list = None, detected_people: list = None, project_id: Optional[int] = None, category: Optional[str] = None) -> str:
    """Gera o prompt de visão estruturado, injetando entidades conhecidas do projeto.

    `category` é ignorada desde 06/10/2026: com a categoria no prompt ("descreva dentro
    desse contexto") a descrição confirmava a triagem, inclusive quando ela errava. A
    descrição fica independente e o resumo final confere a categoria com ela
    (docs/planos/REVISAO_CATEGORIAS.md, seção 11).

    `known_entities` também não entra no texto desde 22/12/2026: com os objetos do
    projeto na lista, o modelo os "via" onde não existiam. No Making of Monstro,
    "Lente 33mm" foi marcada em 1.346 e "celular" em 1.859 de 6.575 quadros; em 24
    quadros conferidos, tirar a lista zerou os falsos sem perder o celular real.
    O vínculo com as entidades é feito depois, comparando a resposta com o cadastro.
    """
    context_block = ""
    if detected_people:
        lines = []
        for p in detected_people:
            name = p["name"]
            bbox = p["bbox"]
            if bbox:
                lines.append(f"- '{name}': rosto localizado em [x_min={bbox[0]:.4f}, y_min={bbox[1]:.4f}, largura={bbox[2]:.4f}, altura={bbox[3]:.4f}]")
            else:
                lines.append(f"- '{name}': presente na cena")
        
        context_block += "\nRECONHECIMENTO FACIAL E LOCALIZAÇÃO DE ROSTOS CONFIRMADOS NESTA IMAGEM:\n" + "\n".join(lines)
        context_block += "\nIMPORTANTE: Use os nomes próprios acima para descrever a pessoa localizada em cada coordenada correspondente. Por exemplo, se a face de 'Fernando' está localizada em x_min=0.23, e a pessoa com essa face está segurando um objeto, descreva Fernando segurando o objeto. Isso evita confundir as ações de cada pessoa na cena."

    if context_block:
        context_block = (
            "\nCONTEXTO DO PROJETO (use os nomes exatos abaixo quando reconhecer as pessoas na imagem; "
            "NÃO invente nomes que não estejam na lista para pessoas que você não tem certeza):" + context_block + "\n"
        )

    # Bloco compacto do roteiro (P2.4): tem cabeçalho anti-viés próprio, então entra
    # FORA do wrapper acima (que é sobre reconhecimento facial/objetos, não sobre o
    # universo do roteiro). get_photo_vision_prompt chama esta função para montar sua
    # base — não repetir a injeção lá, senão duplica no prompt de foto.
    context_block += _script_context_block(project_id)

    return get_prompt("vision", project_id=project_id, context_block=context_block)


def get_photo_vision_prompt(known_entities: list = None, detected_people: list = None, project_id: Optional[int] = None) -> str:
    """Prompt de visão para FOTOS: descrição + triagem (categoria/título) em uma única chamada."""
    base = get_vision_prompt(known_entities, detected_people, project_id=project_id)
    cats = ", ".join([f"'{k}'" for k in TRIAGE_CATEGORIES.keys()])
    suffix = (
        "\n\nADICIONALMENTE, inclua no MESMO objeto JSON os campos de triagem desta foto:\n"
        f'  "categoria": a chave que melhor descreve a foto, entre: {cats}\n'
        '  "confianca": número de 0.0 a 1.0\n'
        '  "titulo": "título curto de 3 a 6 palavras específico desta foto"\n'
        "Definições das categorias:\n" + _triage_categories_block()
        + _triage_feedback_block(project_id)
    )
    return base + suffix


def get_enrichment_rewrite_prompt(original_description: str, entities: list, replacements: dict = None, project_id: Optional[int] = None) -> str:
    """Gera o prompt que reescreve uma descrição de visão substituindo termos genéricos pelos nomes confirmados."""
    entity_lines = []
    for e in entities or []:
        etype = {"person": "pessoa", "object": "objeto/equipamento", "location": "local"}.get(e.get("entity_type", "other"), "elemento")
        entity_lines.append(f"- {e['name']} ({etype})")
    entities_block = "\n".join(entity_lines) if entity_lines else "(nenhuma)"

    replacements_block = ""
    if replacements:
        lines = [f'- Substitua exatamente o trecho "{k}" por "{v}"' for k, v in replacements.items()]
        replacements_block = "\nSUBSTITUIÇÕES LITERAIS OBRIGATÓRIAS:\n" + "\n".join(lines)

    return get_prompt(
        "enrichment_rewrite",
        project_id=project_id,
        original_description=original_description,
        entities_block=entities_block,
        replacements_block=replacements_block
    )


def get_video_names_prompt(textos_json: str, nomes: list, quadros: str, project_id: Optional[int] = None) -> str:
    """Pede os textos do vídeo de volta só com os nomes confirmados no lugar dos termos genéricos."""
    return get_prompt("video_names", project_id=project_id, textos_json=textos_json,
                      nomes_block="\n".join(f"- {n}" for n in nomes), quadros_block=quadros)


def get_timeline_suggestion_prompt(persona: str, timeline_context: str, candidates_context: str, user_brief: str = "", project_id: Optional[int] = None) -> str:
    """Gera o prompt de sugestões de edição para a timeline com contexto real do corte atual."""
    try:
        persona_block = get_prompt(f"persona.{persona}", project_id=project_id)
    except KeyError:
        persona_block = get_prompt("persona.diretora", project_id=project_id)

    brief_block = f"\nPEDIDO ESPECÍFICO DO EDITOR: {user_brief}\n" if user_brief else ""

    return get_prompt(
        "timeline_suggestion",
        project_id=project_id,
        persona_block=persona_block,
        timeline_context=timeline_context,
        candidates_context=candidates_context,
        brief_block=brief_block
    )


def get_theme_naming_prompt(clusters_block: str, existing_themes: list = None, project_id: Optional[int] = None) -> str:
    """Gera o prompt para nomear clusters de conteúdo já agrupados por embeddings."""
    existing_block = ""
    if existing_themes:
        titles = "\n".join([f"- {t}" for t in existing_themes])
        existing_block = (
            "\nTEMAS JÁ EXISTENTES NO PROJETO (reutilize EXATAMENTE o mesmo título somente se o conteúdo "
            "da amostra realmente tratar do mesmo assunto; não force o reaproveitamento):\n"
            f"{titles}\n"
        )

    return get_prompt(
        "theme_naming",
        project_id=project_id,
        clusters_block=clusters_block,
        existing_block=existing_block
    )


def _summary_category_block(category: Optional[str]) -> str:
    category = normalizar_categoria(category)
    if category:
        label = CATEGORY_LABELS.get(category, category)
        return f"CLASSIFICAÇÃO DO ARQUIVO: '{label}' ({TRIAGE_CATEGORIES[category]}).\n"
    return ""


def get_interview_summary_prompt(formatted_transcript: str, project_id: Optional[int] = None, category: Optional[str] = None) -> str:
    """Gera o prompt para sumarização de entrevistas de depoimentos."""
    return get_prompt("interview_summary", project_id=project_id, formatted_transcript=formatted_transcript,
                      category_block=_summary_category_block(category))


def classificacao_block(project_id: Optional[int] = None) -> str:
    """Pede ao resumo com imagem que julgue a categoria. Ele NÃO recebe a categoria da
    triagem, para não confirmar por viés; o pipeline compara as duas depois."""
    linhas = ["CLASSIFIQUE TAMBÉM O VÍDEO, com base no que se vê e se ouve abaixo."]
    objetivo = objetivo_do_projeto(project_id)
    if objetivo:
        linhas.append(f"Objetivo do projeto: {objetivo}")
    linhas.append("Categorias:")
    linhas.append(_triage_categories_block())
    linhas.append('Inclua no MESMO objeto JSON: "categoria" (uma das chaves acima, a que ocupa mais tempo), '
                  '"categorias_secundarias" (lista; [] se não houver) e "fora_do_projeto" (true só se não '
                  'tiver relação com o projeto).')
    return "\n".join(linhas) + "\n"


def get_broll_summary_prompt(formatted_visuals: str, project_id: Optional[int] = None, category: Optional[str] = None) -> str:
    """Gera o prompt para sumarização de vídeos a partir de descrições de frames.
    `category` é ignorada: este resumo julga a categoria (classificacao_block)."""
    return get_prompt("broll_summary", project_id=project_id, formatted_visuals=formatted_visuals,
                      classificacao_block=classificacao_block(project_id))


def get_video_summary_prompt(formatted_transcript: str, formatted_visuals: str, project_id: Optional[int] = None,
                             category: Optional[str] = None) -> str:
    """Resumo único de vídeo com fala e imagem: um não sobrescreve mais o outro.
    `category` é ignorada: este resumo julga a categoria (classificacao_block)."""
    return get_prompt("video_summary", project_id=project_id, formatted_transcript=formatted_transcript,
                      formatted_visuals=formatted_visuals, classificacao_block=classificacao_block(project_id))


def get_theme_clustering_prompt(formatted_transcript: str, project_id: Optional[int] = None) -> str:
    """Gera o prompt para clusterização de temas narrativos a partir de blocos de transcrição."""
    return get_prompt("theme_clustering", project_id=project_id, formatted_transcript=formatted_transcript)


def get_chatbot_system_prompt(context_str: str, project_id: Optional[int] = None) -> str:
    """Gera o prompt de sistema para o chatbot RAG com base no contexto injetado."""
    return get_prompt("chatbot_system", project_id=project_id, context_str=context_str if context_str else "Nenhum material indexado ou correspondente encontrado no banco vetorial.")


def get_agent_system_prompt(timeline_context: str, context_str: str, project_id: Optional[int] = None) -> str:
    """Gera o prompt de sistema do agente de edição para guiar a agência e o function-calling."""
    return get_prompt("agent_system", project_id=project_id, timeline_context=timeline_context, context_str=context_str)
