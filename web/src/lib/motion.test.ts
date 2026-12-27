import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { animatePanelEnter, animatePanelExit, cancelPanelMotion } from './motion'

const originalAnimate = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'animate')
beforeEach(() => {
  const style = document.documentElement.style
  style.setProperty('--panel-motion-duration-ms', '123')
  style.setProperty('--panel-motion-opacity', '0.7')
  style.setProperty('--panel-motion-rest-opacity', '1')
  style.setProperty('--panel-motion-rest-transform', 'translateX(0)')
  style.setProperty('--panel-motion-sidebar-transform', 'translateX(-9px)')
  style.setProperty('--panel-motion-inspector-transform', 'translateX(9px)')
  style.setProperty('--control-motion-ease', 'linear')
})
afterEach(() => {
  cancelPanelMotion('sidebar')
  cancelPanelMotion('inspector')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  if (originalAnimate) Object.defineProperty(HTMLElement.prototype, 'animate', originalAnimate)
  else delete (HTMLElement.prototype as { animate?: unknown }).animate
  document.body.replaceChildren()
  document.documentElement.removeAttribute('style')
})

it('uses a noninteractive snapshot for an exit and removes it when interrupted', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  const cancel = vi.fn()
  const animate = vi.fn(() => ({ cancel, onfinish: null }))
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate })
  const panel = document.createElement('aside')
  panel.innerHTML = '<button id="panel-action">Action</button>'
  document.body.append(panel)
  animatePanelExit(panel, 'sidebar')
  const ghost = document.querySelector('.workspace-motion-ghost')!
  expect(ghost.getAttribute('aria-hidden')).toBe('true')
  expect(ghost.hasAttribute('inert')).toBe(true)
  expect(ghost.children).toHaveLength(0)
  expect(ghost.querySelector('[id]')).toBeNull()
  expect(animate).toHaveBeenCalledTimes(1)
  expect(animate).toHaveBeenCalledWith(
    [
      { opacity: 1, transform: 'translateX(0)' },
      { opacity: 0.7, transform: 'translateX(-9px)' },
    ],
    { duration: 123, easing: 'linear' },
  )
  cancelPanelMotion('sidebar')
  expect(cancel).toHaveBeenCalledOnce()
  expect(document.querySelector('.workspace-motion-ghost')).toBeNull()
})

it('does not animate or create snapshots when reduced motion is requested', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  const animate = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'animate', { configurable: true, value: animate })
  const panel = document.createElement('aside')
  document.body.append(panel)
  animatePanelEnter(panel, 'inspector')
  animatePanelExit(panel, 'inspector')
  expect(animate).not.toHaveBeenCalled()
  expect(document.querySelector('.workspace-motion-ghost')).toBeNull()
})

it('cancels an active exit if reduced motion becomes enabled', () => {
  let listener: ((event: MediaQueryListEvent) => void) | undefined
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: (_: string, callback: typeof listener) => (listener = callback),
    removeEventListener: () => {},
  }))
  const cancel = vi.fn()
  Object.defineProperty(HTMLElement.prototype, 'animate', {
    configurable: true,
    value: () => ({ cancel, onfinish: null }),
  })
  const panel = document.createElement('aside')
  document.body.append(panel)
  animatePanelExit(panel, 'inspector')
  listener?.({ matches: true } as MediaQueryListEvent)
  expect(cancel).toHaveBeenCalledOnce()
  expect(document.querySelector('.workspace-motion-ghost')).toBeNull()
})
