import { act, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { createIndexEventBus, IndexEventBusContext } from '../lib/sse'
import TxnsView from './TxnsView'
import TablesView from './TablesView'
import SchemaView from './SchemaView'
import type { Txn } from '../lib/types'

describe('indexed data freshness', () => {
  it('keeps same-file rows while refreshing and ignores older responses', async () => {
    const txn: Txn = { id: 1, file_id: 1, gtid: 'first', start_pos: 10, end_pos: 20, start_ts: 0, commit_ts: 0, event_count: 1, rows_inserted: 0, rows_updated: 0, rows_deleted: 0, status: 'committed' }
    let old!: (value: Txn[]) => void
    let latest!: (value: Txn[]) => void
    vi.spyOn(api, 'txns').mockResolvedValueOnce([txn]).mockImplementationOnce(() => new Promise((resolve) => { old = resolve })).mockImplementationOnce(() => new Promise((resolve) => { latest = resolve }))
    const bus = createIndexEventBus()
    render(<IndexEventBusContext.Provider value={bus}><TxnsView fileId={1} onOpenTxn={() => {}} txnSeverity={new Map()} /></IndexEventBusContext.Provider>)
    await screen.findByText('first')
    act(() => bus.publish({ type: 'index_done', file_id: 1 }))
    expect(screen.getByText('first')).toBeTruthy()
    act(() => bus.publish({ type: 'index_done', file_id: 1 }))
    await act(async () => latest([{ ...txn, gtid: 'new' }]))
    await act(async () => old([{ ...txn, gtid: 'stale' }]))
    expect(screen.getByText('new')).toBeTruthy()
    expect(screen.queryByText('stale')).toBeNull()
  })
  it('refreshes transactions, tables and QUERY events only for the active file', async () => {
    const txns = vi.spyOn(api, 'txns').mockResolvedValue([])
    const tables = vi.spyOn(api, 'tables').mockResolvedValue([])
    const events = vi.spyOn(api, 'events').mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    const bus = createIndexEventBus()
    const view = render(<IndexEventBusContext.Provider value={bus}>
      <TxnsView fileId={1} onOpenTxn={() => {}} txnSeverity={new Map()} />
      <TablesView fileId={1} onOpenTable={() => {}} />
      <SchemaView fileId={1} onOpenEvent={() => {}} />
    </IndexEventBusContext.Provider>)
    await waitFor(() => expect(events).toHaveBeenCalledTimes(1))
    act(() => { bus.publish({ type: 'index_done', file_id: 2 }); bus.publish({ type: 'anomalies_done', file_id: 1 }); bus.publish({ type: 'index_progress', file_id: 1 }) })
    expect([txns.mock.calls.length, tables.mock.calls.length, events.mock.calls.length]).toEqual([1, 1, 1])
    act(() => bus.publish({ type: 'index_done', file_id: 1 }))
    await waitFor(() => expect([txns.mock.calls.length, tables.mock.calls.length, events.mock.calls.length]).toEqual([2, 2, 2]))
    act(() => bus.reconcile())
    await waitFor(() => expect([txns.mock.calls.length, tables.mock.calls.length, events.mock.calls.length]).toEqual([3, 3, 3]))
    view.unmount()
    act(() => bus.reconcile())
    expect(events).toHaveBeenCalledTimes(3)
  })
})
