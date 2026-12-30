import { Select, SelectPrimitive, SelectPopup, SelectItem } from '../components/ui/select'
import { Popover } from '@base-ui/react/popover'
import { Checkbox } from '../components/ui/checkbox'
import type { ReactElement } from 'react'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  Database,
  ListFilter,
  Pause,
  Pin,
  RefreshCw,
  Timer,
  X,
} from 'lucide-react'
import { Button } from '../components/ui/button'
import { colorFor } from '../components/MetricsCharts'
import { fmtBytes } from '../lib/format'
import DashboardChart from '../components/DashboardChart'
import DashboardRankings from '../components/DashboardRankings'
import { useDashboardEditor } from '../components/DashboardEditor'
import {
  readDashboard,
  type DashboardRequest,
  type DashboardDefinition,
  type DashboardResponse,
  type EvidenceRef,
  type RefreshMode,
  type SourceLimit,
  type Interval,
} from '../lib/dashboard'
import { useIndexEvent } from '../lib/sse'
import type { BinlogFile } from '../lib/types'
import '../styles/dashboard.css'

const defaults: DashboardDefinition = {
  name: 'Investigation',
  refresh: 'paused',
  panels: [
    { id: 'throughput', metric: 'throughput', title: 'Binlog throughput' },
    { id: 'events', metric: 'events', title: 'Events by type' },
    { id: 'anomalies', metric: 'anomalies', title: 'Anomalies' },
    { id: 'tables', metric: 'tables', title: 'Table activity', width: 'half' },
    { id: 'transactions', metric: 'transactions', title: 'Largest transactions', width: 'half' },
  ],
}
const modes = { paused: 'Paused', index: 'On index update', '10s': '10s', '30s': '30s', '1m': '1m', '2m': '2m' }
const delay = { paused: 0, index: 0, '10s': 10000, '30s': 30000, '1m': 60000, '2m': 120000 }
export type DashboardSession = {
  definition: DashboardDefinition
  request: DashboardRequest
  data: DashboardResponse
  top: number
}
type Props = {
  files: BinlogFile[]
  timezone: 'utc' | 'local'
  connection?: string
  header?: ReactNode
  onInspect: (ref: EvidenceRef) => void
  session?: RefObject<DashboardSession | undefined>
  guard?: RefObject<((navigate: () => void) => void) | undefined>
}
const presets = new Map([
  [300, 'Last 5 minutes'],
  [900, 'Last 15 minutes'],
  [1800, 'Last 30 minutes'],
  [3600, 'Last 1 hour'],
  [10800, 'Last 3 hours'],
  [21600, 'Last 6 hours'],
  [43200, 'Last 12 hours'],
  [86400, 'Last 24 hours'],
  [172800, 'Last 2 days'],
  [604800, 'Last 7 days'],
])
function scope({
  sources,
  range,
  relative_seconds,
  panels,
  database,
  table,
  operation,
}: DashboardDefinition): DashboardRequest {
  if (relative_seconds) {
    // Binlog timestamps have second precision and the end is exclusive.
    const end = Math.floor(Date.now() / 1000) + 1
    range = { start: end - relative_seconds, end }
  }
  return { sources, range, panels, database, table, operation }
}
function stamp(t: number, local: boolean) {
  const d = new Date(t * 1000)
  if (local) d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 19)
}

function SourceChoices({
  sources,
  chosen,
  limit,
  apply,
}: {
  sources: DashboardResponse['sources']
  limit?: number
  chosen: string[]
  apply: (ids?: string[]) => void
}) {
  const all = sources.map((s) => s.id)
  const [selected, setSelected] = useState(chosen.length || limit ? chosen.filter((id) => all.includes(id)) : all)
  if (!sources.length) return <p>No sources available</p>
  if (sources.length === 1)
    return (
      <Button className="db-source-row" variant="ghost" onClick={() => apply()}>
        <Check />
        <span>{sources[0].name}</span>
      </Button>
    )
  return (
    <>
      {limit && (
        <span>
          {selected.length} of {limit} sources selected
        </span>
      )}
      <div className="db-source-list">
        {sources.map(({ id, name }) => (
          <label key={id} className="db-source-row">
            <Checkbox
              checked={selected.includes(id)}
              disabled={!!limit && selected.length >= limit && !selected.includes(id)}
              onCheckedChange={(checked) =>
                setSelected(checked ? [...selected, id] : selected.filter((value) => value !== id))
              }
            />
            <span>{name}</span>
          </label>
        ))}
      </div>
      <footer>
        <Button variant="ghost" onClick={() => setSelected(limit ? [] : all)}>
          {limit ? 'Clear selection' : 'Select all'}
        </Button>
        <Button
          disabled={!selected.length || (!!limit && selected.length > limit)}
          onClick={() => apply(all.every((id) => selected.includes(id)) ? undefined : selected)}
        >
          Apply
        </Button>
      </footer>
    </>
  )
}

export default function DashboardView({ timezone, connection, header, onInspect, session, guard }: Props) {
  const [view, setView] = useState(session?.current)
  const [definition, setDefinition] = useState(view?.definition ?? defaults)
  const [sourceLimit, setSourceLimit] = useState<SourceLimit>()
  const [hasUpdates, setHasUpdates] = useState(false)
  const [notice, setNotice] = useState('')
  const [menu, setMenu] = useState('')
  const [point, setPoint] = useState(0)
  const [preview, setPreview] = useState<Interval>()
  const pending = useRef<AbortController | null>(null)
  const area = useRef<HTMLDivElement>(null)
  const signal = useIndexEvent()
  const local = timezone === 'local'
  const data = view?.data,
    pin = view?.request.pin,
    range = data?.range
  const mode = definition.refresh
  const load = async (def: DashboardDefinition, request: DashboardRequest, check = false) => {
    if (check && pending.current) return
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    try {
      const read = (q: DashboardRequest) => readDashboard(q, controller.signal)
      if (check || (request.pin && !request.snapshot)) {
        const current = await read({ ...request, check: true, pin: undefined, snapshot: undefined })
        if (controller.signal.aborted) return
        if (check) {
          if (
            current.snapshot === data?.snapshot &&
            (!def.relative_seconds || pin || mode === 'paused' || request.range?.end === range?.end)
          )
            return
          if (pin || mode === 'paused') {
            setHasUpdates(true)
            return
          }
        }
        request = { ...request, snapshot: current.snapshot }
      }
      const result = await read(request)
      if (controller.signal.aborted) return
      const next = {
        definition: def,
        request: { ...request, snapshot: result.snapshot, range: result.range },
        data: result,
        top: area.current?.scrollTop ?? 0,
      }
      setSourceLimit(undefined)
      setView(next)
      setHasUpdates(false)
      setNotice('')
      setPreview(undefined)
      setPoint(0)
    } catch (error) {
      if (!controller.signal.aborted) {
        if ((error as { status?: number }).status === 409) setHasUpdates(true)
        else {
          setSourceLimit((error as { sourceLimit?: SourceLimit }).sourceLimit)
          setNotice('Could not load dashboard. ' + (error as Error).message)
        }
      }
    } finally {
      if (pending.current === controller) pending.current = null
    }
  }
  function change(def: DashboardDefinition) {
    setDefinition(def)
    setMenu('')
    void load(def, scope(def))
  }
  const sources = sourceLimit?.sources ?? data?.sources ?? []
  const editor = useDashboardEditor({ definition, defaults, sources, onChange: change, guard })
  useEffect(() => {
    if (!view || editor.editing || view.definition !== definition) return
    if (session) session.current = view
    history.replaceState(
      {
        ...history.state,
        dashboardScope: {
          ...definition,
          pin: view.request.pin,
          pinnedRange: view.request.pin ? view.data.range : undefined,
        },
      },
      '',
    )
  }, [view, editor.editing, definition, session])
  const refresh = (check = false) =>
    load(definition, pin ? { ...scope(definition), range, pin } : scope(definition), check)
  const setRange = (range?: Interval, relative_seconds?: number) => change({ ...definition, range, relative_seconds })
  useEffect(() => {
    if (!view) {
      const { pin, pinnedRange, ...rest } = history.state?.dashboardScope ?? {}
      const def = { ...defaults, ...rest }
      setDefinition(def)
      void load(def, { ...scope(def), ...(pin && pinnedRange ? { range: pinnedRange } : {}), pin })
    } else if (area.current) area.current.scrollTop = view.top
    return () => pending.current?.abort()
  }, [])
  const check = useEffectEvent(() => {
    if (!document.hidden) void refresh(true)
  })
  const interval = pin ? 0 : delay[mode]
  useEffect(() => {
    if (!data || editor.editing || !interval) return
    const timer = window.setInterval(check, interval)
    return () => clearInterval(timer)
  }, [interval, editor.editing, !!data])
  useEffect(() => {
    if (!data || editor.editing || interval) return
    document.addEventListener('visibilitychange', check)
    const hint = window.setTimeout(check, 350)
    return () => {
      clearTimeout(hint)
      document.removeEventListener('visibilitychange', check)
    }
  }, [signal?.seq, connection, definition, editor.editing, !!data, pin, interval])
  const selectPin = (value?: Interval) => {
    if (view) void load(definition, value ? { ...view.request, pin: value } : scope(definition))
  }
  const format = (value: Interval, seconds = false) =>
    [value.start, value.end].map((t) => stamp(t, local).slice(11, seconds ? 19 : 16)).join(' – ')
  const popup = (id: string, label: string, trigger: ReactElement, content: ReactNode) => (
    <Popover.Root
      open={menu === id}
      onOpenChange={(open) => setMenu((current) => (open ? id : current === id ? '' : current))}
    >
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner align={id === 'range' ? 'end' : 'start'} sideOffset={6} className="db-positioner">
          <Popover.Popup className="db-popup" aria-label={label}>
            {menu === id && content}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  )
  const chosen = definition.sources ?? []
  return (
    <>
      <header className="workspace-context">
        <div className="workspace-file-context">
          <h1 className="view-heading">Dashboards</h1>
          <ChevronRight size={14} />
          {editor.picker}
          {range && (
            <span className="db-date">
              {new Date(range.start * 1000).toLocaleDateString('en-GB', {
                dateStyle: 'medium',
                timeZone: local ? undefined : 'UTC',
              })}
            </span>
          )}
        </div>
        {header}
      </header>
      <div className="db-shell">
        <div
          className="db-area"
          ref={area}
          onScroll={(e) => {
            if (session?.current) session.current.top = e.currentTarget.scrollTop
          }}
        >
          {editor.editing ? (
            editor.toolbar
          ) : (
            <div className="db-tools">
              {popup(
                'sources',
                'Sources',
                <Button className="db-sources" variant="outline" data-labeled>
                  <Database />
                  <span className="truncate">
                    {sourceLimit
                      ? 'Select sources'
                      : chosen.length === 1
                        ? (sources.find((s) => s.id === chosen[0])?.name ?? 'Unavailable')
                        : chosen.length
                          ? chosen.length + ' sources'
                          : 'All sources (' + sources.length + ')'}
                  </span>
                  <ChevronDown />
                </Button>,
                <SourceChoices
                  sources={sources}
                  chosen={chosen}
                  limit={sourceLimit?.limit ?? data?.source_limit}
                  apply={(ids) => {
                    if (!ids && !chosen.length) setMenu('')
                    else change({ ...definition, range: undefined, sources: ids })
                  }}
                />,
              )}
              {popup(
                'filters',
                'Filters',
                <Button variant="ghost" data-labeled>
                  <ListFilter />
                  Filters{definition.table || definition.database || definition.operation ? ' •' : ''}
                </Button>,
                <form
                  className="db-options"
                  onSubmit={(e) => {
                    e.preventDefault()
                    change({ ...definition, ...Object.fromEntries(new FormData(e.currentTarget)) })
                  }}
                >
                  <label>
                    Database
                    <input
                      aria-label="Database"
                      name="database"
                      defaultValue={definition.database}
                      placeholder="Any database"
                    />
                  </label>
                  <label>
                    Table
                    <input aria-label="Table" name="table" defaultValue={definition.table} placeholder="Any table" />
                  </label>
                  <label>
                    Operation
                    <select aria-label="Operation" name="operation" defaultValue={definition.operation}>
                      <option value="">All operations</option>
                      {['query', 'insert', 'update', 'delete', 'other'].map((op) => (
                        <option key={op} value={op}>
                          {op === 'other' ? 'Additional event types' : op}
                        </option>
                      ))}
                    </select>
                  </label>
                  <footer>
                    <Button type="submit">Apply</Button>
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() =>
                        change({ ...definition, database: undefined, table: undefined, operation: undefined })
                      }
                    >
                      Clear
                    </Button>
                  </footer>
                </form>,
              )}
              {pin && (
                <Button
                  className="db-pin"
                  data-labeled
                  variant="outline"
                  aria-label={'Clear pin ' + format(pin, true)}
                  onClick={() => selectPin()}
                >
                  <Pin />
                  {format(pin, true)}
                  <X />
                </Button>
              )}
              <div className="db-right">
                {popup(
                  'range',
                  'Time range',
                  <Button className="db-range" disabled={!range} data-labeled variant="outline">
                    <CalendarDays />
                    {presets.get(definition.relative_seconds ?? 0) ??
                      (range ? format(range, range.end - range.start < 60) : 'Time range')}
                    <ChevronDown />
                  </Button>,
                  range && (
                    <div className="db-time-picker">
                      <section aria-label="Relative time ranges">
                        <h3>Relative to now</h3>
                        <div className="db-presets">
                          {Array.from(presets, ([seconds, label]) => (
                            <Button
                              key={seconds}
                              type="button"
                              variant="ghost"
                              data-labeled
                              aria-pressed={definition.relative_seconds === seconds}
                              onClick={() => setRange(undefined, seconds)}
                            >
                              {label}
                              {definition.relative_seconds === seconds && <Check aria-hidden="true" />}
                            </Button>
                          ))}
                        </div>
                      </section>
                      <form
                        className="db-options"
                        onSubmit={(e) => {
                          e.preventDefault()
                          const fields = new FormData(e.currentTarget)
                          const parse = (key: string) => Date.parse(String(fields.get(key)) + (local ? '' : 'Z')) / 1000
                          const start = parse('start'),
                            end = parse('end')
                          const endField = e.currentTarget.elements.namedItem('end') as HTMLInputElement
                          endField.setCustomValidity(
                            end <= start
                              ? 'End must be after start.'
                              : end - start > 366 * 86400
                                ? 'Choose a range of 366 days or less.'
                                : start < 0 || end > 2 ** 32
                                  ? 'Choose a range within the binlog timestamp limits.'
                                  : '',
                          )
                          if (endField.reportValidity()) setRange({ start, end })
                        }}
                      >
                        <h3>
                          Custom range <span>{local ? 'Local time' : 'UTC'}</span>
                        </h3>
                        {(['start', 'end'] as const).map((key) => (
                          <label key={key}>
                            {key}
                            <input
                              name={key}
                              type="datetime-local"
                              onInput={(e) =>
                                (e.currentTarget.form?.elements.namedItem('end') as HTMLInputElement).setCustomValidity(
                                  '',
                                )
                              }
                              required
                              step="1"
                              defaultValue={stamp(range[key], local)}
                            />
                          </label>
                        ))}
                        <footer>
                          <Button type="submit">Apply</Button>
                          <Button type="button" variant="ghost" onClick={() => setRange()}>
                            Reset
                          </Button>
                        </footer>
                      </form>
                    </div>
                  ),
                )}
                <div className="db-mode">
                  <Select
                    value={mode}
                    onValueChange={(key) => {
                      if (!key) return
                      const next = { ...definition, refresh: key }
                      setDefinition(next)
                      if (view?.definition === definition) setView({ ...view, definition: next })
                    }}
                  >
                    <SelectPrimitive.Trigger
                      render={<Button variant="outline" data-labeled />}
                      aria-label={'Auto-refresh: ' + modes[mode]}
                    >
                      {mode === 'paused' ? <Pause /> : <Timer />}
                      {mode === 'index' ? 'Index' : modes[mode]}
                      <ChevronDown />
                    </SelectPrimitive.Trigger>
                    <SelectPopup align="end" alignItemWithTrigger={false} sideOffset={6}>
                      {(Object.keys(modes) as RefreshMode[]).map((key) => (
                        <SelectItem key={key} value={key}>
                          {modes[key]}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Refresh now"
                  data-updates={hasUpdates || undefined}
                  title={hasUpdates ? 'New data available. Refresh now' : 'Refresh now'}
                  onClick={() => void refresh()}
                >
                  <RefreshCw />
                </Button>
                <i />
                {editor.toolbar}
              </div>
            </div>
          )}
          <span className="sr-only" role="status">
            {hasUpdates ? 'New data available. Refresh now to update this view.' : ''}
          </span>
          {notice ? (
            <div role="alert">
              {notice}{' '}
              <Button variant="link" onClick={() => void refresh()}>
                Refresh now
              </Button>
            </div>
          ) : !data ? (
            <div role="status">Loading dashboard…</div>
          ) : null}
          <div className="db-grid">
            {view &&
              !sourceLimit &&
              (!notice || view.definition === definition) &&
              view.request.panels.map((panel, i) => {
                const result = view.data.panels[i]
                const title = (
                  <>
                    <h2>
                      {panel.metric === 'throughput' &&
                      panel.title === 'Binlog throughput' &&
                      result?.ordered?.length &&
                      panel.visualization !== 'table'
                        ? 'Event size'
                        : panel.title}
                    </h2>
                    {editor.actions(panel)}
                  </>
                )
                if (!result) return null
                const rows = result.ordered ?? []
                const largest = Math.max(1, ...rows.map((r) => r.size ?? 0))
                const active = rows[point] ?? rows[0]
                return (
                  <article
                    key={panel.id}
                    data-panel-id={panel.id}
                    data-width={panel.width}
                    style={{ height: panel.height }}
                  >
                    {result.partial && <small>{result.partial}</small>}
                    {result.error ? (
                      <div className="db-error">
                        {title}
                        {result.error}
                        <Button variant="link" onClick={() => load(definition, view.request)}>
                          Retry panel
                        </Button>
                      </div>
                    ) : panel.metric === 'throughput' && active && panel.visualization !== 'table' ? (
                      <div className="db-order">
                        <div className="dashboard-chart-actions">
                          {title}
                          <span className="dashboard-chart-unit">
                            File order · {rows.length < result.summary.total ? 'First ' + rows.length + ' of ' : ''}
                            {result.summary.total} events · One timestamp, rate unavailable
                          </span>
                          {!editor.editing && (
                            <Button variant="link" onClick={() => selectPin(view.data.range)}>
                              Pin interval
                            </Button>
                          )}
                        </div>
                        <div className="db-bars" role="group" aria-label="Event sizes in file order">
                          {rows.map((row, index) => (
                            <button
                              key={row.ref.event_id}
                              type="button"
                              disabled={editor.editing}
                              aria-label={row.type + ' at ' + row.ref.offset + ' · ' + fmtBytes(row.size ?? 0)}
                              tabIndex={row === active ? 0 : -1}
                              onPointerEnter={() => setPoint(index)}
                              onFocus={() => setPoint(index)}
                              onClick={() => onInspect(row.ref)}
                              onKeyDown={(e) => {
                                const to = (
                                  {
                                    ArrowRight: index + 1,
                                    ArrowLeft: index - 1,
                                    Home: 0,
                                    End: rows.length - 1,
                                  } as Record<string, number>
                                )[e.key]
                                if (to !== undefined) {
                                  e.preventDefault()
                                  ;(e.currentTarget.parentElement?.children[to] as HTMLElement)?.focus()
                                }
                              }}
                            >
                              <span
                                style={{
                                  height: Math.max(2, (100 * (row.size ?? 0)) / largest) + '%',
                                  background: colorFor(row.type),
                                  borderLeft: '1px solid ' + colorFor(row.type, 'edge'),
                                }}
                              />
                            </button>
                          ))}
                        </div>
                        <div className="db-readout">
                          <span>{sources.find((s) => s.file_id === active.ref.file_id)?.name}</span>
                          {active.type} · {fmtBytes(active.size ?? 0)}{' '}
                          <Button variant="link" onClick={() => onInspect(active.ref)}>
                            Position {active.ref.offset}
                          </Button>
                        </div>
                      </div>
                    ) : panel.metric === 'events' || panel.metric === 'throughput' ? (
                      <DashboardChart
                        panel={panel}
                        result={result}
                        sources={sources}
                        timezone={timezone}
                        pin={pin}
                        preview={preview}
                        onPreview={setPreview}
                        onPin={selectPin}
                        onZoom={(range) => setRange(range)}
                        onReset={() => setRange()}
                        editing={editor.editing}
                      >
                        {title}
                      </DashboardChart>
                    ) : (
                      <DashboardRankings
                        panel={panel}
                        result={result}
                        sources={sources}
                        timezone={timezone}
                        request={view.request}
                        onInspect={onInspect}
                        onConflict={() => setHasUpdates(true)}
                      >
                        {title}
                      </DashboardRankings>
                    )}
                  </article>
                )
              })}
          </div>
        </div>
        {editor.settings}
      </div>
    </>
  )
}
