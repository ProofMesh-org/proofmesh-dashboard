#!/usr/bin/env python3
# @author 署名：406464 — 大肥鱼 @ DeepSeek Harness
"""ProofMesh 独立管理面板（只读、单文件 Python 标准库、崩了不影响 Host）。

- 只做 GET：公开接口（/api/runtime、/api/cluster/live?public=1）。
- 可选管理员只读视图：有令牌时再 GET /api/admin/overview、/api/verifiers、
  /api/goldbach/sync-health 等（见 build_summary；只读，绝不调用写接口）。
- 出站请求走本机 curl（Windows 上 Python urllib 的 TLS 握手会超时）。
- 令牌只从环境变量 / 文件读，不进命令行 argv、不落盘、不回显。
- 本进程独立监听 127.0.0.1:<port>，失败只影响自己；不写生产库/文件。

用法：
  python pm_admin_panel.py                 # 只读公开快照
  set PM_ADMIN_TOKEN=... & python pm_admin_panel.py   # 另带管理员只读视图
  python pm_admin_panel.py --token-file token.txt --port 8790
"""
from __future__ import annotations

import argparse
import json
import os
import subprocess
import sys
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

DEFAULT_BASE = "https://proofmesh.goldbach.tech"
VERSION = "1.2.0"


# --------------------------------------------------------------------------- #
# 取数（curl；token 走 stdin --config，不进 argv）
# --------------------------------------------------------------------------- #
def curl_get(url: str, token: str | None = None, timeout: int = 15):
    """GET url，返回 (http_code, text)。只用 GET；不带任何写方法。"""
    cmd = ["curl", "-sS", "--compressed", "-m", str(timeout), "-w", "\n%{http_code}", url]
    stdin_data = None
    if token:
        safe = (token.replace("\\", "\\\\").replace('"', '\\"')
                .replace("\r", "").replace("\n", ""))
        # curl --config - 从 stdin 读配置；避免令牌进 argv/进程列表
        cmd += ["--config", "-"]
        stdin_data = ('header = "Authorization: Bearer %s"\n' % safe).encode("utf-8")
    try:
        p = subprocess.run(cmd, input=stdin_data, capture_output=True, timeout=timeout + 6)
    except Exception as exc:  # noqa: BLE001
        return 0, ("curl failed: %r" % (exc,))
    raw = p.stdout or b""
    text = raw.decode("utf-8", errors="replace")
    code = 0
    if "\n" in text:
        text, _, tail = text.rpartition("\n")
        try:
            code = int(tail.strip())
        except ValueError:
            code = 0
    if code == 0:
        err = (p.stderr or b"").decode("utf-8", errors="replace").strip()
        return 0, (err or text or "curl: empty response")
    return code, text


def as_list(v, limit: int | None = None) -> list:
    if not isinstance(v, list):
        return []
    return v[:limit] if limit else v


def get_json(url: str, token: str | None = None, timeout: int = 15):
    code, text = curl_get(url, token, timeout)
    if code != 200:
        return code, None, (text[:300] if text else "")
    try:
        return 200, json.loads(text), ""
    except Exception as exc:  # noqa: BLE001
        return code, None, ("invalid json: %r" % (exc,))


# --------------------------------------------------------------------------- #
# 数据整形
# --------------------------------------------------------------------------- #
def _shrink(value, limit: int = 200_000):
    """限制单个 JSON 载荷体积，避免超大响应把页面/内存拖垮。"""
    try:
        s = json.dumps(value, ensure_ascii=False)
    except Exception:  # noqa: BLE001
        return {"_truncated": True, "reason": "not json serializable"}
    if len(s) <= limit:
        return value
    return {"_truncated": True, "original_chars": len(s), "preview": s[:limit]}


def build_summary(base: str, token: str | None) -> dict:
    base = base.rstrip("/")
    snap: dict = {
        "ok": False,
        "fetched_at": time.time(),
        "base": base,
        "admin_enabled": bool(token),
        "errors": {},
    }

    # --- 公开接口并行取（runtime + 集群快照） ---
    with ThreadPoolExecutor(max_workers=2) as ex:
        f_rt = ex.submit(get_json, base + "/api/runtime")
        f_live = ex.submit(get_json, base + "/api/cluster/live?public=1")
        code, rt, err = f_rt.result()
        code_l, live, err_l = f_live.result()

    if code == 200 and isinstance(rt, dict):
        snap["runtime"] = {
            k: rt.get(k)
            for k in ("version", "commit", "deployed_at", "verifier_mode", "auth_required",
                      "api_mode", "backend", "database_backend", "public_dashboard")
        }
    else:
        snap["errors"]["runtime"] = f"HTTP {code}: {err}"

    # --- 公开集群快照 ---
    if code_l != 200 or not isinstance(live, dict):
        snap["errors"]["live"] = f"HTTP {code_l}: {err_l}"
        snap["ok"] = False
        return snap

    rt_live = live.get("runtime") or {}
    online = live.get("online") or {}
    ver = online.get("verifiers") or {}
    outcomes = live.get("outcomes") or {}
    tasks = as_list(live.get("tasks_summary"))

    # 任务分布（由 public tasks_summary 聚合，不含明细）
    status_counts: Counter = Counter()
    task_ready = 0
    task_paused = 0
    dispatch_off = 0
    ready_open_nodes = 0
    prefix_counts: Counter = Counter()
    for t in tasks:
        if not isinstance(t, dict):
            continue
        status_counts[str(t.get("status", "?"))] += 1
        if t.get("catalogue_paused"):
            task_paused += 1
        if not t.get("dispatch_enabled"):
            dispatch_off += 1
        solv = t.get("solvability") or {}
        if solv.get("ready"):
            task_ready += 1
            try:
                ready_open_nodes += int(solv.get("ready_open_nodes") or 0)
            except (TypeError, ValueError):
                pass
        tid = str(t.get("task_id") or "")
        parts = tid.split("-")
        prefix = "-".join(parts[:2]) if len(parts) > 1 else tid
        prefix_counts[prefix] += 1

    cap = ver.get("capacity") or {}
    lanes = []
    for lane, c in cap.items():
        if not isinstance(c, dict):
            continue
        lanes.append({
            "lane": lane,
            "workers": c.get("workers"),
            "free_slots": c.get("free_slots"),
            "queued": c.get("queued"),
            "reported": bool(c.get("reported")),
        })
    lanes.sort(key=lambda x: (0 if x["lane"] == "L1" else 1, x["lane"]))

    recent = live.get("recent_activity") or {}
    lbs = live.get("leaderboards") or {}
    lb_lens = {k: len(v) for k, v in lbs.items() if isinstance(v, list)}

    snap["live"] = {
        "runtime": {
            "version": rt_live.get("version"),
            "server_time": rt_live.get("server_time"),
            "host_started_at": rt_live.get("host_started_at"),
            "uptime_seconds": rt_live.get("uptime_seconds"),
            "verify_runs_total": rt_live.get("verify_runs_total"),
            "verify_runs_passed": rt_live.get("verify_runs_passed"),
            "verify_pass_rate_pct": rt_live.get("verify_pass_rate_pct"),
            "total_active_minutes": rt_live.get("total_active_minutes"),
            "total_compile_seconds": rt_live.get("total_compile_seconds"),
        },
        "online": {
            "total_nodes": online.get("total_nodes"),
            "role_counts": online.get("role_counts"),
            "window_seconds": online.get("window_seconds"),
        },
        "outcomes": outcomes,
        "alerts": as_list(live.get("alerts")),
        "verifiers": {
            "mode": ver.get("verifier_mode"),
            "backend": ver.get("backend"),
            "online_workers": ver.get("online_workers"),
            "total_workers": ver.get("total_workers"),
            "busy_slots": ver.get("busy_slots"),
            "total_slots": ver.get("total_slots"),
            "queued": ver.get("queued"),
            "capacity_alerts": as_list(ver.get("capacity_alerts")),
            "capacity": lanes,
            "jobs": ver.get("jobs") or {},
            "queue_metrics": ver.get("queue_metrics") or {},
            "queue_wait_ms": ver.get("queue_wait_ms") or {},
            "quorum_conflicts": ver.get("quorum_conflicts"),
        },
        "tasks": {
            "total": len(tasks),
            "status_counts": dict(status_counts),
            "ready_tasks": task_ready,
            "ready_open_nodes": ready_open_nodes,
            "catalogue_paused": task_paused,
            "dispatch_disabled": dispatch_off,
            "prefix_top": prefix_counts.most_common(10),
        },
        "recent": {
            "verifications": as_list(recent.get("recent_verifications"), 12),
            "completions": as_list(recent.get("recent_completions"), 12),
            "notes_count": recent.get("recent_notes_count"),
        },
        "leaderboard_sizes": lb_lens,
        "maintenance": bool(live.get("maintenance")),
        "schedule_mode": (live.get("schedule") or {}).get("mode"),
    }

    # --- 可选：管理员只读视图（只做 GET） ---
    admin = {"available": False, "errors": {}}
    if token:
        code, ov, err = get_json(base + "/api/admin/overview", token)
        if code == 200 and isinstance(ov, dict):
            live_a = ov.get("live") if isinstance(ov.get("live"), dict) else {}
            workers_raw = as_list(live_a.get("workers"))
            worker_keys = (
                "worker_id", "member_id", "status", "worker_version", "backend",
                "trusted", "trusted_dispatch", "participant_shared_drafts",
                "active_jobs", "max_concurrency", "verification_checks",
                "environment_faults", "canary_passed", "canary_failed",
                "quarantined", "quarantine_reason", "health_status",
                "last_selfcheck", "selfcheck_due_at", "cooldown_reason",
                "cooldown_until", "cooldown_note", "capability_health",
                "probe_pending", "jobs_completed", "jobs_failed", "last_heartbeat_at",
            )
            slim_workers = []
            for w in workers_raw:
                if isinstance(w, dict):
                    slim_workers.append({k: w.get(k) for k in worker_keys if k in w})
            cfg = ov.get("config") if isinstance(ov.get("config"), dict) else {}
            dep_raw = cfg.get("deployment")
            dep = dep_raw if isinstance(dep_raw, list) else []
            admin = {
                "available": True,
                "config": {
                    "reload_supported": cfg.get("reload_supported"),
                    "reload_status": cfg.get("reload_status"),
                    "controls": cfg.get("controls"),
                    "deployment_rows": len(dep),
                    "metacognition": cfg.get("metacognition"),
                },
                "deployment": dep,
                "live": {
                    "runtime": live_a.get("runtime"),
                    "outcomes": live_a.get("outcomes"),
                    "alerts": live_a.get("alerts"),
                    "online": live_a.get("online"),
                },
                "workers": slim_workers,
                "maintenance": ov.get("maintenance"),
                "broadcasts": ov.get("broadcasts"),
                "github": ov.get("github"),
                "gateway": ov.get("gateway"),
                "errors": {},
            }
        else:
            admin["errors"]["overview"] = f"HTTP {code}: {err}"

        # 更多只读端点（都只做 GET；失败记入 errors，不影响已拿到的数据）
        extra = (
            ("pool", "/api/verifiers"),
            ("health_events", "/api/admin/verifiers/health-events"),
            ("goldbach_plan", "/api/admin/goldbach"),
            ("goldbach_catalogue", "/api/admin/goldbach/catalogue"),
            ("sync_health", "/api/goldbach/sync-health"),
            ("reflux_congestion", "/api/goldbach/reflux-congestion"),
            ("admin_settings", "/api/admin/settings"),
        )
        results = {}
        with ThreadPoolExecutor(max_workers=4) as ex:
            futs = {ex.submit(get_json, base + path, token, 10): (name, path) for name, path in extra}
            for fut in as_completed(futs):
                name, _path = futs[fut]
                try:
                    results[name] = fut.result()
                except Exception as exc:  # noqa: BLE001
                    results[name] = (0, None, repr(exc))
        for name, path in extra:
            code, val, err = results.get(name, (0, None, "no result"))
            if code == 200 and val is not None:
                if name == "goldbach_catalogue" and isinstance(val, list):
                    admin["goldbach_catalogue_total"] = len(val)
                    val = val[:60]
                admin[name] = _shrink(val)
            else:
                admin["errors"][name] = f"HTTP {code}: {err}"

    snap["admin"] = admin
    snap["ok"] = "live" not in snap["errors"]
    return snap


# --------------------------------------------------------------------------- #
# 缓存 + 单飞刷新
# --------------------------------------------------------------------------- #
class Store:
    def __init__(self, base: str, token: str | None, interval: float):
        self.base = base
        self.token = token
        self.interval = max(5.0, float(interval))
        self._lock = threading.Lock()
        self._data: dict | None = None
        self._at = 0.0
        self._refreshing = False

    def get(self, force: bool = False) -> dict:
        now = time.time()
        if not force and self._data is not None and (now - self._at) < self.interval:
            return self._data
        with self._lock:
            now = time.time()
            if not force and self._data is not None and (now - self._at) < self.interval:
                return self._data
            try:
                data = build_summary(self.base, self.token)
            except Exception as exc:  # noqa: BLE001
                # 保命：任何异常都不抛出，保留上次成功数据并标注 stale
                if self._data is not None:
                    stale = dict(self._data)
                    stale["ok"] = False
                    stale["stale"] = True
                    stale["last_error"] = repr(exc)
                    return stale
                return {"ok": False, "error": repr(exc), "fetched_at": time.time()}
            self._data = data
            self._at = time.time()
            return data


# --------------------------------------------------------------------------- #
# 前端（单页，内联 CSS/JS）
# --------------------------------------------------------------------------- #
_UI_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "ui.html")
_UI_CACHE = {"mtime": None, "text": ""}


def page_html() -> str:
    """读取同目录 ui.html（改 html 不用重启进程；读不到时给最小降级页）。"""
    try:
        st = os.stat(_UI_PATH)
        if _UI_CACHE["mtime"] != st.st_mtime:
            with open(_UI_PATH, "r", encoding="utf-8") as f:
                _UI_CACHE["text"] = f.read()
            _UI_CACHE["mtime"] = st.st_mtime
        return _UI_CACHE["text"]
    except OSError:
        return ("<!doctype html><meta charset='utf-8'><body style='font:14px sans-serif;padding:30px'>"
                "<h2>ProofMesh 管理面板</h2><p>找不到 ui.html —— 请把它和 pm_admin_panel.py 放在同一目录。</p></body>")


# --------------------------------------------------------------------------- #
# HTTP 服务
# --------------------------------------------------------------------------- #
class Handler(BaseHTTPRequestHandler):
    store: Store = None  # type: ignore[assignment]

    def log_message(self, fmt, *args):  # 静默访问日志（避免刷屏）
        return

    def _send(self, code: int, body: bytes, ctype: str):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self):  # noqa: N802
        path = urlparse(self.path).path
        if path in ("/", "/index.html"):
            self._send(200, page_html().encode("utf-8"), "text/html; charset=utf-8")
            return
        if path == "/api/status":
            data = self.store.get()
            self._send(200, json.dumps(data, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")
            return
        if path == "/healthz":
            self._send(200, b'{"ok":true}', "application/json; charset=utf-8")
            return
        self._send(404, b'{"error":"not_found"}', "application/json; charset=utf-8")

    def _reject(self):
        self._send(405, b'{"error":"read_only"}', "application/json; charset=utf-8")

    do_POST = _reject
    do_PUT = _reject
    do_PATCH = _reject
    do_DELETE = _reject


def load_token(args) -> str | None:
    for key in ("PM_ADMIN_TOKEN", "PROOFMESH_ADMIN_TOKEN"):
        v = os.environ.get(key)
        if v and v.strip():
            return v.strip()
    for p in (args.token_file or []):
        try:
            with open(p, "r", encoding="utf-8") as f:
                v = f.read().strip()
            if v:
                if v.lower().startswith("bearer "):
                    v = v[7:].strip()
                return v
        except OSError:
            continue
    return None


def main(argv=None):
    ap = argparse.ArgumentParser(description="ProofMesh independent read-only admin panel")
    ap.add_argument("--base", default=DEFAULT_BASE, help="ProofMesh base URL")
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8790)
    ap.add_argument("--interval", type=float, default=20.0, help="cache seconds (min 5)")
    ap.add_argument("--token", default=None, help="(不建议) 管理员令牌；优先用环境变量/文件")
    ap.add_argument("--token-file", action="append", default=[], help="读令牌的文件（可多次）")
    ap.add_argument("--once", action="store_true", help="只取一次数据并打印摘要后退出")
    args = ap.parse_args(argv)

    token = args.token or load_token(args)
    if token and len(token) < 8:
        token = None

    if args.once:
        s = build_summary(args.base, token)
        slim = {
            "ok": s.get("ok"),
            "errors": s.get("errors"),
            "runtime": s.get("runtime"),
            "outcomes": (s.get("live") or {}).get("outcomes"),
            "online": (s.get("live") or {}).get("online"),
            "admin_available": bool((s.get("admin") or {}).get("available")),
            "admin_errors": (s.get("admin") or {}).get("errors"),
        }
        print(json.dumps(slim, ensure_ascii=False, indent=2))
        return 0 if s.get("ok") else 2

    Store_ = Store(args.base, token, args.interval)
    Handler.store = Store_

    class PanelHTTPServer(ThreadingHTTPServer):
        daemon_threads = True
        allow_reuse_address = True

    httpd = PanelHTTPServer((args.host, args.port), Handler)
    print("ProofMesh admin panel: http://%s:%d/  (token=%s)" % (
        args.host, args.port, "ON(只读)" if token else "off(仅公开快照)"), flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
