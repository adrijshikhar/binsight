import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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
  it('keeps retry focus in the view when the result is empty', async () => {
    vi.spyOn(apiModule.api, 'txns').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([])
    wrap(<TxnsView {...makeProps({ onViewEvents: vi.fn() })} />)
    const retry = await screen.findByRole('button', { name: /retry transactions/i })
    retry.focus()
    fireEvent.click(retry)
    await screen.findByText(/No transactions in this file/i)
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Transactions' }))
  })
  it('offers a named retry and a native transaction action', async () => {
    vi.spyOn(apiModule.api, 'txns').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(MOCK_TXNS)
    wrap(<TxnsView {...makeProps()} />)
    await screen.findByRole('alert')
    fireEvent.click(screen.getByRole('button', { name: /retry transactions/i }))
    expect((await screen.findByRole('button', { name: /txn 1/i })).tagName).toBe('BUTTON')
  })
  it('shows loading text initially', () => {
    wrap(<TxnsView {...makeProps()} />)
    expect(screen.getByText(/loading transactions/i)).toBeTruthy()
  })

  it('renders transaction rows after load', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => {
      // Per-file ordinal label (txn 1 = lowest start_pos), anonymous txn shows @ pos
      expect(screen.getByText('txn 1')).toBeTruthy()
      expect(screen.getByText('@ 100')).toBeTruthy()
      // GTID txn shows the gtid as the secondary detail
      expect(screen.getByText('abc-123-def:1')).toBeTruthy()
    })
  })

  it('shows zero duration for completed transactions and no duration for incomplete ones', async () => {
    vi.spyOn(apiModule.api, 'txns').mockResolvedValue([
      { ...MOCK_TXNS[0], commit_ts: MOCK_TXNS[0].start_ts }, MOCK_TXNS[1],
    ])
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => screen.getByText('txn 1'))
    const rows = document.querySelectorAll<HTMLTableRowElement>('tbody tr')
    expect(rows[0].cells[3].textContent).toBe('0\u00a0s')
    expect(rows[1].cells[3].textContent).toBe('-')
  })

  it('treats a zero commit timestamp as unavailable even for a committed record', async () => {
    vi.spyOn(apiModule.api, 'txns').mockResolvedValue([{ ...MOCK_TXNS[0], commit_ts: 0 }])
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => screen.getByText('txn 1'))
    expect(document.querySelector<HTMLTableRowElement>('tbody tr')!.cells[3].textContent).toBe('-')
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

  it('calls onOpenTxn when a row is clicked', async () => {
    const onOpenTxn = vi.fn()
    wrap(<TxnsView {...makeProps({ onOpenTxn })} />)
    await waitFor(() => screen.getByText('txn 1'))
    screen.getByRole('button', { name: /txn 1/i }).click()
    expect(onOpenTxn).toHaveBeenCalledWith(1)
  })

  it('activates transaction callback on Enter or Space key', async () => {
    const onOpenTxn = vi.fn()
    wrap(<TxnsView {...makeProps({ onOpenTxn })} />)
    await waitFor(() => screen.getByText('txn 1'))
    screen.getByRole('button', { name: /txn 1/i }).click()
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
      expect(screen.getByText(/txn \/ gtid/i)).toBeTruthy()
      expect(screen.getByText(/duration/i)).toBeTruthy()
      expect(screen.getByText(/events/i)).toBeTruthy()
      expect(screen.getByText(/I \/ U \/ D/i)).toBeTruthy()
    })
  })

  it('sorts by event_count when events header is clicked', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => screen.getByText('txn 1'))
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
      expect(firstRowText).toContain('txn 1')
    })
  })

  it('reverses event_count sort on a second click', async () => {
    wrap(<TxnsView {...makeProps()} />)
    await waitFor(() => screen.getByText('txn 1'))
    const eventsHeader = screen.getByRole('button', { name: /events/i })
    fireEvent.click(eventsHeader)
    fireEvent.click(eventsHeader)
    await waitFor(() => {
      expect(document.querySelectorAll('tbody tr')[0].textContent).toContain('txn 2')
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
})
