import {
  Activity,
  ArrowUpRight,
  Bell,
  Boxes,
  CheckCheck,
  ChevronRight,
  Cpu,
  Database,
  FileDown,
  Layers3,
  ListChecks,
  Network,
  Radio,
  Search,
  Server,
  Timer,
  TriangleAlert,
} from 'lucide-react'
import { useMemo, useState } from 'react'
import { fmtDuration, fmtTime } from './api'
import { measurement, percentage, sampleCsv, sourceHealth } from './monitor'
import { alertLabel } from './Operations'
import type { Metrics, OpsSummary, Overview, Sample } from './types'
import { Trend } from './Trend'
import { increments, curves, type Counter } from './series'

type Value = number | null
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
function fmt(value: Value, fractional = false) {
  const v = measurement(value, fractional)
  return v == null ? '—' : v > 0 && v < 0.001 ? '<0.001' : number.format(v)
}
function scaled(value: Value, divisor: number, suffix: string) {
  const measured = measurement(value, true)
  return measured == null ? '—' : fmt(measured / divisor, true) + suffix
}
const pct = (v: Value) => (v == null ? '—' : v > 0 && v < 0.05 ? '<0.1%' : v.toFixed(1) + '%')
const unit = (v: Value) => (v == null ? '' : v >= 1e9 ? 'B' : v >= 1e6 ? 'M' : v >= 1e4 ? 'K' : '')
function short(value: Value) {
  const v = measurement(value)
  const u = unit(v)
  return v == null ? '—' : u ? (v / { B: 1e9, M: 1e6, K: 1e3 }[u]).toFixed(2) + u : fmt(v)
}
function delta(data: Overview, hours: number, key: Counter) {
  const points = increments(data.history, key, data.snapshot.at, hours, data.interval)
  const values = points.flatMap((p) => (p.value == null ? [] : [p.value]))
  return { points, sum: values.length ? values.reduce((s, x) => s + x, 0) : null, count: values.length }
}
function Spark({ values }: { values: Value[] }) {
  const defined = values.filter((x): x is number => x !== null)
  if (defined.length < 2) return null
  const hi = Math.max(...defined),
    lo = Math.min(...defined)
  const ys = values.map((v) => (v === null ? null : hi === lo ? 15 : 27 - (23 * (v - lo)) / (hi - lo)))
  return (
    <svg
      viewBox={'1 0 ' + (values.length - 1) + ' 31'}
      preserveAspectRatio="none"
      aria-hidden
      className="spark"
    >
      {curves(ys).map((l) => (
        <path
          key={l.start}
          d={l.path}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  )
}
function Cards({ data, ops, hours }: { data: Overview; ops?: OpsSummary; hours: number }) {
  const m = data.snapshot.metrics
  const d = useMemo(() => delta(data, hours, 'tokens'), [data, hours])
  const runs = useMemo(() => delta(data, hours, 'attempts'), [data, hours])
  const roles = ops?.roles
  const out = ops?.outcomes
  const roleDetail =
    roles && (roles.planner != null || roles.prover != null)
      ? `Planner ${fmt(roles.planner)} · Prover ${fmt(roles.prover)} · Verifier ${fmt(roles.verifier)}`
      : '验证工作节点 ' + fmt(m.workers)
  const rows = [
    {
      name: '自报 Token 总量',
      value: short(m.tokens),
      hint: fmt(m.tokens),
      icon: Layers3,
      detail:
        d.sum === null
          ? '暂无增量样本'
          : (d.count < d.points.length ? '已采样增量 ' : '区间增量 ') + '+' + short(d.sum),
      points: d.points.map((x) => x.value),
    },
    {
      name: '累计核验',
      value: fmt(m.attempts),
      icon: CheckCheck,
      detail: '通过率 ' + pct(percentage(m.passed, m.attempts)),
      points: runs.points.map((x) => x.value),
    },
    {
      name: '在线节点',
      value: fmt(m.online),
      icon: Network,
      detail: roleDetail,
      points: data.history.map((p) => measurement(p.online)),
    },
    {
      name: '活跃任务',
      value: fmt(out?.tasks_active ?? m.active_tasks),
      icon: ListChecks,
      detail:
        out?.pending_replan_proposals != null
          ? `待审提案 ${fmt(out.pending_replan_proposals)} · 已验证叶 ${fmt(out.verified_leaves ?? m.verified)}`
          : '已验证叶节点 ' + fmt(m.verified),
      points: data.history.map((p) => measurement(p.active_tasks)),
    },
  ]
  return (
    <div className="cards">
      {rows.map(({ icon: Icon, name, value, detail, points, hint }) => (
        <section key={name} className="panel kpi">
          <h3>
            <span>
              <Icon size={17} />
            </span>
            {name}
          </h3>
          <div className="kpi-value">
            <b title={hint}>{value}</b>
            <Spark values={points.slice(-36)} />
          </div>
          <small>{detail}</small>
        </section>
      ))}
    </div>
  )
}
function Gauge({ m }: { m: Metrics }) {
  const r = percentage(m.busy, m.slots)
  const n = 60
  return (
    <div className="meter">
      <svg viewBox="0 0 246 145" role="img" aria-label={'槽位使用率 ' + pct(r)}>
        {Array.from({ length: n }, (_, i) => (
          <line
            key={i}
            x1="13"
            y1="123"
            x2="31"
            y2="123"
            strokeLinecap="round"
            strokeWidth="3.6"
            transform={'rotate(' + (180 * i) / (n - 1) + ' 123 123)'}
            stroke={
              r !== null && i < Math.round((n * r) / 100)
                ? 'hsl(' + (238 + i * 0.4) + ' 76% ' + (58 + i * 0.23) + '%)'
                : '#e9ebf3'
            }
          />
        ))}
        <text textAnchor="middle" x="123" y="99" className="meter-value">
          {pct(r)}
        </text>
        <text x="123" y="122" textAnchor="middle">
          槽位使用率
        </text>
      </svg>
    </div>
  )
}
function Models({ data, small = false }: { data: Overview; small?: boolean }) {
  const [search, setSearch] = useState('')
  const [sort, changeSort] = useState<'tokens' | 'verified' | 'sessions'>('tokens')
  const [limit, setLimit] = useState(50)
  const models = data.snapshot.models
  const query = search.trim().toLowerCase()
  const rows = useMemo(() => models
    .filter((row) => row.name.toLowerCase().includes(query))
    .sort((a, b) => (measurement(b[sort]) ?? -1) - (measurement(a[sort]) ?? -1)), [models, query, sort])
  const total = data.snapshot.metrics.tokens
  return (
    <section className="panel models">
      <div className="panel-head">
        <h2>
          <Boxes size={18} />
          模型用量
        </h2>
        {small ? (
          <a href="#usage" className="detail-link">
            查看全部 <ArrowUpRight size={15} />
          </a>
        ) : (
          <label className="search">
            <Search size={16} />
            <input
              aria-label="搜索模型"
              placeholder="搜索模型"
              type="search"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setLimit(50)
              }}
            />
          </label>
        )}
      </div>
      <div className="table-scroll" role="region" aria-label="模型用量，可横向滚动" tabIndex={0}>
        <table className="data-table" aria-label="各模型累计用量">
          <thead>
            <tr>
              <th>模型</th>
              {(
                [
                  ['tokens', '自报 Token'],
                  ['sessions', '会话'],
                  ['verified', '已验证叶节点'],
                ] as const
              ).map(([key, title]) => (
                <th key={key} aria-sort={sort === key ? 'descending' : 'none'}>
                  <button
                    className="sort"
                    type="button"
                    onClick={() => {
                      changeSort(key)
                      setLimit(50)
                    }}
                  >
                    {title}
                    {sort === key ? ' ↓' : ''}
                  </button>
                </th>
              ))}
              <th>占总量</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, small ? 5 : limit).map((row, index) => {
              const share = percentage(row.tokens, total)
              return (
                <tr key={row.name + index}>
                  <td>
                    <span
                      className="model-mark"
                      style={{
                        background: ['#605bef', '#20aaa5', '#658bd9', '#ee9f56', '#995ace'][index % 5],
                      }}
                    />
                    {row.name}
                  </td>
                  <td title={fmt(row.tokens)}>{small ? short(row.tokens) : fmt(row.tokens)}</td>
                  <td>{fmt(row.sessions)}</td>
                  <td>{fmt(row.verified)}</td>
                  <td>
                    <div className="share">
                      {pct(share)}
                      {share != null && (
                        <i>
                          <b style={{ width: Math.min(share, 100) + '%' }} />
                        </i>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && (
        <div className="empty">
          {!data.snapshot.services.some((s) => s.key === 'live' && s.status === 'ok')
            ? '集群快照不可用，无法读取模型用量'
            : models.length && query ? '没有匹配的模型' : '暂无分模型数据'}
        </div>
      )}
      {!small && rows.length > 0 && (
        <div className="model-count">
          <small role="status">已显示 {Math.min(limit, rows.length)} / {rows.length} 个模型</small>
          {rows.length > limit && (
            <button className="btn" type="button" onClick={() => setLimit((n) => n + 50)}>显示更多模型</button>
          )}
        </div>
      )}
      {!small && (
        <p className="subtle">模型统计为当前快照中的累计自报值。探索用量已计入总量，汇总范围由 Host 决定。</p>
      )}
    </section>
  )
}
type Props = { data: Overview; ops?: OpsSummary; hours: number }
export function Home({ data, ops, hours }: Props) {
  const { metrics: m, alerts, services } = data.snapshot
  const health = sourceHealth(services)
  const out = ops?.outcomes
  const sched = ops?.schedule
  const perf = ops?.pool_perf
  const alertRows = ops?.alerts?.length
    ? ops.alerts
    : alerts.map((a) => ({ code: a.code, severity: a.severity, message: null as string | null }))
  const verifications = ops?.activity.verifications ?? []
  const completions = ops?.activity.completions ?? []

  return (
    <div className="stack">
      <Cards data={data} ops={ops} hours={hours} />

      {out && (
        <section className="panel">
          <div className="panel-head">
            <h2>
              <ListChecks size={18} />
              集群产出与任务全景
            </h2>
            <div className="row">
              {ops.runtime.uptime_seconds != null && (
                <span className="tag">Host 已运行 {fmtDuration(ops.runtime.uptime_seconds)}</span>
              )}
              <a href="#tasks" className="detail-link">
                管理任务与提案 <ChevronRight size={15} />
              </a>
            </div>
          </div>
          <div className="wb-strip numeric">
            {[
              ['总任务 / 活跃', `${fmt(out.tasks_total)} / ${fmt(out.tasks_active)}`],
              ['已合并 / 失败', `${fmt(out.tasks_merged)} / ${fmt(out.tasks_failed)}`],
              ['已暂停任务', fmt(out.paused_count)],
              ['开放 / 租约节点', `${fmt(out.open_nodes)} / ${fmt(out.leased_nodes)}`],
              ['待重拆 / 待审提案', `${fmt(out.needs_replan_nodes)} / ${fmt(out.pending_replan_proposals)}`],
              ['已验证叶节点', fmt(out.verified_leaves)],
              ['验证代码行数', short(out.verified_lines)],
              ['有效拆解 / 交接', `${fmt(out.accepted_decompositions)} / ${fmt(out.assisted_handoffs)}`],
            ].map(([label, val]) => (
              <div className="wb-stat" key={label}>
                <small>{label}</small>
                <b>{val}</b>
              </div>
            ))}
          </div>
          {sched && (
            <div className="wb-schedule">
              <Radio size={15} color="#5556db" />
              <strong>调度模式 {sched.mode || '未上报'}</strong>
              <span className="tag">代次 #{sched.generation ?? '—'}</span>
              {sched.task_id && <span className="tag ok">聚焦 {sched.task_id}</span>}
              {sched.body && <span className="subtle">{sched.body}</span>}
              <a href="#config">发布广播 / 调整调度</a>
            </div>
          )}
        </section>
      )}

      <div className="split">
        <Trend data={data} hours={hours} />
        <section className="panel pool">
          <div className="panel-head">
            <h2>
              <Cpu size={18} />
              验证资源池
            </h2>
            <a href="#fleet" className="detail-link">
              节点明细 <ChevronRight size={15} />
            </a>
          </div>
          <Gauge m={m} />
          <div className="pool-info">
            {[
              ['占用', m.busy],
              ['排队作业', m.queued],
              ['总槽位', m.slots],
            ].map(([name, v]) => (
              <div key={name}>
                <small>{name}</small>
                <b>{fmt(v as Value)}</b>
              </div>
            ))}
          </div>
          <div className="pool-note">
            <Server size={15} />
            在线验证节点<strong>{fmt(m.workers)}</strong>
          </div>
          {perf && (perf.attempt_p95_ms != null || perf.rss_p95_mb != null) && (
            <div className="pool-note">
              <Timer size={15} />
              核验耗时 P95 / 内存 P95
              <strong>
                {scaled(perf.attempt_p95_ms, 1000, ' 秒')} / {scaled(perf.rss_p95_mb, 1, ' MB')}
              </strong>
            </div>
          )}
        </section>
      </div>

      <div className="split">
        <Models data={data} small />
        <section className="panel events">
          <div className="panel-head">
            <h2>
              <Bell size={18} />
              运维提醒
            </h2>
            <a href="#tools" className="detail-link">
              查看运维 <ChevronRight size={15} />
            </a>
          </div>
          <div className="health">
            <i className={health.healthy ? 'led' : 'led warn'} />
            核心数据源可用
            <strong>
              {health.label}
            </strong>
          </div>
          {alertRows.slice(0, 6).map(({ code, severity, message }, i) => (
            <div className="notice" key={code + i}>
              <TriangleAlert size={17} color={severity === 'bad' ? '#da435c' : '#cf8426'} />
              <div>
                <div className="wb-alert-msg">{message || alertLabel(code)}</div>
                <small>{code}</small>
              </div>
              {code === 'PENDING_REPLAN_PROPOSALS' && (
                <a href="#tasks" className="detail-link" style={{ marginLeft: 'auto' }}>
                  查看提案
                </a>
              )}
            </div>
          ))}
          {!alertRows.length && (
            <div className="empty">
              {services.some((s) => s.key === 'live' && s.status === 'ok')
                ? '暂无集群告警'
                : '告警来源不可用'}
            </div>
          )}
        </section>
      </div>

      {(verifications.length > 0 || completions.length > 0) && (
        <div className="grid-two">
          <section className="panel">
            <div className="panel-head">
              <h2>
                <Activity size={18} />
                最近验证动态
              </h2>
              <span className="tag">{verifications.length} 条</span>
            </div>
            {verifications.length ? (
              verifications.slice(0, 8).map((v, i) => (
                <div className="wb-activity-item" key={(v.run_id ?? i) + '-' + i}>
                  <div className="wb-activity-meta">
                    <div>
                      <code>{v.task_id ?? '—'}</code> · <code className="subtle">{v.node_id ?? '—'}</code>
                    </div>
                    {(v.lean_error_digest || v.verifiable_fact) && (
                      <span className="wb-cell-sub">{v.lean_error_digest || v.verifiable_fact}</span>
                    )}
                  </div>
                  <div className="wb-tags">
                    {v.tier && <span className="tag">{v.tier}</span>}
                    <span className={`tag ${v.ok == null ? '' : v.ok ? 'ok' : 'bad'}`}>
                      {v.ok == null ? '结果未上报' : v.ok ? '通过' : '拒绝'}
                    </span>
                    <small className="numeric">{scaled(v.duration_ms, 1000, ' 秒')}</small>
                  </div>
                </div>
              ))
            ) : (
              <div className="empty">暂无近期验证记录</div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <h2>
                <CheckCheck size={18} />
                最近完成节点
              </h2>
              <span className="tag">{completions.length} 条</span>
            </div>
            {completions.length ? (
              completions.slice(0, 8).map((c, i) => (
                <div className="wb-activity-item" key={(c.node_id ?? i) + '-' + i}>
                  <div className="wb-activity-meta">
                    <div>
                      <code>{c.task_id ?? '—'}</code> · <code className="subtle">{c.node_id ?? '—'}</code>
                    </div>
                    <span className="wb-cell-sub">
                      {c.model_id ?? '—'} {c.harness ? `· ${c.harness}` : ''} · {fmtTime(c.ended_at)}
                    </span>
                  </div>
                  <span className={`tag ${c.outcome === 'VERIFIED' || c.outcome === 'ok' ? 'ok' : ''}`}>
                    {c.outcome ?? '结果未上报'}
                  </span>
                </div>
              ))
            ) : (
              <div className="empty">暂无近期完成记录</div>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
function exportHistory(history: Sample[]) {
  if (!history.length) return
  const csv = sampleCsv(history)
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'proofmesh-' + history.at(-1)!.at + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function Usage({ data, hours, allowExport = true }: Props & { allowExport?: boolean }) {
  const m = data.snapshot.metrics
  const fields = [
    ['自报输入', m.input],
    ['自报输出', m.output],
    ['探索用量', m.exploration],
    ['编译总时长（秒）', m.compile_seconds, true],
  ] as const
  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <h2>
            <Database size={18} />
            累计用量
            <span className="tag">不含账单与贡献积分</span>
          </h2>
          <button
            type="button"
            className="btn"
            disabled={!data.history.length || !allowExport}
            onClick={() => exportHistory(data.history)}
          >
            <FileDown size={16} />
            导出采样 CSV
          </button>
        </div>
        <div className="totals">
          {fields.map(([name, value, fractional]) => (
            <div key={name}>
              <small>{name}</small>
              <b>{fmt(value, fractional)}</b>
            </div>
          ))}
        </div>
        <p className="subtle">
          <Timer size={14} />
          <span>
            Token 由参与端自报，早期记录可能缺少输入与输出拆分。时间范围仅影响趋势和 CSV。
            导出包含计算增量用的起始样本，未上报或超出精度的值留空。
          </span>
        </p>
      </section>
      <Trend data={data} hours={hours} />
      <Models data={data} />
    </div>
  )
}
