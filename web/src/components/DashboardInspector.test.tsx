import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { api } from '../lib/api'
import type { EventDetail, EventRow } from '../lib/types'
import DashboardInspector from './DashboardInspector'

const target = {
  file_id: '7',
  index_generation: 'store',
  index_revision: '9007199254740993',
  event_id: '2',
  offset: '100',
}
const rows = [4, 100, 200].map(
  (pos, i) =>
    ({
      id: i + 1,
      pos,
      end_pos: pos + 24,
      size: 24,
      file_id: 7,
      type_name: 'TABLE_MAP',
      txn_id: 1,
      summary: 'table map',
    }) as EventRow,
)

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    },
  )
  vi.spyOn(api, 'events').mockImplementation(async (q) => {
    const events = q.tail ? rows.slice(0, 1) : rows.slice(1)
    return { events, total: events.length, next_cursor: 0 }
  })
  vi.spyOn(api, 'detail').mockImplementation(
    async (_, pos) =>
      ({
        header: { pos, type_name: 'TABLE_MAP', size: 24 },
        decoded: { table: 'orders', db: 'shop', column_types: ['INT'] },
      }) as EventDetail,
  )
})
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  history.replaceState(null, '', '/')
})

it('keeps the selected tab and snapshot through expansion, nearby navigation and restore', async () => {
  const close = vi.fn()
  render(<DashboardInspector target={target} close={close} timezone="utc" />)
  expect(await screen.findByText('2 of 3')).toBeTruthy()
  expect(screen.getByText('Columns · 1')).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Raw JSON' }))
  fireEvent.click(screen.getByRole('button', { name: 'Expand inspector' }))
  const nearby = screen.getByRole('region', { name: 'Nearby events' })
  expect(within(nearby).getByRole('button', { current: true }).textContent).toContain('100')
  fireEvent.click(screen.getByRole('button', { name: 'Inspect position 200' }))
  expect(await screen.findByText('Event 200')).toBeTruthy()
  expect(api.detail).toHaveBeenLastCalledWith(7, 200, { ...target, event_id: '3', offset: '200' })
  expect(screen.getByRole('tab', { name: 'Raw JSON', selected: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Next event' }).hasAttribute('disabled')).toBe(true)
  fireEvent.keyDown(nearby, { key: 'Home' })
  expect(await screen.findByText('Event 4')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Restore inspector' }))
  expect(screen.getByText('1 of 3')).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Raw JSON', selected: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Close drawer' }))
  expect(close).toHaveBeenCalledOnce()
})

it('removes both the selected and surrounding evidence on a rejected neighbor', async () => {
  render(<DashboardInspector target={target} close={vi.fn()} timezone="utc" />)
  fireEvent.click(await screen.findByRole('button', { name: 'Expand inspector' }))
  vi.mocked(api.detail).mockRejectedValueOnce(new Error('Evidence changed'))
  fireEvent.click(screen.getByRole('button', { name: 'Previous event: 4' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Evidence changed')
  expect(screen.queryByRole('complementary')).toBeNull()
  expect(screen.queryByRole('region', { name: 'Nearby events' })).toBeNull()
})

it('rejects invalid history coordinates before fetching', async () => {
  render(<DashboardInspector target={{ ...target, file_id: '7/../9' }} close={vi.fn()} timezone="utc" />)
  expect((await screen.findByRole('alert')).textContent).toContain('Invalid event reference')
  expect(api.detail).not.toHaveBeenCalled()
  expect(api.events).not.toHaveBeenCalled()
})
