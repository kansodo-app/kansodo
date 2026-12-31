"""Run the live identity suites against the image loaded by Docker build (keycloak)."""

import os
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parents[2]
OVERLAY = ROOT / ".github/scripts/keycloak-tests.yaml"


def run_suite(path, env):
    print(f"Running {path}", flush=True)
    # Avoid dumping captured application logs or parametrized credentials.
    report = Path(env["DEV_ENV_FILE"]).with_suffix(".xml")
    subprocess.run(
        [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "--tb=short",
            "--show-capture=no",
            f"--junitxml={report}",
            path,
        ],
        cwd=ROOT,
        env=env,
        check=True,
    )
    results = ElementTree.parse(report)
    if not results.findall(".//testcase") or results.findall(".//skipped"):
        raise SystemExit(f"Required live tests were missing or skipped in {path}")


def run(env_file):
    # The verification page needs secure session cookies. Only the disposable
    # Keycloak container reads these files, inside a private temporary directory.
    subprocess.run(
        (
            "openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=127.0.0.1 "
            "-addext subjectAltName=IP:127.0.0.1 -keyout ci.key -out ci.crt"
        ).split(),
        cwd=env_file.parent,
        check=True,
        stderr=subprocess.PIPE,
    )
    # The container runs as UID 1000, which can differ from the runner's UID.
    (env_file.parent / "ci.key").chmod(0o644)
    admin = secrets.token_hex(32)
    db_password = secrets.token_hex(32)
    deletion_keys = {
        f"KANSODO_DELETION_{role}_SECRET": secrets.token_hex(32)
        for role in ("API", "WORKER", "MONITOR")
    }
    env_file.write_text(
        f"KEYCLOAK_ADMIN_PASSWORD={admin}\n"
        f"KEYCLOAK_DB_PASSWORD={secrets.token_hex(32)}\n"
        f"KANSODO_DB_PASSWORD={db_password}\n"
        f"KANSODO_REMINDER_CLIENT_SECRET={secrets.token_hex(32)}\n"
        "KANSODO_APP_URL=https://app.example.test\n"
        + "".join(f"{key}={value}\n" for key, value in deletion_keys.items())
    )
    env = {
        k: v
        for k, v in os.environ.items()
        if not k.startswith(("KANSODO_", "KEYCLOAK_", "COMPOSE_"))
    }
    env.update(deletion_keys)
    env.update(
        COMPOSE_PROJECT_NAME="kansodo-ci-" + secrets.token_hex(6),
        DEV_ENV_FILE=str(env_file),
        KANSODO_TEST_COMPOSE_OVERRIDE=str(OVERLAY),
        KANSODO_TEST_ADMIN_PASSWORD=admin,
        KANSODO_TEST_TLS_DIR=str(env_file.parent),
        KANSODO_TEST_PORTS=":8080",
    )
    compose = [
        "docker",
        "compose",
        "--env-file",
        str(env_file),
        "-f",
        "dev/compose.yaml",
        "-f",
        str(OVERLAY),
        "--profile",
        "mail",
    ]

    def docker(*args):
        subprocess.run([*compose, *args], cwd=ROOT, env=env, check=True)

    def address(service, port):
        return subprocess.check_output(
            [*compose, "port", service, str(port)], cwd=ROOT, env=env, text=True
        ).strip()

    try:
        # These suites create and delete their own kansodo realms, sequentially.
        env["KANSODO_TEST_KEYCLOAK_COMMAND"] = "start --optimized"
        up = ("up", "-d", "--wait", "--wait-timeout", "240", "--no-build")
        docker(*up, "backend-db", "mailpit", "keycloak")
        identity = "http://" + address("keycloak", 8080)
        mail = "http://" + address("mailpit", 8025)
        env.update(
            TEST_DATABASE_URL=f"postgresql+psycopg://kansodo:{db_password}@{address('backend-db', 5432)}/kansodo",
            KANSODO_TEST_IDENTITY_URL=identity,
            KANSODO_TEST_EMAIL_IDENTITY_URL=identity,
            KANSODO_TEST_EMAIL_INBOX_URL=mail,
        )
        run_suite("backend/tests/live/test_password_revocation_live.py", env)
        run_suite("backend/tests/live/test_email_confirmation_live.py", env)

        # Recreate only Keycloak, now importing the project's realm for the quota tests.
        del env["KANSODO_TEST_KEYCLOAK_COMMAND"]
        # Pin the allocated port across the quota suite's explicit container restart.
        env["KANSODO_TEST_PORTS"] = identity.rsplit(":", 1)[1] + ":8443"
        docker(*up, "--no-deps", "keycloak")
        docker("run", "--rm", "--no-deps", "-e", "KANSODO_LOCAL_EMAIL=true", "keycloak-config")
        with env_file.open("a") as f:
            f.write(f"KANSODO_AUTH_URL=https://{address('keycloak', 8443)}\n")
        env.update(
            PLAYWRIGHT_MAILPIT_URL=mail,
            KANSODO_TEST_EMAIL_LIMITS="1",
            KANSODO_TEST_EMAIL_LIMITS_RESTART="1",
        )
        run_suite("dev/keycloak/tests/test_email_limits_live.py", env)
    finally:
        docker("down", "--volumes", "--remove-orphans")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as directory:
        run(Path(directory) / "test.env")
