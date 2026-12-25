"""Project ProofMesh Host snapshots onto the dashboard's aggregate-only schema."""

import math
import re

_SERVICES = (
    "live",
    "overview",
    "pool",
    "settings",
    "goldbach",
    "health",
    "reflux",
    "breaker",
    "runtime",
)
_ERROR = re.compile(
    r"HTTP [1-5][0-9]{2}|host_maintenance|retired|timeout|too_large|invalid_response"
)
_JOBS = (
    "QUEUED",
    "CLAIMED",
    "DONE",
    "FAILED",
    "FAILED_ENV",
    "FAILED_RESOURCE",
    "FAILED_TRANSPORT",
    "EXPIRED",
)
_TIERS = (
    "L1",
    "L2",
    "AXIOMS",
    "L1_MATHLIB",
    "BUILD_L1",
    "BUILD_L2",
    "CERTIFICATE",
    "lean",
    "mock",  # Legacy web snapshots.
)
_BUILDS = ("READY", "OK", "DONE", "BUILDING", "PENDING", "FAILED", "ERROR")
_ALERTS = (
    "VERIFIER_QUORUM_CONFLICT",
    "MODULE_BUILD_PENDING",
    "WORKER_OUTDATED",
    "PENDING_REPLAN_PROPOSALS",
    "NEEDS_REPLAN",
    "VERIFIER_CAPACITY",
    "VERIFIER_CAPACITY_EXHAUSTED",
    "VERIFIER_BACKLOG",
    "EXPIRING_LEASES",
    "MAINTENANCE",
)
_SEVERITY = {
    "info": "info",
    "warn": "warn",
    "warning": "warn",
    "bad": "bad",
    "error": "bad",
    "critical": "bad",
}
_MODEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9 ._:/+-]{0,95}")
_MODULE = re.compile(r"[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*")
_VERSION = re.compile(
    r"v?[0-9]{1,6}(?:\.[0-9]{1,6}){2}(?:-(?:demo|mock|test|dev|rc\.?[0-9]{1,5}))?"
)
_CREDENTIAL = re.compile(
    r"://|bearer |pmt_|github_pat_|gh[pousr]_|\bsk-", re.IGNORECASE
)


def _obj(value) -> dict:
    return value if isinstance(value, dict) else {}


def _rows(value):
    if isinstance(value, list):
        yield from (row for row in value if isinstance(row, dict))


def _count(value) -> int | None:
    # Host contribution.rs accumulates u128. Never round-trip a counter via float.
    return value if type(value) is int and 0 <= value < 2**128 else None


def _duration(value) -> int | float | None:
    if type(value) is float and math.isfinite(value) and value >= 0:
        return value
    return _count(value)


def _identifier(value, pattern: re.Pattern) -> bool:
    return (
        isinstance(value, str)
        and len(value) <= 256
        and pattern.fullmatch(value) is not None
        and not _CREDENTIAL.search(value)
    )


def _status(key: str, raw: dict, errors: dict) -> str:
    if key in errors:
        error = errors[key]
        return (
            error
            if isinstance(error, str) and _ERROR.fullmatch(error)
            else "unavailable"
        )
    accepted = (
        (dict, list) if key in ("goldbach", "health", "reflux", "breaker") else dict
    )
    return "ok" if isinstance(raw.get(key), accepted) else "unavailable"


def _models(boards: dict) -> list[dict]:
    # Host groups by lowercase model_id. Exploration is already included in each total.
    models = []
    for row in _rows(boards.get("models")):
        name = row.get("model_id")
        if _identifier(name, _MODEL):
            models.append(
                {
                    "name": name,
                    "tokens": _count(row.get("self_reported_tokens")),
                    "sessions": _count(row.get("sessions")),
                    "verified": _count(row.get("verified_leaves")),
                }
            )
    return sorted(
        models,
        key=lambda m: m["tokens"] if m["tokens"] is not None else -1,
        reverse=True,
    )


def _alerts(value) -> list[dict]:
    alerts = []
    for row in _rows(value):
        code = row.get("code")
        severity = row.get("severity")
        if isinstance(code, str) and code:
            alerts.append(
                {
                    "code": code if code in _ALERTS else "UNKNOWN",
                    "severity": _SEVERITY.get(severity, "info")
                    if isinstance(severity, str)
                    else "info",
                }
            )
    return alerts


def _builds(value) -> list[dict]:
    builds = []
    for row in _rows(value):
        module = row.get("module")
        status = row.get("status")
        if _identifier(module, _MODULE):
            builds.append(
                {
                    "module": module,
                    "status": status if status in _BUILDS else "UNKNOWN",
                    "attempts": _count(row.get("attempts")),
                    "waiting": _count(row.get("waiting_jobs")),
                }
            )
    return builds


def _capacity(tiers: dict) -> list[dict]:
    # Lanes share slots. The queue is reported independently, often only pool-wide.
    result = []
    for tier in _TIERS:
        row = tiers.get(tier)
        if not isinstance(row, dict):
            continue
        reported = row.get("reported", True) is True
        result.append(
            {
                "tier": tier,
                "workers": _count(row.get("workers")) if reported else None,
                "free": _count(row.get("free_slots")) if reported else None,
                "queued": _count(row.get("queued"))
                if row.get("queue_reported", True) is True
                else None,
            }
        )
    return result


def normalize(raw: dict, at: int) -> dict:
    raw = _obj(raw)
    errors = _obj(raw.get("errors"))
    statuses = {key: _status(key, raw, errors) for key in _SERVICES}
    data = {key: _obj(raw[key]) for key in _SERVICES if statuses[key] == "ok"}
    live = data.get("live", {})
    overview = data.get("overview", {})
    admin = _obj(overview.get("live"))
    host = data.get("runtime", {})
    runtime = _obj(admin.get("runtime")) | _obj(live.get("runtime"))
    outcomes = _obj(admin.get("outcomes")) | _obj(live.get("outcomes"))
    tokens = _obj(live.get("tokens"))
    online = _obj(admin.get("online")) | _obj(live.get("online"))
    admin_pool = _obj(_obj(admin.get("online")).get("verifiers"))
    pool = data.get("pool", {}) | admin_pool | _obj(online.get("verifiers"))
    jobs = _obj(pool.get("jobs"))
    queued = _count(_obj(pool.get("queued")).get("count"))
    # The web client treats total_workers == 0 as a compatibility response.
    empty = _count(pool.get("total_workers")) == 0
    metrics = {
        "tokens": _count(tokens.get("self_reported_total")),
        "input": _count(tokens.get("self_reported_input")),
        "output": _count(tokens.get("self_reported_output")),
        "exploration": _count(tokens.get("self_reported_exploration")),
        "compile_seconds": _duration(runtime.get("total_compile_seconds")),
        "attempts": _count(runtime.get("verify_runs_total")),
        "passed": _count(runtime.get("verify_runs_passed")),
        "online": _count(online.get("total_nodes")),
        "busy": None if empty else _count(pool.get("busy_slots")),
        "slots": None if empty else _count(pool.get("total_slots")),
        "queued": queued if queued is not None else _count(jobs.get("QUEUED")),
        "p95_ms": _duration(_obj(pool.get("queue_wait_ms")).get("p95")),
        "workers": None if empty else _count(pool.get("online_workers")),
        "active_tasks": _count(outcomes.get("tasks_active")),
        "verified": _count(outcomes.get("verified_leaves")),
    }
    maintenance = _obj(overview.get("maintenance")).get("enabled")
    if not isinstance(maintenance, bool):
        maintenance = live.get("maintenance", host.get("maintenance"))
    if "host_maintenance" in statuses.values():
        maintenance = True
    version = runtime.get("version", host.get("version"))
    return {
        "at": at,
        "metrics": metrics,
        "models": _models(_obj(live.get("leaderboards"))),
        "alerts": _alerts(live.get("alerts", admin.get("alerts"))),
        "version": version if _identifier(version, _VERSION) else None,
        "maintenance": maintenance if isinstance(maintenance, bool) else None,
        "capacity": _capacity(_obj(pool.get("capacity"))),
        "builds": _builds(admin_pool.get("build_details", pool.get("build_details"))),
        "jobs": [
            {"state": key, "count": _count(jobs[key])} for key in _JOBS if key in jobs
        ],
        "services": [
            {"key": key, "status": status} for key, status in statuses.items()
        ],
    }
