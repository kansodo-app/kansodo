DEV_ENV_FILE := env("DEV_ENV_FILE", "dev/.env")
compose := "docker compose --env-file " + quote(DEV_ENV_FILE) + " -f dev/compose.yaml"

# List available commands
default:
    @just --list

# Start the stack, export the local CA certificate, and enable local email
dev-setup: dev-up dev-certificate dev-mail

# Build and start the development stack
dev-up:
    {{ compose }} --profile mail up --build -d --wait

# Stop all services, including the local inbox, and keep volumes
dev-down:
    {{ compose }} --profile mail down

# Show service status
dev-ps:
    {{ compose }} ps

# Start Mailpit and route Keycloak email to it
dev-mail:
    {{ compose }} --profile mail up -d --wait mailpit keycloak
    {{ compose }} run --rm -e KANSODO_LOCAL_EMAIL=true keycloak-config

# Apply pending database migrations
dev-migrate:
    {{ compose }} run --build --rm migrate

# Export the local CA certificate for browser trust
dev-certificate:
    mkdir -p dev/certs
    {{ compose }} cp traefik:/certs/root.crt dev/certs/kansodo-local-ca.crt

# Follow logs for one service
logs service:
    {{ compose }} --profile mail logs -f -- {{ quote(service) }}

# Restart one service
restart service:
    {{ compose }} --profile mail restart --no-deps -- {{ quote(service) }}

# Run Python and frontend unit tests
test: test-backend test-frontend

# Run backend, Keycloak, and gateway tests
test-backend:
    uv run --project backend pytest backend/tests dev/keycloak/tests dev/gateway/tests

# Run frontend unit tests
test-frontend:
    npm --prefix frontend test

# Check types and build the frontend
build-frontend:
    npm --prefix frontend run build

# Install Playwright browsers and system dependencies
install-browsers:
    cd frontend && npx playwright install --with-deps

# Run Playwright tests against the running stack
test-e2e:
    npm --prefix frontend run test:e2e

# Format Python and frontend files
format:
    uv run --project backend ruff format .
    npm --prefix frontend run format

# Check Python and TypeScript linting and formatting
lint: lint-python lint-typescript

# Check TypeScript and React with Oxlint and frontend formatting with Oxfmt
lint-typescript:
    npm --prefix frontend run lint

# Check Python lint and formatting
lint-python:
    uv run --project backend ruff check .
    uv run --project backend ruff format --check .
