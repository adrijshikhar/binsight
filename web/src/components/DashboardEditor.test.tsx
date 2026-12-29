import { useState } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { DashboardDefinition } from '../lib/dashboard'
import { useDashboardEditor } from './DashboardEditor'

const defaults: DashboardDefinition = {
  name: 'Investigation',
  refresh: 'paused',
  panels: [
    { id: 'a', title: 'Activity', metric: 'events' },
    { id: 'b', title: 'Tables', metric: 'tables' },
  ],
}
const saved = { ...defaults, id: 'first', revision: 3, name: 'Audit', sources: ['removed'] }
function Harness() {
  const [definition, onChange] = useState(saved as DashboardDefinition)
  const editor = useDashboardEditor({ definition, onChange, defaults, sources: [] })
  return (
    <>
      {editor.picker}
      {editor.toolbar}
      {definition.panels.map((p) => (
        <article key={p.id}>
          {p.title}
          {editor.actions(p)}
        </article>
      ))}
      {editor.settings}
    </>
  )
}
const button = (name: string) => screen.getByRole('button', { name })
const edit = () => fireEvent.click(button('Edit dashboard'))
const title = () => screen.getByLabelText('Panel title') as HTMLInputElement
const rename = () => fireEvent.change(title(), { target: { value: 'Draft' } })
afterEach(() => {
  vi.unstubAllGlobals()
})
describe('Dashboard editor', () => {
  it('keeps edits on pane close, reorders by keyboard and undoes reset', () => {
    render(<Harness />)
    edit()
    rename()
    fireEvent.click(button('Close panel settings'))
    fireEvent.keyDown(button('Move Draft'), { key: 'ArrowDown' })
    expect(screen.getAllByRole('article')[0].textContent).toBe('Tables')
    fireEvent.click(button('Edit Draft'))
    expect(title().value).toBe('Draft')
    fireEvent.click(button('Reset layout'))
    expect(title().value).toBe('Activity')
    fireEvent.click(button('Undo'))
    expect(screen.getAllByRole('article')[1].textContent).toBe('Draft')
  })
  it('defaults to Keep editing and returns focus on Escape', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    edit()
    rename()
    const discard = button('Discard draft')
    await user.click(discard)
    await waitFor(() => expect(document.activeElement).toBe(button('Keep editing')))
    await user.keyboard('{Escape}')
    await waitFor(() => expect(document.activeElement).toBe(discard))
    expect(title().value).toBe('Draft')
    await user.click(discard)
    await user.click(within(await screen.findByRole('dialog')).getByText('Discard draft'))
    expect(screen.getAllByRole('article')[0].textContent).toBe('Activity')
  })
  it('retains a failed draft, retries the same write and resolves conflict as a new copy', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: 'Unavailable source' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ error: 'Changed elsewhere' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ ...saved, id: 'second', revision: 1 }))
    vi.stubGlobal('fetch', send)
    render(<Harness />)
    edit()
    rename()
    fireEvent.click(button('Save dashboard'))
    await screen.findByText('Unavailable source')
    fireEvent.click(button('Close panel settings'))
    fireEvent.click(button('Panel settings'))
    expect(title().value).toBe('Draft')
    fireEvent.click(button('Save dashboard'))
    await screen.findByText('Changed elsewhere')
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    expect(JSON.parse(send.mock.calls[1][1].body)).toMatchObject({ revision: 3, id: 'first', sources: ['removed'] })
    fireEvent.click(button('Save as a copy'))
    await screen.findByText('Dashboard saved.')
    const copy = JSON.parse(send.mock.calls[2][1].body)
    expect(copy.id).toBeUndefined()
    expect(copy.revision).toBeUndefined()
    expect(copy.panels[0].title).toBe('Draft')
  })
  it('searches, clears, distinguishes duplicates and ignores malformed saved layouts', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          Response.json([
            saved,
            { ...saved, id: 'second', panels: [{ ...defaults.panels[1], title: 'New view' }] },
            { id: 'bad', name: 'Broken', panels: [] },
          ]),
        ),
    )
    render(<Harness />)
    fireEvent.click(button('Saved views'))
    const search = await screen.findByRole('searchbox')
    await screen.findByText('second')
    expect(screen.queryByText('Broken')).toBeNull()
    fireEvent.change(search, { target: { value: 'absent' } })
    expect(screen.getByText('No matching views.')).toBeTruthy()
    fireEvent.click(button('Clear'))
    fireEvent.click(screen.getByText('second'))
    expect(await screen.findByText('New view')).toBeTruthy()
  })

  it('limits breakdown options, groups a resize into one undo and explicitly clears removed sources', async () => {
    const send = vi.fn().mockResolvedValue(Response.json(defaults))
    vi.stubGlobal('fetch', send)
    render(<Harness />)
    edit()
    fireEvent.click(button('Use all sources'))
    fireEvent.click(button('Add panel'))
    const breakdown = screen.getByLabelText('Breakdown')
    expect(within(breakdown).queryByText('Source')).toBeNull()
    fireEvent.change(screen.getByLabelText('Metric'), { target: { value: 'throughput' } })
    expect(within(breakdown).queryByText('Event type')).toBeNull()
    fireEvent.change(breakdown, { target: { value: 'source' } })
    fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Bucket'), { target: { value: '0' } })
    const size = screen.getByRole('slider') as HTMLInputElement
    fireEvent.pointerDown(size)
    fireEvent.change(size, { target: { value: 320 } })
    fireEvent.change(size, { target: { value: 480 } })
    fireEvent.pointerUp(size)
    fireEvent.click(button('Undo'))
    expect(size.value).toBe('280')
    fireEvent.click(button('Save dashboard'))
    await screen.findByText('Dashboard saved.')
    const view = JSON.parse(send.mock.calls[0][1].body)
    expect(view.sources).toEqual([])
    expect(view.panels[2]).toMatchObject({ metric: 'throughput', breakdown: 'source' })
    expect(view.panels[2].bucket).toBeUndefined()
  })
  it('reloads the winning revision on request without repeating the write', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ error: 'Changed elsewhere' }, { status: 409 }))
      .mockResolvedValueOnce(
        Response.json([{ ...saved, revision: 4, panels: [{ ...defaults.panels[0], title: 'Winner' }] }]),
      )
    vi.stubGlobal('fetch', send)
    render(<Harness />)
    edit()
    rename()
    fireEvent.click(button('Save dashboard'))
    fireEvent.click(await screen.findByText('Reload'))
    await screen.findByText('Winner')
    expect(send.mock.calls[1]).toEqual(['/api/dashboards'])
  })
})
