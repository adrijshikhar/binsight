// Run after make build. The server, index, layouts and binlogs are disposable.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from 'playwright'

const root = join(import.meta.dirname, '../..')
const dir = await mkdtemp(join(tmpdir(), 'binsight-editor-'))
const files = join(dir, 'files')
const data = join(dir, 'data')
const port = '19121'
const origin = 'http://127.0.0.1:' + port
const layouts = origin + '/api/dashboards'
const check = origin + '/api/dashboard?request=' + encodeURIComponent(JSON.stringify({ check: true }))
const errors = []
let server, browser, context

async function start(count) {
  server = spawn(
    join(root, 'bin/binsight'),
    ['serve', '--bind', '127.0.0.1', '--port', port, '--data-dir', data, files],
    {
      env: { ...process.env, BINSIGHT_WATCH: 'true' },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  )
  let log = ''
  server.stderr.on('data', (chunk) => {
    log += chunk
  })
  server.on('error', (error) => {
    log += error.message
  })
  for (let i = 0; i < 150; i++) {
    await delay(100)
    if (!server.pid || server.exitCode !== null) break
    if (!log.includes('listening on ' + origin)) continue
    const response = await fetch(check).catch(() => null)
    if (!response) continue
    assert.equal(response.status, 200)
    const { sources } = await response.json()
    if (sources.length === count && sources.every((s) => s.state === 'ready')) {
      context = await browser.newContext()
      context.setDefaultTimeout(8000)
      context.on('weberror', (e) => errors.push(e.error().message))
      return sources
    }
  }
  throw Error('Test server failed to index fixtures. ' + log)
}

async function stop() {
  await context?.close()
  context = undefined
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit')
    server.kill()
    await exited
  }
}

const button = (page, name) => page.getByRole('button', { name, exact: true })
const title = (page) => page.getByLabel('Panel title', { exact: true })
async function tab() {
  const page = await context.newPage()
  await page.goto(origin + '/?view=dashboard')
  await page.locator('.db-grid article').first().waitFor()
  return page
}

async function open(page, view) {
  await button(page, 'Saved views').click()
  const option = button(page.getByRole('dialog'), view.name)
  const response = page.waitForResponse((r) => {
    if (!r.url().startsWith(origin + '/api/dashboard?')) return false
    const request = JSON.parse(new URL(r.url()).searchParams.get('request'))
    return !request.check && request.panels[0].title === view.panels[0].title
  })
  await option.click()
  await page.getByRole('heading', { name: view.panels[0].title, exact: true }).waitFor()
  return (await response).json()
}

async function save(page, action = 'Save dashboard') {
  const response = page.waitForResponse((r) => r.url() === layouts && r.request().method() === 'PUT')
  await button(page, action).click()
  return response
}

try {
  await mkdir(files)
  for (const sample of ['mysql-8.0-full-metadata.binlog', 'mysql-5.5-nogtid.binlog'])
    await copyFile(join(root, 'samples', sample), join(files, sample))
  browser = await chromium.launch({ channel: process.env.BINSIGHT_BROWSER || 'chrome' })
  const [primary, override] = await start(2)
  const a = await tab()
  await a.locator('.db-sources').click()
  const picker = a.getByRole('dialog', { name: 'Sources' })
  await picker.getByText(override.name, { exact: true }).click()
  await button(picker, 'Apply').click()
  await button(a, primary.name).waitFor()
  await button(a, 'Edit dashboard').click()
  await a.getByLabel('Dashboard name').fill('Recovery')
  await title(a).fill('Original')
  await button(a, 'Show Inherit dashboard sources options').click()
  await a.getByRole('option', { name: override.name }).click()
  await a.keyboard.press('Escape')
  const created = await save(a)
  assert.equal(created.status(), 200)
  const view = await created.json()
  assert.deepEqual(view.sources, [primary.id])
  assert.deepEqual(view.panels[0].sources, [override.id])
  assert.equal(view.revision, 1)
  await button(a, 'Edit dashboard').waitFor()
  const b = await tab()
  const baseline = await open(b, view)
  const tabs = [a, b]
  const names = ['First draft', 'Second draft']
  await Promise.all(
    tabs.map(async (page, i) => {
      await button(page, 'Edit dashboard').click()
      await title(page).fill(names[i])
    }),
  )
  const attempts = await Promise.all(tabs.map((page) => save(page)))
  assert.deepEqual(attempts.map((r) => r.status()).sort(), [200, 409])
  const won = attempts.findIndex((r) => r.ok())
  const winner = await attempts[won].json()
  assert.equal(winner.id, view.id)
  assert.equal(winner.revision, 2)
  assert.equal(winner.panels[0].title, names[won])
  const loser = tabs[1 - won]
  await button(loser, 'Reload').waitFor()
  assert.equal(await title(loser).inputValue(), names[1 - won])
  const copied = await save(loser, 'Save as a copy')
  assert.equal(copied.status(), 200)
  const copy = await copied.json()
  assert.notEqual(copy.id, winner.id)
  assert.equal(copy.revision, 1)
  assert.equal(copy.panels[0].title, names[1 - won])
  console.log('Passed real concurrent saves, revision conflict and draft recovery as an independent copy')

  await stop()
  await start(2)
  assert.deepEqual(await (await fetch(layouts)).json(), [winner, copy])
  const restarted = await tab()
  await open(restarted, copy)
  await open(restarted, winner)
  await button(restarted, primary.name).waitFor()
  console.log('Passed restart and independent saved view switching')

  await stop()
  // Keep inode and path stable across the rebuild. Let the override claim the original row ID first.
  await rename(join(files, primary.name), join(dir, primary.name))
  for (const suffix of ['', '-wal', '-shm']) await rm(join(data, 'index.db' + suffix), { force: true })
  const [only] = await start(1)
  assert.equal(only.id, override.id)
  assert.equal(only.file_id, primary.file_id)
  const missing = await tab()
  const unavailable = await open(missing, winner)
  await button(missing, 'Unavailable').waitFor()
  await missing
    .locator('[data-panel-id=events] .db-error')
    .getByText(/no longer available/)
    .waitFor()
  assert.equal(unavailable.panels[0].summary.total, baseline.panels[0].summary.total)
  for (const panel of unavailable.panels.slice(1)) {
    assert.match(panel.error, /no longer available/)
    assert.equal(panel.summary.total, 0)
  }
  await button(missing, 'Edit dashboard').click()
  const rejected = await save(missing)
  assert.equal(rejected.status(), 400)
  await missing.getByText('a selected source is unavailable', { exact: true }).waitFor()
  assert.deepEqual(await (await fetch(layouts)).json(), [winner, copy])
  console.log('Passed unavailable source, reused row ID and rejected stale save')

  await stop()
  await rename(join(dir, primary.name), join(files, primary.name))
  const rebuilt = await start(2)
  assert.deepEqual(
    rebuilt.map((s) => s.id),
    [override.id, primary.id],
  )
  assert.equal(rebuilt[1].file_id, override.file_id)
  const restored = await tab()
  const result = await open(restored, winner)
  await button(restored, primary.name).waitFor()
  assert.equal(await restored.locator('.db-grid .db-error').count(), 0)
  for (const [i, panel] of result.panels.entries()) {
    assert.deepEqual(panel.sources, [i === 0 ? override.id : primary.id])
    assert.equal(panel.summary.total, baseline.panels[i].summary.total)
  }
  assert.deepEqual(errors, [])
  console.log('Passed clean index rebuild in reverse order with original dashboard and panel sources')
} finally {
  await stop()
  await browser?.close()
  await rm(dir, { recursive: true, force: true })
}
