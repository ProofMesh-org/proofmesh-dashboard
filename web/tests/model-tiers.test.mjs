import assert from 'node:assert/strict'
import test from 'node:test'
import { apiRequest, Failure } from '../src/api.ts'
import {
  canWriteModelCatalog,
  CUTOVER_PAUSE_ERROR,
  deleteModelTier,
  fetchModelCatalog,
  filterModelTiers,
  isCatalogUnavailableError,
  isCutoverPauseError,
  isValidModelCatalogResponse,
  isValidModelTierRow,
  modelCatalogWriteNotice,
  modelTierPath,
  parseModelAliases,
  saveModelTier,
  validateModelTierDraft,
} from '../src/modelTiers.ts'

test('canWriteModelCatalog strictly requires live authenticated writable session with non-empty CSRF', () => {
  const live = { authenticated: true, mode: 'live', writable: true, csrf: 'csrf-token-1' }
  assert.equal(canWriteModelCatalog(live), true)
  assert.equal(modelCatalogWriteNotice(live), null)

  assert.equal(canWriteModelCatalog({ ...live, mode: 'demo' }), false)
  assert.match(modelCatalogWriteNotice({ ...live, mode: 'demo' }) ?? '', /演示环境/)

  for (const override of [
    { writable: false },
    { authenticated: false },
    { csrf: '' },
    { csrf: '   ' },
  ]) {
    const restricted = { ...live, ...override }
    assert.equal(canWriteModelCatalog(restricted), false)
    assert.match(modelCatalogWriteNotice(restricted) ?? '', /只读/)
  }
})

test('modelTierPath encodes slash/colon/plus/reload model IDs as one segment and keeps opaque string version', () => {
  assert.equal(
    modelTierPath('lab/model:v3+test', '9007199254740993'),
    'ops/model-tiers/lab%2Fmodel%3Av3%2Btest?version=9007199254740993',
  )
  assert.equal(modelTierPath('reload', 'new'), 'ops/model-tiers/reload?version=new')
  assert.equal(modelTierPath('gpt-6.2-astra', 'v1+rev/2'), 'ops/model-tiers/gpt-6.2-astra?version=v1%2Brev%2F2')
})

test('parseModelAliases and validateModelTierDraft enforce Host canonical ID, tier, and uniqueness rules', () => {
  assert.deepEqual(parseModelAliases(' alpha , beta\ngamma，delta \n '), ['alpha', 'beta', 'gamma', 'delta'])

  const existing = new Set(['gpt-6.2-astra'])
  assert.equal(
    validateModelTierDraft({
      modelId: 'lab/model:v3+test',
      tier: 'A',
      aliasesRaw: 'lab-alias-1\nlab-alias-2',
      editing: null,
      existingIds: existing,
    }),
    '',
  )
  assert.match(
    validateModelTierDraft({
      modelId: 'gpt-6.2-astra',
      tier: 'S',
      aliasesRaw: '',
      editing: null,
      existingIds: existing,
    }),
    /已存在/,
  )
  assert.equal(
    validateModelTierDraft({
      modelId: 'gpt-6.2-astra',
      tier: 'S',
      aliasesRaw: 'gpt-6.2astra',
      editing: { model_id: 'gpt-6.2-astra', tier: 'S', aliases: [], version: '42' },
      existingIds: existing,
    }),
    '',
  )
  assert.match(
    validateModelTierDraft({
      modelId: 'Invalid_Upper',
      tier: 'B',
      aliasesRaw: '',
      editing: null,
      existingIds: existing,
    }),
    /仅允许小写字母/,
  )
  assert.match(
    validateModelTierDraft({
      modelId: 'new-model',
      tier: 'B',
      aliasesRaw: 'new-model',
      editing: null,
      existingIds: existing,
    }),
    /重复名称/,
  )
  assert.match(
    validateModelTierDraft({
      modelId: 'new-model',
      tier: 'Z',
      aliasesRaw: '',
      editing: null,
      existingIds: existing,
    }),
    /档位必须为/,
  )
})

test('response validators preserve string versions and keep source/audit strictly optional', () => {
  assert.equal(
    isValidModelTierRow({ model_id: 'm1', tier: 'S', aliases: ['a1'], version: '9007199254740993' }),
    true,
  )
  // Numeric version must be rejected so big integers are never coerced to JS Number.
  assert.equal(isValidModelTierRow({ model_id: 'm1', tier: 'S', aliases: [], version: 123 }), false)
  assert.equal(isValidModelTierRow({ model_id: 'm1', tier: 'S', aliases: [], version: '' }), false)

  assert.equal(
    isValidModelCatalogResponse({
      models: [{ model_id: 'm1', tier: 'S', aliases: [], version: '1' }],
    }),
    true,
  )
  assert.equal(
    isValidModelCatalogResponse({
      models: [{ model_id: 'm1', tier: 'S', aliases: [], version: '1', source: 'override' }],
      audit: [
        { actor: 'ops', changed_at: '2027-01-01T00:00:00Z', action: 'put', model_id: 'm1', tier: 'S', aliases: [] },
      ],
    }),
    true,
  )
})

test('isCutoverPauseError matches only exact 503 cutover error and excludes generic 503', () => {
  const cutoverByCode = new Failure('目录暂时只读')
  cutoverByCode.status = 503
  cutoverByCode.code = CUTOVER_PAUSE_ERROR
  assert.equal(isCutoverPauseError(cutoverByCode), true)

  const cutoverByMessage = new Failure(CUTOVER_PAUSE_ERROR)
  cutoverByMessage.status = 503
  assert.equal(isCutoverPauseError(cutoverByMessage), true)

  const generic503 = new Failure('service_unavailable')
  generic503.status = 503
  generic503.code = 'service_unavailable'
  assert.equal(isCutoverPauseError(generic503), false)

  const maintenance503 = new Failure('host_maintenance')
  maintenance503.status = 503
  maintenance503.code = 'host_maintenance'
  assert.equal(isCutoverPauseError(maintenance503), false)

  const wrongStatus = new Failure(CUTOVER_PAUSE_ERROR)
  wrongStatus.status = 409
  wrongStatus.code = CUTOVER_PAUSE_ERROR
  assert.equal(isCutoverPauseError(wrongStatus), false)

  const notFound = new Failure('not found')
  notFound.status = 404
  assert.equal(isCatalogUnavailableError(notFound), true)
  const methodNotAllowed = new Failure('method not allowed')
  methodNotAllowed.status = 405
  assert.equal(isCatalogUnavailableError(methodNotAllowed), true)
})

test('filterModelTiers filters by query, tier, and optional override source without fabricating source', () => {
  const rows = [
    { model_id: 'gpt-6.2-astra', tier: 'S', aliases: ['gpt-6.2astra'], version: '1', source: 'catalog' },
    { model_id: 'custom-b', tier: 'B', aliases: ['custom-alias'], version: '2', source: 'override' },
  ]
  assert.equal(filterModelTiers(rows, '6.2astra', '', false, true).length, 1)
  assert.equal(filterModelTiers(rows, '', 'B', false, true)[0].model_id, 'custom-b')
  assert.deepEqual(
    filterModelTiers(rows, '', '', true, true).map((r) => r.model_id),
    ['custom-b'],
  )
  // When Host does not expose source (hasSource=false), overrideOnly never hides rows.
  assert.equal(filterModelTiers(rows, '', '', true, false).length, 2)
})

test('apiRequest, saveModelTier, and deleteModelTier handle PUT, DELETE 204 empty body, 409, and 503 error code', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => {
    globalThis.fetch = originalFetch
  })

  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body })
    if (init.method === 'GET') {
      return new Response(
        JSON.stringify({ models: [{ model_id: 'm1', tier: 'B', aliases: [], version: '9007199254740993' }] }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (init.method === 'PUT' && String(url).includes('version=new')) {
      return new Response(
        JSON.stringify({ model_id: 'lab/model:v3+test', tier: 'A', aliases: ['a1'], version: '9007199254740994' }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }
    if (init.method === 'DELETE' && String(url).includes('version=9007199254740994')) {
      return new Response(null, { status: 204 })
    }
    if (init.method === 'PUT' && String(url).includes('version=stale')) {
      return new Response(
        JSON.stringify({ detail: '模型版本已变化', error: 'version_conflict' }),
        { status: 409, headers: { 'Content-Type': 'application/json' } },
      )
    }
    return new Response(
      JSON.stringify({ detail: '切流暂停', error: CUTOVER_PAUSE_ERROR }),
      { status: 503, headers: { 'Content-Type': 'application/json' } },
    )
  }

  const catalog = await fetchModelCatalog()
  assert.equal(catalog.models[0].version, '9007199254740993')

  const saved = await saveModelTier('lab/model:v3+test', 'new', { tier: 'A', aliases: ['a1'] }, 'csrf-123')
  assert.equal(saved.version, '9007199254740994')
  assert.equal(calls[1].url, '/api/ops/model-tiers/lab%2Fmodel%3Av3%2Btest?version=new')
  assert.equal(calls[1].method, 'PUT')
  assert.equal(calls[1].headers['X-CSRF-Token'], 'csrf-123')
  assert.equal(calls[1].headers['Content-Type'], 'application/json')
  assert.deepEqual(JSON.parse(calls[1].body), { tier: 'A', aliases: ['a1'] })

  // HTTP 204 empty response MUST resolve cleanly with no body and no Content-Type header sent.
  const deleted = await deleteModelTier('lab/model:v3+test', '9007199254740994', 'csrf-123')
  assert.equal(deleted, undefined)
  assert.equal(calls[2].url, '/api/ops/model-tiers/lab%2Fmodel%3Av3%2Btest?version=9007199254740994')
  assert.equal(calls[2].method, 'DELETE')
  assert.equal(calls[2].body, undefined)
  assert.equal(calls[2].headers['Content-Type'], undefined)
  assert.equal(calls[2].headers['X-CSRF-Token'], 'csrf-123')

  await assert.rejects(
    () => saveModelTier('m1', 'stale', { tier: 'S', aliases: [] }, 'csrf-123'),
    (err) => err instanceof Failure && err.status === 409 && err.code === 'version_conflict',
  )

  await assert.rejects(
    () => apiRequest('ops/model-tiers/m1?version=1', { method: 'PUT', body: { tier: 'S', aliases: [] }, csrf: 'csrf-123' }),
    (err) => isCutoverPauseError(err),
  )
})
