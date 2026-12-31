"""In-process entry point for a bundled application running under CPython."""

import json
from collections.abc import Callable, Mapping
from threading import RLock
from typing import Any

from sincpro_framework.entrypoints import RpcGateway


class MobileRuntime:
    """Use one instance per embedded application. Native code supplies a serial worker."""

    def __init__(
        self,
        bootstrap: Callable[[], RpcGateway],
        session_context: Callable[[], Mapping[str, Any]],
    ) -> None:
        self._bootstrap = bootstrap
        self._session_context = session_context
        self._lock = RLock()
        self._gateway: RpcGateway | None = None

    def start(self) -> None:
        with self._lock:
            if self._gateway is None:
                gateway = self._bootstrap()
                gateway.build()
                self._gateway = gateway

    def dispatch(self, request: str, idempotency_key: str | None) -> str:
        with self._lock:
            gateway = self._gateway
            if gateway is None:
                raise RuntimeError("Start the application before dispatch")
            payload = json.loads(request)
            if (
                not isinstance(payload, dict)
                or payload.get("jsonrpc") != "2.0"
                or type(payload.get("id")) is not int
                or not isinstance(payload.get("method"), str)
                or payload["method"] not in gateway.methods()
                or not isinstance(payload.get("params"), dict)
            ):
                raise ValueError("Expected a published RPC request")
            context = dict(self._session_context())
            if idempotency_key is not None:
                context["idempotency_key"] = idempotency_key
            reply = gateway.handle(payload, context=context)
            return json.dumps(reply, allow_nan=False)
