"""Exercise the console, real Host client and SQLite audit against a mock transport."""

import json
import unittest
from functools import partial
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

from backend.app import create_app
from tests.test_app import LIVE, ORIGIN

PATH = "/api/ops/model-tiers/demo-model"
VERSION = "9007199254740993"
PAYLOAD = {"tier": "B", "aliases": ["demo-alt"]}
ROW = {"model_id": "demo-model", **PAYLOAD, "version": VERSION}
PAUSED = "model catalog writes paused during host cutover"


class ModelTierWrites(unittest.TestCase):
    def setUp(self):
        self.writes = []
        self.reply = httpx.Response(204)

        def respond(request):
            if request.method == "GET":
                return httpx.Response(200, json={})
            self.writes.append(request)
            if isinstance(self.reply, Exception):
                raise self.reply
            return self.reply

        self.enterContext(
            patch(
                "backend.upstream.httpx.AsyncClient",
                partial(httpx.AsyncClient, transport=httpx.MockTransport(respond)),
            )
        )

    def start(self, *, writable=True, demo=False, login=True):
        env = {"PM_CONSOLE_ORIGIN": ORIGIN} if demo else dict(LIVE)
        if writable:
            env["PM_ALLOW_MAINTENANCE"] = "1"
        self.client = self.enterContext(TestClient(create_app(env), base_url=ORIGIN))
        self.client.headers["Origin"] = ORIGIN
        if login:
            if demo:
                auth = self.client.get("/api/session")
            else:
                auth = self.client.post(
                    "/api/login", json={"password": LIVE["PM_CONSOLE_PASSWORD"]}
                )
            auth.raise_for_status()
            self.client.headers["X-CSRF-Token"] = auth.json()["csrf"]

    def audit(self):
        return [
            row
            for row in self.client.get("/api/overview").json()["audit"]
            if row["action"].startswith("tiers.")
        ]

    def test_create_replace_delete_with_frozen_versions_and_audit(self):
        self.start()
        self.reply = httpx.Response(200, json={**ROW, "internal": "private"})
        reply = self.client.put(PATH + "?version=new", json=PAYLOAD)
        self.assertEqual(reply.status_code, 200, reply.text)
        self.assertEqual(reply.json(), ROW)
        update = {"tier": "U", "aliases": []}
        saved = {**ROW, **update, "version": "9007199254740994"}
        self.reply = httpx.Response(200, json=saved)
        reply = self.client.put(PATH, params={"version": VERSION}, json=update)
        self.assertEqual(reply.json(), saved)
        self.reply = httpx.Response(204)
        reply = self.client.delete(PATH, params={"version": saved["version"]})
        self.assertEqual(reply.status_code, 204, reply.text)
        self.assertEqual(reply.content, b"")
        self.assertNotIn("content-type", reply.headers)
        self.assertEqual(reply.headers["cache-control"], "no-store")
        self.assertEqual([r.method for r in self.writes], ["PUT", "PUT", "DELETE"])
        for request, version in zip(self.writes, ["new", VERSION, saved["version"]]):
            self.assertEqual(
                str(request.url),
                LIVE["PM_HOST_URL"]
                + "/api/admin/model-tiers/demo-model?version="
                + version,
            )
            self.assertEqual(
                request.headers["authorization"], "Bearer " + LIVE["PM_HOST_TOKEN"]
            )
            self.assertNotIn("cookie", request.headers)
            self.assertNotIn("x-csrf-token", request.headers)
        self.assertEqual(json.loads(self.writes[0].content), PAYLOAD)
        self.assertEqual(json.loads(self.writes[1].content), update)
        self.assertEqual(self.writes[2].content, b"")
        events = self.audit()
        self.assertEqual(
            [e["action"] for e in events], ["tiers.delete", "tiers.put", "tiers.put"]
        )
        self.assertTrue(
            all(e["result"] == "success" and e["actor"] == "operator" for e in events)
        )

    def test_empty_delete_streams_and_encoded_model_id(self):
        self.start()
        for response in (
            httpx.Response(204),
            httpx.Response(200, content=b""),
            httpx.Response(200, stream=httpx.ByteStream(b"")),
        ):
            self.reply = response
            reply = self.client.request(
                "DELETE",
                "/api/ops/model-tiers/lab%2Fmodel%3Av2%2Bfast?version=123",
                json={},
            )
            self.assertEqual(reply.status_code, 204, reply.text)
            self.assertEqual(reply.content, b"")
            self.assertEqual(
                self.writes[-1].url.raw_path,
                b"/api/admin/model-tiers/lab%2Fmodel%3Av2%2Bfast?version=123",
            )
            self.assertEqual(self.writes[-1].content, b"")

    def test_reload_remains_a_distinct_operation(self):
        self.start()
        path = "/api/ops/model-tiers/reload"
        self.reply = httpx.Response(200, json={"version": 3})
        self.assertEqual(self.client.post(path, json={}).json(), {"version": 3})
        self.reply = httpx.Response(204)
        self.assertEqual(self.client.delete(path + "?version=7").status_code, 204)
        self.assertEqual([r.method for r in self.writes], ["POST", "DELETE"])
        self.assertEqual(
            [r["action"] for r in self.audit()], ["tiers.delete", "tiers.reload"]
        )

    def test_auth_origin_csrf_and_mode_gates(self):
        for method in ("PUT", "DELETE"):
            kwargs = {"json": PAYLOAD} if method == "PUT" else {}
            for options, status in [
                ({"login": False}, 401),
                ({"demo": True}, 400),
                ({"writable": False}, 403),
            ]:
                with self.subTest(method=method, options=options):
                    self.start(**options)
                    response = self.client.request(
                        method, PATH + "?version=1", **kwargs
                    )
                    self.assertEqual(response.status_code, status, response.text)
            self.start()
            for headers in [
                {"Origin": "https://elsewhere.invalid"},
                {"X-CSRF-Token": "wrong"},
                {"Content-Type": "text/plain"},
            ]:
                with self.subTest(method=method, headers=headers):
                    response = self.client.request(
                        method, PATH + "?version=1", headers=headers, **kwargs
                    )
                    self.assertEqual(response.status_code, 403, response.text)
            self.assertEqual(
                self.client.request(
                    method,
                    PATH + "?version=1",
                    headers={"Host": "wrong.invalid"},
                    **kwargs,
                ).status_code,
                400,
            )
            del self.client.headers["X-CSRF-Token"]
            self.assertEqual(
                self.client.request(method, PATH + "?version=1", **kwargs).status_code,
                403,
            )
        self.assertFalse(self.writes)

    def test_invalid_cas_body_and_path_never_reach_host(self):
        self.start()
        for query in (
            "",
            "?version=",
            "?version=%20",
            "?version=2&version=new",
            "?version=2&x=3",
            "?version=2%26version%3Dnew",
        ):
            with self.subTest(query=query):
                self.assertEqual(
                    self.client.put(PATH + query, json=PAYLOAD).status_code, 422
                )
                self.assertEqual(self.client.delete(PATH + query).status_code, 422)
        self.assertEqual(self.client.delete(PATH + "?version=new").status_code, 422)
        for payload in (
            {"tier": "S"},
            {"tier": "X", "aliases": []},
            {**PAYLOAD, "aliases": [42]},
            {**PAYLOAD, "version": "new"},
            {**PAYLOAD, "aliases": "private-value"},
        ):
            reply = self.client.put(PATH + "?version=1", json=payload)
            self.assertEqual(reply.status_code, 422, reply.text)
            self.assertNotIn("private-value", reply.text)
        self.assertEqual(
            self.client.request(
                "DELETE", PATH + "?version=1", json={"version": "2"}
            ).status_code,
            422,
        )
        for model in ("a/b", "a%3Fb", "a%23b", "a%252Fb", "a%2F..%2Fb", "a" * 97):
            reply = self.client.delete("/api/ops/model-tiers/" + model + "?version=1")
            self.assertIn(reply.status_code, (404, 422))
        self.assertEqual(
            self.client.put(
                PATH + "?version=1", json={"tier": "B", "aliases": ["x" * 17000]}
            ).status_code,
            413,
        )
        self.assertFalse(self.writes)

    def test_empty_delete_exception_does_not_allow_streaming_or_oversized_bodies(self):
        self.start()
        for headers, content in (
            ({"Content-Length": "0"}, b"{}"),
            ({"Content-Type": "application/json"}, iter([b"{}"])),
            ({"Content-Type": "application/json"}, b" " * 16385),
        ):
            reply = self.client.request(
                "DELETE", PATH + "?version=1", headers=headers, content=content
            )
            self.assertEqual(reply.status_code, 413, reply.text)
        self.assertFalse(self.writes)

    def test_preserve_host_errors_without_retry_or_leaking_secrets(self):
        self.start()
        for method in ("PUT", "DELETE"):
            for status, code in [
                (409, "model changed or deleted; refresh before retrying"),
                (409, "model ID or alias already in use"),
                (503, PAUSED),
                (503, "host_maintenance"),
                (404, "route_not_taken_over"),
                (405, "method_not_allowed"),
                (429, "rate_limited"),
            ]:
                with self.subTest(method=method, status=status, code=code):
                    self.reply = httpx.Response(
                        status, json={"error": code, "debug": LIVE["PM_HOST_TOKEN"]}
                    )
                    self.writes.clear()
                    reply = self.client.request(
                        method,
                        PATH + "?version=1",
                        **({"json": PAYLOAD} if method == "PUT" else {}),
                    )
                    self.assertEqual(reply.status_code, status, reply.text)
                    self.assertEqual(reply.json(), {"detail": code, "error": code})
                    self.assertEqual(len(self.writes), 1)
                    event = self.audit()[0]
                    self.assertEqual(event["action"], "tiers." + method.lower())
                    self.assertEqual(
                        event["result"], "conflict" if status == 409 else "failed"
                    )
        self.reply = httpx.Response(
            409, json={"error": "model_conflict", "message": "reload directory"}
        )
        reply = self.client.put(PATH + "?version=1", json=PAYLOAD)
        self.assertEqual(
            reply.json(), {"error": "model_conflict", "detail": "reload directory"}
        )
        self.reply = httpx.Response(
            503,
            json={
                "error": LIVE["PM_HOST_TOKEN"],
                "message": LIVE["PM_CONSOLE_PASSWORD"],
            },
        )
        reply = self.client.delete(PATH + "?version=4")
        self.assertEqual(reply.status_code, 503)
        for secret in (
            LIVE["PM_HOST_TOKEN"],
            LIVE["PM_CONSOLE_PASSWORD"],
            "demo-model",
            "demo-alt",
        ):
            self.assertNotIn(secret, reply.text + repr(self.audit()))

    def test_delete_never_follows_redirect_or_retries_ambiguous_result(self):
        self.start()
        for upstream, status in (
            (httpx.Response(307, headers={"Location": "https://other.invalid"}), 502),
            (httpx.Response(200, content=b"not-json"), 502),
            (httpx.Response(200, json={"error": "not deleted"}), 502),
            (httpx.Response(202, json={}), 502),
            (httpx.ReadTimeout(LIVE["PM_HOST_TOKEN"]), 504),
        ):
            self.reply = upstream
            self.writes.clear()
            reply = self.client.delete(PATH + "?version=4")
            self.assertEqual(reply.status_code, status, reply.text)
            self.assertNotIn(LIVE["PM_HOST_TOKEN"], reply.text)
            self.assertEqual(len(self.writes), 1)
            self.assertEqual(self.audit()[0]["result"], "failed")

    def test_invalid_put_receipt_never_audited_as_success(self):
        self.start()
        for status, row in (
            (204, None),
            (202, ROW),
            (200, {}),
            (200, {**ROW, "version": 1}),
            (200, {**ROW, "model_id": "other"}),
            (200, {**ROW, "token": LIVE["PM_HOST_TOKEN"]}),
        ):
            self.reply = httpx.Response(status, json=row)
            reply = self.client.put(PATH + "?version=new", json=PAYLOAD)
            self.assertEqual(reply.status_code, 502, reply.text)
            self.assertNotIn(LIVE["PM_HOST_TOKEN"], reply.text)
            self.assertEqual(self.audit()[0]["result"], "failed")
