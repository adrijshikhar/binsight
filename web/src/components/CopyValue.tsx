import { useEffect, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import { useMediaQuery } from '../lib/useMediaQuery'
import { Button } from './ui/button'
import { Tooltip, TooltipPopup, TooltipTrigger } from './ui/tooltip'

type FadeComponent = typeof import('@animate-ui/react/primitives/effects/fade').Fade
let loadedFade: FadeComponent | undefined
let fadeLoad: Promise<void> | undefined

function prepareFade() {
  if (typeof IntersectionObserver === 'undefined') return
  fadeLoad ??= import('@animate-ui/react/primitives/effects/fade')
    .then(({ Fade }) => {
      loadedFade = Fade
    })
    .catch(() => {})
}

export function CopyValue({ value, label }: { value: string; label: string }) {
  const [status, setStatus] = useState<{ request: number; message: string; fade?: FadeComponent }>()
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  const timer = useRef<number | undefined>(undefined)
  const request = useRef(0)
  useEffect(() => {
    if (reduceMotion) setStatus((current) => (current?.fade ? { ...current, fade: undefined } : current))
  }, [reduceMotion])
  useEffect(() => {
    request.current++
    setStatus(undefined)
    window.clearTimeout(timer.current)
    return () => {
      request.current++
      window.clearTimeout(timer.current)
    }
  }, [label, value])
  return (
    <span className="inspector-copy">
      <Tooltip disabled={Boolean(status)}>
        <TooltipTrigger
          render={
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Copy ${label}`}
              onPointerEnter={() => {
                if (!reduceMotion) prepareFade()
              }}
              onPointerDown={() => {
                if (!reduceMotion) prepareFade()
              }}
              onClick={async (event) => {
                const pointer = event.detail > 0
                const current = ++request.current
                let message = 'Copied'
                try {
                  await navigator.clipboard.writeText(value)
                } catch {
                  message = 'Copy failed'
                }
                if (current !== request.current) return
                window.clearTimeout(timer.current)
                setStatus({
                  request: current,
                  message,
                  fade:
                    pointer && !reduceMotion && typeof IntersectionObserver !== 'undefined' ? loadedFade : undefined,
                })
                if (message === 'Copied') timer.current = window.setTimeout(() => setStatus(undefined), 2300)
              }}
            >
              {status?.message === 'Copied' ? (
                status.fade && !reduceMotion ? (
                  <status.fade key={status.request} asChild transition={{ duration: 0.12, ease: [0.23, 1, 0.32, 1] }}>
                    <span aria-hidden="true">
                      <Check size={16} className="size-4" />
                    </span>
                  </status.fade>
                ) : (
                  <Check size={16} className="size-4" aria-hidden="true" />
                )
              ) : (
                <Copy aria-hidden="true" />
              )}
            </Button>
          }
        />
        <TooltipPopup>Copy {label}</TooltipPopup>
      </Tooltip>
      <span role="status">{status && <span key={status.request}>{status.message}</span>}</span>
    </span>
  )
}
