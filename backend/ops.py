"""Operational projections for the full ProofMesh v4.4+ admin workbench."""

import math
import re

_CREDENTIAL = re.compile(
    r"://|bearer |pmt_|github_pat_|gh[pousr]_|\bsk-", re.IGNORECASE
)


def _obj(v) -> dict:
    return v if isinstance(v, dict) else {}


def _list(v) -> list:
    return v if isinstance(v, list) else []


def _num(v):
    return v if type(v) in (int, float) else None


def _int(v):
    return v if type(v) is int else None


def _bool(v):
    return v if type(v) is bool else None


def _text(v, limit: int = 240, *, allow_hint: bool = False) -> str | None:
    if not isinstance(v, str):
        return None
    s = v.strip()
    if not s:
        return None
    if not allow_hint and _CREDENTIAL.search(s):
        return None
    return s[:limit]


def _merge_workers(pool_workers: list, admin_workers: list) -> list[dict]:
    by_id: dict[str, dict] = {}
    for raw in admin_workers:
        if not isinstance(raw, dict):
            continue
        wid = _text(raw.get("worker_id"), 128)
        if not wid:
            continue
        quarantined = bool(raw.get("quarantined") or raw.get("status") == "QUARANTINED")
        by_id[wid] = {
            "worker_id": wid,
            "display_name": _text(raw.get("display_name"), 128),
            "member_id": _text(raw.get("member_id"), 64),
            "status": "QUARANTINED"
            if quarantined
            else (_text(raw.get("status"), 32) or "UNKNOWN"),
            "health_status": "QUARANTINED"
            if quarantined
            else _text(raw.get("health_status"), 32),
            "backend": "lean",
            "worker_version": _text(raw.get("worker_version"), 48),
            "active_jobs": _int(raw.get("active_jobs")) or 0,
            "max_concurrency": _int(raw.get("max_concurrency")) or 0,
            "busy_slots": _int(raw.get("active_jobs")) or 0,
            "available_slots": None,
            "jobs_completed": 0,
            "jobs_failed": 0,
            "trusted": False if quarantined else bool(raw.get("trusted")),
            "trusted_dispatch": False
            if quarantined
            else _bool(raw.get("trusted_dispatch")),
            "shared_drafts": bool(raw.get("participant_shared_drafts")),
            "verification_checks": _int(raw.get("verification_checks")),
            "environment_faults": _int(raw.get("environment_faults")),
            "canary_passed": _int(raw.get("canary_passed")),
            "canary_failed": _int(raw.get("canary_failed")),
            "quarantined": quarantined,
            "quarantine_reason": _text(raw.get("quarantine_reason"), 160),
            "cooldown_until": _num(raw.get("cooldown_until")),
            "cooldown_reason": _text(raw.get("cooldown_reason"), 120),
            "probe_pending": bool(raw.get("probe_pending")),
            "last_heartbeat_at": None,
            "environment_id": None,
            "capability": None,
        }

    for raw in pool_workers:
        if not isinstance(raw, dict):
            continue
        wid = _text(raw.get("worker_id"), 128)
        if not wid:
            continue
        prev = by_id.get(wid, {})
        quarantined = bool(
            raw.get("quarantined")
            or raw.get("status") == "QUARANTINED"
            or prev.get("quarantined")
        )
        status = (
            "QUARANTINED"
            if quarantined
            else (
                prev.get("status")
                if prev.get("status") not in (None, "UNKNOWN")
                else (_text(raw.get("status"), 32) or "ONLINE")
            )
        )
        caps = _obj(raw.get("capabilities"))
        by_id[wid] = {
            "worker_id": wid,
            "display_name": _text(raw.get("display_name"), 128)
            or prev.get("display_name"),
            "member_id": _text(raw.get("member_id"), 64) or prev.get("member_id"),
            "status": status,
            "health_status": "QUARANTINED"
            if quarantined
            else (
                prev.get("health_status")
                or _text(raw.get("health_status"), 32)
                or ("HEALTHY" if status == "ONLINE" else status)
            ),
            "backend": _text(raw.get("backend"), 32) or prev.get("backend") or "lean",
            "worker_version": _text(raw.get("worker_version"), 48)
            or prev.get("worker_version"),
            "active_jobs": _int(raw.get("active_jobs"))
            if _int(raw.get("active_jobs")) is not None
            else (prev.get("active_jobs") or 0),
            "max_concurrency": _int(raw.get("max_concurrency"))
            if _int(raw.get("max_concurrency")) is not None
            else (prev.get("max_concurrency") or 0),
            "busy_slots": _int(raw.get("busy_slots"))
            if _int(raw.get("busy_slots")) is not None
            else (prev.get("busy_slots") or 0),
            "available_slots": _int(raw.get("available_slots")),
            "jobs_completed": _int(raw.get("jobs_completed")) or 0,
            "jobs_failed": _int(raw.get("jobs_failed")) or 0,
            "trusted": False
            if quarantined
            else bool(prev.get("trusted") or raw.get("trusted")),
            "trusted_dispatch": False
            if quarantined
            else (
                prev.get("trusted_dispatch")
                if prev.get("trusted_dispatch") is not None
                else _bool(raw.get("trusted_dispatch"))
            ),
            "shared_drafts": bool(
                caps.get("participant_shared_drafts") or prev.get("shared_drafts")
            ),
            "verification_checks": prev.get("verification_checks")
            if prev.get("verification_checks") is not None
            else _int(raw.get("verification_checks")),
            "environment_faults": prev.get("environment_faults")
            if prev.get("environment_faults") is not None
            else _int(raw.get("environment_faults")),
            "canary_passed": prev.get("canary_passed")
            if prev.get("canary_passed") is not None
            else _int(raw.get("canary_passed")),
            "canary_failed": prev.get("canary_failed")
            if prev.get("canary_failed") is not None
            else _int(raw.get("canary_failed")),
            "quarantined": quarantined,
            "quarantine_reason": prev.get("quarantine_reason")
            or _text(raw.get("quarantine_reason"), 160),
            "cooldown_until": prev.get("cooldown_until")
            or _num(raw.get("cooldown_until")),
            "cooldown_reason": prev.get("cooldown_reason")
            or _text(raw.get("cooldown_reason"), 120),
            "probe_pending": bool(
                prev.get("probe_pending") or raw.get("probe_pending")
            ),
            "last_heartbeat_at": _num(raw.get("last_heartbeat_at")),
            "environment_id": _text(raw.get("environment_id"), 64),
            "capability": _text(raw.get("capability"), 64),
        }

    return sorted(
        by_id.values(),
        key=lambda w: (
            0 if w["quarantined"] else (1 if w["status"] == "ONLINE" else 2),
            0 if w["trusted"] else 1,
            (w["display_name"] or w["worker_id"]).lower(),
        ),
    )


def ops_summary(raw: dict) -> dict:
    """Build rich operational overview from the already-fetched Host snapshot."""
    raw = _obj(raw)
    errors = _obj(raw.get("errors"))

    def ok_obj(key: str) -> dict:
        return {} if key in errors else _obj(raw.get(key))

    live = ok_obj("live")
    overview = ok_obj("overview")
    admin_live = _obj(overview.get("live"))
    pool = ok_obj("pool")

    outcomes_raw = _obj(admin_live.get("outcomes")) | _obj(live.get("outcomes"))
    outcomes = {
        "tasks_total": _int(outcomes_raw.get("tasks_total")),
        "tasks_active": _int(outcomes_raw.get("tasks_active")),
        "tasks_merged": _int(outcomes_raw.get("tasks_merged")),
        "tasks_failed": _int(outcomes_raw.get("tasks_failed")),
        "paused_count": _int(outcomes_raw.get("paused_count")),
        "open_nodes": _int(outcomes_raw.get("open_nodes")),
        "leased_nodes": _int(outcomes_raw.get("leased_nodes")),
        "verified_leaves": _int(outcomes_raw.get("verified_leaves")),
        "verified_lines": _int(outcomes_raw.get("verified_lines")),
        "accepted_decompositions": _int(outcomes_raw.get("accepted_decompositions")),
        "assisted_handoffs": _int(outcomes_raw.get("assisted_handoffs")),
        "needs_replan_nodes": _int(outcomes_raw.get("needs_replan_nodes")),
        "pending_replan_proposals": _int(outcomes_raw.get("pending_replan_proposals")),
    }

    online = _obj(live.get("online"))
    role_counts = _obj(_obj(admin_live.get("online")).get("role_counts")) | _obj(
        online.get("role_counts")
    )
    provers = _obj(online.get("provers"))
    roles = {
        "planner": _int(role_counts.get("planner")),
        "prover": _int(role_counts.get("prover")),
        "prover_working": _int(provers.get("working_count")),
        "prover_connected": _int(provers.get("connected_count")),
        "prover_leased": _int(provers.get("active_leased_nodes")),
        "researcher": _int(role_counts.get("researcher")),
        "verifier": _int(role_counts.get("verifier")),
    }

    rt = _obj(admin_live.get("runtime")) | _obj(live.get("runtime"))
    runtime_extra = {
        "uptime_seconds": _num(rt.get("uptime_seconds")),
        "verify_pass_rate_pct": _num(rt.get("verify_pass_rate_pct")),
        "total_active_minutes": _num(rt.get("total_active_minutes")),
    }

    alerts = []
    for row in _list(live.get("alerts") or admin_live.get("alerts")):
        if not isinstance(row, dict):
            continue
        code = _text(row.get("code"), 64)
        if not code:
            continue
        alerts.append(
            {
                "code": code,
                "severity": _text(row.get("severity"), 16) or "info",
                "message": _text(row.get("message"), 240),
            }
        )

    workers = _merge_workers(
        _list(pool.get("workers")), _list(admin_live.get("workers"))
    )

    verifiers_live = _obj(online.get("verifiers"))
    attempt_ms = _obj(
        pool.get("worker_attempt_ms") or verifiers_live.get("worker_attempt_ms")
    )
    peak_rss = _obj(pool.get("peak_rss_mb") or verifiers_live.get("peak_rss_mb"))
    qmetrics = _obj(pool.get("queue_metrics") or verifiers_live.get("queue_metrics"))
    attempt_classes = _obj(pool.get("attempt_classes") or qmetrics.get("by_class"))
    by_worker_raw = _obj(qmetrics.get("by_worker"))
    by_worker = []
    for wid, stats in by_worker_raw.items():
        if isinstance(wid, str) and isinstance(stats, dict):
            clean_stats = {
                k: v for k, v in stats.items() if isinstance(k, str) and type(v) is int
            }
            by_worker.append({"worker_id": wid[:128], "counts": clean_stats})
    pool_perf = {
        "attempt_p50_ms": _num(attempt_ms.get("p50")),
        "attempt_p95_ms": _num(attempt_ms.get("p95")),
        "attempt_samples": _int(attempt_ms.get("samples")),
        "rss_p50_mb": _num(peak_rss.get("p50")),
        "rss_p95_mb": _num(peak_rss.get("p95")),
        "rss_max_mb": _num(peak_rss.get("max")),
        "rss_samples": _int(peak_rss.get("samples")),
        "quorum_conflicts": _int(
            pool.get("quorum_conflicts")
            if pool.get("quorum_conflicts") is not None
            else verifiers_live.get("quorum_conflicts")
        ),
        "attempt_classes": {
            k: v
            for k, v in attempt_classes.items()
            if isinstance(k, str) and type(v) is int
        },
        "by_worker": by_worker,
    }

    recent = _obj(live.get("recent_activity"))
    verifications = []
    for row in _list(recent.get("recent_verifications"))[:15]:
        if not isinstance(row, dict):
            continue
        verifications.append(
            {
                "run_id": _int(row.get("run_id")),
                "task_id": _text(row.get("task_id"), 128),
                "node_id": _text(row.get("node_id"), 128),
                "tier": _text(row.get("tier"), 32),
                "ok": _bool(row.get("ok")),
                "duration_ms": _num(row.get("duration_ms")),
                "lean_error_digest": _text(row.get("lean_error_digest"), 200),
                "verifiable_fact": _text(row.get("verifiable_fact"), 200),
            }
        )

    completions = []
    for row in _list(recent.get("recent_completions"))[:12]:
        if not isinstance(row, dict):
            continue
        completions.append(
            {
                "task_id": _text(row.get("task_id"), 128),
                "node_id": _text(row.get("node_id"), 128),
                "model_id": _text(row.get("model_id"), 96),
                "harness": _text(row.get("harness"), 64),
                "outcome": _text(row.get("outcome"), 32),
                "ended_at": _num(row.get("ended_at")),
            }
        )

    broadcasts = _obj(overview.get("broadcasts"))
    leases = []
    for row in _list(broadcasts.get("leases"))[:30]:
        if not isinstance(row, dict):
            continue
        leases.append(
            {
                "queue": _text(row.get("queue"), 128),
                "holder": _text(row.get("holder"), 128),
                "expires_at": _num(row.get("expires_at")),
            }
        )

    sched = _obj(broadcasts.get("schedule") or live.get("schedule"))
    schedule = (
        {
            "mode": _text(sched.get("mode"), 32),
            "generation": _int(sched.get("generation")),
            "task_id": _text(sched.get("task_id"), 128),
            "starts_at": _num(sched.get("starts_at")),
            "expires_at": _num(sched.get("expires_at")),
            "deadline": _num(sched.get("deadline")),
            "body": _text(sched.get("body"), 240),
        }
        if sched
        else None
    )

    config = _obj(overview.get("config"))
    deployment = []
    for item in _list(config.get("deployment"))[:40]:
        if isinstance(item, list) and len(item) >= 2:
            deployment.append(
                {
                    "label": _text(str(item[0]), 96) or "",
                    "value": _text(str(item[1]), 160) or "—",
                    "source": _text(str(item[2]), 64) if len(item) >= 3 else "",
                }
            )

    tier_raw = _obj(overview.get("tier_reload"))
    tier_reload = (
        {
            "version": _int(tier_raw.get("version")),
            "digest": _text(tier_raw.get("digest"), 64),
            "global_rule_count": _int(tier_raw.get("global_rule_count")),
            "member_rule_count": _int(tier_raw.get("member_rule_count")),
            "supported": _bool(config.get("tier_reload_supported")),
            "status": _text(config.get("tier_reload_status"), 32),
        }
        if tier_raw or config.get("tier_reload_status") is not None
        else None
    )

    return {
        "outcomes": outcomes,
        "roles": roles,
        "runtime": runtime_extra,
        "alerts": alerts,
        "workers": workers,
        "pool_perf": pool_perf,
        "activity": {
            "verifications": verifications,
            "completions": completions,
            "leases": leases,
        },
        "schedule": schedule,
        "deployment": deployment,
        "tier_reload": tier_reload,
    }


def redact_secrets(value, secrets_list: list[str]):
    """Recursively strip any exact Host token or console password before egress."""
    needles = [s for s in secrets_list if s]
    if not needles:
        return value
    if isinstance(value, str):
        for needle in needles:
            if needle in value:
                return "[REDACTED]"
        return value
    if isinstance(value, dict):
        return {k: redact_secrets(v, needles) for k, v in value.items()}
    if isinstance(value, list):
        return [redact_secrets(v, needles) for v in value]
    return value


TASK_FILTERS = ("all", "proposals", "replan", "dispatch", "paused", "ready")


def compact_task(raw: dict) -> dict | None:
    """Project one Host task catalogue row down to lightweight workbench fields."""
    if not isinstance(raw, dict):
        return None
    tid = _text(raw.get("task_id"), 128)
    if not tid:
        return None
    out: dict = {
        "task_id": tid,
        "status": _text(raw.get("status"), 32) or "UNKNOWN",
    }
    for key, lim in (
        ("module_name", 240),
        ("backend", 32),
        ("pause_reason", 240),
        ("owner_planner", 128),
    ):
        val = _text(raw.get(key), lim)
        if val is not None:
            out[key] = val
    for key in (
        "priority",
        "open_nodes",
        "leased_nodes",
        "paused_count",
        "verified_leaves",
        "total_leaves",
        "needs_replan_nodes",
        "pending_replan_proposals",
    ):
        val = _int(raw.get(key))
        if val is not None:
            out[key] = val
    for key in ("dispatch_enabled", "catalogue_paused"):
        val = _bool(raw.get(key))
        if val is not None:
            out[key] = val
    act = _num(raw.get("recent_activity_at"))
    if act is not None:
        out["recent_activity_at"] = act
    raw_tags = raw.get("tags")
    if isinstance(raw_tags, list):
        out["tags"] = [t for t in (_text(x, 64) for x in raw_tags[:24]) if t]
    solv = raw.get("solvability")
    if isinstance(solv, dict) and isinstance(solv.get("ready"), bool):
        out["solvability"] = {"ready": solv["ready"]}
    return out


def compact_tasks(raw_tasks: list) -> list[dict]:
    if not isinstance(raw_tasks, list):
        return []
    out: list[dict] = []
    for row in raw_tasks:
        item = compact_task(row)
        if item is not None:
            out.append(item)
    return out


def _matches_task_filter(t: dict, filter_key: str) -> bool:
    if filter_key == "proposals":
        return (t.get("pending_replan_proposals") or 0) > 0
    if filter_key == "replan":
        return (t.get("needs_replan_nodes") or 0) > 0
    if filter_key == "dispatch":
        return t.get("dispatch_enabled") is True and not t.get("catalogue_paused")
    if filter_key == "paused":
        return bool(t.get("catalogue_paused")) or t.get("dispatch_enabled") is False
    if filter_key == "ready":
        solv = t.get("solvability")
        return isinstance(solv, dict) and solv.get("ready") is True
    return True


def _matches_task_query(t: dict, needle: str) -> bool:
    if not needle:
        return True
    if needle in t["task_id"].lower():
        return True
    for key in ("module_name", "owner_planner"):
        val = t.get(key)
        if isinstance(val, str) and needle in val.lower():
            return True
    tags = t.get("tags")
    if isinstance(tags, list) and any(
        isinstance(tag, str) and needle in tag.lower() for tag in tags
    ):
        return True
    return False


def query_tasks_page(
    tasks: list[dict],
    *,
    filter_key: str = "all",
    q: str = "",
    page: int = 1,
    limit: int | None = None,
    target_id: str = "",
) -> dict:
    """Compute filter counts, apply search/filter/sort, and optionally paginate."""
    counts = {
        key: (
            len(tasks)
            if key == "all"
            else sum(1 for t in tasks if _matches_task_filter(t, key))
        )
        for key in TASK_FILTERS
    }
    needle = q.strip().lower()
    matched = [
        t
        for t in tasks
        if _matches_task_filter(t, filter_key) and _matches_task_query(t, needle)
    ]
    matched.sort(
        key=lambda t: (
            -(t.get("pending_replan_proposals") or 0),
            -(t.get("priority") or 0),
        )
    )
    target = (
        next((t for t in tasks if t["task_id"] == target_id), None)
        if target_id
        else None
    )
    if limit is None:
        res = {
            "tasks": matched,
            "total": len(tasks),
            "filtered": len(matched),
            "counts": counts,
            "remote_page": False,
        }
        if target_id:
            res["target"] = target
        return res

    page_size = max(1, min(100, int(limit)))
    total_pages = max(1, math.ceil(len(matched) / page_size))
    cur_page = max(1, min(int(page), total_pages))
    start = (cur_page - 1) * page_size
    res = {
        "tasks": matched[start : start + page_size],
        "total": len(tasks),
        "filtered": len(matched),
        "page": cur_page,
        "page_size": page_size,
        "total_pages": total_pages,
        "counts": counts,
        "remote_page": True,
    }
    if target_id:
        res["target"] = target
    return res
