import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

const args = process.argv.slice(2)
if (args.some((arg) => arg !== '--upstream' && arg !== '--stock-palette')) {
  console.error('Usage: bun scripts/verify-coss-source.mjs [--upstream] [--stock-palette]')
  process.exit(2)
}

const root = new URL('../../', import.meta.url)
const lock = JSON.parse(await readFile(new URL('web/coss-stock-lock.json', root), 'utf8'))
const files = Object.entries(lock.files)
const themes = ['light', 'dark']

function sha256(content) {
  return createHash('sha256').update(content).digest('hex')
}

async function check(label, verify) {
  try {
    await verify()
    return null
  } catch (error) {
    return `${label}: ${error.message}`
  }
}

function report(description, results) {
  const failures = results.filter(Boolean)
  if (failures.length === 0) {
    console.log(`PASS ${description}`)
    return
  }
  console.error(`FAIL ${description}`)
  for (const failure of failures) console.error(`  ${failure}`)
  process.exitCode = 1
}

function requireHash(content, expected) {
  const actual = sha256(content)
  if (actual !== expected) throw new Error(`SHA-256 mismatch (expected ${expected}, got ${actual})`)
}

async function fetchRegistry(name) {
  const response = await fetch(lock.source.replace('{name}', name), { signal: AbortSignal.timeout(10000) })
  if (!response.ok) throw new Error(`registry HTTP ${response.status}`)
  return response.json()
}

report(
  `Local checkpoint: ${files.length} source files checked byte-for-byte by SHA-256`,
  await Promise.all(
    files.map(([path, hash]) => check(path, async () => requireHash(await readFile(new URL(path, root)), hash))),
  ),
)

if (args.includes('--upstream')) {
  const sources = files.map(([path, hash]) =>
    check(path, async () => {
      const fileName = path.split('/').pop()
      const registry = await fetchRegistry(fileName.replace(/\.tsx?$/, ''))
      const file = registry.files?.find((file) => file.path?.endsWith(`/${fileName}`))
      if (typeof file?.content !== 'string') throw new Error('registry source missing')
      const source = file.content
        .replaceAll('@/registry/default/lib/', '@/lib/')
        .replaceAll('@/registry/default/ui/', '@/components/ui/')
      requireHash(source, hash)
    }),
  )
  const palette = check('colors-neutral', async () => {
    const { cssVars } = await fetchRegistry('colors-neutral')
    if (!isDeepStrictEqual(cssVars, lock.colors)) throw new Error('registry palette differs from the checkpoint')
  })
  report(
    `Live upstream: ${files.length} registry sources (local import aliases applied) and the neutral palette compared with the checkpoint`,
    await Promise.all([...sources, palette]),
  )
}

if (args.includes('--stock-palette')) {
  const paletteCheck = await check('web/src/styles/ui.css', async () => {
    const { default: postcss } = await import('postcss')
    const css = postcss.parse(await readFile(new URL('web/src/styles/ui.css', root), 'utf8'))
    const drift = themes.filter((theme) => {
      const actual = {}
      css.walkRules(`:root[data-theme='${theme}']`, (rule) => {
        rule.walkDecls((declaration) => {
          if (declaration.prop.startsWith('--')) actual[declaration.prop.slice(2)] = declaration.value
        })
      })
      return !isDeepStrictEqual(actual, lock.colors[theme])
    })
    if (drift.length) throw new Error(`${drift.join(' and ')} CSS palettes differ from the checkpoint`)
  })
  report('Stock palette: application light and dark CSS compared with the saved neutral palette', [paletteCheck])
}
