from __future__ import annotations

from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request

from .models import BasicResponseModel, ConfigUpdateModel, SessionStartModel
from .session import SessionManager


@asynccontextmanager
async def lifespan(app: FastAPI):
    manager = SessionManager()
    app.state.manager = manager
    yield
    await manager.shutdown()


app = FastAPI(title="pgrok FastAPI Daemon", version="0.1.0", lifespan=lifespan)


def get_manager(request: Request) -> SessionManager:
    return request.app.state.manager  # type: ignore[return-value]


@app.get("/health")
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/api/state")
async def state(request: Request):
    return get_manager(request).get_state()


@app.get("/api/config")
async def config(request: Request):
    return get_manager(request).get_config()


@app.put("/api/config")
async def save_config(payload: ConfigUpdateModel, request: Request):
    try:
        return await get_manager(request).save_config(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/tunnel/start", response_model=BasicResponseModel)
async def start_session(payload: SessionStartModel, request: Request):
    try:
        return await get_manager(request).start_session(payload)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@app.post("/api/tunnel/stop", response_model=BasicResponseModel)
async def stop_session(request: Request):
    result = await get_manager(request).stop_session()
    if not result.ok:
        raise HTTPException(status_code=400, detail=result.error)
    return result
