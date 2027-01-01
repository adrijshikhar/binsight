import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ArrowRight, Info, TriangleAlert } from 'lucide-react'
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, XAxis, YAxis } from 'recharts'
import { Button } from './ui/button'
import { Skeleton } from './ui/skeleton'
import { api } from '../lib/api'
import type { EventPage, Severity, Txn } from '../lib/types'
import { transactionOrdinals } from '../lib/format'
import { colorFor, EventBar } from './MetricsCharts'

const NO_FINDINGS: ReadonlyMap<number, Severity> = new Map()

export function offsetTicks(positions: readonly number[], width: number, digits: number, selected?: number) {
  if (positions.length === 0 || width < 1) return []
  const labelWidth = Math.min(width, digits * 8 + 8)
  const count = Math.min(9, positions.length, Math.max(1, Math.floor(width / (labelWidth + 8))))
  const tick = (index: number) => ({
    index,
    width: labelWidth,
    left: Math.max(0, Math.min(width - labelWidth, ((index + 0.5) / positions.length) * width - labelWidth / 2)),
  })
  const ticks = selected === undefined ? [] : [tick(selected)]
  for (let i = 0; i < count; i++) {
    const candidate = tick(Math.round((i * (positions.length - 1)) / Math.max(1, count - 1)))
    if (ticks.every(({ left }) => Math.abs(left - candidate.left) >= labelWidth + 4)) ticks.push(candidate)
  }
  return ticks.sort((a, b) => a.left - b.left)
}

function byteTicks(max: number) {
  const power = Math.min(3, Math.floor(Math.log(max) / Math.log(1024)))
  const factor = 1024 ** power
  const target = max / factor / 4
  const magnitude = 10 ** Math.floor(Math.log10(target))
  const step = Math.max(power === 0 ? 1 : 0, ([1, 2, 5, 10].find((n) => n * magnitude >= target) ?? 10) * magnitude)
  return Array.from({ length: Math.floor(max / factor / step) + 1 }, (_, i) => ({
    value: i * step * factor,
    text: `${Number((i * step).toFixed(3))} ${['B', 'KiB', 'MiB', 'GiB'][power]}`,
  }))
}

const SequenceChart = memo(function SequenceChart({
  events,
  max,
  ticks,
}: {
  events: EventPage['events']
  max: number
  ticks: ReturnType<typeof byteTicks>
}) {
  return (
    <div className="event-sequence-recharts" aria-hidden="true">
      <ResponsiveContainer width="100%" height="100%" initialDimension={{ width: 500, height: 140 }}>
        <BarChart data={events} accessibilityLayer={false} margin={{ top: 12, right: 0, bottom: 8, left: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="pos" type="category" hide allowDuplicatedCategory />
          <YAxis
            width={72}
            interval={0}
            domain={[0, max]}
            ticks={ticks.map((tick) => tick.value)}
            tickFormatter={(value) => ticks.find((tick) => tick.value === value)?.text ?? ''}
            tickLine={false}
            axisLine={false}
            stroke="var(--muted-foreground)"
          />
          <Bar dataKey="size" shape={EventBar} maxBarSize={14} minPointSize={1} isAnimationActive={false}>
            {events.map((event) => (
              <Cell key={event.id} fill={colorFor(event.type_name)} stroke={colorFor(event.type_name, 'edge')} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  )
})

const SequenceTargets = memo(function SequenceTargets({
  events,
  max,
  findings,
  onHover,
  onPin,
}: {
  events: EventPage['events']
  max: number
  findings: ReadonlyMap<number, Severity>
  onHover: (index: number) => void
  onPin: (index: number) => void
}) {
  return (
    <>
      {events.map((event, i) => (
        <span key={event.id} className="event-sequence-slot" onMouseMove={() => onHover(i)} onClick={() => onPin(i)}>
          <span
            className="event-sequence-hit-marker"
            style={{ bottom: `calc(8px + (100% - 20px) * ${event.size / max})` }}
          >
            {findings.get(event.pos) === 'low' ? (
              <Info className="event-sequence-marker" data-severity="low" aria-hidden="true" />
            ) : (
              findings.has(event.pos) && (
                <TriangleAlert
                  className="event-sequence-marker"
                  data-severity={findings.get(event.pos)}
                  aria-hidden="true"
                />
              )
            )}
          </span>
        </span>
      ))}
    </>
  )
})

export interface SequenceSelection {
  cursors: number[]
  eventId: number
  position: number
  pinned: boolean
  showHint: boolean
  dataExpanded: boolean
}

export function EventSequence({
  fileId,
  indexRevision = 0,
  onOpenEvent,
  onOpenTxn,
  onTransactions,
  restore,
  findings = NO_FINDINGS,
}: {
  fileId: number
  indexRevision?: number
  onOpenEvent: (position: number, selection: SequenceSelection) => void
  onOpenTxn?: (id: number) => void
  onTransactions?: (transactions: Txn[]) => void
  restore?: SequenceSelection
  findings?: ReadonlyMap<number, Severity>
}) {
  const [cursors, setCursors] = useState(() => restore?.cursors ?? [0])
  const [page, setPage] = useState<EventPage | null>(null)
  const [index, setIndex] = useState(0)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  const [transactions, setTransactions] = useState<Txn[]>([])
  const [pinned, setPinned] = useState(false)
  const [showHint, setShowHint] = useState(true)
  const [dataExpanded, setDataExpanded] = useState(false)
  const [plotWidth, setPlotWidth] = useState(0)
  const chartRef = useRef<HTMLDivElement>(null)
  const loadingRef = useRef<HTMLDivElement>(null)
  const retryRef = useRef<HTMLButtonElement>(null)
  const pagingFocus = useRef(false)
  const inspection = useRef(restore)
  const loadedCursor = useRef<number | undefined>(undefined)
  const cursor = cursors[cursors.length - 1]
  useEffect(() => {
    let cancelled = false
    api
      .txns(fileId)
      .then((value) => {
        if (cancelled) return
        setTransactions(value)
        onTransactions?.(value)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [fileId, indexRevision, onTransactions])
  useEffect(() => {
    let cancelled = false
    if (loadedCursor.current !== cursor) {
      setPage(null)
      setPinned(false)
      setShowHint(true)
    }
    setError('')
    api
      .events({ file: fileId, limit: 500, cursor })
      .then((result) => {
        if (!cancelled) {
          const saved = inspection.current
          inspection.current = undefined
          const restoredIndex = saved
            ? (result.events?.findIndex(({ id, pos }) => id === saved.eventId && pos === saved.position) ?? -1)
            : -1
          if (saved && restoredIndex === -1 && cursor !== 0) {
            setCursors([0])
            return
          }
          if (saved && restoredIndex !== -1) {
            setPinned(saved.pinned)
            setShowHint(saved.showHint)
            setDataExpanded(saved.dataExpanded)
            pagingFocus.current = true
          }
          setPage(result)
          if (loadedCursor.current !== cursor) setIndex(Math.max(0, restoredIndex))
          else setIndex((i) => Math.min(i, Math.max(0, result.events.length - 1)))
          loadedCursor.current = cursor
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) setError(reason instanceof Error ? reason.message : String(reason))
      })
    return () => {
      cancelled = true
    }
  }, [fileId, cursor, retry, indexRevision])
  useLayoutEffect(() => {
    const chart = chartRef.current
    if (!chart) return
    const resize = () => setPlotWidth(chart.clientWidth)
    resize()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(resize)
    observer.observe(chart)
    return () => observer.disconnect()
  }, [page])

  useLayoutEffect(() => {
    if (!pagingFocus.current) return
    if (document.activeElement === document.body) {
      ;(retryRef.current ?? chartRef.current ?? loadingRef.current)?.focus()
    }
    if (page || error) pagingFocus.current = false
  }, [page, error])

  const ordinal = useMemo(() => transactionOrdinals(transactions, fileId), [transactions, fileId])
  const statuses = useMemo(() => new Map(transactions.map(({ id, status }) => [id, status])), [transactions])
  const { events, max, ticks, runs, offsets, digits } = useMemo(() => {
    const events = page?.events ?? []
    const offsets = events.map(({ pos }) => pos)
    const max = events.reduce((maximum, event) => Math.max(maximum, event.size), 1)
    const digits = offsets.reduce((maximum, pos) => Math.max(maximum, String(pos).length), 1)
    const runs: { id?: number; count: number }[] = []
    for (const event of events) {
      const id = event.txn_id || undefined
      const previous = runs[runs.length - 1]
      if (previous && previous.id === id) previous.count++
      else runs.push({ id, count: 1 })
    }
    return { events, max, ticks: byteTicks(max), runs, offsets, digits }
  }, [page])
  const hoverEvent = useCallback(
    (i: number) => {
      if (!pinned) {
        setIndex(i)
        setShowHint(true)
      }
    },
    [pinned],
  )
  const pinEvent = useCallback((i: number) => {
    setIndex(i)
    setPinned(true)
    setShowHint(true)
  }, [])
  if (error)
    return (
      <div role="alert">
        Could not load event sequence: {error}{' '}
        <Button
          data-labeled
          ref={retryRef}
          variant="outline"
          onClick={() => {
            pagingFocus.current = true
            setRetry((n) => n + 1)
          }}
        >
          Retry
        </Button>
      </div>
    )
  if (!page)
    return (
      <div ref={loadingRef} className="event-sequence" role="status" tabIndex={-1}>
        <h3 className="section-heading">Event size</h3>
        <span className="sr-only">Loading event sequence</span>
        <div className="event-sequence-plot" aria-hidden="true">
          <Skeleton className="col-start-2 event-sequence-placeholder" />
          <div className="event-sequence-offsets" />
        </div>
        <Skeleton className="h-8 w-1/3" aria-hidden="true" />
        <Skeleton className="h-5 w-28" aria-hidden="true" />
      </div>
    )
  if (!events.length) return <p>No events to display.</p>
  const selected = events[index]
  const inspect = (position: number) =>
    onOpenEvent(position, {
      cursors,
      eventId: selected.id,
      position: selected.pos,
      pinned,
      showHint,
      dataExpanded,
    })
  const labels = offsetTicks(offsets, plotWidth, digits, showHint ? index : undefined)
  const start = (cursors.length - 1) * 500
  const hasNext = Boolean(page.next_cursor && page.next_cursor !== cursor && page.total > start + events.length)
  const hasPages = cursors.length > 1 || hasNext
  return (
    <section className="event-sequence">
      <div className="event-sequence-heading">
        <h3 className="section-heading">Event size</h3>
        <span className="event-sequence-count">
          {events.length.toLocaleString()} {events.length === 1 ? 'event' : 'events'} in file order
        </span>
        <div className="event-sequence-legend">
          <span data-kind="QUERY">Query</span>
          <span data-kind="WRITE">Insert</span>
          <span data-kind="UPDATE">Update</span>
          <span data-kind="DELETE">Delete</span>
          <span data-kind="default">Other</span>
        </div>
      </div>
      <div className="event-sequence-plot">
        <SequenceChart events={events} max={max} ticks={ticks} />
        <div aria-hidden="true" />
        <div
          ref={chartRef}
          className="event-sequence-bars"
          role="slider"
          tabIndex={0}
          aria-label="Event sequence"
          aria-valuemin={1}
          aria-valuemax={events.length}
          aria-valuenow={index + 1}
          aria-valuetext={`${selected.type_name}, position ${selected.pos}, ${selected.size} bytes${findings.has(selected.pos) ? `, ${findings.get(selected.pos)} severity finding` : ''}`}
          onFocus={() => setShowHint(true)}
          onKeyDown={(event) => {
            if (['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) setShowHint(true)
            if (event.key === 'ArrowRight') {
              event.preventDefault()
              setIndex((n) => Math.min(events.length - 1, n + 1))
            } else if (event.key === 'ArrowLeft') {
              event.preventDefault()
              setIndex((n) => Math.max(0, n - 1))
            } else if (event.key === 'Home') {
              event.preventDefault()
              setIndex(0)
            } else if (event.key === 'End') {
              event.preventDefault()
              setIndex(events.length - 1)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              setPinned(true)
              setShowHint(true)
            } else if (event.key === 'Escape' && showHint) {
              event.preventDefault()
              event.stopPropagation()
              setShowHint(false)
              setPinned(false)
            }
          }}
        >
          <SequenceTargets events={events} max={max} findings={findings} onHover={hoverEvent} onPin={pinEvent} />
          {showHint && (
            <span
              className="event-sequence-current"
              style={{ left: `${(index / events.length) * 100}%`, width: `${100 / events.length}%` }}
            />
          )}
        </div>
        <span className="event-sequence-axis-label data-meta">Offset</span>
        <div className="event-sequence-offsets" aria-hidden="true">
          {labels.map((label) => (
            <span
              key={label.index}
              className="data-meta"
              data-selected={(showHint && label.index === index) || undefined}
              style={{ insetInlineStart: label.left, inlineSize: label.width }}
            >
              <span>{offsets[label.index]}</span>
            </span>
          ))}
        </div>
      </div>
      <div className="event-sequence-heading event-sequence-selection">
        <span className="data-text">
          {showHint && (
            <>
              {pinned && 'Pinned · '}
              {selected.type_name} · position {selected.pos} · {selected.size.toLocaleString()} B ·{' '}
              {selected.rows_count.toLocaleString()} {selected.rows_count === 1 ? 'row' : 'rows'}
              {selected.txn_id && (
                <>
                  {' '}
                  ·{' '}
                  {ordinal.has(selected.txn_id)
                    ? `Txn ${ordinal.get(selected.txn_id)}`
                    : `Transaction ID ${selected.txn_id}`}{' '}
                  · {statuses.get(selected.txn_id) ?? 'status unavailable'}
                </>
              )}
            </>
          )}
        </span>
        <Button
          data-labeled
          variant="ghost"
          className="text-brand-foreground"
          aria-label={`Open event ${selected.pos}`}
          onClick={() => inspect(selected.pos)}
        >
          Open event <ArrowRight aria-hidden="true" />
        </Button>
        {hasPages && (
          <nav className="event-paging" aria-label="Event pages">
            <span>
              {(start + 1).toLocaleString()}–{(start + events.length).toLocaleString()} of {page.total.toLocaleString()}
            </span>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Previous page"
              title="Previous page"
              disabled={cursors.length === 1}
              onClick={() => {
                pagingFocus.current = true
                setCursors((old) => old.slice(0, -1))
              }}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Next page"
              title="Next page"
              disabled={!hasNext}
              onClick={() => {
                pagingFocus.current = true
                setCursors((old) => [...old, page.next_cursor])
              }}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </nav>
        )}
      </div>
      <details open={dataExpanded} onToggle={(event) => setDataExpanded(event.currentTarget.open)}>
        <summary>View event data</summary>
        {dataExpanded && (
          <>
            <div className="event-sequence-runs" aria-label="Transaction spans">
              {runs.map((run, i) => (
                <div key={i} style={{ flexGrow: run.count }}>
                  {run.id ? (
                    <button
                      onClick={() => onOpenTxn?.(run.id!)}
                      disabled={!onOpenTxn}
                      title={`Indexed transaction ${run.id}, ${statuses.get(run.id) ?? 'status unavailable'}`}
                    >
                      {ordinal.has(run.id) ? `Txn ${ordinal.get(run.id)}` : `ID ${run.id}`}
                    </button>
                  ) : (
                    <span>Ungrouped</span>
                  )}
                </div>
              ))}
            </div>
            <table>
              <thead>
                <tr>
                  <th>Position</th>
                  <th>Type</th>
                  <th>Bytes</th>
                  <th>Rows</th>
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id}>
                    <td>
                      <button onClick={() => inspect(event.pos)}>{event.pos}</button>
                    </td>
                    <td>{event.type_name}</td>
                    <td>{event.size}</td>
                    <td>{event.rows_count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </details>
    </section>
  )
}
