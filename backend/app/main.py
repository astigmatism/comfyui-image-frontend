from __future__ import annotations

import asyncio
import json
import logging
import re
import sqlite3
import sys
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import TimeoutError as PoolTimeout
from starlette.datastructures import Headers, MutableHeaders
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .admission import Admission, AdmissionMiddleware
from .api import (
    admin,
    auth,
    auto_generation,
    checkpoint_tags,
    collections,
    comfyui_instances,
    demo_reels,
    events,
    favorites,
    gallery,
    generations,
    lora_groups,
    lora_images,
    preferences,
    prompt_assistant,
    prompt_generation,
    speech_to_text,
    uploads,
    workflows,
)
from .blocking import run_blocking
from .config import Settings, get_settings
from .container import AppContainer
from .db import run_migrations
from .errors import AppError
from .services.gallery import sweep_download_staging

logger = logging.getLogger(__name__)
_SAFE_REQUEST_ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,63}\Z")
_VERSIONED_FRONTEND_ASSET = re.compile(r"/assets/[0-9a-f]{64}/[^/]+\Z")


# The database says why a write failed inside the driver's own exception, and the class name
# hides it: every "database is locked" this appliance has produced logged as an anonymous
# OperationalError with a traceback but no reason, which is how a recurring lock went a full
# incident without ever naming itself. Only the driver layer is unwrapped. An arbitrary
# exception message can carry the account's own text, which this project keeps out of the log
# (docs/traceability.md, SEC-007/SEC-008), and SQLAlchemy renders bound parameters into its own
# message — for this application that includes captured workflow graphs.
_DRIVER_MESSAGE_LIMIT = 400


def _driver_failure(exc: BaseException | None) -> BaseException | None:
    """The DBAPI error beneath a SQLAlchemy wrapper, or the exception itself if it is one."""

    if isinstance(exc, sqlite3.Error):
        return exc
    original = getattr(exc, "orig", None)
    return original if isinstance(original, sqlite3.Error) else None


def _exception_message(exc: BaseException | None) -> str | None:
    failure = _driver_failure(exc)
    if failure is None:
        return None
    return " ".join(str(failure).split())[:_DRIVER_MESSAGE_LIMIT]


def _exception_code(exc: BaseException | None) -> str | None:
    failure = _driver_failure(exc)
    if isinstance(failure, sqlite3.Error):
        name = getattr(failure, "sqlite_errorname", None)
        if isinstance(name, str) and name.startswith("SQLITE_"):
            return name
        code = getattr(failure, "sqlite_errorcode", None)
        if isinstance(code, int):
            return str(code)
    return None


class JsonFormatter(logging.Formatter):
    @staticmethod
    def converter(timestamp: float | None) -> time.struct_time:
        return time.gmtime(timestamp)

    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "timestamp": self.formatTime(record, "%Y-%m-%dT%H:%M:%SZ"),
            "level": record.levelname,
            "logger": record.name,
            "message": record.getMessage(),
        }
        for key in (
            "request_id",
            "generation_id",
            "actor_user_id",
            "target_id",
            "action",
            # Why an enabled auto-generation loop is idle, and what it is waiting on.
            "reason",
            "blocking_id",
            "blocking_status",
            "blocking_age_seconds",
            "monitor",
            "shutdown_duration_seconds",
            "consecutive_failures",
            "backoff_seconds",
            "exception_class",
            "event_type",
            "restart_count",
            "method",
            "route",
            "status_code",
            "duration_ms",
            "queue_wait_ms",
            "client_disconnected",
            "service",
            "operation",
            "assistant_mode",
            "thinking_enabled",
            "thinking_effort",
            "attempt",
            "max_attempts",
            "candidate_attempt",
            "max_candidate_attempts",
            "rejection_reason",
            "failure_kind",
            "retryable",
            "upstream_status",
            "output_budget",
            "output_budget_attempt",
            "next_output_budget",
            "done_reason",
            "used_no_thinking_fallback",
            "fallback_thinking_enabled",
            "fallback_thinking_effort",
            "sent_thinking_effort",
            # LLM Router discovery and model selection (docs/llm-router-contract.md).
            "router_selection",
            "router_nsfw_preference",
            "router_named_models",
            "router_wait_seconds",
            "router_ignored_setting",
            "router_purpose",
            "router_outcome",
            "router_service",
            "router_previous_service",
            "router_selection_reason",
            "router_fallback",
            "router_nsfw",
            "router_configuration_id",
            "router_exclusive",
            "router_accepting_requests",
            "router_services",
            "router_offline_services",
            "router_revision",
            "router_subscribed",
            "router_code",
            "upstream_rejection_code",
            "router_action",
            "router_schema",
            "router_schema_version",
            "router_supported_schema_version",
        ):
            value = getattr(record, key, None)
            if value is not None:
                payload[key] = value
        if record.exc_info:
            payload["exception"] = (
                record.exc_info[0].__name__ if record.exc_info[0] else "Exception"
            )
            message = _exception_message(record.exc_info[1])
            if message is not None:
                payload["exception_message"] = message
            driver_code = _exception_code(record.exc_info[1])
            if driver_code is not None:
                payload["exception_code"] = driver_code
            traceback_frames: list[dict[str, Any]] = []
            traceback = record.exc_info[2]
            while traceback is not None:
                code = traceback.tb_frame.f_code
                traceback_frames.append(
                    {
                        "file": code.co_filename,
                        "line": traceback.tb_lineno,
                        "function": code.co_name,
                    }
                )
                traceback = traceback.tb_next
            payload["traceback"] = traceback_frames
        return json.dumps(payload, separators=(",", ":"), ensure_ascii=False)


def configure_logging(level: str) -> None:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    root = logging.getLogger()
    root.handlers.clear()
    root.addHandler(handler)
    root.setLevel(level.upper())
    logging.getLogger("httpx").setLevel(logging.WARNING)


def _normalized_request_route(scope: Scope) -> str:
    """Return a route template without query strings or caller-provided path content."""

    route = scope.get("route")
    route_path = getattr(route, "path", None)
    if isinstance(route_path, str) and route_path:
        return route_path
    if str(scope.get("path", "")).startswith("/api"):
        return "/api/<unmatched>"
    return "/<static>"


def _safe_request_id(raw_request_id: str | None) -> str:
    if raw_request_id is not None and _SAFE_REQUEST_ID.fullmatch(raw_request_id):
        return raw_request_id
    return str(uuid.uuid4())


class RequestContextMiddleware:
    """Attach safe request diagnostics and log through the final response body."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        request_id = _safe_request_id(Headers(scope=scope).get("x-request-id"))
        scope.setdefault("state", {})["request_id"] = request_id
        started_at = time.monotonic()
        status_code = 500
        client_disconnected = False

        async def receive_with_disconnect() -> Message:
            nonlocal client_disconnected
            message = await receive()
            if message["type"] == "http.disconnect":
                client_disconnected = True
            return message

        async def send_with_headers(message: Message) -> None:
            nonlocal client_disconnected, status_code
            if message["type"] == "http.response.start":
                status_code = int(message["status"])
                duration_ms = (time.monotonic() - started_at) * 1000
                headers = MutableHeaders(scope=message)
                headers["X-Request-ID"] = request_id
                headers["Server-Timing"] = f"app_ttfb;dur={duration_ms:.1f}"
                headers["X-Content-Type-Options"] = "nosniff"
                headers["Referrer-Policy"] = "same-origin"
                headers["X-Frame-Options"] = "DENY"
                headers["Permissions-Policy"] = "camera=(), microphone=(self), geolocation=()"
                headers["Content-Security-Policy"] = (
                    "default-src 'self'; img-src 'self' blob: data:; "
                    "style-src 'self' 'unsafe-inline'; script-src 'self'; "
                    "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'"
                )
                request_path = str(scope.get("path", ""))
                if status_code in {200, 206, 304} and _VERSIONED_FRONTEND_ASSET.fullmatch(
                    request_path
                ):
                    headers["Cache-Control"] = "public, max-age=31536000, immutable"
                elif request_path != "/api" and not request_path.startswith("/api/"):
                    headers["Cache-Control"] = "no-cache, must-revalidate"
            try:
                await send(message)
            except OSError:
                client_disconnected = True
                raise

        try:
            await self.app(scope, receive_with_disconnect, send_with_headers)
        except asyncio.CancelledError:
            status_code = 499
            client_disconnected = True
            raise
        finally:
            logger.info(
                "http_request_completed",
                extra={
                    "request_id": request_id,
                    "method": str(scope.get("method", "")),
                    "route": _normalized_request_route(scope),
                    "status_code": status_code,
                    "duration_ms": round((time.monotonic() - started_at) * 1000, 3),
                    "client_disconnected": client_disconnected,
                },
            )


def create_app(
    settings: Settings | None = None,
    *,
    comfy_transport: httpx.AsyncBaseTransport | None = None,
    ollama_transport: httpx.AsyncBaseTransport | None = None,
    speech_to_text_transport: httpx.AsyncBaseTransport | None = None,
) -> FastAPI:
    settings = settings or get_settings()
    configure_logging(settings.log_level)
    container = AppContainer(
        settings,
        comfy_transport=comfy_transport,
        ollama_transport=ollama_transport,
        speech_to_text_transport=speech_to_text_transport,
    )

    @asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await run_migrations(settings)
        # Alembic applies its CLI-oriented logging configuration while migrations run. Restore
        # the application's structured logger before startup continues and shutdown begins.
        configure_logging(settings.log_level)

        def bootstrap() -> None:
            with container.db.session_factory() as session:
                container.auth.ensure_bootstrap_admin(session)

        await run_blocking(bootstrap)
        await container.demo_reels.recover()
        container.ollama.log_configuration()
        # A client that disconnects mid-download leaves its staged archive behind on the
        # data volume, where nothing else reclaims it.
        await asyncio.to_thread(sweep_download_staging, settings)
        await container.lora_operations.recover()
        lag_monitor = asyncio.create_task(monitor_loop(), name="event-loop-lag")
        try:
            await container.generation_eta.start()
            container.start_workflow_discovery()
            if settings.enable_background_worker:
                await container.worker.start()
                await container.prompt_generation.start()
                await container.automation.start()
                await container.expectation_checks.start()
                await container.demo_reels.start()
            yield
        finally:
            admission.close()
            lag_monitor.cancel()
            await asyncio.gather(lag_monitor, return_exceptions=True)
            await container.close()

    app = FastAPI(
        title=settings.app_title,
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
        redoc_url=None,
    )
    admission = Admission()
    loop_metrics = {"event_loop_lag_ms": 0.0, "max_event_loop_lag_ms": 0.0}

    async def monitor_loop() -> None:
        while True:
            started = time.monotonic()
            await asyncio.sleep(0.25)
            lag = max(0, (time.monotonic() - started - 0.25) * 1000)
            loop_metrics["event_loop_lag_ms"] = round(lag, 1)
            loop_metrics["max_event_loop_lag_ms"] = max(
                loop_metrics["max_event_loop_lag_ms"], round(lag, 1)
            )

    app.add_middleware(AdmissionMiddleware, admission=admission)
    app.add_middleware(RequestContextMiddleware)
    app.state.container = container
    app.state.admission = admission

    @app.exception_handler(PoolTimeout)
    async def pool_timeout_handler(request: Request, exc: PoolTimeout) -> JSONResponse:
        return JSONResponse(
            status_code=503,
            headers={"Retry-After": "1"},
            content={
                "error": {
                    "code": "service_busy",
                    "message": "Database access is busy. Please retry shortly.",
                    "fields": {},
                    "details": {},
                    "request_id": request.state.request_id,
                }
            },
        )

    @app.exception_handler(AppError)
    async def app_error_handler(request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": exc.code,
                    "message": exc.message,
                    "fields": exc.fields,
                    "details": exc.details,
                    "request_id": getattr(request.state, "request_id", None),
                }
            },
        )

    @app.exception_handler(RequestValidationError)
    async def validation_error_handler(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        fields: dict[str, str] = {}
        for error in exc.errors():
            location = ".".join(str(part) for part in error.get("loc", [])[1:]) or "request"
            fields[location] = str(error.get("msg", "Invalid value."))
        return JSONResponse(
            status_code=422,
            content={
                "error": {
                    "code": "request_validation_failed",
                    "message": "The request could not be validated.",
                    "fields": fields,
                    "details": {},
                    "request_id": getattr(request.state, "request_id", None),
                }
            },
        )

    @app.exception_handler(StarletteHTTPException)
    async def http_error_handler(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        message = "Resource was not found." if exc.status_code == 404 else "Request failed."
        return JSONResponse(
            status_code=exc.status_code,
            content={
                "error": {
                    "code": "not_found" if exc.status_code == 404 else "http_error",
                    "message": message,
                    "fields": {},
                    "details": {},
                    "request_id": getattr(request.state, "request_id", None),
                }
            },
        )

    @app.exception_handler(Exception)
    async def unexpected_error_handler(request: Request, exc: Exception) -> JSONResponse:
        logger.exception(
            "unhandled_request_error",
            extra={"request_id": getattr(request.state, "request_id", None)},
        )
        return JSONResponse(
            status_code=500,
            content={
                "error": {
                    "code": "internal_error",
                    "message": "An unexpected server error occurred.",
                    "fields": {},
                    "details": {},
                    "request_id": getattr(request.state, "request_id", None),
                }
            },
        )

    @app.get("/api/health", tags=["operations"])
    async def health() -> JSONResponse:
        database_healthy = await container.db.healthcheck_async()
        worker = container.worker.health_snapshot()
        automation = container.automation.health_snapshot()
        healthy = database_healthy and bool(worker["ready"]) and bool(automation["ready"])
        return JSONResponse(
            status_code=200 if healthy else 503,
            content={
                "status": "ok" if healthy else "degraded",
                "database": database_healthy,
                "worker": worker,
                "automation": automation,
                "load": {
                    **admission.snapshot(),
                    **container.db.metrics(),
                    **loop_metrics,
                },
            },
        )

    app.include_router(auto_generation.router)
    app.include_router(demo_reels.router)
    app.include_router(auth.router)
    app.include_router(comfyui_instances.router)
    app.include_router(workflows.router)
    app.include_router(lora_images.router)
    app.include_router(lora_groups.router)
    app.include_router(lora_images.library_router)
    app.include_router(checkpoint_tags.router)
    app.include_router(uploads.router)
    app.include_router(prompt_assistant.router)
    app.include_router(prompt_generation.router)
    app.include_router(speech_to_text.router)
    app.include_router(preferences.router)
    app.include_router(collections.router)
    app.include_router(gallery.router)
    app.include_router(generations.router)
    app.include_router(favorites.router)
    app.include_router(events.router)
    app.include_router(admin.router)

    frontend_dist = Path(settings.frontend_dist)
    if frontend_dist.is_dir() and (frontend_dist / "index.html").is_file():
        app.mount("/", StaticFiles(directory=frontend_dist, html=True), name="frontend")
    else:

        @app.get("/", include_in_schema=False)
        def frontend_not_built() -> JSONResponse:
            return JSONResponse(
                status_code=503,
                content={
                    "error": {
                        "code": "frontend_not_built",
                        "message": (
                            "Frontend assets are not built. Run the documented build command."
                        ),
                    }
                },
            )

    return app
