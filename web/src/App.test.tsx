import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { ColorSchemeProvider } from './lib/colorScheme'
import { api } from './lib/api'
import type { BinlogFile, EventRow, Settings, Txn } from './lib/types'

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

;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// Stub EventSource - not available in jsdom
class MockEventSource {
  static active: MockEventSource
  onopen: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  constructor(readonly url: string) {
    MockEventSource.active = this
  }
  close() {}
}
vi.stubGlobal('EventSource', MockEventSource)

// Mock the api module so EventsView (wired in the events tab) doesn't fire real fetches.
vi.mock('./lib/api', () => ({
  api: {
    files: vi.fn(() => Promise.resolve([])),
    rescan: vi.fn(() => Promise.resolve()),
    events: vi.fn(() => Promise.resolve({ events: [], next_cursor: 0, total: 0 })),
    typeCounts: vi.fn(() => Promise.resolve([])),
    metrics: vi.fn(() => Promise.resolve(null)),
    tables: vi.fn(() => Promise.resolve([])),
    txns: vi.fn(() => Promise.resolve([])),
    detect: vi.fn(() => Promise.resolve()),
    findings: vi.fn(() => Promise.resolve({ status: 'ready', version: 'v1', values: [] })),
    detail: vi.fn(() => Promise.resolve({ header: {}, decoded: {} })),
    diff: vi.fn(() => Promise.resolve({ adapters: [], fields: [], errors: {}, timing_ms: {}, disagreement_count: 0 })),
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
    saveSettings: vi.fn((settings: Settings) => Promise.resolve(settings)),
  },
}))

// Stub fetch - fallback for any remaining non-api.ts fetch calls
beforeEach(() => {
  vi.mocked(api.files).mockResolvedValue([
    { id: 1, path: '/data/mysql-bin.000001', state: 'ready', size: 80, magic_ok: true } as BinlogFile,
  ])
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

  it('shares an unavailable findings state and recovers without claiming the file is clean', async () => {
    vi.mocked(api.findings).mockRejectedValueOnce(new Error('Findings service unavailable'))
    window.history.replaceState(null, '', '/?file=1&tab=anomalies')
    await renderApp()
    expect(await screen.findByText('Findings unavailable')).toBeTruthy()
    expect(screen.queryByText('No anomalies detected for this file.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry findings' }))
    expect(await screen.findByText('No anomalies detected for this file.')).toBeTruthy()
  })

  it('keeps findings and focus through an append and resets them on a full scan', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=anomalies')
    const file = { id: 1, path: '/data/bin', state: 'ready', index_revision: 1, findings_version: 'v1' } as BinlogFile
    const finding = {
      id: 1,
      file_id: 1,
      detector: 'ddl',
      severity: 'high' as const,
      event_pos: 5212,
      metric: 0,
      threshold: 0,
      message: 'DDL',
      detail_json: '{}',
    }
    vi.mocked(api.files).mockResolvedValue([file])
    vi.mocked(api.findings).mockResolvedValueOnce({ status: 'ready', version: 'v1', values: [finding] })
    await renderApp()
    const button = await screen.findByRole('button', { name: '@ 5212' })
    button.focus()
    const emit = (type: string, append = false) =>
      act(async () => {
        MockEventSource.active.onmessage?.(
          new MessageEvent('message', { data: JSON.stringify({ type, file_id: 1, append }) }),
        )
      })
    await emit('index_start', true)
    expect(document.activeElement).toBe(button)
    vi.mocked(api.files).mockResolvedValue([{ ...file, findings_version: 'v2', findings_status: 'loading' }])
    await emit('index_done')
    await emit('anomalies_loading')
    expect(document.activeElement).toBe(button)
    vi.mocked(api.files).mockResolvedValue([{ ...file, findings_version: 'v2', findings_status: 'ready' }])
    vi.mocked(api.findings).mockResolvedValueOnce({
      status: 'ready',
      version: 'v2',
      values: [{ ...finding, id: 2, message: 'Updated' }],
    })
    await emit('anomalies_done')
    expect(await screen.findByText('Updated')).toBeTruthy()
    expect(document.activeElement).toBe(button)
    await emit('index_start')
    expect(button.isConnected).toBe(false)
  })

  it('recovers a missed detection failure on reconnect and keeps prior results dated', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=anomalies')
    const file = { id: 1, path: '/data/mysql-bin.000001', state: 'ready', size: 80, magic_ok: true } as BinlogFile
    vi.mocked(api.files)
      .mockResolvedValueOnce([{ ...file, findings_version: 'v1' }])
      .mockResolvedValue([{ ...file, findings_version: 'v2', findings_status: 'stale' }])
    const finding = {
      id: 7,
      file_id: 1,
      detector: 'schema_churn',
      severity: 'high' as const,
      event_pos: 5212,
      metric: 0,
      threshold: 0,
      message: 'DDL',
      detail_json: '{}',
    }
    const updated_at = '2026-12-28T11:25:00Z'
    vi.mocked(api.findings)
      .mockResolvedValueOnce({ status: 'ready', version: 'v1', values: [finding], updated_at })
      .mockResolvedValueOnce({
        status: 'stale',
        version: 'v2',
        values: [finding],
        updated_at,
        error: 'Detector failed',
      })
    await renderApp()
    expect(await screen.findByText(/1 finding/)).toBeTruthy()
    await act(async () => {
      MockEventSource.active.onerror?.(new Event('error'))
      MockEventSource.active.onopen?.()
    })
    expect(await screen.findByText('Out of date')).toBeTruthy()
    expect(screen.getByText(/Detector failed/)).toBeTruthy()
    expect(screen.getByText(/2026-12-28/)).toBeTruthy()
    expect(screen.getByRole('button', { name: '@ 5212' })).toBeTruthy()
    expect(screen.queryByText(/1 finding|No anomalies detected/)).toBeNull()
  })

  it('refreshes after a failed detection and its retry even without stream messages', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=anomalies')
    const file = { id: 1, path: '/data/mysql-bin.000001', state: 'ready', size: 80, magic_ok: true } as BinlogFile
    vi.mocked(api.files)
      .mockResolvedValueOnce([{ ...file, findings_version: 'v1' }])
      .mockResolvedValueOnce([{ ...file, findings_version: 'v2' }])
      .mockResolvedValue([{ ...file, findings_version: 'v3' }])
    vi.mocked(api.detect).mockRejectedValueOnce(new Error('Detection failed'))
    vi.mocked(api.findings)
      .mockResolvedValueOnce({ status: 'ready', version: 'v1', values: [] })
      .mockResolvedValueOnce({ status: 'error', version: 'v2', values: [], error: 'Detector crashed' })
      .mockResolvedValueOnce({ status: 'ready', version: 'v3', values: [] })
    await renderApp()
    expect(await screen.findByText('No anomalies detected for this file.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Run detection' }))
    expect(await screen.findByText('Findings unavailable')).toBeTruthy()
    expect(screen.queryByText(/No anomalies detected|0 findings/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry detection' }))
    expect(await screen.findByText('No anomalies detected for this file.')).toBeTruthy()
  })

  it('opens the index event stream on the configured API origin', async () => {
    vi.stubEnv('VITE_API_BASE', 'http://127.0.0.1:8181/')
    try {
      await renderApp()
      expect(MockEventSource.active.url).toBe('http://127.0.0.1:8181/api/stream')
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it.each([
    ['txns', api.txns],
    ['tables', api.tables],
    ['schema', api.events],
  ] as const)('refreshes mounted %s after an active-file reconnect', async (tab, endpoint) => {
    window.history.replaceState(null, '', '/?file=1&tab=' + tab)
    await renderApp()
    vi.mocked(endpoint).mockClear()
    await act(async () => {
      MockEventSource.active.onopen?.()
      MockEventSource.active.onerror?.(new Event('error'))
      MockEventSource.active.onopen?.()
    })
    expect(endpoint).toHaveBeenCalledOnce()
    expect(vi.mocked(endpoint).mock.calls[0][0]).toEqual(
      tab === 'schema' ? expect.objectContaining({ file: 1, type: 'QUERY' }) : 1,
    )
  })

  it.each([
    ['txns', api.txns],
    ['tables', api.tables],
    ['schema', api.events],
  ] as const)('refreshes %s once when polling discovers an append missed by the stream', async (tab, endpoint) => {
    const file = {
      id: 1,
      path: '/data/sample',
      state: 'ready',
      size: 80,
      last_indexed_offset: 80,
      index_revision: 1,
    } as BinlogFile
    vi.mocked(api.files).mockResolvedValue([file])
    window.history.replaceState(null, '', '/?file=1&tab=' + tab)
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    try {
      await renderApp()
      vi.mocked(endpoint).mockClear()
      vi.mocked(api.files).mockResolvedValue([{ ...file, size: 120, last_indexed_offset: 120 }])
      await act(async () => MockEventSource.active.onopen?.())
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10000)
      })
      expect(endpoint).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('catches up when the first connection attempt failed', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=tables')
    await renderApp()
    vi.mocked(api.tables).mockClear()
    await act(async () => {
      MockEventSource.active.onerror?.(new Event('error'))
      MockEventSource.active.onopen?.()
    })
    expect(api.tables).toHaveBeenCalledOnce()
  })

  const sampleTxn: Txn = {
    id: 1,
    file_id: 1,
    gtid: 'ANONYMOUS',
    start_pos: 600,
    end_pos: 700,
    start_ts: 1,
    commit_ts: 2,
    event_count: 3,
    rows_inserted: 1,
    rows_updated: 0,
    rows_deleted: 0,
    status: 'committed',
  }

  it('clears the previous file’s rows before the next transaction request completes', async () => {
    vi.mocked(api.files).mockResolvedValueOnce(
      [1, 2].map((id) => ({ id, path: '/data/file-' + id, state: 'ready', size: 80, magic_ok: true }) as BinlogFile),
    )
    let finish!: (rows: Txn[]) => void
    vi.mocked(api.txns)
      .mockResolvedValueOnce([sampleTxn])
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve
          }),
      )
    window.history.replaceState(null, '', '/?file=1&tab=txns')
    await renderApp()
    expect(screen.getByText('600')).toBeTruthy()
    window.history.replaceState(null, '', '/?file=2&tab=txns')
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(api.txns).toHaveBeenLastCalledWith(2)
    expect(screen.queryByText('600')).toBeNull()
    expect(screen.getByText(/loading transactions/i)).toBeTruthy()
    await act(async () => finish([]))
    expect(screen.getByText(/No transactions in this file/)).toBeTruthy()
  })

  it('hides cached transactions during indexing and only enables the replacement rows', async () => {
    const file = { id: 1, path: '/data/sample', state: 'ready', size: 80, index_revision: 1 } as BinlogFile
    vi.mocked(api.files).mockResolvedValue([file])
    vi.mocked(api.txns).mockResolvedValueOnce([sampleTxn])
    window.history.replaceState(null, '', '/?file=1&tab=events')
    await renderApp()
    const reconnect = () =>
      act(async () => {
        MockEventSource.active.onerror?.(new Event('error'))
        MockEventSource.active.onopen?.()
      })
    act(() => {
      MockEventSource.active.onmessage?.(new MessageEvent('message', { data: '{"type":"index_start","file_id":1}' }))
    })
    fireEvent.click(screen.getByRole('link', { name: 'Transactions' }))
    expect(screen.queryByText('600')).toBeNull()
    expect(screen.getByText(/loading transactions/i)).toBeTruthy()
    vi.mocked(api.files).mockResolvedValue([{ ...file, state: 'indexing' }])
    await reconnect()
    expect(screen.getByText(/loading transactions/i)).toBeTruthy()
    vi.mocked(api.files).mockResolvedValue([{ ...file, index_revision: 2 }])
    vi.mocked(api.txns).mockResolvedValueOnce([{ ...sampleTxn, id: 24, start_pos: 602 }])
    await reconnect()
    fireEvent.click(await screen.findByText('602'))
    await waitFor(() => expect(new URLSearchParams(location.search).get('txn')).toBe('24'))
  })

  it('shares transaction rows across refreshes, rejects stale responses and retries failures', async () => {
    const txns = vi.mocked(api.txns)
    const txn = sampleTxn
    window.history.replaceState(null, '', '/?file=1&tab=txns')
    txns.mockClear().mockResolvedValueOnce([txn])
    await renderApp()
    expect(txns).toHaveBeenCalledOnce()
    expect(screen.getByText('600')).toBeTruthy()
    const reconnect = () =>
      act(async () => {
        MockEventSource.active.onerror?.(new Event('error'))
        MockEventSource.active.onopen?.()
      })
    let finishOld!: (rows: Txn[]) => void
    txns.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve
        }),
    )
    await reconnect()
    expect(screen.getByText('600')).toBeTruthy()
    txns.mockResolvedValueOnce([{ ...txn, start_pos: 601 }])
    await reconnect()
    await act(async () => finishOld([{ ...txn, start_pos: 602 }]))
    expect(screen.queryByText('602')).toBeNull()
    txns.mockRejectedValueOnce(new Error('Read failed'))
    await reconnect()
    expect(screen.getByText(/Transaction data may be out of date/)).toBeTruthy()
    expect(screen.getByText('601')).toBeTruthy()
    txns.mockResolvedValueOnce([])
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/No transactions in this file/)).toBeTruthy()
    expect(txns).toHaveBeenCalledTimes(5)
  })

  it('renders all seven data views', async () => {
    await renderApp()
    const rail = screen.getByRole('navigation', { name: 'Views' })
    const tabs = within(rail).getAllByRole('link')
    expect(tabs).toHaveLength(7)
    const labels = tabs.map((t) => t.textContent)
    expect(labels).toContain('Dashboards')
    expect(labels).toContain('Overview')
    expect(labels).toContain('Events')
    expect(labels).toContain('Transactions')
    expect(labels).toContain('Tables')
    expect(labels).toContain('Anomalies')
    expect(labels).toContain('Schema / DDL')
  })

  it('moves the real sidebar on a pointer toggle and stops on keyboard input', async () => {
    await renderApp()
    const sidebar = screen.getByRole('complementary', { name: 'Workspace sidebar' })
    const toggle = within(sidebar).getByRole('button', { name: /sidebar$/i })
    sidebar.getAnimations = vi.fn().mockReturnValueOnce([{}]).mockReturnValue([])
    fireEvent.click(toggle, { detail: 1 })
    expect(sidebar.hasAttribute('data-toggling')).toBe(true)
    expect(document.querySelector('.workspace-motion-ghost')).toBeNull()
    fireEvent.keyDown(toggle, { key: 'Enter' })
    expect(sidebar.hasAttribute('data-toggling')).toBe(false)
    fireEvent.click(toggle, { detail: 1 })
    expect(sidebar.hasAttribute('data-toggling')).toBe(false)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('places Settings in the rail and keeps Help before the theme control', async () => {
    await renderApp()
    const rail = screen.getByRole('complementary', { name: 'Workspace sidebar' })
    expect(within(rail).getByRole('button', { name: 'Settings' })).toBeTruthy()
    const workspaceActions = screen.getByRole('group', { name: 'Workspace actions' })
    const buttons = within(workspaceActions).getAllByRole('button')
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Help', 'Switch to light theme'])
  })

  it('returns to Midnight after a quick switch to Light', async () => {
    localStorage.setItem('binsight-theme', 'midnight')
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Switch to light theme' }))
    fireEvent.click(screen.getByRole('button', { name: 'Switch to midnight theme' }))
    expect(document.documentElement.dataset.theme).toBe('midnight')
    expect(localStorage.getItem('binsight-theme')).toBe('midnight')
  })

  it('restores multiselect filters on history navigation', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=events&db=db1,db2&table=orders,users')
    await renderApp()
    expect(screen.getByRole('button', { name: 'Remove database db2 filter' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Remove database db2 filter' }))
    expect(new URLSearchParams(location.search).get('db')).toBe('db1')
    await act(async () => history.back())
    expect(await screen.findByRole('button', { name: 'Remove database db2 filter' })).toBeTruthy()
    await act(async () => history.forward())
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Remove database db2 filter' })).toBeNull())
    expect(new URLSearchParams(location.search).get('table')).toBe('orders,users')
  })

  it('restores the originating findings severity after opening an event and going Back', async () => {
    vi.mocked(api.findings).mockResolvedValueOnce({
      status: 'ready',
      version: 'v1',
      values: [
        {
          id: 7,
          file_id: 1,
          detector: 'schema_churn',
          severity: 'high',
          event_pos: 5212,
          metric: 0,
          threshold: 0,
          message: 'DDL',
          detail_json: '{}',
        },
        {
          id: 8,
          file_id: 1,
          detector: 'schema_churn',
          severity: 'low',
          event_pos: 234,
          metric: 0,
          threshold: 0,
          message: 'Other',
          detail_json: '{}',
        },
      ],
    })
    window.history.replaceState(null, '', '/?file=1&tab=anomalies&severity=high')
    await renderApp()
    expect(await screen.findByRole('button', { name: '@ 5212' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '@ 234' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '@ 5212' }))
    await waitFor(() => expect(new URLSearchParams(location.search).get('event')).toBe('5212'))
    await act(async () => history.back())
    expect(await screen.findByRole('button', { name: '@ 5212' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: '@ 234' })).toBeNull()
    expect(new URLSearchParams(location.search).get('severity')).toBe('high')
  })

  it('moves keyboard focus to the inspector and back to its originating finding', async () => {
    const event = {
      id: 1,
      file_id: 1,
      pos: 5212,
      end_pos: 5317,
      size: 105,
      ts: 0,
      type_name: 'QUERY',
      rows_count: 0,
      server_id: 1,
      flags: 0,
      summary: '',
    }
    vi.mocked(api.events).mockResolvedValue({ events: [event] as never, next_cursor: 0, total: 1 })
    vi.mocked(api.findings).mockResolvedValueOnce({
      status: 'ready',
      version: 'v1',
      values: [
        {
          id: 7,
          file_id: 1,
          detector: 'schema_churn',
          severity: 'high',
          event_pos: 5212,
          metric: 0,
          threshold: 0,
          message: 'DDL',
          detail_json: '{}',
        },
      ],
    })
    try {
      history.replaceState(null, '', '/?file=1&tab=anomalies&severity=high')
      await renderApp()
      const origin = await screen.findByRole('button', { name: '@ 5212' })
      origin.focus()
      await userEvent.keyboard('{Enter}')
      await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Details' })))
      await act(async () => history.back())
      const returned = await screen.findByRole('button', { name: '@ 5212' })
      await waitFor(() => expect(document.activeElement).toBe(returned))
    } finally {
      vi.mocked(api.events).mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    }
  })

  it('restores Events grouping and sorting from its history entry after a detour', async () => {
    history.replaceState(
      { binsightEvents: { file: 1, grouped: false, sorting: [{ id: 'size', desc: true }] } },
      '',
      '/?file=1&tab=events',
    )
    await renderApp()
    expect(screen.getByRole('radio', { name: 'Flat' }).getAttribute('aria-checked')).toBe('true')
    expect(screen.getByRole('columnheader', { name: 'Size' }).getAttribute('aria-sort')).toBe('descending')
    fireEvent.click(screen.getByRole('link', { name: 'Tables' }))
    await act(async () => history.back())
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Flat' }).getAttribute('aria-checked')).toBe('true'))
    expect(screen.getByRole('columnheader', { name: 'Size' }).getAttribute('aria-sort')).toBe('descending')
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

  it('keeps the Events workspace usable when a linked event request fails', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=events&event=5212')
    const events = vi.mocked(api.events)
    events.mockImplementation(async (query) => {
      if (query.to_pos === 5212) throw new Error('not available')
      return { events: [], next_cursor: 0, total: 0 }
    })
    try {
      await renderApp()
      expect(await screen.findByText('Could not load event 5212.')).toBeTruthy()
      expect(screen.getByRole('textbox', { name: 'Search event summary' })).toBeTruthy()
      events.mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
      fireEvent.click(screen.getByRole('button', { name: 'Retry event' }))
      expect(await screen.findByText('No indexed event at position 5212.')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Clear event selection' }))
      expect(new URLSearchParams(location.search).has('event')).toBe(false)
    } finally {
      events.mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    }
  })

  it.each(['complete', 'clear'])(
    'hides an obsolete inspector after a failed rebuild lookup and can %s its retry',
    async (action) => {
      const original = {
        id: 1,
        path: '/data/mysql-bin.000001',
        state: 'ready',
        size: 500,
        last_indexed_offset: 500,
        indexed_at: 'before',
      } as BinlogFile
      const originalEvent = {
        id: 1,
        file_id: 1,
        pos: 126,
        end_pos: 150,
        size: 24,
        ts: 0,
        type_name: 'QUERY',
      } as EventRow
      const replacement = { ...originalEvent, id: 2, type_name: 'TABLE_MAP' }
      const query = { file: 1, from_pos: 126, to_pos: 126, limit: 1 }
      const response = (event: EventRow) => ({ events: [event], next_cursor: 0, total: 1 })
      const events = vi.mocked(api.events)
      const exactLookups = () => events.mock.calls.filter(([params]) => params.to_pos === 126)
      let rebuildFailed = false
      vi.mocked(api.files).mockResolvedValue([original])
      events.mockImplementation(async (params) => {
        if (params.to_pos === 126 && rebuildFailed) throw new Error('event lookup unavailable')
        return response(originalEvent)
      })
      window.history.replaceState(null, '', '/?file=1&tab=events&event=126')
      try {
        await renderApp()
        const inspector = await screen.findByRole('complementary', { name: 'Event inspector' })
        fireEvent.click(within(inspector).getByRole('tab', { name: 'Raw JSON' }))
        expect(exactLookups()).toHaveLength(1)
        rebuildFailed = true
        vi.mocked(api.files).mockResolvedValue([{ ...original, indexed_at: 'after' }])
        act(() =>
          MockEventSource.active.onmessage?.(
            new MessageEvent('message', {
              data: '{"type":"index_done","file_id":1}',
            }),
          ),
        )
        const retry = await screen.findByRole('button', { name: 'Retry event' }, { timeout: 2000 })
        expect(screen.queryByRole('complementary', { name: 'Event inspector' })).toBeNull()
        expect(new URLSearchParams(location.search).get('event')).toBe('126')
        expect(exactLookups()).toHaveLength(2)
        let finishRetry!: (value: ReturnType<typeof response>) => void
        const retryResult = new Promise<ReturnType<typeof response>>((resolve) => {
          finishRetry = resolve
        })
        events.mockImplementation(async (params) => (params.to_pos === 126 ? retryResult : response(originalEvent)))
        fireEvent.click(retry)
        expect(exactLookups()).toEqual([[query], [query], [query]])
        if (action === 'clear') fireEvent.keyDown(window, { key: 'Escape' })
        await act(async () => finishRetry(response(replacement)))
        if (action === 'clear') {
          expect(screen.queryByRole('complementary', { name: 'Event inspector' })).toBeNull()
          expect(new URLSearchParams(location.search).has('event')).toBe(false)
        } else {
          const current = await screen.findByRole('complementary', { name: 'Event inspector' })
          expect(within(current).getByText('TABLE_MAP')).toBeTruthy()
          expect(within(current).getByRole('tab', { name: 'Raw JSON', selected: true })).toBeTruthy()
        }
      } finally {
        events.mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
      }
    },
  )

  it.each(['pointer', 'keyboard', 'reduced motion'])('handles inspector close with %s input', async (mode) => {
    const row = { id: 1, file_id: 1, pos: 126, end_pos: 150, size: 24, ts: 0, type_name: 'QUERY' } as EventRow
    vi.mocked(api.events).mockResolvedValue({ events: [row], next_cursor: 0, total: 1 })
    window.history.replaceState(null, '', '/?file=1&tab=events&event=126')
    const matchMedia = window.matchMedia
    window.matchMedia = (query) => ({
      ...matchMedia(query),
      matches: mode === 'reduced motion' && query === '(prefers-reduced-motion: reduce)',
    })
    try {
      await renderApp()
      const inspector = await screen.findByRole('complementary', { name: 'Event inspector' })
      const panel = inspector.parentElement!
      expect(panel.hasAttribute('data-toggling')).toBe(false)
      panel.getAnimations = vi.fn().mockReturnValue([{}])
      fireEvent.click(within(inspector).getByRole('button', { name: 'Close drawer' }), {
        detail: mode === 'keyboard' ? 0 : 1,
      })
      expect(new URLSearchParams(location.search).has('event')).toBe(false)
      if (mode === 'pointer') {
        expect(inspector.isConnected).toBe(true)
        expect(panel.hasAttribute('inert')).toBe(true)
        expect(panel.getAttribute('data-toggling')).toBe('close')
        fireEvent.keyDown(screen.getByRole('button', { name: 'Settings' }), { key: 'Tab' })
      }
      expect(inspector.isConnected).toBe(false)
    } finally {
      window.matchMedia = matchMedia
      vi.mocked(api.events).mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    }
  })

  it.each([
    ['Filters', false],
    ['Filters', true],
    ['Jump to position', false],
  ])('dismisses %s before Escape can close the inspector (nested popup: %s)', async (name, nested) => {
    const row = { id: 1, file_id: 1, pos: 126, end_pos: 150, size: 24, ts: 0, type_name: 'QUERY' } as EventRow
    vi.mocked(api.events).mockResolvedValue({ events: [row], next_cursor: 0, total: 1 })
    window.history.replaceState(null, '', '/?file=1&tab=events&event=126&type=QUERY')
    try {
      await renderApp()
      await screen.findByRole('complementary', { name: 'Event inspector' })
      const trigger = screen.getByRole('button', { name })
      trigger.focus()
      await userEvent.keyboard('{Enter}')
      if (nested) {
        await userEvent.click(screen.getByRole('button', { name: 'Show Type options' }))
        expect(await screen.findByRole('listbox')).toBeTruthy()
        const type = screen.getByRole('combobox', { name: 'Type' })
        type.focus()
        await userEvent.keyboard('{Escape}')
        await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
        expect(trigger.getAttribute('aria-expanded')).toBe('true')
        expect(screen.getByRole('complementary', { name: 'Event inspector' })).toBeTruthy()
        type.focus()
      } else if (name === 'Jump to position') {
        const input = screen.getByRole('textbox', { name: 'Jump to byte position' })
        await waitFor(() => expect(document.activeElement).toBe(input))
        fireEvent.change(input, { target: { value: '126' } })
        screen.getByRole('button', { name: 'Go to position' }).focus()
      }
      await userEvent.keyboard('{Escape}')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
      expect(screen.getByRole('complementary', { name: 'Event inspector' })).toBeTruthy()
      expect(new URLSearchParams(location.search).get('event')).toBe('126')
      expect(new URLSearchParams(location.search).get('type')).toBe('QUERY')
      expect(screen.getByRole('button', { name: 'Remove QUERY filter' })).toBeTruthy()
      await userEvent.keyboard('{Escape}')
      expect(screen.queryByRole('complementary', { name: 'Event inspector' })).toBeNull()
    } finally {
      vi.mocked(api.events).mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    }
  })

  it('overview tab is selected by default', async () => {
    await renderApp()
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page')
  })

  it('clicking a tab sets aria-selected on that tab', async () => {
    await renderApp()
    const eventsTab = screen.getByRole('link', { name: 'Events' })
    fireEvent.click(eventsTab)
    expect(eventsTab.getAttribute('aria-current')).toBe('page')
    // Overview should now be deselected
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBeNull()
  })

  it('selects only the active view and opens Overview through a dashboard source', async () => {
    await renderApp()
    const nav = within(screen.getByRole('navigation', { name: 'Views' }))
    for (const name of ['Overview', 'Events', 'Transactions', 'Tables', 'Anomalies', 'Schema / DDL', 'Dashboards']) {
      const tab = nav.getByRole('link', { name })
      fireEvent.click(tab)
      expect(nav.getAllByRole('link', { current: 'page' })).toEqual([tab])
    }
    expect(nav.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBeNull()
    fireEvent.click(within(screen.getByRole('group', { name: 'Sources' })).getAllByRole('button')[0])
    expect(nav.getByRole('link', { current: 'page' }).textContent).toContain('Overview')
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
    window.history.replaceState(null, '', '/?file=1')
    await renderApp()
    // Overview tab is active by default; Live switch must not be present
    expect(screen.queryByRole('switch', { name: /follow new events as they are indexed/i })).toBeNull()

    // Switch to Events tab
    const eventsTab = screen.getByRole('link', { name: 'Events' })
    fireEvent.click(eventsTab)

    // Live switch should now appear in the FilterBar
    const switchEl = screen.getByRole('switch', { name: /follow new events as they are indexed/i })
    expect(switchEl).toBeTruthy()
    expect(switchEl.getAttribute('aria-checked')).toBe('false')

    // Toggling the switch updates its state
    fireEvent.click(switchEl)
    expect(switchEl.getAttribute('aria-checked')).toBe('true')
  })

  it('offers a rescan when the initial file list is empty', async () => {
    vi.mocked(api.files).mockResolvedValue([])
    await renderApp()
    expect(screen.getByText('No binlog files found.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Rescan files' }))
    expect(await screen.findByText('Rescan scheduled.')).toBeTruthy()
    expect(api.rescan).toHaveBeenCalledOnce()
  })

  it('clears a stale file link after a successful empty list and never restores it with Back', async () => {
    const stale = '/?file=3&tab=events&event=5212'
    window.history.replaceState(null, '', stale)
    window.history.pushState(null, '', stale)
    vi.mocked(api.files).mockResolvedValue([])
    await renderApp()
    expect(await screen.findByText('No binlog files found.')).toBeTruthy()
    expect(new URLSearchParams(location.search).has('file')).toBe(false)
    expect(new URLSearchParams(location.search).has('event')).toBe(false)
    await act(
      () =>
        new Promise<void>((resolve) => {
          window.addEventListener('popstate', () => resolve(), { once: true })
          history.back()
        }),
    )
    expect(screen.getByText('No binlog files found.')).toBeTruthy()
    expect(new URLSearchParams(location.search).has('file')).toBe(false)
    expect(new URLSearchParams(location.search).has('event')).toBe(false)
  })

  it('opens missing-results Help from Events without clearing the query', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=events&q=example')
    await renderApp()
    fireEvent.click(screen.getByRole('button', { name: 'Help with missing results' }))
    expect(await screen.findByRole('dialog', { name: 'Help' })).toBeTruthy()
    expect(screen.getByText('Missing results', { selector: 'button' })).toBeTruthy()
    expect(new URLSearchParams(location.search).get('q')).toBe('example')
  })

  it('removes an old linked position when search changes without moving focus', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=events&event=5212')
    await renderApp()
    const search = screen.getByRole('textbox', { name: 'Search event summary' })
    search.focus()
    fireEvent.change(search, { target: { value: 'BEGIN' } })
    expect(search).toBe(document.activeElement)
    expect(new URLSearchParams(location.search).get('q')).toBe('BEGIN')
    expect(new URLSearchParams(location.search).has('event')).toBe(false)
  })

  it('refreshes Live events and transaction identity after an SSE reconnect', async () => {
    window.history.replaceState(null, '', '/?file=1&tab=events')
    await renderApp()
    fireEvent.click(screen.getByRole('switch', { name: /follow new events/i }))
    await waitFor(() => expect(api.events).toHaveBeenCalledWith(expect.objectContaining({ file: 1, tail: 500 })))
    vi.mocked(api.events).mockClear()
    vi.mocked(api.txns).mockClear()
    vi.mocked(api.files).mockClear()

    act(() => MockEventSource.active.onopen?.())
    expect(api.events).not.toHaveBeenCalled()
    expect(api.files).not.toHaveBeenCalled()

    act(() => MockEventSource.active.onerror?.(new Event('error')))
    expect(screen.getByText('Index updates reconnecting')).toBeTruthy()
    act(() => MockEventSource.active.onopen?.())
    await waitFor(() => expect(api.events).toHaveBeenCalledWith(expect.objectContaining({ file: 1, tail: 500 })))
    expect(api.txns).toHaveBeenCalledWith(1)
    expect(api.files).toHaveBeenCalledOnce()
    expect(screen.getByText('Index updates connected')).toBeTruthy()
  })

  it.each([false, true])(
    'refreshes a rebuilt file while transaction lookup is unavailable (filter=%s)',
    async (filtered) => {
      const file = { id: 1, path: '/data/mysql-bin.000001', state: 'ready', size: 80, index_revision: 1 } as BinlogFile
      const txn = { id: 14, file_id: 1, start_pos: 4, gtid: 'source:1' } as Txn
      window.history.replaceState(null, '', '/?file=1&tab=events' + (filtered ? '&txn=14' : ''))
      vi.mocked(api.files).mockResolvedValue([file])
      vi.mocked(api.txns).mockResolvedValue([txn])
      vi.mocked(api.events).mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
      try {
        await renderApp()
        vi.mocked(api.events).mockClear()
        vi.mocked(api.files).mockResolvedValue([{ ...file, size: 240, index_revision: 2 }])
        vi.mocked(api.txns).mockRejectedValue(new Error('Transactions unavailable'))
        act(() => {
          MockEventSource.active.onopen?.()
          MockEventSource.active.onerror?.(new Event('error'))
          MockEventSource.active.onopen?.()
        })
        if (filtered) {
          const retry = await screen.findByRole('button', { name: 'Retry transaction filters' })
          expect(screen.queryByText('No events match these filters.')).toBeNull()
          expect(api.events).not.toHaveBeenCalled()
          vi.mocked(api.txns).mockResolvedValue([{ ...txn, id: 24 }])
          fireEvent.click(retry)
          await waitFor(() => expect(api.events).toHaveBeenCalledWith(expect.objectContaining({ txn: '24' })))
          expect(new URLSearchParams(location.search).get('txn')).toBe('24')
        } else {
          await waitFor(() => expect(api.events).toHaveBeenCalledWith(expect.objectContaining({ file: 1 })))
        }
      } finally {
        vi.mocked(api.txns).mockResolvedValue([])
      }
    },
  )

  it('does not pause transaction-filtered events on an append with the same index revision', async () => {
    const file = { id: 1, path: '/data/mysql-bin.000001', state: 'ready', size: 80, index_revision: 4 } as BinlogFile
    const txn = { id: 14, file_id: 1, start_pos: 4, gtid: 'source:1' } as Txn
    window.history.replaceState(null, '', '/?file=1&tab=events&txn=14')
    vi.mocked(api.files).mockResolvedValue([file])
    vi.mocked(api.txns).mockResolvedValue([txn])
    try {
      await renderApp()
      vi.mocked(api.txns).mockClear()
      vi.mocked(api.txns).mockRejectedValue(new Error('Transactions unavailable'))
      vi.mocked(api.files).mockResolvedValue([{ ...file, size: 240, last_indexed_offset: 240 }])
      await act(async () => {
        MockEventSource.active.onopen?.()
        MockEventSource.active.onerror?.(new Event('error'))
        MockEventSource.active.onopen?.()
      })
      await waitFor(() => expect(api.txns).toHaveBeenCalledWith(1))
      expect(screen.queryByRole('button', { name: 'Retry transaction filters' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Remove Txn 1 filter' })).toBeTruthy()
      expect(new URLSearchParams(location.search).get('txn')).toBe('14')
    } finally {
      vi.mocked(api.txns).mockResolvedValue([])
    }
  })

  it('restores transaction filters when Back returns to a file rebuilt in the background', async () => {
    const fileA = { id: 1, path: '/data/a.binlog', state: 'ready', size: 80, index_revision: 1 } as BinlogFile
    const fileB = { ...fileA, id: 2, path: '/data/b.binlog' }
    const txn = { id: 14, file_id: 1, start_pos: 4, gtid: 'source:1' } as Txn
    const originalUrl = '/?file=1&tab=events&txn=14&db=example'
    window.history.replaceState(null, '', originalUrl)
    vi.mocked(api.files).mockResolvedValue([fileA, fileB])
    vi.mocked(api.txns).mockImplementation(async (id) => (id === 1 ? [txn] : []))
    try {
      await renderApp()
      expect(await screen.findByRole('button', { name: 'Remove Txn 1 filter' })).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'b.binlog - ready' }))
      await waitFor(() => expect(new URLSearchParams(location.search).get('file')).toBe('2'))

      vi.mocked(api.files).mockResolvedValue([
        { ...fileA, size: 240, index_revision: 2 },
        { ...fileB, size: 96, index_revision: 2 },
      ])
      vi.mocked(api.txns).mockImplementation(async (id) => (id === 1 ? [{ ...txn, id: 24 }] : []))
      await act(async () => {
        MockEventSource.active.onopen?.()
        MockEventSource.active.onerror?.(new Event('error'))
        MockEventSource.active.onopen?.()
      })

      vi.mocked(api.events).mockClear()
      await act(
        () =>
          new Promise<void>((resolve) => {
            window.addEventListener('popstate', () => resolve(), { once: true })
            history.back()
          }),
      )
      await waitFor(() => expect(new URLSearchParams(location.search).get('txn')).toBe('24'))
      expect(new URLSearchParams(location.search).get('db')).toBe('example')
      expect(api.events).not.toHaveBeenCalledWith(expect.objectContaining({ file: 1, txn: '14' }))
      expect(api.events).toHaveBeenCalledWith(expect.objectContaining({ file: 1, txn: '24' }))
    } finally {
      vi.mocked(api.txns).mockResolvedValue([])
    }
  })

  it('replaces verified transaction IDs after a rebuild without changing the other filters', async () => {
    const oldUrl = '/?file=3&tab=events&txn=14,15,16,90&db=corpus&type=UPDATE_ROWS_V2&event=4791'
    window.history.replaceState(null, '', oldUrl)
    window.history.pushState(null, '', oldUrl)
    const original = {
      id: 3,
      path: '/data/sample.binlog',
      state: 'ready',
      indexed_at: 'before',
      indexed_by_adapter: 'go-mysql',
      last_indexed_offset: 6000,
    } as BinlogFile
    const txn = { id: 14, file_id: 3, start_pos: 4030, gtid: 'source:8' } as Txn
    const nextTxn = { ...txn, id: 15, start_pos: 4907, gtid: 'source:9' }
    const lost = { ...txn, id: 16, start_pos: 5135, gtid: 'source:10' }
    const rebuilt = { ...original, indexed_at: 'after', indexed_by_adapter: 'mysqlbinlog' }
    vi.mocked(api.files).mockResolvedValue([original])
    vi.mocked(api.txns).mockResolvedValue([txn, nextTxn, lost])
    try {
      await renderApp()
      expect(await screen.findByRole('button', { name: 'Remove Txn 1 filter' })).toBeTruthy()
      const entries = history.length
      vi.mocked(api.files).mockResolvedValue([rebuilt])
      vi.mocked(api.txns).mockResolvedValue([
        { ...txn, id: 24 },
        { ...nextTxn, id: 25 },
        { ...lost, id: 26, gtid: 'other:1' },
      ])
      act(() =>
        MockEventSource.active.onmessage?.(
          new MessageEvent('message', {
            data: '{"type":"index_done","file_id":3}',
          }),
        ),
      )
      await waitFor(() => expect(new URLSearchParams(location.search).get('txn')).toBe('24,25,90'), { timeout: 2000 })
      expect(new URLSearchParams(location.search).get('db')).toBe('corpus')
      expect(new URLSearchParams(location.search).get('type')).toBe('UPDATE_ROWS_V2')
      expect(new URLSearchParams(location.search).get('event')).toBe('4791')
      expect(screen.getByText(/a transaction filter was cleared/i)).toBeTruthy()
      expect(history.length).toBe(entries)
      await act(
        () =>
          new Promise<void>((resolve) => {
            window.addEventListener('popstate', () => resolve(), { once: true })
            history.back()
          }),
      )
      await waitFor(() => expect(new URLSearchParams(location.search).get('txn')).toBe('24,25,90'))
    } finally {
      vi.mocked(api.files).mockResolvedValue([])
      vi.mocked(api.txns).mockResolvedValue([])
    }
  })

  it('refreshes the ready Overview after rapid completion for its file only', async () => {
    vi.mocked(api.files).mockResolvedValueOnce([
      {
        id: 1,
        path: '/data/mysql-bin.000001',
        size: 80,
        state: 'ready',
        magic_ok: true,
        indexed_at: '2024-01-01T00:00:00Z',
      } as BinlogFile,
    ])
    await renderApp()
    await screen.findByRole('heading', { name: 'Overview' })
    vi.mocked(api.metrics).mockClear()
    vi.mocked(api.events).mockClear()
    const emit = (fileId: number, type: string) => {
      MockEventSource.active.onmessage?.(
        new MessageEvent('message', { data: JSON.stringify({ type, file_id: fileId }) }),
      )
    }
    await act(async () => emit(2, 'index_done'))
    expect(api.metrics).not.toHaveBeenCalled()
    await act(async () => {
      emit(1, 'index_start')
      emit(1, 'index_done')
      emit(1, 'anomalies_done')
    })
    expect(api.metrics).toHaveBeenCalledExactlyOnceWith(1)
    expect(api.events).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ file: 1, cursor: 0 }))
  })

  it('reloads settings on a fresh open and disables an unchanged save', async () => {
    vi.mocked(api.saveSettings).mockClear()
    await renderApp()
    const trigger = screen.getByRole('button', { name: 'Settings' })
    fireEvent.click(trigger)
    const original = await screen.findByRole('button', { name: 'Save all changes' })
    expect((original as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(original)
    expect(api.saveSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull())
    const settings = await api.settings()
    vi.mocked(api.settings).mockResolvedValueOnce({
      ...settings,
      page_size: 275,
      stream: { ...settings.stream, host: 'updated.local' },
    })
    fireEvent.click(trigger)
    const dialog = await screen.findByRole('dialog', { name: 'Settings' })
    fireEvent.click(await within(dialog).findByRole('tab', { name: 'Display' }))
    const size = within(dialog).getByRole<HTMLInputElement>('textbox', { name: 'Page size' })
    expect(size.value).toBe('275')
    fireEvent.change(size, { target: { value: '325' } })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save all changes' }))
    await waitFor(() =>
      expect(api.saveSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          page_size: 325,
          stream: expect.objectContaining({ host: 'updated.local' }),
        }),
      ),
    )
  })

  it('opens Settings and the separate Architecture dialog', async () => {
    const user = userEvent.setup()
    await renderApp()

    // Switch to Events tab first
    const eventsTab = screen.getByRole('link', { name: 'Events' })
    fireEvent.click(eventsTab)
    expect(eventsTab.getAttribute('aria-current')).toBe('page')

    const settingsBtn = screen.getByRole('button', { name: 'Settings' })

    // Click Settings button
    fireEvent.click(settingsBtn)

    // Modal dialog is displayed
    const modal = await screen.findByRole('dialog', { name: 'Settings' })
    await user.click(within(modal).getByRole('tab', { name: 'Display' }))
    const size = within(modal).getByRole('textbox', { name: 'Page size' })
    await user.clear(size)
    await user.type(size, '250')

    vi.mocked(api.settings).mockClear()
    await user.click(within(modal).getByRole('button', { name: 'Architecture' }))
    const architecture = await screen.findByRole('dialog', { name: 'Architecture' })
    expect(within(architecture).getAllByRole('heading', { name: 'Architecture' })).toHaveLength(1)
    expect(within(architecture).getAllByRole('button', { name: /close architecture/i })).toHaveLength(1)
    await user.keyboard('{Escape}')

    const settings = await screen.findByRole('dialog', { name: 'Settings' })
    await waitFor(() =>
      expect(document.activeElement).toBe(within(settings).getByRole('button', { name: 'Architecture' })),
    )
    expect((within(settings).getByRole('textbox', { name: 'Page size' }) as HTMLInputElement).value).toBe('250')
    expect(api.settings).not.toHaveBeenCalled()
    await user.click(within(settings).getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.getByRole('link', { name: 'Events' }).getAttribute('aria-current')).toBe('page')
  })
})
