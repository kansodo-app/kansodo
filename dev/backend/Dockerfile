FROM python:3.15.3-slim-trixie@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a AS base

RUN apt-get update \
    && apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

FROM base AS build

RUN pip install --no-cache-dir uv==0.14.0

COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project

COPY backend/src ./src
RUN uv sync --locked --no-dev --no-editable

FROM base AS runtime

RUN useradd --create-home app

COPY --from=build /app/.venv ./.venv
COPY backend/alembic.ini ./
COPY backend/migrations ./migrations

USER app

EXPOSE 8000

CMD [".venv/bin/uvicorn", "kansodo.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
