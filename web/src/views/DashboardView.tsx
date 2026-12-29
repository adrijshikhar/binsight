import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import {
  CalendarDays,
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
function scope({ sources, range, panels, database, table, operation }: DashboardDefinition): DashboardRequest {
  return { sources, range, panels, database, table, operation }
}
function stamp(t: number, local: boolean) {
  const d = new Date(t * 1000)
  if (local) d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 19)
}

export default function DashboardView({ timezone, connection, header, onInspect, session, guard }: Props) {
  const [view, setView] = useState(session?.current)
  const [definition, setDefinition] = useState(view?.definition ?? defaults)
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
  const conflict = () => setNotice('Newer data available. Refresh now to update this view.')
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
          if (current.snapshot === data?.snapshot) return
          if (pin || mode === 'paused') {
            conflict()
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
      setView(next)
      setNotice('')
      setPreview(undefined)
      setPoint(0)
    } catch (error) {
      if (!controller.signal.aborted) {
        if ((error as { status?: number }).status === 409) conflict()
        else setNotice('Could not load dashboard. ' + (error as Error).message)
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
  const editor = useDashboardEditor({ definition, defaults, sources: data?.sources ?? [], onChange: change, guard })
  useEffect(() => {
    if (!view || editor.editing || view.definition !== definition) return
    if (session) session.current = view
    history.replaceState(
      {
        ...history.state,
        dashboardScope: { ...definition, range: view.data.range, pin: view.request.pin },
      },
      '',
    )
  }, [view, editor.editing, definition, session])
  const refresh = () => load(definition, { ...scope(definition), range: definition.range ?? range, pin })
  useEffect(() => {
    if (!view) {
      const { pin, ...rest } = history.state?.dashboardScope ?? {}
      const def = { ...defaults, ...rest }
      setDefinition(def)
      void load(def, { ...scope(def), pin })
    } else if (area.current) area.current.scrollTop = view.top
    return () => pending.current?.abort()
  }, [])
  useEffect(() => {
    if (!data || editor.editing) return
    const check = () => {
      if (!document.hidden)
        void load(definition, { ...scope(definition), range: definition.range ?? (pin ? range : undefined), pin }, true)
    }
    const timer = delay[mode] && !pin ? window.setInterval(check, delay[mode]) : undefined
    document.addEventListener('visibilitychange', check)
    const hint = window.setTimeout(check, 350)
    return () => {
      clearTimeout(hint)
      clearInterval(timer)
      document.removeEventListener('visibilitychange', check)
    }
  }, [signal?.seq, connection, definition, editor.editing, !!data, pin])
  const selectPin = (value?: Interval) => {
    if (view) void load(definition, { ...view.request, pin: value })
  }
  const format = (value: Interval, seconds = false) =>
    [value.start, value.end].map((t) => stamp(t, local).slice(11, seconds ? 19 : 16)).join(' – ')
  const toggle = (name: string) => setMenu(menu === name ? '' : name)
  const sources = data?.sources ?? []
  const chosen = definition.sources ?? []
  return (
    <>
      <header className="workspace-context">
        <div className="workspace-file-context">
          <h1 className="view-heading">Dashboards</h1>
          <ChevronRight size={14} />
          {editor.picker}
          {range && <span className="db-date">{stamp(range.start, local).slice(0, 10)}</span>}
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
          onKeyDown={(e) => {
            if (e.key === 'Escape') setMenu('')
          }}
        >
          {editor.editing ? (
            editor.toolbar
          ) : (
            <div className="db-tools">
              <Button variant="outline" data-labeled onClick={() => toggle('sources')}>
                <Database />
                {chosen.length === 1
                  ? (sources.find((s) => s.id === chosen[0])?.name ?? 'Unavailable')
                  : chosen.length
                    ? chosen.length + ' sources'
                    : 'All sources (' + sources.length + ')'}
                <ChevronDown />
              </Button>
              <Button variant="ghost" data-labeled onClick={() => toggle('filters')}>
                <ListFilter />
                Filters{definition.table || definition.database || definition.operation ? ' •' : ''}
              </Button>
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
                <Button data-labeled variant="outline" onClick={() => toggle('range')}>
                  <CalendarDays />
                  {range ? format(range, range.end - range.start < 60) : 'Time range'}
                  <ChevronDown />
                </Button>
                <div className="db-mode">
                  <Button
                    variant="outline"
                    data-labeled
                    role="combobox"
                    aria-expanded={menu === 'mode'}
                    aria-label={'Auto-refresh: ' + modes[mode]}
                    onClick={() => toggle('mode')}
                  >
                    {mode === 'paused' ? <Pause /> : <Timer />}
                    {mode === 'index' ? 'Index' : modes[mode]}
                    <ChevronDown />
                  </Button>
                  {menu === 'mode' && (
                    <div role="listbox">
                      {(Object.keys(modes) as RefreshMode[]).map((key) => (
                        <Button
                          key={key}
                          variant="ghost"
                          role="option"
                          aria-selected={key === mode}
                          onClick={() => {
                            const next = { ...definition, refresh: key }
                            setDefinition(next)
                            if (view?.definition === definition) setView({ ...view, definition: next })
                            setMenu('')
                          }}
                        >
                          {modes[key]}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
                <Button variant="ghost" size="icon" aria-label="Refresh now" title="Refresh now" onClick={refresh}>
                  <RefreshCw />
                </Button>
                <i />
                {editor.toolbar}
              </div>
            </div>
          )}
          {menu === 'sources' && (
            <form
              className="db-options"
              onSubmit={(e) => {
                e.preventDefault()
                change({
                  ...definition,
                  range: undefined,
                  sources: new FormData(e.currentTarget).getAll('source').map(String),
                })
              }}
            >
              {sources.map((s) => (
                <label key={s.id}>
                  <input type="checkbox" name="source" value={s.id} defaultChecked={chosen.includes(s.id)} />
                  {s.name}
                </label>
              ))}
              <Button type="submit">Apply</Button>
              <Button type="button" variant="ghost" onClick={() => change({ ...definition, sources: undefined })}>
                All sources
              </Button>
            </form>
          )}
          {menu === 'filters' && (
            <form
              className="db-options"
              onSubmit={(e) => {
                e.preventDefault()
                change({ ...definition, ...Object.fromEntries(new FormData(e.currentTarget)) })
              }}
            >
              <input aria-label="Database" name="database" defaultValue={definition.database} placeholder="Database" />
              <input aria-label="Table" name="table" defaultValue={definition.table} placeholder="Table" />
              <select aria-label="Operation" name="operation" defaultValue={definition.operation}>
                <option value="">All operations</option>
                {['query', 'insert', 'update', 'delete', 'other'].map((op) => (
                  <option key={op}>{op}</option>
                ))}
              </select>
              <Button type="submit">Apply</Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => change({ ...definition, database: undefined, table: undefined, operation: undefined })}
              >
                Clear
              </Button>
            </form>
          )}
          {menu === 'range' && range && (
            <form
              className="db-options"
              onSubmit={(e) => {
                e.preventDefault()
                const fields = new FormData(e.currentTarget)
                const parse = (key: string) => Date.parse(String(fields.get(key)) + (local ? '' : 'Z')) / 1000
                change({ ...definition, range: { start: parse('start'), end: parse('end') } })
              }}
            >
              {(['start', 'end'] as const).map((key) => (
                <label key={key}>
                  {key}
                  <input name={key} type="datetime-local" required step="1" defaultValue={stamp(range[key], local)} />
                </label>
              ))}
              <Button type="submit">Apply</Button>
              <Button type="button" variant="ghost" onClick={() => change({ ...definition, range: undefined })}>
                Reset
              </Button>
            </form>
          )}
          {notice ? (
            <div role="alert">
              {notice}{' '}
              <Button variant="link" onClick={refresh}>
                Refresh now
              </Button>
            </div>
          ) : !data ? (
            <div role="status">Loading dashboard…</div>
          ) : null}
          <div className="db-grid">
            {view &&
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
                        onZoom={(range) => change({ ...definition, range })}
                        onReset={() => change({ ...definition, range: undefined })}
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
                        onConflict={conflict}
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
