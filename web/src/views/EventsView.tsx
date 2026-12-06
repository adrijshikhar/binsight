import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import {
  getCoreRowModel,
  getExpandedRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type ExpandedState,
  type SortingState,
} from '@tanstack/react-table'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle, EmptyContent } from '@/components/ui/empty'
import { Table, TableHeader, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { IconChevronRight, IconChevronUp, IconChevronDown } from '@tabler/icons-react'
import { api } from '../lib/api'
import { useIndexEvents } from '../lib/sse'
import { clickableRow } from '../lib/a11y'
import { fmtBytes, fmtTimestamp } from '../lib/format'
import { useDisplayPreferences } from '../lib/displayPreferences'
import type { EventRow, Severity } from '../lib/types'
import EventsTable, { type VisualRow } from '../components/EventsTable'
import FilterBar, { type Filters, emptyFilters } from '../components/FilterBar'
import TruncCell from '../components/TruncCell'
import KindBadge from '../components/KindBadge'
import { Warning, WrapArrow } from '../components/icons'

/** Group type used inside the VisualRow union */
// ordinal: a per-file, 1-based transaction number assigned in stream order at
// grouping time. Readable and contiguous for ANY binlog - GTID or not (a
// GTID-less file has no seqno; GTID seqnos can also be huge/non-contiguous on
// replicas). The exact GTID stays visible in each row for precise reference.
type TxnGroup = { txnId: number; ordinal: number; rowId: string; events: EventRow[] }
type EventTreeRow = { id: string; event?: EventRow; group?: TxnGroup; subRows?: EventTreeRow[] }

function kindToDataAttr(typeName: string): string {
  if (typeName.startsWith('WRITE_ROWS_')) return typeName
  if (typeName.startsWith('UPDATE_ROWS_')) return typeName
  if (typeName.startsWith('DELETE_ROWS_')) return typeName
  if (typeName === 'QUERY' || typeName === 'XID' || typeName === 'TABLE_MAP') return typeName
  return 'default'
}

/** Number of body columns (kept in sync with the <colgroup> / colSpan usage). */
const COL_COUNT = 9

export interface EventsViewProps {
  fileId: number
  txnIds: number[]
  filters: Filters
  onFiltersChange: (filters: Filters) => void
  selectedPos: number
  onSelect: (e: EventRow) => void
  onCloseInspector?: () => void
  posSeverity: Map<number, Severity>
  onRemoveTxn: (id: number) => void
  live: boolean
  onToggleLive: (live: boolean) => void
}

export default function EventsView(props: EventsViewProps) {
  const { live, onToggleLive } = props
  const { filters, onFiltersChange: setFilters } = props
  const { timezone, page_size, ready } = useDisplayPreferences()
  const pageSize = Math.max(1, Math.min(1000, page_size || 500))
  const [query, setQuery] = useState(filters.q)
  const [events, setEvents] = useState<EventRow[]>([])
  const [nextCursor, setNextCursor] = useState(0)
  const [total, setTotal] = useState(0)
  const [grouped, setGrouped] = useState(true)
  const [expanded, setExpanded] = useState<ExpandedState>(true)
  const [err, setErr] = useState<{ message: string; cursor: number; append: boolean; seekPos?: number } | null>(null)
  const [appendLoading, setAppendLoading] = useState(false)
  const [loading, setLoading] = useState(true)
  // refs forwarded into EventsTable so the parent can drive virtualizer + scroll
  const virtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  // db / table option lists for the multi-select dropdowns
  const [dbOptions, setDbOptions] = useState<string[]>([])
  const [tableOptions, setTableOptions] = useState<string[]>([])
  // ref to the search-summary input for the `/` shortcut
  const searchRef = useRef<HTMLInputElement>(null)
  // Generation counter: incremented each time a non-append load fires
  const loadGenRef = useRef(0)
  const requestRef = useRef<AbortController | null>(null)
  const appendRequestRef = useRef<AbortController | null>(null)
  const soughtRef = useRef<string>('')
  const selectedRef = useRef(props.selectedPos)
  selectedRef.current = props.selectedPos
  const previousSelectionRef = useRef(-1)
  const revealedRef = useRef('')
  const pinnedRef = useRef(false)
  const appendCursorRef = useRef<number | null>(null)
  const hasRowsRef = useRef(false)
  hasRowsRef.current = events.length > 0
  const seenGroupIdsRef = useRef(new Set<string>())

  // Client-side column sort
  const [sorting, setSorting] = useState<SortingState>([])

  useEffect(() => {
    let mounted = true
    api
      .tables(props.fileId)
      .then((stats) => {
        if (!mounted) return
        setDbOptions([...new Set(stats.map((t) => t.db_name).filter(Boolean))].sort())
        setTableOptions([...new Set(stats.map((t) => t.table_name).filter(Boolean))].sort())
      })
      .catch(() => {
        if (mounted) {
          setDbOptions([])
          setTableOptions([])
        }
      })
    return () => {
      mounted = false
    }
  }, [props.fileId])

  // Reset collapsed groups on file switch
  useEffect(() => {
    setExpanded(true)
    setEvents([])
    setNextCursor(0)
    setTotal(0)
    seenGroupIdsRef.current.clear()
  }, [props.fileId])

  useEffect(() => {
    const timer = setTimeout(() => setQuery(filters.q), 150)
    return () => clearTimeout(timer)
  }, [filters.q])

  const load = useCallback(
    (fromCursor: number, append: boolean, seekPos?: number) => {
      if (append && appendCursorRef.current === fromCursor) return
      if (!append && seekPos === undefined && soughtRef.current === `${props.fileId}:${selectedRef.current}` && selectedRef.current >= 0) {
        seekPos = selectedRef.current
      }
      setErr(null)
      if (append) { appendCursorRef.current = fromCursor; setAppendLoading(true) }
      else {
        setAppendLoading(false)
        requestRef.current?.abort()
        appendRequestRef.current?.abort()
        appendCursorRef.current = null
        setNextCursor(0)
        loadGenRef.current += 1
        if (!hasRowsRef.current) setLoading(true)
      }
      const controller = new AbortController()
      if (append) appendRequestRef.current = controller
      else requestRef.current = controller
      const gen = loadGenRef.current
      api
        .events({
          file: props.fileId,
          type: filters.types.length ? filters.types.join(',') : undefined,
          db: filters.dbs.length ? filters.dbs.join(',') : undefined,
          table: filters.tables.length ? filters.tables.join(',') : undefined,
          q: query || undefined,
          txn: props.txnIds.length ? props.txnIds.join(',') : undefined,
          from_pos: seekPos ?? (filters.from_pos || undefined),
          to_pos: filters.to_pos || undefined,
          cursor: live ? undefined : fromCursor || undefined,
          limit: pageSize,
          tail: live && seekPos === undefined ? pageSize : undefined,
        }, controller.signal)
        .then((page) => {
          if (loadGenRef.current !== gen) return
          const el = scrollRef.current
          pinnedRef.current = !!el && el.scrollHeight - el.scrollTop - el.clientHeight < 40
          setEvents((prev) => (append ? [...prev, ...page.events] : page.events))
          setNextCursor(page.next_cursor)
          setTotal(page.total)
          setErr(null)
        })
        .catch((e: unknown) => {
          if (loadGenRef.current !== gen || controller.signal.aborted) return
          setErr({ message: e instanceof Error ? e.message : String(e), cursor: fromCursor, append, seekPos })
        })
        .finally(() => {
          if (append && appendRequestRef.current === controller) { appendCursorRef.current = null; appendRequestRef.current = null; setAppendLoading(false) }
          if (!append && loadGenRef.current === gen) setLoading(false)
        })
    },
    [props.fileId, props.txnIds, filters.types, filters.dbs, filters.tables, filters.from_pos, filters.to_pos, query, live, pageSize],
  )

  useEffect(() => {
    if (!ready) return
    if (query !== filters.q) { setNextCursor(0); return }
    load(0, false)
    return () => { loadGenRef.current += 1; requestRef.current?.abort(); appendRequestRef.current?.abort() }
  }, [load, ready, query, filters.q])

  useIndexEvents(props.fileId, (event) => {
    if (ready && query === filters.q && live && (event.type === 'index_done' || event.type === 'reconcile')) load(0, false)
  })

  const treeRows = useMemo<EventTreeRow[]>(() => {
    if (!grouped) return events.map((event) => ({ id: `event:${event.pos}`, event }))
    const out: EventTreeRow[] = []
    let ord = 0
    for (const e of events) {
      const tid = e.txn_id ?? 0
      const last = out[out.length - 1]?.group
      if (tid !== 0 && last?.txnId === tid) {
        last.events.push(e)
        out[out.length - 1].subRows!.push({ id: `event:${e.pos}`, event: e })
      } else if (tid === 0) {
        out.push({ id: `event:${e.pos}`, event: e })
      } else {
        const group = { txnId: tid, ordinal: ++ord, rowId: `txn:${tid}:${e.pos}`, events: [e] }
        out.push({ id: group.rowId, group, subRows: [{ id: `event:${e.pos}`, event: e }] })
      }
    }
    return out
  }, [events, grouped])

  const columns = useMemo<ColumnDef<EventTreeRow>[]>(
    () => [
      { id: 'pos', accessorFn: (row) => row.event?.pos ?? row.group?.events[0]?.pos ?? 0 },
      { id: 'ts', accessorFn: (row) => row.event?.ts ?? row.group?.events[0]?.ts ?? 0 },
      { id: 'size', accessorFn: (row) => row.event?.size ?? row.group?.events.reduce((n, e) => n + e.size, 0) ?? 0 },
      {
        id: 'rows',
        accessorFn: (row) => row.event?.rows_count ?? row.group?.events.reduce((n, e) => n + e.rows_count, 0) ?? 0,
      },
    ],
    [],
  )
  const table = useReactTable({
    data: treeRows,
    columns,
    state: { sorting, expanded },
    onSortingChange: setSorting,
    onExpandedChange: setExpanded,
    getRowId: (row) => row.id,
    getSubRows: (row) => row.subRows,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getExpandedRowModel: getExpandedRowModel(),
    autoResetExpanded: false,
    enableSortingRemoval: false,
    enableMultiSort: false,
    sortDescFirst: false,
  })

  useEffect(() => {
    const groupIds = treeRows.flatMap((row) => (row.group ? [row.id] : []))
    const newGroupIds = groupIds.filter((id) => !seenGroupIdsRef.current.has(id))
    newGroupIds.forEach((id) => seenGroupIdsRef.current.add(id))
    if (newGroupIds.length === 0) return
    setExpanded((current) => {
      if (current === true) return current
      return { ...current, ...Object.fromEntries(newGroupIds.map((id) => [id, true])) }
    })
  }, [treeRows])

  // Flat ordered list of visible event rows (for j/k navigation)
  const flatEvents = useMemo<EventRow[]>(() => {
    return table.getRowModel().rows.flatMap((row) => (row.original.event ? [row.original.event] : []))
  }, [table, sorting, expanded, treeRows])

  // Flatten into one linear list for the virtualizer
  const visualRows = useMemo<VisualRow<TxnGroup, EventRow>[]>(() => {
    const out: VisualRow<TxnGroup, EventRow>[] = []
    for (const row of table.getRowModel().rows) {
      if (row.original.group) out.push({ kind: 'group', g: row.original.group })
      else if (row.original.event) out.push({ kind: 'event', e: row.original.event })
    }
    return out
  }, [table, sorting, expanded, treeRows])

  // pos -> visualRows index, for scrolling a j/k-selected event into view
  const posToVisualIndex = useMemo(() => {
    const m = new Map<number, number>()
    visualRows.forEach((r, i) => {
      if (r.kind === 'event') m.set(r.e.pos, i)
    })
    return m
  }, [visualRows])

  useEffect(() => {
    const pos = props.selectedPos
    const previous = previousSelectionRef.current
    previousSelectionRef.current = pos
    if (pos < 0) {
      soughtRef.current = ''
      revealedRef.current = ''
      if (previous >= 0) {
        const row = scrollRef.current?.querySelector<HTMLElement>(`[data-event-pos="${previous}"]`)
        ;(row ?? scrollRef.current)?.focus()
      }
      return
    }
    if (loading) return
    const group = treeRows.find((row) => row.group?.events.some((event) => event.pos === pos))
    if (group && !table.getRow(group.id).getIsExpanded()) {
      revealedRef.current = ''
      setExpanded((current) => current === true ? current : { ...current, [group.id]: true })
      return
    }
    const index = posToVisualIndex.get(pos)
    if (index !== undefined) {
      const key = `${props.fileId}:${pos}`
      if (revealedRef.current !== key) virtualizerRef.current?.scrollToIndex(index, { align: 'center' })
      revealedRef.current = key
      return
    }
    const key = `${props.fileId}:${pos}`
    if (soughtRef.current !== key && ready && query === filters.q) {
      soughtRef.current = key
      load(0, false, pos)
    }
  }, [props.fileId, props.selectedPos, loading, treeRows, posToVisualIndex, expanded, ready, load, query, filters.q])

  // Auto-scroll to newest row while live
  useEffect(() => {
    if (!live) return
    const el = scrollRef.current
    if (!el) return
    const focusedRow = document.activeElement instanceof Element && document.activeElement.closest('tr')
    if (pinnedRef.current && visualRows.length > 0 && props.selectedPos < 0 && !focusedRow) {
      virtualizerRef.current?.scrollToIndex(visualRows.length - 1)
    }
  }, [events, live, visualRows.length])

  const sortIndicator = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? <IconChevronUp size={12} /> : sorted === 'desc' ? <IconChevronDown size={12} /> : null
  }
  const ariaSort = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'
  }

  // Global keyboard shortcuts: j/k navigation, t toggle, / focus search
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.isComposing) return
      if (target?.closest('input, select, textarea, [contenteditable]:not([contenteditable="false"]), [role="dialog"]:not([aria-modal="false"]), [role="menu"], [role="listbox"]')) return
      if (document.querySelector('[role="dialog"]:not([aria-modal="false"]), [role="menu"], [role="listbox"], [data-slot$="popup"][data-open]')) return

      if (e.key === 'Escape' && props.selectedPos >= 0 && props.onCloseInspector) {
        e.preventDefault()
        props.onCloseInspector()
      } else if (e.key === 'j' || e.key === 'k') {
        if (flatEvents.length === 0) return
        const currentIdx = flatEvents.findIndex((ev) => ev.pos === props.selectedPos)
        let nextIdx: number
        if (e.key === 'j') {
          nextIdx = currentIdx < 0 ? 0 : Math.min(currentIdx + 1, flatEvents.length - 1)
        } else {
          nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1
        }
        const next = flatEvents[nextIdx]
        props.onSelect(next)
        const vIdx = posToVisualIndex.get(next.pos)
        if (vIdx !== undefined) virtualizerRef.current?.scrollToIndex(vIdx, { align: 'auto' })
      } else if (e.key === 't') {
        setGrouped((g) => !g)
      } else if (e.key === '/') {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [flatEvents, props.selectedPos, props.onSelect, props.onCloseInspector, posToVisualIndex])

  // ── Row renderers ──────────────────────────────────────────────────────────

  const renderGroupRow = (g: TxnGroup, index: number, measureRef: (el: Element | null) => void) => {
    const groupRow = table.getRow(g.rowId)
    const isCollapsed = !groupRow.getIsExpanded()
    const rows = g.events.reduce((n, e) => n + e.rows_count, 0)
    const label = `txn ${g.ordinal}`
    return (
      <TableRow
        key={g.rowId}
        data-index={index}
        ref={measureRef}
        aria-rowindex={index + 2}
        className="events-group-row"
      >
        <TableCell colSpan={COL_COUNT}>
          <button type="button" className="events-group-disclosure inline-flex items-center gap-2" aria-expanded={!isCollapsed}
            onClick={groupRow.getToggleExpandedHandler()}>
            <IconChevronRight size={12} aria-hidden="true" className={!isCollapsed ? 'shrink-0 rotate-90' : 'shrink-0'} />
            <span>
              <span className="gtid">{label}</span> <span className="events-group-counts">· {g.events.length} event{g.events.length === 1 ? '' : 's'} · {rows} row{rows === 1 ? '' : 's'}</span>
            </span>
          </button>
        </TableCell>
      </TableRow>
    )
  }

  const renderEventRow = (e: EventRow, index: number, measureRef: (el: Element | null) => void) => {
    const UINT32 = 4294967296
    const wrapped = e.end_pos > e.pos && Math.floor(e.pos / UINT32) !== Math.floor((e.end_pos - 1) / UINT32)
    const wrapTitle =
      'This event straddles a 4 GiB boundary: its on-disk uint32 end_log_pos wraps here ' +
      `(server records it as ${e.end_pos % UINT32}). The viewer shows the TRUE byte offset instead.`
    const tblLabel = [e.db_name, e.table_name].filter(Boolean).join('.')
    return (
      <TableRow
        key={e.pos}
        data-index={index}
        ref={measureRef}
        data-event-pos={e.pos}
        aria-rowindex={index + 2}
        data-state={e.pos === props.selectedPos ? 'selected' : undefined}
        {...clickableRow(() => props.onSelect(e))}
      >
        <TableCell className="text-center">
          {wrapped ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="text-warning-foreground pos-wrap-marker" aria-label={wrapTitle}>
                    <WrapArrow size={12} />
                  </span>
                }
              />
              <TooltipPopup side="top" align="center">
                {wrapTitle}
              </TooltipPopup>
            </Tooltip>
          ) : (
            props.posSeverity.has(e.pos) && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="text-warning-foreground" aria-label={`anomaly: ${props.posSeverity.get(e.pos)}`}>
                      <Warning size={12} />
                    </span>
                  }
                />
                <TooltipPopup side="top" align="center">
                  {`anomaly: ${props.posSeverity.get(e.pos)}`}
                </TooltipPopup>
              </Tooltip>
            )
          )}
        </TableCell>
        <TableCell className="text-right tabular-nums" title={String(e.pos)}>{e.pos}</TableCell>
        <TruncCell className="data-text" label={fmtTimestamp(e.ts, timezone)} />
        <TableCell>
          <KindBadge typeName={e.type_name} size="sm" />
        </TableCell>
        <TruncCell label={tblLabel} className="truncate" />
        <TruncCell label={e.summary} className="truncate" fileId={e.type_name === 'QUERY' ? props.fileId : undefined} pos={e.pos} />
        <TableCell className="text-right tabular-nums">{e.rows_count > 0 ? e.rows_count : ''}</TableCell>
        <TableCell className="text-right tabular-nums">{fmtBytes(e.size)}</TableCell>
        {wrapped ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <TableCell className="text-right tabular-nums" aria-label={wrapTitle} title={String(e.end_pos)}>
                  {e.end_pos}
                </TableCell>
              }
            />
            <TooltipPopup side="top" align="center">
              {wrapTitle}
            </TooltipPopup>
          </Tooltip>
        ) : (
          <TableCell className="text-right tabular-nums" title={String(e.end_pos)}>{e.end_pos}</TableCell>
        )}
      </TableRow>
    )
  }

  // ── Colgroup + thead ───────────────────────────────────────────────────────

  const colgroup = (
    <colgroup>
      <col className="events-col-status" />
      <col className="events-col-position" />
      <col className="events-col-time" />
      <col className="events-col-type" />
      <col className="events-col-table" />
      <col className="events-col-summary" />
      <col className="events-col-rows" />
      <col className="events-col-size" />
      <col className="events-col-end-position" />
    </colgroup>
  )

  const thead = (
    <TableHeader>
      <TableRow aria-rowindex={1}>
        <TableHead scope="col"><span className="sr-only">Status</span></TableHead>
        <TableHead scope="col" className="text-right" aria-sort={ariaSort('pos')}>
          <Button variant="ghost" onClick={table.getColumn('pos')?.getToggleSortingHandler()}>
            Start pos{sortIndicator('pos')}
          </Button>
        </TableHead>
        <TableHead scope="col" aria-sort={ariaSort('ts')}>
          <Button variant="ghost" onClick={table.getColumn('ts')?.getToggleSortingHandler()}>
            Time{sortIndicator('ts')}
          </Button>
        </TableHead>
        <TableHead scope="col">Type</TableHead>
        <TableHead scope="col">db.table</TableHead>
        <TableHead scope="col">Summary</TableHead>
        <TableHead scope="col" className="text-right" aria-sort={ariaSort('rows')}>
          <Button variant="ghost" onClick={table.getColumn('rows')?.getToggleSortingHandler()}>
            Rows{sortIndicator('rows')}
          </Button>
        </TableHead>
        <TableHead scope="col" className="text-right" aria-sort={ariaSort('size')}>
          <Button variant="ghost" onClick={table.getColumn('size')?.getToggleSortingHandler()}>
            Size{sortIndicator('size')}
          </Button>
        </TableHead>
        <TableHead scope="col" className="text-right tabular-nums">
          End pos
        </TableHead>
      </TableRow>
    </TableHeader>
  )

  const hasFilters = !!(filters.q || filters.types.length || filters.dbs.length || filters.tables.length || filters.from_pos || filters.to_pos || props.txnIds.length)
  const emptyState = (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>{hasFilters ? 'No events match these filters.' : 'No events in this file.'}</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        {hasFilters ? (
          <Button variant="outline" onClick={() => {
            setFilters(emptyFilters)
            props.txnIds.forEach(props.onRemoveTxn)
            searchRef.current?.focus()
          }}>Clear filters</Button>
        ) : <Button variant="outline" aria-label="Retry loading events" onClick={() => load(0, false)}>Retry</Button>}
      </EmptyContent>
    </Empty>
  )

  return (
    <>
      <h1 className="sr-only">Events</h1>
      <div className="events-toolbar">
        <FilterBar
          filters={filters}
          grouped={grouped}
          txnIds={props.txnIds}
          dbOptions={dbOptions}
          tableOptions={tableOptions}
          onChange={setFilters}
          onRemoveTxn={props.onRemoveTxn}
          onToggleGrouped={() => setGrouped((g) => !g)}
          onJump={(pos) => setFilters({ ...filters, from_pos: pos, to_pos: 0 })}
          searchRef={searchRef}
          live={props.live}
          onToggleLive={props.onToggleLive}
        />
      </div>
      {err && (
        <Alert variant="error">
          <AlertDescription>{err.append ? 'Could not load more events' : 'Could not load events'}: {err.message}</AlertDescription>
          <AlertAction><Button variant="outline" aria-label={err.append ? 'Retry loading more events' : 'Retry loading events'} onClick={(event) => {
            if (event.detail === 0 && document.activeElement === event.currentTarget) scrollRef.current?.focus()
            load(err.cursor, err.append, err.seekPos)
          }}>Retry</Button></AlertAction>
        </Alert>
      )}
      <EventsTable<TxnGroup, EventRow>
        visualRows={visualRows}
        renderEventRow={renderEventRow}
        renderGroupRow={renderGroupRow}
        colgroup={colgroup}
        thead={thead}
        colCount={COL_COUNT}
        emptyState={err ? null : emptyState}
        loading={loading}
        virtualizerRef={virtualizerRef}
        scrollRef={scrollRef}
        getItemKey={(i, r) => (r.kind === 'group' ? r.g.rowId : `e${r.e.pos}`)}
      />
      <div className="events-footer flex shrink-0 flex-wrap items-center gap-4 border-t p-3">
        <span>
          {!loading && (!err || events.length > 0) && (live ? `${events.length} event${events.length === 1 ? '' : 's'} (live)` : `${total} event${total === 1 ? '' : 's'}`)}
          {props.txnIds.length ? ` · ${props.txnIds.length} txn filter${props.txnIds.length === 1 ? '' : 's'}` : ''}
        </span>
        {!loading && !live && nextCursor > 0 && !err && (
          <Button variant="ghost" disabled={appendLoading} onClick={() => load(nextCursor, true)}
            aria-label={`Load more (${events.length} / ${total})`}>
            Load more ({events.length} / {total})
          </Button>
        )}
      </div>
    </>
  )
}
