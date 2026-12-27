import { describe, expect, it } from 'vitest'
import { parseUrlState, buildUrlState } from './url'

describe('URL state helpers (pure functions)', () => {
  describe('buildUrlState', () => {
    it('serialises file and tab', () => {
      const qs = buildUrlState({ file: 42, tab: 'txns' })
      const p = new URLSearchParams(qs)
      expect(p.get('file')).toBe('42')
      expect(p.get('tab')).toBe('txns')
    })

    it('serialises filter params', () => {
      const qs = buildUrlState({ type: 'QUERY', db: 'mydb', table: 'orders', q: 'hello' })
      const p = new URLSearchParams(qs)
      expect(p.get('type')).toBe('QUERY')
      expect(p.get('db')).toBe('mydb')
      expect(p.get('table')).toBe('orders')
      expect(p.get('q')).toBe('hello')
    })

    it('omits falsy/zero file', () => {
      const qs = buildUrlState({ file: 0 })
      expect(new URLSearchParams(qs).has('file')).toBe(false)
    })

    it('produces empty string when all fields absent', () => {
      expect(buildUrlState({})).toBe('')
    })
  })

  describe('parseUrlState', () => {
    it('round-trips with buildUrlState', () => {
      const state = { file: 7, tab: 'tables', type: 'QUERY', db: 'app', table: 'users', q: 'test' }
      const parsed = parseUrlState(buildUrlState(state))
      expect(parsed).toEqual(state)
    })

    it('returns empty object for empty string', () => {
      expect(parseUrlState('')).toEqual({})
    })

    it('ignores non-positive file values', () => {
      expect(parseUrlState('file=0').file).toBeUndefined()
      expect(parseUrlState('file=-1').file).toBeUndefined()
      expect(parseUrlState('file=abc').file).toBeUndefined()
    })

    it('handles partial state (only file)', () => {
      const parsed = parseUrlState('file=5')
      expect(parsed.file).toBe(5)
      expect(parsed.tab).toBeUndefined()
    })

    it('handles partial state (only filters)', () => {
      const parsed = parseUrlState('db=mydb&table=orders')
      expect(parsed.file).toBeUndefined()
      expect(parsed.db).toBe('mydb')
      expect(parsed.table).toBe('orders')
    })
  })
})

describe('invalid URL identifiers', () => {
  it('rejects numeric prefixes and unsafe integers', () => {
    expect(parseUrlState('file=12bad&event=4x')).toEqual({})
    expect(parseUrlState('file=9007199254740992&event=-1')).toEqual({})
  })
})
