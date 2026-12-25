# ProofMesh 管理后台分阶段迁移

首批由独立的 Python + React 控制台承接汇总监控、部分只读诊断、维护开关与本地操作记录。保留 `proofmesh-web` 的 `/admin` 作为其余管理功能和维护恢复的入口。下列验收项供切换前逐项核查，未据此认定任何站点已上线或验收通过。

## 核对基线

| 公开仓库与版本 | 核对位置 | 用途 |
| --- | --- | --- |
| `proofmesh-dashboard@e3369a3` | `README.md`、`pm_admin_panel.py` 的 `build_summary`、`ui.html` | V1.2 的五页只读面板，按 Git 历史查看 |
| `proofmesh-dashboard@9f0044b` | `pm_admin_panel.py`、`test_pm_admin_panel.py` | 旧入口只提示迁移并退出 2。保留弃用桩，不恢复旧代理、启动脚本或匿名 `/api/status` |
| `proofmesh-web@c53113b` | `src/pages/AdminPage.tsx`、`src/features/admin/*Tab.tsx`、`src/api/{config,endpoints}.ts`、`src/core/session.tsx` | 七个管理页签、可见条件、实际请求方法与参数 |
| `ProofMesh@7dedcf8d` | `rust/crates/pm-router/src/{registration,middleware,routes/*}.rs`、`pm-service/src/auth/mod.rs` | Host 的路由注册、退役响应、维护豁免与鉴权。以下 Rust 路径均相对 `rust/crates/` |

历史说明曾将 Goldbach 路由列为可用。当前 Host 源码已明确退役这些路径。迁移时先对照目标版本的路由注册和能力清单，再核对实际返回。前端仍保留的页签、历史预览图和演示数据都不能证明服务可用。

## 迁移矩阵

表内路径均为 Host 接口。浏览器只访问新控制台的同源接口，Host 凭据保留在 Python 服务端。

| 原入口 | 读取与写入边界 | 首批交付与后续去向 |
| --- | --- | --- |
| 总览与运维 `overview` | GET `/api/runtime`、`/api/cluster/live?omit=tasks_summary`、`/api/admin/overview`。仅维护开关可 POST `/api/admin/maintenance` | 汇总模型 Token 用量、编译耗时、验证、任务、容量、告警与趋势。操作记录只覆盖新控制台，不代表 Host 全局审计 |
| 成员令牌 `access` | GET `/api/admin/tokens`，POST `/api/admin/tokens/{id}/trust` 或 `…/revoke` | 留在原站。后续先区分查看、授信和撤销权限，明确撤销后无法靠切回页面恢复 |
| 公告与设置 `config` | GET `/api/admin/settings`。公告来自总览或 GET `/api/site-notices`。原站可 POST 设置、`/api/admin/notices` 和 `…/revoke` | 只显示选定设置摘要。配置写入须保留 `key/expected/value` 版本校验。公告发布、撤回与模型分层重载均未开放 |
| 验证节点 `verifiers` | GET `/api/verifiers` 需身份验证，原站另合并总览的 `live.workers` | 只展示池、通道、作业和可用的构建汇总。成员、硬件、节点明细留在原站。旧健康事件流与手动冷却已退役 |
| GitHub 团队 `github` | 原站搜索也用 POST `/api/admin/github`，`action=search`。角色变更与移除使用同一路径的 `roles` 和 `remove` | 留在原站。将来若迁移查询，单独限制动作和返回字段，禁止把整个 POST 接口当成只读查询 |
| Goldbach 同步 `goldbach` | 当前 Host 对 `/api/admin/goldbach` 及所有子路径、GET/HEAD `/api/goldbach/{sync-health,reflux-congestion,task-breaker}` 返回 404 `route_retired` | 默认跳过。兼容旧站仅限计划和三项诊断摘要。目录、缺口详情、建题及策略写入未迁移。独立适配器需另核对地址、身份与契约 |
| 归属更正 `attribution` | GET `/api/admin/nodes/{id}`，POST `…/contributor` | 留在原站。迁移前须保留节点状态检查、原因、原归属 `expected_contributor`、冲突后重读及 Host 审计编号 |

V1.2 的总览和验证池按上述汇总迁移。任务页只取聚合数，前缀、可做性和暂停明细未迁移。动态页的近期验证与完成明细不写入操作记录。管理视图只保留选定诊断项，不透传原始 JSON。浏览器旧趋势数据不导入新库。

## 访问条件与退役处理

- **身份分层。** 原站通过健康信息识别管理员。Host 的 `authorize_admin` 最终要求已认证的 `admin` 或无成员 ID 的 Host `planner` 凭据。普通成员 Planner 不具备该权限。新控制台会话、允许写入的本地配置、Host 授权分别核验。共用服务端凭据时，本地记录不能证明实际操作人的 Host 身份。
- **读取边界。** 站点允许公开看板时可匿名读取 runtime 和公开 live。即使带 `public=1`，Host 仍按身份决定是否脱敏。带管理员凭据的快照按私有数据处理。只输出明确选定的统计字段，错误只保留安全状态码。401/403 不应触发匿名重试或放宽权限。
- **能力门禁。** 原站读取 `/api/web/bootstrap`，Host 的 `/api/runtime` 也提供 `capabilities`。`admin-control` 控制管理路由注册。`/api/verifiers` 随 `cluster-live` 注册，原站有能力清单时还要求 `verifiers`，缺清单时兼容老站。新控制台并行读取五个固定来源，未复用原站的页签门禁。能访问路径不足以证明验证池已接通。
- **旧站兼容。** 原站仅在声明 `goldbach`、`goldbach-admin` 之一，或同时有 `admin-control` 和至少一项 `sync-health`、`reflux-congestion`、`task-breaker` 时显示对应页签。新控制台默认禁用旧站请求，只有核实目标支持对应接口后才启用兼容读取。不要转发 Host 令牌到其他服务。旧 `/api/admin/verifiers/health-events` 未注册，禁止继续轮询，也不要假设所有 404 都是 `route_retired`。

## 指标对账

使用同一时刻的固定样本核对，先区分累计值、当前状态和缺测。新控制台时间为 UTC Unix 秒。历史取每个时间桶的最后一次采样，选择 1、6、24 或 168 小时只改变观察窗口。SQLite 随写入按最新记录时间清理七天前的样本与审计，审计最多保留最近 50 条。

| 指标 | Host 字段与核对规则 |
| --- | --- |
| 模型 Token 用量 | live 的 `tokens.self_reported_total` 已包含探索事件。输入、输出来自会话，探索来自事件，三个分项不能反推总额。模型取 `leaderboards.models`，不用排行榜可见行重算总量。自报值不作为计费凭据 |
| 验证与耗时 | **live 内部** `runtime.verify_runs_total`、`verify_runs_passed` 与 `total_compile_seconds` 来自 `verifications` 的记录数、成功数与 `sum(duration_ms)/1000`。累计耗时可超过自然经过时间。不要把 `/api/runtime` 的版本信息、最近几次验证或作业状态计数当成这些累计量 |
| 成果与任务 | `outcomes.verified_leaves` 为已验证叶子，验证通过次数可多次对应同一节点。`outcomes.tasks_active` 统计 ACTIVE 状态，调度开启、存在可做节点还需另查 |
| 在线与容量 | `online.total_nodes` 已含在线验证工作节点。池总槽位与忙碌槽位取 `online.verifiers`，同一节点可支持多个通道，不能跨通道相加。通道 `reported=false` 表示没有相应上报依据 |
| 排队与耗时分位数 | `queued.count` 与 `jobs.QUEUED` 可来自同一池级队列，只计一次。`queue_reported=false` 时通道的 0 为占位。等待时长取 `queue_wait_ms.p95`，单位毫秒，不能用工作节点执行耗时替代 |
| 配置与缺测 | `config.reload_supported` 与 `tier_reload_supported` 为两个开关，`deployment` 只含预设配置行。缺测留空。Host 未接通外部池时也可能返回全零结构。汇总指标在 `total_workers=0` 时将在线工作节点和槽位视为未知，诊断项的原始计数仍需结合服务状态判断 |

对账依据见 `pm-data/src/repo/cluster.rs` 的 `TOTALS`、`pm-service/src/live/{snapshot,contribution,verifiers}.rs`、`pm-service/src/live/verifiers/capacity.rs` 和 `pm-host/src/wiring/admin.rs`。

## 分阶段验收与回退

1. **离线验证。** 使用合成数据和模拟上游。覆盖缺字段、真实零、超大整数、局部超时、401/403、退役路由及普通 503。计数超过 JavaScript 安全整数范围时，用原始 JSON 与 Python 整数核对，避免凭图表读数逐位对账。用含虚构敏感标记的样本检查浏览器响应、错误和 SQLite。确认缺测无补零，演示数据不混入真实历史，旧入口保持弃用。
2. **只读并行。** 在获准的测试环境关闭写入，按上表与原站对账。查看不同时间窗口、空历史、重启后历史和服务降级。确认默认不访问已退役路径，任一来源失败时其他来源仍可读。出现权限异常、数据外泄或无法解释的差异时暂停切换。
3. **维护开关演练。** 先确认原站管理员恢复入口可用，再在隔离环境验证。缺会话、缺 CSRF、只读、确认词错误或预期状态过期时不得向 Host 写入。新接口 `POST /api/maintenance` 校验 `expected`、`confirmation` 与目标值，向 Host 只发 `{"enabled":true}` 或 `{"enabled":false}`。Host 没有对应的原子版本条件，避免两套控制台同时操作。结果与目标不符或超时先核实，禁止盲目重发。
4. **恢复演练。** 开启后，本控制台依赖的所有 Host GET 均可返回 503 `host_maintenance`。仅将该明确错误或可信开关状态作为维护证据。普通 503 不得推断为开启。验证重启控制台后仍可经管理员 POST 关闭维护，重新读取总览确认已关闭，再检查采集与操作记录。
5. **回退。** 先冻结新控制台写入，核实最近一次操作与切换前状态。若演练开启的维护仍未恢复，由管理员通过原站 `/admin` 的维护恢复入口关闭并复查。原本就在维护中的站点保持原状态。将入口切回原站，停止新采集，保留受限的本地审计与采样库。停止进程或恢复本地数据库都不会撤销 Host 变更。后续各页签按同样步骤单独验收，未通过的继续使用原站。
