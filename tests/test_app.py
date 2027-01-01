"""Exercise the ASGI boundary with a fake Host and in-memory SQLite."""

import time
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app import TTL, UpstreamError, create_app
from backend.upstream import UpstreamAPIError

ORIGIN = "https://console.invalid"
LIVE = {
    "PM_MODE": "live",
    "PM_CONSOLE_ORIGIN": ORIGIN,
    "PM_CONSOLE_PASSWORD": "fixture-console-password",
    "PM_HOST_URL": "https://host.invalid",
    "PM_HOST_TOKEN": "fixture-host-token",
    "PM_DB": ":memory:",
}
ENABLE = {"enabled": True, "expected": False, "confirmation": "ENABLE"}
DISABLE = {"enabled": False, "expected": True, "confirmation": "DISABLE"}
OFF = {"overview": {"maintenance": {"enabled": False}}}
ON = {"errors": {"live": "host_maintenance", "overview": "host_maintenance"}}
COOKIE = "__Host-pmops"


class AppTests(unittest.TestCase):
    def setUp(self):
        self.upstream = self.enterContext(patch("backend.app.Upstream", autospec=True))
        self.host = self.upstream.return_value
        self.host.fetch.return_value = OFF
        # Replace only the application's clock. TestClient and asyncio use real time.
        self.clock = self.enterContext(patch("backend.app.time"))
        self.clock.monotonic.return_value = 0
        self.clock.time.return_value = int(time.time())

    def start(self, env=LIVE):
        self.client = self.enterContext(TestClient(create_app(env), base_url=ORIGIN))

    def post(self, path, data, status=200, **headers):
        response = self.client.post(
            "/api/" + path, json=data, headers={"Origin": ORIGIN, **headers}
        )
        self.assertEqual(response.status_code, status, response.text)
        if status >= 400:
            self.assertEqual(set(response.json()), {"detail"})
            self.assertIsInstance(response.json()["detail"], str)
        return response

    def login(self):
        response = self.post("login", {"password": LIVE["PM_CONSOLE_PASSWORD"]})
        session = response.json()
        self.assertTrue(session["authenticated"])
        self.assertTrue(session["csrf"])
        self.client.headers["X-CSRF-Token"] = session["csrf"]
        return response

    def overview(self, **params):
        response = self.client.get("/api/overview", params=params)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()

    def writable(self):
        self.start({**LIVE, "PM_ALLOW_MAINTENANCE": "1"})
        self.assertTrue(self.login().json()["writable"])

    def test_configuration_rejected_before_connecting(self):
        for override in (
            {"PM_MODE": "other"},
            {"PM_CONSOLE_ORIGIN": "http://console.invalid"},
            {"PM_CONSOLE_ORIGIN": ORIGIN + "/path"},
            {"PM_CONSOLE_ORIGIN": "https://user@console.invalid"},
            {"PM_CONSOLE_PASSWORD": ""},
            {"PM_CONSOLE_PASSWORD": "x" * 15},
            {"PM_CONSOLE_PASSWORD": "x" * 257},
            {"PM_CONSOLE_PASSWORD": LIVE["PM_HOST_TOKEN"]},
        ):
            with self.subTest(override=override), self.assertRaises(ValueError):
                create_app({**LIVE, **override})
        self.upstream.assert_not_called()

    def test_demo_default_session_and_history_windows(self):
        self.start({"PM_CONSOLE_ORIGIN": ORIGIN})
        identity = self.client.get("/api/session").json()
        self.assertEqual(identity["mode"], "demo")
        self.assertTrue(identity["authenticated"] and identity["writable"])
        self.assertEqual(identity, self.client.get("/api/session").json())
        for hours, step in ((1, 60), (6, 300), (24, 900), (168, 7200)):
            with self.subTest(hours=hours):
                data = self.overview(hours=hours)
                sample, rows = data["snapshot"], data["history"]
                self.assertEqual(data["interval"], step)
                self.assertTrue(data["tools"])
                self.assertEqual(data["audit"], [])
                end = sample["at"]
                self.assertEqual(
                    [row["at"] for row in rows],
                    list(range(end - hours * 3600, end + 1, step)),
                )
                self.assertEqual(rows[-1], {"at": end, **sample["metrics"]})
        self.upstream.assert_not_called()

    def test_demo_maintenance_stays_local(self):
        env = {"PM_CONSOLE_ORIGIN": ORIGIN}
        self.start(env)
        self.client.headers["X-CSRF-Token"] = self.client.get("/api/session").json()[
            "csrf"
        ]
        self.assertEqual(self.post("maintenance", ENABLE).json(), {"enabled": True})
        data = self.overview()
        self.assertIs(data["snapshot"]["maintenance"], True)
        self.assertEqual(data["audit"][0]["actor"], "demo")
        self.start(env)
        self.client.get("/api/session")
        self.assertIs(self.overview()["snapshot"]["maintenance"], False)
        self.upstream.assert_not_called()

    def test_live_starts_anonymous_and_read_only(self):
        self.start()
        self.upstream.assert_called_once_with(
            LIVE["PM_HOST_URL"], LIVE["PM_HOST_TOKEN"], legacy=False
        )
        self.assertEqual(
            self.client.get("/api/session").json(),
            {"authenticated": False, "mode": "live", "writable": False, "csrf": ""},
        )
        self.assertEqual(self.client.get("/api/overview").status_code, 401)
        self.post("logout", {}, 401)
        self.post("maintenance", ENABLE, 401)
        response = self.login()
        self.assertFalse(response.json()["writable"])
        self.assertEqual(response.json(), self.client.get("/api/session").json())
        self.post("maintenance", ENABLE, 403)
        self.assertEqual(self.overview()["interval"], 900)
        self.host.fetch.assert_awaited_once()
        self.host.maintenance.assert_not_awaited()

    def test_model_catalog_requires_session_and_is_read_only(self):
        path = "/api/ops/model-tiers"
        self.start()
        self.assertEqual(self.client.get(path).status_code, 401)
        self.host.get_model_tiers.assert_not_awaited()
        self.assertFalse(self.login().json()["writable"])
        row = {
            "model_id": "sample",
            "tier": "A",
            "aliases": [LIVE["PM_CONSOLE_PASSWORD"]],
            "version": "9007199254740993",
        }
        self.host.get_model_tiers.return_value = [row]
        response = self.client.get(path)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response.json(), {"models": [{**row, "aliases": ["[REDACTED]"]}]}
        )
        self.host.get_model_tiers.assert_awaited_once_with()
        self.writable()
        self.assertEqual(self.client.get(path).status_code, 200)
        self.host.reload_model_tiers.assert_not_awaited()

    def test_model_catalog_demo_and_legacy_host(self):
        path = "/api/ops/model-tiers"
        self.start({"PM_CONSOLE_ORIGIN": ORIGIN})
        self.client.get("/api/session")
        self.assertEqual(self.client.get(path).json(), {"models": []})
        self.upstream.assert_not_called()
        self.start()
        self.login()
        for status in (404, 405, 403, 503):
            with self.subTest(status=status):
                self.host.get_model_tiers.side_effect = UpstreamAPIError(status, "test")
                response = self.client.get(path)
                self.assertEqual(response.status_code, status)
                self.assertEqual(
                    "未提供全局模型目录" in response.text, status in (404, 405)
                )
        self.host.reload_model_tiers.assert_not_awaited()

    def test_cookie_and_response_headers(self):
        self.start()
        response = self.login()
        cookie = response.headers["set-cookie"].lower()
        for value in (
            COOKIE.lower(),
            "httponly",
            "secure",
            "samesite=strict",
            "path=/",
        ):
            self.assertIn(value, cookie)
        self.assertNotIn("domain=", cookie)
        self.assertNotIn(self.client.cookies[COOKIE], response.text)
        for reply in (response, self.client.get("/api/overview")):
            self.assertEqual(reply.headers["cache-control"], "no-store")
            self.assertEqual(reply.headers["x-frame-options"], "DENY")
            self.assertIn(
                "frame-ancestors 'none'", reply.headers["content-security-policy"]
            )

    def test_expiry_uses_server_clock(self):
        self.start()
        self.login()
        self.clock.monotonic.return_value = TTL - 1
        self.overview()
        self.clock.monotonic.return_value = TTL
        self.assertEqual(self.client.get("/api/overview").status_code, 401)
        self.assertFalse(self.client.get("/api/session").json()["authenticated"])
        self.post("maintenance", ENABLE, 401)
        self.host.maintenance.assert_not_awaited()

    def test_relogin_and_logout_revoke_previous_sessions(self):
        self.start()
        first = self.login().json()
        old_cookie = self.client.cookies[COOKIE]
        second = self.login().json()
        current_cookie = self.client.cookies[COOKIE]
        self.assertNotEqual(old_cookie, current_cookie)
        self.assertNotEqual(first["csrf"], second["csrf"])
        self.post("logout", {}, 403, **{"X-CSRF-Token": first["csrf"]})
        self.assertFalse(self.post("logout", {}).json()["authenticated"])
        self.assertNotIn(COOKIE, self.client.cookies)
        for value in (old_cookie, current_cookie):
            response = self.client.get(
                "/api/overview", headers={"Cookie": f"{COOKIE}={value}"}
            )
            self.assertEqual(response.status_code, 401)
        self.login()
        self.assertEqual(self.overview()["audit"][1]["action"], "logout")

    def test_failed_logins_are_throttled_and_audited_without_input(self):
        self.start()
        for _ in range(8):
            self.post("login", {"password": "wrong-fixture"}, 401)
        self.post("login", {"password": LIVE["PM_CONSOLE_PASSWORD"]}, 429)
        self.clock.monotonic.return_value = 61
        self.login()
        audit = self.overview()["audit"]
        self.assertEqual([row["result"] for row in audit], ["success"] + ["failed"] * 8)
        self.assertNotIn("wrong-fixture", repr(audit))

    def test_host_origin_media_type_and_request_size(self):
        self.start()
        response = self.client.get("/api/session", headers={"Host": "other.invalid"})
        self.assertEqual(response.status_code, 400)
        body = {"password": LIVE["PM_CONSOLE_PASSWORD"]}
        self.assertEqual(self.client.post("/api/login", json=body).status_code, 403)
        self.post("login", body, 403, Origin="https://other.invalid")
        self.post("login", body, 403, **{"Content-Type": "text/plain"})
        self.post("login", {"password": "x" * 4096}, 413)
        self.assertFalse(self.client.get("/api/session").json()["authenticated"])

    def test_validation_errors_do_not_echo_inputs(self):
        self.start()
        reply = self.post("login", {"password": {"value": "private-input"}}, 422)
        self.assertNotIn("private-input", reply.text)
        self.post("login", {"password": "x" * 257}, 422)
        self.login()
        for params in (
            {"hours": 7},
            {"hours": "private-input"},
            {"refresh": "invalid"},
        ):
            reply = self.client.get("/api/overview", params=params)
            self.assertEqual(reply.status_code, 422)
            self.assertNotIn("private-input", reply.text)

    def test_maintenance_requires_csrf_and_exact_confirmation(self):
        self.writable()
        for value in ("", "wrong-fixture"):
            self.post("maintenance", ENABLE, 403, **{"X-CSRF-Token": value})
        for change in (
            {"enabled": 1},
            {"expected": "false"},
            {"confirmation": "DISABLE"},
            {"confirmation": "enable"},
            {"expected": True},
            {"extra": "private-input"},
        ):
            with self.subTest(change=change):
                reply = self.post("maintenance", {**ENABLE, **change}, 422)
                self.assertNotIn("private-input", reply.text)
        self.host.fetch.assert_awaited_once()
        self.host.maintenance.assert_not_awaited()

    def test_maintenance_refreshes_before_write_and_checks_readback(self):
        self.writable()
        self.host.fetch.side_effect = [OFF, ON, ON, OFF]
        for change in (ENABLE, DISABLE):
            enabled = change["enabled"]
            self.host.maintenance.return_value = enabled
            self.assertEqual(
                self.post("maintenance", change).json(), {"enabled": enabled}
            )
            self.host.maintenance.assert_awaited_once_with(enabled)
            self.host.maintenance.reset_mock()
            data = self.overview()
            self.assertIs(data["snapshot"]["maintenance"], enabled)
            self.assertEqual(
                [r["result"] for r in data["audit"][:2]], ["success", "requested"]
            )
        self.assertEqual(self.host.fetch.await_count, 5)

    def test_changed_or_unknown_state_never_writes(self):
        self.writable()
        for raw in (ON, {"errors": {"overview": "timeout"}}):
            self.host.fetch.return_value = raw
            self.post("maintenance", ENABLE, 409)
            self.assertEqual(self.overview()["audit"][0]["result"], "conflict")
        self.host.maintenance.assert_not_awaited()

    def test_missing_receipt_is_unknown_and_never_retried(self):
        self.writable()
        self.host.maintenance.side_effect = UpstreamError("private-diagnostic")
        response = self.post("maintenance", ENABLE, 502)
        self.assertNotIn("private-diagnostic", response.text)
        data = self.overview()
        self.assertEqual(data["audit"][0]["result"], "unknown")
        self.assertNotIn("private-diagnostic", repr(data))
        self.host.maintenance.assert_awaited_once_with(True)

    def test_receipt_or_readback_mismatch_never_reports_success(self):
        self.writable()
        for receipt, readback, outcome in (
            (False, OFF, "failed"),
            (True, OFF, "unknown"),
            (True, {"errors": {"overview": "timeout"}}, "unknown"),
        ):
            with self.subTest(receipt=receipt, readback=readback):
                self.host.fetch.side_effect = [OFF, readback]
                self.host.maintenance.return_value = receipt
                self.post("maintenance", ENABLE, 502)
                self.host.maintenance.assert_awaited_once_with(True)
                self.host.maintenance.reset_mock()
                self.assertEqual(self.overview()["audit"][0]["result"], outcome)

    def test_live_degraded_data_is_aggregate_only(self):
        private = "fixture-member-detail"
        self.host.fetch.return_value = {
            "live": {
                "online": {"total_nodes": 0, "members": [private]},
                "alerts": [{"code": "MAINTENANCE", "message": LIVE["PM_HOST_TOKEN"]}],
            },
            "pool": {"jobs": {"QUEUED": 45}},
            "overview": {"github": {"requests": [{"name": private}]}},
            "errors": {"pool": "HTTP 403", "settings": private},
        }
        self.start()
        self.login()
        data = self.overview()
        sample = data["snapshot"]
        statuses = {row["key"]: row["status"] for row in sample["services"]}
        self.assertEqual(statuses["live"], "ok")
        self.assertEqual(statuses["pool"], "HTTP 403")
        self.assertEqual(statuses["settings"], "unavailable")
        self.assertEqual(sample["metrics"]["online"], 0)
        self.assertIsNone(sample["metrics"]["queued"])
        self.assertIsNone(sample["maintenance"])
        self.assertTrue(data["tools"])
        for secret in (private, LIVE["PM_HOST_TOKEN"], LIVE["PM_CONSOLE_PASSWORD"]):
            self.assertNotIn(secret, repr(data))

    def test_large_counters_are_gaps_in_snapshot_models_and_history(self):
        huge = 2**128 - 1
        safe = 2**53 - 1
        self.host.fetch.return_value = {
            "live": {
                "tokens": {"self_reported_total": huge, "self_reported_input": safe},
                "leaderboards": {
                    "models": [{"model_id": "test", "self_reported_tokens": safe + 1}]
                },
            }
        }
        self.start()
        self.login()
        data = self.overview()
        for row in (data["snapshot"]["metrics"], data["history"][-1]):
            self.assertIsNone(row["tokens"])
            self.assertEqual(row["input"], safe)
        self.assertIsNone(data["snapshot"]["models"][0]["tokens"])

    def test_refresh_is_bounded_and_keeps_real_history_through_outage(self):
        self.start()
        self.login()
        first = self.overview(hours=1)["snapshot"]
        self.host.fetch.return_value = {"errors": {"overview": "timeout"}}
        self.clock.time.return_value += 4
        self.assertEqual(self.overview(refresh=True)["snapshot"], first)
        self.host.fetch.assert_awaited_once()
        self.clock.time.return_value += 56
        data = self.overview(hours=1, refresh=True)
        self.assertEqual(self.host.fetch.await_count, 2)
        self.assertEqual(
            [p["at"] for p in data["history"]], [first["at"], first["at"] + 60]
        )
        self.assertIsNone(data["snapshot"]["maintenance"])
        self.assertTrue(all(v is None for v in data["snapshot"]["metrics"].values()))

    def test_host_probe_bills_raw_intervals_inside_window_before_chart_bucketing(self):
        start = 1_800_000_000
        # The pre-window row, an in-bucket peak and a reset are all visible
        # to the sampler. Only the last observation in each bucket is plotted.
        counters = {
            -30: 0,
            10: 300_000_000,
            20: 320_000_000,
            30: 100,
            60: 3_750_100,
            3600: 446_250_100,
        }

        def probe(at):
            count = counters[at - start]
            return {
                "at": at,
                "network": {
                    "interface": "eth0",
                    "tx_bytes": count,
                    "rx_bytes": count * 2,
                },
            }

        self.enterContext(
            patch("backend.app.HostProbeSampler.sample", side_effect=probe)
        )
        self.clock.time.return_value = start - 30
        self.start()
        self.login()
        for offset in (10, 20, 30, 60, 3600):
            self.clock.time.return_value = start + offset
            reply = self.client.get("/api/ops/host-probe?window=1h&refresh=true")
            self.assertEqual(reply.status_code, 200, reply.text)
        body = reply.json()
        self.assertEqual(body["observed_seconds"], 10 + 30 + 3540)
        self.assertEqual(body["traffic_billing"]["window_tx_bytes"], 466_250_000)
        self.assertEqual(body["traffic_billing"]["window_rx_bytes"], 932_500_000)
        self.assertEqual(body["bandwidth_billing"]["peak_tx_mbps"], 16)
        self.assertEqual(body["bandwidth_billing"]["p95_tx_mbps"], 14.5)
        self.assertEqual([p["at"] - start for p in body["series"]], [60, 3600])
        self.assertEqual(body["samples"], len(body["series"]))

    def test_host_probe_endpoint_auth_demo_and_validation(self):
        # Live mode requires authentication and validates window query.
        self.start()
        self.assertEqual(self.client.get("/api/ops/host-probe").status_code, 401)
        self.login()
        self.assertEqual(
            self.client.get("/api/ops/host-probe", params={"window": "bad"}).status_code,
            422,
        )
        res = self.client.get("/api/ops/host-probe", params={"window": "1h"})
        self.assertEqual(res.status_code, 200, res.text)
        body = res.json()
        self.assertEqual(body["window"], "1h")
        self.assertIn("probes", body)
        self.assertIn("traffic_billing", body)
        self.assertIn("bandwidth_billing", body)
        self.assertIn("recommendation", body)

        # Demo mode populates synthetic CPU/memory/disk and billing time-series.
        self.start({"PM_CONSOLE_ORIGIN": ORIGIN})
        self.client.get("/api/session")
        demo_res = self.client.get("/api/ops/host-probe", params={"window": "24h"})
        self.assertEqual(demo_res.status_code, 200, demo_res.text)
        demo_body = demo_res.json()
        self.assertTrue(demo_body["available"])
        self.assertGreater(len(demo_body["series"]), 10)
        self.assertGreater(demo_body["traffic_billing"]["window_tx_bytes"], 0)
        self.assertGreater(demo_body["bandwidth_billing"]["peak_tx_mbps"], 0)
