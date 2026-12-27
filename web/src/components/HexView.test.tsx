import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import HexView from './HexView'
import { api } from '../lib/api'
import type { HexResult } from '../lib/types'

// Mock the api module
vi.mock('../lib/api', () => ({
  api: {
    hex: vi.fn(),
  },
}))

const mockHexResult: HexResult = {
  bytes: btoa('test byte stream for hex view testing!!'),
  pos: 100,
  win_start: 0,
  total: 40,
  annotations: [
    { field: 'timestamp', start: 0, end: 4, value: '1700000000' },
    { field: 'type_code', start: 4, end: 5, value: 'QUERY' },
  ],
  crc_checked: true,
  crc_valid: true,
}

describe('HexView', () => {
  it('restores byte focus after an event change without stealing focus moved during loading', async () => {
    let resolveNext!: (value: HexResult) => void
    vi.mocked(api.hex)
      .mockResolvedValueOnce(mockHexResult)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          resolveNext = resolve
        }),
      )
    const { rerender, container } = render(
      <aside>
        <button role="tab" aria-selected="true">
          Hex
        </button>
        <button>Elsewhere</button>
        <HexView fileId={1} pos={100} />
      </aside>,
    )
    await screen.findByLabelText('Hex bytes')
    container.querySelector<HTMLElement>('[data-byte="1"]')!.focus()
    rerender(
      <aside>
        <button role="tab" aria-selected="true">
          Hex
        </button>
        <button>Elsewhere</button>
        <HexView fileId={1} pos={200} />
      </aside>,
    )
    expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Hex' }))
    resolveNext({ ...mockHexResult, pos: 200 })
    await waitFor(() => expect(document.activeElement?.getAttribute('data-byte')).toBe('0'))
    let resolveThird!: (value: HexResult) => void
    vi.mocked(api.hex).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveThird = resolve
      }),
    )
    rerender(
      <aside>
        <button role="tab" aria-selected="true">
          Hex
        </button>
        <button>Elsewhere</button>
        <HexView fileId={1} pos={300} />
      </aside>,
    )
    screen.getByRole('button', { name: 'Elsewhere' }).focus()
    resolveThird({ ...mockHexResult, pos: 300 })
    await screen.findByText(/File offsets 300/)
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }))
  })
  it('keeps keyboard navigation anchored to the focused byte after a hover', async () => {
    vi.mocked(api.hex).mockResolvedValueOnce(mockHexResult)
    const { container } = render(<HexView fileId={1} pos={3000000000} />)
    await screen.findByLabelText('Hex bytes')
    const byte = container.querySelector<HTMLElement>('[data-byte="12"]')!
    expect(container.querySelector<HTMLElement>('.inspector-hex-offset')?.style.width).toBe('10ch')
    byte.focus()
    fireEvent.focus(byte)
    fireEvent.mouseEnter(container.querySelector('[data-byte="20"]')!)
    expect(container.querySelector('[data-byte][tabindex="0"]')).toBe(byte)
    expect(container.querySelector('[data-byte="20"]')?.hasAttribute('data-selected')).toBe(true)
    fireEvent.keyDown(byte, { key: 'ArrowRight' })
    expect(document.activeElement?.getAttribute('data-byte')).toBe('13')
  })
  it('highlights SQL only when exact bytes precede the CRC annotation', async () => {
    const sql = 'SELECT\n  1'
    vi.mocked(api.hex).mockResolvedValue({
      ...mockHexResult,
      bytes: btoa(`abcd${sql}zzzz`),
      total: 8 + sql.length,
      annotations: [{ field: 'crc32', start: 4 + sql.length, end: 8 + sql.length, value: 'crc' }],
    })
    const { container } = render(<HexView fileId={1} pos={100} sql={sql} />)
    const source = await screen.findByRole('region', { name: 'SQL bytes' })
    expect(source.textContent).toBe(sql)
    expect(source.tabIndex).toBe(0)
    expect(container.querySelectorAll('[data-sql]').length).toBe(sql.length * 2)
    const first = container.querySelector<HTMLElement>('[data-byte="0"]')!
    first.focus()
    fireEvent.keyDown(first, { key: 'End' })
    expect(document.activeElement?.getAttribute('data-byte')).toBe(String(7 + sql.length))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(first)
  })
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows loading state initially while fetching bytes', () => {
    vi.mocked(api.hex).mockImplementation(() => new Promise(() => {}))
    render(<HexView fileId={1} pos={100} />)
    expect(screen.getByText(/loading/i)).toBeTruthy()
  })

  it('renders offsets, hex values, and CRC32 valid badge', async () => {
    vi.mocked(api.hex).mockResolvedValueOnce(mockHexResult)
    render(<HexView fileId={1} pos={100} />)

    await waitFor(() => {
      expect(screen.getByText('100')).toBeTruthy()
    })
    expect(screen.getByText(/CRC32/i)).toBeTruthy()
    expect(screen.getByText(/valid/i)).toBeTruthy()
    expect(screen.getByText(/File offsets 100 to 138/i)).toBeTruthy()
    expect(screen.getByRole('status').textContent).toContain('Hover or focus a byte')
  })

  it('highlights the same byte in hex and ASCII with the keyboard', async () => {
    vi.mocked(api.hex).mockResolvedValueOnce(mockHexResult)
    const { container } = render(<HexView fileId={1} pos={100} />)
    const bytes = await screen.findByLabelText('Hex bytes')
    fireEvent.keyDown(bytes, { key: 'ArrowRight' })
    expect(container.querySelectorAll('.inspector-hex-row [data-selected]').length).toBe(2)
    expect(screen.getByText(/Offset 100 · 0x74/)).toBeTruthy()
  })

  it('renders CRC32 MISMATCH when crc is invalid', async () => {
    vi.mocked(api.hex).mockResolvedValueOnce({
      ...mockHexResult,
      crc_valid: false,
    })
    render(<HexView fileId={1} pos={100} />)

    await waitFor(() => {
      expect(screen.getByText(/MISMATCH/i)).toBeTruthy()
    })
  })

  it('shows error banner and allows retry on request failure', async () => {
    vi.mocked(api.hex).mockRejectedValueOnce(new Error('Network error loading hex'))
    render(<HexView fileId={1} pos={100} />)

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('Network error loading hex')

    // Prepare success response for retry
    vi.mocked(api.hex).mockResolvedValueOnce(mockHexResult)
    const retryBtn = screen.getByRole('button', { name: /retry/i })
    fireEvent.click(retryBtn)

    await waitFor(() => {
      expect(screen.getByText('100')).toBeTruthy()
    })
    expect(vi.mocked(api.hex)).toHaveBeenCalledTimes(2)
  })

  it('cancels pending request when fileId or pos changes', async () => {
    let resolveFirst: (value: HexResult) => void
    const firstPromise = new Promise<HexResult>((res) => {
      resolveFirst = res
    })

    const secondResult: HexResult = {
      ...mockHexResult,
      bytes: btoa('second event bytes'),
      total: 18,
    }

    vi.mocked(api.hex).mockReturnValueOnce(firstPromise).mockResolvedValueOnce(secondResult)

    const { rerender } = render(<HexView fileId={1} pos={100} />)

    // Change pos before first request resolves
    rerender(<HexView fileId={1} pos={200} />)

    // Now resolve first promise
    resolveFirst!(mockHexResult)

    // Verify second request took precedence
    await waitFor(() => {
      expect(screen.getByText(/File offsets 200 to 217/i)).toBeTruthy()
    })
  })

  it('paginates large events with next button', async () => {
    const largeResult: HexResult = {
      ...mockHexResult,
      win_start: 0,
      total: 8192,
    }
    const page2Result: HexResult = {
      ...mockHexResult,
      win_start: 4096,
      total: 8192,
    }

    vi.mocked(api.hex).mockResolvedValueOnce(largeResult).mockResolvedValueOnce(page2Result)

    render(<HexView fileId={1} pos={100} />)

    await waitFor(() => {
      expect(screen.getByRole('button', { name: /next/i })).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: /next/i }))

    await waitFor(() => {
      expect(vi.mocked(api.hex)).toHaveBeenCalledWith(1, 100, 4096, 4096)
    })
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: /prev/i })))
  })
})
