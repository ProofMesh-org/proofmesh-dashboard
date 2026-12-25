"""Bounded ProofMesh Host client. Raw snapshots stay inside the backend."""

import asyncio
import ipaddress
import json
import math
import re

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
_MAX_BYTES = 2 * 1024 * 1024
_DEADLINE = 6.0


class UpstreamError(RuntimeError):
    """Only carries a safe status code, never Host text or exception details."""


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


async def _decode(response: httpx.Response) -> dict | list:
    # Request identity encoding and reject compressed replies before decoding,
    # so even a small compressed stream cannot expand past the body limit.
    if response.headers.get("content-encoding", "identity").lower() != "identity":
        raise UpstreamError("invalid_response")
    if int(response.headers.get("content-length", "0")) > _MAX_BYTES:
        raise UpstreamError("too_large")
    body = bytearray()
    async for chunk in response.aiter_bytes():
        if len(body) + len(chunk) > _MAX_BYTES:
            raise UpstreamError("too_large")
        body.extend(chunk)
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


class Upstream:
    def __init__(self, base_url: str, token: str, *, legacy: bool = False):
        self._url = _origin(base_url)
        if not isinstance(token, str) or not re.fullmatch(r"[!-~]+", token):
            raise ValueError("invalid Host token")
        self._token = token
        self._reads = _READS | _LEGACY if legacy is True else _READS

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self._url,
            headers={
                "Authorization": f"Bearer {self._token}",
                "Accept": "application/json",
                "Accept-Encoding": "identity",
            },
            timeout=httpx.Timeout(5.0, connect=2.0),
            follow_redirects=False,
            trust_env=False,
        )

    async def fetch(self) -> dict:
        data = dict.fromkeys(_READS | _LEGACY)
        errors = {key: "retired" for key in _LEGACY if key not in self._reads}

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

        async with self._client() as client:
            await asyncio.gather(*(read(k, p) for k, p in self._reads.items()))
        return {**data, "errors": errors}

    async def maintenance(self, enabled: bool) -> bool:
        if not isinstance(enabled, bool):
            raise UpstreamError("invalid_request")
        async with self._client() as client:
            result = await _request(client, "/api/admin/maintenance", enabled=enabled)
        if (
            not isinstance(result, dict)
            or "error" in result
            or not isinstance(result.get("enabled"), bool)
        ):
            raise UpstreamError("invalid_response")
        return result["enabled"]
