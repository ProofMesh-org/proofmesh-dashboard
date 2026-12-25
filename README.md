# proofmesh-dashboard

Admin dashboard and specialized management features for ProofMesh.

当前版本（V1.2）：**独立的、只读的 ProofMesh 管理面板**——Python 标准库单服务 + 单页 HTML，不修改 Host、不写数据库、不耦合 `proofmesh-web`。
监控类功能由 `ProofMesh-observability` 承接；本仓库负责「管理端」的可视化与数据查看。

![管理视图渲染效果（mock 数据）](docs/preview-admin-view-mock.png)

> 上图是「管理视图」用 mock 数据渲染的效果；真实数据需配置 PM 管理员只读令牌。

## 特性

- **5 个页签**：总览 / 验证池 / 任务 / 动态 / 管理视图。
- **总览**：8 张关键指标卡（任务总数、开放节点、已验证叶子、验证通过率、Host 版本、在线节点、在线 Verifier、暂停待审）、告警、任务分布环形图（SVG 扇区）、4 条趋势折线（在线节点 / 在线 workers / 已验证叶子 / 开放节点，浏览器 localStorage 最多 120 点）、Host 运行状态。
- **验证池**：在线 workers / 槽位 / 排队 / capacity alerts 卡片、各 lane 容量表（含上报状态徽标）、验证作业 jobs、队列等待、在线角色。
- **任务**：任务分布条、任务前缀分布（L-goldbach / L-erdos / …）、ready / catalogue_paused / dispatch off 等可做与阻断信息。
- **动态**：最近验证（run/tier/结果/耗时/task/node）、最近完成（结果/task/node/model/harness/tokens）。
- **管理视图**（需管理员仅读令牌）：reload_supported、deployment 表、maintenance、gateway、github、管理员工人表（全部 23+ 字段）、验证节点池 `/api/verifiers`（含 hardware、jobs_completed/failed、last_heartbeat_at）、健康事件、sync_health 等原始 JSON。
- **只读**：只发 GET；服务对 POST/PUT/PATCH/DELETE 一律 405 `{"error":"read_only"}`；不写生产库、不碰 Host 进程。
- **独立**：独立进程、默认仅监听 `127.0.0.1`；挂了只影响自己（「崩了别炸 host」）。

## 快速开始

前置：Python 3.10+、`curl` 在 PATH 中（出站请求用 curl；Windows 上 Python 自带 TLS 到 proofmesh 会握手超时）。

```bash
python pm_admin_panel.py --port 8790
# 浏览器打开 http://127.0.0.1:8790/
```

不带令牌即可看公开快照（`/api/runtime`、`/api/cluster/live?public=1`）。

### 管理员只读视图（可选）

把 PM 管理员令牌写入一个文件（已 `.gitignore` 忽略，别提交），或设环境变量：

```bash
# 方式 A：文件（一行，就是令牌）
python pm_admin_panel.py --port 8790 --token-file .token
# 方式 B：环境变量 PM_ADMIN_TOKEN / PROOFMESH_ADMIN_TOKEN
```

> 令牌只通过 stdin 配置传给 curl，不进命令行参数/进程列表；不落盘、不回显、不写日志。

### 参数

| 参数 | 默认 | 说明 |
|---|---|---|
| `--base` | `https://proofmesh.goldbach.tech` | ProofMesh 站点 |
| `--host` / `--port` | `127.0.0.1` / `8790` | 监听地址（默认只本机） |
| `--interval` | `20`（最小 5） | 取数缓存秒数 |
| `--token-file` | 无 | 读令牌文件，可重复 |
| `--token` | 无 | 不推荐（会进 argv）；优先 env/文件 |
| `--once` | — | 只取一次并打印摘要后退出（排障） |

## 数据源（全部只读 GET）

- 公开：`/api/runtime`、`/api/cluster/live?public=1`
- 有管理员令牌时：`/api/admin/overview`、`/api/verifiers`、`/api/admin/verifiers/health-events`、`/api/admin/goldbach`、`/api/admin/goldbach/catalogue`、`/api/goldbach/sync-health`、`/api/goldbach/reflux-congestion`、`/api/admin/settings`

### 口径提醒

- lane 的 `reported=false` 只是旧 verifier 池心跳视图，**不能**据此推出受信队列未上线。
- `sync-health` 目前可能全 0（适配器 SQLite → Host PG 未回流）；`reload_supported` 目前为 false。
- `deployment` 行来自 Host 内置配置行，不是完整部署信息。

## 文件

| 文件 | 说明 |
|---|---|
| `pm_admin_panel.py` | 服务（单文件，标准库；`page_html()` 按 mtime 读 `ui.html`） |
| `ui.html` | 单页 UI（内联 CSS/JS，无外部 CDN；改完刷新浏览器即可） |
| `run.bat` | Windows 一键启动 |
| `.gitignore` | 忽略 `.token`、`__pycache__` |
| `docs/preview-admin-view-mock.png` | 管理视图 mock 渲染预览 |

## 安全 / 边界

- 本面板**只读**：没有写操作，没有管理动作（令牌/邀请/公告/审核等写操作不在这里）。
- 不提交令牌、不在日志打印令牌。
- 默认仅本机监听；要对外开放需放在独立机器/反代与认证之后，且不要与 Host 同进程。

## Roadmap

- [ ] 用真实 PM 管理员令牌验证 `/api/admin/overview`、`/api/verifiers`、`sync-health` 的真实字段形状并校准字段映射
- [ ] 视需要补历史趋势持久化（当前仅浏览器 localStorage）
- [ ] 部署方式（独立主机/容器/反代）与访问控制
- [ ] 与 `ProofMesh-observability` 的数据源对接/分工
