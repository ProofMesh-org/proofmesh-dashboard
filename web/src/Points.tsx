import { useEffect, useState } from 'react'
import { api, errorMessage, Failure } from './api'
import type { Session } from './types'
import './points.css'

const policies = ['legacy_v1', 'boost_dynamic_v1', 'hybrid_blend'] as const
type Policy = typeof policies[number]
const poolNames = { solve_pool: '解题攻坚池', compute_pool: '验证机算力池', experiment_pool: '实验沙盒池' }
type PoolId = keyof typeof poolNames
type Mode = 'legacy' | 'microservice'
type ScoreMode = {
  scoring_mode: Mode | null
  scoring_mode_version: number | null
  points_service_configured: boolean
}
type Pool = {
  pool_id: PoolId
  available_balance: number
  max_capacity: number
  reserve_balance: number
  refill_per_hour: number
  thermostat_coeff: number
  active_quote_exposure?: number
  last_refilled_at: string
}
type Entry = {
  entry_id: number
  delta: number
  balance_after: number
  reason_kind: string
  policy_id: string | null
  created_at: string
  member_login: string | null
  target_key: string | null
}
type Pools = { pools: Pool[]; active_quote_exposure: number }
type Ledger = { entries: Entry[]; history?: Pick<Entry, 'created_at' | 'balance_after'>[] }
type Cohort = { policy: Policy; members: string[] }
type Slice = { policy: Policy; task_id: string; node_id?: string }
type Experiments = {
  active_mode: Policy
  policy_epoch: string
  shadow_policies: Policy[]
  cohorts: Cohort[]
  task_slices: Slice[]
  series: { policy: string; points: { timestamp: string; cumulative_score: number }[] }[]
  metrics?: Record<string, Record<string, number | null>>
}
type Sample = { at: number; value: number }
type Series = { label: string; samples: Sample[]; stepped?: boolean }

const formatter = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const number = (value?: number | null) => value == null || !Number.isFinite(value) ? '—' : formatter.format(value)
const instant = (value: string) => new Date(value).toLocaleString('zh-CN', { hour12: false })
const colors = ['#5556db', '#08795f', '#c54744', '#3579db', '#aa6810']
const metrics: Record<string, string> = {
  stalled_clearance_hours: '卡壳节点平均解除耗时（小时）',
  key_progress_per_100_points: '每 100 分关键路径推进',
  low_value_drain_pct: '低价值积分占比（%）',
  healthy_compute_core_hours: '健康算力核时',
  healthy_compute_retention_pct: '健康算力留存率（%）',
}

function LineChart({ series, title, window }: { series: Series[]; title: string; window?: [number, number] }) {
  const lines = series.map((line) => ({
    ...line,
    samples: line.samples.filter((sample) => Number.isFinite(sample.at) && Number.isFinite(sample.value))
      .sort((a, b) => a.at - b.at),
  })).filter((line) => line.samples.length)
  const all = lines.flatMap((line) => line.samples)
  if (!all.length) return <p className="points-muted">暂无可绘制的数据</p>
  const times = all.map((sample) => sample.at)
  const [start, end] = window ?? [Math.min(...times), Math.max(...times)]
  const values = all.map((sample) => sample.value)
  const minimum = Math.min(0, ...values)
  const maximum = Math.max(minimum + 1, ...values)
  const x = (at: number) => start === end ? 372 : 56 + 632 * (at - start) / (end - start)
  const y = (value: number) => 150 - 128 * (value - minimum) / (maximum - minimum)
  return (
    <figure className="points-chart">
      <svg viewBox="0 0 700 160" role="img" aria-label={title}>
        {[0, 1, 2, 3, 4].map((i) => {
          const value = minimum + i * (maximum - minimum) / 4
          return <g key={i}><line x1="56" x2="688" y1={y(value)} y2={y(value)} stroke="var(--line)" />
            <text x="0" y={y(value) + 4}>{number(value)}</text></g>
        })}
        {lines.map(({ label, samples, stepped }, i) => {
          const path = samples.map(({ at, value }, j) => {
            if (j === 0) return `M${x(at)} ${y(value)}`
            return stepped ? `H${x(at)}V${y(value)}` : `L${x(at)} ${y(value)}`
          }).join(' ')
          const last = samples[samples.length - 1]!
          return <g key={label} stroke={colors[i % colors.length]}>
            <path d={path} fill="none" strokeWidth="2" />
            <circle cx={x(last.at)} cy={y(last.value)} r="3" fill={colors[i % colors.length]} />
          </g>
        })}
      </svg>
      <figcaption>
        <div className="points-dates"><time>{instant(new Date(start).toISOString())}</time><time>{instant(new Date(end).toISOString())}</time></div>
        <ul className="points-legend">
          {lines.map(({ label, samples }, i) => (
            <li key={label}><span style={{ backgroundColor: colors[i % colors.length] }} />{label} · {number(samples[samples.length - 1]?.value)}</li>
          ))}
        </ul>
      </figcaption>
    </figure>
  )
}

function usePoints<T>(path: string, update: number, enabled: boolean, onAuthLost: () => void) {
  const [state, setState] = useState<{ path: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!enabled) return
    let active = true
    let inFlight = false
    async function load() {
      if (inFlight) return
      inFlight = true
      try {
        const data = await api<T>('ops/points/' + path)
        if (active) setState({ path, data })
      } catch (error) {
        if (!active) return
        if (error instanceof Failure && error.status === 401) onAuthLost()
        setState({ path, error: errorMessage(error) })
      } finally {
        inFlight = false
      }
    }
    void load()
    const interval = setInterval(() => {
      if (!document.hidden) void load()
    }, 30_000)
    const onVisible = () => {
      if (!document.hidden) void load()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      active = false
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [path, update, enabled, onAuthLost])
  return state?.path === path ? state : undefined
}

function PolicyPicker({ value, change, label }: { value: Policy; change: (policy: Policy) => void; label: string }) {
  return <select aria-label={label} value={value} onChange={(event) => change(event.target.value as Policy)}>
    {policies.map((policy) => <option key={policy}>{policy}</option>)}
  </select>
}

function ExperimentControls({ current, busy, submit }: {
  current: Experiments; busy: boolean; submit: (payload: object) => Promise<boolean>
}) {
  const [mode, setMode] = useState(current.active_mode)
  const [shadow, setShadow] = useState(current.shadow_policies)
  const [cohorts, setCohorts] = useState(current.cohorts)
  const [slices, setSlices] = useState(current.task_slices)
  return (
    <form className="points-control stack" onSubmit={(event) => {
      event.preventDefault()
      if (window.confirm('保存积分实验策略？')) void submit({
        expected_policy_epoch: current.policy_epoch,
        active_mode: mode, shadow_policies: shadow, cohorts, task_slices: slices,
      })
    }}>
      <fieldset className="stack" disabled={busy}>
        <legend>实验策略</legend>
        <label>生效策略 <PolicyPicker label="生效策略" value={mode} change={setMode} /></label>
        <div className="points-inline">
          <span>影子策略</span>
          {policies.map((policy) => <label key={policy}>
            <input type="checkbox" checked={shadow.includes(policy)} onChange={(event) => {
              setShadow(event.target.checked ? [...shadow, policy] : shadow.filter((item) => item !== policy))
            }} />{policy}
          </label>)}
        </div>
        <div className="stack">
          <strong>保底白名单分组</strong>
          {cohorts.map((cohort, i) => <div key={i} className="points-inline">
            <PolicyPicker label={`分组 ${i + 1} 策略`} value={cohort.policy} change={(policy) =>
              setCohorts(cohorts.map((row, index) => index === i ? { ...row, policy } : row))} />
            <input aria-label={`分组 ${i + 1} 成员`} placeholder="成员标识，逗号隔开" defaultValue={cohort.members.join(', ')}
              onChange={(event) => {
                const members = event.target.value.split(/[,，]/).map((name) => name.trim()).filter(Boolean)
                setCohorts(cohorts.map((row, index) => index === i ? { ...row, members } : row))
              }} required key={`${i}-${cohorts.length}`} />
            <button type="button" className="btn" onClick={() => setCohorts(cohorts.filter((_, index) => index !== i))}>移除</button>
          </div>)}
          <button type="button" className="btn" onClick={() => setCohorts([...cohorts, { policy: 'boost_dynamic_v1', members: [] }])}>新增分组</button>
        </div>
        <div className="stack">
          <strong>课题切片</strong>
          {slices.map((slice, i) => <div key={i} className="points-inline">
            <PolicyPicker label={`切片 ${i + 1} 策略`} value={slice.policy} change={(policy) =>
              setSlices(slices.map((row, index) => index === i ? { ...row, policy } : row))} />
            <input required aria-label={`切片 ${i + 1} 课题 ID`} placeholder="课题 ID" value={slice.task_id}
              onChange={(event) => setSlices(slices.map((row, index) => index === i ? { ...row, task_id: event.target.value } : row))} />
            <input aria-label={`切片 ${i + 1} 节点 ID`} placeholder="节点 ID（可选）" value={slice.node_id ?? ''}
              onChange={(event) => setSlices(slices.map((row, index) => index === i ? { ...row, node_id: event.target.value || undefined } : row))} />
            <button type="button" className="btn" onClick={() => setSlices(slices.filter((_, index) => index !== i))}>移除</button>
          </div>)}
          <button type="button" className="btn" onClick={() => setSlices([...slices, { policy: 'boost_dynamic_v1', task_id: '' }])}>新增切片</button>
        </div>
        <button className="btn primary">保存实验策略</button>
      </fieldset>
    </form>
  )
}

export function PointsPage({ session, onAuthLost }: { session: Session; onAuthLost: () => void }) {
  const [revision, setRevision] = useState(0)
  const [hours, setHours] = useState(24)
  const [poolId, setPoolId] = useState<PoolId>('solve_pool')
  const [sending, setSending] = useState(false)
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>()
  const live = session.mode === 'live'
  const modeRequest = usePoints<ScoreMode>('scoring-mode', revision, live, onAuthLost)
  const poolsRequest = usePoints<Pools>('pools', revision, live, onAuthLost)
  const ledgerRequest = usePoints<Ledger>(`pools/${poolId}/ledger?hours=${hours}`, revision, live, onAuthLost)
  const experimentsRequest = usePoints<Experiments>('experiments', revision, live, onAuthLost)
  const mode = modeRequest?.data
  const next = mode?.scoring_mode === 'legacy' ? 'microservice' : 'legacy'
  const pools = poolsRequest?.data
  const experiments = experimentsRequest?.data
  const pool = pools?.pools.find((item) => item.pool_id === poolId)
  const entries = ledgerRequest?.data?.entries ?? []
  const history = ledgerRequest?.data?.history
  const to = Date.now()
  const from = to - hours * 3_600_000
  const samples = (history ?? [...entries].reverse()).map((row) => ({ at: Date.parse(row.created_at), value: row.balance_after }))
    .filter((row) => row.at >= from && row.at <= to)
  if (pool && Date.parse(pool.last_refilled_at) >= from) {
    samples.push({ at: Math.min(to, Date.parse(pool.last_refilled_at)), value: pool.available_balance })
  }

  async function write(path: string, body: object) {
    setFeedback(undefined)
    setSending(true)
    try {
      await api('ops/points/' + path, body, session.csrf)
      setFeedback({ error: false, text: '修改已保存' })
      return true
    } catch (error) {
      if (error instanceof Failure && error.status === 401) onAuthLost()
      setFeedback({ error: true, text: errorMessage(error) })
      return false
    } finally {
      setSending(false)
      setRevision((value) => value + 1)
    }
  }

  if (!live) return <div className="panel empty">演示模式未连接 Host 或积分服务。登录实时控制台后可查看三池和实验。</div>
  return (
    <div className="stack points-page">
      {feedback && <div className={feedback.error ? 'banner' : 'banner success'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</div>}
      <section className="panel">
        <div className="panel-head"><h2>Host 计分模式</h2><button className="btn" onClick={() => setRevision((value) => value + 1)}>刷新</button></div>
        <div className="points-body">
          <p>{modeRequest?.error ?? (mode?.scoring_mode ?? (mode ? 'Host 未返回计分模式' : '正在读取…'))}</p>
          {mode && !mode.points_service_configured && <p className="points-muted">Host 尚未配置积分服务连接。</p>}
          {mode?.scoring_mode && session.writable && <button className="btn primary"
            disabled={sending || (next === 'microservice' && !mode.points_service_configured)}
            onClick={() => {
              if (window.confirm(`切换 Host 计分模式为 ${next}？`)) void write('scoring-mode', {
                scoring_mode: next, expected: mode.scoring_mode_version,
              })
            }}>切换至 {next}</button>}
        </div>
      </section>
      {poolsRequest?.error && <div className="banner" role="alert">{poolsRequest.error}</div>}
      {pools && <div className="points-grid">
        {pools.pools.map((item) => {
          const fill = item.max_capacity > 0 ? 100 * item.available_balance / item.max_capacity : 0
          const exposure = item.active_quote_exposure ?? pools.active_quote_exposure
          return <section className="panel points-body" key={item.pool_id}>
            <h2>{poolNames[item.pool_id]}</h2>
            <p className="points-balance">{number(item.available_balance)} <small>/ {number(item.max_capacity)} 分</small></p>
            <progress aria-label={`${poolNames[item.pool_id]}水位`} value={Math.min(100, Math.max(0, fill))} max={100} />
            <dl className="points-metrics">
              <div><dt>蓄水比例</dt><dd>{number(fill)}%</dd></div>
              <div><dt>恒温系数</dt><dd>{number(item.thermostat_coeff)}</dd></div>
              <div><dt>每小时滴灌</dt><dd>{number(item.refill_per_hour)} 分</dd></div>
              {item.pool_id === 'solve_pool' && <>
                <div><dt>3 小时锁价敞口</dt><dd>{number(exposure)} 分</dd></div>
                <div><dt>15% 缓冲垫余额</dt><dd>{number(item.reserve_balance)} 分</dd></div>
                <div><dt>缓冲垫对敞口覆盖率</dt><dd>{exposure > 0 ? number(item.reserve_balance / exposure * 100) + '%' : '无活跃敞口'}</dd></div>
              </>}
            </dl>
          </section>
        })}
      </div>}
      <section className="panel">
        <div className="panel-head points-inline">
          <h2>积分池水位与流水</h2>
          <select aria-label="选取积分池" value={poolId} onChange={(event) => setPoolId(event.target.value as PoolId)}>
            {Object.entries(poolNames).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
          </select>
          <select aria-label="查询时间范围" value={hours} onChange={(event) => setHours(Number(event.target.value))}>
            <option value={24}>24 小时</option><option value={168}>7 天</option>
          </select>
        </div>
        <div className="points-body">
          {ledgerRequest?.error ? <p role="alert">{ledgerRequest.error}</p> : ledgerRequest ?
            <>
              <LineChart title={`${poolNames[poolId]}余额变化（积分）`} series={[{ label: '余额（分）', samples, stepped: !history }]} window={[from, to]} />
              <p className="points-muted">{history
                ? `曲线按 ${hours === 24 ? '15 分钟' : '2 小时'}采样，表格展示近 ${entries.length} 笔流水，最多 250 笔。`
                : `曲线依据最近 ${entries.length} 笔流水和当前余额绘制，每次最多读取 250 笔。`}</p>
              {!!entries.length && <div className="points-table"><table>
                <thead><tr><th>时间</th><th>成员</th><th>目标</th><th>原因</th><th>策略</th><th>变动（分）</th><th>余额（分）</th></tr></thead>
                <tbody>{entries.map((entry) => <tr key={entry.entry_id}>
                  <td>{instant(entry.created_at)}</td><td>{entry.member_login ?? '—'}</td><td>{entry.target_key ?? '—'}</td>
                  <td>{entry.reason_kind}</td><td>{entry.policy_id ?? '—'}</td>
                  <td className={entry.delta < 0 ? 'points-debit' : 'points-credit'}>{entry.delta > 0 ? '+' : ''}{number(entry.delta)}</td>
                  <td>{number(entry.balance_after)}</td>
                </tr>)}</tbody>
              </table></div>}
            </> : <p>正在读取流水…</p>}
          {pool && session.writable && <form key={poolId} className="points-control points-inline" onSubmit={(event) => {
            event.preventDefault()
            const form = event.currentTarget
            const values = new FormData(form)
            const delta = values.get('delta')
            const rate = values.get('rate')
            if ((delta !== '' || rate !== '') && window.confirm(`调整${poolNames[poolId]}？`)) {
              void write('policy', { pool_adjustments: [{
                pool_id: poolId,
                ...(delta !== '' ? { delta: Number(delta) } : {}),
                ...(rate !== '' ? { refill_per_hour: Number(rate) } : {}),
              }] }).then((saved) => { if (saved) form.reset() })
            }
          }}>
            <label>人工补水（分） <input name="delta" type="number" min="0" step="any" disabled={sending} /></label>
            <label>每小时滴灌（分） <input name="rate" type="number" min="0" step="any" disabled={sending} placeholder={String(pool.refill_per_hour)} /></label>
            <button className="btn" disabled={sending}>应用池设置</button>
          </form>}
        </div>
      </section>
      <section className="panel">
        <div className="panel-head"><h2>激励实验对比</h2></div>
        <div className="points-body">
          {experimentsRequest?.error ? <p role="alert">{experimentsRequest.error}</p> : experiments ? <>
            <p>当前策略 <strong>{experiments.active_mode}</strong> · 影子策略 {experiments.shadow_policies.join('、') || '无'}</p>
            <LineChart title="各策略累计发放积分" series={(experiments.series ?? []).map((line) => ({
              label: line.policy === 'actual' ? '实际发放' : line.policy,
              samples: line.points.map((point) => ({ at: Date.parse(point.timestamp), value: point.cumulative_score })),
            }))} />
            {!!Object.keys(experiments.metrics ?? {}).length && <div className="points-table"><table>
              <thead><tr><th>策略</th>{Object.values(metrics).map((label) => <th key={label}>{label}</th>)}</tr></thead>
              <tbody>{Object.entries(experiments.metrics ?? {}).map(([policy, values]) => <tr key={policy}>
                <th scope="row">{policy}</th>{Object.keys(metrics).map((key) => <td key={key}>{number(values[key])}</td>)}
              </tr>)}</tbody>
            </table></div>}
            {session.writable ? <ExperimentControls key={experiments.policy_epoch} current={experiments} busy={sending}
              submit={(payload) => write('policy', payload)} /> :
              <p>白名单分组 {experiments.cohorts.length} · 课题切片 {experiments.task_slices.length}</p>}
          </> : <p>正在读取实验…</p>}
        </div>
      </section>
    </div>
  )
}
