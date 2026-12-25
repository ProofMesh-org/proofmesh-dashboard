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
