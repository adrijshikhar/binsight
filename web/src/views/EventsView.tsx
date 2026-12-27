import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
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
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent } from '@/components/ui/empty'
import { TableHeader, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { ChevronRight, ChevronUp, ChevronDown } from 'lucide-react'
import { api } from '../lib/api'
import { useIndexEvent } from '../lib/sse'
import { formatShortcut, getShortcutCommand, useShortcutBindings } from '../lib/shortcuts'
import { clickableRow } from '../lib/a11y'
import { fmtBytes } from '../lib/format'
import type { EventRow, FindingsStatus, Severity } from '../lib/types'
import type { EventViewState } from '../lib/investigation'
import EventsTable, { type VisualRow } from '../components/EventsTable'
import FilterBar, { type Filters } from '../components/FilterBar'
import TruncCell from '../components/TruncCell'
import KindBadge from '../components/KindBadge'
import { Warning, WrapArrow } from '../components/icons'

/** Group type used inside the VisualRow union */
type TxnGroup = { txnId: number; rowId: string; events: EventRow[] }
type EventTreeRow = { id: string; event?: EventRow; group?: TxnGroup; subRows?: EventTreeRow[] }

export interface EventsViewProps {
  fileId: number
  txnIds: number[]
  filters: Filters
  onFiltersChange: (filters: Filters) => void
  onChangeTxns: (ids: number[]) => void
  transactionOrdinals?: ReadonlyMap<number, number>
  txnSeverity?: ReadonlyMap<number, Severity>
  timezone?: 'utc' | 'local'
  pageSize?: number
  rebuiltRevision?: number
  txnFilterRecovery?: 'loading' | 'error'
  onRetryTxnFilters?: () => void
  selectedPos: number
  selectedTimestamp?: number
  onSelect: (e: EventRow) => void
  onOrderedEvents?: (events: EventRow[]) => void
  posSeverity: Map<number, Severity>
  findingsState?: FindingsStatus
  onRetryFindings?: () => void
  initialViewState?: EventViewState
  onViewStateChange?: (patch: Partial<EventViewState>) => void
  historyRevision?: number
  anomalyCount?: number
  onShowAnomalies?: () => void
  live: boolean
  onToggleLive: (live: boolean) => void
  shortcutsEnabled?: boolean
  onMissingResultsHelp?: () => void
  contextFile?: React.ReactNode
  contextActions?: React.ReactNode
  inspector?: React.ReactNode
}

export default function EventsView(props: EventsViewProps) {
  const { live, filters } = props
  const pageSize = props.pageSize && props.pageSize > 0 ? props.pageSize : 500
  const [events, setEvents] = useState<EventRow[]>([])
  const [nextCursor, setNextCursor] = useState(0)
  const [windowed, setWindowed] = useState(false)
  const [total, setTotal] = useState(0)
  const [grouped, setGrouped] = useState(props.initialViewState?.grouped ?? true)
  const [expanded, setExpanded] = useState<ExpandedState>(true)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [appendLoading, setAppendLoading] = useState(false)
  const appendPending = useRef(false)
  const colCount = 9
  // refs forwarded into EventsTable so the parent can drive virtualizer + scroll
  const virtualizerRef = useRef<Virtualizer<HTMLDivElement, Element> | null>(null)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const followNextPage = useRef(false)
  const indexEvent = useIndexEvent()
  const shortcuts = useShortcutBindings()
  const lastHandledSeqRef = useRef(0)
  // db / table option lists for the multi-select dropdowns
  const [dbOptions, setDbOptions] = useState<string[]>([])
  const [tableDatabases, setTableDatabases] = useState<Map<string, string[]>>(new Map())
  // ref to the search-summary input for the `/` shortcut
  const searchRef = useRef<HTMLInputElement>(null)
  // Generation counter: incremented each time a non-append load fires
  const loadGenRef = useRef(0)
  const selectedPosRef = useRef(props.selectedPos)
  selectedPosRef.current = props.selectedPos
  const viewChangeRef = useRef(props.onViewStateChange)
  viewChangeRef.current = props.onViewStateChange
  const restoreAnchor = useRef(props.initialViewState?.anchor)
  const [restoreRevision, setRestoreRevision] = useState(0)
  const lastHistoryRevision = useRef(props.historyRevision)
  const seenGroupIdsRef = useRef(new Set<string>())

  // Client-side column sort
  const [sorting, setSorting] = useState<SortingState>(props.initialViewState?.sorting ?? [])
  useLayoutEffect(() => {
    if (lastHistoryRevision.current === props.historyRevision) return
    lastHistoryRevision.current = props.historyRevision
    setGrouped(props.initialViewState?.grouped ?? true)
    setSorting(props.initialViewState?.sorting ?? [])
    restoreAnchor.current = props.initialViewState?.anchor
    setRestoreRevision((revision) => revision + 1)
  }, [props.historyRevision])
  const updateGrouped = (next: boolean) => {
    setGrouped(next)
    props.onViewStateChange?.({ grouped: next })
  }
  const updateSorting = (next: SortingState | ((previous: SortingState) => SortingState)) => {
    const value = typeof next === 'function' ? next(sorting) : next
    setSorting(value)
    props.onViewStateChange?.({ sorting: value })
  }

  useEffect(() => {
    let mounted = true
    if (!props.fileId) return
    api
      .tables(props.fileId)
      .then((stats) => {
        if (!mounted) return
        setDbOptions([...new Set(stats.map((t) => t.db_name).filter(Boolean))].sort())
        const databases = new Map<string, string[]>()
        for (const { table_name, db_name } of stats) {
          if (!table_name || !db_name) continue
          const names = databases.get(table_name) ?? []
          if (!names.includes(db_name)) databases.set(table_name, [...names, db_name].sort())
        }
        setTableDatabases(databases)
      })
      .catch(() => {
        if (mounted) {
          setDbOptions([])
          setTableDatabases(new Map())
        }
      })
    return () => {
      mounted = false
    }
  }, [props.fileId])

  // Reset collapsed groups on file switch
  useEffect(() => {
    setExpanded(true)
    seenGroupIdsRef.current.clear()
  }, [props.fileId])

  const load = useCallback(
    (fromCursor: number, append: boolean, refresh = false, reveal = true) => {
      if (append && appendPending.current) return
      if (!append) {
        loadGenRef.current += 1
        appendPending.current = false
        setAppendLoading(false)
      }
      if (!props.fileId || props.txnFilterRecovery) {
        setLoading(false)
        setEvents([])
        setTotal(0)
        setNextCursor(0)
        setWindowed(false)
        setErr('')
        return
      }
      setErr('')
      if (!append && !refresh) {
        setLoading(true)
        setEvents([])
        setTotal(0)
        setNextCursor(0)
        setWindowed(false)
      }
      const scroll = scrollRef.current
      const scrollTop = scroll?.scrollTop ?? 0
      const atBottom = !scroll || scroll.scrollHeight - scrollTop - scroll.clientHeight < 40
      if (append) {
        appendPending.current = true
        setAppendLoading(true)
      }
      const gen = loadGenRef.current
      const query = {
        file: props.fileId,
        type: filters.types.length ? filters.types.join(',') : undefined,
        db: filters.dbs.length ? filters.dbs.join(',') : undefined,
        table: filters.tables.length ? filters.tables.join(',') : undefined,
        q: filters.q || undefined,
        txn: props.txnIds.length ? props.txnIds.join(',') : undefined,
        from_pos: filters.from_pos || undefined,
        to_pos: filters.to_pos || undefined,
        cursor: live ? undefined : fromCursor || undefined,
        limit: pageSize,
        tail: live ? pageSize : undefined,
      }
      api
        .events(query)
        .then(async (page) => {
          const anchor = selectedPosRef.current >= 0 ? selectedPosRef.current : (restoreAnchor.current?.pos ?? -1)
          const last = page.events[page.events.length - 1]?.pos ?? 0
          if (
            append ||
            live ||
            !reveal ||
            !page.next_cursor ||
            anchor <= last ||
            (query.to_pos && anchor > query.to_pos)
          )
            return { page, anchored: false }

          // Load bounded slices around the linked row instead of walking earlier pages.
          const forward = await api.events({ ...query, from_pos: anchor })
          if (
            forward.events[0]?.pos !== anchor ||
            (selectedPosRef.current >= 0 && selectedPosRef.current !== anchor) ||
            loadGenRef.current !== gen
          )
            return { page, anchored: false }
          const backward = await api.events({ ...query, to_pos: anchor - 1, tail: pageSize })
          if (selectedPosRef.current >= 0 && selectedPosRef.current !== anchor) return { page, anchored: false }
          return {
            page: { ...forward, events: [...backward.events, ...forward.events], total: page.total },
            anchored: true,
          }
        })
        .then(({ page, anchored }) => {
          if (loadGenRef.current !== gen) return
          followNextPage.current =
            live &&
            selectedPosRef.current < 0 &&
            (!refresh || (atBottom && (!scroll || scroll.scrollTop === scrollTop)))
          setEvents((prev) => (append ? [...prev, ...page.events] : page.events))
          if (!append) setWindowed(anchored)
          setNextCursor(page.next_cursor)
          setTotal(page.total)
          setErr('')
        })
        .catch((e: unknown) => {
          if (loadGenRef.current !== gen) return
          setErr(e instanceof Error ? e.message : String(e))
        })
        .finally(() => {
          if (loadGenRef.current !== gen) return
          if (append) {
            appendPending.current = false
            setAppendLoading(false)
          } else {
            setLoading(false)
          }
        })
    },
    [props.fileId, props.txnIds, props.txnFilterRecovery, filters, live, pageSize],
  )

  useEffect(() => {
    load(0, false)
    return () => {
      loadGenRef.current += 1
    }
  }, [load, props.rebuiltRevision])

  // Live tail: refetch on index_done for the active file only
  useEffect(() => {
    if (!live || !indexEvent) return
    if ((indexEvent.type !== 'index_done' && indexEvent.type !== 'reconnected') || indexEvent.file_id !== props.fileId)
      return
    if (indexEvent.seq === lastHandledSeqRef.current) return
    lastHandledSeqRef.current = indexEvent.seq
    load(0, false, true)
  }, [indexEvent, live, props.fileId, load])

  const treeRows = useMemo<EventTreeRow[]>(() => {
    if (!grouped) return events.map((event) => ({ id: `event:${event.pos}`, event }))
    const out: EventTreeRow[] = []
    for (const e of events) {
      const tid = e.txn_id ?? 0
      const last = out[out.length - 1]?.group
      if (tid !== 0 && last?.txnId === tid) {
        last.events.push(e)
        out[out.length - 1].subRows!.push({ id: `event:${e.pos}`, event: e })
      } else if (tid === 0) {
        out.push({ id: `event:${e.pos}`, event: e })
      } else {
        const group = { txnId: tid, rowId: `txn:${tid}:${e.pos}`, events: [e] }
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
    onSortingChange: updateSorting,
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

  const { onOrderedEvents } = props
  useEffect(() => {
    onOrderedEvents?.(loading || props.txnFilterRecovery ? [] : flatEvents)
  }, [flatEvents, loading, onOrderedEvents, props.txnFilterRecovery])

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
    const scroller = scrollRef.current
    if (!scroller) return
    let frame = 0
    let last = ''
    const save = () => {
      if (restoreAnchor.current) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const headBottom =
          scroller.querySelector('thead')?.getBoundingClientRect().bottom ?? scroller.getBoundingClientRect().top
        const row = Array.from(scroller.querySelectorAll<HTMLElement>('[data-event-position]')).find(
          (item) => item.getBoundingClientRect().bottom > headBottom,
        )
        if (row?.dataset.eventPosition) {
          const anchor = {
            pos: Number(row.dataset.eventPosition),
            offset: row.getBoundingClientRect().top - headBottom,
          }
          const key = `${anchor.pos}:${anchor.offset}`
          if (key !== last) {
            last = key
            viewChangeRef.current?.({ anchor })
          }
        }
      })
    }
    scroller.addEventListener('scroll', save, { passive: true })
    return () => {
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', save)
    }
  }, [])

  useEffect(() => {
    const anchor = restoreAnchor.current
    const scroller = scrollRef.current
    if (!anchor || !scroller || loading) return
    const index = posToVisualIndex.get(anchor.pos)
    if (index === undefined) {
      restoreAnchor.current = undefined
      return
    }
    virtualizerRef.current?.scrollToIndex(index, { align: 'start' })
    const frame = requestAnimationFrame(() => {
      const row = scroller.querySelector<HTMLElement>(`[data-event-position="${anchor.pos}"]`)
      if (row) {
        const headBottom =
          scroller.querySelector('thead')?.getBoundingClientRect().bottom ?? scroller.getBoundingClientRect().top
        scroller.scrollTop += row.getBoundingClientRect().top - headBottom - anchor.offset
      }
      restoreAnchor.current = undefined
    })
    return () => cancelAnimationFrame(frame)
  }, [loading, posToVisualIndex, restoreRevision])

  useEffect(() => {
    const index = posToVisualIndex.get(props.selectedPos)
    const scroller = scrollRef.current
    if (index === undefined || loading || !scroller || restoreAnchor.current) return
    let frame: number
    const reveal = () => {
      window.cancelAnimationFrame(frame)
      frame = window.requestAnimationFrame(() => {
        const row = scroller.querySelector('[data-event-position="' + props.selectedPos + '"]')?.getBoundingClientRect()
        const head = scroller.querySelector('thead')?.getBoundingClientRect()
        const scrollBounds = scroller.getBoundingClientRect()
        if (!row || row.top < (head?.bottom ?? scrollBounds.top) || row.bottom > scrollBounds.bottom) {
          virtualizerRef.current?.scrollToIndex(index, { align: 'center' })
        }
      })
    }
    reveal()
    const resize = new ResizeObserver(reveal)
    resize.observe(scroller)
    return () => {
      resize.disconnect()
      window.cancelAnimationFrame(frame)
    }
  }, [posToVisualIndex, props.selectedPos, loading])

  // Auto-scroll to newest row while live
  useEffect(() => {
    if (!live || !followNextPage.current || loading) return
    const el = scrollRef.current
    if (!el) return
    const frame = window.requestAnimationFrame(() => {
      followNextPage.current = false
      el.scrollTop = el.scrollHeight
    })
    return () => window.cancelAnimationFrame(frame)
  }, [events, live, loading])

  const sortIndicator = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? <ChevronUp size={12} /> : sorted === 'desc' ? <ChevronDown size={12} /> : null
  }
  const ariaSort = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'
  }

  // Global keyboard shortcuts: j/k navigation, t toggle, / focus search
  useEffect(() => {
    if (props.shortcutsEnabled === false) return
    const handler = (e: KeyboardEvent) => {
      const command = getShortcutCommand(e, shortcuts)
      if (command === 'next-event' || command === 'previous-event') {
        if (flatEvents.length === 0) return
        const currentIdx = flatEvents.findIndex((ev) => ev.pos === props.selectedPos)
        let nextIdx: number
        if (command === 'next-event') {
          nextIdx = currentIdx < 0 ? 0 : Math.min(currentIdx + 1, flatEvents.length - 1)
        } else {
          nextIdx = currentIdx <= 0 ? 0 : currentIdx - 1
        }
        const next = flatEvents[nextIdx]
        props.onSelect(next)
      } else if (command === 'toggle-grouping') {
        updateGrouped(!grouped)
      } else if (command === 'search') {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [flatEvents, props.selectedPos, props.onSelect, props.shortcutsEnabled, shortcuts, grouped])

  // ── Row renderers ──────────────────────────────────────────────────────────

  const renderGroupRow = (g: TxnGroup, index: number, measureRef: (el: Element | null) => void) => {
    const groupRow = table.getRow(g.rowId)
    const isCollapsed = !groupRow.getIsExpanded()
    const rows = g.events.reduce((n, e) => n + e.rows_count, 0)
    const ordinal = props.transactionOrdinals?.get(g.txnId)
    const label = ordinal === undefined ? `Transaction ID ${g.txnId}` : `Txn ${ordinal}`
    const severity = props.txnSeverity?.get(g.txnId)
    return (
      <TableRow
        key={g.rowId}
        data-index={index}
        className="event-group-row"
        aria-expanded={!isCollapsed}
        ref={measureRef}

        {...clickableRow(groupRow.getToggleExpandedHandler())}
      >
        <TableCell colSpan={colCount}>
          <span className="event-group-content">
            <ChevronRight size={12} className={!isCollapsed ? 'shrink-0 rotate-90' : 'shrink-0'} />
            <span>
              <strong>{label}</strong>{' '}
              <span>
                {g.events.length} {g.events.length === 1 ? 'event' : 'events'} · {rows} {rows === 1 ? 'row' : 'rows'}
              </span>
            </span>
            {severity && (
              <span className="event-group-severity" data-severity={severity}>
                <Warning size={12} /> {severity}
              </span>
            )}
          </span>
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
    const severity = props.posSeverity.get(e.pos)
    const dml = /^(WRITE|UPDATE|DELETE)_ROWS/.test(e.type_name)
    const hasSQL = e.type_name === 'QUERY' || e.type_name === 'ROWS_QUERY'
    const rowCount = `${e.rows_count} ${e.rows_count === 1 ? 'row' : 'rows'}`
    const summary = dml ? (e.table_name ? `${e.table_name} · ${rowCount}` : rowCount) : e.summary
    return (
      <TableRow
        key={e.pos}
        data-index={index}
        data-event-position={e.pos}
        aria-label={[
          `Position ${e.pos}`,
          e.type_name,
          tblLabel,
          dml ? rowCount : e.summary !== tblLabel ? e.summary : '',
        ]
          .filter(Boolean)
          .join(', ')}
        ref={measureRef}
        data-state={e.pos === props.selectedPos ? 'selected' : undefined}
        {...clickableRow(() => props.onSelect(e))}
      >
        <TableCell className="text-center">
          {wrapped ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span
                    className="text-warning-foreground pos-wrap-marker"
                    role="img"
                    aria-label={wrapTitle}
                    tabIndex={0}
                  >
                    <WrapArrow aria-hidden="true" size={12} />
                  </span>
                }
              />
              <TooltipPopup side="top" align="center">
                {wrapTitle}
              </TooltipPopup>
            </Tooltip>
          ) : (
            severity && (
              <Tooltip>
                <TooltipTrigger
                  render={
                    <span className="event-row-severity" data-severity={severity} aria-label={`Anomaly: ${severity}`}>
                      <Warning size={12} />
                    </span>
                  }
                />
                <TooltipPopup side="top" align="center">
                  {`Anomaly: ${severity}`}
                </TooltipPopup>
              </Tooltip>
            )
          )}
        </TableCell>
        {String(e.pos).length > 10 ? (
          <TruncCell className="event-position-cell text-right tabular-nums" label={String(e.pos)} />
        ) : (
          <TableCell className="event-position-cell text-right tabular-nums">{e.pos}</TableCell>
        )}
        <TableCell className="data-text" title={e.ts ? new Date(e.ts * 1000).toISOString() : undefined}>
          {e.ts
            ? props.timezone === 'local'
              ? new Date(e.ts * 1000).toLocaleTimeString(undefined, { hour12: false })
              : new Date(e.ts * 1000).toISOString().slice(11, 19)
            : ''}
        </TableCell>
        <TableCell className="event-type-cell" title={e.type_name}>
          <KindBadge typeName={e.type_name} size="sm" />
        </TableCell>
        <TruncCell
          label={summary}
          className="truncate"
          fileId={hasSQL ? props.fileId : undefined}
          pos={hasSQL ? e.pos : undefined}
        />
        <TruncCell label={tblLabel} className="truncate" />
        {
          <>
            <TableCell className="text-right tabular-nums">{e.rows_count > 0 ? e.rows_count : ''}</TableCell>
            <TableCell className="text-right tabular-nums">{fmtBytes(e.size)}</TableCell>
            {String(e.end_pos).length > 10 ? (
              <TruncCell className="text-right tabular-nums" label={String(e.end_pos)} />
            ) : (
              <TableCell className="text-right tabular-nums">{e.end_pos}</TableCell>
            )}
          </>
        }
      </TableRow>
    )
  }

  // ── Colgroup + thead ───────────────────────────────────────────────────────

  const colgroup = (
    <colgroup>
      <col className="event-col-marker" />
      <col className="event-col-position" />
      <col className="event-col-time" />
      <col className="event-col-type" />
      <col />
      <col className="event-col-table" />
      {
        <>
          <col className="event-col-rows" />
          <col className="event-col-size" />
          <col className="event-col-end" />
        </>
      }
    </colgroup>
  )

  const thead = (
    <TableHeader>
      <TableRow>
        <TableHead scope="col"></TableHead>
        <TableHead scope="col" className="event-position-cell text-right" aria-sort={ariaSort('pos')}>
          <Button variant="ghost" className="ml-auto" onClick={table.getColumn('pos')?.getToggleSortingHandler()}>
            Position{sortIndicator('pos')}
          </Button>
        </TableHead>
        {
          <TableHead scope="col" aria-sort={ariaSort('ts')}>
            <Button variant="ghost" onClick={table.getColumn('ts')?.getToggleSortingHandler()}>
              Time ({props.timezone === 'local' ? 'Local' : 'UTC'}){sortIndicator('ts')}
            </Button>
          </TableHead>
        }
        <TableHead scope="col">Type</TableHead>
        <TableHead scope="col">Summary</TableHead>
        <TableHead scope="col">Database / table</TableHead>
        {
          <>
            <TableHead scope="col" className="text-right" aria-sort={ariaSort('rows')}>
              <Button variant="ghost" className="ml-auto" onClick={table.getColumn('rows')?.getToggleSortingHandler()}>
                Rows{sortIndicator('rows')}
              </Button>
            </TableHead>
            <TableHead scope="col" className="text-right" aria-sort={ariaSort('size')}>
              <Button variant="ghost" className="ml-auto" onClick={table.getColumn('size')?.getToggleSortingHandler()}>
                Size{sortIndicator('size')}
              </Button>
            </TableHead>
            <TableHead scope="col" className="text-right tabular-nums">
              End pos
            </TableHead>
          </>
        }
      </TableRow>
    </TableHeader>
  )

  const filtered =
    filters.q !== '' ||
    filters.from_pos > 0 ||
    filters.to_pos > 0 ||
    filters.types.length > 0 ||
    filters.dbs.length > 0 ||
    filters.tables.length > 0 ||
    props.txnIds.length > 0
  const emptyState = !err && !props.txnFilterRecovery && (
    <Empty>
      <EmptyHeader>
        <EmptyTitle>
          {!props.fileId
            ? 'No binlog file selected.'
            : filtered
              ? 'No events match these filters.'
              : 'No events indexed for this file.'}
        </EmptyTitle>
        {filtered && !loading && total === 0 && nextCursor === 0 && props.selectedPos >= 0 && (
          <EmptyDescription>Event {props.selectedPos} is outside these filters.</EmptyDescription>
        )}
      </EmptyHeader>
      <EmptyContent>
        {props.onMissingResultsHelp && (
          <Button variant="ghost" onClick={props.onMissingResultsHelp}>
            Help with missing results
          </Button>
        )}
      </EmptyContent>
    </Empty>
  )

  const txnCount = new Set(events.flatMap((event) => (event.txn_id ? [event.txn_id] : []))).size
  const sortKey = sorting[0]?.id
  const eventCount = live ? events.length : total
  const hasSelection = props.selectedPos >= 0
  const lastLoadedOnly = !hasSelection && (filtered || nextCursor > 0)
  const dateTimestamp = hasSelection
    ? (props.selectedTimestamp ?? events.find((event) => event.pos === props.selectedPos)?.ts)
    : events[events.length - 1]?.ts
  const eventDate = useMemo(() => {
    if (!dateTimestamp || dateTimestamp < 0) return ''
    const local = props.timezone === 'local'
    const format = new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: local ? undefined : 'UTC',
    })
    return `${format.format(dateTimestamp * 1000)} ${local ? 'Local' : 'UTC'}`
  }, [dateTimestamp, props.timezone])
  return (
    <div className="events-workspace" data-has-inspector={!!props.inspector} data-has-context={!!props.contextFile}>
      <div className="events-workspace-header">
        {props.contextFile}
        {props.contextActions}
        <FilterBar
          filters={filters}
          grouped={grouped}
          txnIds={props.txnIds}
          dbOptions={dbOptions}
          tableOptions={[...tableDatabases.keys()].sort()}
          tableDatabases={tableDatabases}
          transactionOrdinals={props.transactionOrdinals}
          onChangeTxns={props.onChangeTxns}
          searchShortcut={shortcuts.search ? formatShortcut(shortcuts.search) : undefined}
          onChange={props.onFiltersChange}
          onRemoveTxn={(id) => props.onChangeTxns(props.txnIds.filter((txnId) => txnId !== id))}
          onToggleGrouped={() => updateGrouped(!grouped)}
          onJump={(pos) => props.onFiltersChange({ ...filters, from_pos: pos, to_pos: 0 })}
          searchRef={searchRef}
          live={props.live}
          onToggleLive={props.onToggleLive}
        />
      </div>
      <div className="events-workspace-body">
        <div className="events-result-list">
          {sortKey && (
            <div className="events-sort-status" role="status">
              <span>
                Sorted by{' '}
                {sortKey === 'pos' ? 'Position' : sortKey === 'ts' ? 'Time' : sortKey === 'rows' ? 'Rows' : 'Size'} ·{' '}
                {sorting[0].desc ? 'descending' : 'ascending'}
              </span>
              <Button variant="ghost" onClick={() => updateSorting([])}>
                Restore file order
              </Button>
            </div>
          )}
          {props.findingsState && props.findingsState.status !== 'ready' && (
            <Alert role="status" className="events-findings-alert">
              <span>
                {props.findingsState.status === 'loading'
                  ? 'Loading findings...'
                  : props.findingsState.status === 'stale'
                    ? 'Previously loaded findings may be out of date.'
                    : 'Findings unavailable. Event warnings cannot be verified.'}
              </span>
              {props.findingsState.error && (
                <Button variant="outline" onClick={props.onRetryFindings}>
                  Retry findings
                </Button>
              )}
            </Alert>
          )}
          {props.txnFilterRecovery && (
            <Alert
              role={props.txnFilterRecovery === 'error' ? 'alert' : 'status'}
              variant={props.txnFilterRecovery === 'error' ? 'error' : 'default'}
              className="events-findings-alert"
            >
              <span>
                {props.txnFilterRecovery === 'error'
                  ? 'Transaction filters could not be verified for the rebuilt file.'
                  : 'Verifying transaction filters for the rebuilt file...'}
              </span>
              {props.txnFilterRecovery === 'error' && (
                <Button variant="outline" onClick={props.onRetryTxnFilters}>
                  Retry transaction filters
                </Button>
              )}
            </Alert>
          )}
          {err && !props.txnFilterRecovery && (
            <Alert variant="error" className="flex items-center justify-between">
              <span>{err}</span>
              <Button variant="outline" onClick={() => load(0, false, events.length > 0)}>
                Retry
              </Button>
              {props.onMissingResultsHelp && (
                <Button variant="ghost" onClick={props.onMissingResultsHelp}>
                  Help with missing results
                </Button>
              )}
            </Alert>
          )}
          <EventsTable<TxnGroup, EventRow>
            visualRows={props.txnFilterRecovery ? [] : visualRows}
            renderEventRow={renderEventRow}
            renderGroupRow={renderGroupRow}
            colgroup={colgroup}
            thead={thead}
            colCount={colCount}
            emptyState={emptyState}
            loading={loading}
            virtualizerRef={virtualizerRef}
            scrollRef={scrollRef}
            getItemKey={(_index, r) => (r.kind === 'group' ? r.g.rowId : `e${r.e.pos}`)}
          />
        </div>
        <footer className="events-status">
          <span>
            {props.txnFilterRecovery
              ? 'Events paused for transaction filters'
              : err && events.length === 0
                ? 'Events unavailable'
                : err
                  ? `${events.length} loaded ${events.length === 1 ? 'event' : 'events'} (may be out of date)`
                  : loading && events.length === 0
                    ? 'Loading events'
                    : `${eventCount} ${eventCount === 1 ? 'event' : 'events'}${live ? ' (live)' : ''}`}
          </span>
          {!props.txnFilterRecovery && (
            <span>
              {err && events.length === 0 ? (
                'Transaction count unavailable'
              ) : loading ? (
                'Loading transactions'
              ) : (
                <>
                  {txnCount} {nextCursor > 0 || windowed || live || err ? 'loaded ' : ''}
                  {txnCount === 1 ? 'transaction' : 'transactions'}
                </>
              )}
            </span>
          )}
          {!props.txnFilterRecovery && windowed && (
            <Button variant="ghost" onClick={() => load(0, false, false, false)}>
              First page
            </Button>
          )}
          {!props.txnFilterRecovery && !loading && !live && nextCursor > 0 && (
            <Button
              variant="ghost"
              onClick={() => load(nextCursor, true)}
              disabled={appendLoading}
              aria-label={`load more (${events.length} / ${total})`}
            >
              Load more ({events.length} / {total})
            </Button>
          )}
          <div className="events-status-context">
            {hasSelection && <span className="events-status-value">Selected {props.selectedPos}</span>}
            {!props.txnFilterRecovery && !props.inspector && eventDate && (
              <span
                className="events-status-value"
                title={
                  hasSelection
                    ? 'Date of selected event'
                    : lastLoadedOnly
                      ? 'Date of last loaded event'
                      : 'Date of last indexed event'
                }
              >
                {lastLoadedOnly && 'Last loaded · '}
                {eventDate}
              </span>
            )}
            {!props.inspector &&
              props.findingsState?.status !== 'error' &&
              props.findingsState?.status !== 'loading' &&
              !!props.anomalyCount &&
              props.onShowAnomalies && (
                <Button variant="ghost" onClick={props.onShowAnomalies}>
                  <Warning aria-hidden="true" />
                  {props.anomalyCount} {props.anomalyCount === 1 ? 'anomaly' : 'anomalies'}
                </Button>
              )}
          </div>
        </footer>
        {props.inspector}
      </div>
    </div>
  )
}
