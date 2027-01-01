import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { api } from '../lib/api'
import { EventSequence, offsetTicks } from './EventSequence'

afterEach(() => vi.restoreAllMocks())

it('does not offer a next page for exactly 500 records', async () => {
  const events = Array.from({ length: 500 }, (_, i) => ({
    id: i + 1,
    file_id: 1,
    pos: i + 1,
    end_pos: i + 2,
    ts: 10,
    size: 1,
    type_code: 2,
    type_name: 'QUERY',
    server_id: 1,
    flags: 0,
    rows_count: 0,
    summary: '',
    decode_confidence: 'full',
  }))
  vi.spyOn(api, 'events').mockResolvedValue({ events, next_cursor: 500, total: 500 })
  vi.spyOn(api, 'txns').mockResolvedValue([])
  render(<EventSequence fileId={1} onOpenEvent={vi.fn()} />)
  await screen.findByRole('slider', { name: 'Event sequence' })
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull()
  const bars = document.querySelectorAll('.event-sequence-recharts .recharts-bar-rectangle')
  expect(bars).toHaveLength(500)
  const [bar, edge] = bars[0].querySelectorAll('rect')
  expect(Number(edge.getAttribute('width'))).toBeLessThanOrEqual(Number(bar.getAttribute('width')))
})

it('disables next on the second full page of exactly 1000 records', async () => {
  const makePage = (start: number) =>
    Array.from({ length: 500 }, (_, i) => ({
      id: start + i + 1,
      file_id: 1,
      pos: start + i + 1,
      end_pos: start + i + 2,
      ts: 10,
      size: 1,
      type_code: 2,
      type_name: 'QUERY',
      server_id: 1,
      flags: 0,
      rows_count: 0,
      summary: '',
      decode_confidence: 'full',
    }))
  vi.spyOn(api, 'events')
    .mockResolvedValueOnce({ events: makePage(0), next_cursor: 500, total: 1000 })
    .mockResolvedValueOnce({ events: makePage(500), next_cursor: 1000, total: 1000 })
  vi.spyOn(api, 'txns').mockResolvedValue([])
  const view = render(<EventSequence fileId={1} onOpenEvent={vi.fn()} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Next page' }))
  await screen.findByRole('button', { name: 'Open event 501' })
  expect(screen.getByText('501–1,000 of 1,000')).toBeTruthy()
  const slider = screen.getByRole('slider')
  fireEvent.keyDown(slider, { key: 'ArrowRight' })
  vi.mocked(api.events).mockResolvedValueOnce({ events: makePage(500), next_cursor: 1000, total: 1000 })
  view.rerender(<EventSequence fileId={1} indexRevision={2} onOpenEvent={vi.fn()} />)
  expect(screen.getByRole('slider')).toBe(slider)
  await screen.findByRole('button', { name: 'Open event 502' })
  expect(api.events).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 500 }))
  expect((screen.getByRole('button', { name: 'Next page' }) as HTMLButtonElement).disabled).toBe(true)
})

it('reserves room for wide offsets including a selected offset near either edge', () => {
  const positions = Array.from({ length: 500 }, (_, index) => 3_000_000_000 + index * 185)
  for (const index of [0, 14, 251, 485, 499]) {
    const ticks = offsetTicks(positions, 612, 10, index)
    expect(ticks.some((tick) => tick.index === index)).toBe(true)
    expect(ticks[0].left).toBeGreaterThanOrEqual(0)
    const last = ticks[ticks.length - 1]
    expect(last.left + last.width).toBeLessThanOrEqual(612)
    expect(ticks.every((tick, i) => i === 0 || ticks[i - 1].left + ticks[i - 1].width + 4 <= tick.left)).toBe(true)
  }
})

it('keeps tied timestamps in file order and opens the selected real event', async () => {
  vi.spyOn(api, 'events').mockResolvedValue({
    events: [
      {
        id: 1,
        file_id: 1,
        pos: 100,
        end_pos: 110,
        size: 10,
        ts: 5,
        type_code: 2,
        type_name: 'QUERY',
        server_id: 1,
        flags: 0,
        rows_count: 0,
        summary: 'BEGIN',
        decode_confidence: 'full',
      },
      {
        id: 2,
        file_id: 1,
        pos: 110,
        end_pos: 130,
        size: 20,
        ts: 5,
        type_code: 2,
        type_name: 'QUERY',
        server_id: 1,
        flags: 0,
        rows_count: 0,
        summary: 'COMMIT',
        decode_confidence: 'full',
      },
    ],
    next_cursor: 0,
    total: 2,
  })
  const open = vi.fn()
  render(<EventSequence fileId={1} onOpenEvent={open} findings={new Map([[110, 'medium']])} />)
  const chart = await screen.findByRole('slider', { name: 'Event sequence' })
  expect(document.querySelector('.event-sequence-recharts .recharts-yAxis')).toBeTruthy()
  expect(document.querySelectorAll('.event-sequence-recharts .recharts-bar-rectangle')).toHaveLength(2)
  const [bar, edge] = document.querySelectorAll('.event-sequence-recharts .recharts-bar-rectangle rect')
  expect(bar.getAttribute('fill')).toBe('var(--chart-query)')
  expect(edge.getAttribute('fill')).toBe('var(--chart-query-edge, none)')
  expect(edge.getAttribute('width')).toBe('1')
  for (const key of ['x', 'y', 'height']) expect(edge.getAttribute(key)).toBe(bar.getAttribute(key))
  expect(screen.getByText('Offset')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Next page' })).toBeNull()
  fireEvent.keyDown(chart, { key: 'ArrowRight' })
  expect(chart.getAttribute('aria-valuenow')).toBe('2')
  expect(chart.getAttribute('aria-valuetext')).toContain('medium severity finding')
  fireEvent.keyDown(chart, { key: 'Enter' })
  expect(open).not.toHaveBeenCalled()
  expect(screen.getByText(/Pinned/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Open event 110' }))
  await waitFor(() => expect(open).toHaveBeenCalledWith(110, expect.objectContaining({ eventId: 2, pinned: true })))
})

it('preserves transaction identity and ungrouped events', async () => {
  vi.spyOn(api, 'events').mockResolvedValue({
    events: [
      {
        id: 1,
        file_id: 1,
        pos: 4,
        end_pos: 8,
        size: 4,
        ts: 5,
        type_code: 1,
        type_name: 'ROTATE',
        server_id: 1,
        flags: 0,
        rows_count: 0,
        summary: '',
        decode_confidence: 'full',
      },
      {
        id: 2,
        file_id: 1,
        pos: 8,
        end_pos: 12,
        size: 4,
        ts: 5,
        type_code: 2,
        type_name: 'QUERY',
        txn_id: 50,
        server_id: 1,
        flags: 0,
        rows_count: 0,
        summary: 'BEGIN',
        decode_confidence: 'full',
      },
    ],
    next_cursor: 0,
    total: 2,
  })
  vi.spyOn(api, 'txns').mockResolvedValue([
    {
      id: 50,
      file_id: 1,
      gtid: '',
      start_pos: 8,
      end_pos: 12,
      start_ts: 5,
      commit_ts: 5,
      event_count: 1,
      rows_inserted: 0,
      rows_updated: 0,
      rows_deleted: 0,
      status: 'incomplete',
    },
  ])
  const open = vi.fn()
  render(<EventSequence fileId={1} onOpenEvent={vi.fn()} onOpenTxn={open} />)
  fireEvent.click(await screen.findByText('View event data'))
  expect(await screen.findByText('Ungrouped')).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: 'Txn 1' }))
  expect(open).toHaveBeenCalledWith(50)
})

it('clears a pin when paging and uses singular event and row labels', async () => {
  const event = {
    id: 1,
    file_id: 1,
    pos: 100,
    end_pos: 110,
    size: 10,
    ts: 5,
    type_code: 2,
    type_name: 'QUERY',
    server_id: 1,
    flags: 0,
    rows_count: 1,
    summary: '',
    decode_confidence: 'full',
  }
  const next = { events: [{ ...event, id: 2, pos: 110, end_pos: 120 }], next_cursor: 0, total: 2 }
  const load = vi
    .spyOn(api, 'events')
    .mockResolvedValueOnce({ events: [event], next_cursor: 110, total: 2 })
    .mockResolvedValue(next)
  const open = vi.fn()
  const view = render(<EventSequence fileId={1} onOpenEvent={open} />)
  const chart = await screen.findByRole('slider', { name: 'Event sequence' })
  expect(screen.getByText('1 event in file order')).toBeTruthy()
  fireEvent.keyDown(chart, { key: 'Enter' })
  expect(screen.getByText(/Pinned.*1 row$/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  expect(await screen.findByRole('button', { name: 'Open event 110' })).toBeTruthy()
  expect(document.activeElement).toBe(screen.getByRole('slider', { name: 'Event sequence' }))
  expect(screen.queryByText(/Pinned/)).toBeNull()
  expect(screen.getByText(/position 110.*1 row$/)).toBeTruthy()

  fireEvent.keyDown(screen.getByRole('slider'), { key: 'Enter' })
  fireEvent.click(screen.getByRole('button', { name: 'Open event 110' }))
  expect(open).toHaveBeenCalledWith(110, expect.objectContaining({ cursors: [0, 110], eventId: 2, pinned: true }))
  view.unmount()
  const checkpoint = open.mock.calls[0][1]
  const restored = render(<EventSequence fileId={1} restore={checkpoint} onOpenEvent={vi.fn()} />)
  expect(await screen.findByText(/Pinned.*position 110/)).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Previous page' }) as HTMLButtonElement).disabled).toBe(false)
  expect(document.activeElement).toBe(screen.getByRole('slider'))

  restored.unmount()
  load.mockResolvedValueOnce({ ...next, events: [{ ...next.events[0], id: 22 }] })
  load.mockResolvedValueOnce({ events: [event], next_cursor: 110, total: 2 })
  render(<EventSequence fileId={1} restore={checkpoint} onOpenEvent={vi.fn()} />)
  expect(await screen.findByRole('button', { name: 'Open event 100' })).toBeTruthy()
  expect(screen.queryByText(/Pinned/)).toBeNull()
  expect(document.activeElement).toBe(document.body)
})
