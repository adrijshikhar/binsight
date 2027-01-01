import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import AnomaliesView from './AnomaliesView'
import * as apiModule from '../lib/api'
import type { Anomaly } from '../lib/types'

function wrap(ui: React.ReactElement) {
  return render(ui)
}

const MOCK_ANOMALIES: Anomaly[] = [
  {
    id: 1,
    file_id: 1,
    detector: 'huge_txn_rows',
    severity: 'high',
    txn_id: 14,
    metric: 5000,
    threshold: 1000,
    message: 'Transaction has too many rows',
    detail_json: '{}',
  },
  {
    id: 2,
    file_id: 1,
    detector: 'pos_wrap',
    severity: 'critical',
    event_pos: 100,
    metric: 0,
    threshold: 0,
    message: 'Position wrapped',
    detail_json: '{}',
  },
]

function makeProps(overrides = {}) {
  return {
    fileId: 1,
    onOpenTxn: vi.fn(),
    onOpenEvent: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  vi.spyOn(apiModule.api, 'findings').mockResolvedValue({ status: 'ready', version: 'v1', values: MOCK_ANOMALIES })
})

describe('AnomaliesView', () => {
  it('shows loading text initially', () => {
    wrap(<AnomaliesView {...makeProps()} />)
    expect(screen.getByText(/loading findings/i)).toBeTruthy()
  })

  it('renders anomaly rows after load', async () => {
    wrap(<AnomaliesView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText('huge_txn_rows')).toBeTruthy()
      expect(screen.getByText('pos_wrap')).toBeTruthy()
    })
  })

  it('shows severity badges with data-severity', async () => {
    wrap(<AnomaliesView {...makeProps()} />)
    await waitFor(() => {
      const badges = document.querySelectorAll('[data-slot="badge"]')
      expect(badges.length).toBe(2)
      expect(badges[0].getAttribute('data-severity')).toBe('high')
      expect(badges[1].getAttribute('data-severity')).toBe('critical')
    })
  })

  it('shows txn link for anomalies with txn_id', async () => {
    wrap(<AnomaliesView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText('Transaction ID 14')).toBeTruthy()
    })
  })

  it('shows event pos link for anomalies with event_pos', async () => {
    wrap(<AnomaliesView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText('@ 100')).toBeTruthy()
    })
  })

  it('calls onOpenTxn when txn link is clicked', async () => {
    const onOpenTxn = vi.fn()
    wrap(<AnomaliesView {...makeProps({ onOpenTxn })} />)
    await waitFor(() => screen.getByText('Transaction ID 14'))
    screen.getByText('Transaction ID 14').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onOpenTxn).toHaveBeenCalledExactlyOnceWith(14)
  })

  it('activates txn link on keyboard Enter key', async () => {
    const onOpenTxn = vi.fn()
    wrap(<AnomaliesView {...makeProps({ onOpenTxn, transactionOrdinals: new Map([[14, 8]]) })} />)
    const link = await screen.findByRole('button', { name: 'Txn 8' })
    link.focus()
    await userEvent.keyboard('{Enter}')
    expect(onOpenTxn).toHaveBeenCalledExactlyOnceWith(14)
  })

  it('reveals the untouched finding, table and applicable metric on first focus', async () => {
    const message = '  Long evidence\n  with preserved trailing space  '
    vi.spyOn(apiModule.api, 'findings').mockResolvedValue({
      status: 'ready',
      version: 'v1',
      values: [{ ...MOCK_ANOMALIES[0], message, db_name: 'archive', table_name: 'orders' }],
    })
    wrap(<AnomaliesView {...makeProps()} />)
    const cell = await screen.findByRole('cell', { name: /long evidence/i })
    await act(async () => cell.focus())
    const tooltip = await screen.findByRole('tooltip')
    expect(tooltip.textContent).toContain(message)
    expect(tooltip.textContent).toContain('archive.orders')
    expect(tooltip.textContent).toMatch(/Observed 5000 rows.*Threshold 1000 rows/)
  })

  it('calls onOpenEvent when event link is clicked', async () => {
    const onOpenEvent = vi.fn()
    wrap(<AnomaliesView {...makeProps({ onOpenEvent })} />)
    await waitFor(() => screen.getByText('@ 100'))
    screen.getByText('@ 100').dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(onOpenEvent).toHaveBeenCalledWith(100, true)
  })

  it('activates event link on keyboard Space key', async () => {
    const onOpenEvent = vi.fn()
    wrap(<AnomaliesView {...makeProps({ onOpenEvent })} />)
    await waitFor(() => screen.getByText('@ 100'))
    const link = screen.getByRole('button', { name: '@ 100' })
    link.focus()
    await userEvent.keyboard(' ')
    expect(onOpenEvent).toHaveBeenCalledWith(100, true)
  })

  it('labels partial findings without reporting a clean file when no rows remain', () => {
    const props = { ...makeProps(), findingsState: { status: 'partial' as const, error: 'One rule failed' } }
    const { rerender } = wrap(<AnomaliesView {...props} findings={MOCK_ANOMALIES} />)
    expect(screen.getByText('Partial results · 2')).toBeTruthy()
    expect(screen.getByText(/One rule failed/)).toBeTruthy()
    rerender(<AnomaliesView {...props} findings={[]} />)
    expect(screen.getByText('Partial results')).toBeTruthy()
    expect(screen.queryByText(/No anomalies detected|0 findings/)).toBeNull()
  })

  it('shows empty state when no anomalies', async () => {
    vi.spyOn(apiModule.api, 'findings').mockResolvedValue({ status: 'ready', version: 'v1', values: [] })
    wrap(<AnomaliesView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText(/No anomalies detected/i)).toBeTruthy()
    })
  })

  it('shows error alert on API failure', async () => {
    vi.spyOn(apiModule.api, 'findings').mockRejectedValue(new Error('fail'))
    wrap(<AnomaliesView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Retry findings' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Run detection' })).toBeTruthy()
    })
  })

  it('shows severity filter select', () => {
    wrap(<AnomaliesView {...makeProps()} />)
    expect(screen.getByRole('combobox').textContent).toContain('All severities')
  })

  it.each([false, true])('restores lost detection focus and respects a move to Severity (%s)', async (moved) => {
    const user = userEvent.setup()
    let fail!: (error: Error) => void
    const detect = vi
      .spyOn(apiModule.api, 'detect')
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          fail = reject
        }),
      )
      .mockResolvedValue(undefined)
    wrap(<AnomaliesView {...makeProps()} />)
    const run = screen.getByRole<HTMLButtonElement>('button', { name: 'Run detection' })
    run.focus()
    // jsdom keeps focus when a button becomes disabled.
    run.addEventListener('click', () => run.blur(), { once: true })
    await user.keyboard('{Enter}')
    expect(run.disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Detecting...', busy: true })).toBe(run)
    expect(detect).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(document.body)
    const severity = screen.getByRole('combobox', { name: 'Severity' })
    if (moved) severity.focus()
    await act(async () => fail(new Error('Offline')))
    expect(screen.getByRole('button', { name: 'Retry detection', busy: false, description: /Offline/ })).toBe(run)
    expect(screen.getByRole('alert').textContent).toContain('Showing previous results.')
    expect(screen.queryByRole('button', { name: /^(Run detection|Retry)$/ })).toBeNull()
    expect(document.activeElement).toBe(moved ? severity : run)
    if (!moved) {
      await user.keyboard('{Enter}')
      expect(detect).toHaveBeenCalledTimes(2)
      expect(screen.queryByRole('alert')).toBeNull()
      expect(run.disabled).toBe(false)
      expect(screen.getByRole('button', { name: 'Run detection' })).toBe(run)
    }
  })

  it('shows re-run detection button', () => {
    wrap(<AnomaliesView {...makeProps()} />)
    expect(screen.getByRole('button', { name: /run detection/i })).toBeTruthy()
  })

  it('preserves high and critical severity on rows', async () => {
    wrap(<AnomaliesView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText('huge_txn_rows')).toBeTruthy()
    })
    const rows = screen.getAllByRole('row')
    expect(rows[1].getAttribute('data-severity')).toMatch(/high|critical/)
    expect(rows[2].getAttribute('data-severity')).toMatch(/high|critical/)
  })
})
