import { useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { ChartSpline } from 'lucide-react'
import { axisStep, curves, increments, type Counter, type Point } from './series'
import type { Overview } from './types'
import './trend.css'

const metrics = {
  tokens: { label: '自报 Token', unit: 'Token' },
  attempts: { label: '核验次数', unit: '次' },
  compile_seconds: { label: '编译用时（秒）', unit: '秒' },
}
const issues = {
  gap: '缺少相邻采样',
  missing: '指标未上报',
  invalid: '数值无效或超出精度范围',
  reset: '累计值回退',
}
const axis = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumSignificantDigits: 3 })
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 })
const day = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' })
const clockOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } as const
const clock = new Intl.DateTimeFormat('zh-CN', clockOptions)
const exact = new Intl.DateTimeFormat('zh-CN', { ...clockOptions, second: '2-digit' })

function axisLabel(n: number) {
  if (n >= 1e14 || (n > 0 && n < 0.01)) return Number(n.toPrecision(3)).toExponential().replace('+', '')
  return axis.format(n)
}

function range({ from, at }: Point) {
  const start = from * 1000,
    end = at * 1000
  const endDay = day.format(start) === day.format(end) ? '' : day.format(end) + ' '
  return `${day.format(start)} ${exact.format(start)} – ${endDay}${exact.format(end)}`
}

function amount(point: Point, key: Counter) {
  if (point.issue) return issues[point.issue]
  const n = point.value!
  return `${n > 0 && n < 0.001 ? '<0.001' : number.format(n)} ${metrics[key].unit}`
}

type PlotProps = { points: Point[]; metric: Counter; hours: number; end: number }

function Plot({ points, metric, hours, end }: PlotProps) {
  const gradient = useId()
  const [cursor, setCursor] = useState<number | null>(null)
  const n = points.length
  const tick = useMemo(
    () => axisStep(points.reduce((peak, p) => Math.max(peak, p.value ?? 0), 0), metric),
    [points, metric],
  )
  const y = (value: number) => 100 - (value / (4 * tick)) * 100
  const lines = useMemo(
    () => curves(points.map((p) => (p.value == null ? null : y(p.value)))),
    [points, tick],
  )
  const x = (i: number) => `${(i / n) * 100}%`
  const selected = Math.min(cursor ?? n - 1, n - 1)
  const active = points[selected]
  const left = x(selected + 1)
  const top = active.value == null ? null : y(active.value)
  const time = range(active),
    value = amount(active, metric)
  const divisions = hours === 168 ? 7 : 6

  function track(event: PointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect()
    if (rect.width <= 0) return
    const index = Math.round((n * (event.clientX - rect.left)) / rect.width) - 1
    setCursor(Math.max(0, Math.min(n - 1, index)))
  }

  function navigate(event: KeyboardEvent<HTMLDivElement>) {
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        setCursor(Math.max(0, selected - 1))
        break
      case 'ArrowRight':
      case 'ArrowUp':
        setCursor(Math.min(n - 1, selected + 1))
        break
      case 'Home':
        setCursor(0)
        break
      case 'End':
        setCursor(n - 1)
        break
      case 'Escape':
        setCursor(null)
        break
      default:
        return
    }
    event.preventDefault()
  }

  return (
    <div
      className="trend-plot numeric"
      role="slider"
      tabIndex={0}
      aria-label={`${metrics[metric].label}增量，方向键查看各时段，Home 和 End 跳至首末时段`}
      aria-valuemin={1}
      aria-valuemax={n}
      aria-valuenow={selected + 1}
      aria-valuetext={`${time}，${value}`}
      onPointerMove={track}
      onPointerDown={track}
      onPointerCancel={() => setCursor(null)}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'touch') setCursor(null)
      }}
      onFocus={() => setCursor((i) => i ?? n - 1)}
      onBlur={() => setCursor(null)}
      onKeyDown={navigate}
    >
      {[4, 3, 2, 1, 0].map((i) => (
        <span key={i} className="trend-grid" style={{ bottom: `${i * 25}%` }}>
          <span>{axisLabel(tick * i)}</span>
        </span>
      ))}
      <svg aria-hidden="true" viewBox={`0 0 ${n} 100`} preserveAspectRatio="none">
        <defs>
          <linearGradient id={gradient} gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2="100">
            <stop stopColor="var(--accent)" stopOpacity=".24" />
            <stop offset="1" stopColor="var(--accent)" stopOpacity=".015" />
          </linearGradient>
        </defs>
        {lines.map((line) => (
          <g key={line.start}>
            <path d={`${line.path}L${line.end},100H${line.start}Z`} fill={`url(#${gradient})`} />
            <path
              d={line.path}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.4"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </g>
        ))}
      </svg>
      {lines
        .filter((l) => l.start === l.end)
        .map((l) => (
          <span key={l.start} className="trend-dot" style={{ left: x(l.start), top: `${l.y}%` }} />
        ))}
      <div className="trend-times">
        {Array.from({ length: divisions + 1 }, (_, i) => (
          <span key={i} style={{ left: `${(i / divisions) * 100}%` }}>
            {(hours === 168 ? day : clock).format((end - (1 - i / divisions) * hours * 3600) * 1000)}
          </span>
        ))}
      </div>
      {cursor != null && (
        <>
          <span className="trend-guide" style={{ left }} />
          {top != null && <span className="trend-guide horizontal" style={{ top: `${top}%` }} />}
          <span
            className="trend-tip"
            style={{
              left: `clamp(0px, ${left} - 105px, 100% - 210px)`,
              top: (top ?? 100) > 45 ? '5%' : '60%',
            }}
          >
            {time}
            <strong>{value}</strong>
          </span>
        </>
      )}
      {top != null && <span className="trend-dot active" style={{ left, top: `${top}%` }} />}
    </div>
  )
}

export function Trend({ data, hours }: { data: Overview; hours: number }) {
  const [metric, setMetric] = useState<Counter>('tokens')
  const { history, interval, snapshot } = data
  const points = useMemo(() => increments(history, metric, snapshot.at, hours, interval), [
    history, metric, snapshot.at, hours, interval,
  ])
  const valid = points.filter((point) => point.value != null).length
  const missing = (Object.keys(issues) as (keyof typeof issues)[]).flatMap((issue) => {
    const count = points.filter((point) => point.issue === issue).length
    return count ? [issues[issue] + ' ' + count + ' 段'] : []
  })
  const duration = interval < 3600 ? `${interval / 60} 分钟` : `${interval / 3600} 小时`
  return (
    <section className="panel trend">
      <div className="panel-head">
        <h2>
          <ChartSpline size={17} />
          用量趋势
        </h2>
        <div className="trend-switch" role="group" aria-label="用量指标">
          {(Object.keys(metrics) as Counter[]).map((key) => (
            <button type="button" key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>
              {metrics[key].label}
            </button>
          ))}
        </div>
      </div>
      <div className="trend-caption subtle">
        <span>单位 {metrics[metric].unit}</span>
        {points.length > 0 && <>每 {duration} 分桶，取相邻桶末值之差</>}
        {points.length > 0 && <span>有效 {valid} / {points.length} 段</span>}
      </div>
      {missing.length > 0 && <p className="trend-gaps">{missing.join(' · ')}。缺测不计入增量。</p>}
      {valid > 0 ? (
        <Plot
          key={`${hours}-${metric}-${interval}`}
          metric={metric}
          hours={hours}
          points={points}
          end={snapshot.at}
        />
      ) : (
        <div className="empty">
          {points.length ? '暂无可用增量，请等待两个相邻时段的有效采样' : '采样间隔无效，请刷新后重试'}
        </div>
      )}
      {valid > 0 && (
        <div className="trend-latest">
          <span>末段增量 <strong>{amount(points[points.length - 1], metric)}</strong></span>
          <span>轻触、悬停或用方向键逐段查看</span>
        </div>
      )}
    </section>
  )
}
