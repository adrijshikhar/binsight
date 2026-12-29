import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import OverviewView from './OverviewView'
import * as apiModule from '../lib/api'
import type { BinlogFile, FileMetrics, Txn, TypeCount } from '../lib/types'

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
  vi.spyOn(apiModule.api, 'typeCounts').mockResolvedValue(MOCK_COUNTS)
  vi.spyOn(apiModule.api, 'metrics').mockResolvedValue(MOCK_METRICS)
})

describe('OverviewView', () => {
  it('renders the filename as title', async () => {
    wrap(<OverviewView {...makeProps()} />)
    expect(screen.getByText('mysql-bin.000001')).toBeTruthy()
  })

  it('returns focus to Retry re-index after a failed request and confirms before retrying', async () => {
    const user = userEvent.setup()
    let fail!: (error: Error) => void
    const rebuild = vi
      .spyOn(apiModule.api, 'reindex')
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject
        }),
      )
      .mockResolvedValue(undefined)
    wrap(<OverviewView {...makeProps()} />)
    screen.getByRole('button', { name: 'Re-index' }).focus()
    await user.keyboard('{Enter}')
    const dialog = await screen.findByRole('dialog')
    within(dialog).getByRole('button', { name: 'Re-index' }).focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Scheduling...', busy: true }).disabled).toBe(true)
    expect(rebuild).toHaveBeenCalledOnce()
    await act(async () => fail(new Error('Offline')))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry re-index' }))
    await user.keyboard('{Enter}')
    const retry = await screen.findByRole('dialog')
    expect(rebuild).toHaveBeenCalledOnce()
    within(retry).getByRole('button', { name: 'Re-index' }).focus()
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('button', { name: 'Re-index scheduled' })).toBeTruthy()
    expect(rebuild).toHaveBeenCalledTimes(2)
  })

  it('shows re-index button', () => {
    wrap(<OverviewView {...makeProps()} />)
    expect(screen.getByRole('button', { name: /re-index/i })).toBeTruthy()
  })

  it('shows a persisted re-index error and offers recovery on initial load', async () => {
    const error = 'Could not read binlog.index'
    wrap(<OverviewView {...makeProps({ file: { ...MOCK_FILE, state: 'error', error } })} />)
    expect(await screen.findByText(error)).toBeTruthy()
    const retry = screen.getByRole<HTMLButtonElement>('button', { name: 'Retry re-index' })
    expect(retry.disabled).toBe(false)
  })

  it('holds a pending re-index until the current file revision changes and refreshes chart and metrics', async () => {
    const user = userEvent.setup()
    const rebuild = vi.spyOn(apiModule.api, 'reindex').mockResolvedValue(undefined)
    const events = vi.spyOn(apiModule.api, 'events').mockResolvedValue({ events: [], total: 0, next_cursor: 0 })
    const props = makeProps()
    const view = wrap(<OverviewView {...props} indexRevision={1} />)
    await user.click(screen.getByRole('button', { name: 'Re-index' }))
    const confirmation = await screen.findByRole('dialog', { name: 'Re-index this file?' })
    expect(within(confirmation).getByText('mysql-bin.000001')).toBeTruthy()
    const cancel = within(confirmation).getByRole('button', { name: 'Cancel' })
    await waitFor(() => expect(document.activeElement).toBe(cancel))
    expect(rebuild).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(rebuild).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Re-index' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(rebuild).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Re-index' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Re-index' }))
    const pending = (await screen.findByRole('button', { name: 'Re-index scheduled' })) as HTMLButtonElement
    expect(pending.disabled).toBe(true)
    expect(pending.getAttribute('aria-busy')).toBe('true')
    await user.click(pending)
    expect(rebuild).toHaveBeenCalledOnce()
    view.rerender(<OverviewView {...props} indexRevision={2} />)
    await waitFor(() => expect(apiModule.api.metrics).toHaveBeenCalledTimes(2))
    expect(events).toHaveBeenCalledTimes(2)
    expect((screen.getByRole('button', { name: 'Re-index' }) as HTMLButtonElement).disabled).toBe(false)
  })

  it('can retry a scheduled re-index that fails without changing the index timestamp', async () => {
    const user = userEvent.setup()
    const rebuild = vi.spyOn(apiModule.api, 'reindex').mockResolvedValue(undefined)
    const props = makeProps()
    const view = wrap(<OverviewView {...props} indexRevision={1} />)
    await user.click(screen.getByRole('button', { name: 'Re-index' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Re-index' }))
    expect(((await screen.findByRole('button', { name: 'Re-index scheduled' })) as HTMLButtonElement).disabled).toBe(
      true,
    )

    const failed = { ...props.file, state: 'error' as const, error: 'Could not read binlog.index' }
    view.rerender(<OverviewView {...props} file={failed} indexRevision={1} />)
    expect(await screen.findByText(failed.error)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Retry re-index' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Re-index' }))
    expect(await screen.findByRole('button', { name: 'Re-index scheduled' })).toBeTruthy()
    expect(screen.queryByText(failed.error)).toBeNull()
    view.rerender(<OverviewView {...props} file={failed} indexRevision={2} />)
    expect(screen.getByRole('button', { name: 'Retry re-index' })).toBeTruthy()
    expect(rebuild).toHaveBeenCalledTimes(2)
  })

  it('summarizes indexed counts, file size, and the event timestamp under Overview', async () => {
    wrap(<OverviewView {...makeProps()} />)
    expect((await screen.findByText(/7 events.*1 transaction.*1.0 KB.*UTC/)).textContent).toContain('14 Nov 2023')
  })

  it('asks for confirmation when re-indexing from the empty Events state', async () => {
    const user = userEvent.setup()
    const rebuild = vi.spyOn(apiModule.api, 'reindex').mockResolvedValue(undefined)
    vi.spyOn(apiModule.api, 'typeCounts').mockResolvedValue([])
    vi.spyOn(apiModule.api, 'metrics').mockResolvedValue({ ...MOCK_METRICS, events: 0 })
    wrap(<OverviewView {...makeProps()} />)
    await user.click(await screen.findByRole('button', { name: 're-index now' }))
    const confirmation = await screen.findByRole('dialog', { name: 'Re-index this file?' })
    expect(within(confirmation).getByText('mysql-bin.000001')).toBeTruthy()
    expect(rebuild).not.toHaveBeenCalled()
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
    expect(screen.getByRole('heading', { name: 'Anomalies 1' })).toBeTruthy()
  })

  it('opens Anomalies from the keyboard with View all', async () => {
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
    const user = userEvent.setup()
    wrap(<OverviewView {...makeProps({ anomalies: [anomaly], onShowAnomalies })} />)
    const all = screen.getByRole('button', { name: 'View all' })
    all.focus()
    await user.keyboard('{Enter}')
    expect(onShowAnomalies).toHaveBeenCalledOnce()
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
    // Without a verified ordinal, retain the actual indexed identity.
    const txnRows = paper?.querySelectorAll('tbody tr')
    const targetRow = Array.from(txnRows || []).find(
      (row) => row.textContent?.includes('Transaction ID 1') && row.textContent?.includes('5'),
    )
    expect(targetRow).toBeTruthy()
    await user.click(targetRow!)
    expect(onOpenTxn).toHaveBeenCalledWith(1)
  })

  it('shows metrics cards after load', async () => {
    wrap(<OverviewView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText('time span')).toBeTruthy()
      expect(screen.getByText('decode')).toBeTruthy()
      expect(screen.getByText(/0\.1 events\/s.*over recorded span/)).toBeTruthy()
    })
  })

  it('labels event 463 by its full-file transaction ordinal', async () => {
    const txns = [
      { file_id: 1, id: 8, start_pos: 384, gtid: 'source:2' },
      { file_id: 1, id: 7, start_pos: 157, gtid: 'source:1' },
    ] as Txn[]
    const requests = vi.spyOn(apiModule.api, 'txns').mockResolvedValue(txns)
    vi.spyOn(apiModule.api, 'metrics').mockResolvedValue({
      ...MOCK_METRICS,
      largest_events: [{ ...MOCK_METRICS.largest_events[0], pos: 463, txn_id: 8 }],
    })
    try {
      wrap(<OverviewView {...makeProps()} />)
      const event = await screen.findByText('463')
      await waitFor(() => expect(event.closest('tr')?.textContent).toContain('Txn 2'))
      expect(requests).toHaveBeenCalledOnce()
    } finally {
      requests.mockRestore()
    }
  })

  it('explains a single recorded timestamp without inventing a rate', async () => {
    vi.spyOn(apiModule.api, 'metrics').mockResolvedValue({
      ...MOCK_METRICS,
      events: 43,
      last_ts: MOCK_METRICS.first_ts,
      span_sec: 0,
      events_per_sec: 43,
    })
    wrap(<OverviewView {...makeProps()} />)
    expect(await screen.findByText('One recorded timestamp')).toBeTruthy()
    expect(screen.queryByText(/43\.0\/s/)).toBeNull()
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
    expect(await screen.findByText('network error')).toBeTruthy()
    expect(screen.getByText('Event type breakdown unavailable.')).toBeTruthy()
    expect(screen.queryByText('total', { exact: true })).toBeNull()
  })

  it('offers retry in Row mutations when only metrics fail, with the independent event view available', async () => {
    const user = userEvent.setup()
    vi.spyOn(apiModule.api, 'metrics').mockRejectedValueOnce(new Error('metrics offline'))
    wrap(<OverviewView {...makeProps()} />)
    const section = (await screen.findByText('metrics offline')).closest('section')!
    expect(within(section).getByRole('heading', { name: 'Row mutations' })).toBeTruthy()
    await user.click(within(section).getByRole('button', { name: 'Retry' }))
    expect(await within(section).findByText('10 row changes')).toBeTruthy()
  })

  it('distinguishes unavailable, stale, clean and recovered findings', async () => {
    const retry = vi.fn()
    const user = userEvent.setup()
    const props = makeProps()
    const anomaly = {
      id: 1,
      file_id: 1,
      event_pos: 5212,
      detector: 'schema_churn',
      severity: 'high' as const,
      metric: 1,
      threshold: 1,
      message: 'DDL alongside DML: TRUNCATE TABLE types_all',
      detail_json: '{}',
    }
    const { rerender } = wrap(<OverviewView {...props} findingsState={{ status: 'error' }} onRetryFindings={retry} />)
    expect(screen.queryByText(/No anomalies detected/)).toBeNull()
    const unavailable = screen.getByText('Findings unavailable')
    await user.click(within(unavailable.closest('section')!).getByRole('button', { name: 'Retry' }))
    expect(retry).toHaveBeenCalledOnce()
    rerender(<OverviewView {...props} anomalies={[anomaly]} findingsState={{ status: 'partial' }} />)
    expect(screen.getByText('Partial results · 1')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Anomalies 1' })).toBeNull()
    rerender(
      <OverviewView
        {...props}
        anomalies={[anomaly]}
        findingsState={{ status: 'stale', error: 'offline', updated_at: '2026-12-28T11:25:00Z' }}
      />,
    )
    expect(screen.getByText(/2026-12-28/)).toBeTruthy()
    expect(screen.getByText('Previously loaded findings')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Open event 5212' })).toBeTruthy()
    rerender(<OverviewView {...props} findingsState={{ status: 'ready' }} />)
    expect(screen.getByText('No anomalies detected in this binlog.')).toBeTruthy()
    rerender(<OverviewView {...props} anomalies={[anomaly]} findingsState={{ status: 'ready' }} />)
    expect(screen.queryByText('Previously loaded findings')).toBeNull()
    expect(screen.getByText('high')).toBeTruthy()
  })

  it('shows zero bytes when the indexed byte total is known', async () => {
    vi.spyOn(apiModule.api, 'metrics').mockResolvedValue({
      ...MOCK_METRICS,
      by_type: [{ type_name: 'QUERY', events: 2, bytes: 0 }],
    })
    wrap(<OverviewView {...makeProps()} />)
    expect((await screen.findByText('QUERY')).closest('tr')?.textContent).toContain('0 B')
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
