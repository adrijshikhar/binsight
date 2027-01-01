import type { EvidenceRef } from '../lib/dashboard'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { api } from '../lib/api'
import { Check, Cross } from './icons'
import { LoadingBlock } from './LoadingBlock'
import type { HexResult } from '../lib/types'

const HEX_WINDOW = 4096 // must match hexsvc.WindowBytes

interface Props {
  evidence?: EvidenceRef
  fileId: number
  pos: number
  sql?: string
  initialOffset?: number
  onOffsetChange?: (offset: number) => void
}

/**
 * HexView - paged hex dump for a single binlog event.
 *
 * Loads bytes in 4 KiB windows (server-side HexResult) and renders them as
 * absolute offset, hex and ASCII rows. Tooltips expose field annotations.
 * A prev/next pager navigates large events.
 */
export default function HexView({ evidence, fileId, pos, sql, initialOffset, onOffsetChange }: Props) {
  const [hex, setHex] = useState<HexResult | null>(null)
  const initialStart =
    initialOffset !== undefined && initialOffset >= pos
      ? Math.floor((initialOffset - pos) / HEX_WINDOW) * HEX_WINDOW
      : 0
  const [winStart, setWinStart] = useState(initialStart)
  const [err, setErr] = useState('')
  const [retry, setRetry] = useState(0)
  const [selectedByte, setSelectedByte] = useState<number | null>(null)
  const [hoveredByte, setHoveredByte] = useState<number | null>(null)
  const [crc, setCrc] = useState<boolean | null>(null)
  const [crcRange, setCrcRange] = useState<{ start: number; end: number; value: string } | null>(null)
  const [columns, setColumns] = useState(8)
  const scrollRef = useRef<HTMLDivElement>(null)
  const focusAnchor = useRef<HTMLElement | null>(null)
  const lastEvent = useRef({ fileId, pos })
  const measureRef = useRef<HTMLDivElement>(null)
  const restoreByteFocus = useRef<number | null>(null)
  const previousRef = useRef<HTMLButtonElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const focusPage = useRef<'previous' | 'next' | null>(null)
  useLayoutEffect(() => {
    const changed = lastEvent.current.fileId !== fileId || lastEvent.current.pos !== pos
    lastEvent.current = { fileId, pos }
    if (!changed) return
    focusAnchor.current = null
    if (scrollRef.current?.contains(document.activeElement)) {
      const tab = scrollRef.current.closest('aside')?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
      if (tab) {
        tab.focus()
        focusAnchor.current = tab
      }
    }
  }, [fileId, pos])
  useLayoutEffect(() => {
    if (!hex || hex.pos !== pos || !focusAnchor.current) return
    if (document.activeElement === focusAnchor.current)
      scrollRef.current?.querySelector<HTMLElement>('[data-byte="0"]')?.focus()
    focusAnchor.current = null
  }, [hex, pos])
  useEffect(() => {
    if (!hex) return
    if (focusPage.current === 'previous') previousRef.current?.focus()
    if (focusPage.current === 'next') nextRef.current?.focus()
    focusPage.current = null
  }, [hex])

  // Reset to the first window when the selected event changes.
  useEffect(() => {
    setWinStart(initialStart)
    setCrc(null)
    setCrcRange(null)
  }, [fileId, pos])

  useEffect(() => {
    let cancelled = false
    setSelectedByte(
      initialOffset !== undefined && initialOffset >= pos + winStart && initialOffset < pos + winStart + HEX_WINDOW
        ? initialOffset - pos - winStart
        : null,
    )
    setHoveredByte(null)
    setHex(null)
    setErr('')
    api
      .hex(fileId, pos, winStart, HEX_WINDOW, ...(evidence ? ([evidence] as const) : ([] as const)))
      .then((h) => {
        if (!cancelled) {
          setHex(h)
          if (h.win_start === 0 && h.crc_checked) {
            setCrc(h.crc_valid)
            setCrcRange(h.annotations?.find((a) => a.field === 'crc32') ?? null)
          }
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e))
      })
    return () => {
      cancelled = true
    }
  }, [fileId, pos, winStart, retry])
  useEffect(() => {
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      const measured = measureRef.current?.getBoundingClientRect().width
      const next = measured && measured <= el.clientWidth ? 16 : 8
      if (next !== columns) {
        const focused = document.activeElement
        if (focused instanceof HTMLElement && el.contains(focused) && focused.dataset.byte != null)
          restoreByteFocus.current = Number(focused.dataset.byte)
        setColumns(next)
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [hex, columns, pos])
  useEffect(() => {
    if (restoreByteFocus.current != null)
      scrollRef.current?.querySelector<HTMLElement>(`[data-byte="${restoreByteFocus.current}"]`)?.focus()
    restoreByteFocus.current = null
  }, [columns])

  if (err)
    return (
      <Alert variant="error" role="alert" className="flex items-center justify-between">
        <span>{err}</span>
        <Button data-labeled variant="outline" onClick={() => setRetry((value) => value + 1)}>
          Retry
        </Button>
      </Alert>
    )
  if (!hex) return <LoadingBlock>Loading event bytes</LoadingBlock>

  const bytes = atob(hex.bytes)
  const base = hex.win_start
  const offsetDigits = String(pos + base + Math.max(0, bytes.length - 1)).length
  const activeByte = hoveredByte ?? selectedByte
  const sqlBytes = sql ? new TextEncoder().encode(sql) : null
  const sqlStart = crcRange && sqlBytes ? crcRange.start - sqlBytes.length : -1
  const matchesSQL = Boolean(
    sqlBytes &&
    crcRange &&
    sqlStart >= base &&
    crcRange.start <= base + bytes.length &&
    Array.from(sqlBytes).every((value, i) => bytes.charCodeAt(sqlStart - base + i) === value),
  )
  const annFor = (abs: number) => hex.annotations.find((a) => abs >= a.start && abs < a.end)
  const lines = []
  for (let off = 0; off < bytes.length; off += columns) {
    const slice = Array.from({ length: Math.min(columns, bytes.length - off) }, (_, j) => off + j)
    lines.push(
      <div key={off} className="inspector-hex-row">
        <span className="inspector-hex-offset" style={{ width: `${offsetDigits}ch` }}>
          {pos + base + off}
        </span>{' '}
        {slice.map((i) => {
          const a = annFor(base + i)
          const byteStr = bytes.charCodeAt(i).toString(16).padStart(2, '0') + ' '
          if (!a)
            return (
              <span
                key={i}
                data-byte={i}
                data-sql={(matchesSQL && base + i >= sqlStart && base + i < crcRange!.start) || undefined}
                tabIndex={(selectedByte ?? 0) === i ? 0 : -1}
                aria-label={`Offset ${pos + base + i}, byte ${byteStr.trim()}`}
                data-selected={activeByte === i || undefined}
                onFocus={() => {
                  setSelectedByte(i)
                  onOffsetChange?.(pos + base + i)
                }}
                onMouseEnter={() => setHoveredByte(i)}
              >
                {byteStr}
              </span>
            )
          return (
            <Tooltip key={i}>
              <TooltipTrigger
                render={
                  <span
                    data-selected={activeByte === i || undefined}
                    data-byte={i}
                    data-sql={(matchesSQL && base + i >= sqlStart && base + i < crcRange!.start) || undefined}
                    tabIndex={(selectedByte ?? 0) === i ? 0 : -1}
                    onFocus={() => {
                      setSelectedByte(i)
                      onOffsetChange?.(pos + base + i)
                    }}
                    onMouseEnter={() => setHoveredByte(i)}
                    aria-label={`Offset ${pos + base + i}, byte ${byteStr.trim()}, ${a.field}: ${a.value}`}
                  >
                    {byteStr}
                  </span>
                }
              />
              {a && (
                <TooltipPopup side="top" align="center">
                  {`${a.field}: ${a.value}`}
                </TooltipPopup>
              )}
            </Tooltip>
          )
        })}
        <span>{'   '.repeat(columns - slice.length)}</span>
        <span className="ml-3">
          {slice.map((i) => {
            const c = bytes.charCodeAt(i)
            return (
              <span
                key={i}
                data-sql={(matchesSQL && base + i >= sqlStart && base + i < crcRange!.start) || undefined}
                data-selected={activeByte === i || undefined}
                onMouseEnter={() => setHoveredByte(i)}
              >
                {c >= 32 && c < 127 ? bytes[i] : '.'}
              </span>
            )
          })}
        </span>
      </div>,
    )
  }

  const winEnd = base + bytes.length
  const hasPrev = base > 0
  const hasMore = winEnd < hex.total

  return (
    <div className="inspector-hex-view">
      <h2 className="section-heading">Event bytes</h2>
      <div className="flex flex-wrap items-center gap-2">
        {crc != null && (
          <Badge variant={crc ? 'secondary' : 'warning'}>
            CRC32
            {crc ? <Check size={14} /> : <Cross size={14} />}
            {crc ? 'valid' : 'MISMATCH'}
          </Badge>
        )}
        <span>
          File offsets {(pos + base).toLocaleString()} to {(pos + Math.max(base, winEnd - 1)).toLocaleString()}
        </span>
        <span>· {hex.total.toLocaleString()} B</span>
        <span>
          · Event offsets {base.toLocaleString()} to {Math.max(base, winEnd - 1).toLocaleString()}
        </span>
        {(hasPrev || hasMore) && (
          <span className="ml-3 inline-flex gap-2">
            <Button
              data-labeled
              ref={previousRef}
              variant="ghost"
              disabled={!hasPrev}
              onClick={() => {
                focusPage.current = base <= HEX_WINDOW ? 'next' : 'previous'
                setWinStart(Math.max(0, base - HEX_WINDOW))
              }}
            >
              Previous
            </Button>
            <Button
              data-labeled
              ref={nextRef}
              variant="ghost"
              disabled={!hasMore}
              onClick={() => {
                focusPage.current = base + HEX_WINDOW * 2 >= hex.total ? 'previous' : 'next'
                setWinStart(base + HEX_WINDOW)
              }}
            >
              Next
            </Button>
          </span>
        )}
      </div>
      <p className="data-text inspector-byte-readout" role="status">
        {activeByte != null && activeByte < bytes.length ? (
          <>
            Offset {pos + base + activeByte} · 0x{bytes.charCodeAt(activeByte).toString(16).padStart(2, '0')}{' '}
            {annFor(base + activeByte) && `· ${annFor(base + activeByte)!.field}: ${annFor(base + activeByte)!.value}`}
          </>
        ) : (
          bytes.length > 0 && <span>Hover or focus a byte to inspect it.</span>
        )}
      </p>
      <div
        ref={scrollRef}
        onMouseLeave={() => setHoveredByte(null)}
        className="inspector-hex-scroll font-mono"
        aria-label="Hex bytes"
        onKeyDown={(event) => {
          if (!bytes.length || !['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
          event.preventDefault()
          const focused = (event.target as HTMLElement).dataset.byte ?? selectedByte
          let next: number
          switch (event.key) {
            case 'Home':
              next = 0
              break
            case 'End':
              next = bytes.length - 1
              break
            case 'ArrowRight':
              next = Math.min(bytes.length - 1, Number(focused ?? -1) + 1)
              break
            default:
              next = Math.max(0, Number(focused ?? 1) - 1)
          }
          setHoveredByte(null)
          setSelectedByte(next)
          event.currentTarget.querySelector<HTMLElement>(`[data-byte="${next}"]`)?.focus()
        }}
      >
        <div ref={measureRef} aria-hidden="true" className="inspector-hex-row inspector-hex-measure">
          <span className="inspector-hex-offset" style={{ width: `${offsetDigits}ch` }}>
            {'9'.repeat(offsetDigits)}
          </span>{' '}
          {'00 '.repeat(16)}
          <span className="ml-3">{'M'.repeat(16)}</span>
        </div>
        {lines}
      </div>
      {matchesSQL && (
        <section>
          <h3 className="section-heading">SQL bytes</h3>
          <p>
            {pos + sqlStart} to {pos + crcRange!.start - 1} · {sqlBytes!.length} B
          </p>
          <pre
            className="inspector-evidence-block inspector-hex-sql"
            role="region"
            aria-label="SQL bytes"
            tabIndex={0}
            translate="no"
          >
            {sql}
          </pre>
        </section>
      )}
      {crcRange && (
        <section>
          <h3 className="section-heading">Checksum</h3>
          <p>
            CRC32 {crc ? 'valid' : 'mismatch'} · {crcRange.value} · offsets {pos + crcRange.start} to{' '}
            {pos + crcRange.end - 1}
          </p>
        </section>
      )}
      {hex.annotations?.length > 0 && (
        <details>
          <summary>Field annotations</summary>
          <dl className="inspector-annotations">
            {hex.annotations.map((annotation, i) => (
              <div key={`${annotation.field}-${i}`}>
                <dt>{annotation.field}</dt>
                <dd>
                  {annotation.value} (offsets {pos + annotation.start} to {pos + annotation.end - 1})
                </dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  )
}
