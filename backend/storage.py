"""SQLite history for global measurements and local maintenance actions."""

import json
import math
import sqlite3
import threading
from pathlib import Path

_WEEK = 7 * 24 * 60 * 60
_AUDIT_LIMIT = 50
_METRICS = {
    "tokens",
    "input",
    "output",
    "exploration",
    "compile_seconds",
    "attempts",
    "passed",
    "online",
    "busy",
    "slots",
    "queued",
    "p95_ms",
    "workers",
    "active_tasks",
    "verified",
}


def _sample(snapshot: dict) -> tuple[int, str]:
    # A NULL INTEGER PRIMARY KEY would manufacture a timestamp in SQLite.
    if type(snapshot["at"]) is not int:
        raise ValueError("at must be an integer Unix timestamp")
    # JSON text preserves integer counters beyond SQLite's signed 64-bit range.
    metrics = {}
    for key, value in snapshot["metrics"].items():
        if key in _METRICS:
            duration = key in {"compile_seconds", "p95_ms"}
            if duration and type(value) is float and math.isfinite(value):
                metrics[key] = value
            else:
                metrics[key] = value if type(value) is int else None
    return snapshot["at"], json.dumps(metrics, separators=(",", ":"))


class Store:
    """One connection per store, shared by polling and request threads."""

    def __init__(self, path: str):
        if path != ":memory:":
            Path(path).parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(path, timeout=10, check_same_thread=False)
        self._db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE IF NOT EXISTS samples (
                at INTEGER PRIMARY KEY, metrics TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS audit (
                id INTEGER PRIMARY KEY, at INTEGER NOT NULL,
                action TEXT NOT NULL, actor TEXT NOT NULL, result TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS host_probe (
                at INTEGER PRIMARY KEY, data TEXT NOT NULL
            );
        """)

    def close(self) -> None:
        with self._lock:
            self._db.close()

    def _expire(self) -> None:
        # Both streams advance retention, even when maintenance is infrequent.
        (cutoff,) = self._db.execute(
            """SELECT MAX(at) - ? FROM (
                   SELECT MAX(at) AS at FROM samples
                   UNION ALL SELECT MAX(at) FROM audit
                   UNION ALL SELECT MAX(at) FROM host_probe
               )""",
            (_WEEK,),
        ).fetchone()
        self._db.execute("DELETE FROM samples WHERE at < ?", (cutoff,))
        self._db.execute("DELETE FROM audit WHERE at < ?", (cutoff,))
        self._db.execute("DELETE FROM host_probe WHERE at < ?", (cutoff,))

    def record(self, snapshot: dict) -> None:
        self.record_many([snapshot])

    def record_many(self, snapshots: list[dict]) -> None:
        # Only the latest value within a second can win a bucket. This bounds
        # storage to one row per second even when clients poll concurrently.
        with self._lock, self._db:
            self._db.executemany(
                """INSERT INTO samples(at, metrics) VALUES (?, ?)
                   ON CONFLICT(at) DO UPDATE SET metrics = excluded.metrics""",
                map(_sample, snapshots),
            )
            self._expire()

    def series(self, start: int, end: int, step: int) -> list[dict]:
        """Last observed sample per bucket anchored at start, both ends inclusive."""
        if type(step) is not int or step < 1:
            raise ValueError("step must be a positive number of seconds")
        with self._lock:
            rows = self._db.execute(
                """SELECT at, metrics FROM samples WHERE at IN (
                       SELECT MAX(at) FROM samples WHERE at BETWEEN ? AND ?
                       GROUP BY (at - ?) / ?
                   ) ORDER BY at""",
                (start, end, start, step),
            ).fetchall()
        return [{"at": at, **json.loads(data)} for at, data in rows]

    def audit(self, action: str, actor: str, result: str, at: int) -> None:
        with self._lock, self._db:
            self._db.execute(
                "INSERT INTO audit(action, actor, result, at) VALUES (?, ?, ?, ?)",
                (action, actor, result, at),
            )
            self._expire()
            self._db.execute(
                """DELETE FROM audit WHERE id NOT IN (
                       SELECT id FROM audit ORDER BY at DESC, id DESC LIMIT ?
                   )""",
                (_AUDIT_LIMIT,),
            )

    def recent(self) -> list[dict]:
        with self._lock:
            rows = self._db.execute(
                "SELECT action, actor, result, at FROM audit ORDER BY at DESC, id DESC LIMIT ?",
                (_AUDIT_LIMIT,),
            ).fetchall()
        return [
            {"action": action, "actor": actor, "result": result, "at": at}
            for action, actor, result, at in rows
        ]

    def record_host_probe(self, row: dict) -> None:
        at = row.get("at")
        if type(at) is not int:
            raise ValueError("host_probe at must be an integer Unix timestamp")
        payload = {k: v for k, v in row.items() if k != "at"}
        encoded = json.dumps(payload, separators=(",", ":"))
        with self._lock, self._db:
            self._db.execute(
                """INSERT INTO host_probe(at, data) VALUES (?, ?)
                   ON CONFLICT(at) DO UPDATE SET data = excluded.data""",
                (at, encoded),
            )
            self._expire()

    def host_probe_series(self, start: int, end: int, step: int) -> list[dict]:
        if type(step) is not int or step < 1:
            raise ValueError("step must be a positive number of seconds")
        with self._lock:
            rows = self._db.execute(
                """SELECT at, data FROM host_probe WHERE at IN (
                       SELECT MAX(at) FROM host_probe WHERE at BETWEEN ? AND ?
                       GROUP BY (at - ?) / ?
                   ) ORDER BY at""",
                (start, end, start, step),
            ).fetchall()
        return [{"at": at, **json.loads(data)} for at, data in rows]
