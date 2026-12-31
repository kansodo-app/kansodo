# Kansodo

A task manager built with React, FastAPI, PostgreSQL, and Keycloak.

## Quick start

Start Docker Engine and install Docker Compose v2 and [just](https://just.systems/).
Run commands from the project root.

1. Create `dev/.env` if you don't already have one.

   ```bash
   (umask 077 && cp -n dev/.env.example dev/.env)
   ```

2. Run `openssl rand -hex 32` separately for each of the three passwords and
   `KANSODO_REMINDER_CLIENT_SECRET`. Fill in the four values in `dev/.env`.
3. Start the stack with `just dev-setup`. This also enables Mailpit and
   exports the development CA certificate.
4. Trust `dev/certs/kansodo-local-ca.crt` on the device running your browser.
   Open [Kansodo](https://localhost:5173), select **Create your account**, and
   follow the verification link in [Mailpit](http://localhost:8025).

## Access from another device

Keep the localhost settings in `dev/.env`. On your computer, replace `user@host`
with the Docker host's SSH destination and leave this command running.

```bash
ssh -N -o ExitOnForwardFailure=yes \
  -L 127.0.0.1:5173:127.0.0.1:5173 \
  -L 127.0.0.1:8080:127.0.0.1:8080 \
  -L 127.0.0.1:8025:127.0.0.1:8025 \
  -L 127.0.0.1:8000:127.0.0.1:8000 user@host
```

Trust the Docker host's development CA certificate on your computer.
Use the same local links for [Kansodo](https://localhost:5173),
[Keycloak](https://localhost:8080/admin/), [Mailpit](http://localhost:8025),
and [API documentation](https://localhost:8000/redoc).

## Common commands

| Command             | Purpose                                      |
| ------------------- | -------------------------------------------- |
| `just dev-up`       | Rebuild after code changes                   |
| `just dev-down`     | Stop services and keep data and certificates |
| `just dev-ps`       | Check service health                         |
| `just logs backend` | Follow logs for a service                    |
| `just dev-migrate`  | Apply database migrations                    |
| `just`              | List all commands                            |

## Development

Install Python 3.15+, uv, and Node.js with npm (CI uses Node.js 26).
Keep PostgreSQL running for backend tests.

```bash
uv sync --locked --project backend
npm --prefix frontend ci
just lint
just test
just build-frontend
```

For browser tests, run `just dev-setup`, `just install-browsers`, then
`just test-e2e`. Set `PLAYWRIGHT_MAILPIT_URL` if the inbox uses a different URL.

### Worker configuration outside development

Run `python -m kansodo.reminder_worker` from the backend environment after
`alembic upgrade head`. Use the API's database and timezone data. Configure
the following separately from Keycloak's own verification email settings.

| Variable                                     | Purpose                                                                                                           |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `KANSODO_APP_URL`                            | Public HTTPS origin for links in email                                                                            |
| `KANSODO_KEYCLOAK_INTERNAL_URL`              | Private Keycloak base URL, over a protected connection                                                            |
| `KANSODO_REMINDER_CLIENT_SECRET`             | Random shared credential for Keycloak and the worker. Generate with `openssl rand -hex 32` and store as a secret. |
| `KANSODO_SMTP_HOST`, `KANSODO_SMTP_PORT`     | SMTP relay and port (default 587)                                                                                 |
| `KANSODO_SMTP_FROM`                          | Verified sender address                                                                                           |
| `KANSODO_SMTP_USER`, `KANSODO_SMTP_PASSWORD` | Credentials for an authenticated relay. STARTTLS is enabled by default.                                           |

Keep `/realms/kansodo/kansodo-account/reminder-recipient` off public ingress.
The worker looks up the current verified address at each send. It never uses
a pending address, persists an email address in the queue, or needs a user's
session. Rotate the shared credential on the worker and Keycloak together.
