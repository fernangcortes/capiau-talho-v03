// O que dizer quando um vídeo não tem transcrição na tela: nunca tentado, sem fala, sem áudio ou falhou.
// Vem de video.fala_resultado, gravado a cada tentativa (src/services/pipeline.py).

const dia = (utc) => {
    const d = utc ? new Date(String(utc).replace(" ", "T") + "Z") : null; // o SQLite grava em UTC, sem dizer
    return d && !isNaN(d) ? ` em ${d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" })}` : "";
};

/** @returns {{texto: string, botao: string}} botao vazio = nada a tentar */
export function situacaoDaFala(video) {
    const quando = dia(video?.fala_em);
    const motivo = video?.fala_motivo ? ` ${String(video.fala_motivo).replace(/\.$/, "")}.` : "";
    switch (video?.fala_resultado) {
        case "sem_fala": return { texto: `Sem fala, conferido${quando}.${motivo}`, botao: "Transcrever mesmo assim" };
        case "sem_audio": return { texto: "Arquivo sem som.", botao: "" };
        case "falhou": return { texto: `A transcrição falhou${quando}.${motivo}`, botao: "Tentar de novo" };
        default: return { texto: "Ainda sem transcrição.", botao: "Transcrever" };
    }
}

/** Preenche o painel com o aviso e, se couber, o botão. Usa textContent: o motivo pode trazer nome de arquivo. */
export function mostrarSemFala(painel, video, aoTentar) {
    const { texto, botao } = situacaoDaFala(video);
    const aviso = document.createElement("div");
    aviso.className = "empty-state-text";
    aviso.textContent = texto;
    painel.replaceChildren(aviso);
    if (!botao || !aoTentar) return;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "flat-sub-btn cyan-btn";
    b.style.cssText = "display:block; margin:10px auto 0; width:auto; padding:6px 12px; border:1px solid currentColor;";
    b.textContent = botao;
    b.addEventListener("click", aoTentar);
    aviso.appendChild(b);
}
