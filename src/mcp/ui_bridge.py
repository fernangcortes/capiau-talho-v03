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


@dataclass
class _PendingRequest:
    event: threading.Event
    result: Optional[Dict[str, Any]] = None


class UIBridgeBroker:
    """Despacha comandos das tools MCP para a aba aberta do editor e aguarda ACK."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._clients: Dict[str, _ClientSubscription] = {}
        self._pending: Dict[str, _PendingRequest] = {}
        self._last_ack_at: Optional[float] = None
        self._dispatched_count: int = 0

    def subscribe(self, loop: asyncio.AbstractEventLoop) -> Tuple[str, asyncio.Queue[Dict[str, Any]]]:
        client_id = f"ui_{secrets.token_urlsafe(8)}"
        queue: asyncio.Queue[Dict[str, Any]] = asyncio.Queue(maxsize=128)
        with self._lock:
            self._clients[client_id] = _ClientSubscription(
                client_id=client_id,
                loop=loop,
                queue=queue,
                connected_at=time.time(),
            )
        return client_id, queue

    def unsubscribe(self, client_id: str) -> None:
        with self._lock:
            self._clients.pop(client_id, None)

    def status(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "connected_clients": len(self._clients),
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
            subs: List[_ClientSubscription] = list(self._clients.values())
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
            payload = {
                "req_id": req_id,
                "tool": tool,
                "args": dict(args or {}),
                "ts": time.time(),
            }

        def _enqueue(sub: _ClientSubscription) -> None:
            try:
                if sub.queue.full():
                    try:
                        sub.queue.get_nowait()
                    except asyncio.QueueEmpty:
                        pass
                sub.queue.put_nowait(payload)
            except Exception:
                pass

        # Envia para todas as abas conectadas (ex.: painel Browser da IDE e Chrome do usuário)
        delivered = 0
        for sub in subs:
            try:
                sub.loop.call_soon_threadsafe(_enqueue, sub)
                delivered += 1
            except RuntimeError:
                self.unsubscribe(sub.client_id)

        if delivered == 0:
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
                "error": f"Timeout ({timeout}s) aguardando execução e ACK da UI para '{tool}'.",
            }
        return dict(slot.result)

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
