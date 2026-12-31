import subprocess
import tempfile
import unittest
from pathlib import Path

from ci_changes import changed_paths, select_checks


class SelectionTests(unittest.TestCase):
    def test_components(self):
        cases = {
            "README.md": ([], []),
            "CONTRIBUTING.md": ([], []),
            "SECURITY.md": ([], []),
            "LICENSE": ([], []),
            "frontend/src/app/styles.css": (["frontend"], ["frontend"]),
            "frontend/package.json": (["frontend", "frontend_audit"], ["frontend"]),
            "frontend/package-lock.json": (["frontend", "frontend_audit"], ["frontend"]),
            "backend/src/kansodo/api/guide.md": (["python"], ["backend"]),
            "backend/uv.lock": (["python", "python_audit"], ["backend"]),
            "backend/pyproject.toml": (["python", "python_audit"], ["backend"]),
            "keycloak/themes/kansodo/login/theme.properties": ([], ["keycloak"]),
            "dev/keycloak/configure.py": (["python"], ["keycloak"]),
            "dev/gateway/generate.py": (["python"], ["gateway"]),
            "dev/gateway/requirements.txt": (["python", "python_audit"], ["gateway"]),
            "dev/gateway/requirements.in": (["python", "python_audit"], ["gateway"]),
            "dev/backend/Dockerfile": ([], ["backend"]),
            "dev/frontend/nginx.conf": ([], ["frontend"]),
        }
        for path, (checks, images) in cases.items():
            with self.subTest(path=path):
                result = select_checks([path])
                self.assertEqual(result.pop("images"), images)
                self.assertEqual(sorted(k for k, enabled in result.items() if enabled), checks)

    def test_live_identity_checks(self):
        for path in (
            "backend/src/kansodo/account_service.py",
            "backend/src/kansodo/api/auth.py",
            "backend/src/kansodo/api/dependencies.py",
            "backend/src/kansodo/api/routes/account.py",
            "backend/src/kansodo/config.py",
            "backend/src/kansodo/deletion_worker.py",
            "backend/src/kansodo/deletion_provider.py",
            "backend/src/kansodo/deletions.py",
            "backend/tests/conftest.py",
            "backend/tests/live/test_password_revocation_live.py",
            "backend/tests/live/test_email_confirmation_live.py",
        ):
            with self.subTest(path=path):
                self.assertEqual(select_checks([path])["images"], ["backend", "keycloak"])
        for path in (
            "keycloak/account-provider/src/com/kansodo/account/AccountResource.java",
            "dev/keycloak/Dockerfile",
        ):
            self.assertEqual(select_checks([path])["images"], ["keycloak"])
        self.assertEqual(
            select_checks(["backend/src/kansodo/api/routes/todos.py"])["images"], ["backend"]
        )

    def test_full_defaults(self):
        self.assertEqual(select_checks([]), {})
        for path in (".github/workflows/ci.yml", "justfile", "dev/compose.yaml", "unknown"):
            with self.subTest(path=path):
                self.assertEqual(select_checks(["frontend/index.html", path]), {})

    def test_combines_changes_without_resetting_audits(self):
        paths = ["frontend/package.json", "frontend/index.html", "README.md", "backend/tests/a.py"]
        self.assertEqual(
            select_checks(paths),
            {
                "frontend": True,
                "frontend_audit": True,
                "python": True,
                "python_audit": False,
                "images": ["backend", "frontend"],
            },
        )

    def test_diff_includes_both_sides_of_rename_and_excludes_base_only_changes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def git(*args):
                return subprocess.check_output(["git", *args], cwd=root).decode().strip()

            git("init", "-q")
            git("config", "user.name", "CI test")
            git("config", "user.email", "ci@example.com")
            (root / "backend").mkdir()
            (root / "backend/file").write_text("example")
            git("add", ".")
            git("commit", "-qm", "common ancestor")
            git("switch", "-qc", "pr")
            (root / "frontend").mkdir()
            git("mv", "backend/file", "frontend/new\nname")
            git("commit", "-qm", "move file")
            git("switch", "-qc", "base", "HEAD~")
            (root / "unrelated").touch()
            git("add", ".")
            git("commit", "-qm", "base only")
            paths = changed_paths("base", "pr", cwd=root)
            self.assertCountEqual(paths, ["backend/file", "frontend/new\nname"])
