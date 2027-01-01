import {
  memo,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { useMediaQuery } from '../lib/useMediaQuery'
import { Popover } from '@base-ui/react/popover'
import { Menu } from '@base-ui/react/menu'
import {
  Ellipsis,
  Braces,
  ChartColumn,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  Table2,
  TriangleAlert,
  ZoomIn,
} from 'lucide-react'
import { Button } from './ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
import { Tooltip, TooltipPopup, TooltipTrigger } from './ui/tooltip'
import type { Bucket, Counts, DashboardPanel, Interval, PanelSpec, Source } from '../lib/dashboard'
import '../styles/dashboard-chart.css'

type Props = {
  panel: PanelSpec
  result: DashboardPanel
  sources: Source[]
  pin?: Interval
  preview?: Interval
  onPreview: (value?: Interval) => void
  onPin: (value: Interval) => void
  onZoom: (value: Interval) => void
  onReset: () => void
  timezone?: 'local' | 'utc'
  editing?: boolean
  children?: ReactNode
}
const names = { query: 'Query', insert: 'Insert', update: 'Update', delete: 'Delete', other: 'More types' }
const types = Object.keys(names) as (keyof Counts)[]
const stack = ['delete', 'other', 'update', 'query', 'insert'] as const
const kinds = { query: 'QUERY', insert: 'WRITE', update: 'UPDATE', delete: 'DELETE', other: 'default' }
const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 })
function display(value?: number) {
  if (value == null) return 'Missing'
  return value > 0 && value < 0.001 ? '<0.001' : number.format(value)
}
function interval({ start, end }: Interval) {
  return { start, end }
}
function time(t: number, local: boolean, seconds = true) {
  const d = new Date(t * 1000)
  if (local) d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(11, seconds ? 19 : 16)
}
function events(b: Bucket, key: keyof Counts | 'total' = 'total') {
  return b.covered || b.total ? display(b[key]) : 'Missing'
}
function rangeText(b: Interval, local: boolean) {
  return time(b.start, local) + ' - ' + time(b.end, local) + ' ' + (local ? 'Local' : 'UTC')
}
const meanings: Record<string, string> = {
  TABLE_MAP: 'Table metadata',
  XID: 'Transaction commit',
  ANONYMOUS_GTID: 'Anonymous transaction',
  GTID: 'Transaction identifier',
  MARIA_GTID: 'MariaDB transaction identifier',
  PREVIOUS_GTIDS: 'Previous transaction IDs',
  FORMAT_DESCRIPTION: 'Binlog format',
  ROTATE: 'Log rotation',
  ROWS_QUERY: 'Row statement',
  ANNOTATE_ROWS: 'Row statement',
  DECODE_ERROR: 'Decode error',
}
function breakdownLabel(b: Bucket) {
  return 'Show breakdown of ' + display(b.other) + ' additional events'
}
function EventTypes({ bucket, trigger }: { bucket: Bucket; trigger: ReactElement }) {
  const rows = Object.entries(bucket.other_types ?? {}).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
  return (
    <Popover.Root>
      <Popover.Trigger render={trigger} aria-label={breakdownLabel(bucket)} />
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={6} className="db-positioner">
          <Popover.Popup className="db-popup db-event-types" aria-label="Event type breakdown">
            <strong>Additional event types</strong>
            <dl>
              {rows.map(([kind, n]) => (
                <div key={kind}>
                  <dt>
                    {meanings[kind] && <span>{meanings[kind]}</span>}
                    <code>{kind}</code>
                  </dt>
                  <dd>{display(n)}</dd>
                </div>
              ))}
            </dl>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
}
function ChartAction({ name, children, ...props }: React.ComponentProps<typeof Button> & { name: string }) {
  return (
    <Tooltip>
      <TooltipTrigger render={<Button variant="ghost" size="icon" aria-label={name} {...props} />}>
        {children}
      </TooltipTrigger>
      <TooltipPopup>{name}</TooltipPopup>
    </Tooltip>
  )
}

// Map actual half-open bucket boundaries, including the two clipped ends, to one time axis.
const Marks = memo(function Marks({
  buckets,
  width,
  height,
  rate,
  line,
  markers,
  local,
  count,
}: {
  buckets: Bucket[]
  width: number
  height: number
  rate: boolean
  line: boolean
  markers: boolean
  local: boolean
  count: number
}) {
  const start = buckets[0].start
  const duration = buckets[buckets.length - 1].end - start
  const x = (t: number) => ((t - start) * width) / duration
  const value = (b: Bucket) => (rate ? b.rate : b.covered || b.total ? b.total : undefined)
  const peak = buckets.reduce((acc, b) => Math.max(acc, value(b) ?? 0), 0)
  const magnitude = 10 ** Math.floor(Math.log10(peak || 1))
  const max = ([1, 2, 2.5, 5, 10].find((v) => v * magnitude >= peak) ?? 10) * magnitude
  const ticks = height >= 80 && (rate || max % 4 === 0) ? 4 : rate || max % 2 === 0 ? 2 : 1
  const times = Math.min(duration, width >= 660 ? 6 : width >= 400 ? 3 : width >= 215 ? 2 : 1)
  const seconds = duration % (60 * times) !== 0 || start % 60 !== 0
  const long = duration >= 86400
  const runs: { start: number; end: number; covered: number }[] = []
  let path = ''
  let lastEnd: number | undefined
  let markerEnd = -Infinity
  const shapes = buckets.map((b) => {
    const left = x(b.start),
      right = x(b.end),
      mid = (left + right) / 2
    const previous = runs[runs.length - 1]
    if (b.covered < count) {
      if (previous?.end === b.start && previous.covered === b.covered) previous.end = b.end
      else runs.push({ start: b.start, end: b.end, covered: b.covered })
    }
    const y = value(b)
    if (line && y != null) {
      path += (lastEnd === b.start ? 'L' : 'M') + left + ',' + (height - (height * y) / max) + 'H' + right
      lastEnd = b.end
    }
    const finding = b.findings > 0
    const label = markers && (finding || b.ddl > 0) && mid - markerEnd > 16
    if (label) markerEnd = mid
    const gap = Math.min(2, (right - left) * 0.2)
    const w = right - left - gap
    let top = height
    return (
      <g key={b.start}>
        {!line &&
          (rate ? ['rate' as const] : stack).map((key) => {
            const v = b[key]
            if (!v) return null
            const h = (v * height) / max
            top -= h
            return (
              <g key={key}>
                <rect
                  x={left + gap / 2}
                  y={top}
                  width={w}
                  height={h}
                  fill={key === 'rate' ? 'var(--brand-foreground)' : 'var(--chart-' + key + ')'}
                />
                {key !== 'rate' && (
                  <rect
                    className="chart-segment-edge"
                    x={left + gap / 2}
                    y={top}
                    width={Math.min(w, 1)}
                    height={h}
                    fill={'var(--chart-' + key + '-edge, none)'}
                  />
                )}
              </g>
            )
          })}
        {label && (
          <g
            transform={'translate(' + mid + ',-12)'}
            className={finding ? 'dashboard-chart-finding' : 'dashboard-chart-ddl'}
          >
            {finding ? <TriangleAlert x={-7} y={-7} size={14} /> : <Braces x={-7} y={-7} size={14} />}
            {finding && b.findings > 1 && mid < width - 60 && (
              <text x={11} y={4}>
                {b.findings} {b.findings === b.ddl ? 'DDL' : 'findings'}
              </text>
            )}
          </g>
        )}
      </g>
    )
  })
  return (
    <svg width="100%" height="100%" aria-hidden="true" className="dashboard-chart-svg">
      {Array.from({ length: ticks + 1 }, (_, i) => (
        <g key={i} transform={'translate(0,' + (height - (i * height) / ticks) + ')'}>
          <line x2={width} stroke="var(--border)" />
          <text x={-10} y={4} textAnchor="end">
            {display((max * i) / ticks)}
          </text>
        </g>
      ))}
      {Array.from({ length: times + 1 }, (_, i) => {
        const t = start + Math.round((i * duration) / times)
        const label = long
          ? new Date(t * 1000).toLocaleDateString('en-US', {
              month: 'short',
              day: 'numeric',
              timeZone: local ? undefined : 'UTC',
            })
          : time(t, local, seconds)
        return (
          <text key={t} x={(width * i) / times} y={height + 19} textAnchor="middle">
            {label}
          </text>
        )
      })}
      {runs.map((r) => (
        <g key={r.start} className="dashboard-chart-gap">
          <rect x={x(r.start)} width={x(r.end) - x(r.start)} height={height} />
          <line x1={x(r.start)} x2={x(r.start)} y2={height} />
          {x(r.end) - x(r.start) > 90 && (
            <text x={x(r.start) + 6} y={15}>
              {r.covered ? r.covered + ' of ' + count + ' sources' : 'No coverage'}
            </text>
          )}
        </g>
      ))}
      {shapes}
      {path && <path d={path} fill="none" stroke="var(--brand-foreground)" strokeWidth="2" />}
    </svg>
  )
})

function BucketTable({
  buckets,
  sources,
  rate,
  local,
  pin,
  onPin,
  index,
  onIndex,
  onClose,
}: {
  buckets: Bucket[]
  sources: Source[]
  rate: boolean
  local: boolean
  pin?: Interval
  onPin: Props['onPin']
  index: number
  onIndex: (i: number) => void
  onClose: () => void
}) {
  const extra = rate ? [] : [...new Set(buckets.flatMap((b) => Object.keys(b.other_types ?? {})))].sort()
  const columns = extra.length ? types.filter((t) => t !== 'other') : types
  const pageSize = useMediaQuery('(max-height: 800px)') ? 2 : 3
  const first = Math.max(0, Math.min(index - Math.floor((pageSize - 1) / 2), buckets.length - pageSize))
  const last = Math.min(first + pageSize, buckets.length)
  const current = useRef<HTMLButtonElement>(null)
  const moveFocus = useRef(true)
  useLayoutEffect(() => {
    if (moveFocus.current) current.current?.focus()
    moveFocus.current = false
  }, [index])
  function go(i: number) {
    if (i === index) return
    moveFocus.current = true
    onIndex(i)
  }
  function keys(event: KeyboardEvent) {
    switch (event.key) {
      case 'Escape':
        onClose()
        break
      case 'Home':
        go(0)
        break
      case 'End':
        go(buckets.length - 1)
        break
      case 'ArrowUp':
        go(Math.max(0, index - 1))
        break
      case 'ArrowDown':
        go(Math.min(buckets.length - 1, index + 1))
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  return (
    <div className="dashboard-chart-table" onKeyDown={keys}>
      <Table aria-label={rate ? 'Binlog throughput by source' : 'Events by type'}>
        <TableHeader>
          <TableRow>
            <TableHead>Start ({local ? 'Local' : 'UTC'})</TableHead>
            {rate
              ? sources.map((s) => <TableHead key={s.id}>{s.name}</TableHead>)
              : columns.map((t) => <TableHead key={t}>{names[t]}</TableHead>)}
            {extra.map((kind) => (
              <TableHead key={kind}>{kind}</TableHead>
            ))}
            {!rate && <TableHead>Events</TableHead>}
            <TableHead>KiB/s</TableHead>
            <TableHead>Sources</TableHead>
            <TableHead>Findings</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {buckets.slice(first, last).map((b, i) => {
            const active = first + i === index
            return (
              <TableRow
                key={b.start}
                data-state={pin && b.start < pin.end && b.end > pin.start ? 'selected' : undefined}
              >
                <TableCell>
                  <Button
                    variant="link"
                    ref={active ? current : undefined}
                    tabIndex={active ? 0 : -1}
                    onClick={() => onPin(interval(b))}
                    aria-label={'Pin ' + rangeText(b, local)}
                  >
                    {time(b.start, local)}
                  </Button>
                </TableCell>
                {rate
                  ? sources.map((s) => <TableCell key={s.id}>{display(b.rates?.[s.id])}</TableCell>)
                  : columns.map((t) => <TableCell key={t}>{events(b, t)}</TableCell>)}
                {extra.map((kind) => (
                  <TableCell key={kind}>
                    {b.covered || b.total ? display(b.other_types?.[kind] ?? 0) : 'Missing'}
                  </TableCell>
                ))}
                {!rate && <TableCell>{events(b)}</TableCell>}
                <TableCell>{display(b.rate)}</TableCell>
                <TableCell>
                  {b.covered} / {sources.length}
                </TableCell>
                <TableCell>
                  {b.findings || b.covered ? b.findings : 'Missing'}
                  {b.ddl > 0 && ' · ' + b.ddl + ' DDL'}
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
      <div className="dashboard-chart-paging">
        <span>
          {first + 1}-{last} of {buckets.length} intervals{pin ? ' · Pinned ' + rangeText(pin, local) : ''}
        </span>
        <ChartAction name="Previous intervals" disabled={!first} onClick={() => go(Math.max(index - pageSize, 0))}>
          <ChevronLeft />
        </ChartAction>
        <ChartAction
          name="Next intervals"
          disabled={last === buckets.length}
          onClick={() => go(Math.min(index + pageSize, buckets.length - 1))}
        >
          <ChevronRight />
        </ChartAction>
      </div>
    </div>
  )
}
export default function DashboardChart({
  panel,
  result,
  sources,
  pin,
  preview,
  onPreview,
  onPin,
  onZoom,
  onReset,
  timezone = 'utc',
  editing = false,
  children,
}: Props) {
  const buckets = result.buckets ?? []
  const local = timezone === 'local'
  const rate = panel.metric === 'throughput'
  const label = panel.title || (rate ? 'Binlog throughput' : 'Events by type')
  const selected = buckets.findIndex((b) => pin && pin.start >= b.start && pin.start < b.end)
  const [cursor, setCursor] = useState<number>()
  const [series, setSeries] = useState(0)
  const [showHint, setShowHint] = useState(false)
  const [table, setTable] = useState(panel.visualization === 'table')
  const toggle = useRef<HTMLButtonElement>(null)
  const plot = useRef<HTMLDivElement>(null)
  const drag = useRef<{ id: number; x: number; anchor: Interval } | null>(null)
  const skipClick = useRef(false)
  const [selection, setSelection] = useState<Interval>()
  const help = useId()
  const [{ width, height }, setSize] = useState({ width: 640, height: 100 })
  useLayoutEffect(() => {
    const el = plot.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const resize = () => {
      if (el.clientWidth && el.clientHeight) setSize({ width: el.clientWidth, height: el.clientHeight })
    }
    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(el)
    return () => observer.disconnect()
  }, [table, buckets.length])
  useLayoutEffect(() => {
    setTable(panel.visualization === 'table')
  }, [panel.visualization])
  if (!buckets.length)
    return <p className="dashboard-chart-empty">{result.error || result.partial || 'No coverage in this range.'}</p>
  const panelSources = sources.filter((s) => result.sources.includes(s.id))
  const count = result.sources.length
  const index = Math.max(0, Math.min(cursor ?? selected, buckets.length - 1))
  const b = buckets[index]
  const start = buckets[0].start,
    end = buckets[buckets.length - 1].end
  const duration = end - start
  const summary = result.summary
  const summaryPartial = summary.covered < count || (!pin && buckets.some((row) => row.covered < count))
  const metric = rate ? 'KiB/s' : 'Events'
  const key = types[series % types.length]
  const source = panelSources[series % panelSources.length]
  const seriesName = rate ? source?.name : names[key]
  const seriesValue = rate ? display(b.rates?.[source?.id]) : events(b, key)
  const value = rate ? display(b.rate) : events(b)
  const zone = rangeText(b, local)
  const mid = ((b.start + b.end) / 2 - start) / duration
  const nominal = panel.bucket || Math.max(...buckets.map((row) => row.end - row.start))
  const missingRate = rate && buckets.every((row) => row.rate == null)
  const markers = panel.markers !== false
  function dismiss() {
    setShowHint(false)
    onPreview(undefined)
  }
  function inspect(i: number) {
    setCursor(i)
    setShowHint(true)
    onPreview(interval(buckets[i]))
  }
  function fromX(clientX: number) {
    const rect = plot.current!.getBoundingClientRect()
    if (!rect.width) return index
    const t = start + Math.max(0, (clientX - rect.left) / rect.width) * duration
    const i = buckets.findIndex((row) => row.end > t)
    return i < 0 ? buckets.length - 1 : i
  }
  function dragRange(x: number) {
    const origin = drag.current
    if (!origin || Math.abs(x - origin.x) < 5) return
    const row = buckets[fromX(x)]
    return { start: Math.min(origin.anchor.start, row.start), end: Math.max(origin.anchor.end, row.end) }
  }
  function cancelDrag() {
    if (!drag.current) return
    drag.current = null
    skipClick.current = true
    setSelection(undefined)
    dismiss()
  }
  function keys(event: KeyboardEvent) {
    const size = rate ? panelSources.length : types.length
    switch (event.key) {
      case 'Home':
        inspect(0)
        break
      case 'End':
        inspect(buckets.length - 1)
        break
      case 'ArrowLeft':
        inspect(Math.max(0, index - 1))
        break
      case 'ArrowRight':
        inspect(Math.min(buckets.length - 1, index + 1))
        break
      case 'ArrowDown':
      case 'ArrowUp':
        if (size) setSeries((series + (event.key === 'ArrowDown' ? 1 : -1) + size) % size)
        inspect(index)
        break
      case 'Enter':
        onPin(interval(b))
        break
      case 'Escape':
        if (drag.current) {
          cancelDrag()
          break
        }
        if (!showHint) return
        dismiss()
        break
      default:
        return
    }
    event.preventDefault()
    event.stopPropagation()
  }
  function closeTable() {
    setTable(false)
    toggle.current?.focus()
  }
  function band(r: Interval, kind: string) {
    const left = Math.max(r.start, start),
      right = Math.min(r.end, end)
    if (left >= right) return null
    return (
      <div
        aria-hidden="true"
        className={'dashboard-chart-band ' + kind}
        style={{ left: ((left - start) / duration) * 100 + '%', width: ((right - left) / duration) * 100 + '%' }}
      />
    )
  }
  return (
    <div
      className="dashboard-chart"
      data-editing={editing}
      data-distribution={(!rate && !!result.ordered?.length) || undefined}
    >
      <div className="dashboard-chart-actions">
        {children}
        <span className="dashboard-chart-unit">{rate ? 'KiB/s' : 'Events / ' + nominal + ' sec'}</span>
        {rate && markers && (
          <div className="dashboard-chart-keys">
            <span>
              <Braces aria-hidden="true" className="dashboard-chart-ddl" /> DDL
            </span>
            <span>
              <TriangleAlert aria-hidden="true" className="dashboard-chart-finding" /> Anomalies
            </span>
          </div>
        )}
        {!editing && (
          <>
            <Button
              variant="ghost"
              ref={toggle}
              data-labeled
              onClick={() => {
                if (table) closeTable()
                else {
                  setTable(true)
                  dismiss()
                }
              }}
            >
              {table ? (
                <>
                  <ChartColumn /> Plot
                </>
              ) : (
                <>
                  <Table2 /> View data
                </>
              )}
            </Button>
            <Menu.Root>
              <Menu.Trigger
                render={
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label={'More actions for ' + (panel.title ?? panel.metric)}
                  />
                }
              >
                <Ellipsis />
              </Menu.Trigger>
              <Menu.Portal>
                <Menu.Positioner align="end" sideOffset={4} className="db-positioner">
                  <Menu.Popup className="db-popup">
                    <Menu.Item onClick={() => onZoom(interval(pin ?? b))}>
                      <ZoomIn size={14} /> Zoom to interval
                    </Menu.Item>
                    <Menu.Item onClick={onReset}>
                      <RotateCcw size={14} /> Reset range
                    </Menu.Item>
                  </Menu.Popup>
                </Menu.Positioner>
              </Menu.Portal>
            </Menu.Root>
          </>
        )}
      </div>
      {table ? (
        <BucketTable
          buckets={buckets}
          sources={panelSources}
          rate={rate}
          local={local}
          pin={pin}
          index={index}
          onPin={onPin}
          onIndex={setCursor}
          onClose={closeTable}
        />
      ) : !rate && result.ordered?.length ? (
        <div className="db-distribution">
          {types.map((type) => {
            const details = type === 'other' && b.other_types
            const row = (
              <button
                key={type}
                disabled={editing}
                onClick={details ? undefined : () => onPin(interval(b))}
                aria-label={
                  details ? breakdownLabel(b) : 'Pin ' + rangeText(b, local) + ' · ' + names[type] + ' ' + b[type]
                }
              >
                {details ? (
                  <b className="db-more-types">
                    More
                    <ChevronDown size={13} />
                  </b>
                ) : (
                  names[type]
                )}
                <span>
                  <i
                    style={{
                      width: (100 * b[type]) / Math.max(...types.map((key) => b[key]), 1) + '%',
                      background: 'var(--chart-' + type + ')',
                    }}
                  />
                </span>
                <strong>{events(b, type)}</strong>
              </button>
            )
            return details ? <EventTypes key={type} bucket={b} trigger={row} /> : row
          })}
        </div>
      ) : (
        <div className="dashboard-chart-body">
          <span id={help} className="sr-only">
            Drag horizontally to zoom. Left and right move between intervals. Up and down change series. Enter pins the
            interval. Escape hides the preview.
          </span>
          <div
            className="dashboard-chart-plot"
            ref={plot}
            role="slider"
            tabIndex={editing ? -1 : 0}
            aria-label={label}
            aria-describedby={help}
            aria-valuemin={1}
            aria-valuemax={buckets.length}
            aria-valuenow={index + 1}
            aria-valuetext={
              zone +
              ', ' +
              metric +
              ' ' +
              value +
              ', ' +
              seriesName +
              ' ' +
              seriesValue +
              ', ' +
              b.covered +
              ' of ' +
              count +
              ' sources, ' +
              b.findings +
              ' findings, ' +
              b.ddl +
              ' DDL'
            }
            onFocus={() => {
              if (!editing) inspect(index)
            }}
            onBlur={() => {
              cancelDrag()
              dismiss()
            }}
            onPointerDown={(e) => {
              if (editing || !e.isPrimary || e.button !== 0) return
              skipClick.current = false
              drag.current = { id: e.pointerId, x: e.clientX, anchor: interval(buckets[fromX(e.clientX)]) }
              e.currentTarget.setPointerCapture(e.pointerId)
            }}
            onPointerMove={(e) => {
              if (drag.current?.id !== e.pointerId) return
              const value = dragRange(e.clientX)
              if (value) skipClick.current = true
              setSelection(value)
              setShowHint(false)
              onPreview(value)
            }}
            onPointerUp={(e) => {
              if (drag.current?.id !== e.pointerId) return
              const value = dragRange(e.clientX)
              drag.current = null
              setSelection(undefined)
              if (value) {
                skipClick.current = true
                dismiss()
                onZoom(value)
              }
            }}
            onLostPointerCapture={(e) => {
              if (drag.current?.id === e.pointerId) cancelDrag()
            }}
            onMouseMove={(e) => {
              if (editing || drag.current) return
              const i = fromX(e.clientX)
              if (i !== index || !showHint) inspect(i)
            }}
            onMouseLeave={dismiss}
            onClick={(e) => {
              if (!editing && !skipClick.current) onPin(interval(buckets[fromX(e.clientX)]))
              skipClick.current = false
            }}
            onKeyDown={keys}
          >
            {pin && band(pin, 'pinned')}
            {selection ? band(selection, 'selection') : preview && band(preview, 'preview')}
            {selection && <span className="dashboard-chart-selection">{rangeText(selection, local)}</span>}
            <Marks
              buckets={buckets}
              width={width}
              height={height}
              rate={rate}
              line={panel.visualization === 'line' || (rate && !panel.visualization)}
              markers={markers}
              local={local}
              count={count}
            />
            {missingRate && <span className="dashboard-chart-empty">Rate unavailable</span>}
            {showHint && panel.cursor !== false && (
              <div
                role="tooltip"
                className="activity-chart-readout dashboard-chart-tip"
                style={mid > 0.5 ? { right: (1 - mid) * 100 + '%' } : { left: mid * 100 + '%' }}
              >
                <div className="activity-chart-time">{zone}</div>
                <dl>
                  <div>
                    <dt>{metric}</dt>
                    <dd>{value}</dd>
                  </div>
                  {seriesName && (
                    <div>
                      <dt>{seriesName}</dt>
                      <dd>{seriesValue}</dd>
                    </div>
                  )}
                  {(b.findings > 0 || b.ddl > 0) && (
                    <div>
                      <dt>Findings</dt>
                      <dd>
                        {b.findings} · {b.ddl} DDL
                      </dd>
                    </div>
                  )}
                </dl>
                {b.covered < count ? (
                  <span>
                    {b.covered} of {count} sources
                  </span>
                ) : (
                  <span>Click to pin · Drag to zoom</span>
                )}
              </div>
            )}
          </div>
          <dl className="dashboard-chart-summary">
            {rate ? (
              <>
                <div>
                  <dt>{pin ? 'At pin · ' + summary.covered + ' of ' + count + ' sources' : 'Source average'}</dt>
                  <dd>KiB/s</dd>
                </div>
                {panelSources.map((s) => (
                  <div key={s.id}>
                    <dt title={s.name}>{s.name}</dt>
                    <dd>{display(summary.rates?.[s.id])}</dd>
                  </div>
                ))}
              </>
            ) : (
              types.map((t) => (
                <div key={t}>
                  <dt>
                    <span className="activity-series-key" data-kind={kinds[t]} />
                    {t === 'other' && summary.other_types ? (
                      <EventTypes
                        bucket={summary}
                        trigger={
                          <button className="db-more-types">
                            {names[t]}
                            <ChevronDown size={13} />
                          </button>
                        }
                      />
                    ) : (
                      names[t]
                    )}
                  </dt>
                  <dd>{events(summary, t)}</dd>
                </div>
              ))
            )}
            <div className="dashboard-chart-total" data-partial={summaryPartial}>
              <dt>
                {summaryPartial ? 'Partial ' : ''}
                {rate && !pin ? 'avg.' : 'Total'}
              </dt>
              <dd>{rate ? display(summary.rate) : events(summary)}</dd>
            </div>
          </dl>
        </div>
      )}
    </div>
  )
}
