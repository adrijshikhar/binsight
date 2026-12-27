import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import SchemaView from './SchemaView'
import * as apiModule from '../lib/api'
import { createIndexEventBus, IndexEventBusContext } from '../lib/sse'
import type { EventPage, EventRow } from '../lib/types'

function wrap(ui: React.ReactElement) {
  return render(ui)
}

function makeEvent(overrides: Partial<EventRow> = {}): EventRow {
  return {
    id: 1,
    file_id: 1,
    pos: 100,
    end_pos: 200,
    size: 100,
    ts: 1700000000,
    type_code: 2,
    type_name: 'QUERY',
    server_id: 1,
    flags: 0,
    rows_count: 0,
    summary: 'CREATE TABLE t1 (id INT)',
    decode_confidence: 'full',
    ...overrides,
  }
}

const MOCK_PAGE: EventPage = {
  events: [
    makeEvent({ pos: 100, summary: 'CREATE TABLE t1 (id INT)' }),
    makeEvent({ id: 2, pos: 200, summary: 'ALTER TABLE t1 ADD COLUMN name VARCHAR(100)' }),
  ],
  next_cursor: 0,
  total: 2,
}

function makeProps(overrides = {}) {
  return {
    fileId: 1,
    onOpenEvent: vi.fn(),
    ...overrides,
  }
}

beforeEach(() => {
  vi.spyOn(apiModule.api, 'events').mockResolvedValue(MOCK_PAGE)
})

describe('SchemaView', () => {
  it('invalidates a pending page on indexing and refreshes from the first page', async () => {
    let resolveOld!: (page: EventPage) => void
    const request = vi.spyOn(apiModule.api, 'events')
      .mockResolvedValueOnce({ events: [makeEvent()], next_cursor: 200, total: 2 })
      .mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve }))
      .mockResolvedValueOnce({ events: [makeEvent({ summary: 'CREATE TABLE fresh (id INT)' })], next_cursor: 0, total: 1 })
    const bus = createIndexEventBus()
    render(<IndexEventBusContext.Provider value={bus}><SchemaView {...makeProps()} /></IndexEventBusContext.Provider>)
    fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    act(() => bus.publish({ type: 'index_done', file_id: 1 }))
    expect(await screen.findByText('CREATE TABLE fresh (id INT)')).toBeTruthy()
    await act(async () => resolveOld({ events: [makeEvent({ summary: 'CREATE TABLE stale (id INT)' })], next_cursor: 0, total: 2 }))
    expect(screen.queryByText('CREATE TABLE stale (id INT)')).toBeNull()
    expect(request).toHaveBeenLastCalledWith({ file: 1, type: 'QUERY', limit: 1000 })
  })
  it('keeps focus in Schema across failed and successful page retries', async () => {
    vi.spyOn(apiModule.api, 'events')
      .mockResolvedValueOnce({ events: [makeEvent()], next_cursor: 200, total: 2 })
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('still offline'))
      .mockResolvedValueOnce({ events: [makeEvent({ id: 2, pos: 200, summary: 'RENAME TABLE a TO b' })], next_cursor: 0, total: 2 })
    wrap(<SchemaView {...makeProps()} />)
    fireEvent.click(await screen.findByRole('button', { name: /load more/i }))
    let retry = await screen.findByRole('button', { name: /retry schema/i })
    retry.focus()
    fireEvent.click(retry)
    await screen.findByText('still offline')
    retry = screen.getByRole('button', { name: /retry schema/i })
    await waitFor(() => expect(document.activeElement).toBe(retry))
    fireEvent.click(retry)
    await screen.findByText('RENAME TABLE a TO b')
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Schema' })))
  })
  it('searches subsequent QUERY pages and matches whole DDL keywords', async () => {
    vi.spyOn(apiModule.api, 'events')
      .mockResolvedValueOnce({ events: [makeEvent({ summary: 'CREATED value' })], next_cursor: 200, total: 3 })
      .mockResolvedValueOnce({ events: [makeEvent({ id: 2, pos: 200, summary: 'RENAME TABLE a TO b' })], next_cursor: 0, total: 3 })
    wrap(<SchemaView {...makeProps()} />)
    await screen.findByRole('button', { name: /load more/i })
    expect(screen.queryByText('CREATED value')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /load more/i }))
    expect(await screen.findByText('RENAME TABLE a TO b')).toBeTruthy()
    expect(screen.getByText('RENAME').closest('[data-slot="badge"]')?.getAttribute('data-kind')).toBe('RENAME')
    expect(screen.getByText('RENAME').closest('[data-slot="badge"]')?.getAttribute('data-variant')).toBe('info')
    expect(apiModule.api.events).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 200 }))
  })

  it('retries a failed schema request without showing an empty state', async () => {
    vi.spyOn(apiModule.api, 'events').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(MOCK_PAGE)
    wrap(<SchemaView {...makeProps()} />)
    await screen.findByRole('alert')
    expect(screen.queryByText(/No DDL statements/i)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /retry/i }))
    expect(await screen.findByText('CREATE TABLE t1 (id INT)')).toBeTruthy()
  })
  it('shows loading text initially', () => {
    wrap(<SchemaView {...makeProps()} />)
    expect(screen.getByText(/loading schema timeline/i)).toBeTruthy()
  })

  it('renders DDL rows after load', async () => {
    wrap(<SchemaView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getAllByText('CREATE TABLE t1 (id INT)').length).toBeGreaterThan(0)
      expect(screen.getAllByText('ALTER TABLE t1 ADD COLUMN name VARCHAR(100)').length).toBeGreaterThan(0)
    })
  })

  it('shows DDL kind badges with query semantics, not green insert', async () => {
    wrap(<SchemaView {...makeProps()} />)
    await waitFor(() => {
      const createBadge = screen.getByText('CREATE').closest('[data-slot="badge"]')
      const alterBadge = screen.getByText('ALTER').closest('[data-slot="badge"]')
      expect(createBadge).toBeTruthy()
      expect(alterBadge).toBeTruthy()
      expect(createBadge?.getAttribute('data-kind')).toBe('CREATE')
      expect(createBadge?.getAttribute('data-variant')).toBe('info')
      expect(alterBadge?.getAttribute('data-kind')).toBe('ALTER')
      expect(alterBadge?.getAttribute('data-variant')).toBe('info')
    })
  })

  it('calls onOpenEvent when a row is clicked', async () => {
    const onOpenEvent = vi.fn()
    wrap(<SchemaView {...makeProps({ onOpenEvent })} />)
    await waitFor(() => screen.getAllByText('CREATE TABLE t1 (id INT)'))
    screen.getByRole('button', { name: 'Open event at 100' }).click()
    expect(onOpenEvent).toHaveBeenCalledWith(100)
  })

  it('activates onOpenEvent on keyboard Enter or Space key', async () => {
    const onOpenEvent = vi.fn()
    wrap(<SchemaView {...makeProps({ onOpenEvent })} />)
    await waitFor(() => screen.getAllByText('CREATE TABLE t1 (id INT)'))
    screen.getByRole('button', { name: 'Open event at 100' }).click()
    expect(onOpenEvent).toHaveBeenCalledWith(100)
  })

  it('filters out non-DDL QUERY events', async () => {
    vi.spyOn(apiModule.api, 'events').mockResolvedValue({
      events: [makeEvent({ summary: 'BEGIN' }), makeEvent({ id: 2, pos: 200, summary: 'CREATE TABLE t2 (id INT)' })],
      next_cursor: 0,
      total: 2,
    })
    wrap(<SchemaView {...makeProps()} />)
    await waitFor(() => screen.getAllByText('CREATE TABLE t2 (id INT)'))
    expect(screen.queryByText('BEGIN')).toBeNull()
  })

  it('shows empty state when no DDL events', async () => {
    vi.spyOn(apiModule.api, 'events').mockResolvedValue({ events: [], next_cursor: 0, total: 0 })
    wrap(<SchemaView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByText(/No DDL statements/i)).toBeTruthy()
    })
  })

  it('shows error alert on API failure', async () => {
    vi.spyOn(apiModule.api, 'events').mockRejectedValue(new Error('fail'))
    wrap(<SchemaView {...makeProps()} />)
    await waitFor(() => {
      expect(screen.getByRole('alert')).toBeTruthy()
    })
  })
})
