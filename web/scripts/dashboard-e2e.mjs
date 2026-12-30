// Run after make build. Use the installed Chrome or set BINSIGHT_BROWSER=chromium.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, copyFile, rm, readFile, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { inspection, files, preferences, editing, timeline, visual } from './investigation-flows.mjs'
import { screen, layouts } from './screens.mjs'
import { chromium } from 'playwright'

const dir = await mkdtemp(join(tmpdir(), 'binsight-e2e-'))
const sample = 'mysql-8.0-full-metadata.binlog'
const port = process.env.BINSIGHT_E2E_PORT || '18979'
const origin = 'http://127.0.0.1:' + port
let server, browser
try {
  await mkdir(join(dir, 'files'))
  await copyFile('../samples/' + sample, join(dir, 'files', sample))
  server = spawn(
    '../bin/binsight',
    ['serve', '--bind', '127.0.0.1', '--port', port, '--data-dir', join(dir, 'data'), join(dir, 'files')],
    { env: { ...process.env, BINSIGHT_WATCH: 'true' }, stdio: ['ignore', 'inherit', 'pipe'] },
  )
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Server did not start')), 15000)
    server.once('error', reject)
    server.once('exit', () => reject(Error('Server stopped')))
    server.stderr.on('data', (data) => {
      if (data.toString().includes('listening on ' + origin)) {
        clearTimeout(timer)
        resolve()
      }
    })
  })
  browser = await chromium.launch({ channel: process.env.BINSIGHT_BROWSER || 'chrome' })
  for (const theme of ['dark', 'midnight', 'light'])
    for (const density of ['standard', 'compact']) {
      const page = await browser.newPage({ viewport: { width: density === 'compact' ? 1024 : 1280, height: 768 } })
      const snap = (state) => screen(page, theme + '-' + density + '-' + state)
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      page.on('response', (r) => {
        if (r.status() >= 400) errors.push(r.status() + ' ' + r.url().split('?')[0])
      })
      page.setDefaultTimeout(8000)
      await page.addInitScript(
        ([theme, density]) => {
          localStorage.setItem('binsight-theme', theme)
          localStorage.setItem('binsight-density', density)
        },
        [theme, density],
      )
      await page.goto(origin + '/?view=dashboard')
      const button = (name) => page.getByRole('button', { name, exact: true }).first()
      const chart = page.locator('.db-grid article').first()
      await button('Pin interval').waitFor()
      await page.evaluate(() => document.fonts.ready)
      assert.equal(
        await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--background').trim()),
        { dark: '#141516', midnight: '#010102', light: '#f5f7fb' }[theme],
      )
      await visual(page, theme, density)
      await snap('dashboard')
      if (density === 'standard') {
        await page.setViewportSize({ width: 1280, height: 860 })
        await page.waitForFunction(() => document.querySelector('.db-area').getBoundingClientRect().bottom === 860)
        await screen(page, theme + '-appearance')
        if (theme !== 'midnight') {
          await page.getByRole('button', { name: /TABLE_MAP at 1281/ }).click()
          await button('Next event: 1547').waitFor()
          await screen(page, theme + '-Quick')
          await button('Expand inspector').click()
          await button('Inspect position 1196').waitFor()
          await screen(page, theme + '-Expanded')
          await button('Inspect position 1196').click()
          await page.getByText('Event 1196', { exact: true }).waitFor()
          await button('Back to dashboard').click()
          await page.getByRole('dialog').waitFor({ state: 'hidden' })
        }
        await button('Settings').click()
        await page.getByRole('tab', { name: 'Display', exact: true }).click()
        await page.getByRole('tab', { name: 'Midnight', exact: true }).waitFor()
        await screen(page, theme + '-settings')
        await page.keyboard.press('Escape')
        await page.getByRole('dialog').waitFor({ state: 'hidden' })
        await page.setViewportSize({ width: 1280, height: 768 })
      }
      const nav = page.getByRole('navigation', { name: 'Views' })
      const columns = (row) =>
        row.evaluate((element) => {
          const icon = element.querySelector('svg').getBoundingClientRect()
          const label = element.querySelector('span')
          return [icon.x, icon.width, label?.getBoundingClientRect().x]
        })
      assert.deepEqual(await columns(button('Settings')), await columns(nav.getByRole('link', { name: 'Dashboards' })))
      const layout = () =>
        page.locator('.workspace-views a,.workspace-file-entry').evaluateAll((items) =>
          items.map((item) => {
            const { x, y, width, height } = item.getBoundingClientRect()
            return [item.getAttribute('aria-label'), x, y, width, height]
          }),
        )
      const original = await layout()
      assert.equal(original.length, 8)
      await page.locator('.workspace-file-entry').first().click()
      await nav.getByRole('link', { name: 'Overview', current: 'page' }).waitFor()
      assert.deepEqual(await layout(), original)
      for (const name of ['Events', 'Transactions', 'Tables', 'Anomalies', 'Schema / DDL', 'Dashboards']) {
        await nav.getByRole('link', { name, exact: true }).click()
        await nav.getByRole('link', { name, exact: true, current: 'page' }).waitFor()
        assert.deepEqual(await layout(), original)
      }
      await button('Pin interval').waitFor()
      const initial = await chart.boundingBox()
      const switchable = page.locator('.dashboard-chart').first()
      const bounds = await switchable.boundingBox()
      await switchable.getByRole('button', { name: /Show breakdown/ }).click()
      await page.getByRole('dialog', { name: 'Event type breakdown' }).getByText('TABLE_MAP', { exact: true }).waitFor()
      await page.keyboard.press('Escape')
      assert.deepEqual(await switchable.boundingBox(), bounds)
      for (const name of ['View data', 'Plot']) {
        const toggle = switchable.getByRole('button', { name, exact: true })
        await toggle.hover()
        assert.equal(await toggle.evaluate((el) => getComputedStyle(el).textDecorationLine), 'none')
        await toggle.click()
        assert.deepEqual(await switchable.boundingBox(), bounds)
      }
      const source = button('All sources (1)'),
        filters = button('Filters'),
        range = page.locator('.db-right button').first(),
        mode = page.getByRole('combobox', { name: /Auto-refresh/ })
      for (const [name, trigger] of Object.entries({ source, filters, range, mode })) {
        await trigger.click()
        const popup = page.locator('.db-popup,[data-slot="select-popup"]')
        await popup.waitFor()
        const rect = await popup.boundingBox(),
          target = await trigger.boundingBox()
        assert.ok(rect.y >= target.y + target.height && rect.x >= 0 && rect.x + rect.width <= page.viewportSize().width)
        assert.deepEqual(await chart.boundingBox(), initial)
        await snap(name)
        if (trigger === source) await popup.getByText(sample).waitFor()
        await page.keyboard.press('Escape')
        await popup.waitFor({ state: 'hidden' })
        await page.waitForFunction((el) => el === document.activeElement, await trigger.elementHandle(), {
          timeout: 2000,
        })
        await trigger.click()
        await popup.waitFor()
        await page.mouse.click(5, 5)
        await popup.waitFor({ state: 'hidden' })
      }
      await source.click()
      await filters.click()
      await page.getByLabel('Operation', { exact: true }).selectOption('query')
      await button('Apply').click()
      await chart.getByText(/10 events/).waitFor()
      await page.getByRole('button', { name: /^Filters/ }).click()
      await button('Clear').click()
      await chart.getByText(/43 events/).waitFor()
      await mode.press('Enter')
      await page.locator('[role=option][aria-selected=true]:focus').waitFor()
      await page.keyboard.press('ArrowDown')
      await page.locator('[role=option]:focus').filter({ hasText: 'On index update' }).waitFor()
      await page.keyboard.press('Enter')
      await page.getByRole('combobox', { name: 'Auto-refresh: On index update' }).waitFor()
      await range.click()
      await button('Last 15 minutes').click()
      await page.waitForFunction(() => history.state?.dashboardScope?.relative_seconds === 900)
      assert.equal((await range.innerText()).trim(), 'Last 15 minutes')
      await range.click()
      assert.equal(await page.locator('.db-presets').getByText('Last 15 minutes').getAttribute('aria-pressed'), 'true')
      await button('Reset').click()
      await page.waitForFunction(() => !history.state?.dashboardScope?.relative_seconds)
      await button('Pin interval').waitFor()
      await range.click()
      const end = page.locator('[name=end]')
      await end.fill('2025-01-01T01:00')
      await button('Apply').click()
      assert.ok(await end.evaluate((el) => !el.validity.valid))
      assert.ok(await chart.isVisible())
      await button('Reset').click()
      await button('Pin interval').click()
      await page.locator('.db-pin').waitFor()
      const anomaly = page.getByRole('table', { name: 'Anomalies' })
      const row = anomaly.getByRole('row').filter({ hasText: 'TRUNCATE TABLE types_all' })
      await row.getByRole('cell', { name: '10', exact: true }).waitFor()
      await snap('pinned')
      await button('View all 4').click()
      assert.equal(await anomaly.locator('tbody tr').count(), 4)
      await button('Show less').click()
      assert.equal(await anomaly.locator('tbody tr').count(), 2)
      await button('More actions for Events by type').click()
      await page.getByRole('menuitem', { name: 'Zoom to interval' }).waitFor()
      await page.keyboard.press('Escape')
      await button('Position 5212').click()
      await page
        .getByText(/TRUNCATE TABLE types_all/)
        .last()
        .waitFor()
      const hex = page.waitForResponse((r) => r.url().includes('/5212/hex?') && r.ok())
      await page.getByRole('tab', { name: 'Hex' }).click()
      await hex
      await page.goBack()
      await page.locator('.db-pin').waitFor()
      await button('Edit dashboard').click()
      await page.getByLabel('Panel title', { exact: true }).waitFor()
      await snap('editor')
      await button('Add panel').click()
      await page.locator('.db-grid article').nth(5).waitFor()
      await button('Undo').click()
      await page.locator('.db-grid article').nth(5).waitFor({ state: 'detached' })
      await page.getByLabel('Dashboard name').fill('Discard me')
      await button('Discard draft').click()
      await page.getByRole('dialog').getByRole('button', { name: 'Discard draft' }).click()
      await button('Edit dashboard').click()
      assert.equal(await page.getByLabel('Dashboard name').inputValue(), 'Investigation')
      const name = theme + ' ' + density
      await page.getByLabel('Dashboard name').fill(name)
      assert.equal(await page.getByLabel('Dashboard name').inputValue(), name)
      await button('Save dashboard').click()
      await page.getByText('Dashboard saved.').first().waitFor()
      await page.reload()
      await button('Pin interval').waitFor()
      await button('Saved views').click()
      await page.getByRole('dialog').getByText(name, { exact: true }).waitFor()
      assert.deepEqual(errors, [])
      console.log('Passed', name)
      await page.close()
      await layouts(browser, origin, theme, density)
    }
  async function runFlow(flow) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    try {
      await flow(page, origin, join(dir, 'files'))
      assert.deepEqual(errors, [])
    } finally {
      await page.close()
    }
  }
  for (const flow of [inspection, files, preferences, editing]) await runFlow(flow)
  const live = await browser.newPage()
  live.setDefaultTimeout(12000)
  await live.goto(origin + '/?view=dashboard')
  const button = (name) => live.getByRole('button', { name, exact: true }).first()
  await button('All sources (1)').waitFor()
  await live.getByRole('combobox', { name: /Auto-refresh/ }).click()
  await live.getByRole('option', { name: 'On index update' }).click()
  await copyFile('../samples/' + sample, join(dir, 'files', 'second.binlog'))
  await button('All sources (2)').click()
  const picker = live.getByRole('dialog', { name: 'Sources' })
  assert.equal(await picker.locator('[aria-checked=true]').count(), 2)
  await picker.getByText('second.binlog').click()
  await button('Apply').click()
  await button(sample).waitFor()
  await live
    .locator('.db-grid article')
    .first()
    .getByText(/43 events/)
    .waitFor()
  await button(sample).click()
  await button('Select all').click()
  await button('Apply').click()
  await button('All sources (2)').waitFor()
  await live
    .locator('.db-grid article')
    .first()
    .getByText(/86 events/)
    .waitFor()
  await button('Pin interval').click()
  await live.locator('.db-pin').waitFor()
  const cards = () =>
    live.locator('.db-grid article').evaluateAll((items) => items.map((item) => item.getBoundingClientRect().top))
  const tops = await cards()
  await copyFile('../samples/' + sample, join(dir, 'files', 'third.binlog'))
  await live.locator('.db-right button[data-updates]').waitFor()
  assert.deepEqual(await cards(), tops)
  assert.ok(await button('All sources (2)').isVisible())
  await button('Refresh now').click()
  await live.locator('.db-right button[data-updates]').waitFor({ state: 'hidden' })
  await button('All sources (3)').waitFor()
  assert.ok(await live.locator('.db-pin').isVisible())
  await copyFile('../samples/' + sample, join(dir, 'files', 'fourth.binlog'))
  await live.locator('.db-right button[data-updates]').waitFor()
  await live.locator('.db-pin').click()
  await live.locator('.db-pin').waitFor({ state: 'detached' })
  await button('All sources (4)').waitFor()
  console.log('Passed live indexing, source selection, pinned refresh and stale pin removal')
  await runFlow(timeline)
  await Promise.all(
    Array.from({ length: 60 }, (_, i) =>
      copyFile('../samples/' + sample, join(dir, 'files', 'extra-' + i + '.binlog')),
    ),
  )
  await button('Select sources').waitFor({ timeout: 30000 })
  await live.reload()
  await button('Select sources').click()
  await picker.getByText('fourth.binlog').click()
  await button('Apply').click()
  await button('fourth.binlog').waitFor()
  await live
    .locator('.db-grid article')
    .first()
    .getByText(/43 events/)
    .waitFor()
  await button('fourth.binlog').click()
  assert.equal(await picker.getByRole('checkbox').count(), 65)
  assert.ok(await button('Clear selection').isVisible())
  console.log('Passed recovery with 65 sources')

  await live.close()
  const bytes = await readFile('../samples/' + sample)
  const growing = join(dir, 'files', 'growing.binlog')
  const boundary = 5135 // Committed ALTER, before the final TRUNCATE transaction.
  await writeFile(growing, bytes.subarray(0, boundary))
  const overview = await browser.newPage()
  await overview.goto(origin)
  const id = await overview.waitForFunction(async () => {
    const files = await (await fetch('/api/files')).json()
    return files.find((file) => file.path.endsWith('/growing.binlog') && file.findings_status === 'ready')?.id
  })
  const fileUrl = origin + '/?file=' + (await id.jsonValue())
  await overview.goto(fileUrl)
  const findings = await browser.newPage()
  await findings.goto(fileUrl + '&tab=anomalies')
  const slider = overview.getByRole('slider', { name: 'Event sequence' })
  await slider.press('ArrowRight')
  const selected = await slider.getAttribute('aria-valuenow')
  await findings.locator('[data-finding-event="4984"]').waitFor()
  for (const page of [overview, findings]) {
    await page.waitForFunction(
      () =>
        !document.querySelector('.workspace-content [data-slot=skeleton]') &&
        !document.body.innerText.includes('Checking findings'),
    )
    await page.evaluate(() => {
      const root = document.querySelector('.workspace-content')
      window.blanked = false
      new MutationObserver(() => {
        if (root.querySelector('[data-slot=skeleton]') || /Checking findings|Loading findings/.test(root.innerText))
          window.blanked = true
      }).observe(root, { subtree: true, childList: true, characterData: true })
    })
  }
  await appendFile(growing, bytes.subarray(boundary))
  await findings.locator('[data-finding-event="5212"]').waitFor()
  await overview.getByRole('button', { name: 'Open event 5212' }).first().waitFor()
  assert.equal(await slider.getAttribute('aria-valuenow'), selected)
  for (const page of [overview, findings]) assert.equal(await page.evaluate(() => window.blanked), false)
  console.log('Passed live append without blanking Overview or Anomalies')
} finally {
  await browser?.close()
  if (server?.pid && server.exitCode === null) {
    const exited = once(server, 'exit')
    server.kill()
    await exited
  }
  await rm(dir, { recursive: true, force: true })
}
