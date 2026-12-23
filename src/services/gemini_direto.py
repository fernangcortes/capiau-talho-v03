"""Chamadas de IA pela API do próprio Google (AI Studio), com volta automática à OpenRouter.

Serve para gastar o crédito que o usuário tem no AI Studio e para o modo lote com imagens,
que a OpenRouter não aceita (lá o lote exige imagem em link público).

`post_chat` recebe o MESMO payload das chamadas à OpenRouter e devolve um objeto com
`status_code`, `text` e `json()`, então entra no lugar do `requests.post` sem mudar quem chama.
"""
import threading
import time
from datetime import date
from typing import Any, Dict, Optional, Tuple

import requests

OPENROUTER_URL = "https://openrouter.ai/api/v1/chat/completions"
GOOGLE_BASE = "https://generativelanguage.googleapis.com"
GOOGLE_CHAT_URL = f"{GOOGLE_BASE}/v1beta/openai/chat/completions"

# US$ por milhão de tokens (entrada, saída), em ai.google.dev/gemini-api/docs/pricing, 21/12/2026.
# A API do Google não devolve o custo da chamada, ao contrário da OpenRouter. Lote = metade.
_PRECOS = {
    "gemini-3.1-flash-lite": (0.25, 1.50),
    "gemini-3.5-flash-lite": (0.30, 2.50),
    "gemini-3.8-flash": (0.75, 3.75),
    "gemini-helium": (1.50, 7.50),
    "gemini-3.1-pro-preview": (2.00, 12.00),
}

# Chave recusada, saldo no fim ou cota estourada: insistir a cada quadro só atrasaria a fila.
_PAUSA_S = 600.0
_pausa_ate = 0.0
_trava = threading.Lock()


def nome_google(modelo: Any) -> Optional[str]:
    """'google/gemini-x' -> 'gemini-x'; None para modelo de outro fabricante."""
    m = str(modelo or "")
    return m[len("google/"):] if m.startswith("google/gemini") else None


def rota_direta(S: Any, modelo: Any) -> Optional[str]:
    """Chave do Google se este modelo deve ir direto; None = segue pela OpenRouter."""
    if not nome_google(modelo) or S.get("llm.gemini_route") != "auto" or time.monotonic() < _pausa_ate:
        return None
    chave = S.api_key("gemini")
    return chave if isinstance(chave, str) and chave else None


def custo_usd(modelo: str, entrada: int, saida: int, lote: bool = False) -> Optional[float]:
    preco = _PRECOS.get(modelo)
    if not preco:
        return None
    if modelo == "gemini-3.8-flash" and date.today() >= date(2027, 1, 1):
        preco = (1.50, 7.50)  # fim do preço promocional anunciado pelo Google
    return (entrada * preco[0] + saida * preco[1]) / 1e6 * (0.5 if lote else 1.0)


class _Resposta:
    status_code = 200
    ok = True

    def __init__(self, corpo: Dict[str, Any]):
        self._corpo = corpo
        self.text = str(corpo)[:2000]

    def json(self) -> Dict[str, Any]:
        return self._corpo


def _corpo_google(payload: Dict[str, Any], nome: str) -> Dict[str, Any]:
    corpo = {k: v for k, v in payload.items() if k not in ("usage", "reasoning")}
    corpo["model"] = nome
    esforco = (payload.get("reasoning") or {}).get("effort")
    if esforco:
        corpo["reasoning_effort"] = esforco
    return corpo


def _tentar_google(payload: Dict[str, Any], nome: str, chave: str, timeout: float) -> Tuple[Optional[_Resposta], str]:
    global _pausa_ate
    try:
        r = requests.post(GOOGLE_CHAT_URL, headers={"Authorization": f"Bearer {chave}"},
                          json=_corpo_google(payload, nome), timeout=timeout)
    except Exception as e:
        return None, type(e).__name__
    texto = str(getattr(r, "text", ""))
    if r.status_code != 200:
        if r.status_code in (401, 402, 403, 429) or "valid api key" in texto.lower():
            with _trava:
                _pausa_ate = time.monotonic() + _PAUSA_S
        return None, f"HTTP {r.status_code}: {texto[:200].replace(chave, '***')}"
    j = r.json()
    if not isinstance(j, dict) or not j.get("choices"):
        return None, "resposta sem 'choices'"
    uso = j.setdefault("usage", {}) or {}
    entrada = int(uso.get("prompt_tokens") or 0)
    # O total inclui o que o modelo pensou, que é cobrado como saída
    saida = max(int(uso.get("total_tokens") or 0) - entrada, int(uso.get("completion_tokens") or 0))
    custo = custo_usd(nome, entrada, saida)
    if custo is not None:
        uso["cost"] = custo
    uso["rota"] = "google"
    return _Resposta(j), ""


def tem_rota(S: Any, modelo: Any) -> bool:
    """Há como chamar este modelo? (chave da OpenRouter ou rota direta)"""
    from src.services import deepseek_direto
    chave = S.api_key("openrouter")
    return bool((chave and chave != "your_openrouter_api_key_here") or rota_direta(S, modelo)
                or deepseek_direto.rota_direta(S, modelo))


def post_chat(S: Any, payload: Dict[str, Any], timeout: float, etiqueta: str = "IA") -> Any:
    """Google ou DeepSeek direto quando configurado e possível; senão, ou se falhar, OpenRouter."""
    from src.services import deepseek_direto
    chave = deepseek_direto.rota_direta(S, payload.get("model"))
    if chave:
        corpo, motivo = deepseek_direto.tentar(payload, chave, timeout)
        if corpo is not None:
            return _Resposta(corpo)
        print(f"[{etiqueta}] DeepSeek direta falhou ({motivo}); indo pela OpenRouter.")
    chave = rota_direta(S, payload.get("model"))
    if chave:
        resposta, motivo = _tentar_google(payload, nome_google(payload["model"]), chave, timeout)
        if resposta is not None:
            return resposta
        print(f"[{etiqueta}] Gemini direto falhou ({motivo}); indo pela OpenRouter.")
    return requests.post(OPENROUTER_URL, headers={
        "Authorization": f"Bearer {S.api_key('openrouter')}", "Content-Type": "application/json"},
        json=payload, timeout=timeout)
