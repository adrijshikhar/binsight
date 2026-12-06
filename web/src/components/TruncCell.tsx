import { useEffect, useRef, useState } from 'react'
import { TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { api } from '../lib/api'

interface TruncCellProps {
  label: string
  className: string
  fileId?: number
  pos?: number
  mono?: boolean
}

export default function TruncCell({ label, className, fileId, pos, mono }: TruncCellProps) {
  const ref = useRef<HTMLTableCellElement>(null)
  const popupRef = useRef<HTMLDivElement>(null)
  const identity = `${fileId}:${pos}:${label}`
  const current = useRef(identity)
  const generation = useRef(0)
  if (current.current !== identity) generation.current++
  current.current = identity
  const [result, setResult] = useState<{ identity: string, text: string, failed?: boolean } | null>(null)
  const [open, setOpen] = useState(false)
  const [container, setContainer] = useState<HTMLElement | null>(null)
  const inFlight = useRef<number | null>(null)
  const detail = fileId != null && pos != null

  const reveal = () => {
    const el = ref.current
    if (!label || (!detail && (!el || el.scrollWidth <= el.clientWidth + 1))) return
    setContainer(el?.closest('main') ?? null)
    setOpen(true)
    if (!detail || (result?.identity === identity && !result.failed) || inFlight.current === generation.current) return
    const request = generation.current
    inFlight.current = request
    setResult({ identity, text: 'Loading…' })
    api.detail(fileId, pos).then(d => {
      if (generation.current === request) setResult({ identity, text: d.decoded?.sql || label })
    }).catch(() => {
      if (generation.current === request) setResult({ identity, text: 'Unable to load full text. Click or press Enter or Space to retry.', failed: true })
    }).finally(() => {
      if (inFlight.current === request) inFlight.current = null
    })
  }

  useEffect(() => {
    if (open) reveal()
  }, [identity])

  return (
    <Tooltip open={open} onOpenChange={next => { if (!next) setOpen(false) }}>
      <TooltipTrigger render={
        <TableCell ref={ref} className={className} tabIndex={0} aria-label={label || undefined} translate="no"
          onMouseEnter={reveal} onFocus={reveal} onClick={event => { if (result?.identity === identity && result.failed) { event.stopPropagation(); reveal() } }} onKeyDown={event => {
            if ((event.key === 'Enter' || event.key === ' ') && result?.identity === identity && result.failed) { event.preventDefault(); event.stopPropagation(); reveal(); return }
            const viewport = popupRef.current?.querySelector<HTMLElement>('[data-slot="tooltip-viewport"]')
            if (!viewport || viewport.scrollHeight <= viewport.clientHeight) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              viewport.scrollTop += event.key === 'ArrowDown' ? 40 : -40
            }
          }}>
          {mono ? <code>{label}</code> : label}
        </TableCell>
      } />
      <TooltipPopup ref={popupRef} align="center" side="bottom" className="trunc-popup" portalProps={container ? { container } : undefined}
        style={container ? { width: Math.min(512, container.clientWidth - 16) } : undefined}>
        {result?.identity === identity && (result.failed || result.text === 'Loading…') ? result.text : <span translate="no">{result?.identity === identity ? result.text : label}</span>}
      </TooltipPopup>
    </Tooltip>
  )
}
