import { describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import EventsView from './EventsView'
import { emptyFilters } from '../components/FilterBar'
import { TooltipProvider } from '../components/ui/tooltip'
import type { VisualRow } from '../components/EventsTable'
import type { EventRow } from '../lib/types'

vi.mock('../lib/api', () => ({ api: {
  events: vi.fn().mockResolvedValue({ events: [
    { pos: 42949672950, end_pos: 47244640260, rows_count: 0, size: 20, type_name: 'XID', summary: 'commit', txn_id: 0 },
    { pos: 4, end_pos: 100, rows_count: 0, size: 20, type_name: 'XID', summary: 'commit', txn_id: 0 },
  ], next_cursor: 0, total: 2 }),
  tables: vi.fn().mockResolvedValue([]),
} }))
vi.mock('../lib/displayPreferences', () => ({ useDisplayPreferences: () => ({ timezone: 'utc', page_size: 500, ready: true }) }))
vi.mock('../components/EventsTable', () => ({ default: ({ visualRows, renderEventRow }: { visualRows: VisualRow<unknown, EventRow>[], renderEventRow: (event: EventRow, index: number, ref: () => void) => React.ReactNode }) => (
  <table><tbody>{visualRows.flatMap((row, i) => row.kind === 'event' ? [renderEventRow(row.e, i, () => {})] : [])}</tbody></table>
) }))

describe('event offsets', () => {
  it('reveals long start and wrapped end offsets on focus without adding stops for short values', async () => {
    render(<TooltipProvider delay={0}><EventsView live={false} onToggleLive={() => {}} fileId={1} txnIds={[]} filters={emptyFilters} onFiltersChange={() => {}} selectedPos={-1} onSelect={() => {}} posSeverity={new Map()} onRemoveTxn={() => {}} /></TooltipProvider>)
    const start = await screen.findByRole('cell', { name: '42949672950' })
    const end = screen.getByRole('cell', { name: '47244640260' })
    for (const cell of [start, end]) {
      expect(cell.tabIndex).toBe(0)
      Object.defineProperty(cell, 'scrollWidth', { configurable: true, value: 200 })
      Object.defineProperty(cell, 'clientWidth', { configurable: true, value: 100 })
      act(() => cell.focus())
      await waitFor(() => expect(document.querySelector('[data-slot=tooltip-viewport]')?.textContent).toBe(cell.textContent))
      act(() => cell.blur())
    }
    expect(screen.getByRole('cell', { name: '100' }).tabIndex).toBe(-1)
    expect(screen.getByLabelText(/straddles a 4 GiB boundary/).tabIndex).toBe(0)
  })
})
