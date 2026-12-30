import { useMemo, useState, type ReactNode } from 'react'
import {
  Activity,
  Bell,
  Blocks,
  Clock3,
  Cpu,
  History,
  KeyRound,
  Layers,
  ListOrdered,
  LockKeyhole,
  Network,
  Search,
  Server,
  SlidersHorizontal,
  Wrench,
} from 'lucide-react'
import { fmtTime } from './api'
import { HostProbePanel } from './HostProbePanel'
import type { OpsSummary, Overview, Session, WorkerRow } from './types'
import './operations.css'

const number = new Intl.NumberFormat('zh-CN')
function count(value: number | null | undefined) {
  if (value == null || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER) return '—'
  return number.format(value)
}

const jobStates = new Map([
  ['QUEUED', '排队中'],
  ['CLAIMED', '已领取'],
  ['DONE', '已完成'],
  ['FAILED', '失败'],
  ['FAILED_ENV', '环境故障'],
  ['FAILED_RESOURCE', '资源不足'],
  ['FAILED_TRANSPORT', '传输失败'],
  ['EXPIRED', '已过期'],
])

const buildStates = new Map([
  ['READY', '就绪'],
  ['OK', '成功'],
  ['DONE', '已完成'],
  ['BUILDING', '构建中'],
  ['PENDING', '等待中'],
  ['FAILED', '失败'],
  ['ERROR', '错误'],
  ['UNKNOWN', '未知'],
])

function BuildState({ status }: { status: string }) {
  const tone = ['READY', 'OK', 'DONE'].includes(status)
    ? 'ok'
    : ['FAILED', 'ERROR'].includes(status)
      ? 'bad'
      : ''
  return (
    <span className={`tag ${tone}`} title={status}>
      {buildStates.get(status) ?? status}
    </span>
  )
}

function Table({ name, headings, children }: { name: string; headings: string[]; children: ReactNode }) {
  return (
    <div className="table-scroll">
      <table className="data-table" aria-label={name}>
        <thead>
          <tr>
            {headings.map((label) => (
              <th scope="col" key={label}>
                {label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  )
}

function isCooling(w: WorkerRow) {
  if (w.health_status === 'COOLDOWN' && w.cooldown_reason !== 'PRINCIPAL') return true
  return typeof w.cooldown_until === 'number' && w.cooldown_until * 1000 > Date.now()
}

export function Fleet({ data, ops, demo }: { data: Overview; ops?: OpsSummary; demo?: boolean }) {
  const { metrics, capacity, jobs, builds } = data.snapshot
  const { busy, slots } = metrics
  const hasRatio = busy != null && slots != null && Number.isSafeInteger(busy) && Number.isSafeInteger(slots) &&
    slots > 0 && busy >= 0 && busy <= slots
  const [workerSearch, setWorkerSearch] = useState('')
  const [showUnreported, setShowUnreported] = useState(false)

  const workers = ops?.workers ?? []
  const needle = workerSearch.trim().toLowerCase()
  const [workerPage, setWorkerPage] = useState(1)
  const filteredWorkers = useMemo(() => workers.filter(
    (w) =>
      !needle ||
      [w.worker_id, w.display_name, w.member_id, w.status].some(item =>
        typeof item === 'string' && item.toLowerCase().includes(needle)),
  ), [workers, needle])
  const workerPages = Math.max(1, Math.ceil(filteredWorkers.length / 25))
  const page = Math.min(workerPage, workerPages)

  const reportedCapacity = capacity.filter((r) => r.workers != null || r.free != null || r.queued != null)
  const visibleCapacity = showUnreported || !reportedCapacity.length ? capacity : reportedCapacity
  const hiddenTiers = capacity.length - reportedCapacity.length
  const perf = ops?.pool_perf
  const leases = ops?.activity.leases ?? []

  return (
    <div className="stack ops-fleet">
      <dl className="panel ops-stats numeric">
        <div>
          <dt>
            <Server size={16} />
            在线验证节点
          </dt>
          <dd>{count(metrics.workers)}</dd>
        </div>
        <div>
          <dt>
            <Cpu size={16} />
            占用槽位 / 总量
          </dt>
          <dd>
            {count(busy)} <small>/ {count(slots)}</small>
          </dd>
          {hasRatio && <meter aria-label="槽位占用" value={busy} max={slots} />}
        </div>
        <div>
          <dt>
            <ListOrdered size={16} />
            排队作业
          </dt>
          <dd>{count(metrics.queued)}</dd>
        </div>
        <div>
          <dt>
            <Clock3 size={16} />
            排队等待 P95
          </dt>
          <dd>
            {count(metrics.p95_ms)} {metrics.p95_ms != null && <small>毫秒</small>}
          </dd>
        </div>
      </dl>

      {perf && (
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Activity size={17} />
              验证池运行性能（外部 Verifier 近期窗口）
            </h2>
            <div className="wb-tags">
              {Object.entries(perf.attempt_classes ?? {}).map(([cls, n]) => (
                <span key={cls} className={`tag ${cls === 'passed' ? 'ok' : ''}`}>
                  {cls}: {count(n)}
                </span>
              ))}
            </div>
          </div>
          <div className="wb-strip numeric">
            <div className="wb-stat">
              <small>单次编译耗时 P50 / P95</small>
              <b>
                {perf.attempt_p50_ms != null ? `${(perf.attempt_p50_ms / 1000).toFixed(1)}s` : '—'} /{' '}
                {perf.attempt_p95_ms != null ? `${(perf.attempt_p95_ms / 1000).toFixed(1)}s` : '—'}
              </b>
            </div>
            <div className="wb-stat">
              <small>峰值内存 P50 / P95</small>
              <b>
                {perf.rss_p50_mb != null ? `${(perf.rss_p50_mb / 1024).toFixed(2)}GB` : '—'} /{' '}
                {perf.rss_p95_mb != null ? `${(perf.rss_p95_mb / 1024).toFixed(2)}GB` : '—'}
              </b>
            </div>
            <div className="wb-stat">
              <small>峰值内存 Max</small>
              <b>{perf.rss_max_mb != null ? `${(perf.rss_max_mb / 1024).toFixed(2)} GB` : '—'}</b>
            </div>
            <div className="wb-stat">
              <small>副本结论冲突</small>
              <b>{count(perf.quorum_conflicts)}</b>
            </div>
          </div>
        </section>
      )}

      <section className="panel">
        <div className="panel-head">
          <h2>
            <Server size={17} />
            验证节点明细
            {ops && <span className="tag" role="status">{filteredWorkers.length} / {workers.length} 台</span>}
          </h2>
          <label className="search">
            <Search size={16} />
            <input
              type="search"
              aria-label="本地筛选已上报的验证节点，按节点 ID、成员或状态查找"
              placeholder="本地筛选节点 / 成员 / 状态"
              value={workerSearch}
              onChange={(e) => { setWorkerSearch(e.target.value); setWorkerPage(1) }}
            />
          </label>
        </div>
        {filteredWorkers.length ? (
          <div className="table-scroll">
            <table className="data-table" aria-label="验证节点明细">
              <thead>
                <tr>
                  <th>节点 / 成员</th>
                  <th>状态与授权</th>
                  <th>版本 / 环境</th>
                  <th>槽位 / 作业</th>
                  <th>回执 / 蜜罐 / 故障</th>
                  <th>健康 / 最近心跳</th>
                </tr>
              </thead>
              <tbody>
                {filteredWorkers.slice((page - 1) * 25, page * 25).map((w) => {
                  const cooling = isCooling(w)
                  return (
                    <tr key={w.worker_id}>
                      <td>
                        <strong>{w.display_name || w.worker_id}</strong>
                        {w.display_name && <span className="wb-cell-sub">{w.worker_id}</span>}
                        {w.member_id && <span className="wb-cell-sub">成员 {w.member_id}</span>}
                      </td>
                      <td>
                        <div className="wb-tags">
                          {w.quarantined ? (
                            <span className="tag bad">已熔断隔离</span>
                          ) : (
                            <span className={`tag ${w.status === 'ONLINE' ? 'ok' : ''}`}>
                              {w.status === 'ONLINE' ? '在线' : w.status || '状态未上报'}
                            </span>
                          )}
                          <span className={`tag ${w.trusted ? 'ok' : ''}`}>
                            {w.trusted === true ? '可信' : w.shared_drafts ? '共享草稿' : w.trusted === false ? '草稿' : '授信未知'}
                          </span>
                          {!w.quarantined && w.trusted && (
                            <span className={`tag ${!w.probe_pending && w.trusted_dispatch ? 'ok' : ''}`}>
                              {w.probe_pending ? '待自检' : w.trusted_dispatch === true ? '允许正式派单' :
                                w.trusted_dispatch === false ? '暂停正式' : '正式派单未知'}
                            </span>
                          )}
                        </div>
                      </td>
                      <td>
                        <code>{w.worker_version || '—'}</code>
                        <span className="wb-cell-sub">
                          {w.environment_id || w.backend} {w.capability ? `· ${w.capability}` : ''}
                        </span>
                      </td>
                      <td className="numeric">
                        {count(w.active_jobs)} / {count(w.max_concurrency)}
                        <span className="wb-cell-sub">上报可用 {count(w.available_slots)}</span>
                      </td>
                      <td className="numeric">
                        {w.verification_checks != null
                          ? `回执 ${count(w.verification_checks)} · 故障 ${count(w.environment_faults)}`
                          : `完成 ${count(w.jobs_completed)} · 失败 ${count(w.jobs_failed)}`}
                        {(w.canary_passed != null || w.canary_failed != null) && (
                          <span className="wb-cell-sub">
                            蜜罐 {count(w.canary_passed)} 通过 / {count(w.canary_failed)} 失败
                          </span>
                        )}
                      </td>
                      <td>
                        {w.quarantined ? (
                          <span className="tag bad">{w.quarantine_reason || '已隔离'}</span>
                        ) : (
                          <span className={`tag ${cooling ? 'bad' : w.health_status === 'HEALTHY' ? 'ok' : ''}`}>
                            {cooling ? `冷静中 ${w.cooldown_reason || ''}` : w.health_status || '健康状态未上报'}
                          </span>
                        )}
                        <span className="wb-cell-sub">{fmtTime(w.last_heartbeat_at)}</span>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">{!ops ? '运维摘要不可用，无法确认节点明细' : workers.length ? '已加载的节点中没有匹配项' : '本次摘要未返回验证节点明细'}</div>
        )}
        {workerPages > 1 && (
          <div className="row ops-note" role="group" aria-label="节点明细分页">
            <span className="subtle" role="status">第 {page} / {workerPages} 页</span>
            <button type="button" className="btn sm" disabled={page <= 1} onClick={() => setWorkerPage(page - 1)}>上一页</button>
            <button type="button" className="btn sm" disabled={page >= workerPages} onClick={() => setWorkerPage(page + 1)}>下一页</button>
          </div>
        )}
      </section>

      <div className="grid-two">
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Layers size={17} />
              验证容量
            </h2>
            {hiddenTiers > 0 && reportedCapacity.length > 0 && (
              <button type="button" className="btn sm" onClick={() => setShowUnreported((v) => !v)}>
                {showUnreported ? '仅看已上报档位' : `显示未上报 (${hiddenTiers})`}
              </button>
            )}
          </div>
          {visibleCapacity.length ? (
            <>
              <Table name="各档位验证容量" headings={['档位', '节点', '空闲槽位', '排队']}>
                {visibleCapacity.map((row) => (
                  <tr key={row.tier}>
                    <td>{row.tier}</td>
                    <td>{count(row.workers)}</td>
                    <td>{count(row.free)}</td>
                    <td>{count(row.queued)}</td>
                  </tr>
                ))}
              </Table>
              <p className="subtle ops-note">各档位可能共用槽位，不能直接相加。“—”表示未上报。</p>
            </>
          ) : (
            <div className="empty">暂无档位容量数据</div>
          )}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Activity size={17} />
              验证队列（近期窗口）
            </h2>
          </div>
          {jobs.length ? (
            <Table name="验证作业状态" headings={['作业状态', '作业数']}>
              {jobs.map(({ state, count: n }) => (
                <tr key={state}>
                  <td>
                    <span className={state?.startsWith('FAILED') ? 'ops-failure' : ''}>
                      {jobStates.get(state) ?? (state || '状态未上报')}
                    </span>{' '}
                    <code className="subtle">{state}</code>
                  </td>
                  <td>{count(n)}</td>
                </tr>
              ))}
            </Table>
          ) : (
            <div className="empty">暂无作业状态数据</div>
          )}
        </section>
      </div>

      <HostProbePanel refreshTick={data.snapshot.at} demo={demo} />

      {leases.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h2>
              <KeyRound size={17} />
              活跃队列租约
              <span className="tag">{leases.length} 条</span>
            </h2>
          </div>
          <div className="table-scroll">
            <table className="data-table" aria-label="活跃队列租约">
              <thead>
                <tr>
                  <th>队列 / 资源</th>
                  <th>持有者</th>
                  <th>到期时间</th>
                </tr>
              </thead>
              <tbody>
                {leases.map((l, i) => (
                  <tr key={`${l.queue}-${i}`}>
                    <td>
                      <code>{l.queue || '—'}</code>
                    </td>
                    <td>{l.holder || '—'}</td>
                    <td className="numeric">{fmtTime(l.expires_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {builds.length > 0 && (
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Blocks size={17} />
              模块构建
            </h2>
          </div>
          <Table name="模块构建" headings={['模块', '状态', '尝试次数', '等待作业']}>
            {builds.map((row, index) => (
              <tr key={`${row.module}-${index}`}>
                <td>
                  <code>{row.module}</code>
                </td>
                <td>
                  <BuildState status={row.status} />
                </td>
                <td>{count(row.attempts)}</td>
                <td>{count(row.waiting)}</td>
              </tr>
            ))}
          </Table>
        </section>
      )}
    </div>
  )
}

export const serviceNames = new Map([
  ['live', '集群快照'],
  ['overview', '管理概览'],
  ['pool', '验证池'],
  ['settings', '部署设置'],
  ['runtime', '运行环境'],
  ['goldbach', 'Goldbach 计划'],
  ['health', '同步健康度'],
  ['reflux', '回流拥塞'],
  ['breaker', '任务熔断'],
])
export const serviceStates = new Map([
  ['ok', '可用'],
  ['unavailable', '不可用'],
  ['retired', '已退役'],
  ['invalid_response', '响应异常'],
  ['too_large', '响应过大'],
  ['timeout', '超时'],
  ['host_maintenance', '维护中'],
])
const alertsByCode = new Map([
  ['VERIFIER_QUORUM_CONFLICT', '验证副本结论冲突，需复核'],
  ['MODULE_BUILD_PENDING', '作业正在等待模块构建'],
  ['WORKER_OUTDATED', '验证节点有可用更新'],
  ['PENDING_REPLAN_PROPOSALS', '重拆提案等待审批'],
  ['VERIFIER_CAPACITY', '验证池空闲槽位偏少'],
  ['VERIFIER_CAPACITY_EXHAUSTED', '部分验证档位已无空闲槽位'],
  ['VERIFIER_BACKLOG', '验证作业积压'],
  ['EXPIRING_LEASES', '部分节点租约即将到期'],
  ['NEEDS_REPLAN', '有节点等待重新规划'],
  ['MAINTENANCE', '主机已开启维护模式'],
])

export function alertLabel(code: string) {
  return alertsByCode.get(code) ?? '集群提醒'
}

type ToolsProps = { data: Overview; ops?: OpsSummary; session: Session; maintenanceBlocked?: string; onChange: (enabled: boolean) => void }

export function Tools({ data, ops, session, maintenanceBlocked, onChange }: ToolsProps) {
  const { maintenance, services, alerts } = data.snapshot
  const writable = session.authenticated && session.writable && !!session.csrf
  const known = typeof maintenance === 'boolean'
  const live = services.find((s) => s.key === 'live')?.status === 'ok'
  const activeServices = services.filter((s) => s.status !== 'retired')
  const visibleTools = data.tools.filter((t) => t.key !== 'goldbach' || activeServices.length > 5)
  const alertRows = ops?.alerts?.length
    ? ops.alerts
    : alerts.map((a) => ({ code: a.code, severity: a.severity, message: null as string | null }))

  return (
    <div className="stack ops-tools">
      <section className="panel ops-maintenance">
        <div>
          <h2>
            <Wrench size={17} />
            维护模式
            <span className={`tag ${!known ? '' : maintenance ? 'bad' : 'ok'}`}>
              {!known ? '未知' : maintenance ? '已开启' : '已关闭'}
            </span>
          </h2>
          <p className="subtle" id="maintenance-info">
            {!known
              ? '无法确认当前状态，已禁止切换。'
              : session.mode === 'demo'
                ? '演示操作只会改变模拟状态。'
                : '作用于当前连接的整站 Host。维护期间大部分 API 与 MCP 请求将被拒绝，恢复时请关闭维护模式。'}
            {!writable && ' 当前会话为只读。'}
            {maintenanceBlocked && <strong className="ops-failure"> {maintenanceBlocked}</strong>}
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={!known || !writable || !!maintenanceBlocked}
          aria-describedby="maintenance-info"
          onClick={() => onChange(!maintenance)}
        >
          {!writable && <LockKeyhole size={15} />}
          {!known ? '维护状态未知' : maintenance ? '关闭维护模式' : '开启维护模式'}
        </button>
      </section>

      <div className="grid-two">
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Network size={17} />
              核心数据源状态
            </h2>
          </div>
          {activeServices.length ? (
            <dl className="ops-list ops-services">
              {activeServices.map(({ key, status }) => {
                const tone = status === 'ok' ? 'ok' : 'bad'
                return (
                  <div key={key}>
                    <dt>{serviceNames.get(key) ?? key}</dt>
                    <dd>
                      <span className={`tag ${tone}`}>{serviceStates.get(status) ?? status}</span>
                    </dd>
                  </div>
                )
              })}
            </dl>
          ) : (
            <div className="empty">暂无服务状态数据</div>
          )}
        </section>
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Bell size={17} />
              集群告警
            </h2>
          </div>
          {alertRows.length ? (
            <ul className="ops-list">
              {alertRows.map(({ code, severity, message }, i) => (
                <li key={`${code}-${i}`}>
                  <span>
                    {message || alertLabel(code)}
                    <code className="subtle">{code}</code>
                  </span>
                  <span
                    className={`tag ${severity === 'bad' ? 'bad' : severity === 'warn' ? 'ops-warn' : ''}`}
                  >
                    {severity === 'bad' ? '严重' : severity === 'warn' ? '警告' : '提示'}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <div className="empty">{live ? '当前快照未报告告警' : '集群快照不可用，无法确认告警'}</div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <h2>
            <SlidersHorizontal size={17} />
            运维摘要
          </h2>
          <span className="tag">只读</span>
        </div>
        {visibleTools.length ? (
          <div className="ops-summaries">
            {visibleTools.map(({ key, title, rows }) => (
              <section key={key}>
                <h3>{title}</h3>
                {rows.length ? (
                  <dl className="ops-list">
                    {rows.map(({ label, value }) => (
                      <div key={label}>
                        <dt>{label}</dt>
                        <dd>{value || '—'}</dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <div className="empty">暂无数据</div>
                )}
              </section>
            ))}
          </div>
        ) : (
          <div className="empty">暂无可用的运维摘要</div>
        )}
      </section>
    </div>
  )
}

const actions = new Map([
  ['maintenance.enable', '开启维护模式'],
  ['maintenance.disable', '关闭维护模式'],
  ['login', '登录'],
  ['logout', '退出登录'],
  ['task.policy', '修改任务策略'],
  ['proposal.approve', '批准重拆提案'],
  ['proposal.reject', '驳回重拆提案'],
  ['token.trust', '授予令牌可信算力'],
  ['token.untrust', '取消令牌可信算力'],
  ['token.revoke', '撤销成员令牌'],
  ['notice.publish', '发布公告 / 调度广播'],
  ['notice.revoke', '撤销公告'],
  ['setting.update', '修改运行时设置'],
  ['tiers.reload', '重载模型分层'],
  ['github.roles', '修改 GitHub 成员角色'],
  ['github.remove', '停用 GitHub 成员'],
  ['node.contributor', '更正节点归属'],
])
const results = new Map([
  ['success', '成功'],
  ['failed', '失败'],
  ['conflict', '状态冲突'],
  ['requested', '已请求'],
  ['unknown', '结果未知'],
])

export function AuditLog({ data }: { data: Overview }) {
  return (
    <section className="panel ops-audit">
      <div className="panel-head">
        <h2>
          <History size={17} />
          操作记录
        </h2>
        <span className="tag">仅本控制台</span>
      </div>
      <p className="subtle ops-note">本控制台仅保留近 7 天的记录，最多显示最近 50 条。维护请求与结果分行记录。共用操作员身份无法识别个人，业务变更请核对 Host 审计。</p>
      {data.audit.length ? (
        <Table name="本控制台操作记录" headings={['时间（UTC）', '操作', '操作者', '结果']}>
          {data.audit.map(({ at, action, actor, result }, index) => {
            const when = new Date(at * 1000)
            const stamp = Number.isFinite(at) && Number.isFinite(when.getTime()) ? when.toISOString() : null
            const tone =
              result === 'success' ? 'ok' : result === 'failed' || result === 'conflict' ? 'bad' : ''
            return (
              <tr key={`${at}-${index}`}>
                <td className="numeric">
                  {stamp ? <time dateTime={stamp}>
                    {stamp.slice(0, 10)} {stamp.slice(11, 19)}
                  </time> : '—'}
                </td>
                <td>{actions.get(action) ?? action}</td>
                <td>{actor === 'demo' ? '演示用户' : actor === 'operator' ? '共用操作员' : actor}</td>
                <td>
                  <span className={`tag ${tone}`}>{results.get(result) ?? result}</span>
                </td>
              </tr>
            )
          })}
        </Table>
      ) : (
        <div className="empty">本控制台还没有操作记录</div>
      )}
    </section>
  )
}
