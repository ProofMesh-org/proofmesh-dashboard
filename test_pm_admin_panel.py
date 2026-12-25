#!/usr/bin/env python3
# @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
"""pm_admin_panel 的自测（只用标准库；不起真 Host、只读假后端）。"""
import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

import pm_admin_panel as panel

TOKEN = "test-token-123456"


def _live_payload():
    return {
        "runtime": {"version": "4.1.1", "server_time": 123, "uptime_seconds": 7200,
                    "verify_runs_total": 100, "verify_runs_passed": 50,
                    "verify_pass_rate_pct": 50.0, "total_active_minutes": 7,
                    "total_compile_seconds": 3},
        "online": {"total_nodes": 3, "role_counts": {"planner": 1, "prover": 1, "verifier": 1, "researcher": 0},
                   "window_seconds": 300.0,
                   "verifiers": {
                       "verifier_mode": "remote", "backend": "lean",
                       "online_workers": 1, "total_workers": 2, "busy_slots": 1, "total_slots": 4,
                       "queued": {"count": 0, "max_wait_ms": None},
                       "capacity": {"L1": {"workers": 1, "free_slots": 2, "queued": 0, "reported": True},
                                    "AXIOMS": {"workers": 0, "free_slots": 0, "queued": 0, "reported": False}},
                       "jobs": {"CLAIMED": 0, "DONE": 3, "FAILED": 1, "QUEUED": 0},
                       "capacity_alerts": [], "queue_metrics": {}, "queue_wait_ms": {}, "quorum_conflicts": 0,
                   }},
        "outcomes": {"tasks_total": 4, "tasks_active": 3, "tasks_merged": 1, "tasks_failed": 0,
                     "open_nodes": 4, "leased_nodes": 1, "needs_replan_nodes": 0,
                     "verified_leaves": 10, "accepted_decompositions": 2, "assisted_handoffs": 5,
                     "pending_replan_proposals": 0, "paused_count": 0, "verified_lines": 999},
        "alerts": [{"code": "NEEDS_REPLAN", "message": "x", "severity": "warn"}],
        "tasks_summary": [
            {"task_id": "L-goldbach-a", "status": "ACTIVE", "dispatch_enabled": True, "catalogue_paused": False,
             "solvability": {"ready": True, "ready_open_nodes": 2}},
            {"task_id": "L-erdos-b", "status": "PREFLIGHT_PASSED", "dispatch_enabled": False, "catalogue_paused": True,
             "solvability": {"ready": False}},
        ],
        "recent_activity": {"recent_verifications": [{"run_id": "r1", "tier": "L1", "ok": True, "duration_ms": 5, "task_id": "L-goldbach-a"}],
                            "recent_completions": [{"outcome": "VERIFIED", "task_id": "L-goldbach-a"}],
                            "recent_notes_count": 7},
        "leaderboards": {"harnesses": [], "models": [], "members": [], "verifiers": []},
        "maintenance": False,
        "schedule": {"mode": "normal"},
    }


def _admin_payload():
    return {
        "config": {"reload_supported": False, "reload_status": "unsupported",
                   "deployment": [["节点租约（秒）", 86400, "PROOFMESH_RUST_MCP_LEASE_TTL_SECS"]],
                   "controls": [], "metacognition": {}},
        "live": {"runtime": {"version": "4.1.1"}, "outcomes": {"tasks_total": 4}, "alerts": [],
                 "online": {"total_nodes": 3},
                 "workers": [{"worker_id": "w1", "member_id": "m1", "status": "online", "worker_version": "x",
                              "trusted": True, "active_jobs": 1, "max_concurrency": 2, "health_status": "healthy",
                              "canary_passed": 2, "canary_failed": 0, "last_heartbeat_at": 123}]},
        "maintenance": {"enabled": False, "updated_at": 0},
        "broadcasts": [], "github": None, "gateway": None,
    }


class MockHandler(BaseHTTPRequestHandler):
    live = _live_payload()
    overview = _admin_payload()
    fail_name = None  # 可设置某个路径返回 500
    non_list_alerts = False

    def log_message(self, *a):
        return

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path != "/api/runtime" and path != "/api/cluster/live" and not path.startswith("/api/admin") and path not in (
                "/api/verifiers", "/api/goldbach/sync-health", "/api/goldbach/reflux-congestion"):
            self._json(404, {"error": "not found"})
            return
        if path in ("/api/verifiers", "/api/goldbach/sync-health", "/api/goldbach/reflux-congestion",
                    "/api/admin/overview", "/api/admin/verifiers/health-events", "/api/admin/goldbach",
                    "/api/admin/goldbach/catalogue", "/api/admin/settings") or path.startswith("/api/admin"):
            if self.headers.get("Authorization") != "Bearer " + TOKEN:
                self._json(401, {"error": "unauthorized"})
                return
        if self.fail_name and path.endswith(self.fail_name):
            self._json(500, {"error": "boom"})
            return
        if path == "/api/runtime":
            self._json(200, {"version": "4.1.1", "commit": "abc123", "api_mode": "headless"})
        elif path == "/api/cluster/live":
            payload = dict(self.live)
            if self.non_list_alerts:
                payload["alerts"] = {"bad": "shape"}
            self._json(200, payload)
        elif path == "/api/admin/overview":
            self._json(200, self.overview)
        elif path == "/api/verifiers":
            self._json(200, {"online_workers": 1, "total_workers": 2,
                             "workers": [{"worker_id": "w1", "member_id": "m1", "status": "online",
                                          "jobs_completed": 3, "jobs_failed": 0, "hardware": {"cpu": 2}}],
                             "jobs": {"DONE": 3}, "capacity": {}})
        elif path == "/api/admin/verifiers/health-events":
            self._json(200, [{"at": 1, "event": "x"}])
        elif path == "/api/admin/goldbach":
            self._json(200, {"plan": None})
        elif path == "/api/admin/goldbach/catalogue":
            self._json(200, [{"task_id": "t%d" % i} for i in range(100)])
        elif path == "/api/goldbach/sync-health":
            self._json(200, {"gaps_open": 0, "imported": 27})
        elif path == "/api/goldbach/reflux-congestion":
            self._json(200, {"reflux": 0})
        elif path == "/api/admin/settings":
            self._json(200, {"version": 1})
        else:
            self._json(404, {"error": "not found"})


class PanelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.srv = ThreadingHTTPServer(("127.0.0.1", 0), MockHandler)
        cls.port = cls.srv.server_address[1]
        cls.base = "http://127.0.0.1:%d" % cls.port
        cls.th = threading.Thread(target=cls.srv.serve_forever, daemon=True)
        cls.th.start()

    @classmethod
    def tearDownClass(cls):
        cls.srv.shutdown()
        cls.srv.server_close()

    def setUp(self):
        MockHandler.live = _live_payload()
        MockHandler.overview = _admin_payload()
        MockHandler.fail_name = None
        MockHandler.non_list_alerts = False

    def test_public_only(self):
        s = panel.build_summary(self.base, None)
        self.assertTrue(s["ok"])
        self.assertEqual(s["runtime"]["version"], "4.1.1")
        self.assertEqual(s["live"]["tasks"]["total"], 2)
        self.assertEqual(s["live"]["tasks"]["ready_tasks"], 1)
        self.assertEqual(s["live"]["tasks"]["ready_open_nodes"], 2)
        self.assertEqual(s["live"]["tasks"]["catalogue_paused"], 1)
        self.assertEqual(s["live"]["tasks"]["dispatch_disabled"], 1)
        lanes = {x["lane"]: x for x in s["live"]["verifiers"]["capacity"]}
        self.assertEqual(lanes["L1"]["workers"], 1)
        self.assertFalse(lanes["AXIOMS"]["reported"])
        self.assertEqual(s["live"]["tasks"]["prefix_top"][0][0], "L-goldbach")
        # admin 未开
        self.assertFalse(s["admin"]["available"])

    def test_admin_view(self):
        s = panel.build_summary(self.base, TOKEN)
        self.assertTrue(s["ok"])
        a = s["admin"]
        self.assertTrue(a["available"])
        self.assertEqual(a["workers"][0]["worker_id"], "w1")
        self.assertEqual(a["deployment_rows"], 1) if "deployment_rows" in a else None
        self.assertEqual(len(a["deployment"]), 1)
        self.assertEqual(a["pool"]["online_workers"], 1)
        self.assertEqual(a["goldbach_catalogue_total"], 100)
        self.assertEqual(len(a["goldbach_catalogue"]), 60)
        self.assertEqual(a["sync_health"]["imported"], 27)
        self.assertEqual(a["errors"], {})
        # 其余只读端点也都拿到了
        for k in ("health_events", "goldbach_plan", "reflux_congestion", "admin_settings"):
            self.assertIn(k, a, k)

    def test_bad_token(self):
        s = panel.build_summary(self.base, "wrong-token-0000")
        self.assertTrue(s["ok"])  # 公开快照仍然要成功
        self.assertFalse(s["admin"]["available"])
        self.assertIn("overview", s["admin"]["errors"])
        self.assertIn("401", s["admin"]["errors"]["overview"])

    def test_one_admin_endpoint_fails(self):
        # 只让 catalogue 失败，其它管理数据仍应出来
        MockHandler.fail_name = "catalogue"
        s = panel.build_summary(self.base, TOKEN)
        self.assertTrue(s["admin"]["available"])
        self.assertIn("goldbach_catalogue", s["admin"]["errors"])
        self.assertIn("pool", s["admin"])

    def test_non_list_alerts_tolerated(self):
        MockHandler.non_list_alerts = True
        s = panel.build_summary(self.base, None)
        self.assertTrue(s["ok"])
        self.assertEqual(s["live"]["alerts"], [])

    def test_bad_base(self):
        s = panel.build_summary("http://127.0.0.1:1", None)
        self.assertFalse(s["ok"])
        self.assertIn("live", s["errors"])

    def test_shrink(self):
        big = {"x": "a" * 1000}
        out = panel._shrink(big, limit=100)
        self.assertTrue(out.get("_truncated"))
        small = {"x": "a"}
        self.assertEqual(panel._shrink(small, limit=100), small)


if __name__ == "__main__":
    unittest.main(verbosity=2)
