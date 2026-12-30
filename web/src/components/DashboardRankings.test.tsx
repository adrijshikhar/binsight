import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import DashboardRankings from './DashboardRankings'
import { readDashboard, type DashboardPanel, type DashboardResponse, type PanelSpec } from '../lib/dashboard'

vi.mock('../lib/dashboard', () => ({ readDashboard: vi.fn() }))
const ref = { file_id: '9', event_id: '9007199254740993', offset: '5212', index_revision: '4', index_generation: 'A' }
const transaction = { source: 's', file: 'bin.01', txn: '9007199254741001', ts: 120, bytes: 240, rows: 6140, ref }
const result: DashboardPanel = {
  id: 'rank',
  sources: ['s'],
  total: 1,
  buckets: [],
  summary: {
    start: 110,
    end: 121,
    total: 0,
    covered: 1,
    rates: {},
    ddl: 0,
    findings: 0,
    query: 0,
    insert: 0,
    update: 0,
    delete: 0,
    other: 0,
  },
  findings: [],
  untimed: 0,
  tables: [
    {
      database: 'shop',
      table: 'orders',
      source: 's',
      file: 'bin.01',
      rows: 6140,
      insert: 6000,
      update: 100,
      delete: 40,
    },
  ],
  transactions: [transaction],
}
const response: DashboardResponse = {
  snapshot: 'A',
  range: { start: 110, end: 121 },
  panels: [result],
  sources: [{ id: 's', name: 'warehouse', file_id: '9', state: 'ready' }],
}
function mount(metric: PanelSpec['metric']) {
  const panel = { id: 'rank', metric }
  const request = { panels: [panel], pin: { start: 120, end: 121 }, snapshot: 'A', operation: 'update' }
  const onInspect = vi.fn(),
    onConflict = vi.fn()
  render(
    <DashboardRankings {...{ panel, request, onInspect, onConflict, result }} sources={response.sources} timezone="utc">
      <h2>Ranking</h2>
    </DashboardRankings>,
  )
  return { request, onInspect, onConflict, user: userEvent.setup() }
}
it('keeps table scope, exact identities, and the pinned snapshot through transaction and event inspection', async () => {
  const { request, user, onInspect } = mount('tables')
  vi.mocked(readDashboard)
    .mockResolvedValueOnce({ ...response, transactions: [transaction] })
    .mockResolvedValueOnce({
      ...response,
      members: [
        { ts: 110, summary: 'orders', type: 'UPDATE', ref },
        { ts: 115, summary: 'orders', type: 'WRITE', ref: { ...ref, offset: '5230', event_id: '2' } },
      ],
      more: true,
    })
    .mockResolvedValueOnce({
      ...response,
      members: [{ ts: 120, summary: 'end', type: 'XID', ref: { ...ref, event_id: '9007199254740994' } }],
    })
  expect(screen.getByText('6,140')).toBeTruthy()
  await user.click(screen.getByText('shop.orders'))
  const txn = await screen.findByText('#' + transaction.txn)
  expect(readDashboard).toHaveBeenLastCalledWith(
    { ...request, detail: { panel: 'rank', source: 's', database: 'shop', table: 'orders', page: 0 } },
    expect.anything(),
  )
  expect(screen.getByRole('cell', { name: 'warehouse / bin.01' })).toBeTruthy()
  await user.click(txn)
  const first = await screen.findByText('5212')
  first.focus()
  await user.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(screen.getByText('5230'))
  await user.keyboard('{Home}')
  expect(document.activeElement).toBe(first)
  await user.click(await screen.findByText('Next'))
  await user.click(await screen.findByText('5212'))
  expect(onInspect).toHaveBeenCalledWith({ ...ref, event_id: '9007199254740994' })
  expect(readDashboard).toHaveBeenLastCalledWith(
    { ...request, detail: { panel: 'rank', source: 's', txn: transaction.txn, page: 1 } },
    expect.anything(),
  )
  await user.keyboard('{Escape}')
  await waitFor(() => expect(document.activeElement).toBe(txn))
})
it('opens largest transactions directly and reports a conflict without replacing ranks', async () => {
  const { user, onConflict } = mount('transactions')
  vi.mocked(readDashboard).mockRejectedValueOnce({ status: 409 })
  const txn = screen.getByText('#' + transaction.txn)
  await user.click(txn)
  const dialog = await screen.findByRole('dialog')
  expect((await within(dialog).findByRole('alert')).textContent).toContain('Data changed')
  expect(onConflict).toHaveBeenCalledTimes(1)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(document.activeElement).toBe(txn))
})
it('keeps untimed warnings separate and opens the precise linked event', async () => {
  const onInspect = vi.fn()
  const panel = { id: 'rank', metric: 'anomalies' as const }
  const finding = {
    source: 's',
    file: 'bin.01',
    id: '1',
    ts: 120,
    rule: 'ddl',
    statement: 'TRUNCATE TABLE types_all',
    severity: 'high',
    ref,
  }
  render(
    <DashboardRankings
      panel={panel}
      result={{ ...result, findings: [finding], untimed: 2 }}
      request={{ panels: [panel], snapshot: 'A' }}
      sources={response.sources}
      timezone="utc"
      onInspect={onInspect}
      onConflict={vi.fn()}
    >
      <h2>Anomalies</h2>
    </DashboardRankings>,
  )
  expect(screen.getByText('2 untimed findings excluded')).toBeTruthy()
  expect(screen.getByText('1')).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Position 5212' }))
  expect(onInspect).toHaveBeenCalledWith(ref)
})

it('shows one empty selection message without a redundant zero', () => {
  const panel = { id: 'rank', metric: 'anomalies' as const }
  render(
    <DashboardRankings
      panel={panel}
      result={{ ...result, total: 0 }}
      request={{ panels: [panel] }}
      sources={response.sources}
      timezone="utc"
      onInspect={vi.fn()}
      onConflict={vi.fn()}
    >
      <h2>Anomalies</h2>
    </DashboardRankings>,
  )
  expect(screen.getByText('No anomalies in this selection.')).toBeTruthy()
  expect(screen.queryByText('0')).toBeNull()
})
