import type { EvidenceRef } from '../lib/dashboard'
import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import { ChevronUp, ChevronDown, XIcon, Maximize2 } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Tabs, TabsList, TabsTab, TabsPanel } from '@/components/ui/tabs'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { api, lookupColumnNames } from '../lib/api'
import { DRAWER_MIN_WIDTH, DRAWER_MAX_WIDTH } from '../lib/sidebarPrefs'
import { fmtBytes } from '../lib/format'
import { WrapArrow } from './icons'
import { LoadingBlock } from './LoadingBlock'
import KindBadge from './KindBadge'
import type { Anomaly, DiffResult, EventDetail, EventRow } from '../lib/types'
import HexView from './HexView'
import DiffView, { KV, RowImages, RowNav } from './DiffView'
import { CopyValue } from './CopyValue'
import { formatRawJSON } from './formatRawJSON'
import type { EventViewState } from '../lib/investigation'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'

type Tab = 'details' | 'diff' | 'hex' | 'json'

export interface DrawerProps {
  inspection?: { time: string; counter: string }
  expanded?: boolean
  onToggleExpand?: () => void
  evidence?: EvidenceRef
  initialDetail?: EventDetail
  fileId: number
  event: EventRow
  width?: number | string
  minWidth?: number
  maxWidth?: number
  onResizeStart?: (e: React.PointerEvent) => void
  onWidthChange?: (w: number) => void
  onClose: () => void
  fileName?: string
  transactionOrdinal?: number
  findings?: Anomaly[]
  timezone?: 'utc' | 'local'
  previous?: { label: string; onSelect: () => void }
  next?: { label: string; onSelect: () => void }
  initialInspector?: EventViewState['inspector']
  onInspectorChange?: (value: NonNullable<EventViewState['inspector']>) => void
}

/**
 * Drawer - aside pane with four tabs: Details / Diff / Hex / Raw JSON.
 *
 * Retains Binsight resizing and lazy-loaded forensic views.
 */
export default function Drawer({
  inspection,
  expanded,
  onToggleExpand,
  evidence,
  initialDetail,
  fileId,
  event,
  width,
  minWidth = DRAWER_MIN_WIDTH,
  maxWidth = DRAWER_MAX_WIDTH,
  onResizeStart,
  onWidthChange,
  onClose,
  fileName,
  transactionOrdinal,
  findings = [],
  timezone = 'utc',
  previous,
  next,
  initialInspector,
  onInspectorChange,
}: DrawerProps) {
  const [tab, setTab] = useState<Tab>(initialInspector?.pos === event.pos ? initialInspector.tab : 'details')
  const selectedOffset = useRef(initialInspector?.pos === event.pos ? initialInspector.byte : undefined)
  useEffect(() => {
    selectedOffset.current = initialInspector?.pos === event.pos ? initialInspector.byte : undefined
  }, [event.pos])
  const changeTab = (value: Tab) => {
    setTab(value)
    onInspectorChange?.({ pos: event.pos, tab: value, byte: selectedOffset.current })
  }
  const [columnNames, setColumnNames] = useState<string[]>([])
  const [detailState, setDetail] = useState<{ fileId: number; pos: number; value: EventDetail } | null>(null)
  const [diffState, setDiff] = useState<{ fileId: number; pos: number; value: DiffResult } | null>(null)
  const detail = detailState?.fileId === fileId && detailState.pos === event.pos ? detailState.value : null
  const diff = diffState?.fileId === fileId && diffState.pos === event.pos ? diffState.value : null
  const detailRequest = useRef(0)
  const diffRequest = useRef(0)
  const diffPending = useRef(false)
  const inspectorRef = useRef<HTMLElement>(null)
  const focusTab = useRef(false)
  useEffect(() => {
    if (focusTab.current)
      inspectorRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
    focusTab.current = false
  }, [tab])
  const openTab = (value: Tab) => {
    focusTab.current = true
    changeTab(value)
  }
  useEffect(() => {
    let cancelled = false
    setColumnNames([])
    const rows = detail?.decoded?.rows
    const count = rows?.reduce((max, row) => Math.max(max, row.before?.length ?? 0, row.after?.length ?? 0), 0) ?? 0
    const names = detail?.decoded?.column_names
    if (count && names?.length === count && names.every((name) => typeof name === 'string' && name.length > 0)) {
      setColumnNames(names)
      return () => {
        cancelled = true
      }
    }
    if (count && !evidence)
      lookupColumnNames(fileId, event, count)
        .then((result) => {
          if (!cancelled) setColumnNames(result?.names ?? [])
        })
        .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [fileId, event, detail])
  // Per-tab error state: each tab tracks its own fetch error so the retry
  // button in the banner always targets the active tab's request.
  const [tabErr, setTabErr] = useState<Partial<Record<Tab, string>>>({})

  const setErr = (t: Tab, msg: string) => setTabErr((prev) => ({ ...prev, [t]: msg }))
  const clearErr = (t: Tab) => setTabErr((prev) => ({ ...prev, [t]: '' }))
  const err = tabErr[tab === 'json' ? 'details' : tab] ?? ''

  const fetchDetail = () => {
    const request = ++detailRequest.current
    setDetail(null)
    clearErr('details')
    api
      .detail(fileId, event.pos, ...(evidence ? ([evidence] as const) : ([] as const)))
      .then((d) => {
        if (request === detailRequest.current) setDetail({ fileId, pos: event.pos, value: d })
      })
      .catch((e: unknown) => {
        if (request === detailRequest.current) setErr('details', e instanceof Error ? e.message : String(e))
      })
    return () => {
      if (request === detailRequest.current) detailRequest.current++
    }
  }

  const fetchDiff = () => {
    const request = ++diffRequest.current
    diffPending.current = true
    clearErr('diff')
    api
      .diff(fileId, event.pos, ...(evidence ? ([evidence] as const) : ([] as const)))
      .then((d) => {
        if (request === diffRequest.current) setDiff({ fileId, pos: event.pos, value: d })
      })
      .catch((e: unknown) => {
        if (request === diffRequest.current) setErr('diff', e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (request === diffRequest.current) diffPending.current = false
      })
    return () => {
      if (request === diffRequest.current) {
        diffRequest.current++
        diffPending.current = false
      }
    }
  }

  // Reset panes and re-fetch details whenever the selected event changes.
  // Tab is intentionally NOT reset so navigating keeps the user on Hex/Diff/JSON.
  useEffect(() => {
    diffRequest.current++
    diffPending.current = false
    setDiff(null)
    setTabErr({})
    if (initialDetail && evidence) {
      setDetail({ fileId, pos: event.pos, value: initialDetail })
      return
    }
    const cleanup = fetchDetail()
    return () => {
      cleanup()
      diffRequest.current++
      diffPending.current = false
    }
  }, [fileId, event.pos, initialDetail, evidence]) // eslint-disable-line react-hooks/exhaustive-deps

  // Lazy-fetch the diff pane the first time it is opened.
  useEffect(() => {
    if (
      (tab === 'diff' || (event.type_name === 'QUERY' && detail)) &&
      !diff &&
      !tabErr['diff'] &&
      !diffPending.current
    ) {
      fetchDiff()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, fileId, event.pos, detail, diff, tabErr.diff])

  // The 32-bit log position wraps at each 4 GiB boundary.
  const UINT32 = 4294967296
  const wrapped =
    event.end_pos > event.pos && Math.floor(event.pos / UINT32) !== Math.floor((event.end_pos - 1) / UINT32)
  const boundary = Math.floor((event.end_pos - 1) / UINT32) * UINT32
  const wrappedEndPos = event.end_pos - boundary

  const tabs: Tab[] = ['details', 'diff', 'hex', 'json']
  const tabLabel = (t: Tab) => (t === 'details' ? 'Details' : t === 'diff' ? 'Diff' : t === 'hex' ? 'Hex' : 'Raw JSON')

  const navigation = inspection && (
    <div className="di-navigation">
      <Button
        variant="outline"
        disabled={!previous}
        onClick={previous?.onSelect}
        aria-label={previous ? `Previous event: ${previous.label}` : 'Previous event'}
      >
        <ChevronUp /> Previous
      </Button>
      <Button
        variant="outline"
        disabled={!next}
        onClick={next?.onSelect}
        aria-label={next ? `Next event: ${next.label}` : 'Next event'}
      >
        Next <ChevronDown />
      </Button>
    </div>
  )
  const decoded = detail?.decoded
  const table = [event.db_name ?? decoded?.db, event.table_name ?? decoded?.table].filter(Boolean).join('.')
  const tableID = event.table_id ?? decoded?.table_id

  return (
    <aside
      ref={inspectorRef}
      className="relative flex h-full min-w-0 flex-col bg-background"
      style={{ width: width ?? '100%' }}
      aria-label="Event inspector"
    >
      {/* Resize handle - drag leftward to widen the panel */}
      {onResizeStart && (
        <Tooltip>
          <TooltipTrigger
            render={
              <div
                className="absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize"
                onPointerDown={onResizeStart}
                onKeyDown={(e: React.KeyboardEvent) => {
                  if (!onWidthChange || typeof width !== 'number') return
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                  e.preventDefault()
                  const next = Math.min(maxWidth, Math.max(minWidth, width + (e.key === 'ArrowLeft' ? 20 : -20)))
                  if (next !== width) onWidthChange(next)
                }}
                role="separator"
                aria-orientation="vertical"
                aria-label="Resize details panel"
                aria-valuenow={typeof width === 'number' ? width : undefined}
                aria-valuemin={minWidth}
                aria-valuemax={maxWidth}
                tabIndex={0}
              />
            }
          />
          <TooltipPopup>Drag or use Arrow keys to resize</TooltipPopup>
        </Tooltip>
      )}

      {inspection ? (
        <header>
          <div className="di-head">
            <h2 aria-live="polite">Event {evidence?.offset}</h2>
            {expanded ? (
              navigation
            ) : (
              <>
                <code className="truncate">{event.type_name}</code>
                <Button variant="ghost" size="icon" className="ml-auto" onClick={onClose} aria-label="Close drawer">
                  <XIcon />
                </Button>
              </>
            )}
          </div>
          {!expanded && (
            <div className="di-context">
              <span className="truncate">{fileName}</span>
              <span>
                {fmtBytes(event.size)}
                {inspection.time && ' · ' + inspection.time}
              </span>
            </div>
          )}
        </header>
      ) : (
        <div className="shrink-0 border-b p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 flex-1">
              <div className="inspector-title">
                <span>Event {event.pos}</span>
                <KindBadge typeName={event.type_name} size="sm" />
                {wrapped && (
                  <span className="ml-2 text-warning-foreground">
                    <WrapArrow size={13} /> 4 GiB wrap
                  </span>
                )}
              </div>
              <div className="mt-1 data-text">
                {event.pos} &rarr; {event.end_pos} &middot;{' '}
                <span className="whitespace-nowrap">{fmtBytes(event.size)}</span>
                {event.ts > 0 && (
                  <span className="whitespace-nowrap">
                    {' '}
                    &middot;{' '}
                    {timezone === 'local'
                      ? new Date(event.ts * 1000).toLocaleTimeString(undefined, { hour12: false })
                      : new Date(event.ts * 1000).toISOString().slice(11, 19)}{' '}
                    {timezone === 'local' ? 'Local' : 'UTC'}
                  </span>
                )}
                {transactionOrdinal != null && <> &middot; Txn {transactionOrdinal}</>}
              </div>
              {fileName && (
                <div className="data-text inspector-file" translate="no">
                  {fileName}
                </div>
              )}
            </div>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={previous ? `Previous event: ${previous.label}` : 'Previous event'}
                    disabled={!previous}
                    onClick={previous?.onSelect}
                  >
                    <ChevronUp strokeWidth={1.8} />
                  </Button>
                }
              />
              <TooltipPopup>Previous event</TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={next ? `Next event: ${next.label}` : 'Next event'}
                    disabled={!next}
                    onClick={next?.onSelect}
                  >
                    <ChevronDown strokeWidth={1.8} />
                  </Button>
                }
              />
              <TooltipPopup>Next event</TooltipPopup>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button variant="ghost" size="icon" aria-label="Close drawer" onClick={onClose}>
                    <XIcon strokeWidth={1.8} />
                  </Button>
                }
              />
              <TooltipPopup>Close inspector</TooltipPopup>
            </Tooltip>
          </div>
        </div>
      )}
      {err && (
        <Alert variant="error" className="flex items-center justify-between">
          <span>{err}</span>
          <Button
            data-labeled
            variant="outline"
            onClick={() => {
              inspectorRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
              if (tab === 'diff') fetchDiff()
              else fetchDetail()
            }}
          >
            Retry
          </Button>
        </Alert>
      )}
      {/* Tab strip + panels */}
      <Tabs value={tab} onValueChange={(v) => v && changeTab(v as Tab)} className="flex min-h-0 flex-1 flex-col">
        <TabsList
          variant="underline"
          activateOnFocus={false}
          className="workspace-underlined-tabs shrink-0"
          aria-label="Event inspector"
        >
          {tabs.map((t) => (
            <TabsTab key={t} value={t}>
              {tabLabel(t)}
              {t === 'diff' && (diff?.disagreement_count ?? 0) > 0 && (
                <span className="inspector-diff-marker" aria-label="Differences found" />
              )}
            </TabsTab>
          ))}
        </TabsList>

        <TabsPanel value="details" className="min-h-0 flex-1 overflow-auto p-4">
          {wrapped && (
            <div className="m-4 space-y-2">
              <div className="text-warning-foreground">
                <WrapArrow /> uint32 end_log_pos overflow - this event crosses 4 GiB
              </div>
              <p>
                This event&apos;s byte range spans the {fmtBytes(boundary)} ({boundary.toLocaleString()}) mark. The
                binlog event header stores <code>end_log_pos</code> as a <strong>uint32</strong>, which wraps at 4 GiB,
                so on disk the server records this event&apos;s end position as the small value below - not its real
                offset.
              </p>
              <KV
                pairs={[
                  ['True end offset (shown here)', event.end_pos.toLocaleString()],
                  ['On-disk end_log_pos (server, uint32)', wrappedEndPos.toLocaleString()],
                  ['4 GiB boundary crossed', boundary.toLocaleString()],
                ]}
              />
              <p>
                The viewer reconstructs the true offset with a running byte accumulator, so positions stay monotonic.
                Using the raw wrapped value (as MySQL&apos;s own <code>mysqlbinlog</code> does) would make every event
                after this one collide with early-file positions and the file would re-index endlessly. Only files &gt;
                4 GiB hit this - and only a single transaction &gt; 4 GiB can produce such a file (rotation defers until
                COMMIT).
              </p>
            </div>
          )}

          {findings.map((finding) => (
            <div className="inspector-finding" data-severity={finding.severity} key={finding.id}>
              <strong>{finding.severity} severity</strong>
              <div>{finding.message || finding.detector}</div>
            </div>
          ))}
          {inspection && (
            <>
              <div className="di-fields">
                {expanded && (
                  <div>
                    Event type<code>{event.type_name}</code>
                  </div>
                )}
                <div>
                  Position
                  <code>
                    {evidence?.offset} →{' '}
                    {evidence ? String(BigInt(evidence.offset) + BigInt(event.size)) : event.end_pos}
                  </code>
                </div>
                {event.txn_id != null && (
                  <div>
                    Transaction<code>{event.txn_id}</code>
                  </div>
                )}
                {table && (
                  <div>
                    Table<code>{table}</code>
                  </div>
                )}
                {tableID != null && (
                  <div>
                    Table ID<code>{String(tableID)}</code>
                  </div>
                )}
              </div>
              {event.type_name === 'TABLE_MAP' && !!decoded?.column_types?.length && (
                <>
                  <h3>Columns · {decoded.column_types.length}</h3>
                  {decoded.column_types.map((type, i) => (
                    <div className="di-column" key={i}>
                      <span>{decoded.column_names?.[i] || '@' + (i + 1)}</span>
                      <code>{type}</code>
                    </div>
                  ))}
                </>
              )}
            </>
          )}
          {!tabErr.details && !(inspection && event.type_name === 'TABLE_MAP') && (
            <DetailsTab detail={detail} columnNames={columnNames} onViewHex={() => openTab('hex')} />
          )}
          {diff && diff.disagreement_count > 0 && (
            <Button data-labeled variant="outline" onClick={() => openTab('diff')}>
              {diff.disagreement_count} difference{diff.disagreement_count === 1 ? '' : 's'} · View diff
            </Button>
          )}
          {!inspection && (
            <div className="inspector-metadata">
              <KV
                pairs={[
                  ...(transactionOrdinal != null
                    ? [['Transaction', `Txn ${transactionOrdinal}`] as [string, string]]
                    : []),
                  ...(event.txn_id != null
                    ? [['Indexed transaction ID', String(event.txn_id)] as [string, string]]
                    : []),
                  ['Database', event.db_name ?? detail?.decoded?.db ?? ''],
                  ['Server ID', String(event.server_id)],
                  ['Position', String(event.pos)],
                  ['End position', String(event.end_pos)],
                ]}
              />
            </div>
          )}
        </TabsPanel>

        <TabsPanel value="diff" className="min-h-0 flex-1 overflow-auto p-4">
          {!tabErr.diff && <DiffView diff={diff} />}
        </TabsPanel>

        <TabsPanel value="hex" className="min-h-0 flex-1 overflow-hidden p-4">
          <HexView
            evidence={evidence}
            fileId={fileId}
            pos={event.pos}
            initialOffset={
              initialInspector?.pos === event.pos &&
              initialInspector.byte !== undefined &&
              initialInspector.byte >= event.pos &&
              initialInspector.byte < event.pos + event.size
                ? initialInspector.byte
                : undefined
            }
            onOffsetChange={(byte) => {
              selectedOffset.current = byte
              onInspectorChange?.({ pos: event.pos, tab: 'hex', byte })
            }}
            sql={event.type_name === 'QUERY' ? detail?.decoded?.sql : undefined}
          />
        </TabsPanel>

        <TabsPanel value="json" className="min-h-0 flex-1 overflow-auto p-4">
          {detail ? (
            <>
              <div className="inspector-evidence-heading">
                <h2 className="section-heading">Raw JSON</h2>
                <CopyValue value={detail.rawJSON ?? JSON.stringify(detail, null, 2)} label="raw JSON" />
              </div>
              <pre className="inspector-evidence-block whitespace-pre-wrap break-all" translate="no">
                {detail.rawJSON ? formatRawJSON(detail.rawJSON) : JSON.stringify(detail, null, 2)}
              </pre>
            </>
          ) : !tabErr.details ? (
            <LoadingBlock>Loading raw JSON</LoadingBlock>
          ) : null}
        </TabsPanel>
      </Tabs>
      {inspection && !expanded && (
        <footer>
          {navigation}
          <span>{inspection.counter}</span>
          <Button aria-label="Expand inspector" className="ml-auto" onClick={onToggleExpand}>
            <Maximize2 /> Expand
          </Button>
        </footer>
      )}
    </aside>
  )
}

// ── DetailsTab ────────────────────────────────────────────────────────────

/**
 * DetailsTab renders the event's decoded payload appropriately for its type:
 * row images for DML, the table-id↔name mapping for TABLE_MAP, the GTID/XID/SQL
 * for transaction-control and DDL events.
 */
function DetailsTab({
  detail,
  columnNames,
  onViewHex,
}: {
  detail: EventDetail | null
  columnNames: string[]
  onViewHex: () => void
}) {
  if (!detail) return <LoadingBlock>Loading event details</LoadingBlock>
  const d = detail.decoded
  const type = detail.header.type_name

  if (d && d.rows && d.rows.length > 0) {
    return (
      <>
        {d.db && d.table && (
          <h2 className="section-heading">
            {d.db}.{d.table}
          </h2>
        )}
        <RowImages rows={d.rows} colTypes={d.column_types ?? []} colNames={columnNames} />
      </>
    )
  }

  switch (type) {
    case 'TABLE_MAP':
      return <TableMapPanel detail={detail} />
    case 'GTID':
    case 'ANONYMOUS_GTID':
      return <KV pairs={[['GTID', d?.gtid ?? 'ANONYMOUS']]} note="transaction boundary marker" />
    case 'XID':
      return <KV pairs={[['Xid', String(d?.xid ?? '')]]} note="commit marker - closes the transaction" />
    case 'QUERY':
      return d?.sql ? (
        <>
          <div className="inspector-evidence-heading">
            <h2 className="section-heading">SQL</h2>
            <CopyValue value={d.sql} label="SQL" />
          </div>
          <pre className="inspector-evidence-block whitespace-pre-wrap break-all" translate="no">
            {d.sql}
          </pre>
        </>
      ) : (
        <div>
          No decoded query.{' '}
          <Button data-labeled variant="outline" onClick={onViewHex}>
            View Hex
          </Button>
        </div>
      )
    case 'FORMAT_DESCRIPTION':
    case 'ROTATE':
    case 'PREVIOUS_GTIDS':
    case 'ROWS_QUERY':
    case 'STOP':
      return d?.sql ? (
        <pre className="whitespace-pre-wrap break-all" translate="no">
          {d.sql}
        </pre>
      ) : (
        <div>
          No decoded payload.{' '}
          <Button data-labeled variant="outline" onClick={onViewHex}>
            View Hex
          </Button>
        </div>
      )
    default:
      return (
        <div>
          No decoded payload for {type}.{' '}
          <Button data-labeled variant="outline" onClick={onViewHex}>
            View Hex
          </Button>
        </div>
      )
  }
}

// ── TableMapPanel ─────────────────────────────────────────────────────────

/**
 * TableMapPanel shows the table_id → db.table mapping plus the numbered
 * column type list declared by this TABLE_MAP event.
 */
function TableMapPanel({ detail }: { detail: EventDetail }) {
  const d = detail.decoded
  const cols = d?.column_types ?? []
  const names = d?.column_names ?? []
  return (
    <>
      <RowNav>table identity mapping (no row data on this event)</RowNav>
      <KV
        pairs={[
          ['table_id', String(d?.table_id ?? '')],
          ['database', d?.db ?? ''],
          ['table', d?.table ?? ''],
          ['columns', String(cols.length)],
        ]}
      />
      {cols.length > 0 && (
        <Table className="my-4">
          <TableCaption>column types</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{names.length > 0 ? 'column' : 'col'}</TableHead>
              <TableHead>type</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {cols.map((c, i) => (
              <TableRow key={i}>
                <TableCell>{names[i] || `@${i + 1}`}</TableCell>
                <TableCell>{c}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}
