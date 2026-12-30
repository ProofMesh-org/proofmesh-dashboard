import type { OpsSummary, Overview, Sample, Snapshot } from './types'

export function measurement(value: unknown, fractional = false): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER)
    return null
  return fractional || Number.isSafeInteger(value) ? value : null
}

export function percentage(part: unknown, total: unknown): number | null {
  const n = measurement(part)
  const d = measurement(total)
  return n == null || !d || n > d ? null : (n / d) * 100
}

export function sourceHealth(services: Snapshot['services']) {
  const active = services.filter(({ status }) => status !== 'retired')
  const failed = active.filter(({ status }) => status !== 'ok')
  const available = active.length - failed.length
  return {
    failed,
    label: active.length ? `${available} / ${active.length}` : '未上报',
    healthy: active.length > 0 && !failed.length,
  }
}

export function freshness(at: number, now: number) {
  if (!measurement(at) || !Number.isFinite(new Date(at * 1000).getTime())) return '无法确认采样时间'
  const age = now / 1000 - at
  if (age < -90) return '采样时间超前，请核对时钟'
  if (age > 90) return '快照已超过 90 秒，请刷新并检查采集服务'
  return ''
}

// A successful HTTP response can still lack the fields consumed by individual views.
export function hasOverview(data: Overview) {
  const snap = data?.snapshot
  return (
    !!snap?.metrics &&
    typeof snap.metrics === 'object' &&
    !!measurement(snap.at) &&
    Number.isFinite(new Date(snap.at * 1000).getTime()) &&
    [snap.services, snap.models, snap.alerts, snap.jobs, snap.capacity, snap.builds,
      data.history, data.tools, data.audit].every(hasRows) &&
    snap.models.every((row) => typeof row.name === 'string') &&
    data.tools.every((tool) => hasRows(tool.rows))
  )
}

function hasRows(value: unknown): boolean {
  return Array.isArray(value) && value.every((row) => row !== null && typeof row === 'object')
}

export function hasSummary(ops: OpsSummary) {
  return (
    !!ops?.outcomes && !!ops.roles && !!ops.runtime && !!ops.pool_perf &&
    [ops.alerts, ops.workers, ops.activity?.verifications, ops.activity?.completions,
      ops.activity?.leases].every(hasRows)
  )
}

// Only export the public numeric sample schema. Unknown and imprecise values
// stay blank, including when the first row lacks one of the later counters.
const columns = [
  'at', 'tokens', 'input', 'output', 'exploration', 'compile_seconds', 'attempts',
  'passed', 'online', 'busy', 'slots', 'queued', 'p95_ms', 'workers', 'active_tasks', 'verified',
] as const satisfies readonly (keyof Sample)[]

export function sampleCsv(history: Sample[]) {
  return [
    columns.join(','),
    ...history.map((row) =>
      columns.map((key) => measurement(row[key], key === 'compile_seconds' || key === 'p95_ms') ?? '').join(','),
    ),
  ].join('\r\n')
}

export function menuTarget(key: string, current: number, length: number) {
  switch (key) {
    case 'Home': return 0
    case 'End': return length - 1
    case 'ArrowDown': return (current + 1) % length
    case 'ArrowUp': return (current + length - 1) % length
    default: return null
  }
}
