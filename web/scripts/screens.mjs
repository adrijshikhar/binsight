import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir } from 'node:fs/promises'

// Average 4 × 4 CSS pixels to tolerate platform font rasterization. Compare
// tiles separately so a missing menu can't hide in a mostly empty screen.
export async function screen(page, name) {
  await page.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    await Promise.all(
      document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Infinity)
        .map((a) => a.finished.catch(() => {})),
    )
  })
  const shot = await page.screenshot({ animations: 'disabled', scale: 'css' })
  const file = new URL('./visual/' + name + '.png', import.meta.url)
  const ref = await readFile(file)
  const { mean, worst } = await page.evaluate(
    async ([data, ref]) => {
      const paint = async (png) => {
        const img = new Image()
        img.src = 'data:image/png;base64,' + png
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = innerWidth / 4
        canvas.height = innerHeight / 4
        const ctx = canvas.getContext('2d')
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        return { canvas, bytes: ctx.getImageData(0, 0, canvas.width, canvas.height).data }
      }
      const { bytes, canvas } = await paint(data)
      const baseline = (await paint(ref)).bytes
      let sum = 0,
        worst = 0
      for (let y = 0; y < canvas.height; y += 24)
        for (let x = 0; x < canvas.width; x += 24) {
          let delta = 0,
            count = 0
          for (let j = y; j < Math.min(y + 24, canvas.height); j++)
            for (let i = x; i < Math.min(x + 24, canvas.width); i++) {
              const k = 4 * (j * canvas.width + i)
              for (let c = k; c < k + 3; c++) delta += Math.abs(bytes[c] - baseline[c])
              count += 3
            }
          sum += delta
          worst = Math.max(worst, delta / count)
        }
      return { mean: sum / (canvas.width * canvas.height * 3), worst }
    },
    [shot.toString('base64'), ref.toString('base64')],
  )
  // Approved light settings measures 15.88 on macOS and 16.52 on Linux Chrome.
  const tileLimit = name === 'light-settings' ? 17 : 16
  if (mean > 3 || worst > tileLimit) {
    await mkdir('visual-errors', { recursive: true })
    await writeFile('visual-errors/' + name + '.png', shot)
    assert.fail(name + ' screenshot differs, mean ' + mean.toFixed(2) + ', worst tile ' + worst.toFixed(2))
  }
}

export async function layouts(browser, origin, theme, density) {
  for (const scale of [1, 2]) {
    const p = await browser.newPage({ deviceScaleFactor: scale, reducedMotion: 'reduce' })
    await p.addInitScript(
      ([t, d]) => {
        localStorage.setItem('binsight-theme', t)
        localStorage.setItem('binsight-density', d)
      },
      [theme, density],
    )
    p.setDefaultTimeout(8000)
    const button = (name) => p.getByRole('button', { name, exact: true }).first()
    for (const [width, height] of [
      [1024, 560],
      [1024, 768],
      [1280, 768],
      [1440, 900],
      [1440, 960],
    ]) {
      await p.setViewportSize({ width, height })
      await p.goto(origin + '/?view=dashboard')
      await button('Pin interval').waitFor()
      await p.evaluate(() => document.fonts.ready)
      const check = async (editing) => {
        const area = await p.locator('.db-area').boundingBox()
        const panel = await p.locator('.db-grid article').first().boundingBox()
        assert.equal(panel.x - area.x, 16)
        assert.equal(area.x + area.width - panel.x - panel.width, 16)
        assert.ok([72, 264].includes(panel.x), 'panel at ' + panel.x)
        if (!editing)
          for (const name of ['h1', '.db-sources']) assert.equal((await p.locator(name).boundingBox()).x, panel.x)
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
      }
      await check(false)
      if (height === 768 && width === 1280) {
        const mode = p.getByRole('combobox', { name: /Auto-refresh/ })
        const start = await mode.boundingBox()
        for (const value of ['On index update', '10s', '30s', '1m', '2m', 'Paused']) {
          await mode.click()
          await p.getByRole('option', { name: value, exact: true }).click()
          await p.getByRole('combobox', { name: 'Auto-refresh: ' + value, exact: true }).waitFor()
          assert.deepEqual(await mode.boundingBox(), start)
          assert.ok(
            await mode.evaluate((el) => {
              const text = Array.from(el.childNodes).find((n) => n.nodeType === 3 && n.textContent.trim())
              const r = document.createRange()
              r.selectNodeContents(text)
              return (
                el.querySelector('svg:last-child').getBoundingClientRect().left - r.getBoundingClientRect().right >= 6
              )
            }),
            value + ' chevron clearance',
          )
        }
      }
      if (height === 960 || height === 560) {
        await button('Edit dashboard').click()
        await p.getByLabel('Panel title', { exact: true }).waitFor()
        await check(true)
      }
    }
    await p.close()
  }
  console.log('Passed desktop and constrained layouts at 1x and 2x', theme, density)
}
