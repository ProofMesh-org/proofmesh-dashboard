import assert from 'node:assert/strict'
import test from 'node:test'
import {
  freshness, hasOverview, hasSummary, measurement, menuTarget, percentage, sampleCsv, sourceHealth,
} from '../src/monitor.ts'

test('unknown, unsafe and inconsistent counters cannot become zeros or valid percentages', () => {
  for (const value of [undefined, null, NaN, Infinity, -1, 1.25, true, '2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.equal(measurement(value), null)
    assert.equal(percentage(value, 100), null)
    assert.equal(percentage(0, value), null)
  }
  assert.equal(measurement(1.25, true), 1.25)
  assert.equal(measurement(0), 0)
  assert.equal(percentage(0, 4), 0)
  assert.equal(percentage(0, 0), null)
  assert.equal(percentage(5, 4), null)
  assert.equal(percentage(3, 4), 75)
})

test('only active service reports affect health and an empty report is unknown', () => {
  const retired = { key: 'goldbach', status: 'retired' }
  const live = { key: 'live', status: 'ok' }
  const pool = { key: 'pool', status: 'timeout' }
  assert.deepEqual(sourceHealth([]), { failed: [], label: '未上报', healthy: false })
  assert.deepEqual(sourceHealth([retired]), sourceHealth([]))
  assert.equal(sourceHealth([live, retired]).healthy, true)
  assert.deepEqual(sourceHealth([live, retired, pool]), { failed: [pool], label: '1 / 2', healthy: false })
})

test('sampling time is distinct from the receipt time and detects stale or skewed clocks', () => {
  const sampledAt = 1_800_000_001
  const now = sampledAt * 1000
  assert.equal(freshness(sampledAt, now + 90000), '')
  assert.match(freshness(sampledAt, now + 90001), /90 秒/)
  assert.match(freshness(sampledAt, now - 91000), /时钟/)
  for (const at of [undefined, null, 0, -1, Number.MAX_SAFE_INTEGER]) {
    assert.match(freshness(at, now), /无法确认/)
  }
})

test('an HTTP success with incomplete monitoring payloads is not a successful read', () => {
  const overview = {
    snapshot: { at: 1_800_000_000, metrics: {}, services: [], models: [], alerts: [], jobs: [], capacity: [], builds: [] },
    history: [], audit: [], tools: [],
  }
  const summary = {
    outcomes: {}, runtime: {}, roles: {}, pool_perf: {}, alerts: [], workers: [],
    activity: { verifications: [], completions: [], leases: [] },
  }
  assert.equal(hasOverview(overview), true)
  assert.equal(hasSummary(summary), true)
  assert.equal(hasOverview({}), false)
  assert.equal(hasSummary({}), false)
  assert.equal(hasOverview({ ...overview, history: null }), false)
  assert.equal(hasOverview({ ...overview, history: [null] }), false)
  assert.equal(hasOverview({ ...overview, snapshot: { ...overview.snapshot, at: Number.MAX_SAFE_INTEGER } }), false)
  assert.equal(hasOverview({ ...overview, snapshot: { ...overview.snapshot, models: [{ name: null }] } }), false)
  assert.equal(hasOverview({ ...overview, tools: [{ key: 'invalid' }] }), false)
  assert.equal(hasSummary({ ...summary, activity: {} }), false)
  assert.equal(hasSummary({ ...summary, workers: [null] }), false)
})

test('CSV exports only known metrics, preserves zero and durations, and leaves gaps blank', () => {
  const csv = sampleCsv([
    { at: 1, tokens: 0, queued: null, unexpected: '=1+1', p95_ms: 0.001 },
    { at: 2, tokens: Number.MAX_SAFE_INTEGER + 1, queued: 0, compile_seconds: 1.25, input: '=123' },
  ])
  const [columns, first, last] = csv.split('\r\n').map((line) => line.split(','))
  assert.equal(columns.length, first.length)
  assert.equal(columns.length, last.length)
  assert.equal(first[columns.indexOf('tokens')], '0')
  assert.equal(first[columns.indexOf('queued')], '')
  assert.equal(first[columns.indexOf('p95_ms')], '0.001')
  assert.equal(last[columns.indexOf('tokens')], '')
  assert.equal(last[columns.indexOf('queued')], '0')
  assert.equal(last[columns.indexOf('compile_seconds')], '1.25')
  assert.doesNotMatch(csv, /unexpected|=/)
})

test('the nine menu links support bounds, wrapping and native Tab or Enter', () => {
  assert.equal(menuTarget('Home', 4, 9), 0)
  assert.equal(menuTarget('End', 4, 9), 8)
  assert.equal(menuTarget('ArrowDown', 8, 9), 0)
  assert.equal(menuTarget('ArrowUp', 0, 9), 8)
  assert.equal(menuTarget('ArrowDown', 4, 9), 5)
  assert.equal(menuTarget('ArrowUp', 4, 9), 3)
  assert.equal(menuTarget('Tab', 4, 9), null)
  assert.equal(menuTarget('Enter', 4, 9), null)
})
