from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from .upstream import Upstream, UpstreamAPIError

Mode = Literal["legacy", "microservice"]
PoolId = Literal["solve_pool", "compute_pool", "experiment_pool"]
Policy = Literal["legacy_v1", "boost_dynamic_v1", "hybrid_blend"]
Identifier = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)
]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)


class ScoringMode(Input):
    scoring_mode: Mode
    expected: int | None = None


class Cohort(Input):
    policy: Policy
    members: list[Identifier] = Field(min_length=1, max_length=5)


class TaskSlice(Input):
    policy: Policy
    task_id: Identifier
    node_id: Identifier | None = None


class PoolAdjustment(Input):
    pool_id: PoolId
    idempotency_key: str = Field(max_length=256, pattern=r"^[^\x00\s][^\x00]*$")
    delta: float | None = None
    refill_per_hour: float | None = Field(None, ge=0)


class PolicyUpdate(Input):
    expected_policy_epoch: Identifier | None = None
    active_mode: Policy | None = None
    shadow_policies: list[Policy] | None = Field(None, max_length=3)
    cohorts: list[Cohort] | None = Field(None, max_length=20)
    task_slices: list[TaskSlice] | None = Field(None, max_length=100)
    pool_adjustments: list[PoolAdjustment] | None = Field(None, max_length=3)


class PointsUpstream(Upstream):
    async def _points(self, method, path, payload=None):
        try:
            return await self._call(method, path, payload)
        except UpstreamAPIError as exc:
            if exc.status == 504:
                raise UpstreamAPIError(504, "积分服务超时，请刷新核对状态") from None
            if exc.status == 502:
                raise UpstreamAPIError(502, "积分服务不可用或响应异常") from None
            raise

    async def pools(self):
        return await self._points("GET", "/admin/v1/pools")

    async def ledger(self, pool_id: PoolId, hours: int):
        return await self._points(
            "GET", f"/admin/v1/pools/{pool_id}/ledger?hours={hours}&limit=250"
        )

    async def experiments(self):
        return await self._points("GET", "/admin/v1/experiments")

    async def update_policy(self, payload):
        return await self._points("POST", "/admin/v1/policy", payload)


def scoring_status(payload):
    mode = payload.get("scoring_mode")
    version = payload.get("scoring_mode_version")
    return {
        "scoring_mode": mode if mode in ("legacy", "microservice") else None,
        "scoring_mode_version": version if type(version) is int else None,
        "points_service_configured": payload.get("points_service_configured") is True,
    }
