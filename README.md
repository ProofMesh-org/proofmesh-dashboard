# ProofMesh 运维控制台

面向值班人员的独立管理端。一个进程同时提供 React 应用和 FastAPI 接口。首次运行使用合成数据，可以演练开启和关闭维护。接入 Host 时默认只读。

![演示数据下的运行概览](docs/overview-demo.png)

| 页面 | 能回答的问题 |
| --- | --- |
| 运行概览 | 自报 Token、累计编译时间、核验结果、队列和可用槽位有什么变化？ |
| 消费分析 | 哪些模型用量高？能否把 1 小时、6 小时、24 小时或 7 天的采样导出为 CSV？ |
| 验证池 | 当前有多少工作节点、在忙槽位和排队任务？哪些通道没有上报？ |
| 公告与设置 | 在「全局模型目录」点击「读取目录」，按模型 ID、别名或档位核对全局配置及条目版本。 |
| 运维工具 | 哪些数据源异常？维护开关是否允许操作？Host 是否确认了目标状态？ |
| 操作记录 | 控制台最近记录了哪些登录和维护操作，哪些结果仍待核对？ |

这是分批迁移的第一阶段。[迁移矩阵](docs/MIGRATION.md) 逐项说明原有七个页签、指标口径、前置条件和回退步骤。保留 `proofmesh-web` 的 `/admin`，其余管理工作和独立恢复入口仍在那里。[旧版退役说明](https://github.com/ProofMesh-org/proofmesh-dashboard/blob/9f0044b82f3f/README.md) 继续适用于 V1.2。`pm_admin_panel.py` 仍以状态码 2 退出。

## 本地演示

从仓库根目录运行。建议 Python 3.13、uv、Node.js 24 和 npm。前端编译产物由 FastAPI 同源提供。

```sh
uv sync --locked --python 3.13
npm --prefix web ci
npm --prefix web run build
uv run --locked uvicorn backend.app:create_app --factory --host 127.0.0.1 --port 8740 --no-access-log
```

在未设置控制台环境变量的终端打开 [http://127.0.0.1:8740](http://127.0.0.1:8740)。演示模式自动建立会话，使用内存数据库和合成历史，不访问 Host。重启即重置。更改前端后重新构建，后端改动需要重启。

## 接入流程

1. 先用授权的测试 Host 对账。将下表参数注入服务进程，仅向受信内网开放，通过 HTTPS 反向代理到回环地址。保留浏览器的 Host 和 Origin 以及 JSON 请求的 Content-Length。不要把凭据写入前端、构建变量、命令历史或仓库。
2. 用浏览器访问配置的控制台地址，输入独立控制台密码。比对同一时刻 Host 的计数、降级状态和维护标记。等待积累两个相邻有效采样后再检查增量。
3. 仅在确认备用恢复入口可用后，按迁移矩阵演练维护开关。真实写入会影响整个 Host。需要回退时，确认 Host 状态后将写入开关关闭并重启控制台。

| 变量 | 约定 |
| --- | --- |
| `PM_MODE` | 默认 `demo`，设为 `live` 才连接 Host |
| `PM_CONSOLE_ORIGIN` | 默认 `http://127.0.0.1:8740`，设置为浏览器实际使用的源，含非默认端口，无子路径。只有回环可使用 HTTP |
| `PM_HOST_URL` | live 必填，固定的 Host 源地址，不带路径、查询、用户信息。仅 HTTPS 或本机回环 HTTP |
| `PM_HOST_TOKEN` | live 必填，由密钥管理器提供具有所需权限的 Bearer 令牌值，避免多余权限 |
| `PM_CONSOLE_PASSWORD` | live 必填，16 至 256 字符，必须与 Host 令牌不同 |
| `PM_DB` | live 默认 `.state/ops.sqlite`。目录需可写且仅限运维进程访问。不同 Host 各用独立库 |
| `PM_ALLOW_MAINTENANCE` | live 默认禁写，设为 `1` 允许通过控制台发起运维写入，上游仍校验自己的权限 |
| `PM_POINTS_URL` | 可选，积分微服务源地址，例如 `http://127.0.0.1:8765`。仅 HTTPS 或本机回环 HTTP |
| `PM_POINTS_TOKEN` | 与 `PM_POINTS_URL` 配套设置，由密钥管理器提供积分服务管理令牌 |
| `PM_LEGACY_GOLDBACH` | 默认关闭。仅连接仍提供四个旧版读接口的 Host 时设为 `1` |

登录后打开「积分池与激励实验」，可读取 Host 计分模式、三池实时水位、近 24 小时或 7 天的流水，以及实验累计发分。设置 `PM_ALLOW_MAINTENANCE=1` 后，可按相同的会话权限切换 Host 计分模式、调整水位和实验策略。两个服务的令牌均由后端保存。

## 数据和操作边界

登录后，即使控制台为只读模式，也可按需查看全局模型目录。目录只从 Host 的 `GET /api/admin/model-tiers` 读取，不参与定时采样。页面不推断成员实际档位、条目来源或审计历史。旧版 Host 返回 404 或 405 时，目录提示暂不可用，原有设置和监控仍可单独查看。

- `backend/upstream.py` 仅访问固定路径，不跟随重定向。默认并行读取集群 live、管理员 overview、验证池、settings 和 runtime。单源失败单独标记。`metrics.py`、`tools.py` 对允许的字段做投影，浏览器不接收上游原始响应或 Host 凭据。
- 每 30 秒采集。SQLite 按秒保留最近 7 天的汇总值，操作记录最多 50 条且同样按 7 天过期。分模型表显示当前累计快照，时间范围只影响趋势与导出。探索用量已包含在自报总量中，无法据此开具费用账单。缺测、计数回退以及浏览器无法安全表示的整数不产生虚构增量。
- 宿主机网络费用仅在有有效观测时长时展示。窗口流量和时长按窗口内相邻原始样本累加，跳过网卡切换、计数器缺失或回退的区间。均值按总流量除以有效时长计算，峰值和 P95 取各有效区间的速率，按未舍入值向上选整 Mbps 档位。趋势图每个时间桶只显示最后一个样本，短时峰值可能不在图上。
- 单进程、单操作员。会话在内存中存活 8 小时，重启清空。写入要求同源、会话和 CSRF。维护开关额外校验预期状态和确认词，计分模式切换使用 Host 返回的版本。切换前后回读，遇到未知结果先核实。不要同时从两个后台操作同一开关。
- 当前记录用于排障，无法提供多人身份归因或不可篡改的合规审计。多人共用之前需要接入个人身份、权限分层和独立持久审计。请保持单个 Uvicorn worker，避免多进程会话分离和重复采样。

## 检查

```sh
uv run --locked python -B -m unittest discover
uv run --locked ruff check backend tests
uv run --locked ruff format --check backend tests
npm --prefix web test
npm --prefix web run build
npm --prefix web run test:e2e
```

最后一项需要本机安装 Chrome，可用 `CHROME_PATH` 指定可执行文件。浏览器用例会从根目录的 `.venv` 启动临时演示服务，可用 `PM_TEST_PYTHON` 指定其他解释器。覆盖三种视口、趋势交互、筛选、CSV、维护开关和操作记录。测试仅使用演示或模拟上游。
