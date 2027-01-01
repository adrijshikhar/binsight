// Run against the packaged server after make build.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { screen } from './screens.mjs'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { crc32 } from 'node:zlib'
import { chromium } from 'playwright'

const root = join(import.meta.dirname, '../..')
const sample = await readFile(join(root, 'samples/mysql-8.0-full-metadata.binlog'))
const start = 73930 // 20:32:10 UTC
const bytes = (...values) => Buffer.from(values)

// A MySQL 8 format description, then one committed transaction per second.
// Each table has one INT column. Size the SQL comments to get exact wire rates.
function binlog(db, rate, inserts) {
  const parts = [sample.subarray(0, 4)]
  let pos = 4
  function event(ts, type, body) {
    const data = Buffer.concat([Buffer.alloc(19), body, Buffer.alloc(4)])
    data.writeUInt32LE(ts)
    data[4] = type
    data.writeUInt32LE(1, 5)
    data.writeUInt32LE(data.length, 9)
    pos += data.length
    data.writeUInt32LE(pos, 13)
    data.writeUInt32LE(crc32(data.subarray(0, -4)), data.length - 4)
    parts.push(data)
  }
  event(start - 10, 15, sample.subarray(4 + 19, 126 - 4))
  const query = (ts, sql) => event(ts, 2, Buffer.concat([Buffer.alloc(13), bytes(0), Buffer.from(sql)]))
  const shop = db === 'shop'
  const table = Buffer.concat([
    bytes(1, 0, 0, 0, 0, 0, 1, 0, db.length),
    Buffer.from(db + '\0\x06orders\0'),
    bytes(1, 3, 0, 0),
  ])
  const first = pos
  for (let i = 0; i < 10; i++) {
    const ts = start + i
    if (shop && i < 4) query(ts, 'CREATE TABLE shop.log' + i + ' (id INT)')
    query(ts, 'BEGIN')
    if (shop && i < 8) query(ts, 'SET @n=' + i)
    event(ts, 19, table)
    const types = [
      ...Array(inserts + Number(db === 'billing' && !i)).fill(30),
      31,
      31,
      31,
      ...(db === 'warehouse' && i < 2 ? [] : [32]),
    ]
    for (const [j, type] of types.entries()) {
      if (shop && !i && j === 1) event(ts, 19, table)
      const end = j === types.length - 1 || (shop && !i && j === 0)
      const header = bytes(1, 0, 0, 0, 0, 0, Number(end), 0, 2, 0, 1, 1)
      const images = Buffer.alloc(5 * (type === 31 ? 2 : shop && type === 30 ? 61 : 1))
      for (let k = 0; k < images.length; k += 5) images.writeUInt32LE(10000 * i + 100 * j + k / 5, k + 1)
      event(ts, type, Buffer.concat([header, ...(type === 31 ? [bytes(1)] : []), images]))
    }
    const target = first + (i + 1) * rate * 1024
    // Reserve 31 bytes for XID and 37 for Query framing.
    const sql = 'SET @spike=1 /*'
    query(ts, sql + ' '.repeat(target - pos - 31 - 37 - sql.length - 2) + '*/')
    event(ts, 16, bytes(i + 1, 0, 0, 0, 0, 0, 0, 0))
    assert.equal(pos, target)
  }
  // A 1,200 second span gives 10 second buckets. Warehouse ends at 20:33:30.
  query(db === 'warehouse' ? 74009 : 75119, 'SET @done=1')
  return Buffer.concat(parts)
}

const dir = await mkdtemp(join(tmpdir(), 'binsight-spike-'))
const files = join(dir, 'files')
const port = '19125'
const origin = 'http://127.0.0.1:' + port
let server, browser
try {
  await mkdir(files)
  for (const params of [
    ['shop', 684, 10],
    ['billing', 184, 6],
    ['warehouse', 68, 5],
  ]) {
    await writeFile(join(files, params[0] + '.binlog'), binlog(...params))
  }
  server = spawn(
    join(root, 'bin/binsight'),
    ['serve', '--bind', '127.0.0.1', '--port', port, '--data-dir', join(dir, 'data'), files],
    { env: { PATH: process.env.PATH, HOME: dir, BINSIGHT_WATCH: 'false' }, stdio: ['ignore', 'ignore', 'pipe'] },
  )
  let log = ''
  server.stderr.on('data', (chunk) => (log += chunk))
  server.on('error', (e) => (log += e.message))
  const ready =
    origin +
    '/api/dashboard?request=' +
    encodeURIComponent(JSON.stringify({ panels: [{ id: 'a', metric: 'anomalies' }] }))
  for (let i = 0; ; i++) {
    await delay(100)
    if (i === 150 || !server.pid || server.exitCode !== null) throw Error(log)
    if (!log.includes('listening on ' + origin)) continue
    const response = await fetch(ready).catch(() => null)
    if (!response?.ok) continue
    const data = await response.json()
    if (data.sources.length === 3 && data.sources.every((s) => s.state === 'ready') && !data.panels[0].partial) break
  }
  browser = await chromium.launch({ channel: process.env.BINSIGHT_BROWSER || 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, timezoneId: 'UTC' })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + r.url().split('?')[0])
  })
  await page.goto(origin + '/?view=dashboard')
  const plot = page.locator('.dashboard-chart-plot').first()
  await plot.press('Home')
  await plot.press('ArrowRight')
  await plot.press('Enter')
  await page.locator('.db-pin').waitFor()
  const summary = page.locator('.dashboard-chart-summary')
  for (const [label, value] of [
    ['shop.binlog', '684'],
    ['billing.binlog', '184'],
    ['warehouse.binlog', '68'],
    ['Total', '936'],
  ]) {
    const item = summary.first().locator('div').filter({ hasText: label })
    assert.equal(await item.locator('dd').innerText(), value)
  }
  assert.deepEqual(await summary.last().locator('dd').allTextContents(), ['72', '211', '90', '28', '61', '462'])
  const pin = () => page.evaluate(() => history.state.dashboardScope.pin)
  assert.deepEqual(await pin(), { start, end: start + 10 })
  await screen(page, 'spike')
  for (let i = 0; i < 7; i++) await plot.press('ArrowRight')
  assert.match(await plot.getAttribute('aria-valuetext'), /20:33:20 .*3 of 3 sources/)
  await plot.press('ArrowRight')
  assert.match(await plot.getAttribute('aria-valuetext'), /20:33:30 .*KiB\/s 0, .*2 of 3 sources/)
  assert.deepEqual(await pin(), { start, end: start + 10 })

  const shop = await readFile(join(files, 'shop.binlog'))
  const inspect = async (trigger, type) => {
    const pos = parseInt(await trigger.innerText(), 10)
    assert.equal(shop[pos + 4], type)
    await trigger.click()
    const inspector = page.getByRole('complementary', { name: 'Event inspector' })
    await inspector.getByText('Event ' + pos, { exact: true }).waitFor()
    await inspector.getByRole('tab', { name: 'Hex' }).click()
    const bytes = inspector.locator('[data-byte]')
    await bytes.first().waitFor()
    assert.equal(
      (await bytes.allTextContents()).join('').replaceAll(' ', ''),
      shop.subarray(pos, shop.readUInt32LE(pos + 13)).toString('hex'),
    )
    await page.goBack()
    await inspector.waitFor({ state: 'hidden' })
    assert.deepEqual(await pin(), { start, end: start + 10 })
    await page.waitForFunction((el) => document.activeElement === el, await trigger.elementHandle())
  }
  await page.getByRole('button', { name: 'View all 4' }).click()
  const findings = page.getByRole('table', { name: 'Anomalies' }).locator('tbody button')
  assert.equal(await findings.count(), 4)
  await inspect(findings.first(), 2)
  const orders = page.getByRole('button', { name: 'shop.orders' })
  const row = page.getByRole('row').filter({ has: orders })
  assert.deepEqual((await row.locator('td').allTextContents()).slice(-4), ['6,100', '30', '10', '6,140'])
  await orders.click()
  const matching = page.getByRole('dialog').getByRole('table', { name: 'Committed transactions' })
  await matching.waitFor()
  assert.equal(await matching.locator('tbody tr').count(), 10)
  const first = matching.locator('tbody button').first()
  const txn = await first.innerText()
  await first.click()
  const members = page.getByRole('table', { name: 'Transaction events' })
  const write = members.getByRole('row').filter({ hasText: 'WRITE_ROWS_V2' }).first().getByRole('button')
  const offset = await write.innerText()
  await inspect(write, 30)
  await page.keyboard.press('Escape')
  await matching.waitFor()
  await page.keyboard.press('Escape')
  await page
    .getByRole('table', { name: 'Committed transactions' })
    .getByRole('button', { name: txn, exact: true })
    .click()
  assert.equal(await write.innerText(), offset)
  await page.keyboard.press('Escape')
  await members.waitFor({ state: 'hidden' })
  assert.deepEqual(await pin(), { start, end: start + 10 })
  assert.deepEqual(errors, [])
  console.log(
    'Passed three-source pin, 462 events, 936 KiB/s, 6,140 rows, coverage gap, findings, transactions, Hex and Back',
  )
} finally {
  await browser?.close()
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit')
    server.kill()
    await exited
  }
  await rm(dir, { recursive: true, force: true })
}
