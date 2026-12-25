"""Single-process ASGI application and operations boundary."""

import asyncio
import logging
import os
import secrets
import time
from collections import deque
from contextlib import asynccontextmanager, suppress
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from .demo import demo_raw
from .metrics import normalize
from .storage import Store
from .tools import tools
from .upstream import Upstream, UpstreamError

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
    if not demo and (
        not 16 <= len(password) <= 256 or password == env.get("PM_HOST_TOKEN")
    ):
        raise ValueError(
            "Live mode requires a distinct 16-256 character PM_CONSOLE_PASSWORD"
        )
    upstream = (
        None
        if demo
        else Upstream(
            env.get("PM_HOST_URL", ""),
            env.get("PM_HOST_TOKEN", ""),
            legacy=env.get("PM_LEGACY_GOLDBACH") == "1",
        )
    )
    writable = demo or env.get("PM_ALLOW_MAINTENANCE") == "1"
    cookie = "__Host-pmops" if secure else "pmops"
    sessions = {}
    failures = deque()
    lock = asyncio.Lock()
    snapshot = None
    cards = []
    demo_maintenance = False
    actor = "demo" if demo else "operator"

    async def collect():
        nonlocal snapshot, cards
        at = int(time.time())
        raw = demo_raw(at, demo_maintenance) if demo else await upstream.fetch()
        sample = normalize(raw, at)
        projected = tools(raw)
        store.record(sample)
        snapshot, cards = sample, projected

    async def sampler():
        while True:
            await asyncio.sleep(30)
            try:
                async with lock:
                    await collect()
            except Exception:  # noqa: BLE001 - isolate each sample without logging its payload
                # Unexpected exceptions must not end future sampling or expose upstream details.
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
            if (
                request.headers.get("origin") != origin
                or request.headers.get("content-type", "").split(";")[0].strip()
                != "application/json"
            ):
                return JSONResponse({"detail": "仅允许同源 JSON 操作"}, status_code=403)
            length = request.headers.get("content-length", "")
            if not length.isdecimal() or len(length) > 5 or int(length) > 4096:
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
        async with lock:
            if refresh and time.time() - snapshot["at"] >= 5:
                await collect()
            step = STEPS[hours]
            end = snapshot["at"]
            start = end - hours * 3600
            if demo:
                history = [
                    dict(at=t, **normalize(demo_raw(t), t)["metrics"])
                    for t in range(start, end, step)
                ]
                history.append(dict(at=end, **snapshot["metrics"]))
            else:
                # Right-aligned buckets. The final sample is never a spurious short tail.
                history = store.series(start - step + 1, end, step)

            return _public(
                {
                    "snapshot": snapshot,
                    "history": history,
                    "tools": cards,
                    "audit": store.recent(),
                    "interval": step,
                }
            )

    @app.post("/api/maintenance")
    async def maintenance(body: Change, request: Request):
        nonlocal demo_maintenance
        session(request, True)
        if not writable:
            raise HTTPException(403, "当前控制台为只读模式")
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

    dist = ROOT / "web" / "dist"
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=dist, html=True), name="web")
    return app
