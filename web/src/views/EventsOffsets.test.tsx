import { act, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import EventsView from './EventsView'
import { emptyFilters } from '../components/FilterBar'
import { TooltipProvider } from '../components/ui/tooltip'
import type { VisualRow } from '../components/EventsTable'
import type { EventRow } from '../lib/types'

vi.mock('../lib/api', () => ({
  api: {
    events: vi.fn().mockResolvedValue({
      events: [
        { pos: 42949672950, end_pos: 42949673000, rows_count: 0, size: 50, type_name: 'XID', summary: 'commit' },
        { pos: 4, end_pos: 100, rows_count: 0, size: 96, type_name: 'XID', summary: 'commit' },
      ],
      next_cursor: 0,
      total: 2,
    }),
    tables: vi.fn().mockResolvedValue([]),
  },
}))
vi.mock('../components/EventsTable', () => ({
  default: ({
    visualRows,
    renderEventRow,
  }: {
    visualRows: VisualRow<unknown, EventRow>[]
    renderEventRow: (event: EventRow, index: number, ref: () => void) => ReactNode
  }) => (
    <table>
      <tbody>
        {visualRows.flatMap((row, index) => (row.kind === 'event' ? [renderEventRow(row.e, index, () => {})] : []))}
      </tbody>
    </table>
  ),
}))

it('reveals long offsets and wrap evidence on focus without extra stops for ordinary offsets', async () => {
  render(
    <TooltipProvider delay={0}>
      <EventsView
        fileId={1}
        txnIds={[]}
        filters={emptyFilters}
        onFiltersChange={() => {}}
        onChangeTxns={() => {}}
        selectedPos={-1}
        onSelect={() => {}}
        posSeverity={new Map()}
        live={false}
        onToggleLive={() => {}}
      />
    </TooltipProvider>,
  )
  const start = await screen.findByRole('cell', { name: '42949672950' })
  const end = screen.getByRole('cell', { name: '42949673000' })
  for (const cell of [start, end]) {
    expect(cell.tabIndex).toBe(0)
    Object.defineProperty(cell, 'scrollWidth', { value: 200 })
    Object.defineProperty(cell, 'clientWidth', { value: 100 })
    act(() => cell.focus())
    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe(cell.textContent))
    act(() => cell.blur())
  }
  expect(screen.getByRole('cell', { name: '100' }).tabIndex).toBe(-1)
  const marker = screen.getByRole('img', { name: /straddles a 4 GiB boundary/ })
  expect(marker.tabIndex).toBe(0)
  act(() => marker.focus())
  await waitFor(() => {
    expect(document.querySelector('[data-slot="tooltip-popup"][data-open]')?.textContent).toContain(
      'server records it as 40',
    )
  })
})
