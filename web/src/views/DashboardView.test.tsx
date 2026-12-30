import { act, waitFor, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DashboardView from './DashboardView'

beforeEach(() => history.replaceState(null, '', '/?view=dashboard'))
afterEach(() => vi.useRealTimers())

describe('Dashboard investigation', () => {
  it('starts paused and names the index refresh option even when the trigger is abbreviated', async () => {
    const user = userEvent.setup()
    render(<DashboardView files={[]} timezone="utc" onInspect={vi.fn()} />)
    const mode = screen.getByRole('combobox', { name: /Auto-refresh: Paused/i })
    mode.focus()
    await user.keyboard('{Enter}')
    for (const label of ['Paused', 'On index update', '10s', '30s', '1m', '2m'])
      expect(screen.getByRole('option', { name: label })).toBeTruthy()
    await user.click(screen.getByRole('option', { name: 'On index update' }))
    expect(screen.getByRole('combobox', { name: 'Auto-refresh: On index update' }).textContent).toContain('Index')
  })
})

it('retains the displayed snapshot after a stale first pin and loads new evidence only on refresh', async () => {
  const sample = {
    start: 100,
    end: 110,
    query: 1,
    insert: 0,
    update: 0,
    delete: 0,
    other: 0,
    total: 1,
    covered: 1,
    rates: {},
    ddl: 0,
    findings: 0,
  }
  let current = 'old'
  const requests: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const request = JSON.parse(new URL(url, 'http://localhost').searchParams.get('request')!)
      requests.push(request)
      if (request.snapshot && request.snapshot !== current) return Response.json({ error: 'stale' }, { status: 409 })
      return Response.json({
        snapshot: current,
        range: { start: 100, end: 110 },
        sources: [{ name: current, id: 'a', file_id: '1', state: 'ready' }],
        panels: [{ id: 'throughput', sources: ['a'], buckets: [sample], summary: sample }],
      })
    }),
  )
  try {
    render(<DashboardView files={[]} timezone="utc" onInspect={vi.fn()} />)
    const plot = await screen.findByRole('slider')
    current = 'new'
    act(() => plot.focus())
    fireEvent.keyDown(plot, { key: 'Enter' })
    await screen.findByText(/New data available/)
    const refresh = screen.getByRole('button', { name: 'Refresh now' })
    expect(refresh.dataset.updates).toBe('true')
    expect(screen.queryByRole('alert')).toBeNull()
    expect(requests[requests.length - 1]).toMatchObject({ snapshot: 'old', pin: { start: 100, end: 110 } })
    expect(screen.getByTitle('old')).toBeTruthy()
    expect(screen.queryByLabelText(/Clear pin/)).toBeNull()
    fireEvent.click(refresh)
    await screen.findByTitle('new')
    expect(refresh.dataset.updates).toBeUndefined()
    expect(screen.queryByTitle('old')).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('opens all sources checked in a dismissible picker and discards uncommitted choices', async () => {
  const user = userEvent.setup()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      Response.json({
        snapshot: 'one',
        range: { start: 1, end: 2 },
        panels: [],
        sources: [
          { id: 'a', name: 'orders' },
          { id: 'b', name: 'billing' },
        ],
      }),
    ),
  )
  try {
    render(<DashboardView files={[]} timezone="utc" onInspect={vi.fn()} />)
    const trigger = await screen.findByRole('button', { name: 'All sources (2)' })
    await user.click(trigger)
    const picker = within(await screen.findByRole('dialog', { name: 'Sources' }))
    const orders = picker.getByRole('checkbox', { name: 'orders' })
    expect(orders.getAttribute('aria-checked')).toBe('true')
    await user.click(orders)
    await user.keyboard('{Escape}')
    await user.click(trigger)
    expect(screen.getByRole('checkbox', { name: 'orders' }).getAttribute('aria-checked')).toBe('true')
    await user.click(screen.getByRole('checkbox', { name: 'orders' }))
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    expect(await screen.findByRole('button', { name: 'billing' })).toBeTruthy()
  } finally {
    vi.unstubAllGlobals()
  }
})

it('keeps reversed ranges in the form until corrected', async () => {
  const user = userEvent.setup()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => Response.json({ snapshot: 'one', range: { start: 100, end: 110 }, panels: [], sources: [] })),
  )
  try {
    render(<DashboardView files={[]} timezone="utc" onInspect={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /00:01:40/ }))
    const end = screen.getByLabelText('end') as HTMLInputElement
    fireEvent.input(end, { target: { value: '1970-01-01T00:01' } })
    await user.click(screen.getByText('Apply'))
    expect(end.validationMessage).toMatch(/after start/)
    expect(screen.getByRole('dialog')).toBeTruthy()
    fireEvent.input(end, { target: { value: '1970-01-01T00:02' } })
    await user.click(screen.getByText('Apply'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  } finally {
    vi.unstubAllGlobals()
  }
})

it('advances a relative window on refresh and freezes the matching custom range', async () => {
  const user = userEvent.setup()
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1800000000000)
  const ranges: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const request = JSON.parse(new URL(url, 'http://localhost').searchParams.get('request')!)
      if (!request.check) ranges.push(request.range)
      return Response.json({
        snapshot: 'one',
        range: request.range ?? { start: 100, end: 110 },
        panels: [],
        sources: [],
      })
    }),
  )
  try {
    render(<DashboardView files={[]} timezone="utc" onInspect={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: /00:01:40/ }))
    await user.click(screen.getByRole('button', { name: 'Last 5 minutes' }))
    await waitFor(() => expect(history.state.dashboardScope.relative_seconds).toBe(300))
    expect(ranges[ranges.length - 1]).toEqual({ start: 1799999701, end: 1800000001 })
    clock.mockReturnValue(1800000060000)
    await user.click(screen.getByRole('button', { name: 'Refresh now' }))
    const shifted = { start: 1799999761, end: 1800000061 }
    expect(ranges[ranges.length - 1]).toEqual(shifted)
    await user.click(screen.getByRole('button', { name: 'Last 5 minutes' }))
    await user.click(screen.getByRole('button', { name: 'Apply' }))
    await waitFor(() => expect(history.state.dashboardScope.range).toEqual(shifted))
    expect(history.state.dashboardScope.relative_seconds).toBeUndefined()
    clock.mockReturnValue(1800000120000)
    await user.click(screen.getByRole('button', { name: 'Refresh now' }))
    expect(ranges[ranges.length - 1]).toEqual(shifted)
  } finally {
    clock.mockRestore()
    vi.unstubAllGlobals()
  }
})
