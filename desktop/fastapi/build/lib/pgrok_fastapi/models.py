from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field


class AppConfigModel(BaseModel):
    host: str = ""
    domain: str = ""
    user: str = "pgrok"
    sshKey: str | None = None
    source: Literal["file", "env", "missing"] = "missing"
    configPath: str
    targetHost: str = "localhost"
    warning: str | None = None


class ConfigUpdateModel(BaseModel):
    host: str
    domain: str
    user: str = "pgrok"
    sshKey: str = Field(default="~/.ssh/id_ed25519")
    targetHost: str = "localhost"


class TunnelStateModel(BaseModel):
    status: Literal["connecting", "provisioning_tls", "online", "error"] = "connecting"
    url: str | None = None
    certStatus: Literal["pending", "ready", "warning"] = "pending"
    error: str | None = None


class SessionMetaModel(BaseModel):
    subdomain: str | None = None
    localPort: int | None = None
    proxyPort: int | None = None
    webhookMode: bool = False
    startedAt: str | None = None


class ConnectionStatsModel(BaseModel):
    totalRequests: int = 0
    openConnections: int = 0
    rate1m: float = 0.0
    rate5m: float = 0.0
    p50Ms: float = 0.0
    p90Ms: float = 0.0


class RequestLogEntryModel(BaseModel):
    id: int
    sessionId: str
    subdomain: str
    timestamp: str
    method: str
    path: str
    statusCode: int
    statusText: str
    durationMs: float


class SessionStartModel(BaseModel):
    subdomain: str
    localPort: int
    webhookMode: bool = False


class DaemonStateModel(BaseModel):
    mode: Literal["idle", "starting", "running", "error"] = "idle"
    session: SessionMetaModel = Field(default_factory=SessionMetaModel)
    tunnel: TunnelStateModel = Field(default_factory=TunnelStateModel)
    stats: ConnectionStatsModel = Field(default_factory=ConnectionStatsModel)
    requests: list[RequestLogEntryModel] = Field(default_factory=list)
    tunnelLogs: list[str] = Field(default_factory=list)
    config: AppConfigModel
    updatedAt: str


class BasicResponseModel(BaseModel):
    ok: bool
    error: str | None = None
