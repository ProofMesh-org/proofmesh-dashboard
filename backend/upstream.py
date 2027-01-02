"""Bounded ProofMesh Host client. Raw snapshots stay inside the backend."""

import asyncio
import ipaddress
import json
import math
import re
from urllib.parse import quote

import httpx

# Keep leaderboards.models. The task counts already live in outcomes.
_READS = {
    "live": "/api/cluster/live?omit=tasks_summary",
    "overview": "/api/admin/overview",
    "pool": "/api/verifiers",
    "settings": "/api/admin/settings",
    "runtime": "/api/runtime",
}
_LEGACY = {
    "goldbach": "/api/admin/goldbach",
    "health": "/api/goldbach/sync-health",
    "reflux": "/api/goldbach/reflux-congestion",
    "breaker": "/api/goldbach/task-breaker",
}
_MAX_BYTES = 4 * 1024 * 1024
_TASKS_MAX_BYTES = 64 * 1024 * 1024
_DEADLINE = 18.0
_TASKS_DEADLINE = 30.0
_SEGMENT = re.compile(r"[A-Za-z0-9._:@+-]{1,128}")


class UpstreamError(RuntimeError):
    """Only carries a safe status code, never Host text or exception details."""


class UpstreamAPIError(UpstreamError):
    """Structured HTTP error for interactive operator actions (preserves 404/409)."""

    def __init__(self, status: int, detail: str, code: str = ""):
        super().__init__(f"HTTP {status}")
        self.status = status
        self.detail = detail
        self.code = code


def _segment(value: str, label: str = "id") -> str:
    if (
        not isinstance(value, str)
        or not _SEGMENT.fullmatch(value)
        or ".." in value
        or value in (".", "..")
    ):
        raise ValueError(f"invalid {label}")
    return quote(value, safe="")


def _model_tier_path(model_id: str, version: str) -> str:
    # ASGI decodes %2F. Keep a qualified model name in one Host path segment.
    if not re.fullmatch(r"[a-z0-9][a-z0-9.+:/-]{0,95}", model_id) or any(
        part in ("", ".", "..") for part in model_id.split("/")
    ):
        raise ValueError("invalid model_id")
    return (
        f"/api/admin/model-tiers/{quote(model_id, safe='')}"
        f"?version={_segment(version, 'version')}"
    )


def _origin(value: str) -> httpx.URL:
    # Accept a bare origin only, including bracketed IPv6. Never allow
    # userinfo, escaped host names, fragments, or caller-supplied paths.
    if not isinstance(value, str) or not re.fullmatch(
        r"https?://(?:[\w.-]+|\[[a-f\d:]+\])(?::\d{1,5})?/?",
        value,
        re.IGNORECASE | re.ASCII,
    ):
        raise ValueError("invalid Host origin")
    try:
        url = httpx.URL(value)
        host = url.host
    except (httpx.InvalidURL, ValueError):
        raise ValueError("invalid Host origin") from None
    if url.port is not None and not 1 <= url.port <= 65535:
        raise ValueError("invalid Host port")
    if not host.strip(".-") or ".." in host:
        raise ValueError("invalid Host origin")
    if url.scheme == "http" and host != "localhost":
        try:
            local = ipaddress.ip_address(host).is_loopback
        except ValueError:
            local = False
        if not local:
            raise ValueError("Host requires HTTPS outside loopback")
    return url


def _finite(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise ValueError
    return number


def _echoes_token(value, token: str) -> bool:
    # Check decoded strings, including JSON escapes in model and module names.
    if isinstance(value, dict):
        return token in value or any(_echoes_token(v, token) for v in value.values())
    if isinstance(value, list):
        return any(_echoes_token(v, token) for v in value)
    return isinstance(value, str) and token in value


async def _decode(
    response: httpx.Response, *, max_bytes: int | None = None, allow_empty: bool = False
) -> dict | list:
    # Request identity encoding and reject compressed replies before decoding,
    # so even a small compressed stream cannot expand past the body limit.
    limit = _MAX_BYTES if max_bytes is None else max_bytes
    if response.headers.get("content-encoding", "identity").lower() != "identity":
        raise UpstreamError("invalid_response")
    if int(response.headers.get("content-length", "0")) > limit:
        raise UpstreamError("too_large")
    body = bytearray()
    async for chunk in response.aiter_bytes():
        if len(body) + len(chunk) > limit:
            raise UpstreamError("too_large")
        body.extend(chunk)
    if allow_empty and not body:
        return {}
    data = json.loads(body, parse_constant=_finite, parse_float=_finite)
    if not isinstance(data, (dict, list)):
        raise UpstreamError("invalid_response")
    return data


async def _request(
    client: httpx.AsyncClient, path: str, *, enabled: bool | None = None
) -> dict | list:
    method = "GET" if enabled is None else "POST"
    payload = None if enabled is None else {"enabled": enabled}
    try:
        # httpx read timeouts alone wouldn't stop a continuously trickling body.
        async with asyncio.timeout(_DEADLINE):
            async with client.stream(method, path, json=payload) as response:
                if response.status_code == 503:
                    # During maintenance all reads are gated. Only this exact
                    # error code is evidence that the recovery POST is needed.
                    try:
                        error = await _decode(response)
                    except (ValueError, RecursionError, UpstreamError):
                        error = None
                    if (
                        isinstance(error, dict)
                        and error.get("error") == "host_maintenance"
                    ):
                        raise UpstreamError("host_maintenance")
                if response.status_code != 200:
                    raise UpstreamError(f"HTTP {response.status_code}")
                return await _decode(response)
    except (TimeoutError, httpx.TimeoutException):
        raise UpstreamError("timeout") from None
    except (httpx.HTTPError, httpx.InvalidURL, OSError):
        raise UpstreamError("unavailable") from None
    except (ValueError, RecursionError):
        raise UpstreamError("invalid_response") from None


def _safe_error_detail(body, token: str, status: int) -> tuple[str, str]:
    code = ""
    detail = f"Host 返回 HTTP {status}"
    if isinstance(body, dict):
        raw_code = body.get("error")
        if isinstance(raw_code, str) and token not in raw_code:
            code = raw_code[:64]
        for key in ("detail", "message", "error"):
            val = body.get(key)
            if isinstance(val, str) and val.strip() and token not in val:
                detail = val.strip()[:240]
                break
    return code, detail


class Upstream:
    def __init__(self, base_url: str, token: str, *, legacy: bool = False):
        self._url = _origin(base_url)
        if not isinstance(token, str) or not re.fullmatch(r"[!-~]+", token):
            raise ValueError("invalid Host token")
        self._token = token
        self._reads = _READS | _LEGACY if legacy is True else _READS
        self._shared_client: httpx.AsyncClient | None = None
        self._shared_loop: asyncio.AbstractEventLoop | None = None

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self._url,
            headers={
                "Authorization": f"Bearer {self._token}",
                "Accept": "application/json",
                "Accept-Encoding": "identity",
            },
            timeout=httpx.Timeout(15.0, connect=3.0),
            limits=httpx.Limits(
                max_connections=32,
                max_keepalive_connections=16,
                keepalive_expiry=30.0,
            ),
            follow_redirects=False,
            trust_env=False,
        )

    def _get_client(self) -> httpx.AsyncClient:
        loop = asyncio.get_running_loop()
        if (
            self._shared_client is None
            or self._shared_client.is_closed
            or self._shared_loop is not loop
        ):
            self._shared_client = self._client()
            self._shared_loop = loop
        return self._shared_client

    async def aclose(self) -> None:
        client = self._shared_client
        self._shared_client = None
        self._shared_loop = None
        if client is not None and not client.is_closed:
            await client.aclose()

    async def _call(
        self,
        method: str,
        path: str,
        payload: dict | None = None,
        *,
        max_bytes: int | None = None,
        deadline: float | None = None,
    ) -> dict | list:
        budget = _DEADLINE if deadline is None else deadline
        try:
            client = self._get_client()
            async with asyncio.timeout(budget):
                async with client.stream(method, path, json=payload) as response:
                    status = response.status_code
                    if status in (204, 205):
                        return {}
                    if 200 <= status < 300:
                        # Do not report an asynchronous or partial CAS as committed.
                        if (method == "DELETE" and status != 200) or (
                            method == "PUT" and status not in (200, 201)
                        ):
                            raise UpstreamError("invalid_response")
                        data = await _decode(
                            response,
                            max_bytes=max_bytes,
                            allow_empty=method == "DELETE",
                        )
                        if _echoes_token(data, self._token):
                            raise UpstreamAPIError(502, "上游响应包含异常凭据")
                        return data
                    err_body = None
                    try:
                        err_body = await _decode(response)
                    except (ValueError, RecursionError, UpstreamError):
                        err_body = None
                    code, detail = _safe_error_detail(err_body, self._token, status)
                    raise UpstreamAPIError(status, detail, code)
        except UpstreamAPIError:
            raise
        except (TimeoutError, httpx.TimeoutException):
            raise UpstreamAPIError(504, "Host 请求超时，请刷新核对实际状态") from None
        except (httpx.HTTPError, httpx.InvalidURL, OSError):
            raise UpstreamAPIError(502, "无法连接 ProofMesh Host") from None
        except UpstreamError as exc:
            if str(exc) == "too_large":
                raise UpstreamAPIError(502, "Host 响应体积超限") from None
            raise UpstreamAPIError(502, "Host 响应格式异常") from None
        except (ValueError, RecursionError):
            raise UpstreamAPIError(502, "Host 响应格式异常") from None

    async def fetch(self) -> dict:
        data = dict.fromkeys(_READS | _LEGACY)
        errors = {key: "retired" for key in _LEGACY if key not in self._reads}
        client = self._get_client()

        async def read(key: str, path: str) -> None:
            try:
                result = await _request(client, path)
                if key in _READS and not isinstance(result, dict):
                    raise UpstreamError("invalid_response")
                if _echoes_token(result, self._token):
                    raise UpstreamError("invalid_response")
                data[key] = result
            except RecursionError:
                errors[key] = "invalid_response"
            except UpstreamError as exc:
                errors[key] = str(exc)

        await asyncio.gather(*(read(k, p) for k, p in self._reads.items()))
        return {**data, "errors": errors}

    async def maintenance(self, enabled: bool) -> bool:
        if not isinstance(enabled, bool):
            raise UpstreamError("invalid_request")
        client = self._get_client()
        result = await _request(client, "/api/admin/maintenance", enabled=enabled)
        if (
            not isinstance(result, dict)
            or "error" in result
            or not isinstance(result.get("enabled"), bool)
        ):
            raise UpstreamError("invalid_response")
        return result["enabled"]

    # --- Interactive Admin Operations (ProofMesh v4.4+) ---

    async def get_tasks(self) -> list:
        res = await self._call(
            "GET",
            "/api/tasks",
            max_bytes=_TASKS_MAX_BYTES,
            deadline=_TASKS_DEADLINE,
        )
        return res if isinstance(res, list) else []

    async def update_task_policy(self, task_id: str, payload: dict) -> dict:
        tid = _segment(task_id, "task_id")
        res = await self._call("POST", f"/api/tasks/{tid}/policy", payload)
        return res if isinstance(res, dict) else {}

    async def get_task_proposals(self, task_id: str, status: str | None = None) -> dict:
        tid = _segment(task_id, "task_id")
        qs = f"?status={quote(status, safe='')}" if status else ""
        res = await self._call("GET", f"/api/tasks/{tid}/proposals{qs}")
        return res if isinstance(res, dict) else {"proposals": []}

    async def review_proposal(
        self, task_id: str, proposal_id: str, payload: dict
    ) -> dict:
        tid = _segment(task_id, "task_id")
        pid = _segment(proposal_id, "proposal_id")
        res = await self._call(
            "POST", f"/api/tasks/{tid}/proposals/{pid}/review", payload
        )
        return res if isinstance(res, dict) else {}

    async def get_tokens(self) -> list:
        res = await self._call("GET", "/api/admin/tokens")
        return res if isinstance(res, list) else []

    async def set_token_trust(self, token_id: str, trusted: bool) -> dict:
        tid = _segment(token_id, "token_id")
        res = await self._call(
            "POST", f"/api/admin/tokens/{tid}/trust", {"trusted": trusted}
        )
        return res if isinstance(res, dict) else {}

    async def revoke_token(self, token_id: str) -> dict:
        tid = _segment(token_id, "token_id")
        res = await self._call("POST", f"/api/admin/tokens/{tid}/revoke", {})
        return res if isinstance(res, dict) else {}

    async def get_site_notices(self) -> dict:
        res = await self._call("GET", "/api/site-notices")
        return res if isinstance(res, dict) else {"notices": []}

    async def publish_notice(self, payload: dict) -> dict:
        res = await self._call("POST", "/api/admin/notices", payload)
        return res if isinstance(res, dict) else {}

    async def revoke_notice(self, notice_id: int) -> dict:
        res = await self._call(
            "POST", "/api/admin/notices/revoke", {"notice_id": notice_id}
        )
        return res if isinstance(res, dict) else {}

    async def get_settings(self) -> dict:
        res = await self._call("GET", "/api/admin/settings")
        return res if isinstance(res, dict) else {}

    async def update_setting(self, payload: dict) -> dict:
        res = await self._call("POST", "/api/admin/settings", payload)
        return res if isinstance(res, dict) else {}

    async def get_model_tiers(self) -> list[dict]:
        """Read only the global directory. Never forward unprojected Host data."""
        res = await self._call("GET", "/api/admin/model-tiers")
        rows = res.get("models") if isinstance(res, dict) else None
        if not isinstance(rows, list):
            raise UpstreamAPIError(502, "Host 模型目录格式异常")
        models = []
        for row in rows:
            if (
                not isinstance(row, dict)
                or not isinstance(row.get("model_id"), str)
                or not row["model_id"].strip()
                or row.get("tier") not in ("S", "A", "B", "C", "U")
                or not isinstance(row.get("aliases"), list)
                or not all(isinstance(a, str) for a in row["aliases"])
                or not isinstance(row.get("version"), str)
                or not row["version"].strip()
            ):
                raise UpstreamAPIError(502, "Host 模型目录条目格式异常")
            models.append(
                {key: row[key] for key in ("model_id", "tier", "aliases", "version")}
            )
        return models

    async def reload_model_tiers(self) -> dict:
        res = await self._call("POST", "/api/admin/model-tiers/reload", {})
        return res if isinstance(res, dict) else {}

    async def put_model_tier(self, model_id: str, version: str, payload: dict) -> dict:
        path = _model_tier_path(model_id, version)
        saved = await self._call("PUT", path, payload)
        # A write receipt must identify the saved row and supply its next CAS token.
        if (
            not isinstance(saved, dict)
            or saved.get("model_id") != model_id
            or saved.get("tier") != payload["tier"]
            or saved.get("aliases") != payload["aliases"]
            or not isinstance(saved.get("version"), str)
            or not saved["version"].strip()
            or saved["version"] == "new"
        ):
            raise UpstreamAPIError(502, "Host 模型目录保存回执异常")
        return {k: saved[k] for k in ("model_id", "tier", "aliases", "version")}

    async def delete_model_tier(self, model_id: str, version: str) -> None:
        if version == "new":
            raise ValueError("delete requires an existing version")
        path = _model_tier_path(model_id, version)
        if await self._call("DELETE", path) != {}:
            raise UpstreamAPIError(502, "Host 模型目录删除回执异常")

    async def github_admin(self, payload: dict) -> dict:
        res = await self._call("POST", "/api/admin/github", payload)
        return res if isinstance(res, dict) else {}

    async def get_admin_node(self, node_id: str) -> dict:
        nid = _segment(node_id, "node_id")
        res = await self._call("GET", f"/api/admin/nodes/{nid}")
        return res if isinstance(res, dict) else {}

    async def correct_contributor(self, node_id: str, payload: dict) -> dict:
        nid = _segment(node_id, "node_id")
        res = await self._call("POST", f"/api/admin/nodes/{nid}/contributor", payload)
        return res if isinstance(res, dict) else {}
