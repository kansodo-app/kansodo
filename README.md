# Kansodo

A task manager built with React, FastAPI, PostgreSQL, and Keycloak.

## Quick start

You'll need Docker Engine, Docker Compose v2, [just](https://just.systems/),
and OpenSSL. Start Docker and run commands from the repository root.

1. Create `dev/.env` if it doesn't exist.

   ```bash
   (umask 077 && cp -n dev/.env.example dev/.env)
   ```

2. Fill in the seven blank values under **Credentials** in `dev/.env`.
   Run `openssl rand -hex 32` separately for each password and secret.
3. Run `just dev-setup` to start the stack, route local email to Mailpit,
   and export the development CA certificate.
4. Trust `dev/certs/kansodo-local-ca.crt` on the device running your browser.
5. Open [Kansodo](https://localhost:5173), select **Create your account**,
   and follow the verification link in [Mailpit](http://localhost:8025).

The [API reference](https://localhost:8000/redoc) and
[Keycloak admin console](https://localhost:8080/admin/) are also available locally.

## Common commands

| Command             | Purpose                                       |
| ------------------- | --------------------------------------------- |
| `just dev-up`       | Rebuild and start services after code changes |
| `just dev-down`     | Stop services and keep data and certificates  |
| `just dev-ps`       | Check service health                          |
| `just logs backend` | Follow backend logs                           |
| `just dev-migrate`  | Apply database migrations                     |
| `just`              | List all commands                             |

## Development

Install Python 3.15+, uv, and Node.js with npm (CI uses Node.js 26).
Backend tests use PostgreSQL from the development stack.

```bash
uv sync --locked --project backend
npm --prefix frontend ci
just lint
just test
just build-frontend
```

`just lint` runs both checks below. Use `just format` to format Python and frontend files.

- `just lint-python` checks Python code and formatting with Ruff.
- `just lint-typescript` checks TypeScript and React with Oxlint and frontend formatting with Oxfmt.

For browser tests, run `just install-browsers` once, then `just test-e2e`
against the running stack. Set `PLAYWRIGHT_MAILPIT_URL` if the inbox uses
a different URL.

## Access from another device

Keep the localhost defaults in `dev/.env`. On the device running your browser,
replace `user@host` with the Docker host's SSH destination and leave the tunnel open.

```bash
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:5173:127.0.0.1:5173 \
  -L 127.0.0.1:8080:127.0.0.1:8080 \
  -L 127.0.0.1:8025:127.0.0.1:8025 \
  -L 127.0.0.1:8000:127.0.0.1:8000 user@host
```

Copy `dev/certs/kansodo-local-ca.crt` from the Docker host to that device,
trust it, and use the [quick start](#quick-start) links.

## Reminder worker outside development

Use the same database as the API. Keep IANA timezone data in sync across
PostgreSQL, the API and the reminder worker so deadlines and email agree
after clock changes. When Python uses a different release, set `PYTHONTZPATH`
to the absolute path of a matching zoneinfo directory before starting the API
and worker. Configure reminder email separately from Keycloak's verification email.

| Variable                                     | Purpose                                               |
| -------------------------------------------- | ----------------------------------------------------- |
| `KANSODO_APP_URL`                            | Public HTTPS origin for email links                   |
| `KANSODO_KEYCLOAK_INTERNAL_URL`              | Private Keycloak base URL over a protected connection |
| `KANSODO_REMINDER_CLIENT_SECRET`             | Secret shared by Keycloak and the worker              |
| `KANSODO_SMTP_HOST`, `KANSODO_SMTP_PORT`     | SMTP relay and port (default 587)                     |
| `KANSODO_SMTP_FROM`                          | Verified sender address                               |
| `KANSODO_SMTP_USER`, `KANSODO_SMTP_PASSWORD` | Relay credentials. Authentication requires STARTTLS.  |

Generate the shared secret with `openssl rand -hex 32` and rotate it on both
services together. Keep `/realms/kansodo/kansodo-account/reminder-recipient`
private. The worker looks up the verified address at send time. It needs no
user session and stores no email addresses in the queue.

Activate the backend environment, then run these commands from the repository root.

```bash
alembic -c backend/alembic.ini upgrade head
python -m kansodo.reminder_worker
```
