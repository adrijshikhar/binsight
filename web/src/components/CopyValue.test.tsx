import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CopyValue } from './CopyValue'
import { TooltipProvider } from './ui/tooltip'

afterEach(() => vi.unstubAllGlobals())
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
})

vi.mock('@animate-ui/react/primitives/effects/fade', () => ({
  Fade: ({ children }: { children: React.ReactNode }) => <span data-testid="copy-motion">{children}</span>,
}))

it('animates pointer success only and stops if reduced motion is enabled', async () => {
  vi.stubGlobal('IntersectionObserver', class {})
  let listener: ((event: MediaQueryListEvent) => void) | undefined
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: (_: string, callback: typeof listener) => (listener = callback),
    removeEventListener: () => {},
  }))
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  render(<CopyValue label="SQL" value="SELECT 1" />)
  await user.hover(screen.getByRole('button', { name: 'Copy SQL' }))
  await act(async () => {
    await import('@animate-ui/react/primitives/effects/fade')
  })
  await user.click(screen.getByRole('button', { name: 'Copy SQL' }))
  expect(await screen.findByTestId('copy-motion')).toBeTruthy()
  act(() => listener?.({ matches: true } as MediaQueryListEvent))
  expect(screen.queryByTestId('copy-motion')).toBeNull()
  expect(screen.getByRole('button', { name: 'Copy SQL' }).querySelector('.lucide-check')).toBeTruthy()
  act(() => listener?.({ matches: false } as MediaQueryListEvent))
  expect(screen.queryByTestId('copy-motion')).toBeNull()
  await user.keyboard('{Enter}')
  expect(screen.queryByTestId('copy-motion')).toBeNull()
  expect(screen.getByRole('status').textContent).toBe('Copied')
})

it('keeps the check static without IntersectionObserver', async () => {
  vi.stubGlobal('IntersectionObserver', undefined)
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  render(<CopyValue label="SQL" value="SELECT 1" />)
  await user.click(screen.getByRole('button', { name: 'Copy SQL' }))
  expect(screen.getByRole('status').textContent).toBe('Copied')
  expect(screen.getByRole('button', { name: 'Copy SQL' }).querySelector('.lucide-check')).toBeTruthy()
  expect(screen.queryByTestId('copy-motion')).toBeNull()
})

it('keeps keyboard copy instant when motion is otherwise enabled', async () => {
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  render(<CopyValue label="SQL" value="SELECT 1" />)
  await user.tab()
  await user.keyboard('{Enter}')
  expect(screen.getByRole('status').textContent).toBe('Copied')
  expect(screen.queryByTestId('copy-motion')).toBeNull()
  expect(screen.getByRole('button', { name: 'Copy SQL' }).querySelector('.lucide-check')).toBeTruthy()
  await user.keyboard(' ')
  expect(screen.getByRole('button', { name: 'Copy SQL' }).querySelector('.lucide-check')).toBeTruthy()
})

it('retains a failure until retry and resets on changed evidence', async () => {
  const writeText = vi.fn().mockRejectedValueOnce(new Error('denied')).mockResolvedValue(undefined)
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockImplementation(writeText)
  const { rerender } = render(<CopyValue label="SQL" value=" SELECT 1" />)
  await user.click(screen.getByRole('button', { name: 'Copy SQL' }))
  expect(screen.getByRole('status').textContent).toBe('Copy failed')
  await user.click(screen.getByRole('button', { name: 'Copy SQL' }))
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Copied'))
  expect(writeText).toHaveBeenLastCalledWith(' SELECT 1')
  rerender(<CopyValue label="SQL" value="SELECT 2" />)
  expect(screen.getByRole('status').textContent).toBe('')
})

it('shows a keyboard hint and replaces it with one copy status', async () => {
  const user = userEvent.setup()
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
  render(
    <TooltipProvider delay={0}>
      <CopyValue label="SQL" value="SELECT 1" />
    </TooltipProvider>,
  )
  await user.tab()
  const button = screen.getByRole('button', { name: 'Copy SQL' })
  expect(document.activeElement).toBe(button)
  await waitFor(() => expect(button.hasAttribute('data-popup-open')).toBe(true))
  await user.keyboard('{Enter}')
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Copied'))
  await waitFor(() => expect(button.hasAttribute('data-popup-open')).toBe(false))
})

it.each(['Copied', 'Copy failed'])('announces repeated %s in the same live region', async (message) => {
  const user = userEvent.setup()
  const writeText = vi.spyOn(navigator.clipboard, 'writeText')
  if (message === 'Copied') writeText.mockResolvedValue(undefined)
  else writeText.mockRejectedValue(new Error('denied'))
  render(<CopyValue label="SQL" value="SELECT 1" />)
  const status = screen.getByRole('status')
  const updates: string[] = []
  const observer = new MutationObserver(() => updates.push(status.textContent ?? ''))
  observer.observe(status, { childList: true, characterData: true, subtree: true })
  try {
    await user.tab()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(writeText).toHaveBeenCalledTimes(2)
    expect(screen.getByRole('status')).toBe(status)
    expect(updates).toEqual([message, message])
  } finally {
    observer.disconnect()
  }
})

it('times each completed success and ignores an older pending request', async () => {
  userEvent.setup()
  vi.useFakeTimers()
  try {
    let failFirst: (reason: Error) => void = () => {}
    vi.spyOn(navigator.clipboard, 'writeText')
      .mockImplementationOnce(() => new Promise((_, reject) => (failFirst = reject)))
      .mockResolvedValue(undefined)
    render(<CopyValue label="SQL" value="SELECT 1" />)
    const button = screen.getByRole('button', { name: 'Copy SQL' })
    const status = screen.getByRole('status')
    await act(async () => fireEvent.click(button))
    await act(async () => fireEvent.click(button))
    expect(status.textContent).toBe('Copied')
    act(() => vi.advanceTimersByTime(2000))
    await act(async () => failFirst(new Error('late failure')))
    expect(status.textContent).toBe('Copied')
    await act(async () => fireEvent.click(button))
    act(() => vi.advanceTimersByTime(2299))
    expect(status.textContent).toBe('Copied')
    act(() => vi.advanceTimersByTime(1))
    expect(status.textContent).toBe('')
  } finally {
    vi.useRealTimers()
  }
})
