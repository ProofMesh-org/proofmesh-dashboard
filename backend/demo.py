"""Synthetic, aggregate-only Host data for the local demo."""

from itertools import accumulate
from math import sin, tau
from time import time

_VERSION = "4.2.1-demo"
_WEEK_MINUTES = 7 * 24 * 60
_RETIRED = ("goldbach", "health", "reflux", "breaker")
# Per thousand tokens, average tokens per session and per verified leaf.
_MODELS = (
    ("gpt-5.4", 279, 46_200, 134_000),
    ("claude-opus-4-6", 226, 54_700, 128_000),
    ("gemini-3.1-pro", 156, 48_600, 173_000),
    ("deepseek-v3.2", 125, 39_300, 165_000),
    ("qwen3-coder", 94, 42_400, 194_000),
    ("kimi-k2.5", 73, 43_900, 172_000),
    ("glm-5", 47, 41_800, 183_000),
)


def _rate(minute: int) -> int:
    # A weekly cycle with daily peaks, work sessions and short bursts.
    phase = tau * minute / _WEEK_MINUTES
    return round(
        417
        + 30 * sin(phase)
        + 56 * sin(7 * phase - 2)
        + 28 * sin(42 * phase)
        + 48 * sin(288 * phase)
        + 39 * sin(917 * phase)
        + 23 * sin(2131 * phase)
    )


# Integrating positive per-second rates keeps counters monotone even at the
# weekly boundary. The prefix table also allows out-of-order history requests.
_PREFIX = tuple(accumulate((60 * _rate(m) for m in range(_WEEK_MINUTES)), initial=0))


def _integral(at: int) -> int:
    minutes, seconds = divmod(at, 60)
    weeks, m = divmod(minutes, _WEEK_MINUTES)
    return weeks * _PREFIX[-1] + _PREFIX[m] + seconds * _rate(m)


# The isolated demo starts a new synthetic week of history on each launch.
_OFFSET = 380_000_000 - _integral(int(time()))


def _models(total: int) -> list[dict]:
    blocks, remaining = divmod(total, 1000)
    rows = []
    for name, share, per_session, per_leaf in _MODELS:
        extra = min(share, remaining)
        remaining -= extra
        tokens = blocks * share + extra
        rows.append(
            {
                "model_id": name,
                "self_reported_tokens": tokens,
                "sessions": tokens // per_session,
                "verified_leaves": tokens // per_leaf,
            }
        )
    return rows


def _verifiers(at: int, attempts: int, passed: int) -> dict:
    minute = at / 60
    load = (_rate((at // 60) % _WEEK_MINUTES) - 417) / 600
    lanes = {
        "L1": 5 + round(sin(minute / 103)),
        "L2": 3,
        "AXIOMS": 1,
        "L1_MATHLIB": 2,
        "BUILD_L1": 1,
        "BUILD_L2": 1,
        "CERTIFICATE": 1,
    }
    # Each simulated worker runs two slots in exactly one lane. A saturated
    # lane can queue jobs even when a different lane has free slots.
    capacity = {}
    for index, (tier, workers) in enumerate(lanes.items()):
        slots = 2 * workers
        utilization = 0.70 + load + 0.51 * sin(minute / (4 + index) + index)
        demand = max(0, round(slots * utilization))
        capacity[tier] = {
            "workers": workers,
            "free_slots": max(0, slots - demand),
            "queued": max(0, demand - slots),
            "reported": True,
            "queue_reported": True,
        }
    workers = sum(lanes.values())
    busy = 2 * workers - sum(row["free_slots"] for row in capacity.values())
    queued = sum(row["queued"] for row in capacity.values())
    return {
        "verifier_mode": "remote",
        "backend": "lean",
        "online_workers": workers,
        "total_workers": 16,
        "busy_slots": busy,
        "total_slots": 2 * workers,
        "capacity": capacity,
        "queued": {"count": queued},
        "queue_wait_ms": {"p95": 2100 + 1670 * queued + round(810 * sin(minute / 3))},
        "jobs": {
            "QUEUED": queued,
            "CLAIMED": busy,
            "DONE": passed,
            "FAILED": attempts - passed,
            "FAILED_ENV": 0,
            "FAILED_RESOURCE": 0,
            "FAILED_TRANSPORT": 0,
            "EXPIRED": 0,
        },
    }


def demo_raw(at: int, maintenance: bool = False) -> dict:
    """Generate a repeatable snapshot within a demo session, without I/O."""
    total = max(0, _OFFSET + _integral(at))
    models = _models(total)
    exploration = total // 13
    output = (total - exploration) * 23 // 100
    # Longer proofs arrive later and take more compile time than quick checks.
    quick = total // 6600
    slow = max(0, _OFFSET + _integral(at - 15 * 60)) // 9600
    attempts = quick + slow
    passed = quick * 952 // 1000 + slow * 912 // 1000
    verifiers = _verifiers(at, attempts, passed)
    queued = verifiers["queued"]["count"]
    builds = [
        {
            "module": "ProofMesh.Shared",
            "status": "READY",
            "attempts": 1,
            "waiting_jobs": 0,
        },
        {
            "module": "Mathlib.Data.Nat.Prime.Basic",
            "status": "READY",
            "attempts": 2,
            "waiting_jobs": 0,
        },
        {
            "module": "ProofMesh.Demo.Lemmas",
            "status": "BUILDING" if queued else "READY",
            "attempts": 1,
            "waiting_jobs": min(queued, 2),
        },
    ]
    roles = {
        "planner": 3,
        "researcher": 5 + round(2 * sin(at / 3900)),
        "prover": 29 + round(6 * sin(at / 7800) + 4 * sin(at / 410)),
        "verifier": verifiers["online_workers"],
    }
    online = {
        "total_nodes": sum(roles.values()),
        "role_counts": roles,
        "verifiers": verifiers,
    }
    pending = round(1 + sin(at / 2400))
    alerts = [{"code": "NEEDS_REPLAN", "severity": "warn"}]
    if pending:
        alerts.append({"code": "PENDING_REPLAN_PROPOSALS", "severity": "warn"})
    if queued:
        alerts.append({"code": "MODULE_BUILD_PENDING", "severity": "info"})
    if at % 1800 < 180:
        alerts.append({"code": "EXPIRING_LEASES", "severity": "info"})
    if maintenance:
        alerts.append({"code": "MAINTENANCE", "severity": "warn"})
    summary = {
        "runtime": {
            "server_time": at,
            "version": _VERSION,
            "total_compile_seconds": quick * 40 + slow * 220,
            "verify_runs_total": attempts,
            "verify_runs_passed": passed,
        },
        "outcomes": {
            "tasks_active": 18 + round(3 * sin(at / 7100)),
            "verified_leaves": sum(row["verified_leaves"] for row in models),
            "needs_replan_nodes": 2,
            "pending_replan_proposals": pending,
        },
        "alerts": alerts,
    }
    return {
        "live": {
            **summary,
            "maintenance": maintenance,
            "online": online,
            "tokens": {
                "self_reported_total": total,
                "self_reported_input": total - exploration - output,
                "self_reported_output": output,
                "self_reported_exploration": exploration,
            },
            "leaderboards": {"models": models},
        },
        "overview": {
            "maintenance": {"enabled": maintenance},
            "config": {
                "metacognition": True,
                "persistent": True,
                "reload_supported": False,
            },
            "github": None,
            "live": {
                **summary,
                "online": {
                    **online,
                    "verifiers": {**verifiers, "build_details": builds},
                },
            },
        },
        "pool": {**verifiers, "workers": []},
        "settings": {
            "planner_can_create_tasks": {
                "value": True,
                "startup": True,
                "overridden": False,
                "version": 1,
            },
        },
        "runtime": {
            "version": _VERSION,
            "commit": None,
            "verifier_mode": "remote",
            "public_dashboard": False,
            "github_login": False,
            "auth_required": True,
            "capabilities": ["admin-control", "live", "runtime", "verifiers"],
        },
        **dict.fromkeys(_RETIRED),
        "errors": dict.fromkeys(_RETIRED, "retired"),
    }
