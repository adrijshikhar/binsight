import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, Minimize2 } from 'lucide-react'
import { Dialog, DialogPopup, DialogTitle } from './ui/dialog'
import { Button } from './ui/button'
import Drawer from './Drawer'
import { api } from '../lib/api'
import { fmtBytes } from '../lib/format'
import type { EvidenceRef } from '../lib/dashboard'
import type { EventDetail, EventRow } from '../lib/types'
import type { EventViewState } from '../lib/investigation'
import { offsetTicks } from './EventSequence'
import { colorFor } from './MetricsCharts'
import { kindToDataAttr } from './KindBadge'
import '../styles/dashboard-inspector.css'

const radius = 48
type Context = { rows: EventRow[]; start: number; total: number }

function validRef(target: EvidenceRef) {
  return (
    typeof target.index_generation === 'string' &&
    !!target.index_generation &&
    [target.file_id, target.index_revision, target.event_id, target.offset].every(
      (s) => typeof s === 'string' && /^[1-9]\d{0,18}$/.test(s) && BigInt(s) <= 9223372036854775807n,
    )
  )
}

async function nearby(target: EvidenceRef): Promise<Context | undefined> {
  const file = Number(target.file_id)
  const pos = Number(target.offset)
  if (!Number.isSafeInteger(file) || !Number.isSafeInteger(pos)) return
  const [before, after] = await Promise.all([
    api.events({ file, to_pos: pos - 1, tail: radius }),
    api.events({ file, from_pos: pos, limit: radius + 1 }),
  ])
  const rows = [...before.events, ...after.events]
  if (
    String(after.events[0]?.id) !== target.event_id ||
    after.events[0]?.pos !== pos ||
    rows.some(
      (row, i) =>
        row.file_id !== file ||
        !Number.isSafeInteger(row.id) ||
        !Number.isSafeInteger(row.pos) ||
        row.id <= 0 ||
        row.pos <= 0 ||
        (i && row.pos <= rows[i - 1].pos),
    )
  )
    return
  // Tail pages omit their count. Only a full window needs an extra count query.
  const count =
    before.events.length === radius
      ? (await api.events({ file, to_pos: pos - 1, limit: 1 })).total
      : before.events.length
  return { rows, start: count - before.events.length, total: count + after.total }
}

function summary(row: EventRow) {
  if (!row.table_name) return row.summary || row.type_name
  return (
    [row.db_name, row.table_name].filter(Boolean).join('.') +
    (row.rows_count ? ` · ${row.rows_count} row${row.rows_count === 1 ? '' : 's'}` : '')
  )
}

function ContextPanels({
  context,
  index,
  select,
}: {
  context: Context
  index: number
  select: (index: number) => void
}) {
  const { rows, start, total } = context
  const selected = rows[index]
  const plot = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useLayoutEffect(() => {
    const el = plot.current!
    const observer = new ResizeObserver(() => setWidth(el.clientWidth))
    observer.observe(el)
    setWidth(el.clientWidth)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const el = list.current!
    const current = el.querySelector<HTMLElement>('[aria-current]')!
    el.scrollTop = current.offsetTop - (el.clientHeight - current.offsetHeight) / 2
  }, [selected])
  const max = Math.max(1, ...rows.map((row) => row.size))
  const unit = 10 ** Math.floor(Math.log10(max / 4))
  const step = ([1, 2, 5, 10].find((n) => n * unit >= max / 4) ?? 10) * unit
  const ceiling = max * 1.07
  const ticks = offsetTicks(
    rows.map((r) => r.pos),
    width,
    String(rows[rows.length - 1].pos).length,
    index,
  )
  const attrs = (i: number) => ({
    'aria-current': i === index ? true : undefined,
    tabIndex: i === index ? 0 : -1,
    onClick: () => select(i),
  })
  return (
    <>
      <section className="di-chart di-card" aria-label="Event size">
        <div className="di-head">
          <h2>Event size</h2>
          <span>{rows.length} events in file order</span>
          <div className="di-legend">
            {['Query', 'Insert', 'Update', 'Delete', 'Other'].map((label) => (
              <span key={label}>
                <i style={{ background: `var(--chart-${label.toLowerCase()})` }} />
                {label}
              </span>
            ))}
          </div>
        </div>
        <div className="di-plot" ref={plot}>
          {Array.from({ length: Math.floor(ceiling / step) + 1 }, (_, n) => (
            <div className="di-rule" key={n} style={{ bottom: (100 * step * n) / ceiling + '%' }}>
              <span>{fmtBytes(step * n)}</span>
            </div>
          ))}
          {rows.map((row, i) => (
            <button
              key={row.id}
              {...attrs(i)}
              aria-label={`Inspect position ${row.pos}`}
              title={`${row.pos} · ${row.type_name} · ${fmtBytes(row.size)}`}
            >
              <b style={{ height: (100 * row.size) / ceiling + '%', background: colorFor(row.type_name) }} />
            </button>
          ))}
          {ticks.map((t) => (
            <small key={t.index} data-selected={t.index === index} style={{ left: t.left, width: t.width }}>
              {rows[t.index].pos}
            </small>
          ))}
        </div>
        <div className="di-caption">
          <strong data-kind={kindToDataAttr(selected.type_name)}>{selected.type_name}</strong>
          <span className="truncate">{summary(selected)}</span>
          <span>
            Position {selected.pos} · {fmtBytes(selected.size)}
          </span>
        </div>
      </section>
      <section className="di-nearby di-card" aria-label="Nearby events">
        <div className="di-head">
          <h2>Nearby events</h2>
          <span className="ml-auto">File order</span>
        </div>
        <div className="di-row di-labels">
          <span>Position</span>
          <span>Txn</span>
          <span>Type</span>
          <span>Summary</span>
        </div>
        <div className="di-list" ref={list}>
          {rows.map((row, i) => (
            <button key={row.id} className="di-row" title={summary(row)} {...attrs(i)}>
              <span>{row.pos}</span>
              <span>{row.txn_id}</span>
              <span data-kind={kindToDataAttr(row.type_name)}>{row.type_name}</span>
              <span>{summary(row)}</span>
            </button>
          ))}
        </div>
        <footer>
          Event {start + index + 1} of {total}
          <span className="ml-auto">↑ ↓ &nbsp; Navigate &nbsp; · &nbsp; Esc &nbsp; Back</span>
        </footer>
      </section>
    </>
  )
}

export default function DashboardInspector({
  target: initial,
  close,
  timezone,
  fileName,
}: {
  target: EvidenceRef
  close: () => void
  timezone: 'utc' | 'local'
  fileName?: string
}) {
  const [target, setTarget] = useState(initial)
  const [expanded, setExpanded] = useState(false)
  const [context, setContext] = useState<Context>()
  const [detail, setDetail] = useState<EventDetail>()
  const [error, setError] = useState('')
  const [pane, setPane] = useState<EventViewState['inspector']>()
  const back = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const focusAfterLoad = useRef('')
  const index =
    context?.rows.findIndex((row) => String(row.id) === target.event_id && String(row.pos) === target.offset) ?? -1
  const selected = context?.rows[index]
  const reload =
    !context ||
    index < 0 ||
    (index === 0 && context.start > 0) ||
    (index === context.rows.length - 1 && context.start + context.rows.length < context.total)
  useEffect(() => {
    let active = true
    async function load() {
      if (!validRef(target)) throw new Error('Invalid event reference.')
      const rows = reload ? await nearby(target).catch(() => undefined) : context
      if (!active) return
      // Check the original generation and revision after reading the surrounding rows.
      const result = await api.detail(Number(target.file_id), Number(target.offset), target)
      if (!active) return
      if (String(result.header.pos) !== target.offset) throw new Error('Evidence changed.')
      setContext(rows)
      setDetail(result)
    }
    load().catch((e) => {
      if (active) setError(e.message || 'Could not read this event.')
    })
    return () => {
      active = false
    }
  }, [target])
  useLayoutEffect(() => {
    if (expanded) back.current?.focus()
    else popup.current?.querySelector<HTMLElement>('[aria-label="Expand inspector"]')?.focus()
  }, [expanded])
  useLayoutEffect(() => {
    if (!detail || !focusAfterLoad.current) return
    const navigation = popup.current?.querySelector<HTMLElement>(focusAfterLoad.current)
    const fallback = popup.current?.querySelector<HTMLElement>('.di-navigation button:enabled')
    ;(navigation ?? fallback)?.focus({ preventScroll: true })
    focusAfterLoad.current = ''
  }, [detail])
  const event =
    detail &&
    (selected ?? {
      ...detail.header,
      id: Number(target.event_id),
      file_id: Number(target.file_id),
      pos: Number(target.offset),
      end_pos: Number(target.offset) + detail.header.size,
      rows_count: detail.decoded?.rows?.length ?? 0,
      summary: detail.decoded?.sql ?? '',
      decode_confidence: detail.decode_confidence,
    })
  function select(i: number) {
    const row = context?.rows[i]
    if (!row || i === index || error) return
    const focused = document.activeElement
    if (focused?.closest('.di-navigation')) {
      focusAfterLoad.current =
        i > index ? '.di-navigation button:last-child:enabled' : '.di-navigation button:first-child:enabled'
    }
    const next = { ...target, event_id: String(row.id), offset: String(row.pos) }
    history.replaceState({ ...history.state, binsightEvidence: next }, '')
    setDetail(undefined)
    setTarget(next)
  }
  function neighbor(i: number) {
    const row = context?.rows[i]
    return row ? { label: String(row.pos), onSelect: () => select(i) } : undefined
  }
  const ts = event?.ts ?? selected?.ts
  const time =
    ts && ts > 0
      ? timezone === 'local'
        ? new Date(ts * 1000).toLocaleTimeString(undefined, { hour12: false }) + ' Local'
        : new Date(ts * 1000).toISOString().slice(11, 19) + ' UTC'
      : ''
  const full = expanded && !error
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogPopup
        ref={popup}
        initialFocus={popup}
        className={`app-prose di-inspector ${full ? 'di-expanded' : 'di-quick'}`}
        showCloseButton={!event && !full}
        bottomStickOnMobile={false}
        onKeyDown={(e) => {
          if (
            e.altKey ||
            e.metaKey ||
            e.ctrlKey ||
            e.defaultPrevented ||
            (e.target as Element).closest('[role="tabpanel"],[role="tablist"]') ||
            !context
          )
            return
          const i = (
            { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: context.rows.length - 1 } as Record<
              string,
              number
            >
          )[e.key]
          if (i !== undefined) {
            e.preventDefault()
            const group = (e.target as Element).closest('.di-list,.di-plot')
            select(i)
            group?.querySelectorAll('button')[i]?.focus({ preventScroll: true })
          }
        }}
      >
        <DialogTitle className="sr-only">Inspect event {target.offset}</DialogTitle>
        {full && (
          <>
            <header className="di-crumb">
              <Button ref={back} variant="ghost" onClick={close}>
                <ArrowLeft /> Back to dashboard
              </Button>
              <code className="truncate">{fileName}</code>
              <span className="ml-auto">{time}</span>
              <Button
                size="icon"
                variant="ghost"
                aria-label="Restore inspector"
                title="Restore inspector"
                onClick={() => setExpanded(false)}
              >
                <Minimize2 />
              </Button>
            </header>
            {context && selected ? (
              <ContextPanels context={context} index={index} select={select} />
            ) : (
              <div role="status">Nearby events unavailable.</div>
            )}
          </>
        )}
        {event ? (
          <Drawer
            expanded={full}
            onToggleExpand={() => setExpanded(!full)}
            previous={neighbor(index - 1)}
            next={neighbor(index + 1)}
            evidence={target}
            initialDetail={detail}
            fileId={event.file_id}
            event={event}
            initialInspector={pane && { ...pane, pos: event.pos, byte: pane.pos === event.pos ? pane.byte : undefined }}
            onInspectorChange={setPane}
            timezone={timezone}
            fileName={fileName}
            onClose={close}
            inspection={{ time, counter: context ? `${context.start + index + 1} of ${context.total}` : '' }}
          />
        ) : error ? (
          <div className="di-error flex flex-col items-start gap-3 p-6" role="alert">
            <strong className="text-base text-foreground">Unable to inspect event {target.offset}</strong>
            <p>{error} Refresh the dashboard before trying again.</p>
            <Button onClick={close}>Back to dashboard</Button>
          </div>
        ) : (
          <div role="status" className="di-loading p-6">
            Loading event…
          </div>
        )}
      </DialogPopup>
    </Dialog>
  )
}
