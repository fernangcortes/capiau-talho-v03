"""Chamadas de texto pela API da própria DeepSeek (platform.deepseek.com), com volta à OpenRouter.

Opcional: em 22/12/2026 ela custa um pouco mais que a OpenRouter fora do horário de pico, o dobro
dentro dele, e não oferece lote. Serve para quem prefere ter saldo lá ou não quer intermediário.
"""
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, Optional, Tuple

import requests

DEEPSEEK_CHAT_URL = "https://api.deepseek.com/chat/completions"

# US$ por milhão de tokens fora do pico (entrada em cache, entrada, saída), de
# api-docs.deepseek.com/quick_start/pricing, 22/12/2026. No pico é o dobro.
_PRECOS = {"deepseek-flash": (0.003, 0.15, 0.60), "deepseek-v4-pro": (0.022, 0.66, 1.98)}
_NOMES = {
    "deepseek-flash": "deepseek-flash",
    "deepseek/deepseek-flash": "deepseek-flash",
    "~deepseek/deepseek-flash-latest": "deepseek-flash",
    "deepseek/deepseek-v4.1-flash": "deepseek-flash",
    "deepseek/deepseek-v4-pro": "deepseek-v4-pro",
}
_PAUSA_S = 600.0
_pausa_ate = 0.0
_trava = threading.Lock()


def rota_direta(S: Any, modelo: Any) -> Optional[str]:
    """Chave da DeepSeek se este modelo deve ir direto; None = segue pela OpenRouter."""
    if modelo not in _NOMES or S.get("llm.deepseek_route") != "direta" or time.monotonic() < _pausa_ate:
        return None
    chave = S.api_key("deepseek")
    return chave if isinstance(chave, str) and chave else None


def horario_de_pico(agora: Optional[datetime] = None) -> bool:
    """01h-04h e 06h-10h UTC (22h-01h e 03h-07h em Brasília), em dia útil."""
    t = (agora or datetime.now(timezone.utc)).astimezone(timezone.utc)
    return t.weekday() < 5 and (1 <= t.hour < 4 or 6 <= t.hour < 10)


def custo_usd(nome: str, uso: Dict[str, Any], agora: Optional[datetime] = None) -> Optional[float]:
    if nome not in _PRECOS:
        return None
    cache, entrada, saida = _PRECOS[nome]
    total = int(uso.get("prompt_tokens") or 0)
    lidos = min(total, int(uso.get("prompt_cache_hit_tokens") or 0))
    valor = (lidos * cache + (total - lidos) * entrada + int(uso.get("completion_tokens") or 0) * saida) / 1e6
    return valor * (2 if horario_de_pico(agora) else 1)


def _corpo(payload: Dict[str, Any]) -> Dict[str, Any]:
    corpo = {k: v for k, v in payload.items() if k not in ("usage", "reasoning")}
    corpo["model"] = _NOMES[payload["model"]]
    esforco = (payload.get("reasoning") or {}).get("effort")
    if esforco == "none":
        corpo["thinking"] = {"type": "disabled"}
    elif esforco:
        corpo["reasoning_effort"] = esforco
    return corpo


def tentar(payload: Dict[str, Any], chave: str, timeout: float) -> Tuple[Any, str]:
    """(resposta, "") ou (None, motivo). Chave recusada ou sem saldo pausa a rota por 10 minutos."""
    global _pausa_ate
    try:
        r = requests.post(DEEPSEEK_CHAT_URL, headers={"Authorization": f"Bearer {chave}"}, json=_corpo(payload), timeout=timeout)
    except Exception as e:
        return None, type(e).__name__
    if r.status_code != 200:
        if r.status_code in (401, 402, 403, 429):
            with _trava:
                _pausa_ate = time.monotonic() + _PAUSA_S
        return None, f"HTTP {r.status_code}: {str(getattr(r, 'text', ''))[:200].replace(chave, '***')}"
    j = r.json()
    if not isinstance(j, dict) or not j.get("choices"):
        return None, "resposta sem 'choices'"
    # A DeepSeek avisa na documentação que o texto pode vir só com espaços
    if not str((j["choices"][0].get("message") or {}).get("content") or "").strip():
        return None, "resposta vazia"
    uso = j.setdefault("usage", {}) or {}
    custo = custo_usd(_corpo(payload)["model"], uso)
    if custo is not None:
        uso["cost"] = custo
    uso["rota"] = "deepseek"
    return j, ""
