import json
import unittest
from functools import partial
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend.app import create_app
from tests.test_app import LIVE, ORIGIN


class PointsTests(unittest.TestCase):
    def start(self, writable=True, configured=True):
        env = dict(LIVE)
        if writable:
            env["PM_ALLOW_MAINTENANCE"] = "1"
        if configured:
            env.update(
                PM_POINTS_URL="http://127.0.0.1:8765",
                PM_POINTS_TOKEN="fixture-points-token",
            )
        self.calls = []

        def reply(request):
            body = json.loads(request.content) if request.content else None
            self.calls.append(
                (request.url.host, request.method, request.url.raw_path, body)
            )
            if request.url.host == "host.invalid":
                self.assertEqual(
                    request.headers["authorization"], "Bearer fixture-host-token"
                )
                if request.url.path == "/api/admin/settings":
                    return httpx.Response(
                        200,
                        json={
                            "scoring_mode": body["value"] if body else "legacy",
                            "scoring_mode_version": 8 if body else 7,
                            "points_service_configured": True,
                            "unrelated": "private",
                        },
                    )
                return httpx.Response(200, json={})
            self.assertEqual(request.url.host, "127.0.0.1")
            self.assertEqual(
                request.headers["authorization"], "Bearer fixture-points-token"
            )
            if request.url.path == "/admin/v1/policy":
                if body.get("expected_policy_epoch") == "old":
                    return httpx.Response(
                        409, json={"detail": {"error": "stale_policy_epoch"}}
                    )
                return httpx.Response(200, json={"saved": True})
            if request.url.path.endswith("/ledger"):
                return httpx.Response(200, json={"entries": []})
            return httpx.Response(200, json={"pools": []})

        self.enterContext(
            patch(
                "backend.upstream.httpx.AsyncClient",
                partial(httpx.AsyncClient, transport=httpx.MockTransport(reply)),
            )
        )
        self.client = self.enterContext(TestClient(create_app(env), base_url=ORIGIN))

    def writes(self):
        return [body for _, method, _, body in self.calls if method == "POST"]

    def login(self):
        response = self.client.post(
            "/api/login",
            json={"password": LIVE["PM_CONSOLE_PASSWORD"]},
            headers={"Origin": ORIGIN},
        )
        response.raise_for_status()
        self.assertTrue(response.json()["authenticated"])
        return response.json()["csrf"]

    def post(self, route, body, csrf):
        return self.client.post(
            "/api/ops/points/" + route,
            json=body,
            headers={
                "Origin": ORIGIN,
                "X-CSRF-Token": csrf,
            },
        )

    def test_host_and_points_proxy_use_separate_fixed_origins_and_credentials(self):
        self.start()
        self.assertEqual(self.client.get("/api/ops/points/pools").status_code, 401)
        csrf = self.login()
        status = self.client.get("/api/ops/points/scoring-mode").json()
        self.assertEqual(
            status,
            {
                "scoring_mode": "legacy",
                "scoring_mode_version": 7,
                "points_service_configured": True,
            },
        )
        self.assertEqual(
            self.post(
                "scoring-mode", {"scoring_mode": "microservice", "expected": 7}, ""
            ).status_code,
            403,
        )
        self.assertEqual(
            self.post(
                "scoring-mode", {"scoring_mode": "microservice", "expected": 7}, csrf
            ).json()["scoring_mode"],
            "microservice",
        )
        self.assertIn(
            (
                "host.invalid",
                "POST",
                b"/api/admin/settings",
                {
                    "key": "scoring_mode",
                    "expected": 7,
                    "value": "microservice",
                },
            ),
            self.calls,
        )
        self.assertEqual(
            self.client.get("/api/ops/points/pools/solve_pool/ledger?hours=168").json(),
            {"entries": []},
        )
        before = len(self.calls)
        self.assertEqual(
            self.client.get("/api/ops/points/pools/invalid/ledger").status_code, 422
        )
        self.assertEqual(
            self.client.get(
                "/api/ops/points/pools/solve_pool/ledger?hours=1"
            ).status_code,
            422,
        )
        self.assertEqual(len(self.calls), before)
        payload = {
            "expected_policy_epoch": "v1",
            "cohorts": [
                {"policy": "boost_dynamic_v1", "members": ["one", "two", "three"]}
            ],
            "shadow_policies": [],
        }
        self.assertEqual(self.post("policy", payload, csrf).json(), {"saved": True})
        self.assertIn(("127.0.0.1", "POST", b"/admin/v1/policy", payload), self.calls)

    def test_policy_requires_original_version_and_forwards_conflict(self):
        self.start()
        csrf = self.login()
        for body in (
            {"active_mode": "legacy_v1"},
            {"expected_policy_epoch": "v1"},
            {"pool_adjustments": [{"pool_id": "solve_pool", "delta": 10}]},
            {"pool_adjustments": [{"pool_id": "solve_pool", "idempotency_key": " "}]},
        ):
            self.assertEqual(self.post("policy", body, csrf).status_code, 422)
        self.assertEqual(self.writes(), [])
        stale = {"expected_policy_epoch": "old", "active_mode": "hybrid_blend"}
        self.assertEqual(self.post("policy", stale, csrf).status_code, 409)
        self.assertEqual(self.writes(), [stale])

    def test_pool_retry_preserves_key_and_amount(self):
        self.start()
        csrf = self.login()
        body = {
            "pool_adjustments": [
                {"pool_id": "solve_pool", "delta": 50, "idempotency_key": "adjust-1"}
            ]
        }
        for _ in range(2):
            self.assertEqual(self.post("policy", body, csrf).status_code, 200)
        self.assertEqual(self.writes(), [body, body])

    def test_both_points_writes_require_authorization_before_forwarding(self):
        for writable in (False, True):
            with self.subTest(writable=writable):
                self.start(writable=writable)
                calls = [
                    (
                        "policy",
                        {"expected_policy_epoch": "v1", "active_mode": "legacy_v1"},
                    ),
                    ("scoring-mode", {"scoring_mode": "microservice", "expected": 7}),
                ]
                for path, body in calls:
                    self.assertEqual(self.post(path, body, "").status_code, 401)
                csrf = self.login()
                for path, body in calls:
                    self.assertEqual(
                        self.post(path, body, "" if writable else csrf).status_code, 403
                    )
                self.assertEqual(self.writes(), [])

    def test_readonly_and_missing_points_config_allow_host_status(self):
        self.start(writable=False, configured=False)
        csrf = self.login()
        self.assertEqual(
            self.client.get("/api/ops/points/scoring-mode").status_code, 200
        )
        self.assertEqual(self.client.get("/api/ops/points/pools").status_code, 503)
        before = len(self.calls)
        self.assertEqual(
            self.post(
                "scoring-mode", {"scoring_mode": "microservice"}, csrf
            ).status_code,
            403,
        )
        self.assertEqual(
            self.post("policy", {"active_mode": "legacy_v1"}, csrf).status_code, 403
        )
        self.assertEqual(len(self.calls), before)
