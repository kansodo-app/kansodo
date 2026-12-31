import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from sqlalchemy import text
from sqlalchemy.exc import OperationalError, SQLAlchemyError, TimeoutError
from sqlalchemy.orm import sessionmaker

from kansodo.account_service import AccountService
from kansodo.api import public
from kansodo.api.auth import TokenVerifier
from kansodo.api.dependencies import SessionDep, validate_query
from kansodo.api.middleware import NoStoreMiddleware, RequestBodyLimitMiddleware
from kansodo.api.rate_limits import configure_rate_limits
from kansodo.api.responses import Health
from kansodo.api.routes import account, analytics, tags, tasks, tokens, workspaces
from kansodo.config import Settings
from kansodo.db.engine import make_engine


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    engine = make_engine(settings.database_url)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        try:
            yield
        finally:
            try:
                app.state.account_service.close()
            finally:
                engine.dispose()

    app = FastAPI(
        title="Kansodo API",
        version="0.1.0",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        # Even error messages, field locations, and context can contain submitted
        # secrets. Never serialize or log the exception or its request body.
        return JSONResponse(
            status_code=422,
            content={
                "detail": "Some values are missing or invalid. Check your input and try again."
            },
        )

    @app.exception_handler(OperationalError)
    @app.exception_handler(TimeoutError)
    async def database_unavailable(request: Request, exc: Exception):
        # Do not log SQL parameters, credentials, or user-supplied URLs.
        logging.getLogger(__name__).warning(
            "Database unavailable on %s %s (%s, SQLSTATE %s)",
            request.method,
            request.scope["route"].path,
            type(exc).__name__,
            getattr(getattr(exc, "orig", None), "sqlstate", None),
        )
        return JSONResponse(
            status_code=503,
            content={"detail": "Kansodo is temporarily unavailable. Please try again later."},
        )

    @app.exception_handler(Exception)
    async def server_error(request: Request, exc: Exception):
        # Unhandled errors are rendered outside user middleware by Starlette.
        return PlainTextResponse(
            "Internal Server Error", status_code=500, headers={"Cache-Control": "no-store"}
        )

    app.state.session_factory = sessionmaker(bind=engine, expire_on_commit=False)
    app.state.token_verifier = TokenVerifier(settings)
    app.state.account_service = AccountService(settings)
    configure_rate_limits(app)
    # CORS wraps the limiter so browser clients can read rejection responses.
    app.add_middleware(RequestBodyLimitMiddleware)
    app.add_middleware(NoStoreMiddleware)
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_methods=["GET", "POST", "PATCH", "DELETE"],
        allow_headers=["Authorization", "Content-Type"],
        expose_headers=[
            "Retry-After",
            "X-RateLimit-Limit",
            "X-RateLimit-Remaining",
            "X-RateLimit-Reset",
        ],
    )

    @app.get("/api/health", tags=["health"], response_model=Health)
    def health(request: Request, session: SessionDep):
        validate_query(request)
        try:
            session.execute(text("SELECT 1"))
        except SQLAlchemyError as exc:
            raise HTTPException(
                status_code=503,
                detail="Kansodo is temporarily unavailable. Please try again later.",
            ) from exc
        return {"status": "ok"}

    app.include_router(account.router)
    app.include_router(tokens.router)
    app.include_router(tags.router)
    app.include_router(tasks.router)
    app.include_router(analytics.router)
    app.include_router(workspaces.router)
    public.install(app, health)
    return app


app = create_app()
