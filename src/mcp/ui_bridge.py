"""Broker assíncrono em memória para comandos MCP <-> aba ativa da UI via SSE + ACK."""
from __future__ import annotations

import asyncio
import secrets
import threading
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Tuple


@dataclass
class _ClientSubscription:
    client_id: str
    loop: asyncio.AbstractEventLoop
    queue: asyncio.Queue[Dict[str, Any]]
    connected_at: float
    # Atualizado quando a aba ganha foco/visibilidade (POST /api/mcp/ui-focus).
    last_active_at: float = 0.0


@dataclass
class _PendingRequest:
    event: threading.Event
    result: Optional[Dict[str, Any]] = None
    target_client_id: Optional[str] = None


def _preference_key(sub: _ClientSubscription) -> Tuple[float, float]:
    return (sub.last_active_at, sub.connected_at)


class UIBridgeBroker:
    """Despacha cada comando das tools MCP para UMA aba do editor (a usada por último) e aguarda ACK.

    Broadcast para todas as abas fazia N abas aplicarem a mesma edição (e `save_timeline`
    criar N timelines). Agora só a aba alvo executa; as demais ficam em espera.
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._clients: Dict[str, _ClientSubscription] = {}
        self._pending: Dict[str, _PendingRequest] = {}
        self._last_ack_at: Optional[float] = None
        self._dispatched_count: int = 0

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> Tuple[str, asyncio.Queue[Dict[str, Any]]]:
        client_id = f"ui_{secrets.token_urlsafe(8)}"
        queue: asyncio.Queue[Dict[str, Any]] = asyncio.Queue(maxsize=128)
        now = time.time()
        with self._lock:
            self._clients[client_id] = _ClientSubscription(
                client_id=client_id,
                loop=loop,
                queue=queue,
                connected_at=now,
                last_active_at=0.0,
            )
        return client_id, queue

    def unsubscribe(self, client_id: str) -> None:
        with self._lock:
            self._clients.pop(client_id, None)
            for req_id, pending in list(self._pending.items()):
                if pending.target_client_id == client_id and not pending.event.is_set():
                    pending.result = {
                        "ok": False,
                        "req_id": req_id,
                        "target_client_id": client_id,
                        "error": "A aba alvo desconectou antes de confirmar o comando.",
                    }
                    pending.event.set()

    def mark_active(self, client_id: str) -> bool:
        """Marca a aba como a mais recente em uso (foco/visibilidade); ela passa a receber os comandos."""
        with self._lock:
            sub = self._clients.get(client_id)
            if sub is None:
                return False
            sub.last_active_at = time.time()
            return True

    def status(self) -> Dict[str, Any]:
        with self._lock:
            target = max(self._clients.values(), key=_preference_key, default=None)
            return {
                "connected_clients": len(self._clients),
                "target_client_id": target.client_id if target else None,
                "last_ack_at": self._last_ack_at,
                "dispatched_count": self._dispatched_count,
                "pending_count": len(self._pending),
            }

    def dispatch_and_wait(
        self,
        tool: str,
        args: Dict[str, Any],
        timeout: float = 25.0,
    ) -> Dict[str, Any]:
        with self._lock:
            # Ordem de preferência: aba usada por último; se o loop dela morreu, a próxima.
            subs: List[_ClientSubscription] = sorted(
                self._clients.values(), key=_preference_key, reverse=True
            )
            if not subs:
                return {
                    "ok": False,
                    "error": (
                        "Nenhuma aba do editor CapIAu-Talho conectada ao barramento UI ao vivo "
                        "(/api/mcp/ui-events)."
                    ),
                }
            req_id = f"req_{secrets.token_urlsafe(10)}"
            pending = _PendingRequest(event=threading.Event())
            self._pending[req_id] = pending
            self._dispatched_count += 1

        def _make_enqueue(sub: _ClientSubscription, payload: Dict[str, Any]):
            def _enqueue() -> None:
                try:
                    if sub.queue.full():
                        try:
                            sub.queue.get_nowait()
                        except asyncio.QueueEmpty:
                            pass
                    sub.queue.put_nowait(payload)
                except Exception:
                    pass
            return _enqueue

        target_id: Optional[str] = None
        for sub in subs:
            with self._lock:
                if sub.client_id not in self._clients:
                    continue
                pending.target_client_id = sub.client_id
            payload = {
                "req_id": req_id,
                "tool": tool,
                "args": dict(args or {}),
                "ts": time.time(),
                "target_client_id": sub.client_id,
            }
            try:
                sub.loop.call_soon_threadsafe(_make_enqueue(sub, payload))
            except RuntimeError:
                with self._lock:
                    pending.target_client_id = None
                    if pending.event.is_set():
                        pending.result = None
                        pending.event.clear()
                self.unsubscribe(sub.client_id)
                continue
            target_id = sub.client_id
            break

        if target_id is None:
            with self._lock:
                self._pending.pop(req_id, None)
            return {
                "ok": False,
                "req_id": req_id,
                "tool": tool,
                "error": "Nenhuma aba conectada permaneceu ativa antes do envio do comando.",
            }

        signaled = pending.event.wait(timeout=max(0.5, float(timeout)))
        with self._lock:
            slot = self._pending.pop(req_id, None)

        if not signaled or slot is None or slot.result is None:
            return {
                "ok": False,
                "req_id": req_id,
                "tool": tool,
                "target_client_id": target_id,
                "error": f"Timeout ({timeout}s) aguardando execução e ACK da UI para '{tool}'.",
            }
        result = dict(slot.result)
        result.setdefault("target_client_id", target_id)
        return result

    def resolve_ack(self, req_id: str, result: Dict[str, Any]) -> bool:
        with self._lock:
            pending = self._pending.get(req_id)
            if pending is None or pending.event.is_set():
                return False
            pending.result = dict(result or {})
            self._last_ack_at = time.time()
            pending.event.set()
            return True


UI_BRIDGE = UIBridgeBroker()
