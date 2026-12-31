// Aviso de cópia de trabalho (proxy) cortada ou que não abre.
// Quem mede é o servidor (src/media/proxy_cortado.py); aqui só se distribui e se escreve o aviso.

const relogio = (segundos) => {
    const s = Math.floor(Number(segundos) || 0);
    const doisDigitos = (n) => String(n).padStart(2, "0");
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
    return h ? `${h}:${doisDigitos(m)}:${doisDigitos(s % 60)}` : `${m}:${doisDigitos(s % 60)}`;
};

/**
 * Põe `aviso_copia` em cada vídeo da lista (e tira de quem não tem mais).
 * Subclipe herda o aviso do vídeo de origem só se passar do fim da cópia.
 * Devolve true se algo mudou.
 */
export function marcarCopiasCortadas(videos, avisos) {
    let mudou = false;
    for (const v of videos || []) {
        let aviso = avisos[v.is_subclip ? v.parent_video_id : v.id] || null;
        if (aviso && v.is_subclip && Number(v.out) <= aviso.copia_s) aviso = null;
        if (JSON.stringify(v.aviso_copia || null) === JSON.stringify(aviso)) continue;
        mudou = true;
        if (aviso) v.aviso_copia = aviso;
        else delete v.aviso_copia;
    }
    return mudou;
}

/** Texto do aviso para a ficha e para a dica do selo; null quando a cópia está inteira. */
export function avisoDaCopia(video) {
    const a = video?.aviso_copia;
    if (!a) return null;
    const refazer = "Para refazer, ligue o HD com o original antes de gerar a cópia de novo.";
    if (a.estado === "ilegivel") {
        return { selo: "CÓPIA NÃO ABRE", titulo: "Cópia de trabalho não abre.",
                 texto: `O arquivo está incompleto: não há imagem nem som para tocar, e a IA não consegue analisar. ${refazer}` };
    }
    const fim = relogio(a.copia_s);
    return { selo: "CÓPIA CORTADA", titulo: "Cópia de trabalho cortada.",
             texto: `Ela vai até ${fim}, e o original tem ${relogio(a.original_s)}. Depois de ${fim} a imagem congela `
                  + `e, com o HD desligado, a IA não vê mais nada, mesmo que a transcrição continue. ${refazer}` };
}

/** Selo do cartão da biblioteca; "" quando a cópia está inteira. */
export function seloDaCopiaHtml(video, classe = "badge badge-copia-cortada") {
    const aviso = avisoDaCopia(video);
    if (!aviso) return "";
    return `<span class="${classe}" data-tooltip="${aviso.titulo} ${aviso.texto}"><i class="fa-solid fa-scissors"></i> ${aviso.selo}</span>`;
}
