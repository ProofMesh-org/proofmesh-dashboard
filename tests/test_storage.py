import sqlite3
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path

from backend.storage import Store

WEEK = 7 * 86400


def sample(at: int, tokens: int | None) -> dict:
    return {"at": at, "metrics": {"tokens": tokens}}


class StorageTests(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(tempfile.TemporaryDirectory())
        self.path = str(Path(directory) / "state" / "data.db")
        self.store = self.enterContext(closing(Store(self.path)))

    def test_restart_preserves_precision_and_only_global_metrics(self):
        metrics = {
            "tokens": 2**110 + 1,
            "input": 0,
            "output": None,
            "compile_seconds": 0.125,
            "p95_ms": 0.75,
        }
        self.store.record(
            {
                "at": 91,
                "metrics": {**metrics, "extra": "forbidden"},
                "models": [{"name": "forbidden"}],
            }
        )
        self.store.audit("enable", "local", "ok", 92)
        self.store.close()
        with closing(Store(self.path)) as reopened:
            self.assertEqual(reopened.series(0, 100, 1), [{"at": 91, **metrics}])
            self.assertEqual(
                reopened.recent(),
                [{"action": "enable", "actor": "local", "result": "ok", "at": 92}],
            )
        with closing(sqlite3.connect(self.path)) as db:
            self.assertNotIn("forbidden", "\n".join(db.iterdump()))

    def test_buckets_use_last_actual_sample_within_closed_interval(self):
        self.store.record_many(
            [
                sample(12, 1),
                sample(4, 2),
                sample(2, 3),
                sample(13, 4),
                sample(13, None),
                sample(43, 0),
                sample(44, 6),
            ]
        )
        self.assertEqual(
            self.store.series(3, 43, 10),
            [
                {"at": 12, "tokens": 1},
                {"at": 13, "tokens": None},
                {"at": 43, "tokens": 0},
            ],
        )
        self.assertEqual(self.store.series(4, 4, 10), [{"at": 4, "tokens": 2}])
        self.assertEqual(self.store.series(14, 42, 1), [])
        self.assertEqual(self.store.series(44, 43, 1), [])
        for step in (0, -1):
            with self.assertRaises(ValueError):
                self.store.series(3, 43, step)

    def test_late_writes_cannot_revive_expired_rows_after_restart(self):
        self.store.record_many([sample(2, 2), sample(WEEK + 2, 3), sample(1, 1)])
        self.store.audit("enable", "local", "ok", WEEK + 2)
        self.store.close()
        with closing(Store(self.path)) as reopened:
            reopened.record(sample(0, 0))
            reopened.audit("disable", "local", "ok", 1)
            self.assertEqual(
                reopened.series(0, WEEK + 2, 1),
                [
                    {"at": 2, "tokens": 2},
                    {"at": WEEK + 2, "tokens": 3},
                ],
            )
            self.assertEqual([r["at"] for r in reopened.recent()], [WEEK + 2])

    def test_audit_keeps_only_latest_fifty_with_deterministic_ties(self):
        for i in range(55):
            self.store.audit("enable", "local", str(i), 20)
        self.store.audit("disable", "local", "late", 19)
        self.assertEqual(
            [r["result"] for r in self.store.recent()],
            [str(i) for i in range(54, 4, -1)],
        )
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM audit").fetchone(), (50,))

    def test_writes_expire_inactive_streams(self):
        self.store.audit("enable", "local", "ok", 1)
        self.store.record(sample(WEEK + 2, 1))
        self.assertEqual(self.store.recent(), [])
        self.store.audit("disable", "local", "ok", 2 * WEEK + 3)
        self.assertEqual(self.store.series(0, 2 * WEEK, 1), [])

    def test_missing_timestamp_never_creates_an_observation(self):
        with self.assertRaises(ValueError):
            self.store.record({"at": None, "metrics": {"tokens": 12}})
        self.store.record_many([])
        self.assertEqual(self.store.series(0, 100, 1), [])

    def test_malformed_batch_rolls_back_all_samples(self):
        with closing(Store(":memory:")) as store:
            store.record(sample(1, 1))
            with self.assertRaises(KeyError):
                store.record_many([sample(1, 2), sample(2, 3), {"at": 3}])
            self.assertEqual(store.series(0, 3, 1), [{"at": 1, "tokens": 1}])

    def test_concurrent_connections_and_threads_share_committed_data(self):
        with closing(Store(self.path)) as second:

            def write(i):
                target = self.store if i % 2 else second
                target.record(sample(i, i))
                target.audit("enable", "local", "ok", i)
                return target.series(i, i, 1)

            with ThreadPoolExecutor(max_workers=6) as pool:
                rows = list(pool.map(write, range(80)))
            expected = [{"at": i, "tokens": i} for i in range(80)]
            self.assertEqual(rows, [[item] for item in expected])
            self.assertEqual(self.store.series(0, 80, 1), expected)
            self.assertEqual(
                [r["at"] for r in second.recent()], list(range(79, 29, -1))
            )
