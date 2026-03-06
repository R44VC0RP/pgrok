from __future__ import annotations

import asyncio
import os
import re
import socket
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Deque

from .config import (
    StoredConfig,
    resolve_runtime_config,
    to_api_model,
    validate_config_update,
    write_config_file,
)
from .models import (
    BasicResponseModel,
    ConfigUpdateModel,
    DaemonStateModel,
    RequestLogEntryModel,
    SessionMetaModel,
    SessionStartModel,
    TunnelStateModel,
)
from .proxy import LocalProxy, RequestPayload
from .stats import StatsTracker
from .tunnel import TunnelProcess, initial_tunnel_state, parse_tunnel_message


SUBDOMAIN_PATTERN = re.compile(r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$")
MAX_REQUESTS = 500
MAX_LOGS = 500


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def validate_subdomain(value: str) -> str:
    subdomain = value.strip().lower()
    if not SUBDOMAIN_PATTERN.fullmatch(subdomain):
        raise ValueError("Invalid subdomain. Use lowercase letters, numbers, and hyphens (1-63 chars).")
    return subdomain


def validate_port(value: int) -> int:
    if not isinstance(value, int) or value < 1 or value > 65535:
        raise ValueError("Invalid local port. Must be 1-65535.")
    return value


def find_available_port(preferred: int) -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            probe.bind(("127.0.0.1", preferred))
            return preferred
        except OSError:
            pass

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        return int(probe.getsockname()[1])


@dataclass(slots=True)
class ActiveSession:
    id: str
    subdomain: str
    local_port: int
    proxy_port: int
    webhook_mode: bool
    started_at: str
    stats: StatsTracker
    proxy: LocalProxy
    tunnel: TunnelProcess
    stop_requested: bool = False
    closed: bool = False


class SessionManager:
    def __init__(self) -> None:
        self._lock = asyncio.Lock()
        self._mode = "idle"
        self._session = SessionMetaModel()
        self._tunnel = initial_tunnel_state()
        self._requests: Deque[RequestLogEntryModel] = deque(maxlen=MAX_REQUESTS)
        self._logs: Deque[str] = deque(maxlen=MAX_LOGS)
        self._request_id = 0
        self._active: ActiveSession | None = None
        self._config: StoredConfig = resolve_runtime_config()
        self._target_host = self._config.target_host or os.getenv("PGROK_TARGET_HOST", "localhost").strip() or "localhost"
        self._updated_at = utc_now()

    def get_state(self) -> DaemonStateModel:
        stats = self._active.stats.snapshot() if self._active else self._empty_stats()
        return DaemonStateModel(
            mode=self._mode,  # type: ignore[arg-type]
            session=self._session,
            tunnel=self._tunnel,
            stats=stats,
            requests=list(self._requests),
            tunnelLogs=list(self._logs),
            config=to_api_model(self._config, self._target_host),
            updatedAt=self._updated_at,
        )

    def get_config(self):
        return to_api_model(self._config, self._target_host)

    async def save_config(self, update: ConfigUpdateModel):
        validated = validate_config_update(update)
        write_config_file(validated)
        self._config = resolve_runtime_config()
        self._target_host = self._config.target_host or "localhost"
        self._touch()
        return to_api_model(self._config, self._target_host)

    async def start_session(self, request: SessionStartModel) -> BasicResponseModel:
        async with self._lock:
            if self._active:
                return BasicResponseModel(ok=False, error="A tunnel is already running. Stop it first.")
            if not self._config.is_complete:
                return BasicResponseModel(
                    ok=False,
                    error="pgrok config missing. Save PGROK_HOST and PGROK_DOMAIN first.",
                )

            subdomain = validate_subdomain(request.subdomain)
            local_port = validate_port(request.localPort)
            proxy_port = find_available_port(local_port + 10000)

            self._requests.clear()
            self._logs.clear()
            self._request_id = 0
            self._mode = "starting"
            self._session = SessionMetaModel(
                subdomain=subdomain,
                localPort=local_port,
                proxyPort=proxy_port,
                webhookMode=request.webhookMode,
                startedAt=utc_now(),
            )
            self._tunnel = initial_tunnel_state()
            self._touch()

            session_id = f"{int(datetime.now(timezone.utc).timestamp() * 1000)}-{os.getpid()}"
            stats = StatsTracker()
            proxy = LocalProxy(
                listen_port=proxy_port,
                target_port=local_port,
                target_host=self._target_host,
                rewrite_host_header=not request.webhookMode,
                subdomain=subdomain,
                session_id=session_id,
                stats=stats,
                on_request=self._append_request,
            )
            tunnel = TunnelProcess(
                config=self._config,
                subdomain=subdomain,
                target_port=proxy_port,
                on_line=self._handle_tunnel_line,
                on_exit=self._handle_tunnel_exit,
            )

            try:
                await proxy.start()
                await tunnel.start()
            except Exception as exc:
                await proxy.stop()
                self._mode = "error"
                self._tunnel = TunnelStateModel(status="error", error=str(exc))
                self._touch()
                return BasicResponseModel(ok=False, error=f"Failed to start tunnel: {exc}")

            self._active = ActiveSession(
                id=session_id,
                subdomain=subdomain,
                local_port=local_port,
                proxy_port=proxy_port,
                webhook_mode=request.webhookMode,
                started_at=self._session.startedAt or utc_now(),
                stats=stats,
                proxy=proxy,
                tunnel=tunnel,
            )
            self._append_log(
                f"[session:{session_id}] starting https://{subdomain}.{self._config.domain} -> "
                f"{self._target_host}:{local_port} (proxy:{proxy_port}) webhookMode={request.webhookMode}"
            )
            return BasicResponseModel(ok=True)

    async def stop_session(self) -> BasicResponseModel:
        async with self._lock:
            session = self._active
            if not session:
                return BasicResponseModel(ok=False, error="No active tunnel.")

            session.stop_requested = True
            session.closed = True
            self._append_log(f"[session:{session.id}] stopped by user")

            await session.tunnel.stop()
            await session.proxy.stop()
            self._clear_session_state()
            return BasicResponseModel(ok=True)

    async def shutdown(self) -> None:
        async with self._lock:
            session = self._active
            if not session:
                return
            session.stop_requested = True
            session.closed = True
            await session.tunnel.stop()
            await session.proxy.stop()
            self._clear_session_state()

    def _append_log(self, line: str) -> None:
        self._logs.appendleft(f"{utc_now()} {line}")
        self._touch()

    def _append_request(self, payload: RequestPayload) -> None:
        session = self._active
        if not session:
            return
        self._request_id += 1
        self._requests.appendleft(
            RequestLogEntryModel(
                id=self._request_id,
                sessionId=session.id,
                subdomain=session.subdomain,
                timestamp=utc_now(),
                method=payload.method,
                path=payload.path,
                statusCode=payload.status_code,
                statusText=payload.status_text,
                durationMs=round(payload.duration_ms, 2),
            )
        )
        self._touch()

    def _handle_tunnel_line(self, line: str) -> None:
        self._append_log(line)
        self._tunnel = parse_tunnel_message(line, self._tunnel)
        if self._tunnel.status == "online":
            self._mode = "running"
        elif self._tunnel.status == "error":
            self._mode = "error"
        self._touch()

    async def _handle_tunnel_exit(self, code: int) -> None:
        async with self._lock:
            session = self._active
            if not session or session.closed:
                return

            session.closed = True
            try:
                await session.proxy.stop()
            except Exception:
                pass

            self._append_log(f"[session:{session.id}] ssh exited with code {code}")

            if session.stop_requested:
                self._clear_session_state()
                return

            self._active = None
            self._mode = "error"
            self._tunnel = self._tunnel.model_copy(
                update={"status": "error", "error": f"SSH connection lost (exit code {code})"}
            )
            self._touch()

    def _clear_session_state(self) -> None:
        self._active = None
        self._mode = "idle"
        self._session = SessionMetaModel()
        self._tunnel = initial_tunnel_state()
        self._touch()

    def _touch(self) -> None:
        self._updated_at = utc_now()

    @staticmethod
    def _empty_stats():
        return StatsTracker().snapshot()
