import { expect, it } from 'vitest'
import { formatRawJSON } from './formatRawJSON'

it('formats without changing integer tokens or string escapes', () => {
  const raw = String.raw`{"n":18446744073709551615,"s":"a, \"b\""}`
  const formatted = formatRawJSON(raw)
  expect(formatted).toContain('18446744073709551615')
  expect(formatted).toContain(String.raw`"a, \"b\""`)
  expect(formatted).toContain('\n')
})
