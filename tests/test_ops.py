"""Tests for ProofMesh v4.4+ operational workbench APIs and projections."""

import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.ops import ops_summary, redact_secrets
from backend.upstream import UpstreamAPIError, _segment

ORIGIN = "https://console.invalid"
LIVE = {
    "PM_MODE": "live",
    "PM_CONSOLE_ORIGIN": ORIGIN,
    "PM_CONSOLE_PASSWORD": "fixture-console-password",
    "PM_HOST_URL": "https://host.invalid",
    "PM_HOST_TOKEN": "fixture-host-token",
    "PM_DB": ":memory:",
    "PM_ALLOW_MAINTENANCE": "1",
}


class OpsUnitTests(unittest.TestCase):
    def test_segment_rejects_traversal(self):
        self.assertEqual(_segment("task-1:node_2"), "task-1%3Anode_2")
        for bad in ("", "..", "a/../b", "a/b", "a b", "a?x=1"):
            with self.assertRaises(ValueError):
                _segment(bad)

    def test_ops_summary_merges_workers_and_outcomes(self):
        raw = {
            "live": {
                "outcomes": {
                    "tasks_total": 10,
                    "tasks_active": 8,
                    "verified_lines": 999,
                },
                "online": {"role_counts": {"planner": 2, "prover": 5, "verifier": 1}},
                "alerts": [
                    {
                        "code": "PENDING_REPLAN_PROPOSALS",
                        "severity": "warn",
                        "message": "5 项待审批",
                    },
                    {
                        "code": "LEAK",
                        "severity": "warn",
                        "message": "pmt_secret_should_strip",
                    },
                ],
                "recent_activity": {
                    "recent_verifications": [
                        {
                            "run_id": 1,
                            "task_id": "T1",
                            "node_id": "N1",
                            "ok": True,
                            "duration_ms": 1200,
                        }
                    ],
                    "recent_completions": [],
                },
            },
            "overview": {
                "live": {
                    "workers": [
                        {
                            "worker_id": "w1",
                            "status": "ONLINE",
                            "trusted": True,
                            "trusted_dispatch": True,
                            "canary_passed": 3,
                            "max_concurrency": 4,
                            "active_jobs": 1,
                        }
                    ]
                },
                "broadcasts": {
                    "schedule": {"mode": "normal", "generation": 16},
                    "leases": [{"queue": "q1", "holder": "h1", "expires_at": 1000}],
                },
                "config": {"deployment": [["版本", "4.4.0", "env"]]},
            },
            "pool": {
                "workers": [
                    {
                        "worker_id": "w1",
                        "member_id": "alice",
                        "available_slots": 3,
                        "last_heartbeat_at": 1234.0,
                    }
                ],
                "peak_rss_mb": {"p50": 1024, "p95": 2048, "max": 3072, "samples": 2},
                "worker_attempt_ms": {"p50": 500, "p95": 1500, "samples": 2},
            },
        }
        summary = ops_summary(raw)
        self.assertEqual(summary["outcomes"]["tasks_total"], 10)
        self.assertEqual(summary["roles"]["prover"], 5)
        self.assertEqual(summary["alerts"][0]["message"], "5 项待审批")
        self.assertIsNone(summary["alerts"][1]["message"])
        self.assertEqual(len(summary["workers"]), 1)
        self.assertEqual(summary["workers"][0]["member_id"], "alice")
        self.assertTrue(summary["workers"][0]["trusted"])
        self.assertEqual(summary["pool_perf"]["rss_p95_mb"], 2048)
        self.assertEqual(summary["schedule"]["generation"], 16)

    def test_redact_secrets(self):
        cleaned = redact_secrets({"a": "ok", "b": ["x-tok-y"]}, ["tok"])
        self.assertEqual(cleaned, {"a": "ok", "b": ["[REDACTED]"]})


class OpsApiTests(unittest.TestCase):
    def setUp(self):
        self.upstream_patch = self.enterContext(
            patch("backend.app.Upstream", autospec=True)
        )
        self.host = self.upstream_patch.return_value
        self.host.fetch.return_value = {
            "overview": {
                "maintenance": {"enabled": False},
                "github": {
                    "members": [
                        {
                            "login": "alice",
                            "github_id": 1,
                            "member_id": "alice",
                            "roles": ["admin"],
                        }
                    ]
                },
                "broadcasts": {
                    "notices": [],
                    "schedule": {"mode": "normal", "generation": 1},
                },
                "config": {"persistent": True, "deployment": []},
            }
        }

    def start(self, env=LIVE):
        self.client = self.enterContext(TestClient(create_app(env), base_url=ORIGIN))
        resp = self.client.post(
            "/api/login",
            json={"password": LIVE["PM_CONSOLE_PASSWORD"]},
            headers={"Origin": ORIGIN},
        )
        self.assertEqual(resp.status_code, 200)
        self.csrf = resp.json()["csrf"]
        self.client.headers["X-CSRF-Token"] = self.csrf

    def test_ops_read_and_write_routes_and_audit(self):
        self.host.get_tasks.return_value = [{"task_id": "T1", "status": "ACTIVE"}]
        self.host.update_task_policy.return_value = {
            "task_id": "T1",
            "dispatch_enabled": False,
        }
        self.host.get_tokens.return_value = [
            {
                "token_id": "pat_1",
                "member_id": "alice",
                "roles": ["verifier"],
                "active": True,
            }
        ]
        self.host.set_token_trust.return_value = {
            "token_id": "pat_1",
            "roles": ["trusted_verifier"],
        }
        self.host.publish_notice.return_value = {"id": 9}
        self.host.update_setting.side_effect = UpstreamAPIError(409, "version conflict")
        self.host.get_admin_node.return_value = {
            "node_id": "N1",
            "task_id": "T1",
            "status": "VERIFIED",
            "difficulty": "hard",
            "contributor": "bob",
            "canonical_member": "bob",
            "history": [],
        }
        self.host.correct_contributor.return_value = {
            "changed": True,
            "new_contributor": "alice",
            "audit_id": 42,
        }

        self.start()

        self.assertEqual(self.client.get("/api/ops/summary").status_code, 200)
        self.assertEqual(
            self.client.get("/api/ops/tasks").json()["tasks"][0]["task_id"], "T1"
        )
        self.assertEqual(
            self.client.post(
                "/api/ops/tasks/T1/policy",
                json={"dispatch_enabled": False},
                headers={"Origin": ORIGIN},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                "/api/ops/tokens/pat_1/trust",
                json={"trusted": True},
                headers={"Origin": ORIGIN},
            ).status_code,
            200,
        )
        self.assertEqual(
            self.client.post(
                "/api/ops/notices",
                json={"body": "维护通知", "request_key": "rk-1"},
                headers={"Origin": ORIGIN},
            ).status_code,
            200,
        )
        # 409 CAS conflict must be preserved
        conflict = self.client.post(
            "/api/ops/settings",
            json={"key": "planner_can_create_tasks", "expected": 0, "value": False},
            headers={"Origin": ORIGIN},
        )
        self.assertEqual(conflict.status_code, 409)

        # Attribution lookup + correct
        self.assertEqual(self.client.get("/api/ops/nodes/N1").status_code, 200)
        corr = self.client.post(
            "/api/ops/nodes/N1/contributor",
            json={
                "contributor": "alice",
                "reason": "verified original author",
                "expected_contributor": "bob",
            },
            headers={"Origin": ORIGIN},
        )
        self.assertEqual(corr.status_code, 200)
        self.assertEqual(corr.json()["audit_id"], 42)

        audit_actions = [
            row["action"] for row in self.client.get("/api/overview").json()["audit"]
        ]
        for expected in (
            "task.policy",
            "token.trust",
            "notice.publish",
            "setting.update",
            "node.contributor",
        ):
            self.assertIn(expected, audit_actions)

    def test_ops_writes_blocked_when_read_only(self):
        self.start({**LIVE, "PM_ALLOW_MAINTENANCE": "0"})
        for path, body in (
            ("/api/ops/tasks/T1/policy", {"dispatch_enabled": False}),
            ("/api/ops/tokens/pat_1/revoke", {}),
            ("/api/ops/notices", {"body": "x", "request_key": "rk-2"}),
            ("/api/ops/settings", {"key": "k", "expected": 0, "value": True}),
            ("/api/ops/github/remove", {"github_id": 1}),
            ("/api/ops/nodes/N1/contributor", {"contributor": "a", "reason": "r"}),
        ):
            r = self.client.post(path, json=body, headers={"Origin": ORIGIN})
            self.assertEqual(r.status_code, 403, path)

    def test_ops_tasks_projection_pagination_and_cache_invalidation(self):
        self.host.get_tasks.return_value = [
            {
                "task_id": "T-low",
                "module_name": "Alpha.Low",
                "status": "ACTIVE",
                "priority": 10,
                "dispatch_enabled": True,
                "catalogue_paused": False,
                "pending_replan_proposals": 0,
                "needs_replan_nodes": 0,
                "tags": ["nt"],
                "solvability": {"ready": True, "blockers": ["huge" * 500]},
                "solvability_tags": ["extra" * 200],
            },
            {
                "task_id": "T-prop",
                "module_name": "Beta.Prop",
                "status": "ACTIVE",
                "priority": 50,
                "dispatch_enabled": False,
                "catalogue_paused": True,
                "pending_replan_proposals": 2,
                "needs_replan_nodes": 1,
                "owner_planner": "alice",
                "solvability": {"ready": False, "blockers": ["b"]},
            },
            {
                "task_id": "T-high",
                "module_name": "Gamma.High",
                "status": "ACTIVE",
                "priority": 90,
                "dispatch_enabled": True,
                "catalogue_paused": False,
                "pending_replan_proposals": 0,
                "needs_replan_nodes": 3,
                "solvability": {"ready": True},
            },
        ]
        self.host.update_task_policy.return_value = {
            "task_id": "T-low",
            "dispatch_enabled": False,
        }
        self.start()

        page1 = self.client.get("/api/ops/tasks?page=1&limit=2&filter=all").json()
        self.assertTrue(page1["remote_page"])
        self.assertEqual(page1["total"], 3)
        self.assertEqual(page1["filtered"], 3)
        self.assertEqual(page1["total_pages"], 2)
        self.assertEqual([t["task_id"] for t in page1["tasks"]], ["T-prop", "T-high"])
        self.assertEqual(page1["tasks"][0]["solvability"], {"ready": False})
        self.assertNotIn("solvability_tags", page1["tasks"][1])
        self.assertEqual(
            page1["counts"],
            {
                "all": 3,
                "proposals": 1,
                "replan": 2,
                "dispatch": 2,
                "paused": 1,
                "ready": 2,
            },
        )

        # Cached second page does not hit upstream again, while target_id still resolves off-page task
        page2 = self.client.get(
            "/api/ops/tasks?page=2&limit=2&filter=all&target_id=T-prop"
        ).json()
        self.assertEqual([t["task_id"] for t in page2["tasks"]], ["T-low"])
        self.assertEqual(page2["target"]["task_id"], "T-prop")
        self.assertEqual(self.host.get_tasks.await_count, 1)

        # Filter + search
        filtered = self.client.get(
            "/api/ops/tasks?page=1&limit=25&filter=ready&q=alpha"
        ).json()
        self.assertEqual(filtered["filtered"], 1)
        self.assertEqual(filtered["tasks"][0]["task_id"], "T-low")

        # Policy mutation invalidates tasks cache
        self.assertEqual(
            self.client.post(
                "/api/ops/tasks/T-low/policy",
                json={"dispatch_enabled": False},
                headers={"Origin": ORIGIN},
            ).status_code,
            200,
        )
        self.client.get("/api/ops/tasks?page=1&limit=2&filter=all")
        self.assertEqual(self.host.get_tasks.await_count, 2)
