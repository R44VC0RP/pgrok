from __future__ import annotations

import asyncio
import os
import shlex
import subprocess
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Awaitable, Callable

from .config import StoredConfig, expand_home
from .models import TunnelStateModel


SubprocessLineCallback = Callable[[str], None]
SubprocessExitCallback = Callable[[int], Awaitable[None]]


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def initial_tunnel_state() -> TunnelStateModel:
    return TunnelStateModel()


def parse_tunnel_message(line: str, state: TunnelStateModel) -> TunnelStateModel:
    if line.startswith("Provisioning TLS certificate"):
        return state.model_copy(update={"status": "provisioning_tls", "certStatus": "pending"})
    if line == "TLS certificate ready.":
        return state.model_copy(update={"certStatus": "ready"})
    if line.startswith("Warning: TLS certificate not yet ready"):
        return state.model_copy(update={"certStatus": "warning"})
    if line.startswith("pgrok tunnel active:"):
        url = line.replace("pgrok tunnel active: ", "", 1).strip()
        return state.model_copy(update={"status": "online", "url": url})
    if line.startswith("Error:"):
        return state.model_copy(update={"status": "error", "error": line})
    return state


def compute_remote_port(subdomain: str) -> int:
    result = subprocess.run(
        ["sh", "-c", f"printf '%s' {shlex.quote(subdomain)} | cksum"],
        capture_output=True,
        check=True,
        text=True,
    )
    output = result.stdout.strip()
    hash_value = int(output.split()[0])
    return 10000 + (hash_value % 50000)


@dataclass(slots=True)
class TunnelProcess:
    config: StoredConfig
    subdomain: str
    target_port: int
    on_line: SubprocessLineCallback
    on_exit: SubprocessExitCallback
    process: asyncio.subprocess.Process | None = None
    _tasks: list[asyncio.Task[None]] | None = None

    async def start(self) -> None:
        remote_port = compute_remote_port(self.subdomain)
        ssh_key = expand_home(self.config.ssh_key) if self.config.ssh_key else None

        ssh_args = [
            "ssh",
            "-tt",
            "-o",
            "ServerAliveInterval=30",
            "-o",
            "ServerAliveCountMax=3",
            "-o",
            "ConnectTimeout=10",
            "-o",
            "LogLevel=ERROR",
        ]

        if ssh_key:
            ssh_args.extend(["-i", ssh_key])

        ssh_args.extend(
            [
                "-R",
                f"{remote_port}:localhost:{self.target_port}",
                f"{self.config.user}@{self.config.host}",
                f"PYTHONUNBUFFERED=1 /usr/local/bin/pgrok-tunnel {self.subdomain} {remote_port}",
            ]
        )

        env = os.environ.copy()
        env["PYTHONUNBUFFERED"] = "1"

        self.process = await asyncio.create_subprocess_exec(
            *ssh_args,
            env=env,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.PIPE,
        )

        self._tasks = [
            asyncio.create_task(self._read_stream(self.process.stdout)),
            asyncio.create_task(self._read_stream(self.process.stderr)),
            asyncio.create_task(self._watch_exit()),
        ]

    async def stop(self) -> None:
        if not self.process:
            return
        if self.process.returncode is None:
            self.process.terminate()
            try:
                await asyncio.wait_for(self.process.wait(), timeout=2)
            except TimeoutError:
                self.process.kill()
                await self.process.wait()

        if self._tasks:
            for task in self._tasks:
                task.cancel()
            self._tasks = None

    async def _read_stream(self, stream: asyncio.StreamReader | None) -> None:
        if stream is None:
            return
        try:
            while True:
                line = await stream.readline()
                if not line:
                    return
                decoded = line.decode(errors="replace").strip()
                if decoded:
                    self.on_line(decoded)
        except asyncio.CancelledError:
            return

    async def _watch_exit(self) -> None:
        if not self.process:
            return
        code = await self.process.wait()
        await self.on_exit(code)
