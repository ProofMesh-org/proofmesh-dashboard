import type { ReactNode } from 'react'
import {
  Activity,
  Bell,
  Blocks,
  Clock3,
  Cpu,
  History,
  Layers,
  ListOrdered,
  LockKeyhole,
  Network,
  Server,
  SlidersHorizontal,
  Wrench,
} from 'lucide-react'
import type { Overview, Session } from './types'
import './operations.css'

const number = new Intl.NumberFormat('zh-CN')
function count(value: number | null) {
  if (value == null || !Number.isFinite(value)) return '—'
  return value > Number.MAX_SAFE_INTEGER ? `≈${value.toExponential(3)}` : number.format(value)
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

export function Fleet({ data }: { data: Overview }) {
  const { metrics, capacity, jobs, builds } = data.snapshot
  const { busy, slots } = metrics
  const hasRatio = busy != null && slots != null && slots > 0 && busy >= 0 && busy <= slots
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

      <div className="grid-two">
        <section className="panel">
          <div className="panel-head">
            <h2>
              <Layers size={17} />
              验证容量
            </h2>
          </div>
          {capacity.length ? (
            <>
              <Table name="各档位验证容量" headings={['档位', '节点', '空闲槽位', '排队']}>
                {capacity.map((row) => (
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
              验证队列
            </h2>
          </div>
          {jobs.length ? (
            <Table name="验证作业状态" headings={['作业状态', '作业数']}>
              {jobs.map(({ state, count: n }) => (
                <tr key={state}>
                  <td>
                    <span className={state.startsWith('FAILED') ? 'ops-failure' : ''}>
                      {jobStates.get(state) ?? state}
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

      <section className="panel">
        <div className="panel-head">
          <h2>
            <Blocks size={17} />
            模块构建
          </h2>
        </div>
        {builds.length ? (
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
        ) : (
          <div className="empty">暂无模块构建记录</div>
        )}
      </section>
    </div>
  )
}

const serviceNames = new Map([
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
const serviceStates = new Map([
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

type ToolsProps = { data: Overview; session: Session; onChange: (enabled: boolean) => void }

export function Tools({ data, session, onChange }: ToolsProps) {
  const { maintenance, services, alerts } = data.snapshot
  const writable = session.authenticated && session.writable && !!session.csrf
  const known = typeof maintenance === 'boolean'
  const live = services.find((s) => s.key === 'live')?.status === 'ok'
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
                : '维护期间，主机将拒绝大部分 API 请求。'}
            {!writable && ' 当前会话为只读。'}
          </p>
        </div>
        <button
          type="button"
          className="btn"
          disabled={!known || !writable}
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
              服务状态
            </h2>
          </div>
          {services.length ? (
            <dl className="ops-list ops-services">
              {services.map(({ key, status }) => {
                const tone = status === 'ok' ? 'ok' : status === 'retired' ? '' : 'bad'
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
          {alerts.length ? (
            <ul className="ops-list">
              {alerts.map(({ code, severity }, i) => (
                <li key={`${code}-${i}`}>
                  <span>
                    {alertLabel(code)}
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
        {data.tools.length ? (
          <div className="ops-summaries">
            {data.tools.map(({ key, title, rows }) => (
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
      <p className="subtle ops-note">按时间倒序显示本控制台最近 50 条记录。维护请求与执行结果分行记录。</p>
      {data.audit.length ? (
        <Table name="本控制台操作记录" headings={['时间（UTC）', '操作', '操作者', '结果']}>
          {data.audit.map(({ at, action, actor, result }, index) => {
            const stamp = new Date(at * 1000).toISOString()
            const tone =
              result === 'success' ? 'ok' : result === 'failed' || result === 'conflict' ? 'bad' : ''
            return (
              <tr key={`${at}-${index}`}>
                <td className="numeric">
                  <time dateTime={stamp}>
                    {stamp.slice(0, 10)} {stamp.slice(11, 19)}
                  </time>
                </td>
                <td>{actions.get(action) ?? action}</td>
                <td>{actor === 'demo' ? '演示用户' : actor === 'operator' ? '操作员' : actor}</td>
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
