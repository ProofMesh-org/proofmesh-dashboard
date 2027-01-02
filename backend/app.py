"""Single-process ASGI application and operations boundary."""

import asyncio
import logging
import os
import secrets
import time
from collections import deque
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from typing import Any, Literal
from urllib.parse import unquote, urlsplit

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from .demo import demo_raw
from .host_probe import (
    PROBE_WINDOWS,
    HostProbeSampler,
    compact_probe_row,
    demo_host_probe_series,
    demo_host_probe_snapshot,
    summarize_billing,
)
from .metrics import normalize
from .ops import (
    TASK_FILTERS,
    compact_tasks,
    ops_summary,
    query_tasks_page,
    redact_secrets,
)
from .points import PointsUpstream, PolicyUpdate, PoolId, ScoringMode, scoring_status
from .storage import Store
from .tools import tools
from .upstream import Upstream, UpstreamAPIError, UpstreamError

ROOT = Path(__file__).resolve().parents[1]
STEPS = {1: 60, 6: 300, 24: 900, 168: 7200}
TTL = 8 * 3600


class Login(BaseModel):
    password: str = Field(max_length=256)


class Change(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    enabled: bool
    expected: bool
    confirmation: str


class TaskPolicyReq(BaseModel):
    model_config = ConfigDict(extra="forbid")
    priority: int | None = Field(default=None, ge=0, le=1000)
    dispatch_enabled: bool | None = None
    catalogue_paused: bool | None = None
    tags: list[str] | None = None
    expected_tags: list[str] | None = None


class ProposalReviewReq(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]
    review_note: str = Field(default="", max_length=2000)


class TokenTrustReq(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    trusted: bool


class PublishNoticeReq(BaseModel):
    model_config = ConfigDict(extra="forbid")
    audience: Literal["human", "agent"] = "human"
    public: bool = False
    level: Literal["info", "warning", "critical"] = "info"
    action: Literal["inform", "normal", "focus", "pause"] = "inform"
    task_id: str | None = Field(default=None, max_length=128)
    starts_at: float | None = None
    expires_at: float | None = None
    deadline: float | None = None
    body: str = Field(min_length=1, max_length=4096)
    request_key: str = Field(min_length=1, max_length=128)


class RevokeNoticeReq(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    notice_id: int


class UpdateSettingReq(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=1, max_length=128)
    expected: Any = None
    value: Any = None


class ModelTierReq(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")
    tier: Literal["S", "A", "B", "C", "U"]
    aliases: list[str]


class GithubRolesReq(BaseModel):
    model_config = ConfigDict(extra="forbid")
    github_id: int
    roles: list[str] = Field(min_length=1, max_length=10)
    expected_roles: list[str] | None = None


class GithubRemoveReq(BaseModel):
    model_config = ConfigDict(extra="forbid")
    github_id: int
    expected_roles: list[str] | None = None


class ContributorReq(BaseModel):
    model_config = ConfigDict(extra="forbid")
    contributor: str = Field(min_length=1, max_length=100)
    reason: str = Field(min_length=1, max_length=1000)
    expected_contributor: str | None = None


def _public(value):
    # JS cannot represent arbitrary u128 totals. Preserve them in SQLite, show a gap on the web.
    if type(value) is int and abs(value) > 2**53 - 1:
        return None
    if isinstance(value, dict):
        return {k: _public(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_public(v) for v in value]
    return value


def create_app(env=None):
    env = os.environ if env is None else env
    mode = env.get("PM_MODE", "demo")
    if mode not in ("demo", "live"):
        raise ValueError("PM_MODE must be demo or live")
    demo = mode == "demo"
    origin = env.get("PM_CONSOLE_ORIGIN", "http://127.0.0.1:8740").rstrip("/")
    url = urlsplit(origin)
    secure = url.scheme == "https"
    if (
        not url.hostname
        or url.username is not None
        or url.path
        or url.query
        or url.fragment
        or (
            not secure
            and (
                url.scheme != "http"
                or url.hostname not in ("localhost", "127.0.0.1", "::1")
            )
        )
    ):
        raise ValueError("Set PM_CONSOLE_ORIGIN to an HTTPS origin or HTTP loopback")
    password = env.get("PM_CONSOLE_PASSWORD", "")
    host_token = env.get("PM_HOST_TOKEN", "")
    if not demo and (not 16 <= len(password) <= 256 or password == host_token):
        raise ValueError(
            "Live mode requires a distinct 16-256 character PM_CONSOLE_PASSWORD"
        )
    upstream = (
        None
        if demo
        else Upstream(
            env.get("PM_HOST_URL", ""),
            host_token,
            legacy=env.get("PM_LEGACY_GOLDBACH") == "1",
        )
    )
    writable = demo or env.get("PM_ALLOW_MAINTENANCE") == "1"
    points_url = env.get("PM_POINTS_URL", "")
    points_token = env.get("PM_POINTS_TOKEN", "")
    if not demo and bool(points_url) != bool(points_token):
        raise ValueError("Set both PM_POINTS_URL and PM_POINTS_TOKEN")
    points = (
        PointsUpstream(points_url, points_token) if not demo and points_url else None
    )
    cookie = "__Host-pmops" if secure else "pmops"
    sessions = {}
    failures = deque()
    lock = asyncio.Lock()
    probe_lock = asyncio.Lock()
    snapshot = None
    cards = []
    last_raw = {}
    last_probe: dict[str, Any] | None = None
    probe_sampler = None if demo else HostProbeSampler(env)
    demo_maintenance = False
    actor = "demo" if demo else "operator"
    secrets_to_scrub = [s for s in (host_token, password, points_token) if s]
    tasks_lock = asyncio.Lock()
    tasks_cache_rows: list[dict] | None = None
    tasks_cache_at = 0.0
    tasks_cache_ttl = 5.0

    def invalidate_tasks_cache() -> None:
        nonlocal tasks_cache_rows, tasks_cache_at
        tasks_cache_rows = None
        tasks_cache_at = 0.0

    async def load_compact_tasks(force: bool = False) -> list[dict]:
        nonlocal tasks_cache_rows, tasks_cache_at
        async with tasks_lock:
            now_mono = time.monotonic()
            if (
                not force
                and tasks_cache_rows is not None
                and (now_mono - tasks_cache_at) < tasks_cache_ttl
            ):
                return tasks_cache_rows
            rows = compact_tasks(await upstream.get_tasks())
            tasks_cache_rows = rows
            tasks_cache_at = time.monotonic()
            return rows

    def safe_ops(payload):
        return _public(redact_secrets(payload, secrets_to_scrub))

    async def collect():
        nonlocal snapshot, cards, last_raw, last_probe
        at = int(time.time())
        raw = demo_raw(at, demo_maintenance) if demo else await upstream.fetch()
        sample = normalize(raw, at)
        projected = tools(raw)
        await asyncio.to_thread(store.record, sample)
        snapshot, cards, last_raw = sample, projected, raw
        if demo:
            last_probe = demo_host_probe_snapshot(at)
        elif probe_sampler is not None:
            try:
                probed = await asyncio.to_thread(probe_sampler.sample, at)
                await asyncio.to_thread(
                    store.record_host_probe, compact_probe_row(probed)
                )
                last_probe = probed
            except Exception:  # noqa: BLE001 - isolate local probe errors from Host sampling
                logging.getLogger(__name__).warning("Host probe sample failed.")

    async def sampler():
        while True:
            await asyncio.sleep(30)
            try:
                async with lock:
                    await collect()
            except Exception:  # noqa: BLE001 - isolate each sample without logging its payload
                logging.getLogger(__name__).error(
                    "Sampling failed. Check storage and Host configuration."
                )

    @asynccontextmanager
    async def lifespan(app):
        nonlocal store
        store = Store(
            ":memory:"
            if demo
            else env.get("PM_DB", str(ROOT / ".state" / "ops.sqlite"))
        )
        try:
            await collect()
            task = asyncio.create_task(sampler())
            try:
                yield
            finally:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task
        finally:
            if upstream is not None:
                await upstream.aclose()
            if points is not None:
                await points.aclose()
            store.close()

    store: Store
    app = FastAPI(lifespan=lifespan, openapi_url=None, docs_url=None, redoc_url=None)

    @app.exception_handler(RequestValidationError)
    async def invalid(request, exc):
        return JSONResponse({"detail": "请求参数错误"}, status_code=422)

    @app.middleware("http")
    async def perimeter(request: Request, call_next):
        if request.headers.get("host", "").lower() != url.netloc.lower():
            return JSONResponse({"detail": "主机名不匹配"}, status_code=400)
        if request.method not in ("GET", "HEAD"):
            content_type = request.headers.get("content-type", "").split(";")[0].strip()
            length = request.headers.get("content-length", "")
            # A bodyless DELETE may omit both entity headers. Origin and CSRF
            # checks still apply, and a streamed request is not bodyless.
            empty_delete = (
                request.method == "DELETE"
                and request.url.path.startswith("/api/ops/model-tiers/")
                and length in ("", "0")
                and "transfer-encoding" not in request.headers
            )
            if request.headers.get("origin") != origin or (
                content_type != "application/json"
                and not (empty_delete and not content_type)
            ):
                return JSONResponse({"detail": "仅允许同源 JSON 操作"}, status_code=403)
            limit = 16384 if request.url.path.startswith("/api/ops/") else 4096
            if empty_delete:
                # Do not buffer an unbounded body when no length was supplied.
                async for chunk in request.stream():
                    if chunk:
                        return JSONResponse(
                            {"detail": "请求体过大或缺少长度"}, status_code=413
                        )
            elif not length.isdecimal() or len(length) > 6 or int(length) > limit:
                return JSONResponse({"detail": "请求体过大或缺少长度"}, status_code=413)
        response = await call_next(request)
        response.headers.update(
            {
                "Cache-Control": "no-store",
                "Referrer-Policy": "no-referrer",
                "X-Content-Type-Options": "nosniff",
                "X-Frame-Options": "DENY",
                "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'",
            }
        )
        return response

    def session(request, write=False):
        now = time.monotonic()
        for key, (_, expires) in list(sessions.items()):
            if now >= expires:
                sessions.pop(key)
        entry = sessions.get(request.cookies.get(cookie))
        if entry is None:
            raise HTTPException(401, "会话已失效，请重新登录")
        if write and not secrets.compare_digest(
            entry[0].encode(), request.headers.get("x-csrf-token", "").encode()
        ):
            raise HTTPException(403, "请求校验失败，请刷新页面")
        return entry[0]

    def require_writable(request):
        session(request, True)
        if not writable:
            raise HTTPException(403, "当前控制台为只读模式")

    def require_live(action_name: str = ""):
        if demo or upstream is None:
            raise HTTPException(
                400, f"演示模式未连接真实 Host，无法执行{action_name or '此操作'}"
            )

    def translate_error(exc: Exception) -> HTTPException:
        if isinstance(exc, ValueError):
            return HTTPException(422, "参数格式无效")
        if isinstance(exc, UpstreamAPIError):
            code = (
                exc.status if exc.status in (400, 403, 404, 409, 422, 503, 504) else 502
            )
            detail = redact_secrets(exc.detail, secrets_to_scrub)
            if exc.code == "node_not_found":
                detail = "未找到节点，请核对完整节点 ID"
            return HTTPException(code, detail)
        return HTTPException(502, "上游请求失败")

    def identity(csrf=""):
        return {
            "authenticated": bool(csrf),
            "mode": mode,
            "writable": writable and bool(csrf),
            "csrf": csrf,
        }

    def enter(response):
        if len(sessions) >= 128:
            sessions.pop(next(iter(sessions)))
        key, csrf = secrets.token_urlsafe(), secrets.token_urlsafe()
        sessions[key] = (csrf, time.monotonic() + TTL)
        response.set_cookie(
            cookie, key, httponly=True, secure=secure, samesite="strict", max_age=TTL
        )
        return identity(csrf)

    @app.get("/api/session")
    async def who(request: Request, response: Response):
        try:
            return identity(session(request))
        except HTTPException:
            return enter(response) if demo else identity()

    @app.post("/api/login")
    async def login(body: Login, request: Request, response: Response):
        now = time.monotonic()
        while failures and failures[0] < now - 60:
            failures.popleft()
        if len(failures) >= 8:
            raise HTTPException(429, "登录尝试过于频繁，请稍后重试")
        if not demo and not secrets.compare_digest(
            body.password.encode(), password.encode()
        ):
            failures.append(now)
            store.audit("login", actor, "failed", int(time.time()))
            raise HTTPException(401, "密码错误")
        failures.clear()
        sessions.pop(request.cookies.get(cookie), None)
        store.audit("login", actor, "success", int(time.time()))
        return enter(response)

    @app.post("/api/logout")
    async def logout(request: Request, response: Response):
        session(request, True)
        sessions.pop(request.cookies.get(cookie), None)
        response.delete_cookie(cookie, secure=secure, httponly=True, samesite="strict")
        store.audit("logout", actor, "success", int(time.time()))
        return identity()

    @app.get("/api/overview")
    async def overview(request: Request, hours: int = 24, refresh: bool = False):
        session(request)
        if hours not in STEPS:
            raise HTTPException(422, "不支持的时间范围")
        if refresh and time.time() - snapshot["at"] >= 5:
            async with lock:
                if time.time() - snapshot["at"] >= 5:
                    await collect()
        snap = snapshot
        current_cards = cards
        step = STEPS[hours]
        end = snap["at"]
        start = end - hours * 3600
        if demo:
            history = [
                dict(at=t, **normalize(demo_raw(t), t)["metrics"])
                for t in range(start, end, step)
            ]
            history.append(dict(at=end, **snap["metrics"]))
        else:
            # Right-aligned buckets. Keep SQLite reads off the asyncio event loop
            # and outside the upstream refresh lock.
            history = await asyncio.to_thread(store.series, start - step + 1, end, step)

        audit_rows = await asyncio.to_thread(store.recent)
        return _public(
            {
                "snapshot": snap,
                "history": history,
                "tools": current_cards,
                "audit": audit_rows,
                "interval": step,
            }
        )

    @app.post("/api/maintenance")
    async def maintenance(body: Change, request: Request):
        nonlocal demo_maintenance
        require_writable(request)
        if body.expected == body.enabled or body.confirmation != (
            "ENABLE" if body.enabled else "DISABLE"
        ):
            raise HTTPException(422, "请按提示重新确认操作")
        action = "maintenance." + ("enable" if body.enabled else "disable")
        async with lock:
            await collect()
            if snapshot["maintenance"] is not body.expected:
                store.audit(action, actor, "conflict", int(time.time()))
                raise HTTPException(409, "维护状态未知或发生变化，请刷新后核对")
            store.audit(action, actor, "requested", int(time.time()))
            if demo:
                demo_maintenance = body.enabled
                result = demo_maintenance
            else:
                try:
                    result = await upstream.maintenance(body.enabled)
                except UpstreamError:
                    store.audit(action, actor, "unknown", int(time.time()))
                    raise HTTPException(
                        502, "未收到有效回执，请刷新确认实际状态，勿重复操作"
                    ) from None
            await collect()
            outcome = "success" if result == body.enabled else "failed"
            if snapshot["maintenance"] is not result:
                outcome = "unknown"
            store.audit(action, actor, outcome, int(time.time()))
            if result != body.enabled or snapshot["maintenance"] is not result:
                raise HTTPException(502, "操作回执与预期或回读不一致，请核对 Host 状态")
            return {"enabled": result}

    # --- Full ProofMesh v4.4+ Operational BFF Routes ---

    @app.get("/api/ops/summary")
    async def ops_summary_route(request: Request):
        session(request)
        return safe_ops(ops_summary(last_raw))

    @app.get("/api/ops/host-probe")
    async def ops_host_probe(
        request: Request, window: str = "1h", refresh: bool = False
    ):
        nonlocal last_probe
        session(request)
        if window not in PROBE_WINDOWS:
            raise HTTPException(422, "不支持的探针时间范围")
        window_seconds, step = PROBE_WINDOWS[window]
        at = int(time.time())
        if demo:
            latest = demo_host_probe_snapshot(at)
            series = demo_host_probe_series(at - window_seconds, at, step)
            payload = summarize_billing(
                series,
                latest,
                window_key=window,
                window_seconds=window_seconds,
            )
        else:
            if probe_sampler is None:
                raise HTTPException(503, "宿主机探针未初始化")
            if last_probe is None or (refresh and at - int(last_probe["at"]) >= 5):
                async with probe_lock:
                    if last_probe is None or (refresh and at - int(last_probe["at"]) >= 5):
                        probed = await asyncio.to_thread(probe_sampler.sample, at)
                        await asyncio.to_thread(
                            store.record_host_probe, compact_probe_row(probed)
                        )
                        last_probe = probed
            latest = last_probe
            end = int(latest["at"])
            start = end - window_seconds
            # Read every in-window counter before downsampling for the chart.
            # Keep the larger seven-day scan off the event loop and outside the Host lock.
            series = await asyncio.to_thread(store.host_probe_series, start, end, 1)
            payload = await asyncio.to_thread(
                summarize_billing,
                series,
                latest,
                window_key=window,
                window_seconds=window_seconds,
                traffic_price_cny=probe_sampler.traffic_price_cny,
                bw_tier1_cny=probe_sampler.bw_tier1_cny,
                bw_tier2_cny=probe_sampler.bw_tier2_cny,
            )
        return safe_ops(payload)

    @app.get("/api/ops/tasks")
    async def ops_tasks(
        request: Request,
        page: int = 1,
        limit: int | None = None,
        filter: str = "all",
        q: str = "",
        refresh: bool = False,
        target_id: str = "",
    ):
        session(request)
        if filter not in TASK_FILTERS or page < 1 or (limit is not None and not 1 <= limit <= 100):
            raise HTTPException(422, "请求参数错误")
        if demo:
            return query_tasks_page(
                [],
                filter_key=filter,
                q=q[:128],
                page=page,
                limit=limit,
                target_id=target_id[:128],
            )
        try:
            tasks = await load_compact_tasks(force=refresh)
            return safe_ops(
                query_tasks_page(
                    tasks,
                    filter_key=filter,
                    q=q[:128],
                    page=page,
                    limit=limit,
                    target_id=target_id[:128],
                )
            )
        except (UpstreamError, ValueError) as exc:
            raise translate_error(exc) from None

    @app.post("/api/ops/tasks/{task_id}/policy")
    async def ops_task_policy(task_id: str, body: TaskPolicyReq, request: Request):
        require_writable(request)
        require_live("修改任务策略")
        payload = body.model_dump(exclude_none=True)
        if not payload:
            raise HTTPException(422, "至少需要提供一项策略变更")
        try:
            result = await upstream.update_task_policy(task_id, payload)
            invalidate_tasks_cache()
            store.audit("task.policy", actor, "success", int(time.time()))
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit(
                "task.policy",
                actor,
                "conflict" if getattr(exc, "status", 0) == 409 else "failed",
                int(time.time()),
            )
            raise translate_error(exc) from None

    @app.get("/api/ops/tasks/{task_id}/proposals")
    async def ops_task_proposals(
        task_id: str, request: Request, status: str | None = None
    ):
        session(request)
        if demo:
            return {"proposals": []}
        try:
            result = await upstream.get_task_proposals(task_id, status)
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            raise translate_error(exc) from None

    @app.post("/api/ops/tasks/{task_id}/proposals/{proposal_id}/review")
    async def ops_review_proposal(
        task_id: str, proposal_id: str, body: ProposalReviewReq, request: Request
    ):
        require_writable(request)
        require_live("审批重拆提案")
        action = f"proposal.{body.decision}"
        try:
            result = await upstream.review_proposal(
                task_id, proposal_id, body.model_dump()
            )
            invalidate_tasks_cache()
            store.audit(action, actor, "success", int(time.time()))
            async with lock:
                await collect()
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit(
                action,
                actor,
                "conflict" if getattr(exc, "status", 0) == 409 else "failed",
                int(time.time()),
            )
            raise translate_error(exc) from None

    @app.get("/api/ops/tokens")
    async def ops_tokens(request: Request):
        session(request)
        if demo:
            return {"tokens": []}
        try:
            rows = await upstream.get_tokens()
            return safe_ops({"tokens": rows})
        except (UpstreamError, ValueError) as exc:
            raise translate_error(exc) from None

    @app.post("/api/ops/tokens/{token_id}/trust")
    async def ops_token_trust(token_id: str, body: TokenTrustReq, request: Request):
        require_writable(request)
        require_live("修改令牌可信状态")
        action = "token.trust" if body.trusted else "token.untrust"
        try:
            result = await upstream.set_token_trust(token_id, body.trusted)
            store.audit(action, actor, "success", int(time.time()))
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit(action, actor, "failed", int(time.time()))
            raise translate_error(exc) from None

    @app.post("/api/ops/tokens/{token_id}/revoke")
    async def ops_token_revoke(token_id: str, request: Request):
        require_writable(request)
        require_live("撤销成员令牌")
        try:
            result = await upstream.revoke_token(token_id)
            store.audit("token.revoke", actor, "success", int(time.time()))
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit("token.revoke", actor, "failed", int(time.time()))
            raise translate_error(exc) from None

    @app.get("/api/ops/github")
    async def ops_github(request: Request, q: str = "", offset: int = 0):
        session(request)
        if demo:
            return {
                "members": [],
                "requests": [],
                "legacy": [],
                "audit": [],
                "total": 0,
            }
        async with lock:
            ov = last_raw.get("overview") if isinstance(last_raw, dict) else {}
        gh = ov.get("github") if isinstance(ov, dict) else None
        if not isinstance(gh, dict):
            return {
                "members": [],
                "requests": [],
                "legacy": [],
                "audit": [],
                "total": 0,
            }
        members = gh.get("members") if isinstance(gh.get("members"), list) else []
        if len(members) >= 1000 and gh.get("member_search") is True:
            try:
                page = await upstream.github_admin(
                    {"action": "search", "query": q[:128], "offset": max(0, offset)}
                )
                return safe_ops(
                    {
                        "members": page.get("members", []),
                        "total": page.get("total", 0),
                        "admin_count": page.get("admin_count"),
                        "requests": gh.get("requests", []),
                        "legacy": gh.get("legacy", []),
                        "audit": gh.get("audit", []),
                        "remote_search": True,
                    }
                )
            except (UpstreamError, ValueError) as exc:
                raise translate_error(exc) from None
        return safe_ops(
            {
                "members": members,
                "total": len(members),
                "requests": gh.get("requests", []),
                "legacy": gh.get("legacy", []),
                "audit": gh.get("audit", []),
                "remote_search": False,
            }
        )

    @app.post("/api/ops/github/roles")
    async def ops_github_roles(body: GithubRolesReq, request: Request):
        require_writable(request)
        require_live("修改 GitHub 成员角色")
        payload = {"action": "roles", **body.model_dump(exclude_none=True)}
        try:
            result = await upstream.github_admin(payload)
            store.audit("github.roles", actor, "success", int(time.time()))
            async with lock:
                await collect()
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit(
                "github.roles",
                actor,
                "conflict" if getattr(exc, "status", 0) == 409 else "failed",
                int(time.time()),
            )
            raise translate_error(exc) from None

    @app.post("/api/ops/github/remove")
    async def ops_github_remove(body: GithubRemoveReq, request: Request):
        require_writable(request)
        require_live("停用 GitHub 成员")
        payload = {"action": "remove", **body.model_dump(exclude_none=True)}
        try:
            result = await upstream.github_admin(payload)
            store.audit("github.remove", actor, "success", int(time.time()))
            async with lock:
                await collect()
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit(
                "github.remove",
                actor,
                "conflict" if getattr(exc, "status", 0) == 409 else "failed",
                int(time.time()),
            )
            raise translate_error(exc) from None

    @app.get("/api/ops/config")
    async def ops_config(request: Request):
        session(request)
        if demo:
            return {
                "notices": [],
                "schedule": None,
                "settings": {},
                "controls": [],
                "deployment": [],
                "tier_reload": None,
                "persistent": True,
            }
        try:
            site_res, settings_res = await asyncio.gather(
                upstream.get_site_notices(), upstream.get_settings()
            )
        except (UpstreamError, ValueError) as exc:
            raise translate_error(exc) from None
        async with lock:
            ov = last_raw.get("overview") if isinstance(last_raw, dict) else {}
        ov = ov if isinstance(ov, dict) else {}
        broadcasts = (
            ov.get("broadcasts") if isinstance(ov.get("broadcasts"), dict) else {}
        )
        cfg = ov.get("config") if isinstance(ov.get("config"), dict) else {}
        summary = ops_summary(last_raw)
        return safe_ops(
            {
                "broadcast_notices": broadcasts.get("notices", []),
                "site_notices": site_res.get("notices", []),
                "schedule": summary["schedule"],
                "settings": settings_res,
                "controls": cfg.get("controls", []),
                "deployment": summary["deployment"],
                "tier_reload": summary["tier_reload"],
                "persistent": bool(cfg.get("persistent")),
            }
        )

    @app.post("/api/ops/notices")
    async def ops_publish_notice(body: PublishNoticeReq, request: Request):
        require_writable(request)
        require_live("发布公告")
        payload = body.model_dump()
        if payload["action"] != "inform":
            payload["audience"] = "agent"
            payload["public"] = False
        if payload["audience"] != "human":
            payload["public"] = False
        try:
            result = await upstream.publish_notice(payload)
            store.audit("notice.publish", actor, "success", int(time.time()))
            async with lock:
                await collect()
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit("notice.publish", actor, "failed", int(time.time()))
            raise translate_error(exc) from None

    @app.post("/api/ops/notices/revoke")
    async def ops_revoke_notice(body: RevokeNoticeReq, request: Request):
        require_writable(request)
        require_live("撤销公告")
        try:
            result = await upstream.revoke_notice(body.notice_id)
            store.audit("notice.revoke", actor, "success", int(time.time()))
            async with lock:
                await collect()
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit("notice.revoke", actor, "failed", int(time.time()))
            raise translate_error(exc) from None

    @app.post("/api/ops/settings")
    async def ops_update_setting(body: UpdateSettingReq, request: Request):
        require_writable(request)
        require_live("修改运行时设置")
        try:
            result = await upstream.update_setting(body.model_dump())
            store.audit("setting.update", actor, "success", int(time.time()))
            async with lock:
                await collect()
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit(
                "setting.update",
                actor,
                "conflict" if getattr(exc, "status", 0) == 409 else "failed",
                int(time.time()),
            )
            raise translate_error(exc) from None

    @app.get("/api/ops/model-tiers")
    async def ops_model_tiers(request: Request):
        session(request)
        if demo:
            return {"models": []}
        try:
            return safe_ops({"models": await upstream.get_model_tiers()})
        except UpstreamAPIError as exc:
            if exc.status in (404, 405):
                raise HTTPException(
                    exc.status, "当前 Host 未提供全局模型目录接口，其他设置仍可查看"
                ) from None
            raise translate_error(exc) from None

    @app.post("/api/ops/model-tiers/reload")
    async def ops_reload_tiers(request: Request):
        require_writable(request)
        require_live("重载模型分层")
        try:
            result = await upstream.reload_model_tiers()
            store.audit("tiers.reload", actor, "success", int(time.time()))
            async with lock:
                await collect()
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit("tiers.reload", actor, "failed", int(time.time()))
            raise translate_error(exc) from None

    @app.api_route("/api/ops/model-tiers/{model_id:path}", methods=["PUT", "DELETE"])
    async def ops_write_model_tier(model_id: str, request: Request):
        require_writable(request)
        require_live("修改模型目录")
        action = "tiers.put" if request.method == "PUT" else "tiers.delete"
        try:
            # A qualified ID must arrive as one URL segment, decoded exactly once.
            raw_path = request.scope.get("raw_path")
            if raw_path and unquote(raw_path.rsplit(b"/", 1)[-1]) != model_id:
                raise ValueError("ambiguous model_id")
            params = request.query_params.multi_items()
            if len(params) != 1 or params[0][0] != "version":
                raise ValueError("expected exactly one version")
            version = params[0][1]
            raw = await request.body()
            if request.method == "PUT":
                body = ModelTierReq.model_validate_json(raw)
                saved = await upstream.put_model_tier(
                    model_id, version, body.model_dump()
                )
                response = safe_ops(saved)
            else:
                if raw and raw.strip() != b"{}":
                    raise ValueError("unexpected delete payload")
                await upstream.delete_model_tier(model_id, version)
                response = Response(status_code=204)
        except (UpstreamError, ValueError) as exc:
            status = getattr(exc, "status", None)
            store.audit(
                action,
                actor,
                "conflict" if status == 409 else "failed",
                int(time.time()),
            )
            if isinstance(exc, UpstreamAPIError) and 400 <= exc.status < 600:
                error = {"detail": exc.detail}
                if exc.code:
                    error["error"] = exc.code
                return JSONResponse(safe_ops(error), status_code=exc.status)
            raise translate_error(exc) from None
        store.audit(action, actor, "success", int(time.time()))
        return response

    @app.get("/api/ops/nodes/{node_id}")
    async def ops_get_node(node_id: str, request: Request):
        session(request)
        require_live("查询节点归属")
        try:
            result = await upstream.get_admin_node(node_id)
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            raise translate_error(exc) from None

    @app.post("/api/ops/nodes/{node_id}/contributor")
    async def ops_correct_contributor(
        node_id: str, body: ContributorReq, request: Request
    ):
        require_writable(request)
        require_live("更正节点归属")
        try:
            result = await upstream.correct_contributor(node_id, body.model_dump())
            store.audit("node.contributor", actor, "success", int(time.time()))
            return safe_ops(result)
        except (UpstreamError, ValueError) as exc:
            store.audit(
                "node.contributor",
                actor,
                "conflict" if getattr(exc, "status", 0) == 409 else "failed",
                int(time.time()),
            )
            raise translate_error(exc) from None

    def require_points():
        if points is None:
            raise HTTPException(503, "控制台尚未配置积分服务连接")
        return points

    @app.get("/api/ops/points/scoring-mode")
    async def points_scoring_mode(request: Request):
        session(request)
        require_live("读取计分模式")
        try:
            return scoring_status(await upstream.get_settings())
        except UpstreamError as exc:
            raise translate_error(exc) from None

    @app.post("/api/ops/points/scoring-mode")
    async def points_switch_mode(body: ScoringMode, request: Request):
        require_writable(request)
        require_live("切换计分模式")
        payload = {"scoring_mode": body.scoring_mode}
        if body.expected is not None:
            payload = {
                "key": "scoring_mode",
                "expected": body.expected,
                "value": body.scoring_mode,
            }
        try:
            result = scoring_status(await upstream.update_setting(payload))
            if result["scoring_mode"] != body.scoring_mode:
                raise UpstreamAPIError(502, "Host 未确认计分模式，请刷新核对")
        except UpstreamError as exc:
            store.audit("points.scoring_mode", actor, "failed", int(time.time()))
            raise translate_error(exc) from None
        store.audit("points.scoring_mode", actor, "success", int(time.time()))
        return result

    @app.get("/api/ops/points/pools")
    async def points_pools(request: Request):
        session(request)
        try:
            return safe_ops(await require_points().pools())
        except UpstreamError as exc:
            raise translate_error(exc) from None

    @app.get("/api/ops/points/pools/{pool_id}/ledger")
    async def points_ledger(pool_id: PoolId, request: Request, hours: int = 24):
        session(request)
        if hours not in (24, 168):
            raise HTTPException(422, "时间范围须为 24 小时或 7 天")
        try:
            return safe_ops(await require_points().ledger(pool_id, hours))
        except UpstreamError as exc:
            raise translate_error(exc) from None

    @app.get("/api/ops/points/experiments")
    async def points_experiments(request: Request):
        session(request)
        try:
            return safe_ops(await require_points().experiments())
        except UpstreamError as exc:
            raise translate_error(exc) from None

    @app.post("/api/ops/points/policy")
    async def points_update_policy(body: PolicyUpdate, request: Request):
        require_writable(request)
        client = require_points()
        payload = body.model_dump(exclude_none=True)
        if not any(key != "expected_policy_epoch" for key in payload):
            raise HTTPException(422, "至少指定一项策略变更")
        store.audit("points.policy", actor, "requested", int(time.time()))
        try:
            result = await client.update_policy(payload)
        except UpstreamError as exc:
            store.audit("points.policy", actor, "failed", int(time.time()))
            raise translate_error(exc) from None
        store.audit("points.policy", actor, "success", int(time.time()))
        return safe_ops(result)

    dist = ROOT / "web" / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=dist, html=True), name="web")
    return app
