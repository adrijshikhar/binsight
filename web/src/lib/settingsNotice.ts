import { toastManager } from '@/components/ui/toast'

export function notifySettings(title: string) {
  let remaining = 4000
  let startedAt = 0
  let timer: number | undefined
  let hovered = false
  let focused = false
  let closed = false
  let invoker: HTMLElement | null = null
  let root: HTMLElement | null = null
  const syncTimer = () => {
    if (closed) return
    if (hovered || focused) {
      if (timer === undefined) return
      window.clearTimeout(timer)
      timer = undefined
      remaining = Math.max(0, remaining - (Date.now() - startedAt))
    } else if (timer === undefined) {
      startedAt = Date.now()
      timer = window.setTimeout(() => toastManager.close(id), remaining)
    }
  }

  const id = toastManager.add({
    type: 'success',
    title,
    // The stock viewport resumes its timer on pointer exit even when a child is focused.
    timeout: 0,
    onClose: () => {
      closed = true
      window.clearTimeout(timer)
    },
    actionProps: {
      children: 'Dismiss',
      'aria-label': `Dismiss ${title}`,
      onClick: () => {
        const restore = root?.contains(document.activeElement) && invoker?.isConnected ? invoker : null
        toastManager.close(id)
        restore?.focus()
      },
    },
    data: {
      rootProps: {
        onMouseEnter: () => {
          hovered = true
          syncTimer()
        },
        onMouseLeave: () => {
          hovered = false
          syncTimer()
        },
        onFocus: (event?: React.FocusEvent<HTMLElement>) => {
          if (event && !event.currentTarget.contains(event.relatedTarget)) {
            root = event.currentTarget
            invoker = event.relatedTarget instanceof HTMLElement ? event.relatedTarget : null
          }
          focused = true
          syncTimer()
        },
        onBlur: (event: React.FocusEvent<HTMLElement>) => {
          if (event.currentTarget.contains(event.relatedTarget)) return
          focused = false
          syncTimer()
        },
      },
    },
  })
  syncTimer()
}
