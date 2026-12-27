import { useEffect, useState } from 'react'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipTrigger, TooltipPopup, TooltipCreateHandle } from '@/components/ui/tooltip'
import { api } from '../lib/api'
import { Check, Cross } from './icons'
import type { HexResult } from '../lib/types'

const HEX_WINDOW = 4096 // must match hexsvc.WindowBytes

interface Props {
  fileId: number
  pos: number
}

/**
 * HexView - paged hex dump for a single binlog event.
 *
 * Loads bytes in 4 KiB windows (server-side HexResult) and renders them as
 * offset + 16 × hex + ascii rows. Tooltips expose field annotations.
 * A prev/next pager navigates large events.
 */
export default function HexView({ fileId, pos }: Props) {
  const [hex, setHex] = useState<HexResult | null>(null)
  const [window, setWindow] = useState({ fileId, pos, start: 0 })
  const [retry, setRetry] = useState(0)
  const [err, setErr] = useState('')
  const [loadedKey, setLoadedKey] = useState('')
  const [tooltip] = useState(() => TooltipCreateHandle<string>())
  const winStart = window.fileId === fileId && window.pos === pos ? window.start : 0
  const resourceKey = `${fileId}:${pos}:${winStart}`

  useEffect(() => {
    let cancelled = false
    setHex(null)
    setErr('')
    setLoadedKey(resourceKey)
    api.hex(fileId, pos, winStart, HEX_WINDOW)
      .then((result) => { if (!cancelled) setHex(result) })
      .catch((error: unknown) => { if (!cancelled) setErr(error instanceof Error ? error.message : String(error)) })
    return () => { cancelled = true }
  }, [fileId, pos, winStart, retry, resourceKey])

  if (loadedKey !== resourceKey) return <div className="mb-3 flex flex-wrap items-center gap-2">Loading&hellip;</div>
  if (err)
    return (
      <Alert variant="error" role="alert">
        <AlertDescription>{err}</AlertDescription>
        <AlertAction><Button variant="outline" aria-label="Retry hex" onClick={() => setRetry((value) => value + 1)}>
          Retry
        </Button></AlertAction>
      </Alert>
    )
  if (!hex) return <div className="mb-3 flex flex-wrap items-center gap-2">Loading&hellip;</div>

  const bytes = atob(hex.bytes)
  const base = hex.win_start
  const annotations = hex.annotations ?? []
  const lines = []
  for (let off = 0; off < bytes.length; off += 16) {
    const slice = Array.from({ length: Math.min(16, bytes.length - off) }, (_, j) => off + j)
    const groups: { text: string; label: string }[] = []
    for (const i of slice) {
      const label = annotations.filter((a) => base + i >= a.start && base + i < a.end)
        .map((a) => `${a.field}: ${a.value}`).join('; ')
      const text = bytes.charCodeAt(i).toString(16).padStart(2, '0') + ' '
      const last = groups[groups.length - 1]
      if (last?.label === label) last.text += text
      else groups.push({ text, label })
    }
    lines.push(
      <div className="hex-row" key={off}>
        <span>{(base + off).toString(16).padStart(8, '0')}</span>
        <span>{groups.map((group, i) => group.label ? (
          <TooltipTrigger key={i} handle={tooltip} payload={group.label} aria-label={group.label}
            render={<button type="button" className="hex-annotation" />}>{group.text}</TooltipTrigger>
        ) : <span key={i}>{group.text}</span>)}</span>
        <span>{slice.map((i) => {
          const c = bytes.charCodeAt(i)
          return c >= 32 && c < 127 ? bytes[i] : '.'
        }).join('')}</span>
      </div>,
    )
  }

  const winEnd = base + bytes.length
  const hasPrev = base > 0
  const hasMore = winEnd < hex.total

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {hex.crc_checked && (
          <Badge variant={hex.crc_valid ? 'secondary' : 'warning'}>
            CRC32
            {hex.crc_valid ? <Check size={14} /> : <Cross size={14} />}
            {hex.crc_valid ? 'valid' : 'MISMATCH'}
          </Badge>
        )}
        {!hex.crc_checked && <Badge variant="secondary">CRC32 unchecked</Badge>}
        {' · '}bytes {base.toLocaleString()}-{winEnd.toLocaleString()} of {hex.total.toLocaleString()}
        {(hasPrev || hasMore) && (
          <span className="ml-3 inline-flex gap-2">
            <Button
              variant="ghost"
              disabled={!hasPrev}
              onClick={() => setWindow({ fileId, pos, start: Math.max(0, base - HEX_WINDOW) })}
            >
              ‹ Prev
            </Button>
            <Button variant="ghost" disabled={!hasMore} onClick={() => setWindow({ fileId, pos, start: base + HEX_WINDOW })}>
              Next ›
            </Button>
          </span>
        )}
      </div>
      <div className="hex-scroller" tabIndex={0} aria-label="Hex bytes" translate="no">{lines}</div>
      <Tooltip handle={tooltip}>{({ payload }) => <TooltipPopup>{payload}</TooltipPopup>}</Tooltip>
    </>
  )
}
