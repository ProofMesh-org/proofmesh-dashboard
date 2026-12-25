#!/usr/bin/env python3
"""Unit tests for the fail-closed proofmesh-dashboard deprecation stub."""
from __future__ import annotations

import ast
import contextlib
import io
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest

import pm_admin_panel as panel

REPO_ROOT = pathlib.Path(__file__).resolve().parent
PANEL_SCRIPT = REPO_ROOT / "pm_admin_panel.py"


class DeprecationStubTests(unittest.TestCase):
    def test_main_exits_2_and_writes_migration_notice_to_stderr(self) -> None:
        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            rc = panel.main([])

        self.assertEqual(rc, 2)
        self.assertEqual(stdout_buf.getvalue(), "")
        err = stderr_buf.getvalue()
        self.assertIn("DEPRECATED", err)
        self.assertIn("proofmesh-web", err)
        self.assertIn("/admin", err)

    def test_main_ignores_legacy_flags_and_never_echoes_secrets(self) -> None:
        secret = "pm-secret-cli-token-do-not-echo"
        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            rc = panel.main([
                "--base", "http://127.0.0.1:9999",
                "--host", "0.0.0.0",
                "--port", "8790",
                "--once",
                "--token", secret,
                "--token-file", "/nonexistent/path/.token",
            ])

        self.assertEqual(rc, 2)
        self.assertEqual(stdout_buf.getvalue(), "")
        err = stderr_buf.getvalue()
        self.assertIn("proofmesh-web", err)
        self.assertIn("/admin", err)
        self.assertNotIn(secret, err)
        self.assertNotIn(secret, stdout_buf.getvalue())

    def test_main_help_flag_also_fails_closed_with_code_2(self) -> None:
        stdout_buf = io.StringIO()
        stderr_buf = io.StringIO()
        with contextlib.redirect_stdout(stdout_buf), contextlib.redirect_stderr(stderr_buf):
            rc = panel.main(["--help"])

        self.assertEqual(rc, 2)
        self.assertEqual(stdout_buf.getvalue(), "")
        self.assertIn("/admin", stderr_buf.getvalue())

    def test_subprocess_cli_exits_2_without_reading_credentials(self) -> None:
        env_secret = "pm-env-secret-value-12345"
        file_secret = "pm-file-secret-value-67890"
        with tempfile.TemporaryDirectory() as tmpdir:
            token_path = pathlib.Path(tmpdir) / ".token"
            token_path.write_text(file_secret + "\n", encoding="utf-8")

            env = dict(os.environ)
            env["PM_ADMIN_TOKEN"] = env_secret
            env["PROOFMESH_ADMIN_TOKEN"] = env_secret

            proc = subprocess.run(
                [
                    sys.executable,
                    str(PANEL_SCRIPT),
                    "--port",
                    "8790",
                    "--token-file",
                    str(token_path),
                ],
                env=env,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )

        self.assertEqual(proc.returncode, 2)
        self.assertEqual(proc.stdout, "")
        self.assertIn("proofmesh-web", proc.stderr)
        self.assertIn("/admin", proc.stderr)
        self.assertNotIn(env_secret, proc.stderr)
        self.assertNotIn(file_secret, proc.stderr)

    def test_stub_has_zero_http_network_subprocess_or_credential_surface(self) -> None:
        source = PANEL_SCRIPT.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(PANEL_SCRIPT))

        forbidden_roots = {
            "http",
            "socket",
            "socketserver",
            "subprocess",
            "urllib",
            "os",
            "ssl",
            "threading",
        }
        imported_roots: set[str] = set()
        for node in ast.walk(tree):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    imported_roots.add(alias.name.split(".")[0])
            elif isinstance(node, ast.ImportFrom) and node.module:
                imported_roots.add(node.module.split(".")[0])

        self.assertEqual(imported_roots & forbidden_roots, set())

        for legacy_attr in ("Handler", "Store", "curl_get", "build_summary", "load_token", "page_html"):
            self.assertFalse(hasattr(panel, legacy_attr), f"legacy attribute still present: {legacy_attr}")

    def test_obsolete_launcher_and_static_panel_removed(self) -> None:
        self.assertFalse((REPO_ROOT / "run.bat").exists())
        self.assertFalse((REPO_ROOT / "ui.html").exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
