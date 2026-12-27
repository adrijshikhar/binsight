type Panel = 'sidebar' | 'inspector'

const active = new Map<Panel, () => void>()

export function cancelPanelMotion(panel: Panel) {
  active.get(panel)?.()
}

function runPanelMotion(element: HTMLElement, panel: Panel, exiting: boolean, ghost?: HTMLElement) {
  cancelPanelMotion(panel)
  const preference = window.matchMedia?.('(prefers-reduced-motion: reduce)')
  if (preference?.matches || typeof element.animate !== 'function') {
    ghost?.remove()
    return
  }
  const tokens = getComputedStyle(document.documentElement)
  const duration = Number.parseFloat(tokens.getPropertyValue('--panel-motion-duration-ms'))
  const opacity = Number.parseFloat(tokens.getPropertyValue('--panel-motion-opacity'))
  const restOpacity = Number.parseFloat(tokens.getPropertyValue('--panel-motion-rest-opacity'))
  const easing = tokens.getPropertyValue('--control-motion-ease').trim()
  const transform = tokens.getPropertyValue(`--panel-motion-${panel}-transform`).trim()
  const restTransform = tokens.getPropertyValue('--panel-motion-rest-transform').trim()
  if (
    !Number.isFinite(duration) ||
    !Number.isFinite(opacity) ||
    !Number.isFinite(restOpacity) ||
    !easing ||
    !transform ||
    !restTransform
  ) {
    ghost?.remove()
    return
  }
  const hidden = { opacity, transform }
  const shown = { opacity: restOpacity, transform: restTransform }
  const animation = element.animate(exiting ? [shown, hidden] : [hidden, shown], { duration, easing })
  const cleanup = () => {
    animation.cancel()
    ghost?.remove()
    preference?.removeEventListener?.('change', onPreference)
    if (active.get(panel) === cleanup) active.delete(panel)
  }
  const onPreference = (event: MediaQueryListEvent) => {
    if (event.matches) cleanup()
  }
  active.set(panel, cleanup)
  preference?.addEventListener?.('change', onPreference)
  animation.onfinish = cleanup
}

export function animatePanelEnter(element: HTMLElement | null, panel: Panel) {
  if (element) runPanelMotion(element, panel, false)
}

export function animatePanelExit(element: HTMLElement | null, panel: Panel) {
  if (!element) return
  cancelPanelMotion(panel)
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || typeof element.animate !== 'function') return
  const bounds = element.getBoundingClientRect()
  const ghost = element.cloneNode(false) as HTMLElement
  ghost.classList.add('workspace-motion-ghost')
  ghost.setAttribute('aria-hidden', 'true')
  ghost.setAttribute('inert', '')
  ghost.removeAttribute('id')
  Object.assign(ghost.style, {
    left: `${bounds.left}px`,
    top: `${bounds.top}px`,
    width: `${bounds.width}px`,
    height: `${bounds.height}px`,
  })
  document.body.append(ghost)
  runPanelMotion(ghost, panel, true, ghost)
}
