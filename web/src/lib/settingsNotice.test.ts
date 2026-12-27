import { afterEach, expect, it, vi } from 'vitest'
import { toastManager } from '@/components/ui/toast'
import { notifySettings } from './settingsNotice'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('keeps the four-second timer paused until both hover and focus have left', () => {
  vi.useFakeTimers()
  const add = vi.spyOn(toastManager, 'add').mockReturnValue('settings-notice')
  const close = vi.spyOn(toastManager, 'close').mockImplementation(() => {})
  notifySettings('Settings saved')
  const { rootProps: handlers } = add.mock.calls[0][0].data as {
    rootProps: {
      onMouseEnter: () => void
      onMouseLeave: () => void
      onFocus: () => void
      onBlur: (event: { currentTarget: HTMLElement; relatedTarget: HTMLElement | null }) => void
    }
  }
  vi.advanceTimersByTime(1500)
  handlers.onMouseEnter()
  handlers.onFocus()
  handlers.onMouseLeave()
  vi.advanceTimersByTime(5000)
  expect(close).not.toHaveBeenCalled()
  handlers.onBlur({ currentTarget: document.createElement('div'), relatedTarget: null })
  vi.advanceTimersByTime(2499)
  expect(close).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(close).toHaveBeenCalledExactlyOnceWith('settings-notice')
})

it('restores the element that handed focus to a dismissed notice', () => {
  const add = vi.spyOn(toastManager, 'add').mockReturnValue('notice')
  vi.spyOn(toastManager, 'close').mockImplementation(() => {})
  const invoker = document.createElement('button')
  const toast = document.createElement('div')
  const dismiss = document.createElement('button')
  toast.append(dismiss)
  document.body.append(invoker, toast)
  invoker.focus()
  notifySettings('Re-index scheduled')
  const notice = add.mock.calls[0][0]
  const handlers = (notice.data as { rootProps: { onFocus: (event: unknown) => void } }).rootProps
  handlers.onFocus({ currentTarget: toast, relatedTarget: invoker })
  dismiss.focus()
  ;(notice.actionProps?.onClick as () => void)()
  expect(document.activeElement).toBe(invoker)
  invoker.remove()
  toast.remove()
})

it('does not move focus if it has already left the notice', () => {
  const add = vi.spyOn(toastManager, 'add').mockReturnValue('notice')
  vi.spyOn(toastManager, 'close').mockImplementation(() => {})
  const first = document.createElement('button')
  const elsewhere = document.createElement('button')
  const toast = document.createElement('div')
  document.body.append(first, elsewhere, toast)
  notifySettings('Settings saved')
  const notice = add.mock.calls[0][0]
  const handlers = (notice.data as { rootProps: { onFocus: (event: unknown) => void } }).rootProps
  handlers.onFocus({ currentTarget: toast, relatedTarget: first })
  elsewhere.focus()
  ;(notice.actionProps?.onClick as () => void)()
  expect(document.activeElement).toBe(elsewhere)
  first.remove()
  elsewhere.remove()
  toast.remove()
})
