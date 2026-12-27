import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, apiUrl, eventQueryString } from './api'
import realDetail from './detail-1547.fixture.json?raw'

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
  })
})

describe('API transport', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('keeps same-origin URLs and joins a configured base with query strings', () => {
    vi.stubEnv('VITE_API_BASE', '')
    expect(apiUrl('/api/events?file=3')).toBe('/api/events?file=3')
    vi.stubEnv('VITE_API_BASE', 'https://example.test/root/')
    expect(apiUrl('/api/events?file=3')).toBe('https://example.test/root/api/events?file=3')
  })

  it('uses the base for reads and all mutations while preserving their requests', async () => {
    vi.stubEnv('VITE_API_BASE', 'https://example.test/')
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    vi.stubGlobal('fetch', fetchMock)
    const settings = { port: 8080 } as Parameters<typeof api.saveSettings>[0]
    await api.events({ file: 7, q: 'a b' })
    await api.detect(7)
    await api.saveSettings(settings)
    await api.rescan()
    await api.reindex(7)
    await api.restartStreamFromCurrent()
    expect(fetchMock.mock.calls).toEqual([
      ['https://example.test/api/events?file=7&q=a+b'],
      ['https://example.test/api/files/7/detect', { method: 'POST' }],
      [
        'https://example.test/api/settings',
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(settings) },
      ],
      ['https://example.test/api/rescan', { method: 'POST' }],
      ['https://example.test/api/files/7/reindex', { method: 'POST' }],
      ['https://example.test/api/stream/restart-from-current', { method: 'POST' }],
    ])
  })
})

describe('exact event detail', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('retains the sample at position 1547', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(realDetail)))
    const detail = await api.detail(3, 1547)
    expect(detail.rawJSON).toBe(realDetail)
    expect(String(detail.decoded?.rows?.[0].after?.[2])).toBe('9223372036854775807')
    expect(String(detail.decoded?.rows?.[0].after?.[3])).toBe('18446744073709551615')
  })
  it('keeps escaped strings and JSON number grammar distinct from integer tokens', async () => {
    const raw = String.raw`{"header":{"type_name":"XID"},"decoded":{"rows":[{"after":["\u005f_binsight_integer__9007199254740993", "escaped \"9007199254740993\"", 1e20, -0.5, 9007199254740993]}]}}`
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(raw)))
    const detail = await api.detail(1, 1)
    const values = detail.decoded?.rows?.[0].after
    expect(values?.[0]).toBe('__binsight_integer__9007199254740993')
    expect(values?.[1]).toBe('escaped "9007199254740993"')
    expect(values?.[2]).toBe(1e20)
    expect(values?.[3]).toBe(-0.5)
    expect(String(values?.[4])).toBe('9007199254740993')
  })
  it('preserves integer tokens and keeps strings distinct', async () => {
    const raw =
      '{"header":{"type_name":"XID"},"decoded":{"xid":18446744073709551615,"rows":[{"before":[9007199254740992,"9007199254740992",null],"after":[9007199254740993,"9007199254740992",null]}]},"native":{"signed":-9223372036854775808}}'
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(raw)))
    const detail = await api.detail(1, 1547)
    expect(detail.rawJSON).toBe(raw)
    expect(String(detail.decoded?.xid)).toBe('18446744073709551615')
    expect(String(detail.decoded?.rows?.[0].before?.[0])).toBe('9007199254740992')
    expect(String(detail.decoded?.rows?.[0].after?.[0])).toBe('9007199254740993')
    expect(detail.decoded?.rows?.[0].before?.[1]).toBe('9007199254740992')
    expect(detail.decoded?.rows?.[0].before?.[2]).toBeNull()
    expect(String((detail.native as { signed: unknown }).signed)).toBe('-9223372036854775808')
  })
})

it('forwards an event request AbortSignal to fetch', async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ events: [] }) })
  vi.stubGlobal('fetch', fetchMock)
  const controller = new AbortController()
  await api.events({ file: 1 }, controller.signal)
  expect(fetchMock).toHaveBeenCalledWith('/api/events?file=1', { signal: controller.signal })
  vi.unstubAllGlobals()
})
