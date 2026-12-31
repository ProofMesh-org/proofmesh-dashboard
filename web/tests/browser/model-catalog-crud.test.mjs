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

test('Read-only and demo sessions disable model catalog writes while preserving read-only inspection', async (t) => {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)

  await page.route('**/api/session', async (route) =>
    route.fulfill({
      response: await route.fetch(),
      json: { authenticated: true, mode: 'live', writable: false, csrf: 'ro-csrf' },
    }),
  )
  await page.route('**/api/ops/config', (route) =>
    route.fulfill({
      json: {
        settings: {},
        site_notices: [],
        broadcast_notices: [],
        controls: [],
        persistent: true,
        deployment: [{ label: '全局模型目录条数', value: '2', source: 'PostgreSQL' }],
      },
    }),
  )
  const calls = []
  await page.route('**/api/ops/model-tiers*', (route) => {
    calls.push({ method: route.request().method(), url: route.request().url() })
    return route.fulfill({
      json: {
        models: [
          { model_id: 'model-one', tier: 'S', aliases: ['First'], version: '9007199254740993' },
          { model_id: 'model-two', tier: 'U', aliases: [], version: '2' },
        ],
      },
    })
  })

  await page.goto(base + '/#config')
  const panel = page.getByRole('region', { name: '全局模型目录' })
  await panel.waitFor()
  assert.deepEqual(calls, [])

  await panel.getByRole('button', { name: '读取目录' }).click()
  await panel.getByText('9007199254740993').waitFor()
  assert.equal(await panel.getByText('只读模式', { exact: true }).count(), 1)
  assert.equal(await panel.getByRole('button', { name: '新增模型' }).count(), 0)
  assert.equal(await panel.getByRole('button', { name: '编辑' }).count(), 0)
  assert.equal(await panel.getByRole('button', { name: '删除' }).count(), 0)
  assert.equal(await panel.getByLabel('仅看人工覆盖 (override)').count(), 0)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
})

test('Writable live session supports create, edit 409 draft preservation, exact 503 cutover lock, and 204 delete', async (t) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  t.after(() => page.close())
  page.setDefaultTimeout(5000)

  await page.route('**/api/session', async (route) =>
    route.fulfill({
      response: await route.fetch(),
      json: { authenticated: true, mode: 'live', writable: true, csrf: 'live-csrf' },
    }),
  )
  await page.route('**/api/ops/config', (route) =>
    route.fulfill({
      json: {
        settings: {},
        site_notices: [],
        broadcast_notices: [],
        controls: [],
        persistent: true,
        tier_reload: {
          version: 2,
          digest: 'abcdef1234567890',
          global_rule_count: 1,
          member_rule_count: 1,
          supported: true,
          status: 'ready',
        },
        deployment: [{ label: '全局模型目录条数', value: '2', source: 'PostgreSQL' }],
      },
    }),
  )

  let models = [
    { model_id: 'gpt-6.2-astra', tier: 'S', aliases: ['gpt-6.2astra'], version: '9007199254740993' },
  ]
  let putBehavior = 'ok'
  const requests = []

  await page.route(/\/api\/ops\/model-tiers(?:\/|\?|$)/, async (route) => {
    const req = route.request()
    const method = req.method()
    const url = new URL(req.url())
    requests.push({
      method,
      pathname: url.pathname,
      search: url.search,
      csrf: req.headers()['x-csrf-token'],
      contentType: req.headers()['content-type'],
      postData: req.postData(),
    })

    if (method === 'GET') {
      return route.fulfill({ json: { models } })
    }
    if (method === 'PUT') {
      if (putBehavior === '409') {
        models = models.map((m) =>
          m.model_id === 'gpt-6.2-astra' ? { ...m, tier: 'A', version: '9007199254740995' } : m,
        )
        return route.fulfill({
          status: 409,
          json: { detail: '模型版本已变化', error: 'version_conflict' },
        })
      }
      if (putBehavior === 'generic-503') {
        return route.fulfill({
          status: 503,
          json: { detail: '上游服务暂不可用', error: 'service_unavailable' },
        })
      }
      if (putBehavior === 'cutover-503') {
        return route.fulfill({
          status: 503,
          json: {
            detail: 'Host 切流写暂停',
            error: 'model catalog writes paused during host cutover',
          },
        })
      }
      const body = req.postDataJSON()
      const id = decodeURIComponent(url.pathname.slice('/api/ops/model-tiers/'.length))
      const created = {
        model_id: id,
        tier: body.tier,
        aliases: body.aliases,
        version: '9007199254740994',
      }
      models = [...models.filter((m) => m.model_id !== id), created]
      return route.fulfill({ status: 200, json: created })
    }
    if (method === 'DELETE') {
      const id = decodeURIComponent(url.pathname.slice('/api/ops/model-tiers/'.length))
      models = models.filter((m) => m.model_id !== id)
      return route.fulfill({ status: 204, body: '' })
    }
    return route.fallback()
  })

  await page.goto(base + '/#config')
  const panel = page.getByRole('region', { name: '全局模型目录' })
  await panel.waitFor()
  await panel.getByRole('button', { name: '读取目录' }).click()
  await panel.getByText('9007199254740993').waitFor()

  if (process.env.PM_SCREEN_DIR) {
    await page.screenshot({ path: join(process.env.PM_SCREEN_DIR, 'dashboard-models-1440.png'), fullPage: true })
  }

  // 1. Create a slash/colon/plus model with version=new
  await panel.getByLabel('规范 model_id').fill('lab/model:v3+test')
  await panel.getByLabel('编辑模型档位').selectOption('A')
  await panel.getByLabel('别名（逗号或换行分隔，可选）').fill('lab-alias-1, lab-alias-2')
  await panel.getByRole('button', { name: '新增模型' }).click()
  await panel.getByText('lab/model:v3+test', { exact: true }).waitFor()
  await panel.getByText('9007199254740994', { exact: true }).waitFor()

  const createReq = requests.find((r) => r.method === 'PUT' && r.search === '?version=new')
  assert.ok(createReq)
  assert.equal(createReq.pathname, '/api/ops/model-tiers/lab%2Fmodel%3Av3%2Btest')
  assert.equal(createReq.csrf, 'live-csrf')
  assert.deepEqual(JSON.parse(createReq.postData), { tier: 'A', aliases: ['lab-alias-1', 'lab-alias-2'] })

  // 2. Edit with 409 conflict preserves draft and auto-refreshes latest version
  const astraRow = panel.locator('tbody tr', { hasText: 'gpt-6.2-astra' })
  await astraRow.getByRole('button', { name: '编辑' }).click()
  await panel.getByLabel('别名（逗号或换行分隔，可选）').fill('my-conflict-draft')
  putBehavior = '409'
  await panel.getByRole('button', { name: '保存修改' }).click()
  await panel.getByText(/版本或别名冲突（409）/).waitFor()
  assert.equal(await panel.getByLabel('别名（逗号或换行分隔，可选）').inputValue(), 'my-conflict-draft')
  await panel.getByText('9007199254740995', { exact: true }).waitFor()
  assert.equal(await panel.getByRole('button', { name: '保存修改' }).isDisabled(), true)
  await panel.getByRole('button', { name: '取消编辑' }).click()

  // 3. Generic 503 does NOT trigger cutover banner; exact cutover 503 locks writes and keeps draft
  const labRow = panel.locator('tbody tr', { hasText: 'lab/model:v3+test' })
  await labRow.getByRole('button', { name: '编辑' }).click()
  await panel.getByLabel('别名（逗号或换行分隔，可选）').fill('draft-during-503')
  putBehavior = 'generic-503'
  await panel.getByRole('button', { name: '保存修改' }).click()
  await panel.getByText(/上游服务暂不可用/).waitFor()
  assert.equal(await panel.getByText(/Host 正在蓝绿切流/).count(), 0)
  assert.equal(await panel.getByRole('button', { name: '保存修改' }).isDisabled(), false)

  putBehavior = 'cutover-503'
  await panel.getByRole('button', { name: '保存修改' }).click()
  await panel.getByText(/Host 正在蓝绿切流，模型目录暂时只读/).waitFor()
  assert.equal(await panel.getByLabel('别名（逗号或换行分隔，可选）').inputValue(), 'draft-during-503')
  assert.equal(await panel.getByRole('button', { name: '保存修改' }).isDisabled(), true)
  assert.equal(await labRow.getByRole('button', { name: '删除' }).isDisabled(), true)

  await panel.getByRole('button', { name: '刷新重试' }).click()
  await panel.getByText(/Host 正在蓝绿切流/).waitFor({ state: 'hidden' })
  assert.equal(await panel.getByLabel('别名（逗号或换行分隔，可选）').inputValue(), 'draft-during-503')
  await panel.getByRole('button', { name: '取消编辑' }).click()

  // 4. Delete with HTTP 204 empty response sends no body and removes row
  await labRow.getByRole('button', { name: '删除' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.waitFor()
  await dialog.getByRole('button', { name: '确认删除' }).click()
  await dialog.waitFor({ state: 'hidden' })
  await panel.getByText('已删除模型 lab/model:v3+test').waitFor()
  assert.equal(await panel.locator('tbody tr', { hasText: 'lab/model:v3+test' }).count(), 0)

  const deleteReq = requests.find((r) => r.method === 'DELETE')
  assert.ok(deleteReq)
  assert.equal(deleteReq.pathname, '/api/ops/model-tiers/lab%2Fmodel%3Av3%2Btest')
  assert.equal(deleteReq.search, '?version=9007199254740994')
  assert.equal(deleteReq.csrf, 'live-csrf')
  assert.equal(deleteReq.postData, null)
  assert.equal(deleteReq.contentType, undefined)

  // Check mobile 390px overflow & screenshot
  await page.setViewportSize({ width: 390, height: 844 })
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  if (process.env.PM_SCREEN_DIR) {
    await page.screenshot({ path: join(process.env.PM_SCREEN_DIR, 'dashboard-models-390.png'), fullPage: true })
  }
})
