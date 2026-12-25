"""Read-only projections. Only fixed labels and validated scalar values leave here."""

import re


def _object(value):
    return value if isinstance(value, dict) else {}


def _switch(value, on="开启", off="关闭"):
    if type(value) is bool:
        return on if value else off


def _count(value, unit="项"):
    # JSON booleans are not counters. These fields are at most u64.
    if type(value) is int and 0 <= value < 2**64:
        return f"{value:,} {unit}".rstrip()


def _size(value, unit="项"):
    if isinstance(value, list):
        return _count(len(value), unit)


def _seconds(value):
    if type(value) in (int, float) and 0 <= value < 2**63:
        return f"{int(value):,} 秒"


def _snapshot(data):
    # Legacy Host initializes scan-dependent counters to zero even before
    # the first scan. Live population and rolling 24h counts remain valid.
    scanned_at = data.get("scanned_at")
    if type(scanned_at) in (int, float) and scanned_at == 0:
        return {}, ("扫描状态", "尚无成功扫描")
    return data, ("距上次成功扫描", _seconds(data.get("scanned_age_seconds")))


def _mode(value):
    if value == "remote":
        return "远程"
    if value == "local":
        return "本地"


def tools(raw: dict) -> list[dict]:
    """Omit missing or malformed rows, including payloads marked as failed."""
    errors = _object(raw.get("errors"))
    cards = []

    def read(key):
        return {} if key in errors else _object(raw.get(key))

    def add(key, title, *fields):
        rows = [{"label": k, "value": v} for k, v in fields if v is not None]
        if rows:
            cards.append({"key": key, "title": title, "rows": rows})

    runtime = read("runtime")
    version = runtime.get("version")
    commit = runtime.get("commit")
    if not isinstance(version, str) or not re.fullmatch(
        r"v?[0-9]{1,6}(?:\.[0-9]{1,6}){2}(?:-(?:demo|mock|test|dev|rc\.?[0-9]{1,5}))?",
        version,
    ):
        version = None
    if not isinstance(commit, str) or not re.fullmatch(r"[0-9a-fA-F]{7,40}", commit):
        commit = None
    add(
        "runtime",
        "服务版本",
        ("Host 版本", version),
        ("构建提交", commit and commit[:8].lower()),
        ("接口能力", _size(runtime.get("capabilities"))),
        ("身份验证", _switch(runtime.get("auth_required"))),
        ("公开看板", _switch(runtime.get("public_dashboard"))),
        ("GitHub 登录", _switch(runtime.get("github_login"))),
    )

    setting = _object(read("settings").get("planner_can_create_tasks"))
    add(
        "settings",
        "运行配置",
        ("成员 Planner 建题", _switch(setting.get("value"))),
        ("启动时建题权限", _switch(setting.get("startup"))),
        ("运行时覆盖", _switch(setting.get("overridden"))),
        ("配置版本", _count(setting.get("version"), "")),
    )

    overview = read("overview")
    config = _object(overview.get("config"))
    github = _object(overview.get("github"))
    add(
        "overview",
        "管理概况",
        ("元认知监控", _switch(config.get("metacognition"))),
        ("配置持久化", _switch(config.get("persistent"))),
        ("配置热重载", _switch(config.get("reload_supported"), "支持", "不支持")),
        ("GitHub 申请记录", _size(github.get("requests"), "条")),
    )

    pool = read("pool")
    jobs = _object(pool.get("jobs"))
    add(
        "pool",
        "验证池",
        ("验证模式", _mode(pool.get("verifier_mode"))),
        ("在线节点", _count(pool.get("online_workers"), "个")),
        ("节点总数", _count(pool.get("total_workers"), "个")),
        ("排队作业", _count(jobs.get("QUEUED"))),
        ("已领取作业", _count(jobs.get("CLAIMED"))),
    )

    # Cutover-2B retired these Host routes. This is a local configuration
    # marker, not evidence that the external adapter is unhealthy.
    if all(
        errors.get(k) == "retired" for k in ("goldbach", "health", "reflux", "breaker")
    ):
        add(
            "goldbach",
            "Goldbach 接口",
            ("计划与同步", "Host 旧接口已停用"),
            ("回流与熔断", "Host 旧接口已停用"),
            ("独立适配器", "本面板未接入"),
        )
        return cards

    # Legacy Host schema before ProofMesh dd3bb2ef. Never display gap IDs,
    # account names, scan errors, suggested commands, or task records.
    plan = read("goldbach")
    mode = plan.get("mode")
    modes = {"disabled": "关闭", "before_submit": "提交前领取"}
    add(
        "goldbach",
        "Goldbach 计划",
        ("领取模式", modes.get(mode) if isinstance(mode, str) else None),
        ("提交格式", "源码" if plan.get("submit_format") == "source" else None),
        ("候选任务", _size(plan.get("candidates"))),
        ("预检通过", _size(plan.get("preflight_candidates"))),
    )

    health = read("health")
    snapshot, age = _snapshot(health)
    add(
        "health",
        "Goldbach 同步",
        age,
        ("上游未证明", _count(snapshot.get("open_gaps"))),
        ("本地缺失", _count(snapshot.get("missing_total"))),
        ("近 24 小时新增", _count(health.get("created_last_24h"))),
        ("近 24 小时停派", _count(health.get("paused_last_24h"))),
    )
    reflux = read("reflux")
    snapshot, age = _snapshot(reflux)
    add(
        "reflux",
        "Goldbach 回流",
        age,
        ("拥堵阈值", _seconds(reflux.get("threshold_seconds"))),
        ("拥堵记录", _size(snapshot.get("records"), "条")),
    )
    breaker = read("breaker")
    snapshot, age = _snapshot(breaker)
    population = _object(breaker.get("paused_population"))
    tripped = snapshot.get("tripped_tasks")
    add(
        "breaker",
        "Goldbach 熔断",
        age,
        ("触发熔断", _count(len(tripped)) if isinstance(tripped, dict) else None),
        ("暂停任务", _count(population.get("paused_total"))),
        ("实际运行", _count(population.get("truly_running_total"))),
    )
    return cards
