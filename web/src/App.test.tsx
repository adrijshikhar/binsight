import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { ColorSchemeProvider } from './lib/colorScheme'
import { TooltipProvider } from './components/ui/tooltip'
import { api } from './lib/api'

// jsdom doesn't implement matchMedia - Mantine's color-scheme hook needs it.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

// jsdom doesn't implement ResizeObserver - Mantine's SegmentedControl needs it.
;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Stub EventSource - not available in jsdom
const eventSourceUrls: string[] = []
const eventSources: MockEventSource[] = []
let autoOpen = true
class MockEventSource {
  constructor(url: string) {
    eventSourceUrls.push(url); eventSources.push(this)
    if (autoOpen) queueMicrotask(() => this.onopen?.(new Event('open')))
  }
  onmessage: ((e: MessageEvent) => void) | null = null
  onopen: ((e: Event) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  close() {}
}
vi.stubGlobal('EventSource', MockEventSource)

// Mock the api module so EventsView (wired in the events tab) doesn't fire real fetches.
vi.mock('./lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./lib/api')>()),
  api: {
    files: vi.fn(() => Promise.resolve([])),
    events: vi.fn(() => Promise.resolve({ events: [], next_cursor: 0, total: 0 })),
    typeCounts: vi.fn(() => Promise.resolve([])),
    metrics: vi.fn(() => Promise.reject(new Error('unavailable'))),
    tables: vi.fn(() => Promise.resolve([])),
    detail: vi.fn(() => Promise.reject(new Error('unavailable'))),
    diff: vi.fn(() => Promise.reject(new Error('unavailable'))),
    anomalies: vi.fn(() => Promise.resolve([])),
    streamStatus: vi.fn(() =>
      Promise.resolve({ state: 'disabled', file: '', pos: 0, last_event_ts: 0, skipped_events: 0 }),
    ),
    settings: vi.fn(() =>
      Promise.resolve({
        port: 8080,
        data_dir: '/data',
        watch_dir: '/data/binlogs',
        mysqlbinlog_path: '',
        page_size: 500,
        timezone: 'utc',
        roles: { indexer: 'gomysql', detail: 'gomysql', diff: ['gomysql'] },
        anomaly: { txn_bytes: 0, txn_rows: 0, txn_seconds: 0, event_rows: 0 },
        stream: {
          enabled: false,
          host: 'localhost',
          port: 3306,
          user: '',
          password: '',
          flavor: 'mysql',
          server_id: 1,
          max_spool_bytes: 0,
        },
      }),
    ),
    adapters: vi.fn(() => Promise.resolve([])),
    saveSettings: vi.fn(),
    restartStreamFromCurrent: vi.fn(),
    rescan: vi.fn(),
  },
}))

// Stub fetch - fallback for any remaining non-api.ts fetch calls
beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve([]),
    }),
  )
})

async function renderApp() {
  let result!: ReturnType<typeof render>
  await act(async () => {
    result = render(
      <ColorSchemeProvider>
        <App />
      </ColorSchemeProvider>,
    )
  })
  // Let any post-render state updates (fetch mock resolutions) settle.
  await waitFor(() => {})
  return result
}

describe('App - AppShell + tab routing', () => {
  afterEach(() => {
    // Reset URL so tests don't pollute each other via readUrlState().
    window.history.replaceState(null, '', '/')
  })

  it('keeps a pending save disabled across close and reopen without closing the new session', async () => {
    let finish!: (settings: Awaited<ReturnType<typeof api.settings>>) => void
    vi.mocked(api.saveSettings).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(await screen.findByText('Loading settings…')).toBeTruthy()
    expect(api.saveSettings).toHaveBeenCalledTimes(1)
    await act(async () => finish(await api.settings()))
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
  })

  it('keeps a pending rescan disabled across close and reopen', async () => {
    let finish!: () => void
    vi.mocked(api.rescan).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Watch' }))
    fireEvent.click(screen.getByRole('button', { name: 'Rescan now' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect((await screen.findByRole('button', { name: 'Rescan now' }) as HTMLButtonElement).disabled).toBe(true)
    expect(api.rescan).toHaveBeenCalledTimes(1)
    await act(async () => finish())
  })

  it('keeps a pending restart disabled across close and reopen', async () => {
    let finish!: () => void
    vi.mocked(api.restartStreamFromCurrent).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const settings = await api.settings()
    vi.mocked(api.settings).mockResolvedValueOnce({ ...settings, stream: { ...settings.stream, enabled: true } })
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    fireEvent.click(await screen.findByRole('tab', { name: 'Remote streaming' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart from current position' }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart streaming' }))
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect((await screen.findByRole('button', { name: 'Restart from current position' }) as HTMLButtonElement).disabled).toBe(true)
    expect(api.restartStreamFromCurrent).toHaveBeenCalledTimes(1)
    await act(async () => finish())
  })

  it('reveals the complete header path on keyboard focus', async () => {
    const file = { id: 1, path: '/a/long/location/mysql-bin.000001', size: 1, magic_ok: true, format_version: 4, server_version: '', checksum_algo: '', indexed_by_adapter: '', adapter_version: '', last_indexed_offset: 0, indexed_at: '', state: 'ready' as const, error: '' }
    vi.mocked(api.files).mockResolvedValueOnce([file])
    render(<TooltipProvider delay={0}><ColorSchemeProvider><App /></ColorSchemeProvider></TooltipProvider>)
    const name = await within(screen.getByRole('banner')).findByText('mysql-bin.000001')
    const trigger = name.closest('[data-slot="tooltip-trigger"]') as HTMLElement
    expect(trigger.tagName).toBe('SPAN')
    trigger.focus()
    await waitFor(() => expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toBe(file.path))
  })

  it.each(['/sample.binlog', 'sample.binlog'])('keeps the header path intact for %s', async (path) => {
    vi.mocked(api.files).mockResolvedValueOnce([{ id: 1, path, state: 'ready', size: 10 } as Awaited<ReturnType<typeof api.files>>[number]])
    await renderApp()
    const breadcrumb = (await within(screen.getByRole('banner')).findByText('sample.binlog')).closest('.file-breadcrumb')
    expect(breadcrumb?.textContent).toBe(path)
  })

  it('loads adapter metadata only when Settings opens', async () => {
    vi.mocked(api.adapters).mockClear()
    await renderApp()
    expect(api.adapters).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    await waitFor(() => expect(api.adapters).toHaveBeenCalled())
  })

  it('lets the first keyboard tab skip to the main content', async () => {
    const user = userEvent.setup()
    await renderApp()
    await user.tab()
    const skip = screen.getByRole('link', { name: /skip to main content/i })
    expect(document.activeElement).toBe(skip)
    const url = window.location.href
    const historyLength = window.history.length
    await user.keyboard('{Enter}')
    expect(document.activeElement).toBe(screen.getByRole('main'))
    expect(window.location.href).toBe(url)
    expect(window.history.length).toBe(historyLength)
  })

  it('resizes the sidebar with the keyboard using its displayed width', async () => {
    localStorage.removeItem('sidebar.collapsed')
    localStorage.removeItem('sidebar.width')
    await renderApp()
    const handle = screen.getByRole('separator', { name: 'Resize sidebar' })
    expect(handle.getAttribute('aria-valuenow')).toBe('200')
    fireEvent.keyDown(handle, { key: 'ArrowRight' })
    expect(handle.getAttribute('aria-valuenow')).toBe('220')
    expect(localStorage.getItem('sidebar.width')).toBe('220')
    localStorage.removeItem('sidebar.width')
  })

  it('connects the actual EventSource to the configured API base', async () => {
    vi.stubEnv('VITE_API_BASE', 'https://example.test/')
    await renderApp()
    expect(eventSourceUrls[eventSourceUrls.length - 1]).toBe('https://example.test/api/stream')
    vi.unstubAllEnvs()
  })

  it('takes one initial snapshot after SSE opens and reconciles again on reconnect', async () => {
    vi.mocked(api.files).mockClear()
    vi.mocked(api.streamStatus).mockClear()
    autoOpen = false
    await renderApp()
    autoOpen = true
    const source = eventSources[eventSources.length - 1]!
    expect(api.files).not.toHaveBeenCalled()
    expect(api.streamStatus).not.toHaveBeenCalled()
    await act(async () => source.onopen?.(new Event('open')))
    expect(api.files).toHaveBeenCalledTimes(1)
    expect(api.streamStatus).toHaveBeenCalledTimes(1)
    await act(async () => source.onerror?.(new Event('error')))
    await act(async () => source.onopen?.(new Event('open')))
    expect(api.files).toHaveBeenCalledTimes(2)
    expect(api.streamStatus).toHaveBeenCalledTimes(2)
  })

  it('falls back when SSE stalls and reconciles after a late open', async () => {
    vi.mocked(api.files).mockClear()
    vi.mocked(api.streamStatus).mockClear()
    autoOpen = false
    vi.useFakeTimers()
    try {
      await act(async () => { render(<ColorSchemeProvider><App /></ColorSchemeProvider>) })
      autoOpen = true
      const source = eventSources[eventSources.length - 1]!
      expect(api.files).not.toHaveBeenCalled()
      await act(async () => vi.advanceTimersByTime(1000))
      expect(api.files).toHaveBeenCalledTimes(1)
      expect(api.streamStatus).toHaveBeenCalledTimes(1)
      await act(async () => source.onopen?.(new Event('open')))
      expect(api.files).toHaveBeenCalledTimes(2)
      expect(api.streamStatus).toHaveBeenCalledTimes(2)
    } finally {
      autoOpen = true
      vi.useRealTimers()
    }
  })

  it('starts the fallback immediately when SSE fails', async () => {
    vi.mocked(api.files).mockClear()
    vi.mocked(api.streamStatus).mockClear()
    autoOpen = false
    await renderApp()
    autoOpen = true
    const source = eventSources[eventSources.length - 1]!
    await act(async () => source.onerror?.(new Event('error')))
    expect(api.files).toHaveBeenCalledTimes(1)
    expect(api.streamStatus).toHaveBeenCalledTimes(1)
  })

  it('loads direct-file anomalies once after the initial subscription', async () => {
    window.history.replaceState(null, '', '/?file=1')
    vi.mocked(api.anomalies).mockClear()
    autoOpen = false
    await renderApp()
    autoOpen = true
    expect(api.anomalies).not.toHaveBeenCalled()
    await act(async () => eventSources[eventSources.length - 1]!.onopen?.(new Event('open')))
    expect(api.anomalies).toHaveBeenCalledTimes(1)
    expect(api.anomalies).toHaveBeenCalledWith(1)
  })

  it('preserves unrelated URL state and restores navigation with Back and Forward', async () => {
    window.history.replaceState(null, '', '/?extra=keep#anchor')
    await renderApp()
    const before = window.history.length
    fireEvent.click(screen.getByRole('tab', { name: 'Events' }))
    expect(window.history.length).toBe(before + 1)
    expect(window.location.search).toContain('extra=keep')
    expect(window.location.hash).toBe('#anchor')
    await act(async () => { window.history.back(); await new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true })) })
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true')
    await act(async () => { window.history.forward(); await new Promise<void>((resolve) => window.addEventListener('popstate', () => resolve(), { once: true })) })
    expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-selected')).toBe('true')
    expect(window.history.length).toBe(before + 1)
  })

  it('ignores an older deep-link response after Back restores another file and event', async () => {
    const row = (file: number, pos: number) => ({ id: pos, file_id: file, pos, end_pos: pos + 1, size: 1, ts: 0, type_code: 0, type_name: 'QUERY', server_id: 0, flags: 0, rows_count: 0, summary: '', decode_confidence: '' })
    let resolveOld!: (page: { events: ReturnType<typeof row>[]; next_cursor: number; total: number }) => void
    const old = new Promise<{ events: ReturnType<typeof row>[]; next_cursor: number; total: number }>((resolve) => { resolveOld = resolve })
    vi.mocked(api.events).mockImplementation((args) => {
      if (args.from_pos === 10) return old
      if (args.from_pos === 20) return Promise.resolve({ events: [row(2, 20)], next_cursor: 0, total: 1 })
      return Promise.resolve({ events: [], next_cursor: 0, total: 0 })
    })
    window.history.replaceState(null, '', '/?file=1&tab=events&event=10')
    await renderApp()
    await act(async () => {
      window.history.pushState(null, '', '/?file=2&tab=events&event=20')
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    await waitFor(() => expect(screen.getByText(/pos 20/)).toBeTruthy())
    await act(async () => { resolveOld({ events: [row(1, 10)], next_cursor: 0, total: 1 }) })
    expect(screen.queryByText(/pos 10/)).toBeNull()
    expect(screen.getByText(/pos 20/)).toBeTruthy()
    vi.mocked(api.events).mockReset().mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
  })

  it('uses direct URL filters on the first query and replaces history when search changes', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=events&type=QUERY&db=shop&q=before&extra=keep')
    vi.mocked(api.events).mockClear()
    await renderApp()
    expect(vi.mocked(api.events).mock.calls[0][0]).toMatchObject({ file: 1, type: 'QUERY', db: 'shop', q: 'before' })
    const historyLength = window.history.length
    const input = screen.getByPlaceholderText(/search/i)
    fireEvent.change(input, { target: { value: 'after' } })
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('q')).toBe('after'))
    expect(new URLSearchParams(window.location.search).get('extra')).toBe('keep')
    expect(window.history.length).toBe(historyLength)
  })

  it('restores the underlying data view from a shareable overlay URL', async () => {
    window.history.replaceState(null, '', '/?tab=settings&view=events')
    await renderApp()
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-selected')).toBe('true')
  })

  it('keeps a selected row without requiring a second event request', async () => {
    const row = { id: 7, file_id: 1, pos: 7, end_pos: 8, size: 1, ts: 0, type_code: 0, type_name: 'QUERY', server_id: 0, flags: 0, rows_count: 0, summary: 'seeded row', decode_confidence: '' }
    vi.mocked(api.files).mockResolvedValueOnce([{ id: 1, path: '/sample.binlog', state: 'ready', size: 10 } as Awaited<ReturnType<typeof api.files>>[number]])
    vi.mocked(api.events).mockImplementation((args) => args.from_pos === 7
      ? Promise.reject(new Error('seek unavailable'))
      : Promise.resolve({ events: [row], next_cursor: 0, total: 1 }))
    window.history.replaceState(null, '', '/?file=1&tab=events')
    await renderApp()
    await waitFor(() => expect(api.events).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByText('Loading events…')).toBeNull())
    fireEvent.keyDown(window, { key: 'j' })
    expect(await screen.findByText(/pos 7/)).toBeTruthy()
    expect(api.events).not.toHaveBeenCalledWith(expect.objectContaining({ from_pos: 7, to_pos: 7 }))
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText(/pos 7/)).toBeNull())
    expect(new URLSearchParams(window.location.search).has('event')).toBe(false)
    vi.mocked(api.events).mockReset().mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
  })

  it('infers Events for direct evidence links and restores overlay history state', async () => {
    const row = { id: 7, file_id: 1, pos: 7, end_pos: 8, size: 1, ts: 0, type_code: 0, type_name: 'QUERY', server_id: 0, flags: 0, rows_count: 0, summary: '', decode_confidence: '' }
    vi.mocked(api.events).mockImplementation((args) => Promise.resolve({ events: args.from_pos === 7 ? [row] : [], next_cursor: 0, total: 0 }))
    window.history.replaceState(null, '', '/?file=1&event=7&q=orders')
    await renderApp()
    expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-selected')).toBe('true')
    expect(await screen.findByText(/pos 7/)).toBeTruthy()
    expect((screen.getByPlaceholderText(/search/i) as HTMLInputElement).value).toBe('orders')
    await act(async () => {
      window.history.replaceState({ binsightDataTab: 'events' }, '', '/?file=1&tab=settings')
      window.dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-selected')).toBe('true')
    vi.mocked(api.events).mockReset().mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
  })

  it('infers Events from filters but honors an explicit data tab', async () => {
    window.history.replaceState(null, '', '/?file=1&db=shop')
    const app = await renderApp()
    expect(screen.getByRole('tab', { name: 'Events' }).getAttribute('aria-selected')).toBe('true')
    app.unmount()
    window.history.replaceState(null, '', '/?file=1&tab=overview&event=7&db=shop')
    const overview = await renderApp()
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true')
    expect(new URLSearchParams(window.location.search).has('event')).toBe(false)
    expect(new URLSearchParams(window.location.search).has('db')).toBe(false)
    overview.unmount()
    await renderApp()
    expect(screen.getByRole('tab', { name: 'Overview' }).getAttribute('aria-selected')).toBe('true')
  })

  it('ignores progress bursts and refreshes anomalies after their completion', async () => {
    const file = { id: 1, path: '/file', size: 1, magic_ok: true, format_version: 4, server_version: '', checksum_algo: '', indexed_by_adapter: '', adapter_version: '', last_indexed_offset: 0, indexed_at: '', state: 'ready' as const, error: '' }
    vi.mocked(api.files).mockResolvedValueOnce([file])
    vi.mocked(api.anomalies).mockClear()
    await renderApp()
    await waitFor(() => expect(api.anomalies).toHaveBeenCalledWith(1))
    const source = eventSources[eventSources.length - 1]!
    const calls = vi.mocked(api.anomalies).mock.calls.length
    const fileCalls = vi.mocked(api.files).mock.calls.length
    act(() => {
      for (let i = 0; i < 100; i++) source.onmessage?.({ data: JSON.stringify({ type: 'index_progress', file_id: 2 }) } as MessageEvent)
    })
    expect(api.files).toHaveBeenCalledTimes(fileCalls)
    expect(api.anomalies).toHaveBeenCalledTimes(calls)
    act(() => source.onmessage?.({ data: JSON.stringify({ type: 'anomalies_done', file_id: 1 }) } as MessageEvent))
    await waitFor(() => expect(api.anomalies).toHaveBeenCalledTimes(calls + 1))
  })

  it('ignores an older file poll that resolves after a newer poll', async () => {
    const file = { id: 1, path: '/newer', size: 1, magic_ok: true, format_version: 4, server_version: '', checksum_algo: '', indexed_by_adapter: '', adapter_version: '', last_indexed_offset: 0, indexed_at: '', state: 'ready' as const, error: '' }
    let resolveOld!: (files: typeof file[]) => void
    vi.mocked(api.files).mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce([])
    await renderApp()
    vi.useFakeTimers()
    try {
      act(() => eventSources[eventSources.length - 1]!.onmessage?.({ data: JSON.stringify({ type: 'index_done', file_id: 1 }) } as MessageEvent))
      await act(async () => { vi.advanceTimersByTime(750) })
      await act(async () => resolveOld([{ ...file, path: '/older' }]))
      expect(screen.queryByText('older')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('links every data tab to an existing panel and shows one empty prompt', async () => {
    await renderApp()
    for (const tab of screen.getAllByRole('tab')) {
      const panel = document.getElementById(tab.getAttribute('aria-controls') || '')
      expect(panel?.getAttribute('role')).toBe('tabpanel')
      expect(panel?.getAttribute('aria-labelledby')).toBe(tab.id)
    }
    await waitFor(() => expect(screen.getAllByText('No binlog files found.')).toHaveLength(1))
    expect(screen.queryByText('no file selected')).toBeNull()
  })

  it('distinguishes loading and a failed file list, and retries it', async () => {
    let reject!: (error: Error) => void
    vi.mocked(api.files).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail })).mockResolvedValueOnce([])
    await renderApp()
    expect(screen.queryByText('No binlog files found.')).toBeNull()
    expect(within(screen.getByRole('region', { name: 'Files' })).getByRole('status').textContent).toContain('Loading files')
    expect(screen.getByRole('tablist', { name: 'Views' }).querySelector('[data-slot=tab-indicator]')?.className).toContain('bg-primary')
    await act(async () => reject(new Error('offline')))
    expect(await screen.findByText('File list unavailable: offline')).toBeTruthy()
    expect(screen.queryByText('No binlog files found.')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Retry file list' }))
    expect(await screen.findByText('No binlog files found.')).toBeTruthy()
  })

  it('retains event rows while files and anomaly markers load', async () => {
    let resolveFiles!: (files: Awaited<ReturnType<typeof api.files>>) => void
    let resolveAnomalies!: (items: Awaited<ReturnType<typeof api.anomalies>>) => void
    vi.mocked(api.files).mockImplementationOnce(() => new Promise((resolve) => { resolveFiles = resolve }))
    vi.mocked(api.anomalies).mockImplementationOnce(() => new Promise((resolve) => { resolveAnomalies = resolve }))
    vi.mocked(api.events).mockResolvedValue({ events: [{ pos: 4, txn_id: 0, rows_count: 0, type_name: 'QUERY' }] as Awaited<ReturnType<typeof api.events>>['events'], next_cursor: 0, total: 1 })
    const height = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(400)
    const width = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(800)
    window.history.replaceState(null, '', '/?file=1&tab=events')
    try {
      await renderApp()
      expect(within(screen.getByRole('region', { name: 'Files' })).getByRole('status').textContent).toContain('Loading files')
      expect(screen.getByText('Loading anomalies…').closest('[role="tabpanel"]')?.id).toBe('tabpanel-events')
      const row = await screen.findByText('QUERY')
      await act(async () => resolveFiles([{ id: 1, path: '/sample.binlog', state: 'ready', size: 10 } as Awaited<ReturnType<typeof api.files>>[number]]))
      expect(screen.getByText('QUERY')).toBe(row)
      await act(async () => resolveAnomalies([]))
      expect(screen.getByText('QUERY')).toBe(row)
    } finally {
      height.mockRestore()
      width.mockRestore()
      vi.mocked(api.events).mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    }
  })

  it('reports anomaly loading and errors in Events and retries', async () => {
    const file = { id: 1, path: '/sample.binlog', state: 'ready', size: 10 } as Awaited<ReturnType<typeof api.files>>[number]
    let reject!: (error: Error) => void
    vi.mocked(api.files).mockResolvedValueOnce([file])
    vi.mocked(api.anomalies).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail })).mockResolvedValueOnce([])
    vi.mocked(api.events).mockResolvedValue({ events: [{ pos: 4, txn_id: 0, rows_count: 0, type_name: 'QUERY' }] as Awaited<ReturnType<typeof api.events>>['events'], next_cursor: 0, total: 1 })
    window.history.replaceState(null, '', '/?file=1&tab=events')
    await renderApp()
    expect((await screen.findByText('Loading anomalies…')).className).toContain('sr-only')
    expect(await screen.findByText('1 event')).toBeTruthy()
    await act(async () => reject(new Error('offline')))
    expect(await screen.findByText('Anomalies unavailable: offline')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Retry anomalies' }))
    await waitFor(() => expect(screen.queryByText('Anomalies unavailable: offline')).toBeNull())
    vi.mocked(api.events).mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
  })

  it('moves keyboard focus to Events after a cross-view action without stealing pointer focus', async () => {
    const user = userEvent.setup()
    vi.mocked(api.files).mockResolvedValueOnce([{ id: 1, path: '/sample.binlog', state: 'ready', size: 10 } as Awaited<ReturnType<typeof api.files>>[number]])
    window.history.replaceState(null, '', '/?file=1&tab=anomalies')
    await renderApp()
    const action = await screen.findByRole('button', { name: 'View events' })
    action.focus()
    await user.keyboard('{Enter}')
    const events = screen.getByRole('tab', { name: 'Events' })
    await waitFor(() => expect(document.activeElement).toBe(events))
    fireEvent.click(screen.getByRole('tab', { name: 'Anomalies' }))
    await user.click(await screen.findByRole('button', { name: 'View events' }))
    expect(document.activeElement).not.toBe(events)
  })

  it('renders the 6 data tabs', async () => {
    await renderApp()
    const tabs = screen.getAllByRole('tab')
    expect(tabs).toHaveLength(6)
    const labels = tabs.map((t) => t.textContent)
    expect(labels).toContain('Overview')
    expect(labels).toContain('Events')
    expect(labels).toContain('Transactions')
    expect(labels).toContain('Tables')
    expect(labels).toContain('Anomalies')
    expect(labels).toContain('Schema/DDL')
  })

  it('does not reinterpret later event URL updates as startup deep links', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=events')
    await renderApp()
    vi.mocked(api.events).mockClear()
    window.history.replaceState(null, '', '/?file=1&tab=events&event=4')
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    })
    expect(api.events).not.toHaveBeenCalledWith(expect.objectContaining({ from_pos: 4, to_pos: 4 }))
  })

  it('overview tab is selected by default', async () => {
    await renderApp()
    const tabs = screen.getAllByRole('tab')
    const overview = tabs.find((t) => t.textContent === 'Overview')
    expect(overview).toBeDefined()
    expect(overview?.getAttribute('aria-selected')).toBe('true')
  })

  it('clicking a tab sets aria-selected on that tab', async () => {
    await renderApp()
    const tabs = screen.getAllByRole('tab')
    const eventsTab = tabs.find((t) => t.textContent === 'Events')!
    fireEvent.click(eventsTab)
    expect(eventsTab.getAttribute('aria-selected')).toBe('true')
    // Overview should now be deselected
    const overviewTab = tabs.find((t) => t.textContent === 'Overview')!
    expect(overviewTab.getAttribute('aria-selected')).toBe('false')
  })

  it('clicking each tab updates aria-selected correctly', async () => {
    await renderApp()
    const tabs = screen.getAllByRole('tab')
    for (const tab of tabs) {
      fireEvent.click(tab)
      expect(tab.getAttribute('aria-selected')).toBe('true')
      // All others should be false
      for (const other of tabs) {
        if (other !== tab) {
          expect(other.getAttribute('aria-selected')).toBe('false')
        }
      }
    }
  })

  it('renders the brand text in the header', async () => {
    await renderApp()
    expect(screen.getByText('binsight')).toBeTruthy()
  })

  it('opens the Settings modal when URL has ?tab=settings', async () => {
    window.history.replaceState(null, '', '/?tab=settings')
    await renderApp()
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    })
  })

  it('renders Live switch on FilterBar only when Events tab is active', async () => {
    vi.mocked(api.files).mockResolvedValueOnce([{ id: 1, path: '/sample.binlog', state: 'ready', size: 10 } as Awaited<ReturnType<typeof api.files>>[number]])
    await renderApp()
    // Overview tab is active by default; Live switch must not be present
    expect(screen.queryByRole('switch', { name: /follow new events as they are indexed/i })).toBeNull()

    // Switch to Events tab
    const eventsTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Events')!
    fireEvent.click(eventsTab)

    // Live switch should now appear in the FilterBar
    const switchEl = await screen.findByRole('switch', { name: /follow new events as they are indexed/i })
    expect(switchEl).toBeTruthy()
    expect(switchEl.getAttribute('aria-checked')).toBe('false')

    // Toggling the switch updates its state
    fireEvent.click(switchEl)
    expect(switchEl.getAttribute('aria-checked')).toBe('true')
  })

  it('renders Settings button on the right side of the header', async () => {
    await renderApp()
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy()
  })

  it('opens Settings and the separate Architecture dialog', async () => {
    await renderApp()

    // Switch to Events tab first
    const eventsTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Events')!
    fireEvent.click(eventsTab)
    expect(eventsTab.getAttribute('aria-selected')).toBe('true')

    const settingsBtn = screen.getByRole('button', { name: 'Settings' })

    // Click Settings button
    fireEvent.click(settingsBtn)

    // Modal dialog is displayed
    const modal = await screen.findByRole('dialog', { name: 'Settings' })
    expect(modal).toBeTruthy()

    // Click Cancel to close modal
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' })
    fireEvent.click(cancelBtn)

    fireEvent.click(screen.getByRole('button', { name: 'Architecture' }))
    expect(await screen.findByRole('dialog', { name: 'Architecture' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close architecture' }))

    await waitFor(() => {
      const restoredEventsTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Events')
      expect(restoredEventsTab?.getAttribute('aria-selected')).toBe('true')
    })
  })
})
