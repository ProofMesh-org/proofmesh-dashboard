import asyncio
import json
import unittest
from functools import partial
from unittest.mock import AsyncMock, patch

import httpx

from backend.upstream import Upstream, UpstreamAPIError, UpstreamError

ORIGIN = "https://host.invalid"
TOKEN = "example-test-only"
LEGACY = {"goldbach", "health", "reflux", "breaker"}


class OriginTests(unittest.TestCase):
    def test_only_https_and_loopback_http_origins(self):
        for value in (
            ORIGIN,
            "https://host.invalid:8443/",
            "http://localhost:9000",
            "http://127.0.0.1",
            "http://[::1]:8000/",
        ):
            with self.subTest(value=value):
                self.assertNotIn(TOKEN, repr(Upstream(value, TOKEN)))
        for value in (
            "http://host.invalid",
            "http://localhost.invalid",
            "http://127.0.0.1@host.invalid",
            "http://[::]",
            "https://name:secret@host.invalid",
            "https://host.invalid:65536",
            "https://host.invalid:0",
            "https://host.invalid/../",
            "https://host.invalid?secret",
            "https://host.invalid#secret",
            "file:///secret",
        ):
            with self.subTest(value=value), self.assertRaises(ValueError) as cm:
                Upstream(value, TOKEN)
            self.assertNotIn("secret", str(cm.exception))

    def test_no_blank_or_unsafe_header_values(self):
        for value in ("", " ", "a b", "a\r\nCookie: secret", "中文"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                Upstream(ORIGIN, value)


class UpstreamTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.host = Upstream(ORIGIN, TOKEN)
        self.respond = AsyncMock()
        self.enterContext(
            patch(
                "backend.upstream.httpx.AsyncClient",
                partial(httpx.AsyncClient, transport=httpx.MockTransport(self.respond)),
            )
        )

    async def test_concurrent_reads_and_unwrapped_json(self):
        started = asyncio.Event()
        paths = set()

        async def reply(request):
            self.assertEqual(request.method, "GET")
            self.assertEqual(request.url.host, "host.invalid")
            self.assertEqual(request.headers["authorization"], f"Bearer {TOKEN}")
            self.assertEqual(request.headers["accept-encoding"], "identity")
            self.assertEqual(request.content, b"")
            paths.add(request.url.raw_path.decode())
            if len(paths) == 5:
                started.set()
            await asyncio.wait_for(started.wait(), 1)
            return httpx.Response(200, json={"path": request.url.path, "n": 2**65 + 1})

        self.respond.side_effect = reply
        result = await self.host.fetch()
        self.assertEqual(
            paths,
            {
                "/api/cluster/live?omit=tasks_summary",
                "/api/admin/overview",
                "/api/verifiers",
                "/api/admin/settings",
                "/api/runtime",
            },
        )
        self.assertEqual(result["pool"], {"path": "/api/verifiers", "n": 2**65 + 1})
        self.assertEqual(result["errors"], dict.fromkeys(LEGACY, "retired"))
        self.assertTrue(all(result[key] is None for key in LEGACY))

    async def test_legacy_is_opt_in(self):
        def reply(request):
            if "goldbach" in request.url.path:
                return httpx.Response(200, json=[request.url.path])
            return httpx.Response(200, json={})

        self.respond.side_effect = reply
        data = await Upstream(ORIGIN, TOKEN, legacy=True).fetch()
        self.assertEqual(data["errors"], {})
        self.assertEqual(data["goldbach"], ["/api/admin/goldbach"])
        self.assertEqual(data["health"], ["/api/goldbach/sync-health"])
        self.assertEqual(data["reflux"], ["/api/goldbach/reflux-congestion"])
        self.assertEqual(data["breaker"], ["/api/goldbach/task-breaker"])

    async def test_independent_failures_no_redirect_or_raw_diagnostics(self):
        def reply(request):
            match request.url.path:
                case "/api/admin/settings":
                    return httpx.Response(403, json={"error": TOKEN})
                case "/api/admin/overview":
                    raise httpx.ConnectError(TOKEN)
                case "/api/verifiers":
                    return httpx.Response(
                        307, headers={"location": "https://other.invalid"}
                    )
                case "/api/runtime":
                    return httpx.Response(200, text=TOKEN)
                case _:
                    return httpx.Response(200, json={"tokens": {}})

        self.respond.side_effect = reply
        data = await self.host.fetch()
        self.assertEqual(self.respond.await_count, 5)
        self.assertNotIn(TOKEN, repr(data))
        self.assertEqual(data["live"], {"tokens": {}})
        for key, reason in {
            "overview": "unavailable",
            "pool": "HTTP 307",
            "settings": "HTTP 403",
            "runtime": "invalid_response",
        }.items():
            self.assertIsNone(data[key])
            self.assertEqual(data["errors"][key], reason)

    async def test_request_deadline_includes_entire_exchange(self):
        async def reply(request):
            if request.url.path == "/api/runtime":
                await asyncio.Event().wait()
            return httpx.Response(200, json={})

        self.respond.side_effect = reply
        with patch("backend.upstream._DEADLINE", 0.05):
            data = await self.host.fetch()
        self.assertEqual(data["errors"]["runtime"], "timeout")
        self.assertEqual(data["pool"], {})

    async def test_reject_echoed_token_even_in_an_escaped_model_name(self):
        def reply(request):
            if request.url.path == "/api/cluster/live":
                body = json.dumps(
                    {"leaderboards": {"models": [{"model_id": "x-" + TOKEN}]}}
                )
                return httpx.Response(200, content=body.replace("-", r"\u002d"))
            return httpx.Response(200, json={})

        self.respond.side_effect = reply
        data = await self.host.fetch()
        self.assertIsNone(data["live"])
        self.assertEqual(data["errors"]["live"], "invalid_response")
        self.assertNotIn(TOKEN, repr(data))
        self.assertEqual(data["pool"], {})

    async def test_body_limit_and_invalid_payloads(self):
        class Overflow(httpx.AsyncByteStream):
            async def __aiter__(self):
                yield b'{"a":'
                yield b"1234}"
                raise AssertionError("over-limit stream should already be closed")

        def reply(request):
            match request.url.path:
                case "/api/runtime":
                    return httpx.Response(200, stream=Overflow())
                case "/api/verifiers":
                    return httpx.Response(200, headers={"Content-Length": "100"})
                case "/api/admin/settings":
                    return httpx.Response(
                        200, headers={"Content-Encoding": "gzip"}, stream=Overflow()
                    )
                case "/api/admin/overview":
                    return httpx.Response(200, json=[])
                case _:
                    return httpx.Response(200, content=b'{"x":NaN}')

        self.respond.side_effect = reply
        with patch("backend.upstream._MAX_BYTES", 9):
            errors = (await self.host.fetch())["errors"]
        for key in ("runtime", "pool"):
            self.assertEqual(errors[key], "too_large")
        for key in ("overview", "settings", "live"):
            self.assertEqual(errors[key], "invalid_response")

    async def test_only_specific_503_marks_maintenance(self):
        def reply(request):
            if request.url.path == "/api/runtime":
                return httpx.Response(503, json={"error": "host_maintenance"})
            return httpx.Response(503, json={"error": TOKEN})

        self.respond.side_effect = reply
        data = await self.host.fetch()
        self.assertEqual(data["errors"]["runtime"], "host_maintenance")
        self.assertEqual(data["errors"]["pool"], "HTTP 503")
        self.assertNotIn(TOKEN, repr(data))

    async def test_only_post_enabled_and_return_confirmed_state(self):
        self.respond.return_value = httpx.Response(200, json={"enabled": False})
        self.assertIs(await self.host.maintenance(True), False)
        self.respond.assert_awaited_once()
        request = self.respond.await_args.args[0]
        self.assertEqual(request.method, "POST")
        self.assertEqual(str(request.url), ORIGIN + "/api/admin/maintenance")
        self.assertEqual(json.loads(request.content), {"enabled": True})
        self.assertEqual(request.headers["authorization"], f"Bearer {TOKEN}")

    async def test_write_failures_are_sanitized_and_never_retried(self):
        with self.assertRaises(UpstreamError):
            await self.host.maintenance(1)
        self.respond.assert_not_awaited()
        for response, status in (
            (httpx.Response(200, json={"enabled": 1}), "invalid_response"),
            (
                httpx.Response(200, json={"enabled": False, "error": TOKEN}),
                "invalid_response",
            ),
            (httpx.Response(200, json={"data": {"enabled": True}}), "invalid_response"),
            (httpx.Response(403, text=TOKEN), "HTTP 403"),
            (httpx.Response(307, headers={"Location": "/other"}), "HTTP 307"),
            (httpx.ReadTimeout(TOKEN), "timeout"),
        ):
            self.respond.reset_mock()
            self.respond.side_effect = [response]
            with self.assertRaises(UpstreamError) as cm:
                await self.host.maintenance(False)
            self.assertEqual(str(cm.exception), status)
            self.respond.assert_awaited_once()

    async def test_model_tiers_read_only_projection(self):
        row = {
            "model_id": "example",
            "tier": "U",
            "aliases": ["alt"],
            "version": "9007199254740993",
        }
        self.respond.return_value = httpx.Response(
            200, json={"models": [{**row, "internal": True}], "audit": ["private"]}
        )
        self.assertEqual(await self.host.get_model_tiers(), [row])
        self.respond.assert_awaited_once()
        request = self.respond.await_args.args[0]
        self.assertEqual(request.method, "GET")
        self.assertEqual(str(request.url), ORIGIN + "/api/admin/model-tiers")
        self.respond.return_value = httpx.Response(200, json={"models": []})
        self.assertEqual(await self.host.get_model_tiers(), [])
        for payload in (
            {},
            {"models": [row, None]},
            {"models": [{**row, "aliases": "alt"}]},
            {"models": [{**row, "version": 1}]},
            {"models": [{**row, "tier": "invalid"}]},
        ):
            with (
                self.subTest(payload=payload),
                self.assertRaises(UpstreamAPIError) as cm,
            ):
                self.respond.return_value = httpx.Response(200, json=payload)
                await self.host.get_model_tiers()
            self.assertEqual(cm.exception.status, 502)

    async def test_get_tasks_uses_dedicated_limit_and_reports_too_large_distinctly(self):
        big_tasks = [{"task_id": f"T-{i}", "pad": "x" * 200} for i in range(50)]
        self.respond.return_value = httpx.Response(200, json=big_tasks)
        with patch("backend.upstream._MAX_BYTES", 64):
            rows = await self.host.get_tasks()
        self.assertEqual(len(rows), 50)

        self.respond.return_value = httpx.Response(200, json=big_tasks)
        with patch("backend.upstream._TASKS_MAX_BYTES", 64):
            with self.assertRaises(UpstreamAPIError) as cm:
                await self.host.get_tasks()
        self.assertEqual(cm.exception.status, 502)
        self.assertEqual(cm.exception.detail, "Host 响应体积超限")
