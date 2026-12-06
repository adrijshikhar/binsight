import { describe, it, expect, beforeEach, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, useEffect, useRef } from 'react'
import EventsView from './EventsView'
import { createIndexEventBus, IndexEventBusContext, type IndexEvent } from '../lib/sse'
import type { EventRow, Severity } from '../lib/types'
import { emptyFilters } from '../components/FilterBar'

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

// jsdom doesn't implement ResizeObserver - Mantine's SegmentedControl/FloatingIndicator needs it.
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

const displayPreferences = { timezone: 'utc', page_size: 123, ready: true }
vi.mock('../lib/displayPreferences', () => ({ useDisplayPreferences: () => displayPreferences }))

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
const STABLE_FILTERS = { ...emptyFilters, types: ['QUERY'], q: 'restored' }
const STABLE_TXN_IDS: number[] = []
const STABLE_SEVERITY = new Map<number, Severity>()
const noopSelect = (_e: EventRow) => {}
const noopRemoveTxn = (_id: number) => {}

function baseProps(fileId = ACTIVE_FILE) {
  return {
    fileId,
    txnIds: STABLE_TXN_IDS,
    filters: STABLE_FILTERS,
    onFiltersChange: vi.fn(),
    selectedPos: -1,
    onSelect: noopSelect,
    posSeverity: STABLE_SEVERITY,
    onRemoveTxn: noopRemoveTxn,
  }
}

const eventBus = createIndexEventBus()

function EventsViewHarness({ ev, fileId = ACTIVE_FILE }: { ev: IndexEvent | null; fileId?: number }) {
  const [live, setLive] = useState(false)
  const [currentFileId, setCurrentFileId] = useState(fileId)

  useEffect(() => {
    if (fileId !== currentFileId) {
      setCurrentFileId(fileId)
      setLive(false)
    }
  }, [fileId, currentFileId])

  const lastSeq = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (ev && ev.seq !== lastSeq.current) { lastSeq.current = ev.seq; eventBus.publish(ev) }
  }, [ev])

  return (
    <div data-theme="dark">
      <IndexEventBusContext.Provider value={eventBus}>
        <EventsView {...baseProps(fileId)} live={live} onToggleLive={setLive} />
      </IndexEventBusContext.Provider>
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
    eventsMock.mockReset().mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    tablesMock.mockClear()
    displayPreferences.timezone = 'utc'
    displayPreferences.page_size = 123
    displayPreferences.ready = true
    // Reset URL so writeUrlState/readUrlState don't leak filters across tests.
    window.history.replaceState(null, '', '/')
  })

  it('starts with controlled filters and the saved page size in normal and live requests', async () => {
    renderView(null)
    await settleInitialLoad()
    expect(eventsMock.mock.calls[0][0]).toMatchObject({ type: 'QUERY', q: 'restored', limit: 123 })
    fireEvent.click(followButton())
    await waitFor(() => expect(eventsMock.mock.calls.some((c) => c[0]?.tail === 123)).toBe(true))
  })

  it('waits for saved preferences before requesting events', async () => {
    displayPreferences.ready = false
    const view = renderView(null)
    expect(eventsMock).not.toHaveBeenCalled()
    displayPreferences.ready = true
    view.rerender(wrapEv(null))
    await waitFor(() => expect(eventsMock.mock.calls[0][0].limit).toBe(123))
  })

  it('does not reload events when only the saved clock changes', async () => {
    const view = renderView(null)
    await settleInitialLoad()
    const calls = eventsMock.mock.calls.length
    displayPreferences.timezone = 'local'
    view.rerender(wrapEv(null))
    expect(eventsMock).toHaveBeenCalledTimes(calls)
  })

  it('debounces search changes without delaying the initial restored query', async () => {
    const props = baseProps()
    const view = render(<EventsView {...props} live={false} onToggleLive={() => {}} />)
    await settleInitialLoad()
    expect(eventsMock.mock.calls[0][0].q).toBe('restored')
    view.rerender(<EventsView {...props} filters={{ ...STABLE_FILTERS, q: 'a' }} live={false} onToggleLive={() => {}} />)
    view.rerender(<EventsView {...props} filters={{ ...STABLE_FILTERS, q: 'ab' }} live={false} onToggleLive={() => {}} />)
    expect(eventsMock.mock.calls.some((call) => call[0].q === 'a')).toBe(false)
    await waitFor(() => expect(eventsMock.mock.calls.some((call) => call[0].q === 'ab')).toBe(true))
    expect(eventsMock.mock.calls.some((call) => call[0].q === 'a')).toBe(false)
  })

  it('seeks an externally selected event beyond the loaded page', async () => {
    const props = { ...baseProps(), selectedPos: 9000 }
    render(<EventsView {...props} live={false} onToggleLive={() => {}} />)
    await waitFor(() => expect(eventsMock.mock.calls.some((call) => call[0].from_pos === 9000)).toBe(true))
  })

  it('aborts an obsolete request on file change', async () => {
    eventsMock.mockImplementation(() => new Promise(() => {}))
    const view = renderView(null, ACTIVE_FILE)
    await settleInitialLoad()
    expect(screen.queryByText('0 events')).toBeNull()
    const signal = eventsMock.mock.calls[0][1] as AbortSignal
    expect(signal).toBeInstanceOf(AbortSignal)
    view.rerender(wrapEv(null, OTHER_FILE))
    expect(signal.aborted).toBe(true)
  })

  it.each(['success', 'error'])('shows loading when switching from populated file until %s', async (outcome) => {
    let resolve!: (page: object) => void
    let reject!: (error: Error) => void
    eventsMock.mockResolvedValueOnce({ events: [{ pos: 4, txn_id: 0, rows_count: 0, type_name: 'QUERY' }], next_cursor: 0, total: 1 })
    eventsMock.mockImplementationOnce(() => new Promise((ok, fail) => { resolve = ok; reject = fail }))
    const view = renderView(null, ACTIVE_FILE)
    expect(await screen.findByText('1 event')).toBeTruthy()
    view.rerender(wrapEv(null, OTHER_FILE))
    await waitFor(() => expect(eventsMock.mock.calls.some((call) => call[0].file === OTHER_FILE)).toBe(true))
    expect(screen.getByLabelText('Events table').getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByText('1 event')).toBeNull()
    expect(screen.queryByText('0 events')).toBeNull()
    expect(screen.queryByText(/No events match/)).toBeNull()
    if (outcome === 'success') {
      await act(async () => resolve({ events: [], next_cursor: 0, total: 0 }))
      expect(await screen.findByText('0 events')).toBeTruthy()
      expect(screen.getByText(/No events match/)).toBeTruthy()
    } else {
      await act(async () => reject(new Error('offline')))
      expect((await screen.findByRole('alert')).textContent).toContain('offline')
      expect(screen.queryByText('0 events')).toBeNull()
      expect(screen.queryByText(/No events match/)).toBeNull()
    }
    expect(screen.queryByText('1 event')).toBeNull()
  })

  it('keeps existing rows visible during a same-file refresh', async () => {
    let resolve!: (page: object) => void
    eventsMock.mockResolvedValueOnce({ events: [{ pos: 4, txn_id: 0, rows_count: 0, type_name: 'QUERY' }], next_cursor: 0, total: 1 })
    eventsMock.mockImplementationOnce(() => new Promise((ok) => { resolve = ok }))
    const props = baseProps()
    const view = render(<EventsView {...props} live={false} onToggleLive={() => {}} />)
    expect(await screen.findByText('1 event')).toBeTruthy()
    view.rerender(<EventsView {...props} filters={{ ...STABLE_FILTERS, types: ['XID'] }} live={false} onToggleLive={() => {}} />)
    expect(screen.getByLabelText('Events table').getAttribute('aria-busy')).toBe('false')
    expect(screen.getByText('1 event')).toBeTruthy()
    await act(async () => resolve({ events: [], next_cursor: 0, total: 0 }))
    expect(await screen.findByText('0 events')).toBeTruthy()
  })

  it('keeps transaction filter context without a leading separator while total is unavailable', async () => {
    let resolve!: (page: object) => void
    eventsMock.mockImplementationOnce(() => new Promise((ok) => { resolve = ok }))
    render(<EventsView {...baseProps()} txnIds={[42]} live={false} onToggleLive={() => {}} />)
    expect(screen.getByText('1 txn filter').textContent).toBe('1 txn filter')
    await act(async () => resolve({ events: [], next_cursor: 0, total: 0 }))
    expect(await screen.findByText('0 events · 1 txn filter')).toBeTruthy()
  })

  it('retries an append at its failed cursor without losing the loaded count', async () => {
    eventsMock.mockResolvedValueOnce({ events: [{ pos: 4, txn_id: 0, rows_count: 0, type_name: 'QUERY' }], next_cursor: 42, total: 2 })
      .mockRejectedValueOnce(new Error('page unavailable'))
      .mockResolvedValueOnce({ events: [{ pos: 8, txn_id: 0, rows_count: 0, type_name: 'QUERY' }], next_cursor: 99, total: 2 })
    renderView(null)
    fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    expect((await screen.findByRole('alert')).textContent).toContain('page unavailable')
    expect(screen.getByText('2 events')).toBeTruthy()
    const retry = screen.getByRole('button', { name: 'Retry loading more events' })
    retry.focus()
    await userEvent.keyboard('{Enter}')
    expect(document.activeElement).toBe(screen.getByLabelText('Events table'))
    await waitFor(() => expect(eventsMock.mock.calls.filter((call) => call[0].cursor === 42)).toHaveLength(2))
    expect(await screen.findByRole('button', { name: /Load more \(2 \/ 2\)/i })).toBeTruthy()
  })

  it('retries a failed initial read without showing an empty state', async () => {
    eventsMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ events: [], next_cursor: 0, total: 0 })
    renderView(null)
    expect((await screen.findByRole('alert')).textContent).toContain('Could not load events: offline')
    expect(screen.queryByText(/No events match/)).toBeNull()
    expect(screen.queryByText('0 events')).toBeNull()
    const retry = screen.getByRole('button', { name: 'Retry loading events' })
    retry.focus()
    await userEvent.keyboard('{Enter}')
    expect(document.activeElement).toBe(screen.getByLabelText('Events table'))
    await waitFor(() => expect(eventsMock).toHaveBeenCalledTimes(2))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not move focus to the table after pointer retry', async () => {
    eventsMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ events: [], next_cursor: 0, total: 0 })
    renderView(null)
    await userEvent.click(await screen.findByRole('button', { name: 'Retry loading events' }))
    expect(document.activeElement).not.toBe(screen.getByLabelText('Events table'))
  })

  it('offers a relevant empty action and restores search focus when clearing filters', async () => {
    const props = baseProps()
    const view = render(<EventsView {...props} live={false} onToggleLive={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /clear filters/i }))
    expect(props.onFiltersChange).toHaveBeenCalledWith(emptyFilters)
    expect(document.activeElement).toBe(screen.getByLabelText('Search event summary'))
    view.rerender(<EventsView {...props} filters={emptyFilters} live={false} onToggleLive={() => {}} />)
    expect(await screen.findByText('No events in this file.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /clear filters/i })).toBeNull()
  })

  it('requests a cursor only once while its page is pending', async () => {
    eventsMock.mockResolvedValueOnce({ events: [], next_cursor: 42, total: 2 })
    eventsMock.mockImplementationOnce(() => new Promise(() => {}))
    renderView(null)
    const button = await screen.findByRole('button', { name: /load more/i })
    fireEvent.click(button)
    fireEvent.click(button)
    expect(eventsMock.mock.calls.filter((c) => c[0].cursor === 42)).toHaveLength(1)
  })

  it('does not unlock a newer append when an obsolete append settles', async () => {
    let finishOld!: (page: object) => void
    eventsMock.mockResolvedValueOnce({ events: [], next_cursor: 42, total: 2 })
    eventsMock.mockImplementationOnce(() => new Promise((resolve) => { finishOld = resolve }))
    eventsMock.mockResolvedValueOnce({ events: [], next_cursor: 42, total: 2 })
    eventsMock.mockImplementationOnce(() => new Promise(() => {}))
    const props = baseProps()
    const view = render(<EventsView {...props} live={false} onToggleLive={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    view.rerender(<EventsView {...props} filters={{ ...STABLE_FILTERS, types: ['XID'] }} live={false} onToggleLive={() => {}} />)
    const button = await screen.findByRole('button', { name: /load more/i })
    fireEvent.click(button)
    await act(async () => { finishOld({ events: [], next_cursor: 0, total: 2 }) })
    fireEvent.click(button)
    expect(eventsMock.mock.calls.filter((call) => call[0].cursor === 42)).toHaveLength(2)
  })

  it('does not use an old cursor while replacement filters are loading', async () => {
    eventsMock.mockResolvedValueOnce({ events: [], next_cursor: 42, total: 2 })
    eventsMock.mockImplementationOnce(() => new Promise(() => {}))
    const props = baseProps()
    const view = render(<EventsView {...props} live={false} onToggleLive={() => {}} />)
    await screen.findByRole('button', { name: /load more/i })
    view.rerender(<EventsView {...props} filters={{ ...STABLE_FILTERS, types: ['XID'] }} live={false} onToggleLive={() => {}} />)
    expect(screen.queryByRole('button', { name: /load more/i })).toBeNull()
    expect(eventsMock.mock.calls.some((call) => call[0].cursor === 42)).toBe(false)
  })

  it('keeps a sought position anchored during a later live refresh', async () => {
    const props = { ...baseProps(), selectedPos: 9000 }
    const view = render(<EventsView {...props} live={false} onToggleLive={() => {}} />)
    await waitFor(() => expect(eventsMock.mock.calls.some((call) => call[0].from_pos === 9000)).toBe(true))
    view.rerender(<EventsView {...props} live onToggleLive={() => {}} />)
    await waitFor(() => expect(eventsMock.mock.calls[eventsMock.mock.calls.length - 1]?.[0].from_pos).toBe(9000))
  })

  it('ignores an old file response after switching files', async () => {
    let resolveOld!: (page: object) => void
    eventsMock.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
    const view = renderView(null, ACTIVE_FILE)
    await settleInitialLoad()
    view.rerender(wrapEv(null, OTHER_FILE))
    await waitFor(() => expect(eventsMock.mock.calls.some((c) => c[0].file === OTHER_FILE)).toBe(true))
    await act(async () => { resolveOld({ events: [], next_cursor: 0, total: 9876 }) })
    expect(screen.queryByText(/9876/)).toBeNull()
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


describe('Events count labels', () => {
  it('uses singular event for a single result', async () => {
    eventsMock.mockReset().mockResolvedValue({ events: [], next_cursor: 0, total: 1 })
    renderView(null)
    expect(await screen.findByText('1 event')).toBeTruthy()
    eventsMock.mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
  })
})

describe('EventsView shortcut boundaries', () => {
  it('ignores shortcuts with modifiers and while a modal or popup is open', async () => {
    renderView(null)
    await settleInitialLoad()
    const flat = screen.getByRole('radio', { name: 'Flat' })
    const grouped = screen.getByRole('radio', { name: 'Grouped' })
    expect(grouped.getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(window, { key: 't', ctrlKey: true })
    expect(grouped.getAttribute('aria-checked')).toBe('true')
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    fireEvent.keyDown(window, { key: 't' })
    expect(grouped.getAttribute('aria-checked')).toBe('true')
    dialog.remove()
    fireEvent.keyDown(window, { key: 't' })
    expect(flat.getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(document.body, { key: '/' })
    expect(document.activeElement).toBe(screen.getByLabelText('Search event summary'))
    const jump = screen.getByLabelText('Jump to byte position')
    jump.focus()
    fireEvent.keyDown(jump, { key: '/' })
    expect(document.activeElement).toBe(jump)
  })
  it('keeps slash available while a nonmodal toast is open', async () => {
    renderView(null)
    await settleInitialLoad()
    const toast = document.createElement('div')
    toast.setAttribute('role', 'dialog')
    toast.setAttribute('aria-modal', 'false')
    document.body.append(toast)
    fireEvent.keyDown(document.body, { key: '/' })
    expect(document.activeElement).toBe(screen.getByLabelText('Search event summary'))
    toast.remove()
  })
  it('closes the inspector with Escape only when no modal is open', async () => {
    const close = vi.fn()
    render(<IndexEventBusContext.Provider value={eventBus}><EventsView {...baseProps()} selectedPos={4} onCloseInspector={close} live={false} onToggleLive={() => {}} /></IndexEventBusContext.Provider>)
    await settleInitialLoad()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    document.body.append(dialog)
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(close).not.toHaveBeenCalled()
    dialog.remove()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(close).toHaveBeenCalledTimes(1)
  })

})
