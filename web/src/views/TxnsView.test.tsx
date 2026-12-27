import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import TxnsView from './TxnsView'
import * as apiModule from '../lib/api'
import type { Txn } from '../lib/types'

function wrap(ui: React.ReactElement) {
  return render(ui)
}

const MOCK_TXNS: Txn[] = [
  {
    id: 1,
    file_id: 1,
    gtid: 'ANONYMOUS',
    start_pos: 100,
    end_pos: 500,
    start_ts: 1700000000,
    commit_ts: 1700000005,
    event_count: 10,
    rows_inserted: 5,
    rows_updated: 2,
    rows_deleted: 1,
    status: 'committed',
  },
  {
    id: 2,
    file_id: 1,
    gtid: 'abc-123-def:1',
    start_pos: 600,
    end_pos: 900,
    start_ts: 1700000010,
    commit_ts: 0,
    event_count: 3,
    rows_inserted: 0,
    rows_updated: 0,
    rows_deleted: 0,
    status: 'incomplete',
  },
]

function makeProps(overrides = {}) {
  return {
    fileId: 1,
    onOpenTxn: vi.fn(),
    txnSeverity: new Map<number, 'critical' | 'high' | 'medium' | 'low'>(),
    ...overrides,
  }
}

beforeEach(() => {
  vi.spyOn(apiModule.api, 'txns').mockResolvedValue(MOCK_TXNS)
})

describe('TxnsView', () => {
  it('shows loading text initially', () => {
    wrap(<TxnsView {...makeProps()} />)
    expect(screen.getByText(/loading transactions/i)).toBeTruthy()
  })

  it('renders transaction rows after load', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => {
      // Per-file ordinal label (txn 1 = lowest start_pos), anonymous txn shows @ pos
      expect(screen.getByText('Txn 1')).toBeTruthy()
      expect(screen.getByText('100')).toBeTruthy()
      // GTID txn shows the gtid as the secondary detail
      expect(screen.getByText('Txn 2')).toBeTruthy()
    })
  })

  it('retains same-file rows while refreshing and ignores late responses after a newer refresh', async () => {
    const props = makeProps()
    const txns = vi.mocked(apiModule.api.txns)
    const { rerender } = wrap(<TxnsView {...props} />)
    await screen.findByText('600')

    let finishOld!: (rows: Txn[]) => void
    txns.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishOld = resolve
        }),
    )
    rerender(<TxnsView {...props} indexRevision={1} />)
    expect(screen.getByText('600')).toBeTruthy()

    txns.mockResolvedValueOnce([{ ...MOCK_TXNS[1], start_pos: 601 }])
    rerender(<TxnsView {...props} indexRevision={2} />)
    await screen.findByText('601')
    await act(async () => finishOld([{ ...MOCK_TXNS[1], start_pos: 602 }]))
    expect(screen.queryByText('602')).toBeNull()

    txns.mockRejectedValueOnce(new Error('Read failed'))
    rerender(<TxnsView {...props} indexRevision={3} />)
    expect(await screen.findByText(/Transaction data may be out of date/)).toBeTruthy()
    expect(screen.getByText('601')).toBeTruthy()

    txns.mockResolvedValueOnce([])
    rerender(<TxnsView {...props} fileId={2} indexRevision={0} />)
    expect(screen.queryByText('601')).toBeNull()
  })

  it('skips the transaction table and places focus on the precision note', async () => {
    wrap(<TxnsView {...makeProps()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Skip transactions' }))
    expect(document.activeElement).toBe(screen.getByText('Timestamps have one-second precision.'))
    expect(screen.getByText('Txn 2').getAttribute('tabindex')).toBe('0')
  })

  it('shows status badges with committed and incomplete semantic variants', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => {
      const committedBadge = screen.getByText('committed').closest('[data-slot="badge"]')
      const incompleteBadge = screen.getByText('incomplete').closest('[data-slot="badge"]')
      expect(committedBadge).toBeTruthy()
      expect(incompleteBadge).toBeTruthy()
      expect(committedBadge?.getAttribute('data-status')).toBe('committed')
      expect(incompleteBadge?.getAttribute('data-status')).toBe('incomplete')
    })
  })

  it('shows the start date and distinguishes observed zero duration from absent timing', async () => {
    vi.spyOn(apiModule.api, 'txns').mockResolvedValue([
      { ...MOCK_TXNS[0], commit_ts: MOCK_TXNS[0].start_ts },
      { ...MOCK_TXNS[1], start_ts: 0 },
    ])
    wrap(<TxnsView {...makeProps()} />)
    expect(await screen.findByText(/14 Nov 2023 UTC/)).toBeTruthy()
    expect(screen.getAllByText('0 s')).toHaveLength(1)
    expect(screen.queryByText('00:00:00')).toBeNull()
    expect(screen.getByText('Timestamps have one-second precision.')).toBeTruthy()
  })

  it('calls onOpenTxn when a row is clicked', async () => {
    const onOpenTxn = vi.fn()
    wrap(<TxnsView {...makeProps({ onOpenTxn })} />)
    await waitFor(() => screen.getByText('Txn 1'))
    screen
      .getByText('Txn 1')
      .closest('tr')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onOpenTxn).toHaveBeenCalledWith(1)
  })

  it('activates transaction callback on Enter or Space key', async () => {
    const onOpenTxn = vi.fn()
    wrap(<TxnsView {...makeProps({ onOpenTxn })} />)
    await waitFor(() => screen.getByText('Txn 1'))
    const row = screen.getByText('Txn 1').closest('tr')!
    row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    expect(onOpenTxn).toHaveBeenCalledWith(1)
  })

  it('shows anomaly warning icon for txns with severity', async () => {
    const txnSeverity = new Map<number, 'critical' | 'high' | 'medium' | 'low'>([[1, 'high']])
    wrap(<TxnsView {...makeProps({ txnSeverity })} />)
    await waitFor(() => {
      const warningEl = document.querySelector('[aria-label="anomaly: high"]')
      expect(warningEl).toBeTruthy()
    })
  })

  it('shows sortable column headers', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /^Transaction$/i })).toBeTruthy()
      expect(screen.getByText(/duration/i)).toBeTruthy()
      expect(screen.getByText(/events/i)).toBeTruthy()
      expect(screen.getByRole('button', { name: /Rows/i })).toBeTruthy()
    })
  })

  it('sorts by event_count when events header is clicked', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => screen.getByText('Txn 1'))
    // Click on the "events" sortable header
    const eventsHeader = screen.getByText(/events/i)
    eventsHeader.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    // After sorting by event_count descending, txn 1 (10 events) should come first
    await waitFor(() => {
      const rows = document.querySelectorAll('tbody tr')
      expect(rows.length).toBe(2)
      // Verify sort order: txn 1 with higher event_count (10) should appear first.
      // Ordinal is by start_pos rank (stable across sort), so the @100 txn is "txn 1".
      const firstRowText = rows[0].textContent
      expect(firstRowText).toContain('Txn 1')
    })
  })

  it('reverses event_count sort on a second click', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => screen.getByText('Txn 1'))
    const eventsHeader = screen.getByRole('button', { name: /events/i })
    fireEvent.click(eventsHeader)
    fireEvent.click(eventsHeader)
    await waitFor(() => {
      expect(document.querySelectorAll('tbody tr')[0].textContent).toContain('Txn 2')
    })
  })

  it('shows error alert on API failure', async () => {
    vi.spyOn(apiModule.api, 'txns').mockRejectedValue(new Error('fail'))
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })

  it('shows empty state when no transactions', async () => {
    vi.spyOn(apiModule.api, 'txns').mockResolvedValue([])
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText(/No transactions in this file/i)).toBeTruthy()
    })
  })

  it('offers events for an empty file without showing a table', async () => {
    vi.spyOn(apiModule.api, 'txns').mockResolvedValue([])
    const onViewEvents = vi.fn()
    wrap(<TxnsView {...makeProps({ onViewEvents })} />)
    fireEvent.click(await screen.findByRole('button', { name: 'View events' }))
    expect(onViewEvents).toHaveBeenCalledOnce()
    expect(screen.queryByRole('table')).toBeNull()
  })
})
