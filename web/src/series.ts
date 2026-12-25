import type { Sample } from './types'

export type Counter = 'tokens' | 'attempts' | 'compile_seconds'
export type Point = {
  from: number
  at: number
  value: number | null
  issue: 'gap' | 'missing' | 'invalid' | 'reset' | null
}

function valid(value: number, key: Counter) {
  // Durations can contain fractions of a second. Counts must be exact.
  return (
    value >= 0 &&
    value <= Number.MAX_SAFE_INTEGER &&
    (key === 'compile_seconds' ? Number.isFinite(value) : Number.isSafeInteger(value))
  )
}

/** Match Store.series: right-closed buckets, with (start - step, start] as the baseline. */
export function increments(
  history: Sample[],
  key: Counter,
  end: number,
  hours: number,
  step: number,
): Point[] {
  const start = end - hours * 3600
  const n = (end - start) / step
  if (!Number.isSafeInteger(step) || step <= 0 || !Number.isSafeInteger(n) || n <= 0 || n > 1000) return []
  const buckets: Sample[] = []
  for (const row of history) {
    if (!Number.isSafeInteger(row.at) || row.at <= start - step || row.at > end) continue
    const i = Math.ceil((row.at - start) / step)
    if (!buckets[i] || row.at >= buckets[i].at) buckets[i] = row
  }

  return Array.from({ length: n }, (_, i) => {
    const before = buckets[i],
      after = buckets[i + 1]
    const a = before?.[key],
      b = after?.[key]
    const point = {
      from: before?.at ?? start + i * step,
      at: after?.at ?? start + (i + 1) * step,
      value: null,
    }
    if (!before || !after) return { ...point, issue: 'gap' }
    if (a == null || b == null) return { ...point, issue: 'missing' }
    if (!valid(a, key) || !valid(b, key)) return { ...point, issue: 'invalid' }
    if (b < a) return { ...point, issue: 'reset' }
    return { ...point, value: b - a, issue: null }
  })
}

export function axisStep(peak: number, key: Counter) {
  const target = peak / 4
  if (!target || (target <= 1 && key !== 'compile_seconds')) return 1
  const scale = 10 ** Math.floor(Math.log10(target))
  const unit = [1, 1.25, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find((m) => m * scale >= target) ?? 10
  return key === 'compile_seconds' ? scale * unit : Math.ceil(scale * unit)
}

// Equal x spacing. The harmonic mean limits both control points to the
// neighboring values, with a horizontal tangent at every turning point.
function slope(left: number, right: number) {
  return left * right > 0 ? (2 * left * right) / (left + right) : 0
}

export function curves(heights: (number | null)[]) {
  const runs: { start: number; end: number; y: number; path: string }[] = []
  for (let i = 0; i < heights.length; i++) {
    const y = heights[i]
    if (y == null) continue
    const start = i + 1
    let path = `M${start},${y}`
    while (heights[i + 1] != null) {
      const x = i + 1,
        a = heights[i]!,
        b = heights[i + 1]!
      const da = slope(a - (heights[i - 1] ?? a), b - a)
      const db = slope(b - a, (heights[i + 2] ?? b) - b)
      path += `C${x + 1 / 3},${a + da / 3} ${x + 2 / 3},${b - db / 3} ${x + 1},${b}`
      i++
    }
    runs.push({ start, end: i + 1, y, path })
  }
  return runs
}
