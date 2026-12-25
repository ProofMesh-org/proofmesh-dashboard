import assert from 'node:assert/strict'
import test from 'node:test'
import { axisStep, curves, increments } from '../src/series.ts'

const start = 1_798_404_527
const at = (offset, tokens) => ({ at: start + offset, tokens })
const hour = (rows) => increments(rows, 'tokens', start + 3600, 1, 60)
const byMinute = (...values) => hour(values.map((value, i) => at(i * 60, value)))

test('each dashboard window has one increment per interval including the end', () => {
  for (const [hours, step, count] of [
    [1, 60, 60],
    [6, 300, 72],
    [24, 900, 96],
    [168, 7200, 84],
  ]) {
    const rows = Array.from({ length: count + 1 }, (_, i) => at(i * step, 10 + 2 * i))
    const points = increments(rows, 'tokens', start + hours * 3600, hours, step)
    assert.equal(points.length, count)
    assert.ok(points.every((point) => point.value === 2 && point.at - point.from === step))
    assert.equal(points.at(-1).at, start + hours * 3600)
  }
})

test('right-closed buckets use the latest observation and ignore stale or future readings', () => {
  const points = hour([
    at(59, 120),
    at(-60, 0),
    at(-1, 100),
    at(60, 123),
    at(61, 131),
    at(3599, 250),
    at(3540, 220),
    at(3541, 230),
    at(3600, 280),
    at(3601, 999),
  ])
  assert.deepEqual(points[0], { from: start - 1, at: start + 60, value: 23, issue: null })
  assert.equal(points[1].value, 8)
  assert.equal(points.at(-1).value, 60)
  assert.equal(hour([at(-60, 50), at(0, 100), at(60, 101), at(60, 102)])[0].value, 2)
  assert.equal(hour([at(-60, 50), at(1, 100)])[0].issue, 'gap')
})

test('missing buckets break both neighboring intervals, while observed zero stays zero', () => {
  const points = hour([at(0, 2), at(120, 10), at(180, 10), at(240, 13)])
  assert.deepEqual(
    points.slice(0, 4).map((p) => p.value),
    [null, null, 0, 3],
  )
  assert.equal(points[0].issue, 'gap')
  assert.equal(points[1].issue, 'gap')
  assert.ok(byMinute(0).every((p) => p.value === null))
  assert.ok(hour([]).every((p) => p.value === null))
})

test('counter resets and missing reports do not contribute guessed values', () => {
  const points = byMinute(50, 10, 12, null, 18, 21)
  assert.deepEqual(
    points.slice(0, 5).map((p) => p.value),
    [null, 2, null, null, 3],
  )
  assert.deepEqual(
    points.slice(0, 5).map((p) => p.issue),
    ['reset', null, 'missing', 'missing', null],
  )
  assert.equal(hour([at(0, 50), at(50, 80), at(60, null)])[0].issue, 'missing')
})

test('counts require safe integers, only compile durations accept fractions', () => {
  const max = Number.MAX_SAFE_INTEGER
  assert.equal(byMinute(max - 1, max)[0].value, 1)
  for (const value of [NaN, Infinity, -1, 2.5, '100', true, max + 1]) {
    assert.deepEqual(
      byMinute(0, value, 100)
        .slice(0, 2)
        .map((p) => p.issue),
      ['invalid', 'invalid'],
    )
  }
  const rows = [1.25, 2.75, max + 1].map((n, i) => ({ at: start + i * 60, compile_seconds: n, attempts: n }))
  const seconds = increments(rows, 'compile_seconds', start + 3600, 1, 60)
  assert.equal(seconds[0].value, 1.5)
  assert.equal(seconds[1].issue, 'invalid')
  assert.equal(increments(rows, 'attempts', start + 3600, 1, 60)[0].issue, 'invalid')
})

test('axis covers peak without fractional count labels or a collapsed zero range', () => {
  for (const peak of [0, 1, 3, 5, 7, 49, 1803, 498236, Number.MAX_SAFE_INTEGER]) {
    const step = axisStep(peak, 'tokens')
    assert.ok(step > 0 && Number.isInteger(step) && 4 * step >= peak)
  }
  assert.equal(axisStep(0.1, 'compile_seconds'), 0.025)
})

test('curves retain isolated points and break between disjoint runs', () => {
  const lines = curves([0, 10, null, 5, null, null, 15, 20, 23, null])
  assert.deepEqual(
    lines.map((l) => [l.start, l.end]),
    [
      [1, 2],
      [4, 4],
      [7, 9],
    ],
  )
  assert.equal(lines[1].path, 'M4,5')
  assert.deepEqual(curves([null, null]), [])
})

test('all smoothing control points stay inside the adjacent data range', () => {
  const heights = [0, 80, 83, 82, 82, 100, 0, 99]
  const [, ...pieces] = curves(heights)[0].path.split('C')
  assert.equal(pieces.length, heights.length - 1)
  pieces.forEach((piece, i) => {
    const a = heights[i],
      b = heights[i + 1]
    for (const pair of piece.split(' ')) {
      const [x, y] = pair.split(',').map(Number)
      assert.ok(i + 1 <= x && x <= i + 2)
      assert.ok(Math.min(a, b) <= y && y <= Math.max(a, b))
    }
  })
})
