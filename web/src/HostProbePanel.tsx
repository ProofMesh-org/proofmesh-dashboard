import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDownUp,
  Cpu,
  Gauge,
  HardDrive,
  MemoryStick,
  RefreshCw,
  Server,
} from 'lucide-react'
import { api, errorMessage, fmtDuration, fmtTime } from './api'
import type { HostProbeData, HostProbeWindow } from './types'

const WINDOWS: readonly [HostProbeWindow, string][] = [
  ['15m', '15 分钟'],
  ['1h', '1 小时'],
  ['6h', '6 小时'],
  ['24h', '24 小时'],
  ['168h', '7 天'],
]

function fmtBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return '—'
  const abs = Math.abs(bytes)
  if (abs >= 1024 ** 4) return `${(bytes / 1024 ** 4).toFixed(2)} TiB`
  if (abs >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GiB`
  if (abs >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(2)} MiB`
  if (abs >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`
  return `${Math.round(bytes)} B`
}

function fmtMbps(mbps: number | null | undefined): string {
  if (mbps == null || !Number.isFinite(mbps)) return '—'
  if (mbps >= 100) return `${mbps.toFixed(1)} Mbps`
  if (mbps >= 10) return `${mbps.toFixed(2)} Mbps`
  return `${mbps.toFixed(3)} Mbps`
}

function fmtCny(val: number | null | undefined): string {
  if (val == null || !Number.isFinite(val)) return '—'
  return `¥${val.toFixed(2)}`
}

function bwTierCost(mbps: number, tier1: number, tier2: number): number {
  const m = Math.max(0, Math.round(mbps))
  if (m <= 5) return m * tier1
  return 5 * tier1 + (m - 5) * tier2
}

function pctTone(pct: number | null | undefined): '' | 'warn' | 'bad' {
  if (pct == null || !Number.isFinite(pct)) return ''
  if (pct >= 85) return 'bad'
  if (pct >= 70) return 'warn'
  return ''
}

function usablePercentage(value: number | null | undefined) {
  return value != null && Number.isFinite(value) && value >= 0 && value <= 100
}

function Sparkline({
  title,
  unit,
  series,
  lines,
  refLine,
  fixedMax,
}: {
  title: string
  unit: string
  series: HostProbeData['series']
  lines: { key: 'tx_mbps' | 'rx_mbps' | 'cpu_pct' | 'mem_pct' | 'disk_pct'; label: string; color: string }[]
  refLine?: { value: number; label: string; color: string }
  fixedMax?: number
}) {
  const w = 440
  const h = 112
  const padL = 36
  const padR = 10
  const padT = 10
  const padB = 18
  const plotW = w - padL - padR
  const plotH = h - padT - padB

  const allVals: number[] = []
  for (const row of series) {
    for (const l of lines) {
      const v = row[l.key]
      if (typeof v === 'number' && Number.isFinite(v)) allVals.push(v)
    }
  }
  if (refLine && Number.isFinite(refLine.value)) allVals.push(refLine.value)
  const rawMax = fixedMax ?? Math.max(0.1, ...allVals) * 1.15
  const yMax = rawMax > 0 ? rawMax : 1

  const firstTs = series[0]?.at
  const lastTs = series[series.length - 1]?.at
  const xOf = (ts: number) =>
    lastTs <= firstTs ? padL + plotW / 2 : padL + ((ts - firstTs) / (lastTs - firstTs)) * plotW
  const yOf = (v: number) => padT + plotH - Math.min(1, Math.max(0, v / yMax)) * plotH

  const fmtClock = (ts?: number) =>
    ts ? new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }) : ''

  return (
    <div className="hp-spark">
      <div className="hp-spark-head">
        <strong>{title}</strong>
        <div className="hp-legend">
          {lines.map((l) => (
            <span key={l.key}>
              <i style={{ background: l.color }} />
              {l.label}
            </span>
          ))}
        </div>
      </div>
      {series.length >= 2 ? (
        <svg viewBox={`0 0 ${w} ${h}`} className="hp-svg" role="img" aria-label={title}>
          {[0, 0.5, 1].map((frac) => {
            const y = padT + plotH * (1 - frac)
            const label = yMax * frac
            return (
              <g key={frac}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="var(--line)" strokeWidth="1" />
                <text x={padL - 4} y={y + 3} textAnchor="end" fontSize="9.5" fill="var(--muted)">
                  {label >= 10 ? label.toFixed(0) : label.toFixed(1)}
                  {unit}
                </text>
              </g>
            )
          })}
          {refLine && refLine.value > 0 && (
            <g>
              <line
                x1={padL}
                y1={yOf(refLine.value)}
                x2={w - padR}
                y2={yOf(refLine.value)}
                stroke={refLine.color}
                strokeWidth="1"
                strokeDasharray="4 3"
              />
              <text
                x={w - padR - 2}
                y={Math.max(padT + 9, yOf(refLine.value) - 3)}
                textAnchor="end"
                fontSize="9.5"
                fill={refLine.color}
              >
                {refLine.label}
              </text>
            </g>
          )}
          {lines.map((l) => {
            let start = true
            const path = series.map((row) => {
              const v = row[l.key]
              if (typeof v !== 'number' || !Number.isFinite(v)) {
                start = true
                return ''
              }
              const command = start ? 'M' : 'L'
              start = false
              return command + xOf(row.at).toFixed(1) + ',' + yOf(v).toFixed(1)
            }).join(' ')
            return (
              <path
                key={l.key}
                fill="none"
                stroke={l.color}
                strokeWidth="1.8"
                strokeLinejoin="round"
                strokeLinecap="round"
                d={path}
              />
            )
          })}
          <text x={padL} y={h - 3} fontSize="9.5" fill="var(--muted)">
            {fmtClock(firstTs)}
          </text>
          <text x={w - padR} y={h - 3} textAnchor="end" fontSize="9.5" fill="var(--muted)">
            {fmtClock(lastTs)}
          </text>
        </svg>
      ) : (
        <div className="hp-spark-empty">当前窗口的采样点不足，暂时无法绘制趋势</div>
      )}
    </div>
  )
}

export function HostProbePanel({ refreshTick, demo }: { refreshTick?: number; demo?: boolean }) {
  const [windowKey, setWindowKey] = useState<HostProbeWindow>('1h')
  const [result, setResult] = useState<HostProbeData | null>(null)
  const requestId = useRef(0)
  const data = result?.window === windowKey ? result : null
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState('')
  const [trafficPrice, setTrafficPrice] = useState<string>('')
  const [bwTargetMbps, setBwTargetMbps] = useState<string>('')

  async function load(force = false) {
    const id = ++requestId.current
    setLoading(true)
    try {
      const res = await api<HostProbeData>(
        `ops/host-probe?window=${windowKey}${force ? '&refresh=true' : ''}`,
      )
      if (id !== requestId.current) return
      if (res.window !== windowKey || !res.host || !res.probes || !Array.isArray(res.series) ||
          !res.series.every(sample => Number.isFinite(sample?.at)) || !Number.isFinite(res.at) ||
          !Number.isSafeInteger(res.samples) || res.samples < 0 || !res.traffic_billing || !res.bandwidth_billing) {
        setErr('返回的时间窗口或探针数据不完整')
        return
      }
      setResult(res)
      setErr('')
    } catch (e) {
      if (id === requestId.current) setErr(errorMessage(e))
    } finally {
      if (id === requestId.current) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    return () => { requestId.current++ }
  }, [windowKey, refreshTick])

  const unitPrice = useMemo(() => {
    const parsed = Number(trafficPrice)
    if (trafficPrice.trim()) return Number.isFinite(parsed) && parsed >= 0 ? parsed : NaN
    return data?.traffic_billing.unit_price_cny_per_gib ?? NaN
  }, [trafficPrice, data])

  const calc = useMemo(() => {
    if (!data?.host.interface || !Number.isFinite(data.observed_seconds) || !(data.observed_seconds > 0)) return null
    const tb = data.traffic_billing
    const bb = data.bandwidth_billing
    if (![tb.window_tx_gib, tb.projected_gib_per_month, tb.projected_gib_per_day, tb.tx_gib_per_hour,
         tb.unit_price_cny_per_gib, bb.recommended_mbps, bb.p95_recommended_mbps, bb.tier1_cny_per_mbps,
         bb.tier2_cny_per_mbps].every(n => Number.isFinite(n) && n >= 0)) return null
    const winCost = tb.window_tx_gib * unitPrice
    const monthTrafficCost = tb.projected_gib_per_month * unitPrice

    const customMbps = Number(bwTargetMbps)
    const targetMbps =
      bwTargetMbps.trim() && Number.isInteger(customMbps) && customMbps >= 1 && customMbps <= 1000
        ? customMbps
        : bb.recommended_mbps
    const monthBwCost = bwTierCost(targetMbps, bb.tier1_cny_per_mbps, bb.tier2_cny_per_mbps)
    const monthP95BwCost = bwTierCost(
      bb.p95_recommended_mbps,
      bb.tier1_cny_per_mbps,
      bb.tier2_cny_per_mbps,
    )
    const cheaper = monthTrafficCost === monthBwCost ? null : monthTrafficCost < monthBwCost ? 'traffic' : 'bandwidth'
    const savings = Math.abs(monthBwCost - monthTrafficCost)
    return {
      winCost,
      monthTrafficCost,
      targetMbps,
      monthBwCost,
      monthP95BwCost,
      cheaper,
      savings,
    }
  }, [data, unitPrice, bwTargetMbps])

  const cpu = data?.probes.cpu
  const mem = data?.probes.memory
  const disk = data?.probes.disk
  const tb = data?.traffic_billing
  const bb = data?.bandwidth_billing

  const cpuTone = pctTone(cpu?.used_pct)
  const memTone = pctTone(mem?.used_pct)
  const diskTone = pctTone(disk?.used_pct)

  return (
    <section className="panel hp-panel" aria-label="控制台宿主机探针与网络费用估算">
      <div className="panel-head">
        <h2>
          <Server size={17} />
          控制台宿主机探针 · 网络费用估算
          {data?.host.interface && <span className="tag">{data.host.interface}</span>}
          {data?.host.hostname && <span className="tag">{data.host.hostname}</span>}
          {data && data.observed_seconds > 0 && (
            <span className="tag">已采样 {fmtDuration(data.observed_seconds)}</span>
          )}
        </h2>
        <div className="hp-controls">
          <div className="wb-chips" role="group" aria-label="计费统计窗口">
            {WINDOWS.map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="wb-chip"
                aria-pressed={windowKey === key}
                onClick={() => {
                  if (key !== windowKey) {
                    requestId.current++
                    setErr('')
                    setResult(null)
                    setLoading(true)
                    setWindowKey(key)
                  }
                }}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="btn sm"
            onClick={() => void load(true)}
            disabled={loading}
            title="立即刷新宿主机探针"
          >
            <RefreshCw size={14} className={loading ? 'rotate' : ''} /> 刷新
          </button>
        </div>
      </div>

      <p className="subtle hp-source" role="status">
        {demo ? '演示模式使用模拟样本。' : '采样来自运行控制台的机器。分机部署时，指标与业务 Host 无关。'}
        {data && <> 最近样本 {fmtTime(data.at)} · {data.samples} 个采样点{loading && ' · 更新中…'}{err && ' · 以下为上次成功数据'}</>}
      </p>
      {err && (
        <div className="wb-sub-banner" role="alert" style={{ marginBottom: 12 }}>
          宿主机探针读取失败：{err}
        </div>
      )}

      {!data && loading ? (
        <div className="empty">正在采集宿主机 CPU / 内存 / 磁盘与网卡计费指标…</div>
      ) : data ? (
        <div className="stack">
          {/* 1. 简单 CPU / 内存 / 磁盘探针 */}
          <div className="hp-probes numeric">
            <div className={`hp-probe-card ${cpuTone}`}>
              <div className="hp-probe-head">
                <span>
                  <Cpu size={15} /> CPU 探针
                </span>
                <span className="subtle">{cpu ? `${cpu.cores} 核` : '—'}</span>
              </div>
              <div className="hp-probe-val">
                {cpu?.used_pct != null && usablePercentage(cpu.used_pct) ? `${cpu.used_pct.toFixed(1)}%` : '—'}
              </div>
              {cpu?.used_pct != null && usablePercentage(cpu.used_pct) && (
                <meter
                  className={cpuTone}
                  aria-label="CPU 使用率"
                  value={cpu.used_pct}
                  min={0}
                  max={100}
                />
              )}
              <div className="hp-probe-sub">
                负载 {cpu?.load1 != null ? `${cpu.load1} / ${cpu.load5} / ${cpu.load15}` : '—'}
                {data.host.uptime_seconds != null && ` · 运行 ${fmtDuration(data.host.uptime_seconds)}`}
              </div>
            </div>

            <div className={`hp-probe-card ${memTone}`}>
              <div className="hp-probe-head">
                <span>
                  <MemoryStick size={15} /> 内存探针
                </span>
                <span className="subtle">{mem ? fmtBytes(mem.total_bytes) : '—'}</span>
              </div>
              <div className="hp-probe-val">
                {mem && usablePercentage(mem.used_pct) ? `${mem.used_pct.toFixed(1)}%` : '—'}
              </div>
              {mem && usablePercentage(mem.used_pct) && (
                <meter
                  className={memTone}
                  aria-label="内存使用率"
                  value={mem.used_pct}
                  min={0}
                  max={100}
                />
              )}
              <div className="hp-probe-sub">
                {mem
                  ? `已用 ${fmtBytes(mem.used_bytes)} · 可用 ${fmtBytes(mem.available_bytes)}${
                      mem.swap_total_bytes > 0 ? ` · Swap ${fmtBytes(mem.swap_used_bytes)}` : ''
                    }`
                  : '当前环境无 /proc/meminfo'}
              </div>
            </div>

            <div className={`hp-probe-card ${diskTone}`}>
              <div className="hp-probe-head">
                <span>
                  <HardDrive size={15} /> 磁盘探针
                </span>
                <span className="subtle">{disk ? `${disk.mount} · ${fmtBytes(disk.total_bytes)}` : '—'}</span>
              </div>
              <div className="hp-probe-val">
                {disk && usablePercentage(disk.used_pct) ? `${disk.used_pct.toFixed(1)}%` : '—'}
              </div>
              {disk && usablePercentage(disk.used_pct) && (
                <meter
                  className={diskTone}
                  aria-label="磁盘使用率"
                  value={disk.used_pct}
                  min={0}
                  max={100}
                />
              )}
              <div className="hp-probe-sub">
                {disk
                  ? `已用 ${fmtBytes(disk.used_bytes)} · 剩余 ${fmtBytes(disk.free_bytes)}`
                  : '当前环境无 statvfs'}
              </div>
            </div>
          </div>

          {!calc && <p className="subtle ops-note">缺少网卡、有效观测时长或计费数据，暂不估算网络费用。</p>}
          {calc && <p className="subtle ops-note">按当前窗口的实际观测时长和试算单价折算 30 天。网卡可能包含内网流量，实际费用以服务商账单为准。</p>}
          {tb && bb && calc && (
            <div className="grid-two hp-billing-grid">
              <div className="hp-billing-card">
                <div className="hp-billing-head">
                  <h3>
                    <ArrowDownUp size={15} />
                    流量估算（按网卡出网量）
                  </h3>
                  {calc.cheaper === 'traffic' && Number.isFinite(calc.savings) && (
                    <span className="tag ok">更省 ≈ {fmtCny(calc.savings)}/月</span>
                  )}
                </div>
                <div className="hp-kv-grid numeric">
                  <div>
                    <small>窗口出网流量</small>
                    <b>{fmtBytes(tb.window_tx_bytes)}</b>
                    <span className="subtle">入网参考 {fmtBytes(tb.window_rx_bytes)}（未计费）</span>
                  </div>
                  <div>
                    <small>折合日 / 月出网</small>
                    <b>{tb.projected_gib_per_day.toFixed(2)} GiB/天</b>
                    <span className="subtle">月推算 {tb.projected_gib_per_month.toFixed(1)} GiB/月</span>
                  </div>
                  <div>
                    <small>窗口估算费用</small>
                    <b>{fmtCny(calc.winCost)}</b>
                    <span className="subtle">{tb.tx_gib_per_hour.toFixed(3)} GiB/小时</span>
                  </div>
                  <div>
                    <small>月度费用推算（30天）</small>
                    <b className="hp-accent">{fmtCny(calc.monthTrafficCost)}</b>
                    <span className="subtle">开机累计出网 {fmtBytes(tb.total_tx_bytes)}</span>
                  </div>
                </div>
                <label className="hp-price-input">
                  <span>流量单价（元/GiB）</span>
                  <input
                    type="number"
                    min="0"
                    step="0.05"
                    placeholder={String(tb.unit_price_cny_per_gib)}
                    value={trafficPrice}
                    onChange={(e) => setTrafficPrice(e.target.value)}
                  />
                </label>
                {!Number.isFinite(unitPrice) && <span role="alert" className="ops-failure">请填写非负单价，或清空以使用上报单价。</span>}
              </div>

              <div className="hp-billing-card">
                <div className="hp-billing-head">
                  <h3>
                    <Gauge size={15} />
                    带宽估算（固定 / 峰值带宽）
                  </h3>
                  {calc.cheaper === 'bandwidth' && Number.isFinite(calc.savings) && (
                    <span className="tag ok">更省 ≈ {fmtCny(calc.savings)}/月</span>
                  )}
                </div>
                <div className="hp-kv-grid numeric">
                  <div>
                    <small>实时出网 / 入网带宽</small>
                    <b>{fmtMbps(bb.current_tx_mbps)}</b>
                    <span className="subtle">入网 {fmtMbps(bb.current_rx_mbps)}</span>
                  </div>
                  <div>
                    <small>窗口出网 P95 / 峰值</small>
                    <b>
                      {fmtMbps(bb.p95_tx_mbps)} / {fmtMbps(bb.peak_tx_mbps)}
                    </b>
                    <span className="subtle">均值 {fmtMbps(bb.avg_tx_mbps)} · 入网峰值 {fmtMbps(bb.peak_rx_mbps)}</span>
                  </div>
                  <div>
                    <small>按 P95 档位估算</small>
                    <b>
                      {bb.p95_recommended_mbps} Mbps · {fmtCny(calc.monthP95BwCost)}/月
                    </b>
                    <span className="subtle">按峰值需 {bb.recommended_mbps} Mbps</span>
                  </div>
                  <div>
                    <small>固定带宽月费（{calc.targetMbps}M）</small>
                    <b className="hp-accent">{fmtCny(calc.monthBwCost)}</b>
                    <span className="subtle">
                      ≤5M ¥{bb.tier1_cny_per_mbps}/M · &gt;5M ¥{bb.tier2_cny_per_mbps}/M
                    </span>
                  </div>
                </div>
                <label className="hp-price-input">
                  <span>试算固定带宽（Mbps）</span>
                  <input
                    type="number"
                    min="1"
                    max="1000"
                    step="1"
                    placeholder={String(bb.recommended_mbps)}
                    value={bwTargetMbps}
                    onChange={(e) => setBwTargetMbps(e.target.value)}
                  />
                </label>
                {bwTargetMbps && Number(bwTargetMbps) !== calc.targetMbps &&
                  <span role="alert" className="ops-failure">请输入 1–1000 的整数，当前试算使用推荐带宽。</span>}
              </div>
            </div>
          )}

          {/* 3. 迷你趋势折线图 */}
          <div className="grid-two">
            <Sparkline
              title="出网 / 入网带宽趋势（Mbps）"
              unit="M"
              series={data.series}
              lines={[
                { key: 'tx_mbps', label: '出网 TX', color: '#5556db' },
                { key: 'rx_mbps', label: '入网 RX', color: '#08795f' },
              ]}
              refLine={
                bb && Number.isFinite(bb.p95_tx_mbps) && bb.p95_tx_mbps > 0
                  ? { value: bb.p95_tx_mbps, label: `TX P95 ${bb.p95_tx_mbps.toFixed(2)}M`, color: '#c54744' }
                  : undefined
              }
            />
            <Sparkline
              title="宿主机资源趋势（CPU / 内存 / 磁盘 %）"
              unit="%"
              series={data.series}
              fixedMax={100}
              lines={[
                { key: 'cpu_pct', label: 'CPU', color: '#5556db' },
                { key: 'mem_pct', label: '内存', color: '#08795f' },
                { key: 'disk_pct', label: '磁盘', color: '#c57b17' },
              ]}
            />
          </div>
        </div>
      ) : null}
    </section>
  )
}
