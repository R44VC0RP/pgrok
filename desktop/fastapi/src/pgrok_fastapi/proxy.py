from __future__ import annotations

import asyncio
from dataclasses import dataclass
from time import perf_counter
from typing import Callable

from aiohttp import ClientSession, ClientTimeout, WSMsgType, web
from multidict import CIMultiDict

from .models import RequestLogEntryModel
from .stats import StatsTracker


HOP_BY_HOP_HEADERS = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
}

WS_SPEC_HEADERS = {
    "upgrade",
    "connection",
    "sec-websocket-key",
    "sec-websocket-version",
    "sec-websocket-extensions",
    "sec-websocket-accept",
}


def strip_hop_by_hop(headers: CIMultiDict[str]) -> None:
    connection_header = headers.get("Connection") or headers.get("connection")
    if connection_header:
        for name in connection_header.split(","):
            headers.pop(name.strip(), None)
    for name in list(headers):
        if name.lower() in HOP_BY_HOP_HEADERS:
            headers.pop(name, None)


@dataclass(slots=True)
class RequestPayload:
    method: str
    path: str
    status_code: int
    status_text: str
    duration_ms: float


class LocalProxy:
    def __init__(
        self,
        *,
        listen_port: int,
        target_port: int,
        target_host: str,
        rewrite_host_header: bool,
        subdomain: str,
        session_id: str,
        stats: StatsTracker,
        on_request: Callable[[RequestPayload], None],
    ) -> None:
        self.listen_port = listen_port
        self.target_port = target_port
        self.target_host = target_host
        self.rewrite_host_header = rewrite_host_header
        self.subdomain = subdomain
        self.session_id = session_id
        self.stats = stats
        self.on_request = on_request
        self._runner: web.AppRunner | None = None
        self._site: web.TCPSite | None = None
        self._client: ClientSession | None = None

    async def start(self) -> None:
        timeout = ClientTimeout(total=None, sock_connect=10, sock_read=None)
        self._client = ClientSession(timeout=timeout, auto_decompress=True)
        app = web.Application(client_max_size=1024 * 1024 * 100)
        app.router.add_route("*", "/{path_info:.*}", self._handle_request)
        self._runner = web.AppRunner(app, access_log=None)
        await self._runner.setup()
        self._site = web.TCPSite(self._runner, "127.0.0.1", self.listen_port)
        await self._site.start()

    async def stop(self) -> None:
        if self._site:
            await self._site.stop()
            self._site = None
        if self._runner:
            await self._runner.cleanup()
            self._runner = None
        if self._client:
            await self._client.close()
            self._client = None

    async def _handle_request(self, request: web.Request) -> web.StreamResponse:
        if request.headers.get("Upgrade", "").lower() == "websocket":
            return await self._handle_websocket(request)
        return await self._handle_http(request)

    async def _handle_http(self, request: web.Request) -> web.StreamResponse:
        assert self._client is not None
        finish = self.stats.request_start()
        start = perf_counter()
        target_url = f"http://{self.target_host}:{self.target_port}{request.rel_url}"
        original_host = request.headers.get("Host", "")

        headers = CIMultiDict(request.headers)
        strip_hop_by_hop(headers)
        headers["Host"] = (
            f"{self.target_host}:{self.target_port}"
            if self.rewrite_host_header
            else (original_host or f"{self.target_host}:{self.target_port}")
        )

        prior_xff = request.headers.get("X-Forwarded-For")
        client_ip = request.headers.get("X-Real-Ip") or "127.0.0.1"
        headers["X-Forwarded-For"] = f"{prior_xff}, {client_ip}" if prior_xff else client_ip
        headers["X-Forwarded-Proto"] = request.headers.get("X-Forwarded-Proto") or "https"
        headers["X-Forwarded-Host"] = original_host
        headers["X-Forwarded-Port"] = "443"
        headers.pop("Accept-Encoding", None)

        try:
            async with self._client.request(
                request.method,
                target_url,
                headers=headers,
                data=request.content.iter_chunked(64 * 1024),
                allow_redirects=False,
            ) as upstream:
                duration_ms = (perf_counter() - start) * 1000
                self.stats.record_request(duration_ms)
                self.on_request(
                    RequestPayload(
                        method=request.method,
                        path=request.path_qs,
                        status_code=upstream.status,
                        status_text=upstream.reason or "",
                        duration_ms=duration_ms,
                    )
                )

                response_headers = CIMultiDict(upstream.headers)
                strip_hop_by_hop(response_headers)
                response_headers.pop("Content-Encoding", None)
                response_headers.pop("Content-Length", None)

                response = web.StreamResponse(
                    status=upstream.status,
                    reason=upstream.reason,
                    headers=response_headers,
                )
                await response.prepare(request)
                async for chunk in upstream.content.iter_chunked(64 * 1024):
                    await response.write(chunk)
                await response.write_eof()
                return response
        except Exception:
            duration_ms = (perf_counter() - start) * 1000
            self.stats.record_request(duration_ms)
            self.on_request(
                RequestPayload(
                    method=request.method,
                    path=request.path_qs,
                    status_code=502,
                    status_text="Bad Gateway",
                    duration_ms=duration_ms,
                )
            )
            return web.Response(
                status=502,
                text="502 Bad Gateway — local service not running\n",
                content_type="text/plain",
            )
        finally:
            finish()

    async def _handle_websocket(self, request: web.Request) -> web.StreamResponse:
        assert self._client is not None
        finish = self.stats.request_start()
        start = perf_counter()
        upstream_url = f"ws://{self.target_host}:{self.target_port}{request.rel_url}"
        original_host = request.headers.get("Host", "")

        forward_headers = {
            key: value
            for key, value in request.headers.items()
            if key.lower() not in WS_SPEC_HEADERS
        }
        forward_headers["Host"] = (
            f"{self.target_host}:{self.target_port}"
            if self.rewrite_host_header
            else (original_host or f"{self.target_host}:{self.target_port}")
        )

        protocol_header = request.headers.get("Sec-WebSocket-Protocol", "")
        protocols = [item.strip() for item in protocol_header.split(",") if item.strip()]

        try:
            upstream = await self._client.ws_connect(
                upstream_url,
                headers=forward_headers,
                protocols=protocols or None,
                max_msg_size=64 * 1024 * 1024,
                heartbeat=30,
            )
        except Exception:
            duration_ms = (perf_counter() - start) * 1000
            self.stats.record_request(duration_ms)
            self.on_request(
                RequestPayload(
                    method=request.method,
                    path=request.path_qs,
                    status_code=502,
                    status_text="Bad Gateway",
                    duration_ms=duration_ms,
                )
            )
            finish()
            return web.Response(
                status=502,
                text="502 Bad Gateway — local WebSocket service not running\n",
                content_type="text/plain",
            )

        downstream = web.WebSocketResponse(
            protocols=protocols or (),
            max_msg_size=64 * 1024 * 1024,
            heartbeat=30,
        )
        await downstream.prepare(request)

        duration_ms = (perf_counter() - start) * 1000
        self.stats.record_request(duration_ms)
        self.on_request(
            RequestPayload(
                method=request.method,
                path=request.path_qs,
                status_code=101,
                status_text="Switching Protocols",
                duration_ms=duration_ms,
            )
        )

        async def downstream_to_upstream() -> None:
            async for message in downstream:
                if message.type == WSMsgType.TEXT:
                    await upstream.send_str(message.data)
                elif message.type == WSMsgType.BINARY:
                    await upstream.send_bytes(message.data)
                elif message.type == WSMsgType.CLOSE:
                    await upstream.close()
                elif message.type == WSMsgType.ERROR:
                    break

        async def upstream_to_downstream() -> None:
            async for message in upstream:
                if message.type == WSMsgType.TEXT:
                    await downstream.send_str(message.data)
                elif message.type == WSMsgType.BINARY:
                    await downstream.send_bytes(message.data)
                elif message.type == WSMsgType.CLOSE:
                    await downstream.close()
                    break
                elif message.type == WSMsgType.ERROR:
                    break

        try:
            await asyncio.gather(downstream_to_upstream(), upstream_to_downstream())
        finally:
            finish()
            await upstream.close()
            await downstream.close()

        return downstream
