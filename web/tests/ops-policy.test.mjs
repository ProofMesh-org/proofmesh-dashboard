import assert from 'node:assert/strict'
import test from 'node:test'
import {
  activeDynamic, adminCountOf, businessRestriction, canReload, correctionReceipt, editableSetting,
  githubPage, githubPath, matchesCorrection, matchesNotice, mergeNotices, noticeKey, noticePayload,
  readRoles, sameAttribution, sameRoles, tasksPage, tasksPath, validNode, validPriority, validSegment, validateNotice,
} from '../src/opsPolicy.ts'

test('maintenance, demo and read-only sessions cannot authorize business operations', () => {
  const session = { authenticated: true, mode: 'live', writable: true, csrf: 'synthetic' }
  const actions = [
    'task.policy', 'token.trust', 'token.untrust', 'token.revoke', 'github.roles', 'github.remove',
    'notice.publish', 'notice.schedule', 'notice.revoke', 'setting.update', 'tiers.reload', 'node.contributor',
  ]
  for (const action of actions) {
    assert.match(businessRestriction(session, action), /仅有维护开关/)
    assert.match(businessRestriction({ ...session, mode: 'demo' }, action), /仅可演练维护/)
    for (const restriction of [{ authenticated: false }, { writable: false }, { csrf: '' }, { mode: 'future' }]) {
      assert.match(businessRestriction({ ...session, ...restriction }, action), /只读/)
    }
  }
})

test('task priorities and object IDs agree with Host and dashboard limits', () => {
  for (const value of [1, 50, 100]) assert.equal(validPriority(value), true)
  for (const value of [0, -1, 101, 1000, 2.5, Infinity, undefined, '1']) assert.equal(validPriority(value), false)
  for (const id of ['t-a.b+1', 'task:01@A', 'A'.repeat(128)]) assert.equal(validSegment(id), true)
  for (const id of ['.', '..', 'X..A', 'X/A', 'X?token', 'X#B', '', 'A'.repeat(129)]) assert.equal(validSegment(id), false)
})

test('only supported versioned settings and explicitly ready file reloads are candidates', () => {
  const entry = { value: false, startup: true, overridden: true, version: 0 }
  const key = 'planner_can_create_tasks'
  assert.equal(editableSetting(key, entry), true)
  assert.equal(editableSetting('unknown', entry), false)
  for (const fields of [{ version: -1 }, { version: undefined }, { value: {} }, { startup: null }, { overridden: 0 }]) {
    assert.equal(editableSetting(key, { ...entry, ...fields }), false)
  }
  const tier = { supported: true, status: 'ready', version: 1 }
  assert.equal(canReload(tier), true)
  for (const invalid of [null, { ...tier, supported: false }, { ...tier, version: null }, { ...tier, status: 'pending' }]) {
    assert.equal(canReload(invalid), false)
  }
})

test('token eligibility requires a current identifiable PAT and recognized source', () => {
  const token = { token_id: 't1', token_hint: '…01', source: 'pat', active: true, expires_at: 101 }
  assert.equal(activeDynamic(token, 100), true)
  for (const fields of [{ source: 'static' }, { source: undefined }, { active: false }, { expires_at: 100 },
    { revoked_at: 99 }, { token_hint: '' }, { token_id: null }]) {
    assert.equal(activeDynamic({ ...token, ...fields }, 100), false)
  }
})

const members = Array.from({ length: 46 }, (_, i) => ({
  github_id: i + 1, login: 'user' + (i + 1), member_id: 'm-' + (i + 1),
  roles: i === 0 ? '["admin","draft_verifier"]' : ['prover'],
}))

test('local and remote member discovery use 20 rows and literal login, member and GitHub ID forms', () => {
  const local = { members, remote_search: false, total: 46 }
  assert.equal(githubPage(local, '', 2).members[0].github_id, 21)
  assert.equal(githubPage(local, '', 5).members.length, 6)
  for (const query of [' @USER34 ', 'm-34', '#34']) {
    assert.deepEqual(githubPage(local, query, 2).members, [members[33]])
  }
  const remote = { members: members.slice(20, 40), remote_search: true, total: 1609, admin_count: 5 }
  const page = githubPage(remote, 'server query', 2)
  assert.deepEqual(page.members, remote.members)
  assert.equal(page.pages, 81)
  assert.equal(page.total, 1609)
  assert.equal(githubPath(' #4&@a+b ', 3), 'ops/github?q=%234%26%40a%2Bb&offset=40')
  assert.equal(githubPath(), 'ops/github')
})

test('no last-admin conclusions from truncated, malformed or search-only data', () => {
  const data = { members, remote_search: false, total: members.length }
  assert.equal(adminCountOf(data), 1)
  assert.equal(adminCountOf({ ...data, total: 5000 }), null)
  assert.equal(adminCountOf({ ...data, remote_search: true }), null)
  assert.equal(adminCountOf({ ...data, remote_search: true, admin_count: 7 }), 7)
  assert.equal(adminCountOf({ ...data, members: Array(1000).fill(members[0]), total: 1000 }), null)
  assert.equal(adminCountOf({ ...data, members: [{ roles: '[invalid' }], total: 1 }), null)
  assert.equal(readRoles('["admin",1]'), null)
  assert.deepEqual(readRoles('[]'), [])
  assert.equal(sameRoles(['admin', 'verifier'], ['verifier', 'admin']), true)
  assert.equal(sameRoles(['admin', 'admin'], ['admin', 'prover']), false)
})

const draft = {
  audience: 'human', isPublic: false, level: 'info', action: 'inform', taskId: '',
  startsAt: '', expiresAt: '', deadline: '', body: 'first\nsecond',
}

test('notice retries bind all effective fields, including multiline text, public flag and timing', () => {
  const keys = new Map()
  const key = (changes) => noticeKey(keys, noticePayload({ ...draft, ...changes }))
  const original = key({})
  for (const change of [{ isPublic: true }, { level: 'warning' }, { audience: 'agent' }, { body: 'first second' },
    { startsAt: '2040-01-01T00:00' }, { expiresAt: '2040-01-01T01:00' }, { action: 'normal' }]) {
    assert.notEqual(key(change), original)
  }
  const focused = { action: 'focus', taskId: 'A' }
  assert.notEqual(key(focused), key({ ...focused, taskId: 'B' }))
  assert.notEqual(key(focused), key({ ...focused, deadline: '2040-01-01T01:00' }))
  assert.equal(key({ taskId: 'ignored', body: ' first\nsecond ' }), original)
  assert.equal(key({}), original)
  assert.notEqual(noticeKey(new Map(), noticePayload(draft)), original)
})

test('a broadcast is agent-only and the receipt must match its effective window, target and key', () => {
  const payload = noticePayload({ ...draft, action: 'pause', isPublic: true, taskId: 'ignored' })
  assert.equal(payload.public, false)
  assert.equal(payload.audience, 'agent')
  assert.equal(payload.task_id, null)
  const receipt = { ...payload, created_at: 5, starts_at: 5, deadline: 305, request_key: 'k' }
  assert.equal(matchesNotice(receipt, payload, 'k'), true)
  for (const change of [{ starts_at: 6 }, { deadline: 306 }, { task_id: 'x' }, { request_key: 'other' },
    { revoked_at: 8 }, { body: 'other' }, { expires_at: 350 }]) {
    assert.equal(matchesNotice({ ...receipt, ...change }, payload, 'k'), false)
  }
  assert.equal(matchesNotice({ ...receipt, expires_at: 55, deadline: 55 }, { ...payload, expires_at: 55 }, 'k'), true)
  assert.equal(validateNotice(payload, 10), '')
  for (const change of [{ action: 'focus' }, { expires_at: 9 }, { starts_at: 40, expires_at: 39 },
    { deadline: 9 }, { deadline: 55, expires_at: 54 }, { starts_at: NaN }, { body: '' }]) {
    assert.notEqual(validateNotice({ ...payload, ...change }, 10), '')
  }
})

test('combined notices retain broadcast status and exclude invalid IDs', () => {
  const merged = mergeNotices({
    broadcast_notices: [{ id: 5, revoked_at: 20 }, { id: 0 }],
    site_notices: [{ id: 5 }, { id: 8 }, { id: Number.MAX_SAFE_INTEGER + 1 }],
  })
  assert.deepEqual(merged, [{ id: 8, action: 'inform', audience: 'human' }, { id: 5, revoked_at: 20 }])
  assert.deepEqual(mergeNotices(null), [])
})

test('node ownership is bound to the queried node, latest audit, expected contributor and readback', () => {
  const before = {
    node_id: 'N', task_id: 'T', status: 'VERIFIED', difficulty: 'small',
    contributor: null, canonical_member: null, history: [],
  }
  assert.equal(validNode(before, 'N'), true)
  assert.equal(validNode(before, 'other'), false)
  assert.equal(validNode({ ...before, contributor: undefined }, 'N'), false)
  for (const change of [{ task_id: 'X' }, { status: 'OPEN' }, { contributor: 'other' }, { history: [{ id: 1 }] }]) {
    assert.equal(sameAttribution(before, { ...before, ...change }), false)
  }
  const next = 'owner:tool'
  const result = {
    ...before, changed: true, old_contributor: null, new_contributor: next, contributor: next, canonical_member: 'owner', audit_id: 12,
  }
  const history = [{ id: 12, actor: 'ops', old_contributor: null, new_contributor: next, reason: 'test', at: 10 }]
  assert.match(correctionReceipt(result, before, next), /#12/)
  assert.equal(correctionReceipt({ ...result, audit_id: null }, before, next), undefined)
  assert.equal(correctionReceipt({ ...result, old_contributor: 'other' }, before, next), undefined)
  assert.equal(matchesCorrection(result, { ...result, history }, 'test'), true)
  assert.equal(matchesCorrection(result, { ...result, history }, 'different'), false)
  assert.equal(matchesCorrection(result, { ...result, history: [] }, 'test'), false)
  assert.equal(matchesCorrection(result, { ...result, node_id: 'X', history }, 'test'), false)
})

test('tasksPath and tasksPage support remote pagination and legacy fallback', () => {
  assert.equal(tasksPath('all', '', 1), 'ops/tasks?page=1&limit=25&filter=all')
  assert.equal(
    tasksPath('ready', ' erdos ', 2, { refresh: true, targetId: 'T-1' }),
    'ops/tasks?page=2&limit=25&filter=ready&q=erdos&refresh=true&target_id=T-1',
  )
  const counts = { all: 13169, proposals: 4, replan: 19, dispatch: 9000, paused: 4169, ready: 1200 }
  const remote = tasksPage(
    {
      tasks: [{ task_id: 'T-26', status: 'ACTIVE', priority: 80, dispatch_enabled: true, open_nodes: 1, leased_nodes: 0, verified_leaves: 0, total_leaves: 1, needs_replan_nodes: 0, pending_replan_proposals: 0 }],
      total: 13169,
      filtered: 1200,
      page: 2,
      page_size: 25,
      total_pages: 48,
      counts,
      remote_page: true,
    },
    'ready',
    '',
    2,
  )
  assert.equal(remote.total, 13169)
  assert.equal(remote.filtered, 1200)
  assert.equal(remote.curPage, 2)
  assert.equal(remote.totalPages, 48)
  assert.deepEqual(remote.counts, counts)
  assert.equal(remote.slice.length, 1)
})
