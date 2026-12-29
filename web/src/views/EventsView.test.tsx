import { describe, it, expect, beforeEach, vi } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { useState, useEffect } from 'react'
import EventsView from './EventsView'
import { emptyFilters } from '../components/FilterBar'
import { SSEContext, type IndexEvent } from '../lib/sse'
import type { EventRow, Severity } from '../lib/types'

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

// Mock the api module so EventsView's data fetches resolve deterministically.
vi.mock('../lib/api', () => ({
  api: {
    events: vi.fn(() => Promise.resolve({ events: [], next_cursor: 0, total: 0 })),
    tables: vi.fn(() => Promise.resolve([])),
  },
}))

// Pull the mocked api back in so we can assert on the spies.
import { api } from '../lib/api'
const eventsMock = api.events as unknown as ReturnType<typeof vi.fn>
const tablesMock = api.tables as unknown as ReturnType<typeof vi.fn>

const ACTIVE_FILE = 1
const OTHER_FILE = 2

// Stable references: EventsView's `load` callback depends on props.txnIds (and
// other props), so reusing the same object/function identities across rerenders
// prevents spurious refetches that would otherwise come from new `[]`/closures
// on every render.
const STABLE_TXN_IDS: number[] = []
const STABLE_SEVERITY = new Map<number, Severity>()
const noopSelect = (_e: EventRow) => {}
const noopChange = () => {}

function baseProps(fileId = ACTIVE_FILE) {
  return {
    fileId,
    contextFile: <span>Active file</span>,
    txnIds: STABLE_TXN_IDS,
    filters: emptyFilters,
    onFiltersChange: noopChange,
    onChangeTxns: noopChange,
    selectedPos: -1,
    onSelect: noopSelect,
    posSeverity: STABLE_SEVERITY,
  }
}

function EventsViewHarness({ ev, fileId = ACTIVE_FILE }: { ev: IndexEvent | null; fileId?: number }) {
  const [live, setLive] = useState(false)
  const [currentFileId, setCurrentFileId] = useState(fileId)

  useEffect(() => {
    if (fileId !== currentFileId) {
      setCurrentFileId(fileId)
      setLive(false)
    }
  }, [fileId, currentFileId])

  return (
    <div data-theme="dark">
      <SSEContext.Provider value={ev}>
        <EventsView {...baseProps(fileId)} live={live} onToggleLive={setLive} />
      </SSEContext.Provider>
    </div>
  )
}

function wrapEv(ev: IndexEvent | null, fileId = ACTIVE_FILE) {
  return <EventsViewHarness ev={ev} fileId={fileId} />
}

function renderView(ev: IndexEvent | null, fileId = ACTIVE_FILE) {
  return render(wrapEv(ev, fileId))
}

function followButton(): HTMLInputElement {
  return screen.getByRole('switch', { name: /follow|live/i }) as HTMLInputElement
}

// Wait for the initial mount load() to settle so later call-count deltas are
// measured against a stable baseline.
async function settleInitialLoad() {
  await waitFor(() => expect(eventsMock).toHaveBeenCalled())
}

describe('EventsView live mode', () => {
  beforeEach(() => {
    eventsMock.mockClear()
    tablesMock.mockClear()
    // Reset URL so writeUrlState/readUrlState don't leak filters across tests.
    window.history.replaceState(null, '', '/')
  })

  it('1. toggling Follow issues a tail query (tail set, no cursor)', async () => {
    renderView({ type: 'noop', file_id: 0, seq: 0 })
    await settleInitialLoad()

    fireEvent.click(followButton())

    await waitFor(() => {
      const tailCall = eventsMock.mock.calls.find((c) => c[0]?.tail)
      expect(tailCall).toBeTruthy()
    })
    const tailCall = eventsMock.mock.calls.find((c) => c[0]?.tail)
    expect(tailCall![0].tail).toBeTruthy()
    expect(tailCall![0].cursor).toBeUndefined()
  })

  it('shows Retry without a false empty state when the first request fails', async () => {
    eventsMock.mockRejectedValueOnce(new Error('Service unavailable'))
    renderView(null)
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByText('0 transactions')).toBeNull()
    expect(screen.getByText('Transaction count unavailable')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('0 transactions')).toBeTruthy()
    expect(screen.queryByText('No events match these filters.')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  })

  it('distinguishes an empty index from results filtered to zero', async () => {
    const props = { ...baseProps(), live: false, onToggleLive: noopChange }
    const { rerender } = render(<EventsView {...props} />)
    expect(await screen.findByText('No events indexed for this file.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
    rerender(<EventsView {...props} filters={{ ...emptyFilters, q: 'missing' }} />)
    expect(await screen.findByText('No events match these filters.')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: 'Clear filters' }).length).toBeGreaterThan(0)
  })

  it('keeps all columns and the active sort when the inspector opens', async () => {
    const props = { ...baseProps(), timezone: 'local' as const, live: false, onToggleLive: noopChange }
    const { container, rerender } = render(<EventsView {...props} />)
    await screen.findByText('No events indexed for this file.')
    fireEvent.click(screen.getByRole('button', { name: 'Size' }))
    expect(screen.getByText('Sorted by Size · ascending')).toBeTruthy()
    rerender(<EventsView {...props} inspector={<aside>Inspector</aside>} />)
    expect(screen.getAllByRole('columnheader')).toHaveLength(9)
    expect(container.querySelectorAll('colgroup col')).toHaveLength(9)
    expect(screen.getByText('No events indexed for this file.').closest('td')?.colSpan).toBe(9)
    expect(screen.getByRole('columnheader', { name: 'Size' }).getAttribute('aria-sort')).toBe('ascending')
    expect(screen.getByText('Sorted by Size · ascending')).toBeTruthy()
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      '',
      'Position',
      'Time (Local)',
      'Type',
      'Summary',
      'Database / table',
      'Rows',
      'Size',
      'End pos',
    ])
    fireEvent.click(screen.getByRole('button', { name: 'Restore file order' }))
    expect(screen.queryByText(/Sorted by Size/)).toBeNull()
    expect(screen.getByRole('columnheader', { name: 'Size' }).getAttribute('aria-sort')).toBe('none')
  })

  it('shows the actual last event date and opens the file anomalies', async () => {
    const onShowAnomalies = vi.fn()
    eventsMock.mockResolvedValueOnce({
      events: [
        { id: 1, pos: 4, ts: 0, type_name: 'QUERY' },
        { id: 2, pos: 100, ts: Date.UTC(2026, 5, 6, 1) / 1000, type_name: 'QUERY' },
        { id: 3, pos: 200, ts: Date.UTC(2026, 5, 5, 23) / 1000, type_name: 'ROTATE' },
      ],
      total: 3,
      next_cursor: 0,
    })
    const props = { ...baseProps(), live: false, onToggleLive: noopChange, anomalyCount: 4, onShowAnomalies }
    const { rerender } = render(<EventsView {...props} />)
    expect(await screen.findByText('5 Jun 2026 UTC')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '4 anomalies' }))
    expect(onShowAnomalies).toHaveBeenCalledOnce()
    rerender(<EventsView {...props} findingsState={{ status: 'partial' }} />)
    expect(screen.getByRole('button', { name: 'Partial · 4 anomalies' })).toBeTruthy()
    rerender(<EventsView {...props} findingsState={{ status: 'stale', updated_at: '2026-12-28T11:25:00Z' }} />)
    expect(screen.queryByRole('button', { name: /4 anomalies/ })).toBeNull()
    expect(screen.getByText(/2026-12-28/)).toBeTruthy()
    rerender(<EventsView {...props} timezone="local" />)
    expect(screen.getByText(/2026 Local$/)).toBeTruthy()
    rerender(<EventsView {...props} selectedPos={100} />)
    expect(screen.getByText('6 Jun 2026 UTC')).toBeTruthy()
    rerender(<EventsView {...props} selectedPos={100} inspector={<aside aria-label="Inspector" />} />)
    expect(screen.getByText('Selected 100')).toBeTruthy()
    expect(screen.queryByText('6 Jun 2026 UTC')).toBeNull()
    expect(screen.queryByRole('button', { name: '4 anomalies' })).toBeNull()
    rerender(<EventsView {...props} />)
    expect(screen.getByText('5 Jun 2026 UTC')).toBeTruthy()
    expect(screen.getByRole('button', { name: '4 anomalies' })).toBeTruthy()
    eventsMock.mockResolvedValueOnce({
      events: [{ id: 2, pos: 100, ts: Date.UTC(2026, 5, 6, 1) / 1000, type_name: 'QUERY' }],
      total: 1,
      next_cursor: 0,
    })
    rerender(<EventsView {...props} filters={{ ...emptyFilters, types: ['QUERY'] }} />)
    expect(await screen.findByText('Last loaded · 6 Jun 2026 UTC')).toBeTruthy()
  })

  it('explains a selected event outside settled empty filters and clears the explanation', async () => {
    const props = { ...baseProps(), selectedPos: 4791, live: false, onToggleLive: noopChange }
    const filters = { ...emptyFilters, q: 'missing' }
    const { rerender } = render(<EventsView {...props} filters={filters} />)
    expect(await screen.findByText('Event 4791 is outside these filters.')).toBeTruthy()
    rerender(<EventsView {...props} filters={emptyFilters} />)
    await waitFor(() => expect(screen.queryByText('Event 4791 is outside these filters.')).toBeNull())
  })

  it('does not infer exclusion from an incomplete page or a failed request', async () => {
    const props = {
      ...baseProps(),
      selectedPos: 4791,
      filters: { ...emptyFilters, q: 'missing' },
      live: false,
      onToggleLive: noopChange,
    }
    eventsMock.mockResolvedValueOnce({ events: [], total: 1, next_cursor: 10 })
    const { unmount } = render(<EventsView {...props} />)
    await screen.findByText('No events match these filters.')
    expect(screen.queryByText('Event 4791 is outside these filters.')).toBeNull()
    unmount()
    eventsMock.mockRejectedValueOnce(new Error('Unavailable'))
    render(<EventsView {...props} />)
    await screen.findByText('Unavailable')
    expect(screen.queryByText('Event 4791 is outside these filters.')).toBeNull()
  })

  it('keeps results when a live refresh fails but drops them when the filters change', async () => {
    const event = { pos: 24, rows_count: 0, type_name: 'QUERY', summary: 'select' }
    const onOrderedEvents = vi.fn()
    const props = { ...baseProps(), live: true, onToggleLive: noopChange, onOrderedEvents }
    eventsMock.mockResolvedValueOnce({ events: [event], total: 1, next_cursor: 0 })
    const view = (seq: number, query = '') => (
      <SSEContext.Provider value={seq ? { type: 'index_done', file_id: ACTIVE_FILE, seq } : null}>
        <EventsView {...props} filters={query ? { ...emptyFilters, q: query } : emptyFilters} />
      </SSEContext.Provider>
    )
    const { rerender } = render(view(0))
    await waitFor(() => expect(onOrderedEvents).toHaveBeenLastCalledWith([event]))
    eventsMock.mockRejectedValueOnce(new Error('Temporary refresh failure'))
    rerender(view(1))
    expect(await screen.findByText('Temporary refresh failure')).toBeTruthy()
    expect(onOrderedEvents).toHaveBeenLastCalledWith([event])
    eventsMock.mockRejectedValue(new Error('Filtered request failure'))
    try {
      rerender(view(1, 'changed'))
      expect(await screen.findByText('Filtered request failure')).toBeTruthy()
      expect(onOrderedEvents).toHaveBeenLastCalledWith([])
      expect(screen.getByText('Events unavailable')).toBeTruthy()
    } finally {
      eventsMock.mockResolvedValue({ events: [], total: 0, next_cursor: 0 })
    }
  })

  it('reveals a linked event past the first page with adjacent matches', async () => {
    const event = (pos: number) => ({ pos, rows_count: 0, type_name: 'QUERY', summary: 'select' })
    eventsMock.mockImplementation(({ from_pos, to_pos }: { from_pos?: number; to_pos?: number }) => {
      if (from_pos === 100) return Promise.resolve({ events: [event(100), event(110)], next_cursor: 110, total: 4 })
      if (to_pos === 99) return Promise.resolve({ events: [event(90)], next_cursor: 0, total: 2 })
      return Promise.resolve({ events: [event(10)], next_cursor: 10, total: 9 })
    })
    const onOrderedEvents = vi.fn()
    try {
      render(
        <EventsView
          {...baseProps()}
          selectedPos={100}
          pageSize={2}
          live={false}
          onToggleLive={noopChange}
          onOrderedEvents={onOrderedEvents}
        />,
      )
      await waitFor(() => expect(onOrderedEvents).toHaveBeenLastCalledWith([event(90), event(100), event(110)]))
      expect(eventsMock).toHaveBeenCalledWith(expect.objectContaining({ to_pos: 99, tail: 2 }))
      expect(eventsMock).toHaveBeenCalledWith(expect.objectContaining({ from_pos: 100, limit: 2 }))
    } finally {
      eventsMock.mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    }
  })

  it('2. index_done for the active file refetches', async () => {
    const { rerender } = renderView({ type: 'index_done', file_id: ACTIVE_FILE, seq: 1 })
    await settleInitialLoad()

    fireEvent.click(followButton())
    await waitFor(() => expect(eventsMock.mock.calls.some((c) => c[0]?.tail)).toBe(true))
    const before = eventsMock.mock.calls.length

    rerender(wrapEv({ type: 'index_done', file_id: ACTIVE_FILE, seq: 2 }))

    await waitFor(() => expect(eventsMock.mock.calls.length).toBeGreaterThan(before))
  })

  it('3. index_done for a DIFFERENT file does not refetch', async () => {
    const { rerender } = renderView({ type: 'index_done', file_id: ACTIVE_FILE, seq: 1 })
    await settleInitialLoad()

    fireEvent.click(followButton())
    await waitFor(() => expect(eventsMock.mock.calls.some((c) => c[0]?.tail)).toBe(true))
    const before = eventsMock.mock.calls.length

    rerender(wrapEv({ type: 'index_done', file_id: OTHER_FILE, seq: 2 }))

    await new Promise((r) => setTimeout(r, 30))
    expect(eventsMock.mock.calls.length).toBe(before)
  })

  it('4. a non-index_done type does not refetch', async () => {
    const { rerender } = renderView({ type: 'index_done', file_id: ACTIVE_FILE, seq: 1 })
    await settleInitialLoad()

    fireEvent.click(followButton())
    await waitFor(() => expect(eventsMock.mock.calls.some((c) => c[0]?.tail)).toBe(true))
    const before = eventsMock.mock.calls.length

    rerender(wrapEv({ type: 'index_progress', file_id: ACTIVE_FILE, seq: 2 }))

    await new Promise((r) => setTimeout(r, 30))
    expect(eventsMock.mock.calls.length).toBe(before)
  })

  it('5. the same seq does not double-fetch on a repeat rerender', async () => {
    const { rerender } = renderView({ type: 'index_done', file_id: ACTIVE_FILE, seq: 5 })
    await settleInitialLoad()

    fireEvent.click(followButton())
    await waitFor(() => expect(eventsMock.mock.calls.some((c) => c[0]?.tail)).toBe(true))
    const beforeSeq7 = eventsMock.mock.calls.length

    // Deliver a fresh index_done (new object, new seq) for the active file and
    // wait for the refetch. This sets lastHandledSeqRef to 7.
    rerender(wrapEv({ type: 'index_done', file_id: ACTIVE_FILE, seq: 7 }))
    await waitFor(() => expect(eventsMock.mock.calls.length).toBeGreaterThan(beforeSeq7))
    await new Promise((r) => setTimeout(r, 30))
    const afterFirst = eventsMock.mock.calls.length

    // Re-applying the SAME seq via a DIFFERENT object reference forces the
    // context effect to re-run, but the lastHandledSeqRef guard must block the
    // duplicate fetch.
    rerender(wrapEv({ type: 'index_done', file_id: ACTIVE_FILE, seq: 7 }))
    await new Promise((r) => setTimeout(r, 30))
    expect(eventsMock.mock.calls.length).toBe(afterFirst)
  })

  it('6. switching files resets live and does not auto-refetch for the new file', async () => {
    const { rerender } = renderView({ type: 'index_done', file_id: ACTIVE_FILE, seq: 1 })
    await settleInitialLoad()

    fireEvent.click(followButton())
    await waitFor(() => expect(followButton().getAttribute('aria-checked')).toBe('true'))

    // Switch to a new file -> live must reset to off.
    rerender(wrapEv({ type: 'index_done', file_id: OTHER_FILE, seq: 1 }, OTHER_FILE))
    await waitFor(() => expect(followButton().getAttribute('aria-checked')).toBe('false'))

    const before = eventsMock.mock.calls.length
    // An index_done for the new file must NOT auto-refetch since live was reset.
    rerender(wrapEv({ type: 'index_done', file_id: OTHER_FILE, seq: 2 }, OTHER_FILE))
    await new Promise((r) => setTimeout(r, 30))
    // No tail fetch should fire from a stale live state.
    const tailAfter = eventsMock.mock.calls.slice(before).some((c) => c[0]?.tail)
    expect(tailAfter).toBe(false)
  })

  it('requests a next page only once while its cursor is in flight', async () => {
    const first = { pos: 24, rows_count: 0, type_name: 'QUERY', summary: 'select' }
    let finish!: (page: { events: unknown[]; next_cursor: number; total: number }) => void
    eventsMock.mockResolvedValue({ events: [first], next_cursor: 24, total: 2 })
    renderView(null)
    const more = await screen.findByRole('button', { name: /load more/i })
    eventsMock.mockClear()
    eventsMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        }),
    )
    fireEvent.click(more)
    fireEvent.click(more)
    expect(eventsMock).toHaveBeenCalledTimes(1)
    expect((more as HTMLButtonElement).disabled).toBe(true)
    await act(async () => finish({ events: [{ ...first, pos: 25 }], next_cursor: 0, total: 2 }))
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull()
  })

  it('7. the load-more control is absent while live', async () => {
    // next_cursor > 0 so load-more would render when NOT live.
    eventsMock.mockResolvedValue({ events: [], next_cursor: 99, total: 10 })
    renderView({ type: 'noop', file_id: 0, seq: 0 })
    await settleInitialLoad()

    fireEvent.click(followButton())
    await waitFor(() => expect(followButton().getAttribute('aria-checked')).toBe('true'))

    await new Promise((r) => setTimeout(r, 30))
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull()
    // Reset the default for other tests.
    eventsMock.mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
  })
})
