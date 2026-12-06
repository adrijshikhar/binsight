import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright'

// Canvas performs CSS color conversion and alpha compositing against actual ancestor fills.
async function renderedContrast(locator, pseudo = null, cue = false) {
  return locator.evaluate((element, { pseudo, cue }) => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    const paint = (color) => { ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1) }
    const pixel = () => [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
    const layers = []
    for (let node = element; node; node = node.parentElement) layers.unshift(getComputedStyle(node).backgroundColor)
    paint('white')
    const elementBackground = layers.pop()
    for (const layer of layers) paint(layer)
    if (element.hasAttribute('data-active') && element.closest('[data-slot="tabs-list"]')) {
      const indicator = element.closest('[data-slot="tabs-list"]').querySelector('[data-slot="tab-indicator"]')
      if (indicator) paint(getComputedStyle(indicator).backgroundColor)
    }
    if (cue !== 'fill') paint(elementBackground)
    const background = pixel()
    const style = getComputedStyle(element, pseudo)
    const candidates = cue === 'fill' ? [style.backgroundColor] : cue === 'border' ? [style.borderTopColor] : cue === 'outline'
      ? (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2 ? [style.outlineColor] : [])
      : cue ? (style.boxShadow.match(/(?:rgba?|color)\([^)]*\)/g) || []) : [style.color]
    const luminance = (rgb) => rgb.map((value) => {
      const x = value / 255
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0)
    const base = luminance(background)
    return Math.max(0, ...candidates.map((color) => {
      ctx.clearRect(0, 0, 1, 1)
      paint(`rgb(${background.join(' ')})`)
      paint(color)
      const foreground = luminance(pixel())
      return (Math.max(base, foreground) + 0.05) / (Math.min(base, foreground) + 0.05)
    }))
  }, { pseudo, cue })
}

const url = process.env.BINSIGHT_URL || 'http://localhost:5174'
const engine = process.env.BROWSER === 'webkit' ? webkit : chromium
const browser = await engine.launch(engine === chromium ? { channel: 'chrome' } : {})
const out = '/tmp/binsight-stock-verification'
await mkdir(out, { recursive: true })
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.route('**/api/settings', (route) => {
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(route.request().method())) {
      return route.abort()
    }
    return route.continue()
  })
  // Hold the application module so these assertions observe the styled document before React runs.
  for (const test of [
    { name: 'default', os: 'light', expected: 'dark' },
    { name: 'explicit dark', current: 'dark', os: 'light', expected: 'dark' },
    { name: 'explicit light', current: 'light', os: 'dark', expected: 'light' },
    { name: 'auto light', current: 'auto', os: 'light', expected: 'light' },
    { name: 'auto dark', current: 'auto', os: 'dark', expected: 'dark' },
    { name: 'legacy', legacy: 'light', os: 'dark', expected: 'light' },
    { name: 'current wins', current: 'dark', legacy: 'light', os: 'light', expected: 'dark' },
    { name: 'invalid current', current: 'invalid', legacy: 'light', os: 'light', expected: 'dark' },
    { name: 'blocked storage', blocked: true, os: 'light', expected: 'dark' },
    { name: 'blocked storage writes', blockedWrites: true, os: 'light', expected: 'dark' },
  ]) {
    const firstPaint = await context.newPage()
    await firstPaint.emulateMedia({ colorScheme: test.os })
    const mountErrors = []
    firstPaint.on('console', (message) => { if (message.type() === 'error') mountErrors.push(message.text()) })
    firstPaint.on('pageerror', (error) => mountErrors.push(error.stack || error.message))
    await firstPaint.addInitScript(({ current, legacy, blocked, blockedWrites }) => {
      localStorage.clear()
      if (current) localStorage.setItem('binsight-theme', current)
      if (legacy) localStorage.setItem('mantine-color-scheme-value', legacy)
      if (blocked) Object.defineProperty(window, 'localStorage', { get() { throw new Error('blocked') } })
      if (blockedWrites) Storage.prototype.setItem = () => { throw new Error('blocked write') }
    }, test)
    let release
    const held = new Promise((resolve) => { release = resolve })
    let moduleRequested
    const requested = new Promise((resolve) => { moduleRequested = resolve })
    await firstPaint.route('**/*', async (route) => {
      if (route.request().resourceType() === 'script') {
        moduleRequested()
        await held
      }
      await route.continue()
    })
    try {
      await firstPaint.goto(url, { waitUntil: 'commit' })
      await Promise.race([requested, new Promise((_, reject) => setTimeout(() => reject(new Error('application module was not requested')), 10000))])
      await firstPaint.waitForFunction(() => [...document.styleSheets].some((sheet) => sheet.href))
      const before = await firstPaint.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        dark: document.documentElement.classList.contains('dark'),
        scheme: getComputedStyle(document.documentElement).colorScheme,
        canvas: getComputedStyle(document.body).backgroundColor,
        themeColor: document.querySelector('meta[name="theme-color"]')?.content,
        mounted: document.querySelector('#root')?.childElementCount,
      }))
      assert.equal(before.mounted, 0, `${test.name}: module must remain held`)
      assert.equal(before.theme, test.expected, `${test.name}: root theme before mount`)
      assert.equal(before.dark, test.expected === 'dark', `${test.name}: dark class before mount`)
      assert.equal(before.scheme, test.expected, `${test.name}: color-scheme before mount`)
      assert.equal(before.canvas, test.expected === 'dark' ? 'rgb(20, 21, 22)' : 'rgb(255, 255, 255)', `${test.name}: canvas before mount`)
      assert.equal(before.themeColor?.toLowerCase(), test.expected === 'dark' ? '#141516' : '#ffffff', `${test.name}: browser theme color before mount`)
      release()
      await firstPaint.getByRole('button', { name: 'Settings', exact: true }).waitFor({ timeout: 5000 }).catch(async () => { throw new Error(`${test.name}: application did not mount Settings; body: ${await firstPaint.locator('body').innerText()}; errors: ${mountErrors.join(' | ')}`) })
      if (test.blocked || test.blockedWrites) {
        await firstPaint.getByRole('button', { name: 'Settings', exact: true }).click()
        const dialog = firstPaint.getByRole('dialog')
        await dialog.getByRole('tab', { name: 'Display', exact: true }).click()
        await dialog.getByRole('radio', { name: 'Light', exact: true }).click()
        await firstPaint.waitForFunction(() => document.documentElement.dataset.theme === 'light')
      }
      assert.deepEqual(mountErrors, [], `${test.name}: no mount or theme-change errors`)
      if (test.current === 'auto') {
        const next = test.os === 'dark' ? 'light' : 'dark'
        await firstPaint.emulateMedia({ colorScheme: next })
        await firstPaint.waitForFunction((scheme) => document.documentElement.dataset.theme === scheme, next)
      }
    } finally {
      release()
      await firstPaint.close()
    }
  }
  const response = await context.request.get(`${url}/api/files`)
  assert.ok(response.ok(), 'files API must succeed')
  const files = await response.json()
  assert.ok(files.length, 'real sample files required')
  // A shared filtered event URL must mount without pushing and survive two Back actions.
  const eventResponse = await context.request.get(`${url}/api/events?file=${files[0].id}&type=QUERY&limit=1`)
  assert.ok(eventResponse.ok(), 'events API must succeed')
  const event = (await eventResponse.json()).events[0]
  assert.ok(event, 'sample must contain a query event')
  const query = event.summary.split(/\s+/)[0]
  const direct = new URL(url)
  direct.search = new URLSearchParams({ file: String(files[0].id), tab: 'events', type: 'QUERY', q: query, event: String(event.pos), source: 'shared' }).toString()
  const historyPage = await context.newPage()
  const historyErrors = []
  historyPage.on('pageerror', (error) => historyErrors.push(error.message))
  await historyPage.goto(direct.toString(), { waitUntil: 'domcontentloaded' })
  const initialHistoryLength = await historyPage.evaluate(() => history.length)
  await historyPage.getByRole('complementary', { name: 'Event inspector' }).waitFor()
  assert.equal(await historyPage.getByRole('textbox', { name: 'Search event summary' }).inputValue(), query)
  await historyPage.getByRole('button', { name: 'Remove QUERY filter' }).waitFor()
  assert.equal(await historyPage.evaluate(() => history.length), initialHistoryLength, 'direct entry does not push history')
  assert.equal(new URL(historyPage.url()).searchParams.get('source'), 'shared')
  await historyPage.getByRole('tab', { name: 'Overview', exact: true }).click()
  await historyPage.getByRole('button', { name: 'Settings', exact: true }).click()
  await historyPage.getByRole('dialog').waitFor()
  assert.equal(await historyPage.evaluate(() => history.length), initialHistoryLength + 2, 'each discrete navigation pushes once')
  await historyPage.goBack()
  await historyPage.getByRole('dialog').waitFor({ state: 'hidden' })
  assert.equal(await historyPage.getByRole('tab', { name: 'Overview', exact: true }).getAttribute('aria-selected'), 'true')
  await historyPage.goBack()
  await historyPage.getByRole('complementary', { name: 'Event inspector' }).waitFor()
  assert.equal(await historyPage.getByRole('textbox', { name: 'Search event summary' }).inputValue(), query)
  assert.equal(new URL(historyPage.url()).searchParams.get('event'), String(event.pos))
  assert.equal(new URL(historyPage.url()).searchParams.get('source'), 'shared')
  assert.equal(await historyPage.evaluate(() => history.length), initialHistoryLength + 2, 'Back restores without pushing')
  assert.deepEqual(historyErrors, [], 'direct entry and Back have no runtime errors')
  await historyPage.close()
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${url}/?file=${files[0].id}&tab=events`, { waitUntil: 'domcontentloaded' })
  await page.locator('tr[data-index]').first().waitFor()
  await page.getByRole('heading', { level: 1, name: 'Events' }).waitFor()
  assert.equal(await page.locator('table[aria-rowcount="-1"]').count(), 1, 'virtual event table reports unknown total rows')
  assert.equal(await page.locator('thead tr').first().getAttribute('aria-rowindex'), '1', 'event header is row 1')
  assert.equal(await page.locator('tr[data-index]').first().getAttribute('aria-rowindex'), '2', 'first event or group is row 2')
  await page.keyboard.press('Tab')
  const skip = page.getByRole('link', { name: 'Skip to main content' })
  assert.equal(await skip.evaluate((element) => document.activeElement === element && element.getBoundingClientRect().bottom > 0), true, 'first Tab reveals the skip link')
  const beforeSkip = await page.evaluate(() => [location.href, history.length])
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => [location.href, history.length]), beforeSkip, 'skip activation leaves navigation history unchanged')
  assert.equal(await page.locator('main#main-content').evaluate((element) => document.activeElement === element), true, 'skip link focuses main content')
  for (const theme of ['dark', 'light']) {
    await page.evaluate((theme) => localStorage.setItem('binsight-theme', theme), theme)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.locator('tr[data-index]').first().waitFor()
    let backgrounds = []
    for (const osTheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: osTheme })
      backgrounds.push(
        await page
          .locator('[data-slot="combobox-chips"]')
          .first()
          .evaluate((e) => getComputedStyle(e).backgroundColor),
      )
    }
    assert.equal(backgrounds[0], backgrounds[1], `${theme} must not follow OS when explicitly selected`)
    const foundation = await page.evaluate(() => {
      const css = (q) => getComputedStyle(document.querySelector(q))
      const row = document.querySelector('tr[data-index]')
      return {
        font: css('body').fontFamily,
        collapse: css('table').borderCollapse,
        rowHeight: row.getBoundingClientRect().height,
        cellPadding: parseFloat(css('tr[data-index] td').paddingTop),
        buttonPadding: parseFloat(css('[aria-label="Go to position"]').paddingLeft),
        badgePadding: parseFloat(css('[data-kind]').paddingLeft),
      }
    })
    assert.doesNotMatch(foundation.font, /Times/)
    const brand = await page.locator('.app-brand').evaluate((element) => {
      const icon = element.querySelector('.app-brand-icon').getBoundingClientRect()
      const mark = element.querySelector('.app-brand-mark').getBoundingClientRect()
      const css = getComputedStyle(element)
      return { icon: [icon.width, icon.height], mark: [mark.width, mark.height], size: css.fontSize, weight: css.fontWeight, family: css.fontFamily }
    })
    assert.deepEqual(brand.icon, [28, 28], 'original brand tile dimensions')
    assert.deepEqual(brand.mark, [14, 14], 'original mark dimensions')
    assert.equal(brand.size, '18px')
    assert.equal(brand.weight, '700')
    assert.match(brand.family, /monospace/)

    for (const collapsed of [false, true]) {
      const toggle = page.getByRole('button', { name: collapsed ? 'Collapse sidebar' : 'Expand sidebar' })
      if (await toggle.count()) await toggle.click()
      const selectedFile = page.locator('.sidebar-file[aria-pressed="true"]')
      await selectedFile.waitFor()
      await selectedFile.evaluate((element) => element.blur())
      const selectedCue = await renderedContrast(selectedFile, null, true)
      assert.ok(selectedCue >= 3, `${theme} ${collapsed ? 'collapsed' : 'expanded'} selected file cue: ${selectedCue}`)
      await page.keyboard.press('Tab')
      await selectedFile.focus()
      assert.equal(await selectedFile.evaluate((element) => element.matches(':focus-visible')), true)
      const focus = await renderedContrast(selectedFile, null, 'outline')
      assert.ok(focus >= 3, `${theme} selected file focus outline: ${focus}`)
    }
    await page.getByRole('button', { name: 'Expand sidebar' }).click()
    const palette = await page.evaluate(() => {
      const css = getComputedStyle(document.documentElement)
      return Object.fromEntries(['background', 'primary', 'data-insert', 'data-query', 'success', 'surface-2'].map(
        (name) => {
          const value = css.getPropertyValue(`--${name}`).trim()
          return [name, /^#[\da-f]{3}$/i.test(value) ? '#' + [...value.slice(1)].map((c) => c + c).join('') : value]
        },
      ))
    })
    assert.equal(palette.background, theme === 'dark' ? '#141516' : '#ffffff')
    assert.equal(palette.primary, theme === 'dark' ? '#0075de' : '#0062bd')
    assert.equal(palette['data-insert'], theme === 'dark' ? '#34d399' : '#047857')
    assert.equal(palette['data-query'], theme === 'dark' ? '#c4b5fd' : '#6d28d9')
    assert.equal(palette.success, palette['surface-2'], 'operational success must remain neutral')
    assert.equal(foundation.collapse, 'collapse')
    assert.equal(foundation.cellPadding, 6, 'compact event rows must use scoped vertical padding')
    assert.equal(foundation.rowHeight, 32, 'event and group rows must remain 32px')
    assert.ok(foundation.buttonPadding > 0, 'stock button padding must survive the cascade')
    assert.ok(foundation.badgePadding > 0, 'stock badge padding must survive the cascade')
    for (const label of ['Search event summary', 'Jump to byte position', 'Go to position']) {
      const control = page.getByLabel(label, { exact: true })
      const bounds = await (label === 'Go to position' ? control : control.locator('..')).boundingBox()
      assert.equal(bounds?.height, 32, `${label} must retain stock 32px height`)
    }
    const placeholder = await renderedContrast(page.getByLabel('Search event summary', { exact: true }), '::placeholder')
    assert.ok(placeholder >= 4.5, `${theme} placeholder contrast: ${placeholder}`)
    for (const mode of ['Flat', 'Grouped']) {
      const active = page.getByRole('radio', { name: mode, exact: true })
      await active.click()
      await page.locator('tr[data-index]').first().waitFor()
      assert.equal(await page.locator('tr[data-index]').first().evaluate((row) => row.getBoundingClientRect().height), 32, `${mode} rows must remain 32px`)
      assert.equal(await active.getAttribute('aria-checked'), 'true')
      await active.evaluate((element) => element.blur())
      await page.mouse.move(0, 0)
      const cue = await renderedContrast(active, null, true)
      assert.ok(cue >= 3, `${theme} ${mode} selected boundary contrast: ${cue}`)
      console.log(`${theme} ${mode} selected boundary contrast: ${cue.toFixed(2)}:1`)
      for (const name of ['Flat', 'Grouped']) {
        const segment = page.getByRole('radio', { name, exact: true })
        for (const state of ['normal', 'hover', 'focus']) {
          await segment.evaluate((element) => element.blur())
          await page.mouse.move(0, 0)
          if (state === 'hover') await segment.hover()
          if (state === 'focus') { await page.keyboard.press('Tab'); await segment.focus() }
          const ratio = await renderedContrast(segment)
          assert.ok(ratio >= 4.5, `${theme} ${mode} selected, ${name} ${state} text contrast: ${ratio}`)
        }
      }
    }
    await page.getByRole('radio', { name: 'Flat', exact: true }).click()
    await page.locator('tr[data-index]').first().click()
    const inspector = page.getByRole('complementary', { name: 'Event inspector' })
    await inspector.waitFor()
    const selectedRow = page.locator('tr[data-index][data-state="selected"]')
    const selectedCell = selectedRow.locator('[data-slot="table-cell"]').first()
    await inspector.getByRole('button', { name: 'Close drawer', exact: true }).focus()
    const rowShadow = await selectedCell.evaluate((element) => getComputedStyle(element).boxShadow)
    assert.match(rowShadow, /2px 0px 0px/, `${theme} selected event rail must be 2px`)
    const rowCue = await renderedContrast(selectedCell, null, true)
    assert.ok(rowCue >= 3, `${theme} unfocused selected event cue: ${rowCue}`)
    assert.equal(await selectedRow.evaluate((element) => element.getBoundingClientRect().height), 32, 'selected event row retains 32px height')
    await page.keyboard.press('Tab')
    await selectedRow.focus()
    assert.equal(await selectedRow.evaluate((element) => element.matches(':focus-visible')), true)
    assert.ok(await renderedContrast(selectedRow, null, 'outline') >= 3, `${theme} selected event focus outline`)
    await inspector.getByRole('button', { name: 'Close drawer', exact: true }).click()
    await inspector.waitFor({ state: 'hidden' })
    const action = page.getByRole('button', { name: 'Settings', exact: true })
    for (const motion of ['no-preference', 'reduce']) {
      await page.emulateMedia({ reducedMotion: motion })
      await action.hover()
      await page.mouse.down()
      await action.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
      const transform = await action.evaluate((element) => getComputedStyle(element).scale)
      assert.equal(transform === 'none', motion === 'reduce', `${theme} ${motion} command press scale: ${transform}`)
      await page.mouse.move(0, 0)
      await page.mouse.up()
    }
    await page.emulateMedia({ reducedMotion: 'reduce' })
    await page.keyboard.press('Tab')
    await page.getByRole('radio', { name: 'Flat', exact: true }).focus()
    assert.equal(await page.getByRole('radio', { name: 'Flat', exact: true }).evaluate((e) => e.matches(':focus-visible')), true, 'keyboard focus remains visible with reduced motion')
    const focused = page.getByRole('radio', { name: 'Flat', exact: true })
    await focused.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
    const focusCue = await renderedContrast(focused, null, 'outline')
    assert.ok(focusCue >= 3, `${theme} focus cue contrast: ${focusCue}`)
    const live = page.getByRole('switch', { name: 'Follow new events as they are indexed' })
    await live.click()
    assert.equal(await live.getAttribute('aria-checked'), 'true')
    const duration = await live.evaluate((element) => getComputedStyle(element.querySelector('[data-slot="switch-thumb"]') || element).transitionDuration)
    assert.ok(duration.split(',').every((value) => parseFloat(value) === 0), `${theme} reduced motion switch transition: ${duration}`)
    await live.click()
    assert.equal(await live.getAttribute('aria-checked'), 'false')
    await page.emulateMedia({ reducedMotion: 'no-preference' })
    const jump = page.getByLabel('Jump to byte position', { exact: true })
    await jump.fill('invalid')
    await jump.press('Enter')
    assert.equal(await jump.getAttribute('aria-invalid'), 'true')
    await jump.evaluate((element) => element.blur())
    const invalidControl = jump.locator('..')
    const invalidCue = await renderedContrast(invalidControl, null, 'border')
    assert.ok(invalidCue >= 3, `${theme} invalid jump boundary: ${invalidCue}`)
    await page.keyboard.press('Tab')
    await jump.focus()
    const invalidFocus = await renderedContrast(invalidControl, null, 'outline')
    assert.ok(invalidFocus >= 3, `${theme} invalid jump focus outline: ${invalidFocus}`)
    await jump.fill('')
    const typeFilter = page.getByRole('combobox', { name: 'Type', exact: true })
    await typeFilter.fill('QUERY')
    await page.keyboard.press('ArrowDown')
    const highlighted = page.getByRole('option', { name: 'QUERY', exact: true })
    await highlighted.waitFor()
    assert.equal(await highlighted.getAttribute('data-highlighted'), '')
    const highlightCue = await renderedContrast(highlighted, null, true)
    assert.ok(highlightCue >= 3, `${theme} portaled highlighted option boundary: ${highlightCue}`)
    await page.keyboard.press('Escape')
    await typeFilter.fill('')
    for (const width of [1440, 1024]) {
      await page.setViewportSize({ width, height: 900 })
      for (const label of ['Search event summary', 'Jump to byte position', 'Go to position']) {
        const control = page.getByLabel(label, { exact: true })
        const bounds = await control.boundingBox()
        assert.ok(
          bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1,
          `${label} must fit at ${width}px: ${JSON.stringify(bounds)}`,
        )
      }
      await page.screenshot({ path: `${out}/${engine.name()}-${theme}-${width}.png` })
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    for (const name of ['Overview', 'Transactions', 'Tables', 'Anomalies', 'Schema/DDL']) {
      await page.getByRole('tab', { name, exact: true }).click()
      await page.getByRole('tabpanel').waitFor()
      const heading = name === 'Overview' ? files[0].path.split('/').pop() : name === 'Schema/DDL' ? 'Schema' : name
      await page.getByRole('heading', { level: 1, name: heading, exact: true }).waitFor()
      if (name === 'Overview') {
        const legend = page.getByRole('button', { name: 'XID series', exact: true })
        await legend.waitFor()
        await legend.focus()
        await page.keyboard.press('Space')
        assert.equal(await legend.getAttribute('aria-pressed'), 'false', 'legend toggles series off')
        const legendText = legend.locator('[data-slot="badge"]')
        assert.ok(await renderedContrast(legendText) >= 4.5, `${theme} inactive legend contrast`)
        assert.match(await legendText.evaluate((element) => getComputedStyle(element).textDecorationLine), /line-through/)
        await legend.click()
        assert.equal(await legend.getAttribute('aria-pressed'), 'true', 'legend toggles series back on')
        const compact = page.locator('[data-slot="card"][data-density="compact"]').first()
        await compact.waitFor()
        const padding = await compact.locator('[data-slot="card-header"]').first().evaluate((element) => getComputedStyle(element).paddingLeft)
        assert.equal(padding, '16px', 'compact summary card header padding')
        for (const [selector, size, line] of [['.view-heading', '20px', '26px'], ['.section-heading', '16px', '22px'], ['.metric-value', '24px', '30px'], ['.app-prose', '13px', '20px']]) {
          const role = page.locator(selector).first()
          await role.waitFor()
          const computed = await role.evaluate((e) => {
            const css = getComputedStyle(e)
            return [css.fontSize, css.lineHeight, css.letterSpacing === 'normal' ? '0px' : css.letterSpacing]
          })
          assert.deepEqual(computed, [size, line, '0px'], `${selector} must use its approved type role`)
        }
      }
      await page.screenshot({
        path: `${out}/${engine.name()}-${theme}-${name.replace('/', '-')}.png`,
        animations: 'disabled',
      })
    }
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('tab', { name: 'Display', exact: true }).click()
    const settingsTab = dialog.locator('.settings-nav [role="tab"][aria-selected="true"]')
    await settingsTab.waitFor()
    await settingsTab.evaluate((element) => Promise.all(element.getAnimations().map((animation) => animation.finished)))
    await settingsTab.evaluate((element) => element.blur())
    const settingsCue = await renderedContrast(settingsTab, null, true)
    assert.ok(settingsCue >= 3, `${theme} selected settings section cue: ${settingsCue}`)
    await page.keyboard.press('Tab')
    await settingsTab.focus()
    const settingsFocus = await renderedContrast(settingsTab, null, 'outline')
    assert.ok(settingsFocus >= 3, `${theme} settings focus outline: ${settingsFocus}`)
    const prose = dialog.locator('.settings-panel:visible p').first()
    assert.ok(await prose.evaluate((element) => { const probe = document.createElement('span'); probe.style.cssText = 'position:absolute;width:55ch;font:inherit'; element.append(probe); const limit = probe.getBoundingClientRect().width; probe.remove(); return parseFloat(getComputedStyle(element).maxWidth) <= limit + 1 }), 'settings prose has a readable measure')
    const selectedTheme = dialog.getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true })
    assert.equal(await selectedTheme.getAttribute('aria-checked'), 'true', 'current theme is selected')
    const indicator = selectedTheme.locator('[data-slot="radio-indicator"]')
    assert.ok(await indicator.isVisible(), 'selected theme indicator is visible')
    assert.ok(await renderedContrast(selectedTheme.locator('..')) >= 4.5, `${theme} selected theme label contrast`)
    assert.ok(await renderedContrast(indicator, null, 'fill') >= 3, `${theme} selected theme indicator contrast`)
    const portalBefore = await dialog.evaluate((element) => getComputedStyle(element).backgroundColor)
    const otherTheme = theme === 'dark' ? 'light' : 'dark'
    await dialog.getByRole('radio', { name: otherTheme === 'dark' ? 'Dark' : 'Light', exact: true }).click()
    await page.waitForFunction((scheme) => document.documentElement.dataset.theme === scheme, otherTheme)
    const portalAfter = await dialog.evaluate((element) => getComputedStyle(element).backgroundColor)
    assert.notEqual(portalAfter, portalBefore, 'portaled dialog follows a live theme switch')
    assert.ok(await renderedContrast(dialog) >= 4.5, `${otherTheme} portaled dialog text contrast`)
    await dialog.getByRole('radio', { name: theme === 'dark' ? 'Dark' : 'Light', exact: true }).click()
    await page.waitForFunction((scheme) => document.documentElement.dataset.theme === scheme, theme)
    assert.equal(await dialog.evaluate((element) => getComputedStyle(element).backgroundColor), portalBefore, 'portaled dialog returns to its original scheme')
    const number = dialog.getByRole('textbox', { name: 'page size', exact: true })
    await number.waitFor()
    assert.ok(Number(await number.inputValue()) > 0)
    await page.screenshot({ path: `${out}/${engine.name()}-${theme}-settings.png`, animations: 'disabled' })
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await page.getByRole('button', { name: 'Architecture', exact: true }).click()
    const architecture = page.getByRole('dialog', { name: 'Architecture' })
    const layerLabel = architecture.locator('.architecture-layer-label').first()
    assert.deepEqual(await layerLabel.evaluate((element) => { const css = getComputedStyle(element); return [css.fontSize, css.lineHeight, css.letterSpacing === 'normal' ? '0px' : css.letterSpacing] }), ['13px', '20px', '0px'], 'architecture labels use application prose sizing')
    const architectureLink = architecture.getByRole('link', { name: 'Core', exact: true })
    await page.keyboard.press('Tab')
    await architectureLink.focus()
    assert.ok(await renderedContrast(architectureLink, null, 'outline') >= 3, `${theme} architecture link focus cue`)
    await page.getByRole('button', { name: 'Close architecture', exact: true }).click()
    await architecture.waitFor({ state: 'hidden' })
    await page.getByRole('tab', { name: 'Events', exact: true }).click()
    await page.locator('tr[data-index]').first().waitFor()
  }
  const type = page.getByRole('combobox', { name: 'Type', exact: true })
  await type.fill('QUERY')
  await page.getByRole('option', { name: 'QUERY', exact: true }).click()
  await page.getByRole('tab', { name: 'Events', exact: true }).click()
  await page.waitForURL((u) => u.searchParams.get('type') === 'QUERY')
  assert.ok(new URL(page.url()).searchParams.get('type')?.includes('QUERY'))
  await page.getByRole('button', { name: 'Remove QUERY filter', exact: true }).click()
  assert.equal(new URL(page.url()).searchParams.has('type'), false)
  await page.locator('tr[data-index]').first().click()
  await page.getByRole('complementary', { name: 'Event inspector' }).waitFor()
  await page.screenshot({ path: `${out}/${engine.name()}-inspector.png`, animations: 'disabled' })
  await page.getByRole('button', { name: 'Close drawer', exact: true }).click()
  await page.getByRole('complementary', { name: 'Event inspector' }).waitFor({ state: 'hidden' })
  assert.deepEqual(errors, [], 'no application runtime errors')
  console.log(
    `PASS ${engine.name()}: stock foundation, both themes/OS preferences, desktop widths, filter removal and inspector. Screenshots: ${out}`,
  )
} finally {
  await browser.close()
}
