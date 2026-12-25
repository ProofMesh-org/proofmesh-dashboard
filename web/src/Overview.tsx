import {
  ArrowUpRight,
  Bell,
  Boxes,
  CheckCheck,
  ChevronRight,
  Clock3,
  Cpu,
  Database,
  FileDown,
  Layers3,
  Network,
  Search,
  Server,
  Timer,
  TriangleAlert,
} from 'lucide-react'
import { useState } from 'react'
import { alertLabel } from './Operations'
import type { Metrics, Overview, Sample } from './types'
import { Trend } from './Trend'
import { increments, curves, type Counter } from './series'

type Value = number | null
const fmt = (v: Value) => (v == null ? '—' : v.toLocaleString('zh-CN', { maximumFractionDigits: 1 }))
const ratio = (n: Value, d: Value) => (n == null || !d ? null : (100 * n) / d)
const pct = (v: Value) => (v == null ? '—' : v.toFixed(1) + '%')
const unit = (v: Value) => (v == null ? '' : v >= 1e9 ? 'B' : v >= 1e6 ? 'M' : v >= 1e4 ? 'K' : '')
function short(v: Value) {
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
function Cards({ data, hours }: { data: Overview; hours: number }) {
  const m = data.snapshot.metrics
  const d = delta(data, hours, 'tokens'),
    runs = delta(data, hours, 'attempts')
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
      detail: '通过率 ' + pct(ratio(m.passed, m.attempts)),
      points: runs.points.map((x) => x.value),
    },
    {
      name: '在线节点',
      value: fmt(m.online),
      icon: Network,
      detail: '验证工作节点 ' + fmt(m.workers),
      points: data.history.map((p) => p.online),
    },
    {
      name: '等待核验',
      value: fmt(m.queued),
      icon: Clock3,
      detail: '等待 P95 ' + (m.p95_ms == null ? '—' : fmt(m.p95_ms) + ' ms'),
      points: data.history.map((p) => p.queued),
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
          <b title={hint}>{value}</b>
          <small>{detail}</small>
          <Spark values={points.slice(-36)} />
        </section>
      ))}
    </div>
  )
}
function Gauge({ m }: { m: Metrics }) {
  const r = ratio(m.busy, m.slots)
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
  const rows = data.snapshot.models
    .filter((row) => row.name.toLowerCase().includes(search.trim().toLowerCase()))
    .sort((a, b) => (b[sort] ?? -1) - (a[sort] ?? -1))
  const total = data.snapshot.metrics.tokens
  return (
    <section className="panel models">
      <div className="panel-head">
        <h2>
          <Boxes size={18} />
          模型消耗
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
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
        )}
      </div>
      <div className="table-scroll">
        <table className="data-table">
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
                  <button className="sort" type="button" onClick={() => changeSort(key)}>
                    {title}
                    {sort === key ? ' ↓' : ''}
                  </button>
                </th>
              ))}
              <th>占总量</th>
            </tr>
          </thead>
          <tbody>
            {rows.slice(0, small ? 5 : undefined).map((row, index) => {
              const share = ratio(row.tokens, total)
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
      {!rows.length && <div className="empty">{search ? '没有匹配的模型' : '暂无分模型数据'}</div>}
      {!small && (
        <p className="subtle">模型统计为当前快照中的累计自报值。探索用量已计入总量，汇总范围由 Host 决定。</p>
      )}
    </section>
  )
}
type Props = { data: Overview; hours: number }
export function Home({ data, hours }: Props) {
  const { metrics: m, alerts, services } = data.snapshot
  const active = services.filter((x) => x.status !== 'retired')
  return (
    <div className="stack">
      <Cards data={data} hours={hours} />
      <div className="split">
        <Trend data={data} hours={hours} />
        <section className="panel pool">
          <div className="panel-head">
            <h2>
              <Cpu size={18} />
              验证资源池
            </h2>
            <a href="#fleet" className="detail-link">
              详情 <ChevronRight size={15} />
            </a>
          </div>
          <Gauge m={m} />
          <div className="pool-info">
            {[
              ['占用', m.busy],
              ['空闲', m.slots == null || m.busy == null ? null : Math.max(0, m.slots - m.busy)],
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
            <i className={active.every((s) => s.status === 'ok') ? 'led' : 'led warn'} />
            数据源可用
            <strong>
              {active.filter((s) => s.status === 'ok').length} / {active.length}
            </strong>
          </div>
          {alerts.slice(0, 5).map(({ code, severity }, i) => (
            <div className="notice" key={code + i}>
              <TriangleAlert size={17} color={severity === 'bad' ? '#da435c' : '#cf8426'} />
              <div>
                {alertLabel(code)}
                <small>{code}</small>
              </div>
            </div>
          ))}
          {!alerts.length && (
            <div className="empty">
              {services.some((s) => s.key === 'live' && s.status === 'ok')
                ? '暂无集群告警'
                : '告警来源不可用'}
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
function exportHistory(history: Sample[]) {
  if (!history.length) return
  const columns = Object.keys(history[0]) as (keyof Sample)[]
  const csv = [
    columns.join(','),
    ...history.map((row) => columns.map((key) => row[key] ?? '').join(',')),
  ].join('\r\n')
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
  const link = document.createElement('a')
  link.href = url
  link.download = 'proofmesh-' + history.at(-1)!.at + '.csv'
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export function Usage({ data, hours }: Props) {
  const m = data.snapshot.metrics
  const fields = [
    ['自报输入', m.input],
    ['自报输出', m.output],
    ['探索用量', m.exploration],
    ['编译总时长（秒）', m.compile_seconds],
  ] as const
  return (
    <div className="stack">
      <section className="panel">
        <div className="panel-head">
          <h2>
            <Database size={18} />
            累计用量
          </h2>
          <button
            type="button"
            className="btn"
            disabled={!data.history.length}
            onClick={() => exportHistory(data.history)}
          >
            <FileDown size={16} />
            导出采样 CSV
          </button>
        </div>
        <div className="totals">
          {fields.map(([name, value]) => (
            <div key={name}>
              <small>{name}</small>
              <b>{fmt(value)}</b>
            </div>
          ))}
        </div>
        <p className="subtle">
          <Timer size={14} /> Token
          为参与端自报值，仅作消耗分析。时间选择仅影响趋势和导出。缺报、超出安全精度或样本不足处留空。
        </p>
      </section>
      <Trend data={data} hours={hours} />
      <Models data={data} />
    </div>
  )
}
