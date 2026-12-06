import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import React from 'react'
import TruncCell from './TruncCell'
import { TooltipProvider } from './ui/tooltip'
import userEvent from '@testing-library/user-event'

// jsdom doesn't implement matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

vi.mock('../lib/api', () => ({
  api: {
    detail: vi.fn(),
  },
}))

import { api } from '../lib/api'

function wrap(ui: React.ReactNode) {
  return render(<TooltipProvider delay={0}><div data-theme="dark">{ui}</div></TooltipProvider>)
}

function renderInTable(ui: React.ReactNode) {
  return wrap(
    <table>
      <tbody>
        <tr>{ui}</tr>
      </tbody>
    </table>,
  )
}

describe('TruncCell', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('renders label text', () => {
    renderInTable(<TruncCell label="SELECT 1" className="tbl" />)
    expect(screen.getByText('SELECT 1')).toBeTruthy()
  })

  it('tooltip is disabled when not truncated (scrollWidth <= clientWidth)', () => {
    renderInTable(<TruncCell label="short" className="tbl" />)
    const td = screen.getByText('short')
    // jsdom: scrollWidth == clientWidth == 0 → not truncated
    fireEvent.mouseEnter(td)
    // With truncated=false, the Tooltip is disabled - no tooltip role in DOM
    expect(screen.queryByRole('tooltip')).toBeFalsy()
  })

  it('tooltip is enabled when truncated (scrollWidth > clientWidth + 1)', () => {
    renderInTable(<TruncCell label="a very long text that is clipped" className="tbl" />)
    const td = screen.getByText('a very long text that is clipped')

    // Simulate a truncated cell
    Object.defineProperty(td, 'scrollWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(td, 'clientWidth', { configurable: true, get: () => 100 })

    fireEvent.mouseEnter(td)
    // After hover with truncated=true, aria-label should be set
    expect(td.getAttribute('aria-label')).toBe('a very long text that is clipped')
  })

  it('applies monospace font family when mono prop is true', () => {
    renderInTable(<TruncCell label="SELECT 1" className="tbl" mono />)
    const td = screen.getByText('SELECT 1')
    expect(td.tagName).toBe('CODE')
  })

  it('does not apply monospace font family when mono is not set', () => {
    renderInTable(<TruncCell label="SELECT 1" className="tbl" />)
    const td = screen.getByText('SELECT 1')
    const style = td.getAttribute('style') ?? ''
    expect(style).not.toContain('monospace')
  })

  it('fetches api.detail on truncated hover when fileId and pos are provided', async () => {
    const mockDetail = vi.mocked(api.detail)
    mockDetail.mockResolvedValue({
      decoded: { sql: 'SELECT * FROM users WHERE id = 42' },
    } as Awaited<ReturnType<typeof api.detail>>)

    renderInTable(<TruncCell label="SELECT * FROM users…" className="tbl" fileId={1} pos={100} />)
    const td = screen.getByText('SELECT * FROM users…')

    Object.defineProperty(td, 'scrollWidth', { configurable: true, get: () => 300 })
    Object.defineProperty(td, 'clientWidth', { configurable: true, get: () => 100 })

    fireEvent.mouseEnter(td)

    await waitFor(() => {
      expect(mockDetail).toHaveBeenCalledWith(1, 100)
    })
  })

  it('fetches the full statement when the server preview fits', async () => {
    const mockDetail = vi.mocked(api.detail)
    mockDetail.mockResolvedValue({ decoded: { sql: 'SELECT complete statement' } } as Awaited<ReturnType<typeof api.detail>>)

    renderInTable(<TruncCell label="short" className="tbl" fileId={1} pos={100} />)
    const td = screen.getByText('short')
    // scrollWidth <= clientWidth (jsdom default)
    await userEvent.hover(td)
    expect(await screen.findByText('SELECT complete statement')).toBeTruthy()
    expect(mockDetail).toHaveBeenCalledWith(1, 100)
    const viewport = document.querySelector('[data-slot="tooltip-viewport"]') as HTMLElement
    Object.defineProperty(viewport, 'scrollHeight', { configurable: true, value: 500 })
    Object.defineProperty(viewport, 'clientHeight', { configurable: true, value: 100 })
    fireEvent.keyDown(td, { key: 'ArrowDown' })
    expect(viewport.scrollTop).toBe(40)
  })

  it('ignores a stale response after reuse and retries an error on focus', async () => {
    const user = userEvent.setup()
    let resolveA!: (value: Awaited<ReturnType<typeof api.detail>>) => void
    vi.mocked(api.detail)
      .mockImplementationOnce(() => new Promise(resolve => { resolveA = resolve }))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ decoded: { sql: 'statement B complete' } } as Awaited<ReturnType<typeof api.detail>>)
    const result = renderInTable(<TruncCell label="A…" className="tbl" fileId={1} pos={1} />)
    await user.hover(screen.getByText('A…'))
    result.rerender(<TooltipProvider delay={0}><div data-theme="dark"><table><tbody><tr><TruncCell label="B…" className="tbl" fileId={1} pos={2} /></tr></tbody></table></div></TooltipProvider>)
    await user.hover(screen.getByRole('cell', { name: 'B…' }))
    resolveA({ decoded: { sql: 'statement A stale' } } as Awaited<ReturnType<typeof api.detail>>)
    expect(await screen.findByText(/unable to load/i)).toBeTruthy()
    expect(screen.queryByText('statement A stale')).toBeNull()
    expect(screen.getByText(/press Enter or Space to retry/i)).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('cell', { name: 'B…' }), { key: 'Enter' })
    expect(await screen.findByText('statement B complete')).toBeTruthy()
  })

  it.each(['click', 'Enter', ' '])('retries with %s without activating the enclosing row', async (action) => {
    const rowActivate = vi.fn()
    vi.mocked(api.detail).mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ decoded: { sql: 'Recovered SQL' } } as Awaited<ReturnType<typeof api.detail>>)
    wrap(<table><tbody><tr onClick={rowActivate} onKeyDown={rowActivate}><TruncCell label="preview" className="tbl" fileId={1} pos={3} /></tr></tbody></table>)
    const cell = screen.getByRole('cell', { name: 'preview' })
    fireEvent.mouseEnter(cell)
    expect(await screen.findByText(/unable to load/i)).toBeTruthy()
    if (action === 'click') fireEvent.click(cell)
    else fireEvent.keyDown(cell, { key: action })
    expect(await screen.findByText('Recovered SQL')).toBeTruthy()
    expect(rowActivate).not.toHaveBeenCalled()
  })

  it('does not fetch api.detail when fileId or pos is missing', () => {
    const mockDetail = vi.mocked(api.detail)

    renderInTable(<TruncCell label="long text clipped" className="tbl" fileId={1} />)
    const td = screen.getByText('long text clipped')

    Object.defineProperty(td, 'scrollWidth', { configurable: true, get: () => 300 })
    Object.defineProperty(td, 'clientWidth', { configurable: true, get: () => 100 })

    fireEvent.mouseEnter(td)

    expect(mockDetail).not.toHaveBeenCalled()
  })
})
