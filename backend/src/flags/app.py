"""HTTP routes and loopback request boundary for the flags application."""

import json
import re
from html import escape
from pathlib import Path
from typing import Annotated
from urllib.parse import urlsplit

from fastapi import FastAPI, Query, Request, Response
from fastapi.encoders import jsonable_encoder
from fastapi.exceptions import RequestValidationError
from fastapi.responses import HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .db import Database
from .models import (
    Detail,
    Environment,
    EnvironmentID,
    Evaluation,
    EvaluationInput,
    Flag,
    FlagInput,
    FlagKey,
    FlagUpdate,
    Health,
    Project,
    ProjectInput,
)
from .service import ENVIRONMENTS, Conflict, Flags, MissingResource

DEFAULT_ORIGINS = ("http://127.0.0.1:8039", "http://127.0.0.1:5039")


def checked_origins(origins: tuple[str, ...]) -> tuple[str, ...]:
    for origin in origins:
        if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{1,5}", origin):
            raise ValueError("Only exact http://127.0.0.1:PORT origins are supported")
        port = urlsplit(origin).port
        if port is None or not 1 <= port <= 65535:
            raise ValueError("Origin port is outside the supported range")
    if not origins:
        raise ValueError("At least one allowed origin is required")
    return origins


def create_app(
    database_path: Path,
    frontend_dir: Path | None = None,
    *,
    allowed_origins: tuple[str, ...] = DEFAULT_ORIGINS,
) -> FastAPI:
    """Create an independently configured app; import never opens a database."""
    origins = checked_origins(allowed_origins)
    hosts = {urlsplit(origin).netloc for origin in origins}
    service = Flags(Database(database_path))
    app = FastAPI(
        title="Project 039 · Feature Flag Management Platform",
        version="1.0.0",
        docs_url=None,
        redoc_url=None,
    )
    app.state.flags = service

    @app.middleware("http")
    async def local_boundary(request: Request, call_next):
        if (
            len(request.headers.getlist("host")) != 1
            or request.headers.get("host") not in hosts
        ):
            return JSONResponse({"detail": "Untrusted request host"}, status_code=400)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            if request.headers.getlist("origin") not in [
                [origin] for origin in origins
            ] or request.headers.getlist("x-requested-with") != ["Project100"]:
                return JSONResponse(
                    {"detail": "Mutation origin or request header rejected"},
                    status_code=403,
                )
            if (
                request.method in {"POST", "PUT", "PATCH", "DELETE"}
                and request.headers.get("content-type", "").split(";")[0]
                != "application/json"
            ):
                return JSONResponse({"detail": "Use application/json"}, status_code=415)
        response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Cache-Control"] = "no-store"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; "
            "style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
            "connect-src 'self'; frame-ancestors 'none'"
        )
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid_request(_request, exc):
        # Escaped JSON also safely reports malformed surrogate input rejected
        # by the model, without failing during UTF-8 response encoding.
        return Response(
            json.dumps({"detail": jsonable_encoder(exc.errors())}, ensure_ascii=True),
            status_code=422,
            media_type="application/json",
        )

    @app.exception_handler(MissingResource)
    async def missing(_request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=404)

    @app.exception_handler(ValueError)
    async def invalid_value(_request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=422)

    @app.get("/api/health", response_model=Health)
    def health():
        with service.database.connect() as conn:
            conn.execute("SELECT 1").fetchone()
        return {
            "status": "ok",
            "application": "project100-flags",
            "schema_version": 1,
        }

    @app.exception_handler(Conflict)
    async def conflict(_request, exc):
        return JSONResponse({"detail": str(exc), "latest": exc.latest}, status_code=409)

    @app.get("/api/projects", response_model=list[Project])
    def projects():
        return service.projects()

    @app.post("/api/projects", response_model=Project, status_code=201)
    def create_project(data: ProjectInput):
        return service.create_project(data)

    @app.get("/api/environments", response_model=list[Environment])
    def environments():
        return ENVIRONMENTS

    @app.get(
        "/api/projects/{project_id}/environments/{environment}/flags",
        response_model=list[Flag],
    )
    def flags(
        project_id: str,
        environment: EnvironmentID,
        q: Annotated[str, Query(max_length=200)] = "",
    ):
        return service.flags(project_id, environment, q)

    @app.post(
        "/api/projects/{project_id}/environments/{environment}/flags",
        response_model=Detail,
        status_code=201,
    )
    def create_flag(project_id: str, environment: EnvironmentID, data: FlagInput):
        return service.create_flag(project_id, environment, data)

    @app.get(
        "/api/projects/{project_id}/environments/{environment}/flags/{key}",
        response_model=Detail,
    )
    def flag(project_id: str, environment: EnvironmentID, key: FlagKey):
        return service.detail(project_id, environment, key)

    @app.put(
        "/api/projects/{project_id}/environments/{environment}/flags/{key}",
        response_model=Detail,
    )
    def update_flag(
        project_id: str, environment: EnvironmentID, key: FlagKey, data: FlagUpdate
    ):
        return service.update_flag(project_id, environment, key, data)

    @app.post(
        "/api/projects/{project_id}/environments/{environment}/evaluate",
        response_model=Evaluation,
    )
    def evaluate(project_id: str, environment: EnvironmentID, data: EvaluationInput):
        return service.evaluate(project_id, environment, data)

    @app.get("/docs", response_class=HTMLResponse, include_in_schema=False)
    def documentation():
        schema = app.openapi()
        operations = "".join(
            "<details><summary>"
            + escape(method.upper() + " " + path)
            + "</summary><pre>"
            + escape(json.dumps(operation, indent=2))
            + "</pre></details>"
            for path, methods in schema["paths"].items()
            for method, operation in methods.items()
        )
        return (
            "<!doctype html><html lang='en'><meta charset='utf-8'>"
            "<meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<title>Flags API reference</title><style>"
            "body{font:1rem system-ui;max-width:70rem;margin:2rem auto;padding:1rem}"
            "summary{cursor:pointer;padding:.8rem;background:#e9f1ef;margin-top:1rem}"
            "pre{white-space:pre-wrap;overflow-wrap:anywhere}"
            ":focus-visible{outline:3px solid #086b57}</style><main>"
            "<h1>Flags API reference</h1><p>Generated from the OpenAPI contract. "
            "<a href='/openapi.json'>Download OpenAPI JSON</a>.</p>"
            "<p>Mutations require an allowed Origin and "
            "X-Requested-With: Project100 header. "
            "Only synthetic development and staging configurations are supported; "
            "evaluation never executes expressions.</p>"
            + operations
            + "<h2>Models</h2><pre>"
            + escape(json.dumps(schema.get("components", {}), indent=2))
            + "</pre></main></html>"
        )

    if frontend_dir is not None:
        directory = frontend_dir.resolve(strict=True)
        if not directory.is_dir() or not (directory / "index.html").is_file():
            raise ValueError("Frontend directory must contain a production index.html")
        app.mount("/", StaticFiles(directory=directory, html=True), name="frontend")
    return app
