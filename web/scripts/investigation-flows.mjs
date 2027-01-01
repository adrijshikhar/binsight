import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { screen } from './screens.mjs'

const button = (root, name) => root.getByRole('button', { name, exact: true })
const tab = (root, name) => root.getByRole('tab', { name, exact: true })
const dashboard = '**/api/dashboard?*'
const once = { times: 1 }
const unavailable = (route) => route.fulfill({ status: 503, json: { error: 'Test outage' } })

// Hold the first write until its pending state is observable, then let the
// retry reach the packaged server.
async function failOnce(p, path, trigger, pending, retry) {
  const gate = Promise.withResolvers()
  await p.route(
    path,
    async (route) => {
      await gate.promise
      await unavailable(route)
    },
    once,
  )
  try {
    await trigger.click()
    const busy = button(p, pending)
    await busy.waitFor()
    assert.ok(await busy.isDisabled())
    assert.equal(await busy.getAttribute('aria-busy'), 'true')
  } finally {
    gate.resolve()
  }
  const action = button(p, retry)
  await action.waitFor()
  await p.waitForFunction((el) => document.activeElement === el, await action.elementHandle())
  await action.press('Enter')
}

export async function inspection(p, origin) {
  await p.goto(origin + '/?view=dashboard')
  await button(p, 'Pin interval').click()
  await p.locator('.db-pin').waitFor()
  await button(p, 'Position 5212').click()
  const dialog = p.getByRole('dialog')
  const inspector = p.getByRole('complementary', { name: 'Event inspector' })
  await inspector.getByText('Event 5212', { exact: true }).waitFor()
  await p.waitForFunction((el) => el.contains(document.activeElement), await dialog.elementHandle())
  await button(dialog, 'Previous event: 5135').click()
  await inspector.getByText('Event 5135', { exact: true }).waitFor()
  await button(dialog, 'Next event: 5212').click()
  await inspector.getByText('Event 5212', { exact: true }).waitFor()
  for (const name of ['Diff', 'Details', 'Raw JSON', 'Hex']) {
    await tab(dialog, name === 'Diff' ? /^Diff/ : name).click()
    assert.equal(await tab(dialog, name === 'Diff' ? /^Diff/ : name).getAttribute('aria-selected'), 'true')
    await dialog
      .getByRole('tabpanel', { name: new RegExp(name) })
      .filter({ hasText: /\S/ })
      .waitFor()
  }
  const size = await dialog.boundingBox()
  await button(dialog, 'Expand inspector').click()
  await p.waitForFunction((width) => document.querySelector('[role=dialog]').clientWidth > width, size.width)
  assert.equal(await tab(dialog, 'Hex').getAttribute('aria-selected'), 'true')
  await button(dialog, 'Restore inspector').click()
  await button(dialog, 'Close drawer').click()
  await dialog.waitFor({ state: 'hidden' })
  await p.locator('.db-pin').waitFor()
  await button(p, 'corpus.types_all').click()
  const transactions = dialog.getByRole('table', { name: 'Committed transactions' })
  await transactions.locator('tbody button').first().click()
  const members = p.getByRole('table', { name: 'Transaction events' })
  const positions = members.getByRole('button')
  await positions.first().focus()
  await screen(p, 'transaction-members')
  await p.keyboard.press('End')
  assert.ok(await positions.last().evaluate((e) => document.activeElement === e))
  const offset = await positions.last().innerText()
  await positions.last().click()
  await inspector.getByText('Event ' + offset, { exact: true }).waitFor()
  await p.goBack()
  await inspector.waitFor({ state: 'hidden' })
  await p.goto(origin + '/?view=dashboard')
  await button(p, 'Pin interval').waitFor()
  await p.route(dashboard, async (route) => {
    if (JSON.parse(new URL(route.request().url()).searchParams.get('request')).check) return route.continue()
    await unavailable(route)
  })
  await button(p, 'Refresh now').click()
  const alert = p.getByRole('alert').filter({ hasText: 'Could not load dashboard' })
  await alert.waitFor()
  await screen(p, 'load-error')
  await p.unroute(dashboard)
  assert.ok(await button(p, 'Position 5212').isVisible())
  await button(alert, 'Refresh now').click()
  await alert.waitFor({ state: 'hidden' })
  await p.route(
    '**/api/events/*/5212?*',
    (route) => route.fulfill({ status: 409, json: { error: 'Evidence changed' } }),
    once,
  )
  await button(p, 'Position 5212').click()
  await dialog.getByText(/Evidence changed/).waitFor()
  await screen(p, 'stale-event')
  assert.ok((await dialog.boundingBox()).height < 240)
  assert.equal(await inspector.count(), 0)
  await button(dialog, 'Back to dashboard').click()
  await dialog.waitFor({ state: 'hidden' })
  const mode = p.getByRole('combobox', { name: /Auto-refresh/ })
  await mode.click()
  await p.getByRole('option', { name: '10s', exact: true }).click()
  await p.getByRole('combobox', { name: 'Auto-refresh: 10s' }).waitFor()
  const isCheck = (req) =>
    req.url().includes('/api/dashboard?') && JSON.parse(new URL(req.url()).searchParams.get('request')).check
  await p.waitForResponse((res) => isCheck(res.request()) && res.ok(), { timeout: 20000 })
  await mode.click()
  await p.getByRole('option', { name: 'Paused', exact: true }).click()
  await p.getByRole('combobox', { name: 'Auto-refresh: Paused' }).waitFor()
  console.log('Passed timed refresh, guarded inspection, rankings, expand, Back and retry')
}

export async function files(p, origin) {
  const file = origin + '/?file=1'
  const inspector = p.getByRole('complementary', { name: 'Event inspector' })
  await p.goto(file + '&tab=tables')
  await p.locator('.table-stats tbody tr').first().click()
  await button(p, 'Open table map').click()
  await inspector.getByText('TABLE_MAP', { exact: true }).first().waitFor()
  await p.goBack()
  await button(p, 'View table events').click()
  await p.getByLabel('Remove table types_all filter').waitFor()
  assert.equal(new URL(p.url()).searchParams.get('table'), 'types_all')
  await p.getByLabel('Remove table types_all filter').click()
  await p.getByLabel('Remove database corpus filter').click()
  await p.getByLabel('Search event summary').fill('TRUNCATE')
  await p.waitForFunction(() => document.querySelectorAll('[data-event-position]').length === 1)
  await p.locator('[data-event-position="5212"]').waitFor()
  await p.getByLabel('Search event summary').fill('')
  await p.locator('[data-event-position="4"]').waitFor()
  const follow = p.getByRole('switch', { name: 'Follow new events as they are indexed' })
  const original = await follow.isChecked()
  await follow.click()
  assert.equal(await follow.isChecked(), !original)
  await follow.click()
  assert.equal(await follow.isChecked(), original)
  await p.getByLabel('Grouped', { exact: true }).click()
  await p.getByLabel('Flat', { exact: true }).click()
  await button(p, 'Jump to position').click()
  await p.getByLabel('Jump to byte position').fill('1281')
  await button(p, 'Go to position').click()
  await p.waitForURL((url) => url.searchParams.get('from') === '1281')
  await p.locator('[data-event-position="1281"]').click()
  await inspector.getByText('Event 1281', { exact: true }).waitFor()
  await inspector.getByRole('button', { name: /^Next event:/ }).click()
  await inspector.getByText('Event 1547', { exact: true }).waitFor()
  await inspector.getByRole('button', { name: /^Previous event:/ }).click()
  await inspector.getByText('Event 1281', { exact: true }).waitFor()
  await button(inspector, 'Close drawer').click()
  await inspector.waitFor({ state: 'hidden' })
  await p.goto(file + '&tab=txns')
  await p.locator('.workspace-content tbody tr').first().click()
  await p.waitForURL((url) => url.searchParams.has('txn'))
  await p.locator('[data-event-position]').first().waitFor()
  await p.goto(file + '&tab=schema')
  await button(p, 'Open event at position 5212').click()
  await inspector.getByText('Event 5212', { exact: true }).waitFor()
  await p.goBack()
  await button(p, 'Open event at position 5212').waitFor()
  await p.goto(file + '&tab=anomalies')
  const rows = p.locator('.anomaly-table tbody tr')
  await rows.nth(3).waitFor()
  await screen(p, 'anomalies')
  await p.getByRole('combobox', { name: 'Severity' }).click()
  await p.getByRole('option', { name: 'high', exact: true }).click()
  await rows.nth(1).waitFor({ state: 'hidden' })
  await failOnce(p, '**/detect', button(p, 'Run detection'), 'Detecting...', 'Retry detection')
  await button(p, 'Run detection').waitFor()
  await p.locator('[data-finding-event="5212"]').click()
  await inspector.getByText('Event 5212', { exact: true }).waitFor()
  await p.goBack()
  await p.locator('[data-finding-event="5212"]').waitFor()
  assert.equal(await rows.count(), 1)
  console.log('Passed tables, search, grouping, jump, transactions, schema, detection and recovery')
}

export async function preferences(p, origin) {
  await p.goto(origin + '/?file=1')
  const settings = p.getByRole('dialog')
  await button(p, 'Settings').click()
  await tab(settings, 'Watch').click()
  await failOnce(p, '**/api/rescan', button(settings, 'Rescan now'), 'Scheduling rescan...', 'Retry rescan')
  await button(settings, 'Rescan now').waitFor()
  await tab(settings, 'Display').click()
  const pageSize = settings.getByRole('textbox', { name: /page size/i })
  const changed = (await pageSize.inputValue()) === '250' ? '200' : '250'
  await pageSize.fill(changed)
  await tab(settings, 'Midnight').click()
  await settings.getByRole('radio', { name: 'Compact' }).click()
  await failOnce(p, '**/api/settings', button(settings, 'Save all changes'), 'Saving...', 'Retry save')
  await p.waitForFunction(
    () =>
      localStorage.getItem('binsight-density') === 'compact' && localStorage.getItem('binsight-theme') === 'midnight',
  )
  assert.equal((await (await p.request.get(origin + '/api/settings')).json()).page_size, Number(changed))
  await p.reload()
  await button(p, 'Re-index').waitFor()
  assert.equal(
    await p.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--background').trim()),
    '#010102',
  )
  const reindex = button(p, 'Re-index')
  await reindex.click()
  await button(settings, 'Cancel').click()
  await settings.waitFor({ state: 'hidden' })
  const revision = async () =>
    (await (await p.request.get(origin + '/api/files')).json()).find((f) => f.id === 1).index_revision
  const before = await revision()
  await reindex.click()
  await failOnce(p, '**/reindex', button(settings, 'Re-index'), 'Scheduling...', 'Retry re-index')
  assert.equal(await revision(), before)
  await button(settings, 'Re-index').click()
  await p.waitForFunction(
    async (old) =>
      (await (await fetch('/api/files')).json()).some(
        (f) => f.id === 1 && f.index_revision > old && f.findings_status === 'ready',
      ),
    before,
  )
  await reindex.waitFor()
  await p.route(
    '**/api/anomalies?*',
    async (route) => {
      const response = await route.fetch()
      await route.fulfill({
        response,
        json: { ...(await response.json()), status: 'stale', error: '', updated_at: '2026-12-30T09:24:42.466943Z' },
      })
    },
    once,
  )
  await p.reload()
  const stale = p.locator('.findings-stale')
  await stale.getByText(/Last checked 30 Dec 2026, 09:24:42 UTC/).waitFor()
  await p.locator('.overview-finding').first().waitFor()
  await screen(p, 'stale-overview')
  const top = (await p.locator('.event-sequence').boundingBox()).y
  await button(stale, 'Retry').click()
  await stale.waitFor({ state: 'hidden' })
  assert.equal((await p.locator('.event-sequence').boundingBox()).y, top)
  console.log('Passed settings persistence, re-index cancellation and completion, stale retry')
}

export async function editing(p, origin) {
  await p.goto(origin + '/?view=dashboard')
  const cards = p.locator('.db-grid article')
  await button(p, 'Pin interval').waitFor()
  await button(p, 'Edit dashboard').click()
  const title = p.getByLabel('Panel title', { exact: true })
  await title.fill('Bytes tracked')
  const config = { Metric: 'events', Visualization: 'line', Bucket: '10', Breakdown: 'type' }
  for (const [name, value] of Object.entries(config)) await p.getByRole('combobox', { name }).selectOption(value)
  for (const name of ['Markers', 'Cursor values']) await p.getByRole('checkbox', { name }).uncheck()
  await p.getByRole('combobox', { name: 'Width' }).selectOption('half')
  await p.getByLabel(/^Height/).press('ArrowRight')
  const height = await p.getByLabel(/^Height/).inputValue()
  const grip = button(p, 'Move Bytes tracked')
  await grip.dragTo(cards.nth(1))
  await cards.nth(1).getByText('Bytes tracked', { exact: true }).waitFor()
  await grip.press('ArrowUp')
  await cards.first().getByText('Bytes tracked', { exact: true }).waitFor()
  await button(p, 'Edit Bytes tracked').click()
  await button(p, 'Move down').click()
  await cards.nth(1).getByText('Bytes tracked', { exact: true }).waitFor()
  await button(p, 'Remove panel').click()
  await cards.nth(4).waitFor({ state: 'detached' })
  assert.equal(await cards.count(), 4)
  await button(p, 'Undo').click()
  await cards.nth(4).waitFor()
  await button(p, 'Edit Bytes tracked').click()
  for (const [name, value] of Object.entries(config))
    assert.equal(await p.getByRole('combobox', { name }).inputValue(), value)
  for (const name of ['Markers', 'Cursor values'])
    assert.equal(await p.getByRole('checkbox', { name }).isChecked(), false)
  assert.equal(await p.getByLabel(/^Height/).inputValue(), height)
  await button(p, 'Reset layout').click()
  await cards.getByText('Bytes tracked', { exact: true }).waitFor({ state: 'hidden' })
  await button(p, 'Undo').click()
  await p.getByLabel('Dashboard name').fill('Audit flow')
  await button(p, 'Save dashboard').click()
  await p.getByText('Dashboard saved.').first().waitFor()
  await p.reload()
  await button(p, 'Saved views').click()
  const dialog = p.getByRole('dialog')
  await dialog.getByLabel('Search saved views').fill('does not exist')
  await screen(p, 'saved-empty')
  await button(dialog, 'Clear').click()
  await button(dialog, 'Audit flow').click()
  await cards.nth(1).getByText('Bytes tracked', { exact: true }).waitFor()
  await button(p, 'Saved views').click()
  await button(dialog, 'Duplicate Audit flow').click()
  assert.equal(await p.getByLabel('Dashboard name').inputValue(), 'Audit flow copy')
  await p.route('**/api/dashboards', (r) => r.fulfill({ status: 409, json: { error: 'Revision conflict' } }), once)
  await button(p, 'Save dashboard').click()
  await button(p, 'Save as a copy').click()
  await p.getByText('Dashboard saved.').first().waitFor()
  console.log('Passed edit, resize, reorder, remove, undo, reset, search, duplicate and conflict recovery')
}

// MySQL 5.5 has no event checksums. Repeat a complete BEGIN–XID group,
// updating timestamps and physical end offsets for a 603-event, 10-minute file.
export async function timeline(p, origin, dir) {
  const sample = await readFile('../samples/mysql-5.5-nogtid.binlog')
  const group = sample.subarray(855, 1228)
  assert.equal(group[4], 2)
  assert.equal(sample[1201 + 4], 16)
  const bytes = Buffer.concat([sample.subarray(0, 855), ...Array(150).fill(group)])
  const start = sample.readUInt32LE(4)
  let count = 0
  for (let pos = 4; pos < bytes.length;) {
    const size = bytes.readUInt32LE(pos + 9)
    assert.ok(size >= 19 && pos + size <= bytes.length)
    bytes.writeUInt32LE(start + count++, pos)
    bytes.writeUInt32LE(pos + size, pos + 13)
    pos += size
  }
  assert.equal(count, 603)
  await writeFile(join(dir, 'timeline.binlog'), bytes)
  await p.goto(origin)
  const entry = p.locator('.workspace-file-entry').filter({ hasText: 'timeline.binlog' })
  await entry.locator('[data-state="ready"]').waitFor()
  await entry.click()
  await p.waitForFunction(() =>
    document.querySelector('.workspace-file-entry[aria-pressed=true]')?.textContent.includes('timeline.binlog'),
  )
  const slider = p.getByRole('slider', { name: 'Event sequence' })
  await p.getByText('1–500 of 603').waitFor()
  assert.ok(await button(p, 'Previous page').isDisabled())
  await button(p, 'Next page').click()
  await p.getByText('501–603 of 603').waitFor()
  assert.ok(await button(p, 'Next page').isDisabled())
  await slider.press('ArrowRight')
  await slider.press('Enter')
  const open = p.locator('.event-sequence-selection > button')
  const pos = (await open.getAttribute('aria-label')).split(' ').at(-1)
  await open.click()
  await p.getByText('Event ' + pos, { exact: true }).waitFor()
  await p.goBack()
  await p.getByText('501–603 of 603').waitFor()
  assert.equal(await slider.getAttribute('aria-valuenow'), '2')
  await button(p, 'Previous page').click()
  await p.getByText('1–500 of 603').waitFor()
  await p.goto(origin + '/?view=dashboard')
  await p.locator('.db-sources').click()
  const picker = p.getByRole('dialog', { name: 'Sources' })
  for (const label of await picker.locator('label').all())
    if (!(await label.innerText()).includes('timeline.binlog')) await label.click()
  await button(picker, 'Apply').click()
  await button(p, 'timeline.binlog').waitFor()
  const plot = p.locator('.dashboard-chart-plot').first()
  await plot.waitFor()
  await p.waitForFunction(() => history.state?.dashboardScope?.sources?.length === 1)
  await p
    .locator('.db-range')
    .filter({ hasText: /15:27.*15:37/ })
    .waitFor()
  await screen(p, 'timeline')
  const menu = async (name) => {
    await button(p, 'More actions for Binlog throughput').click()
    await p.getByRole('menuitem', { name }).click()
  }
  const box = await plot.boundingBox()
  const y = box.y + box.height / 2
  await p.mouse.move(box.x + box.width * 0.75, y)
  await p.mouse.down()
  await p.mouse.move(box.x + box.width * 0.25, y, { steps: 8 })
  await p.locator('.dashboard-chart-selection').waitFor()
  await p.mouse.up()
  await p.waitForFunction(() => history.state?.dashboardScope?.range)
  const zoom = await p.evaluate(() => history.state.dashboardScope.range)
  assert.ok(zoom.start > start && zoom.end < start + 603 && zoom.end > zoom.start)
  await menu('Reset range')
  await p.waitForFunction(() => !history.state.dashboardScope.range)
  await plot.press('Home')
  await plot.press('ArrowRight')
  assert.equal(await plot.getAttribute('aria-valuenow'), '2')
  await plot.press('Enter')
  await p.locator('.db-pin').waitFor()
  await menu('Zoom to interval')
  await p.waitForFunction(() => history.state.dashboardScope.range && !history.state.dashboardScope.pin)
  await p.locator('.db-range').click()
  const stamp = (n) => new Date((start + n) * 1000).toISOString().slice(0, 19)
  await p.locator('[name=start]').fill(stamp(30))
  await p.locator('[name=end]').fill(stamp(90))
  await button(p, 'Apply').click()
  await p.waitForFunction((t) => history.state.dashboardScope.range?.start === t, start + 30)
  assert.equal(await p.evaluate(() => history.state.dashboardScope.range.end), start + 90)
  console.log('Passed 603-event pagination, chart restoration, reverse drag, keyboard pin, zoom and absolute range')
}

// 1280 px approved dashboard reference, page 15, frames 0 and 2.
// The original dark frame is now Midnight. Compare the same control shapes
// on Dark after subtracting the theme background. Font smoothing differs by OS.
export async function visual(p, theme, density) {
  const area = p.locator('.db-area')
  const grid = p.locator('.db-grid article').first()
  const source = p.locator('.db-sources')
  const mode = p.getByRole('combobox', { name: 'Auto-refresh: Paused' })
  const refresh = button(p, 'Refresh now'),
    edit = button(p, 'Edit dashboard')
  const frame = await area.boundingBox(),
    panel = await grid.boundingBox()
  assert.equal(panel.x - frame.x, 16)
  assert.equal(frame.x + frame.width - panel.x - panel.width, 16)
  assert.equal((await source.boundingBox()).x, panel.x)
  assert.equal((await p.locator('h1').boundingBox()).x, panel.x)
  assert.equal(await p.evaluate(() => document.documentElement.dataset.workspaceDensity), density)
  for (const control of [source, mode, refresh, edit]) {
    const rect = await control.boundingBox()
    assert.equal(rect.height, 32)
    if (control === refresh || control === edit) assert.equal(rect.width, 32)
    assert.equal(
      (await control.locator('svg').first().boundingBox()).width,
      control === source || control === mode ? 14 : 16,
    )
  }
  const font = await source.evaluate((el) => {
    const style = getComputedStyle(el)
    return [style.fontFamily, style.fontSize, style.fontWeight, style.lineHeight]
  })
  assert.match(font[0], /Source Sans 3/)
  assert.deepEqual(font.slice(1), ['13px', '500', '20px'])
  const box = await mode.boundingBox()
  assert.equal(box.width, 104)
  assert.equal((await edit.boundingBox()).x - box.x, 160)
  const actual = await p.screenshot({ clip: { x: box.x, y: box.y, width: 192, height: 32 }, animations: 'disabled' })
  const reference = await readFile(
    new URL('./visual/' + (theme === 'light' ? 'light' : 'midnight') + '.png', import.meta.url),
  )
  const errors = await p.evaluate(
    async ([a, b]) => {
      const pixels = async (data) => {
        const img = new Image()
        img.src = 'data:image/png;base64,' + data
        await img.decode()
        const c = document.createElement('canvas')
        c.width = 192
        c.height = 32
        const ctx = c.getContext('2d')
        ctx.drawImage(img, 0, 0, 192, 32)
        return ctx.getImageData(0, 0, 192, 32).data
      }
      const [left, right] = await Promise.all([pixels(a), pixels(b)])
      return [
        [0, 104],
        [112, 144],
        [160, 192],
      ].map(([x, end]) => {
        let sum = 0
        for (let y = 0; y < 32; y++)
          for (let col = x; col < end; col++)
            for (let channel = 0; channel < 3; channel++) {
              const i = (192 * y + col) * 4 + channel
              sum += Math.abs(left[i] - left[channel] - (right[i] - right[channel]))
            }
        return Math.round(sum / ((end - x) * 32 * 3))
      })
    },
    [actual.toString('base64'), reference.toString('base64')],
  )
  // Mean absolute differences in 8-bit channels per control, not averaged across empty toolbar space.
  assert.ok(
    errors[0] <= 25 && errors[1] <= 6 && errors[2] <= 6,
    theme + ' ' + density + ' toolbar pixel differences ' + errors,
  )
}
