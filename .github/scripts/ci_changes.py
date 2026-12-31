import json
import subprocess
import sys

# The live suites use FastAPI's in-process client against the built Keycloak provider.
IDENTITY_PATHS = {
    "backend/src/kansodo/account_service.py",
    "backend/src/kansodo/api/auth.py",
    "backend/src/kansodo/api/dependencies.py",
    "backend/src/kansodo/api/routes/account.py",
    "backend/src/kansodo/config.py",
    "backend/src/kansodo/deletion_provider.py",
    "backend/src/kansodo/deletions.py",
    "backend/src/kansodo/deletion_worker.py",
    "backend/tests/conftest.py",
}


def select_checks(paths):
    images = set()
    python = python_audit = frontend = frontend_audit = False
    for path in paths:
        if path in {"README.md", "CONTRIBUTING.md", "SECURITY.md", "LICENSE"}:
            continue

        # Ruff checks the entire repository, including scripts outside backend/.
        if path.endswith((".py", ".pyi", ".ipynb")):
            python = True

        if path.startswith("backend/"):
            python = True
            images.add("backend")
            if path in IDENTITY_PATHS or path.startswith("backend/tests/live/"):
                images.add("keycloak")
            if path in {"backend/pyproject.toml", "backend/uv.lock", "backend/.python-version"}:
                python_audit = True
        elif path.startswith("frontend/"):
            frontend = True
            images.add("frontend")
            if path in {"frontend/package.json", "frontend/package-lock.json", "frontend/.npmrc"}:
                frontend_audit = True
        elif path.startswith("keycloak/"):
            images.add("keycloak")
        elif path.startswith("dev/keycloak/"):
            python = True
            images.add("keycloak")
        elif path.startswith("dev/gateway/"):
            python = True
            images.add("gateway")
            if path in {"dev/gateway/requirements.in", "dev/gateway/requirements.txt"}:
                python_audit = True
        elif path.startswith("dev/backend/"):
            images.add("backend")
        elif path.startswith("dev/frontend/"):
            images.add("frontend")
        else:
            return {}  # Shared infrastructure, workflows, or unrecognized files.

    if not paths:
        return {}
    return {
        "python": python,
        "python_audit": python_audit,
        "frontend": frontend,
        "frontend_audit": frontend_audit,
        "images": sorted(images),
    }


def changed_paths(base, head, *, cwd=None):
    # Include both sides of renames and preserve unusual filenames.
    diff = subprocess.check_output(
        ["git", "diff", "--no-renames", "--name-only", "-z", f"{base}...{head}", "--"], cwd=cwd
    )
    return diff.decode(errors="surrogateescape").split("\0")[:-1]


if __name__ == "__main__":
    try:
        checks = select_checks(changed_paths(*sys.argv[1:]))
    except subprocess.CalledProcessError:
        print("::warning::Could not identify changed files. Running full CI.", file=sys.stderr)
        checks = {}
    for name, value in checks.items():
        print(f"{name}={json.dumps(value)}")
