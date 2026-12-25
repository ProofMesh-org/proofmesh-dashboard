"""Contracts from pm-service/src/live and proofmesh-web/src/api/live.ts."""

import json
import unittest

from backend.metrics import normalize


class MetricsTests(unittest.TestCase):
    def test_host_snapshot_uses_independent_counters_and_queue_latency(self):
        total = 2**128 - 1
        live = {
            "runtime": {
                "version": "4.3.1",
                "verify_runs_total": 42,
                "verify_runs_passed": 40,
                "total_compile_seconds": 153.025,
            },
            "outcomes": {"tasks_active": 5, "verified_leaves": 10},
            "tokens": {
                "self_reported_total": total,
                "self_reported_input": 2**64 + 7,
                "self_reported_output": 100,
                "self_reported_exploration": 72,
            },
            "online": {
                "total_nodes": 8,
                "verifiers": {
                    "total_workers": 4,
                    "online_workers": 3,
                    "busy_slots": 2,
                    "total_slots": 6,
                    "jobs": {"QUEUED": 3, "CLAIMED": 2, "DONE": 59, "FAILED_ENV": 1},
                    "queued": {"count": 3, "max_wait_ms": 875},
                    "queue_wait_ms": {"p95": 185.5},
                    "worker_attempt_ms": {"p95": 1270},
                },
            },
            "leaderboards": {
                "models": [
                    {"model_id": "other", "self_reported_tokens": 0},
                    {
                        "model_id": "vendor/model-2.0",
                        "self_reported_tokens": total,
                        "research_self_reported_tokens": 72,
                        "sessions": 9,
                        "verified_leaves": 10,
                    },
                ]
            },
        }
        result = json.loads(json.dumps(normalize({"live": live}, 123), allow_nan=False))
        self.assertEqual(result["at"], 123)
        self.assertEqual(result["version"], "4.3.1")
        self.assertEqual(
            result["metrics"],
            {
                "tokens": total,
                "input": 2**64 + 7,
                "output": 100,
                "exploration": 72,
                "compile_seconds": 153.025,
                "attempts": 42,
                "passed": 40,
                "online": 8,
                "busy": 2,
                "slots": 6,
                "queued": 3,
                "p95_ms": 185.5,
                "workers": 3,
                "active_tasks": 5,
                "verified": 10,
            },
        )
        self.assertEqual(
            result["models"],
            [
                {
                    "name": "vendor/model-2.0",
                    "tokens": total,
                    "sessions": 9,
                    "verified": 10,
                },
                {"name": "other", "tokens": 0, "sessions": None, "verified": None},
            ],
        )
        self.assertIn({"state": "FAILED_ENV", "count": 1}, result["jobs"])

    def test_partial_admin_and_pool_snapshots(self):
        overview = {
            "maintenance": {"enabled": False},
            "live": {
                "runtime": {"verify_runs_total": 18},
                "outcomes": {"tasks_active": 2},
                "online": {
                    "total_nodes": 7,
                    "verifiers": {"busy_slots": 1, "total_slots": 3},
                },
            },
        }
        result = normalize(
            {
                "overview": overview,
                "pool": {"jobs": {"QUEUED": 4}, "online_workers": 2},
                "runtime": {"version": "4.2.1-mock", "maintenance": True},
                "errors": {"live": "HTTP 403", "goldbach": "retired"},
            },
            0,
        )
        metrics = result["metrics"]
        self.assertEqual(
            (metrics["workers"], metrics["queued"], metrics["slots"]), (2, 4, 3)
        )
        self.assertEqual((metrics["attempts"], metrics["active_tasks"]), (18, 2))
        self.assertIsNone(metrics["tokens"])
        self.assertIsNone(metrics["p95_ms"])
        self.assertIs(result["maintenance"], False)
        self.assertEqual(result["version"], "4.2.1-mock")
        services = {item["key"]: item["status"] for item in result["services"]}
        self.assertEqual(services["overview"], "ok")
        self.assertEqual(services["live"], "HTTP 403")
        self.assertEqual(services["goldbach"], "retired")
        self.assertEqual(services["settings"], "unavailable")

    def test_unreported_tiers_are_distinct_from_zero_capacity(self):
        pool = {
            "total_workers": 2,
            "online_workers": 0,
            "busy_slots": 0,
            "total_slots": 0,
            "queued": {"count": 7},
            "capacity": {
                "L1": {
                    "reported": True,
                    "workers": 2,
                    "free_slots": 0,
                    "queue_reported": False,
                    "queued": 0,
                },
                "L2": {
                    "reported": False,
                    "workers": 0,
                    "free_slots": 0,
                    "queue_reported": False,
                    "queued": 0,
                },
                "AXIOMS": {
                    "reported": True,
                    "workers": 0,
                    "free_slots": 0,
                    "queue_reported": True,
                    "queued": 0,
                },
                "lean": {"workers": 1, "free_slots": 2, "queued": 3},
            },
        }
        result = normalize({"pool": pool}, 0)
        self.assertEqual(result["metrics"]["workers"], 0)
        self.assertEqual(result["metrics"]["queued"], 7)
        self.assertEqual(
            result["capacity"],
            [
                {"tier": "L1", "workers": 2, "free": 0, "queued": None},
                {"tier": "L2", "workers": None, "free": None, "queued": None},
                {"tier": "AXIOMS", "workers": 0, "free": 0, "queued": 0},
                {"tier": "lean", "workers": 1, "free": 2, "queued": 3},
            ],
        )
        pool["total_workers"] = 0
        metrics = normalize({"pool": pool}, 0)["metrics"]
        for field in ("busy", "slots", "workers"):
            self.assertIsNone(metrics[field])

    def test_maintenance_requires_boolean_or_explicit_host_signal(self):
        self.assertIsNone(
            normalize({"errors": {"overview": "HTTP 503"}}, 0)["maintenance"]
        )
        self.assertIsNone(
            normalize({"live": {"maintenance": "false"}}, 0)["maintenance"]
        )
        self.assertIs(
            normalize({"live": {"maintenance": True}}, 0)["maintenance"], True
        )
        self.assertIs(
            normalize({"runtime": {"maintenance": False}}, 0)["maintenance"], False
        )
        self.assertIs(
            normalize({"errors": {"live": "host_maintenance"}}, 0)["maintenance"], True
        )

    def test_no_identity_diagnostics_or_arbitrary_error_content(self):
        secret = "pmt_PRIVATE"
        raw = {
            "live": {
                "runtime": {"version": "4.2.1-" + secret},
                "alerts": [
                    {"code": "NEEDS_REPLAN", "severity": "warning", "message": secret},
                    {"code": secret, "severity": secret},
                ],
                "leaderboards": {
                    "members": [{"member": secret}],
                    "verifiers": [{"worker_id": secret}],
                    "models": [{"model_id": secret}, {"model_id": "Bearer " + secret}],
                },
                "recent_activity": {"recent_notes": [{"content": secret}]},
            },
            "overview": {
                "live": {
                    "online": {
                        "verifiers": {
                            "build_details": [
                                {
                                    "module": "ProofMesh.Shared",
                                    "status": "READY",
                                    "diagnostic": secret,
                                    "assigned_worker": secret,
                                    "attempts": 1,
                                    "waiting_jobs": 0,
                                },
                                {"module": secret, "status": secret},
                            ]
                        }
                    }
                }
            },
            "pool": {
                "workers": [{"worker_id": secret, "member_id": secret}],
                "jobs": {secret: 7},
                "capacity": {secret: {"workers": 5}},
                "queue_metrics": {"by_member": {secret: {"p95_wait_seconds": 3}}},
            },
            "errors": {"reflux": "HTTP 403 " + secret, secret: "timeout"},
        }
        result = normalize(raw, 0)
        self.assertNotIn(secret, json.dumps(result))
        self.assertIsNone(result["metrics"]["p95_ms"])
        self.assertEqual(
            result["alerts"],
            [
                {"code": "NEEDS_REPLAN", "severity": "warn"},
                {"code": "UNKNOWN", "severity": "info"},
            ],
        )
        self.assertEqual(
            result["builds"],
            [
                {
                    "module": "ProofMesh.Shared",
                    "status": "READY",
                    "attempts": 1,
                    "waiting": 0,
                },
            ],
        )
        self.assertIn({"key": "reflux", "status": "unavailable"}, result["services"])

    def test_bad_shapes_and_invalid_counter_types_stay_missing(self):
        for invalid in (
            None,
            True,
            -1,
            "42",
            {},
            [],
            float("nan"),
            float("inf"),
            2**128,
        ):
            with self.subTest(invalid=invalid):
                result = normalize(
                    {
                        "live": {
                            "tokens": {
                                "self_reported_total": invalid,
                                "self_reported_input": 2.0,
                            },
                            "leaderboards": {
                                "models": [invalid, {"model_id": [invalid]}]
                            },
                            "runtime": {
                                "total_compile_seconds": invalid,
                                "version": invalid,
                            },
                            "online": {"total_nodes": invalid, "verifiers": invalid},
                            "outcomes": invalid,
                            "alerts": [invalid],
                        },
                        "pool": {"queue_wait_ms": {"p95": invalid}, "jobs": invalid},
                        "overview": invalid,
                        "errors": {"settings": invalid},
                    },
                    1,
                )
                self.assertEqual(len(result["metrics"]), 15)
                self.assertTrue(
                    all(value is None for value in result["metrics"].values())
                )
                for key in ("models", "alerts", "builds", "capacity", "jobs"):
                    self.assertEqual(result[key], [])
                json.dumps(result, allow_nan=False)
