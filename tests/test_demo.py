import unittest
from itertools import pairwise
from time import time

from backend.demo import demo_raw
from backend.metrics import normalize
from backend.tools import tools


class DemoTests(unittest.TestCase):
    def setUp(self):
        self.now = int(time())

    def test_demo_is_session_local_and_explicit(self):
        raw = demo_raw(self.now)
        original = normalize(raw, self.now)
        enabled = normalize(demo_raw(self.now, maintenance=True), self.now)
        self.assertEqual(raw, demo_raw(self.now))
        self.assertTrue(original["version"].endswith("-demo"))
        self.assertFalse(original["maintenance"])
        self.assertTrue(enabled["maintenance"])
        self.assertIn("MAINTENANCE", [alert["code"] for alert in enabled["alerts"]])
        self.assertEqual(original["metrics"], enabled["metrics"])
        self.assertTrue(original["builds"])
        self.assertTrue(original["alerts"])
        services = {row["key"]: row["status"] for row in original["services"]}
        for key in ("live", "overview", "pool", "settings", "runtime"):
            self.assertEqual(services[key], "ok")
        for key in ("goldbach", "health", "reflux", "breaker"):
            self.assertIsNone(raw[key])
            self.assertEqual(services[key], "retired")
        cards = {card["key"] for card in tools(raw) if card["rows"]}
        self.assertTrue(
            {"runtime", "settings", "overview", "pool", "goldbach"} <= cards
        )

    def test_weekly_history_has_peaks_without_counter_resets(self):
        times = range(self.now - 7 * 86400, self.now + 1, 3600)
        history = [normalize(demo_raw(at), at)["metrics"] for at in times]
        self.assertAlmostEqual(history[-1]["tokens"], 380_000_000, delta=2_000_000)
        for metric in (
            "tokens",
            "input",
            "output",
            "exploration",
            "attempts",
            "passed",
            "compile_seconds",
            "verified",
        ):
            values = [row[metric] for row in history]
            self.assertTrue(all(type(v) is int and v >= 0 for v in values), metric)
            self.assertEqual(values, sorted(values), metric)
        hourly = [b["tokens"] - a["tokens"] for a, b in pairwise(history)]
        daily = [sum(hourly[i : i + 24]) for i in range(0, len(hourly), 24)]
        self.assertGreater(min(hourly), 1_000_000)
        self.assertLess(max(hourly), 2_000_000)
        self.assertGreater(max(hourly) - min(hourly), 500_000)
        self.assertGreater(max(daily) - min(daily), 2_000_000)
        for metric in ("busy", "queued", "p95_ms", "online", "active_tasks"):
            self.assertGreater(len({row[metric] for row in history}), 1, metric)

    def test_model_and_pool_totals_reconcile(self):
        for at in range(self.now - 3600, self.now + 1, 59):
            snapshot = normalize(demo_raw(at), at)
            metrics = snapshot["metrics"]
            models = snapshot["models"]
            self.assertTrue(6 <= len(models) <= 8)
            self.assertEqual(sum(row["tokens"] for row in models), metrics["tokens"])
            self.assertEqual(
                sum(row["verified"] for row in models), metrics["verified"]
            )
            breakdown = metrics["input"] + metrics["output"] + metrics["exploration"]
            self.assertEqual(metrics["tokens"], breakdown)
            lanes = snapshot["capacity"]
            self.assertEqual(len(lanes), 7)
            self.assertEqual(sum(row["workers"] for row in lanes), metrics["workers"])
            self.assertEqual(
                sum(row["free"] for row in lanes), metrics["slots"] - metrics["busy"]
            )
            self.assertEqual(sum(row["queued"] for row in lanes), metrics["queued"])
            jobs = {row["state"]: row["count"] for row in snapshot["jobs"]}
            self.assertEqual(jobs["CLAIMED"], metrics["busy"])
            self.assertEqual(jobs["QUEUED"], metrics["queued"])
            self.assertEqual(jobs["DONE"], metrics["passed"])
            self.assertEqual(jobs["DONE"] + jobs["FAILED"], metrics["attempts"])
