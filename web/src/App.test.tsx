import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from './App'
import { ColorSchemeProvider } from './lib/colorScheme'
import { api } from './lib/api'
import type { BinlogFile, Txn } from './lib/types'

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
class MockEventSource {
  static active: MockEventSource
  onopen: (() => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  constructor() {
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
    anomalies: vi.fn(() => Promise.resolve([])),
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
    vi.mocked(api.anomalies).mockRejectedValueOnce(new Error('Findings service unavailable'))
    window.history.replaceState(null, '', '/?file=1&tab=anomalies')
    await renderApp()
    expect(await screen.findByText('Findings unavailable')).toBeTruthy()
    expect(screen.queryByText('No anomalies detected for this file.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Retry findings' }))
    expect(await screen.findByText('No anomalies detected for this file.')).toBeTruthy()
  })

  it('renders the 6 data tabs', async () => {
    await renderApp()
    const rail = screen.getByRole('navigation', { name: 'Views' })
    const tabs = within(rail).getAllByRole('link')
    expect(tabs).toHaveLength(6)
    const labels = tabs.map((t) => t.textContent)
    expect(labels).toContain('Overview')
    expect(labels).toContain('Events')
    expect(labels).toContain('Transactions')
    expect(labels).toContain('Tables')
    expect(labels).toContain('Anomalies')
    expect(labels).toContain('Schema / DDL')
  })

  it('places Settings in the rail and keeps Help before the theme control', async () => {
    await renderApp()
    const rail = screen.getByRole('complementary', { name: 'Workspace sidebar' })
    expect(within(rail).getByRole('button', { name: 'Settings' })).toBeTruthy()
    const workspaceActions = screen.getByRole('group', { name: 'Workspace actions' })
    const buttons = within(workspaceActions).getAllByRole('button')
    expect(buttons.map((button) => button.getAttribute('aria-label'))).toEqual(['Help', 'Switch to light theme'])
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
    vi.mocked(api.anomalies).mockResolvedValueOnce([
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
    ])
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
    vi.mocked(api.anomalies).mockResolvedValueOnce([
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
    ])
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

  it('clicking each tab updates aria-selected correctly', async () => {
    await renderApp()
    const tabs = within(screen.getByRole('navigation', { name: 'Views' })).getAllByRole('link')
    for (const tab of tabs) {
      fireEvent.click(tab)
      expect(tab.getAttribute('aria-current')).toBe('page')
      // All others should be false
      for (const other of tabs) {
        if (other !== tab) {
          expect(other.getAttribute('aria-current')).toBeNull()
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

  it('opens Settings and the separate Architecture dialog', async () => {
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
    expect(modal).toBeTruthy()

    fireEvent.click(await within(modal).findByRole('button', { name: /architecture/i }))
    expect(await screen.findByRole('dialog', { name: 'Architecture' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Close architecture' }))

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('link', { name: 'Events' }).getAttribute('aria-current')).toBe('page')
  })
})
