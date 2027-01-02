import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { setTimeout as wait } from 'node:timers/promises'

let browser, service, base
before(async () => {
  const sock = createServer().listen(0, '127.0.0.1')
  await once(sock, 'listening')
  const port = String(sock.address().port)
  sock.close()
  await once(sock, 'close')
  base = 'http://127.0.0.1:' + port
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  service = spawn(
    process.env.PM_TEST_PYTHON ||
      join(root, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python'),
    [
      '-B',
      '-m',
      'uvicorn',
      'backend.app:create_app',
      '--factory',
      '--host',
      '127.0.0.1',
      '--port',
      port,
      '--no-access-log',
    ],
    {
      cwd: root,
      env: { ...process.env, PM_MODE: 'demo', PM_CONSOLE_ORIGIN: base },
      stdio: 'inherit',
      windowsHide: true,
    },
  )
  for (let attempt = 0; attempt < 100; attempt++) {
    if (service.exitCode != null) throw new Error('Demo exited')
    if (
      await fetch(base)
        .then((r) => r.ok)
        .catch(() => false)
    )
      break
    await wait(100)
  }
  browser = await chromium.launch(
    process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' },
  )
})
after(async () => {
  try {
    await browser?.close()
  } finally {
    service?.kill()
  }
})

for (const width of [1440, 390, 320]) {
  test('Local demo, ' + width + ' px', async (t) => {
    const page = await browser.newPage({
      viewport: { width, height: width > 1200 ? 1020 : 864 },
      isMobile: width < 600,
      hasTouch: width < 600,
    })
    const errors = []
    page.on('pageerror', (err) => errors.push(err.message))
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text())
    })
    t.after(() => page.close())
    page.setDefaultTimeout(5000)
    await page.goto(base)
    const btn = (name) => page.getByRole('button', { name, exact: true })
    const go = async (name) => {
      if (width < 1121) await btn('打开菜单').click()
      await page.getByRole('navigation').getByText(name, { exact: true }).click()
      await page.getByRole('heading', { name, level: 1, exact: true }).waitFor()
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        name + ' overflow',
      )
    }
    await page.locator('.trend-plot').waitFor()
    if (process.env.PM_SCREEN_DIR)
      await page.screenshot({ path: join(process.env.PM_SCREEN_DIR, 'overview-' + width + '.png') })
    assert.equal(await page.locator('.kpi').count(), 4)
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await btn('7 天').click()
    await page
      .getByText(/每 2 小时 分桶/)
      .first()
      .waitFor()
    await btn('核验次数').click()
    await page.locator('.trend-plot').press('ArrowLeft')
    await go('消费分析')
    await page.getByRole('searchbox').fill('gpt')
    assert.equal(await page.locator('.models tbody tr').count(), 1)
    const [download] = await Promise.all([page.waitForEvent('download'), btn('导出采样 CSV').click()])
    assert.match(download.suggestedFilename(), /proofmesh-\d+\.csv/)
    await go('验证池')
    await go('运维工具')
    for (const [action, phrase] of [
      ['开启维护模式', 'ENABLE'],
      ['关闭维护模式', 'DISABLE'],
    ]) {
      await btn(action).click()
      assert.equal(await btn('确认操作').isEnabled(), false)
      await page.getByRole('dialog').getByRole('textbox').fill(phrase)
      await btn('确认操作').click()
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      await page.locator('.banner.success').waitFor()
    }
    await go('操作记录')
    assert.ok((await page.locator('tbody tr').count()) >= 4)
    assert.deepEqual(errors, [])
  })
}

test('Read-only model catalog loads on demand, filters locally and tolerates legacy Hosts', async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)
  await page.route('**/api/session', async (route) => route.fulfill({
    response: await route.fetch(),
    json: { authenticated: true, mode: 'live', writable: false, csrf: 'fixture-csrf' },
  }))
  await page.route('**/api/ops/config', route => route.fulfill({ json: {
    settings: {}, site_notices: [], broadcast_notices: [], controls: [], persistent: true,
    deployment: [{ label: '全局模型目录条数', value: '2', source: 'PostgreSQL' }],
  } }))
  const requests = []
  await page.route('**/api/ops/model-tiers', route => {
    requests.push(route.request().method())
    if (requests.length === 2) return route.fulfill({
      status: 405, json: { detail: '当前 Host 未提供全局模型目录接口，其他设置仍可查看' },
    })
    return route.fulfill({ json: { models: requests.length > 2 ? [] : [
      { model_id: 'model-one', tier: 'S', aliases: ['First'], version: '9007199254740993' },
      { model_id: 'model-two', tier: 'U', aliases: [], version: '2' },
    ] } })
  })
  await page.goto(base + '/#config')
  const panel = page.getByRole('region', { name: '全局模型目录' })
  await panel.waitFor()
  assert.deepEqual(requests, [])
  await panel.getByRole('button', { name: '读取目录' }).click()
  await panel.getByText('9007199254740993').waitFor()
  await panel.getByRole('searchbox').fill(' first ')
  assert.equal(await panel.locator('tbody tr').count(), 1)
  await panel.getByRole('combobox', { name: '模型档位' }).selectOption('U')
  await panel.getByText('没有匹配的模型').waitFor()
  await panel.getByRole('searchbox').fill('MODEL-')
  await panel.getByText('model-two').waitFor()
  assert.equal(await panel.locator('tbody tr').count(), 1)
  assert.deepEqual(requests, ['GET'])
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  await panel.getByRole('button', { name: '刷新目录' }).click()
  await panel.getByText(/未提供全局模型目录/).waitFor()
  assert.equal(await panel.getByRole('table').count(), 0)
  await page.getByRole('cell', { name: '全局模型目录条数' }).waitFor()
  await panel.getByRole('button').click()
  await panel.getByText('全局模型目录为空').waitFor()
  assert.deepEqual(requests, ['GET', 'GET', 'GET'])
})

test('Points console renders live data and switches Host with the observed version', async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)
  await page.route('**/api/session', async (route) => route.fulfill({
    response: await route.fetch(),
    json: { authenticated: true, mode: 'live', writable: true, csrf: 'fixture-csrf' },
  }))
  const at = new Date(Date.now() - 3_600_000).toISOString()
  let scoringMode = 'legacy'
  let submitted
  let ledgerWindow
  await page.route('**/api/ops/points/**', async (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.slice('/api/ops/points/'.length)
    if (path === 'scoring-mode') {
      if (route.request().method() === 'POST') {
        submitted = route.request().postDataJSON()
        assert.equal(route.request().headers()['x-csrf-token'], 'fixture-csrf')
        scoringMode = submitted.scoring_mode
      }
      await route.fulfill({ json: {
        scoring_mode: scoringMode, scoring_mode_version: 3, points_service_configured: true,
      } })
    } else if (path === 'pools') {
      await route.fulfill({ json: { pools: ['solve_pool', 'compute_pool', 'experiment_pool'].map((pool_id) => ({
        pool_id, available_balance: 120, max_capacity: 200, reserve_balance: 30, refill_per_hour: 4,
        thermostat_coeff: 1, active_quote_exposure: 20, last_refilled_at: at,
      })) } })
    } else if (path.endsWith('/ledger')) {
      ledgerWindow = url.searchParams.get('hours')
      await route.fulfill({ json: { history: [{ created_at: at, balance_after: 120 }], entries: [{
        entry_id: 1, delta: -6, balance_after: 120, reason_kind: 'proof', policy_id: 'legacy_v1',
        created_at: at, member_login: 'solver', target_key: 'node:task:root',
      }] } })
    } else {
      await route.fulfill({ json: {
        active_mode: 'legacy_v1', policy_epoch: '1', shadow_policies: ['boost_dynamic_v1'],
        cohorts: [], task_slices: [], series: [{ policy: 'actual', points: [{ timestamp: at, cumulative_score: 6 }] }],
      } })
    }
  })
  await page.goto(base + '/#points')
  await page.getByRole('heading', { name: '积分池与激励实验', level: 1 }).waitFor()
  await page.getByRole('progressbar', { name: '解题攻坚池水位' }).waitFor()
  await page.getByRole('img', { name: '各策略累计发放积分' }).waitFor()
  await page.getByRole('cell', { name: 'node:task:root' }).waitFor()
  const ledgerRead = page.waitForResponse((response) => response.url().includes('/ledger?hours=168'))
  await page.getByLabel('查询时间范围').selectOption('168')
  await ledgerRead
  assert.equal(ledgerWindow, '168')
  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '切换至 microservice' }).click()
  await page.getByRole('button', { name: '切换至 legacy' }).waitFor()
  assert.deepEqual(submitted, { scoring_mode: 'microservice', expected: 3 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
})


async function pointsFixture(t) {
  const page = await browser.newPage({ viewport: { width: 1140, height: 950 } })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)
  page.on('dialog', dialog => dialog.accept())
  const state = { epoch: 'v1', mode: 'legacy_v1', balance: 120, writes: [] }
  const receipts = new Set()
  await page.route('**/api/session', async route => route.fulfill({
    response: await route.fetch(),
    json: { authenticated: true, mode: 'live', writable: true, csrf: 'fixture-csrf' },
  }))
  await page.route('**/api/ops/points/**', async route => {
    const path = new URL(route.request().url()).pathname.split('/').pop()
    if (path === 'policy') {
      const body = route.request().postDataJSON()
      state.writes.push(body)
      const change = body.pool_adjustments?.[0]
      if (change) {
        if (!change.idempotency_key || !receipts.has(change.idempotency_key)) {
          state.balance += change.delta
          receipts.add(change.idempotency_key)
        }
        if (state.writes.length === 1) {
          return route.fulfill({ status: 504, json: { detail: '积分服务超时，请刷新核对状态' } })
        }
      } else {
        if (body.expected_policy_epoch && body.expected_policy_epoch !== state.epoch) {
          return route.fulfill({ status: 409, json: { detail: 'stale_policy_epoch' } })
        }
        state.mode = body.active_mode ?? state.mode
        state.epoch = 'v3'
      }
      return route.fulfill({ json: { saved: true } })
    }
    const data = {
      experiments: { active_mode: state.mode, policy_epoch: state.epoch, shadow_policies: [],
        cohorts: [], task_slices: [], series: [] },
      'scoring-mode': { scoring_mode: 'microservice', points_service_configured: true },
      pools: { active_quote_exposure: 0, pools: [{
        pool_id: 'solve_pool', available_balance: state.balance, max_capacity: 500,
        reserve_balance: 30, refill_per_hour: 4, thermostat_coeff: 1, last_refilled_at: new Date().toISOString(),
      }] },
      ledger: { entries: [] },
    }
    await route.fulfill({ json: data[path] })
  })
  await page.goto(base + '/#points')
  await page.getByLabel('生效策略').waitFor()
  return { page, state }
}

test('a stale policy cannot overwrite another editor or lose its draft on refresh', async t => {
  const { page, state } = await pointsFixture(t)
  const mode = page.getByLabel('生效策略')
  const save = page.getByText('保存实验策略')
  await mode.selectOption('hybrid_blend')
  state.epoch = 'v2'
  state.mode = 'boost_dynamic_v1'
  await save.click()
  const discard = page.getByText('放弃草稿并载入最新策略')
  await discard.waitFor()
  const alert = page.locator('form').getByRole('alert')
  assert.match(await alert.innerText(), /当前生效.*boost_dynamic_v1/)
  assert.match(await alert.innerText(), /你的草稿.*hybrid_blend/)
  assert.deepEqual(state.writes[0], { expected_policy_epoch: 'v1', active_mode: 'hybrid_blend' })
  assert.equal(state.mode, 'boost_dynamic_v1')
  assert.equal(await mode.inputValue(), 'hybrid_blend')
  assert.ok(await save.isDisabled())
  await discard.click()
  assert.equal(await mode.inputValue(), 'boost_dynamic_v1')
  await mode.selectOption('legacy_v1')
  await save.click()
  await page.getByText('修改已保存').waitFor()
  assert.equal(state.writes[1].expected_policy_epoch, 'v2')
  assert.equal(state.mode, 'legacy_v1')
})

test('a refreshed version cannot silently replace the base of an unsaved policy', async t => {
  const { page, state } = await pointsFixture(t)
  await page.getByLabel('生效策略').selectOption('hybrid_blend')
  state.epoch = 'v2'
  await page.getByRole('button', { name: '刷新', exact: true }).click()
  await page.getByText('放弃草稿并载入最新策略').waitFor()
  assert.equal(await page.getByLabel('生效策略').inputValue(), 'hybrid_blend')
  assert.ok(await page.getByText('保存实验策略').isDisabled())
  assert.equal(state.writes.length, 0)
})

test('a rejected first adjustment stays editable without a pending credit', async t => {
  const { page } = await pointsFixture(t)
  await page.route('**/api/ops/points/policy', route =>
    route.fulfill({ status: 422, json: { detail: 'invalid_request' } }))
  const amount = page.locator('[name=delta]')
  await amount.fill('0.00001')
  await page.getByText('应用池设置').click()
  await page.getByText(/未通过校验/).waitFor()
  assert.ok(await amount.isEnabled())
  assert.equal(await amount.inputValue(), '0.00001')
  const form = page.locator('form').filter({ has: amount })
  assert.equal(await form.getByRole('alert').count(), 1)
  await amount.fill('5')
  assert.equal(await form.getByRole('alert').count(), 0)
  await page.reload()
  await page.getByText('应用池设置').waitFor()
  assert.ok(await amount.isEnabled())
})

test('a rejected retry does not erase the previous uncertain operation', async t => {
  const { page, state } = await pointsFixture(t)
  await page.locator('[name=delta]').fill('50')
  await page.getByText('应用池设置').click()
  const retry = page.getByText('重试同一笔')
  await retry.waitFor()
  await page.route('**/api/ops/points/policy', route =>
    route.fulfill({ status: 422, json: { detail: 'invalid_request' } }), { times: 1 })
  await retry.click()
  await page.getByText(/未通过校验/).waitFor()
  await page.reload()
  await retry.click()
  await page.getByText('应用池设置').waitFor()
  assert.deepEqual(state.writes[1], state.writes[0])
  assert.equal(state.balance, 170)
})

test('a mismatched receipt prompts reconciliation instead of another retry', async t => {
  const { page } = await pointsFixture(t)
  await page.route('**/api/ops/points/policy', route =>
    route.fulfill({ status: 409, json: { detail: 'adjustment conflict' } }))
  await page.locator('[name=delta]').fill('50')
  await page.getByText('应用池设置').click()
  await page.getByText('原单号对应的调整不同').waitFor()
  assert.equal(await page.getByText('重试同一笔').count(), 0)
  await page.reload()
  await page.getByText('原单号对应的调整不同').waitFor()
  assert.equal(await page.getByRole('button', { name: '重试同一笔' }).count(), 0)
  await page.getByRole('button', { name: '结束重试' }).click()
  assert.ok(await page.locator('[name=delta]').isEnabled())
})

test('pool timeout survives reload, replays once, then allows a distinct equal credit', async t => {
  const { page, state } = await pointsFixture(t)
  const amount = page.locator('[name=delta]')
  await amount.fill('50')
  await page.getByText('应用池设置').click()
  await page.getByText('重试同一笔').waitFor()
  assert.equal(state.balance, 170)
  assert.equal(await page.getByRole('alert').count(), 1)
  for (const width of [320, 390, 1140]) {
    await page.setViewportSize({ width, height: 800 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  }
  await page.reload()
  await page.getByText('重试同一笔').waitFor()
  assert.equal(await amount.inputValue(), '50')
  assert.ok(await amount.isDisabled())
  await page.getByText('重试同一笔').click()
  await page.getByText('应用池设置').waitFor()
  const key = state.writes[0].pool_adjustments[0].idempotency_key
  assert.ok(key)
  assert.deepEqual(state.writes[1], state.writes[0])
  assert.equal(state.balance, 170)
  await amount.fill('50')
  await page.getByText('应用池设置').click()
  await page.locator('.points-balance').filter({ hasText: '220' }).waitFor()
  assert.notEqual(state.writes[2].pool_adjustments[0].idempotency_key, key)
})
