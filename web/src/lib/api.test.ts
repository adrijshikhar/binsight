import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, eventQueryString, lookupTableMap } from './api'

it('uses one configured API origin for reads, evidence and writes', async () => {
  vi.stubEnv('VITE_API_BASE', 'http://127.0.0.1:8181///')
  const fetcher = vi.fn().mockImplementation(async () => new Response('{}'))
  vi.stubGlobal('fetch', fetcher)
  try {
    await api.files()
    await api.detail(7, 4791)
    await api.rescan()
    expect(fetcher).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:8181/api/files')
    expect(fetcher).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:8181/api/events/7/4791')
    expect(fetcher).toHaveBeenNthCalledWith(3, 'http://127.0.0.1:8181/api/rescan', { method: 'POST' })
  } finally {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  }
})

it('uses only matching preceding table metadata and rejects wrong table IDs', async () => {
  const events = vi.spyOn(api, 'events').mockResolvedValue({
    events: [
      {
        id: 1,
        file_id: 3,
        pos: 4525,
        end_pos: 4791,
        ts: 0,
        size: 266,
        type_code: 19,
        type_name: 'TABLE_MAP',
        server_id: 1,
        flags: 0,
        rows_count: 0,
        summary: '',
        decode_confidence: 'full',
        db_name: 'corpus',
        table_name: 'types_all',
        table_id: 101,
      },
    ],
    next_cursor: 0,
    total: 1,
  })
  const detail = vi.spyOn(api, 'detail').mockResolvedValue({
    decoded: { db: 'corpus', table: 'types_all', table_id: 101, column_names: ['id', 'name'] },
  } as Awaited<ReturnType<typeof api.detail>>)
  expect(await lookupTableMap(3, 'corpus', 'types_all', 2, 4791, 101)).toEqual({ names: ['id', 'name'], pos: 4525 })
  expect(await lookupTableMap(3, 'corpus', 'types_all', 2, 4791, 102)).toBeNull()
  expect(await lookupTableMap(3, 'corpus', 'types_all', 3, 4791, 101)).toEqual({ names: null, pos: 4525 })
  events.mockRestore()
  detail.mockRestore()
})

it('preserves exact event JSON and unsafe integer tokens', async () => {
  const raw =
    '{"header":{"type_name":"XID"},"decoded":{"xid":18446744073709551615,"rows":[{"after":[9007199254740993,"9007199254740993"]}]}}'
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(raw)))
  const detail = await api.detail(1, 100)
  expect(detail.rawJSON).toBe(raw)
  expect(String(detail.decoded?.xid)).toBe('18446744073709551615')
  expect(String(detail.decoded?.rows?.[0].after?.[0])).toBe('9007199254740993')
  expect(detail.decoded?.rows?.[0].after?.[1]).toBe('9007199254740993')
  vi.unstubAllGlobals()
})

it('does not confuse escaped marker strings, decimals or exponent values with integers', async () => {
  const raw = String.raw`{"decoded":{"rows":[{"after":["\u005f_binsight_integer__9007199254740993",1e20,-0.5,9007199254740993]}]}}`
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(raw)))
  const values = (await api.detail(1, 1)).decoded?.rows?.[0].after
  expect(values?.[0]).toBe('__binsight_integer__9007199254740993')
  expect(values?.[1]).toBe(1e20)
  expect(values?.[2]).toBe(-0.5)
  expect(String(values?.[3])).toBe('9007199254740993')
  vi.unstubAllGlobals()
})
import { parseUrlState, buildUrlState } from './url'

describe('eventQueryString', () => {
  it('includes only set params', () => {
    const qs = eventQueryString({ file: 3, table: 'orders', limit: 100 })
    const p = new URLSearchParams(qs)
    expect(p.get('file')).toBe('3')
    expect(p.get('table')).toBe('orders')
    expect(p.get('limit')).toBe('100')
    expect(p.has('db')).toBe(false)
    expect(p.has('cursor')).toBe(false)
  })
  it('always includes file even when 0-ish', () => {
    const qs = eventQueryString({ file: 1 })
    expect(new URLSearchParams(qs).get('file')).toBe('1')
  })
  it('encodes cursor for pagination', () => {
    const qs = eventQueryString({ file: 1, cursor: 12345 })
    expect(new URLSearchParams(qs).get('cursor')).toBe('12345')
  })
  it('preserves from_pos=0 (valid seek to file start)', () => {
    const qs = eventQueryString({ file: 1, from_pos: 0 })
    expect(new URLSearchParams(qs).get('from_pos')).toBe('0')
  })
  it('drops cursor=0 (no pagination needed)', () => {
    const qs = eventQueryString({ file: 1, cursor: 0 })
    expect(new URLSearchParams(qs).has('cursor')).toBe(false)
  })
  it('includes tail when set and omits cursor', () => {
    const qs = eventQueryString({ file: 3, tail: 500 })
    const p = new URLSearchParams(qs)
    expect(p.get('tail')).toBe('500')
    expect(p.has('cursor')).toBe(false)
    expect(p.get('file')).toBe('3')
  })
  it('omits tail when not set', () => {
    const qs = eventQueryString({ file: 3, cursor: 100 })
    expect(new URLSearchParams(qs).has('tail')).toBe(false)
  })
})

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

describe('api.metrics', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('metrics() requests the per-file metrics path', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url)
        return { ok: true, json: async () => ({ events: 0, series: [] }) } as Response
      }),
    )
    await api.metrics(7)
    expect(calls[0]).toBe('/api/files/7/metrics')
  })
})

describe('api.anomalies', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('anomalies() builds the file + severity query', async () => {
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url)
        return { ok: true, json: async () => [] } as Response
      }),
    )
    await api.anomalies(5, 'high')
    expect(calls[0]).toBe('/api/anomalies?file=5&severity=high')
    await api.anomalies(5)
    expect(calls[1]).toBe('/api/anomalies?file=5')
    await api.findings(5)
    expect(calls[2]).toBe('/api/anomalies?file=5&include_status=1')
  })
})
