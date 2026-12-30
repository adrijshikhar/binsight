import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import DashboardChart from './DashboardChart'
import type { Bucket, DashboardPanel, Source } from '../lib/dashboard'

vi.mock('../lib/useMediaQuery', () => ({ useMediaQuery: () => false }))

const sources: Source[] = ['orders', 'billing', 'warehouse'].map((id) => ({
  id,
  name: id,
  file_id: id,
  state: 'ready',
}))
const spike: Bucket = {
  start: 73930,
  end: 73940,
  total: 462,
  query: 72,
  insert: 211,
  update: 90,
  delete: 28,
  other: 61,
  covered: 3,
  rate: 936,
  rates: { orders: 684, billing: 184, warehouse: 68 },
  ddl: 4,
  findings: 4,
}
const quiet: Bucket = {
  ...spike,
  start: 73927,
  end: 73930,
  total: 0,
  query: 0,
  insert: 0,
  update: 0,
  delete: 0,
  other: 0,
  rate: 0,
  rates: { orders: 0, billing: 0, warehouse: 0 },
  ddl: 0,
  findings: 0,
}
const missing: Bucket = { ...quiet, start: 73940, end: 73950, covered: 0, rates: {}, rate: undefined }
const result: DashboardPanel = {
  id: 'activity',
  sources: sources.map((s) => s.id),
  buckets: [quiet, spike, missing],
  summary: spike,
  findings: [],
  tables: [],
  transactions: [],
  total: 462,
  untimed: 0,
}
function props() {
  return {
    panel: { id: result.id, metric: 'events' as const },
    result,
    sources,
    onPreview: vi.fn(),
    onPin: vi.fn(),
    onZoom: vi.fn(),
    onReset: vi.fn(),
  }
}
describe('DashboardChart', () => {
  it('zooms a reverse drag across clipped buckets without pinning, and cancels on Escape', () => {
    const p = props()
    render(<DashboardChart {...p} />)
    const plot = screen.getByRole('slider')
    plot.setPointerCapture = vi.fn()
    vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 230, 120))
    const pointer = { isPrimary: true, button: 0, pointerId: 1 }
    for (const cancel of [true, false]) {
      fireEvent.pointerDown(plot, { ...pointer, clientX: 110 })
      fireEvent.pointerMove(plot, { ...pointer, clientX: 4 })
      expect(p.onPreview).toHaveBeenLastCalledWith({ start: 73927, end: 73940 })
      if (cancel) fireEvent.keyDown(plot, { key: 'Escape' })
      fireEvent.pointerUp(plot, { ...pointer, clientX: 4 })
      fireEvent.click(plot, { clientX: 4 })
      expect(p.onZoom).toHaveBeenCalledTimes(cancel ? 0 : 1)
    }
    expect(p.onZoom).toHaveBeenCalledWith({ start: 73927, end: 73940 })
    expect(p.onPin).not.toHaveBeenCalled()
  })
  it('uses clipped half-open intervals for keyboard and pointer inspection', () => {
    const p = props()
    render(<DashboardChart {...p} />)
    const plot = screen.getByRole('slider')
    fireEvent.focus(plot)
    expect(p.onPreview).toHaveBeenLastCalledWith({ start: 73927, end: 73930 })
    fireEvent.keyDown(plot, { key: 'ArrowRight' })
    expect(screen.getByRole('tooltip').textContent).toContain('20:32:10')
    expect(screen.getByRole('tooltip').textContent).toContain('462')
    fireEvent.keyDown(plot, { key: 'ArrowDown' })
    expect(screen.getByRole('tooltip').textContent).toContain('211')
    fireEvent.keyDown(plot, { key: 'Enter' })
    expect(p.onPin).toHaveBeenCalledWith({ start: 73930, end: 73940 })
    fireEvent.keyDown(plot, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    expect(p.onPreview).toHaveBeenLastCalledWith(undefined)
    vi.spyOn(plot, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 230, 120))
    fireEvent.mouseMove(plot, { clientX: 32 })
    fireEvent.click(plot, { clientX: 32 })
    expect(p.onPin).toHaveBeenLastCalledWith({ start: 73930, end: 73940 })
  })
  it('opens the selected bucket, distinguishes absence from zero and restores focus', () => {
    render(<DashboardChart {...props()} pin={{ start: 73931, end: 73937 }} />)
    const toggle = screen.getByRole('button', { name: /View data/i })
    fireEvent.click(toggle)
    const table = screen.getByRole('table')
    const rows = within(table).getAllByRole('row')
    expect(rows[1].textContent).toContain('0')
    expect(rows[3].textContent).toContain('Missing')
    expect(rows[2].contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(rows[3].contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(rows[1].contains(document.activeElement)).toBe(true)
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(document.activeElement).toBe(toggle)
  })
  it('keeps summary rates distinct from the plotted buckets and lists absent sources', () => {
    const partial = { ...spike, covered: 2, rate: 868, rates: { orders: 684, billing: 184 } }
    render(
      <DashboardChart
        {...props()}
        panel={{ id: 'rate', metric: 'throughput' }}
        result={{ ...result, summary: partial, buckets: [partial, missing] }}
      />,
    )
    expect(screen.getByText('868')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /View data/i }))
    const row = screen.getAllByRole('row')[1]
    expect(row.textContent).toContain('Missing')
    expect(row.textContent).toContain('2 / 3')
  })
})

it('shows exact event kinds for the selection and each interval', async () => {
  const withTypes = { ...spike, other_types: { TABLE_MAP: 57, XID: 4 } }
  render(
    <DashboardChart {...props()} result={{ ...result, summary: withTypes, buckets: [quiet, withTypes, missing] }} />,
  )
  fireEvent.click(screen.getByRole('button', { name: /breakdown of 61/ }))
  const popup = within(await screen.findByRole('dialog', { name: 'Event type breakdown' }))
  expect(popup.getByText('TABLE_MAP').parentElement?.parentElement?.textContent).toContain('57')
  expect(popup.getByText('Transaction commit')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'View data' }))
  const table = within(screen.getByRole('table'))
  expect(table.getByRole('columnheader', { name: 'XID' })).toBeTruthy()
  expect(table.getByRole('cell', { name: '57' })).toBeTruthy()
})
