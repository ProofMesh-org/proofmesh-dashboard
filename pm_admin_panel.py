#!/usr/bin/env python3
"""Deprecated fail-closed stub for proofmesh-dashboard (DEC-18 / ESC-T08-01 Option A).

ProofMesh-org/proofmesh-dashboard has been retired and archived in favor of the
authenticated ProofMesh Web Admin UI (`/admin` in `proofmesh-web`).

This entrypoint intentionally performs:
- Zero HTTP server binding or socket listening
- Zero outbound network or subprocess calls
- Zero credential, token-file, or environment-variable handling
and immediately exits with status code 2.
"""
from __future__ import annotations

import sys
from collections.abc import Sequence

EXIT_CODE = 2
ADMIN_UI_PATH = "/admin"
ADMIN_UI_URL = "https://proofmesh.goldbach.tech/admin"

DEPRECATION_NOTICE = (
    "ERROR: proofmesh-dashboard (pm_admin_panel.py) is DEPRECATED and RETIRED.\n"
    "This standalone dashboard no longer starts an HTTP server or reads any\n"
    "credentials, and now fails closed with exit code 2.\n"
    "\n"
    "Please migrate to the official proofmesh-web Admin UI (/admin):\n"
    f"  {ADMIN_UI_URL}  (or <your-proofmesh-host>{ADMIN_UI_PATH})\n"
    "\n"
    "proofmesh-web /admin covers all live read-only admin & Goldbach views\n"
    "(/api/admin/overview, /api/verifiers, /api/admin/settings, /api/admin/github,\n"
    "/api/admin/goldbach*, /api/goldbach/sync-health, /api/goldbach/reflux-congestion,\n"
    "/api/goldbach/task-breaker) with GitHub OAuth / Bearer authentication, CSP,\n"
    "and CI coverage.\n"
    "\n"
    "提示：proofmesh-dashboard 已正式弃用并归档，不再监听本地端口或读取令牌。\n"
    f"请改用 proofmesh-web 管理后台（/admin）：{ADMIN_UI_URL}\n"
)


def main(argv: Sequence[str] | None = None) -> int:
    """Print the migration notice to stderr and exit fail-closed with code 2."""
    # Deliberately ignore all CLI arguments and environment variables so legacy
    # scripts passing --token / --token-file / --port cannot leak secrets or
    # expose an unauthenticated local HTTP proxy.
    _ = argv
    sys.stderr.write(DEPRECATION_NOTICE)
    sys.stderr.flush()
    return EXIT_CODE


if __name__ == "__main__":
    sys.exit(main())
