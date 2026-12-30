import { render, screen, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ColorSchemeProvider, useColorScheme } from './colorScheme'
import indexHtml from '../../index.html?raw'

function TestConsumer() {
  const { preference, resolved, setPreference } = useColorScheme()
  return (
    <div>
      <span data-testid="preference">{preference}</span>
      <span data-testid="resolved">{resolved}</span>
      <button onClick={() => setPreference('light')}>Set Light</button>
      <button onClick={() => setPreference('dark')}>Set Dark</button>
      <button onClick={() => setPreference('auto')}>Set Auto</button>
    </div>
  )
}

describe('colorScheme', () => {
  const STORAGE_KEY = 'mantine-color-scheme-value'
  let store: Record<string, string> = {}

  beforeEach(() => {
    store = {}
    const mockStorage = {
      getItem: (k: string) => store[k] ?? null,
      setItem: (k: string, v: string) => {
        store[k] = v
      },
      removeItem: (k: string) => {
        delete store[k]
      },
      clear: () => {
        store = {}
      },
      length: 0,
      key: (i: number) => Object.keys(store)[i] ?? null,
    }
    Object.defineProperty(window, 'localStorage', {
      value: mockStorage,
      writable: true,
      configurable: true,
    })
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      writable: true,
      configurable: true,
    })

    document.documentElement.removeAttribute('data-theme')
    document.documentElement.classList.remove('dark')
    document.head.innerHTML =
      '<meta name="theme-color" content="#010102"><meta name="color-scheme" content="dark light">'
  })

  it('defaults to dark when preference is absent or invalid', () => {
    render(
      <ColorSchemeProvider>
        <TestConsumer />
      </ColorSchemeProvider>,
    )

    expect(screen.getByTestId('preference').textContent).toBe('dark')
    expect(screen.getByTestId('resolved').textContent).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('loads stored light preference from localStorage', () => {
    localStorage.setItem(STORAGE_KEY, 'light')

    render(
      <ColorSchemeProvider>
        <TestConsumer />
      </ColorSchemeProvider>,
    )

    expect(screen.getByTestId('preference').textContent).toBe('light')
    expect(screen.getByTestId('resolved').textContent).toBe('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it('sets preference and updates DOM and localStorage', async () => {
    render(
      <ColorSchemeProvider>
        <TestConsumer />
      </ColorSchemeProvider>,
    )

    await userEvent.click(screen.getByText('Set Light'))

    expect(screen.getByTestId('preference').textContent).toBe('light')
    expect(screen.getByTestId('resolved').textContent).toBe('light')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)

    await userEvent.click(screen.getByText('Set Dark'))

    expect(screen.getByTestId('preference').textContent).toBe('dark')
    expect(screen.getByTestId('resolved').textContent).toBe('dark')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('dark')
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    expect(document.documentElement.classList.contains('dark')).toBe(true)
  })

  it('handles auto mode with matchMedia', async () => {
    // Mock matchMedia returning false for dark (i.e. light OS theme)
    window.matchMedia = vi.fn().mockImplementation((query) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }))

    render(
      <ColorSchemeProvider>
        <TestConsumer />
      </ColorSchemeProvider>,
    )

    await userEvent.click(screen.getByText('Set Auto'))

    expect(screen.getByTestId('preference').textContent).toBe('auto')
    expect(screen.getByTestId('resolved').textContent).toBe('light')
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(document.documentElement.classList.contains('dark')).toBe(false)
  })

  it.each([
    [{}, false, 'dark'],
    [{ 'binsight-theme': 'light' }, true, 'light'],
    [{ 'binsight-theme': 'dark' }, false, 'dark'],
    [{ 'binsight-theme': 'midnight' }, false, 'midnight'],
    [{ 'mantine-color-scheme-value': 'light' }, true, 'light'],
    [{ 'binsight-theme': 'invalid', 'mantine-color-scheme-value': 'light' }, false, 'dark'],
    [{ 'binsight-theme': 'auto' }, false, 'light'],
    [{ 'binsight-theme': 'auto' }, true, 'dark'],
  ])('applies the HTML bootstrap before the module for %o', (saved, systemDark, expected) => {
    Object.assign(store, saved)
    window.matchMedia = vi.fn().mockReturnValue({ matches: systemDark })
    document.head.innerHTML =
      '<meta name="theme-color" content="#010102"><meta name="color-scheme" content="dark light">'
    const script = indexHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1]
    expect(script).toBeTruthy()
    window.eval(script!)
    expect(document.documentElement.dataset.theme).toBe(expected)
    expect(document.documentElement.classList.contains('dark')).toBe(expected !== 'light')
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe(
      expected === 'light' ? 'light' : 'dark',
    )
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe(
      expected === 'midnight' ? '#010102' : expected === 'dark' ? '#141516' : '#f5f7fb',
    )
  })

  it('falls back to dark when storage or matchMedia is unavailable', () => {
    const script = indexHtml.match(/<script>([\s\S]*?)<\/script>/)?.[1]
    expect(script).toBeTruthy()
    vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    window.eval(script!)
    expect(document.documentElement.dataset.theme).toBe('dark')
    vi.restoreAllMocks()
    store['binsight-theme'] = 'auto'
    window.matchMedia = undefined as unknown as typeof window.matchMedia
    window.eval(script!)
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('updates browser surfaces when the preference changes', async () => {
    document.head.innerHTML =
      '<meta name="theme-color" content="#010102"><meta name="color-scheme" content="dark light">'
    render(
      <ColorSchemeProvider>
        <TestConsumer />
      </ColorSchemeProvider>,
    )
    await userEvent.click(screen.getByText('Set Light'))
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light')
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute('content')).toBe('#f5f7fb')
  })

  it('follows system changes in auto and cross-tab preference changes', () => {
    let onChange: (event: { matches: boolean }) => void = () => {}
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: (_: string, handler: typeof onChange) => {
        onChange = handler
      },
      removeEventListener: vi.fn(),
    })
    store['binsight-theme'] = 'auto'
    render(
      <ColorSchemeProvider>
        <TestConsumer />
      </ColorSchemeProvider>,
    )
    expect(screen.getByTestId('resolved').textContent).toBe('light')
    act(() => onChange({ matches: true }))
    expect(screen.getByTestId('resolved').textContent).toBe('dark')
    store['binsight-theme'] = 'light'
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'binsight-theme', newValue: 'light' })))
    expect(screen.getByTestId('preference').textContent).toBe('light')
    expect(document.querySelector('meta[name="color-scheme"]')?.getAttribute('content')).toBe('light')
  })

  it.each([
    [null, 'standard'],
    ['invalid', 'standard'],
    ['compact', 'compact'],
  ])('loads saved density %s as %s before and after React mounts', (saved, expected) => {
    if (saved) store['binsight-density'] = saved
    window.eval(indexHtml.match(/<script>([\s\S]*?)<\/script>/)![1])
    expect(document.documentElement.dataset.workspaceDensity).toBe(expected)
    render(
      <ColorSchemeProvider>
        <TestConsumer />
      </ColorSchemeProvider>,
    )
    expect(document.documentElement.dataset.workspaceDensity).toBe(expected)
  })
})
