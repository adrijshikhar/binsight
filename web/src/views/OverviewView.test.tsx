import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import OverviewView from './OverviewView'
import * as apiModule from '../lib/api'
import { createIndexEventBus, IndexEventBusContext } from '../lib/sse'
import type { BinlogFile, FileMetrics, TypeCount } from '../lib/types'

const chartRender = vi.hoisted(() => vi.fn())
vi.mock('../components/MetricsCharts', async () => {
  const { memo } = await import('react')
  return { default: memo((props: unknown) => { chartRender(props); return <div data-testid="charts" /> }) }
})

function wrap(ui: React.ReactElement) {
  return render(ui)
}

const MOCK_FILE: BinlogFile = {
  id: 1,
  path: '/data/mysql-bin.000001',
  size: 1024,
  magic_ok: true,
  format_version: 4,
  server_version: '8.0.28',
  checksum_algo: 'CRC32',
  indexed_by_adapter: 'gomysql',
  adapter_version: '1.0',
  last_indexed_offset: 1024,
  indexed_at: '2024-01-01T00:00:00Z',
  state: 'ready',
  error: '',
}

const MOCK_COUNTS: TypeCount[] = [
  { type_name: 'WRITE_ROWS_V2', count: 5, rows_total: 10 },
  { type_name: 'QUERY', count: 2, rows_total: 0 },
]

const MOCK_METRICS: FileMetrics = {
  events: 7,
  event_size: { min: 50, avg: 100, max: 200, total: 700 },
  first_ts: 1700000000,
  last_ts: 1700000060,
  span_sec: 60,
  events_per_sec: 0.12,
  bytes_per_sec: 11.7,
  txns: {
    count: 1,
    events: { min: 5, avg: 5, max: 5, total: 5 },
    duration_sec: { min: 1, avg: 1, max: 1, total: 1 },
    rows: { min: 10, avg: 10, max: 10, total: 10 },
  },
  decode: { full: 7, partial: 0, none: 0, errors: 0 },
  by_type: [{ type_name: 'WRITE_ROWS_V2', events: 5, bytes: 500 }],
  largest_events: [{ pos: 100, size: 200, ts: 1700000010, type_name: 'WRITE_ROWS_V2', txn_id: 1 }],
  largest_txns: [{ id: 1, events: 5, rows: 10, gtid: 'ANONYMOUS' }],
  series: [],
}

function makeProps(overrides = {}) {
  return {
    file: MOCK_FILE,
    onOpenType: vi.fn(),
    onOpenEvent: vi.fn(),
    onOpenTxn: vi.fn(),
    anomalies: [],
    onShowAnomalies: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  chartRender.mockClear()
  vi.spyOn(apiModule.api, 'typeCounts').mockResolvedValue(MOCK_COUNTS)
  vi.spyOn(apiModule.api, 'metrics').mockResolvedValue(MOCK_METRICS)
})

describe('OverviewView', () => {
  it('does not claim no anomalies or row mutations while data is pending or failed', async () => {
    vi.spyOn(apiModule.api, 'typeCounts').mockImplementation(() => new Promise(() => {}))
    const { rerender } = wrap(<OverviewView {...makeProps({ anomaliesLoading: true })} />)
    expect(screen.queryByText(/No anomalies detected/)).toBeNull()
    expect(screen.queryByText(/No row mutation events/)).toBeNull()
    expect(screen.getByText('Loading event counts…')).toBeTruthy()
    rerender(<OverviewView {...makeProps({ anomaliesError: 'offline', onRetryAnomalies: vi.fn() })} />)
    expect(screen.getByRole('button', { name: 'Retry anomalies' })).toBeTruthy()
    expect(screen.queryByText(/No anomalies detected/)).toBeNull()
  })

  it('reports count and metric failures separately without claiming empty data', async () => {
    vi.spyOn(apiModule.api, 'typeCounts').mockRejectedValue(new Error('counts offline'))
    vi.spyOn(apiModule.api, 'metrics').mockRejectedValue(new Error('metrics offline'))
    wrap(<OverviewView {...makeProps()} />)
    expect(await screen.findByRole('button', { name: 'Retry event counts' })).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Retry metrics' })).toBeTruthy()
    expect(screen.queryByText(/No row mutation events/)).toBeNull()
  })

  it('renders successful metrics even if event counts fail', async () => {
    vi.spyOn(apiModule.api, 'typeCounts').mockRejectedValue(new Error('counts offline'))
    wrap(<OverviewView {...makeProps()} />)
    expect(await screen.findByText('Time span')).toBeTruthy()
    expect(await screen.findByRole('button', { name: 'Retry event counts' })).toBeTruthy()
    expect(screen.queryByText(/No row mutation events/)).toBeNull()
  })

  it('returns focus to row mutations after a successful count retry', async () => {
    vi.spyOn(apiModule.api, 'typeCounts').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(MOCK_COUNTS)
    wrap(<OverviewView {...makeProps()} />)
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Retry event counts' }))
    await waitFor(() => expect(document.activeElement?.textContent).toBe('Row mutations'))
  })

  it('ignores a previous file count failure after switching files', async () => {
    let fail!: (error: Error) => void
    vi.spyOn(apiModule.api, 'typeCounts').mockImplementationOnce(() => new Promise((_, reject) => { fail = reject })).mockResolvedValue(MOCK_COUNTS)
    const { rerender } = wrap(<OverviewView {...makeProps()} />)
    rerender(<OverviewView {...makeProps({ file: { ...MOCK_FILE, id: 2 } })} />)
    await screen.findByText('Row mutations')
    fail(new Error('old file failed'))
    await waitFor(() => expect(screen.queryByText(/old file failed/)).toBeNull())
  })
  it('refreshes on selected index completion without clearing existing metrics', async () => {
    const bus = createIndexEventBus()
    let resolveRefresh!: (value: FileMetrics) => void
    vi.mocked(apiModule.api.metrics).mockResolvedValueOnce(MOCK_METRICS).mockImplementationOnce(() => new Promise((resolve) => { resolveRefresh = resolve }))
    wrap(<IndexEventBusContext.Provider value={bus}><OverviewView {...makeProps()} /></IndexEventBusContext.Provider>)
    await screen.findByText('Largest transactions by event count')
    act(() => bus.publish({ type: 'index_done', file_id: 2 }))
    expect(apiModule.api.metrics).toHaveBeenCalledTimes(1)
    act(() => bus.publish({ type: 'anomalies_done', file_id: 1 }))
    expect(apiModule.api.metrics).toHaveBeenCalledTimes(1)
    act(() => bus.publish({ type: 'index_done', file_id: 1 }))
    await waitFor(() => expect(apiModule.api.metrics).toHaveBeenCalledTimes(2))
    expect(screen.getByText('Largest transactions by event count')).toBeTruthy()
    await act(async () => resolveRefresh({ ...MOCK_METRICS, events: 8 }))
    expect(screen.getByText('8')).toBeTruthy()
    act(() => bus.reconcile())
    await waitFor(() => expect(apiModule.api.metrics).toHaveBeenCalledTimes(3))
  })

  it('keeps chart props stable when refresh data is unchanged', async () => {
    const bus = createIndexEventBus()
    const { rerender } = wrap(<IndexEventBusContext.Provider value={bus}><OverviewView {...makeProps()} /></IndexEventBusContext.Provider>)
    await screen.findByTestId('charts')
    const renderCount = chartRender.mock.calls.length
    vi.mocked(apiModule.api.metrics).mockResolvedValueOnce(JSON.parse(JSON.stringify(MOCK_METRICS)))
    vi.mocked(apiModule.api.typeCounts).mockResolvedValueOnce(JSON.parse(JSON.stringify(MOCK_COUNTS)))
    act(() => bus.publish({ type: 'index_done', file_id: 1 }))
    await waitFor(() => expect(apiModule.api.metrics).toHaveBeenCalledTimes(2))
    await act(async () => {})
    rerender(<IndexEventBusContext.Provider value={bus}><OverviewView {...makeProps()} /></IndexEventBusContext.Provider>)
    expect(chartRender).toHaveBeenCalledTimes(renderCount)
  })

  it('renders the filename as title', async () => {
    wrap(<OverviewView {...makeProps()} />)
    expect(screen.getByRole('heading', { level: 1, name: 'mysql-bin.000001' })).toBeTruthy()
  })

  it('shows re-index button', () => {
    wrap(<OverviewView {...makeProps()} />)
    expect(screen.getByRole('button', { name: /re-index/i })).toBeTruthy()
  })

  it('prevents duplicate re-index requests and offers retry after failure', async () => {
    let reject!: (reason: Error) => void
    const reindex = vi.spyOn(apiModule.api, 'reindex').mockImplementation(() => new Promise((_, fail) => { reject = fail }))
    const user = userEvent.setup()
    wrap(<OverviewView {...makeProps()} />)
    const button = screen.getByRole('button', { name: /re-index/i })
    await user.click(button)
    await user.click(button)
    expect(reindex).toHaveBeenCalledTimes(1)
    expect(button).toHaveProperty('disabled', true)
    reject(new Error('unavailable'))
    expect(await screen.findByRole('button', { name: /retry re-index/i })).toBeTruthy()
  })

  it('shows file metadata rows', async () => {
    wrap(<OverviewView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText('Path')).toBeTruthy()
      expect(screen.getByText('State')).toBeTruthy()
    })
  })

  it('shows anomaly count', () => {
    const anomaly = {
      id: 1,
      file_id: 1,
      detector: 'huge_txn_rows',
      severity: 'high' as const,
      metric: 5000,
      threshold: 1000,
      message: 'too many rows',
      detail_json: '{}',
    }
    wrap(<OverviewView {...makeProps({ anomalies: [anomaly] })} />)
    expect(screen.getByText(/Anomalies: 1/)).toBeTruthy()
  })

  it('calls onShowAnomalies when anomaly strip is clicked', async () => {
    const onShowAnomalies = vi.fn()
    const anomaly = {
      id: 1,
      file_id: 1,
      detector: 'huge_txn_rows',
      severity: 'high' as const,
      metric: 5000,
      threshold: 1000,
      message: 'too many rows',
      detail_json: '{}',
    }
    const { container } = wrap(<OverviewView {...makeProps({ anomalies: [anomaly], onShowAnomalies })} />)
    const strip = container.querySelector('[role="button"]')
    strip?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onShowAnomalies).toHaveBeenCalled()
  })

  it('opens the event behind an anomaly', async () => {
    const onOpenEvent = vi.fn()
    const anomaly = { id: 1, file_id: 1, detector: 'large_event', severity: 'high' as const, metric: 1, threshold: 1, message: 'large', detail_json: '{}', event_pos: 4294967297 }
    wrap(<OverviewView {...makeProps({ anomalies: [anomaly], onOpenEvent })} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /large_event: event @ 4294967297/i }))
    expect(onOpenEvent).toHaveBeenCalledWith(4294967297)
  })

  it('calls onOpenEvent when a row in largest events panel is clicked', async () => {
    const user = userEvent.setup()
    const onOpenEvent = vi.fn()
    wrap(<OverviewView {...makeProps({ onOpenEvent })} />)
    // Wait for the event row to be rendered (look for the offset value 100)
    const eventRow = await screen.findByText('100')
    await user.click(eventRow.closest('tr')!)
    expect(onOpenEvent).toHaveBeenCalledWith(100)
  })

  it('calls onOpenTxn when a row in largest transactions panel is clicked', async () => {
    const user = userEvent.setup()
    const onOpenTxn = vi.fn()
    wrap(<OverviewView {...makeProps({ onOpenTxn })} />)
    // Wait for the txn panel header to appear
    await screen.findByText('Largest transactions by event count')
    // Scope the click to the transaction breakdown, not the event breakdown.
    const headerText = screen.getByText('Largest transactions by event count')
    const paper = headerText.closest('[data-slot="breakdown-panel"]')
    expect(paper).toBeTruthy()
    // Within that paper, find the row with #1 and events=5
    const txnRows = paper?.querySelectorAll('tbody tr')
    const targetRow = Array.from(txnRows || []).find(
      (row) => row.textContent?.includes('#1') && row.textContent?.includes('5'),
    )
    expect(targetRow).toBeTruthy()
    await user.click(targetRow!)
    expect(onOpenTxn).toHaveBeenCalledWith(1)
  })

  it('shows metrics cards after load', async () => {
    wrap(<OverviewView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText('Time span')).toBeTruthy()
      expect(screen.getByText('Decode')).toBeTruthy()
    })
  })

  it('retains same-file metrics during refresh but never displays them for a different file', async () => {
    const { rerender } = wrap(<OverviewView {...makeProps()} />)
    await screen.findByText('Time span')
    vi.spyOn(apiModule.api, 'metrics').mockImplementation(() => new Promise(() => {}))
    rerender(<OverviewView {...makeProps({ file: { ...MOCK_FILE, state: 'indexing' } })} />)
    expect(screen.getByText('Time span')).toBeTruthy()
    rerender(<OverviewView {...makeProps({ file: { ...MOCK_FILE, id: 2, path: '/other.bin' } })} />)
    expect(screen.queryByText('Time span')).toBeNull()
    expect(screen.getByLabelText('Loading metrics')).toBeTruthy()
  })

  it('shows event types table after load', async () => {
    wrap(<OverviewView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getAllByText('WRITE_ROWS_V2').length).toBeGreaterThan(0)
      expect(screen.getByText('QUERY')).toBeTruthy()
    })
  })

  it('shows error alert on API failure', async () => {
    vi.spyOn(apiModule.api, 'typeCounts').mockRejectedValue(new Error('network error'))
    vi.spyOn(apiModule.api, 'metrics').mockRejectedValue(new Error('network error'))
    wrap(<OverviewView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })

  it('calls onOpenType when a ROW event type row is clicked', async () => {
    const onOpenType = vi.fn()
    wrap(<OverviewView {...makeProps({ onOpenType })} />)
    await waitFor(() => screen.getAllByText('WRITE_ROWS_V2').length > 0)
    const cells = screen.getAllByText('WRITE_ROWS_V2')
    // Find the one in the event-types table (last occurrence is in the breakdown table)
    const cell = cells[cells.length - 1]
    cell.closest('tr')?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onOpenType).toHaveBeenCalledWith('WRITE_ROWS_V2')
  })
})
