import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { fmtBytes, fmtDuration, fmtInt } from '../lib/format'
import { useIndexEvents } from '../lib/sse'
import { clickable, clickableRow } from '../lib/a11y'
import type { Anomaly, BinlogFile, FileMetrics, TypeCount } from '../lib/types'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Skeleton } from '@/components/ui/skeleton'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent } from '@/components/ui/empty'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { IconArrowRight, IconCheck, IconRefresh } from '@tabler/icons-react'
import KindBadge from '../components/KindBadge'

const MetricsCharts = lazy(() => import('../components/MetricsCharts'))

function ChartLoading() {
  return (
    <div className="flex w-full flex-col gap-4 p-4" aria-busy="true" aria-label="Loading charts">
      <div className="flex flex-wrap gap-4">
        {['events over time', 'bytes per time bucket', 'bytes by type'].map((title) => (
          <div key={title} className="min-w-0 flex-1 basis-64"><div className="mb-2">{title}</div><Skeleton className="h-[300px] w-full" aria-label="loading chart" /></div>
        ))}
      </div>
      <div className="min-w-0 w-full"><div className="mb-2">Event types over time</div><Skeleton className="h-[300px] w-full" aria-label="loading chart" /></div>
    </div>
  )
}

const ROW_TYPES = new Set([
  'WRITE_ROWS_V2',
  'WRITE_ROWS_V1',
  'UPDATE_ROWS_V2',
  'UPDATE_ROWS_V1',
  'DELETE_ROWS_V2',
  'DELETE_ROWS_V1',
])

export interface OverviewViewProps {
  file: BinlogFile
  onOpenType: (type: string) => void
  onOpenEvent: (pos: number) => void
  onOpenTxn: (id: number) => void
  anomalies: Anomaly[]
  anomaliesLoading?: boolean
  anomaliesError?: string
  onRetryAnomalies?: () => void
  onShowAnomalies: () => void
}

// OverviewView is the readable per-file dashboard: file metadata, computed
// metrics (size/throughput/decode + event-time chart + largest events/txns),
// and the full event-type matrix with per-type byte totals. Clicking a row
// type, event, or transaction navigates to the relevant view.
export default function OverviewView({
  file,
  onOpenType,
  onOpenEvent,
  onOpenTxn,
  anomalies,
  anomaliesLoading = false,
  anomaliesError = '',
  onRetryAnomalies,
  onShowAnomalies,
}: OverviewViewProps) {
  const [data, setData] = useState<{ fileId: number; counts: TypeCount[] | null; metrics: FileMetrics | null } | null>(null)
  const countsData = data?.fileId === file.id ? data.counts : null
  const counts = countsData ?? []
  const metrics = data?.fileId === file.id ? data.metrics : null
  const [countStatus, setCountStatus] = useState<{ id: number; loading: boolean; error: string } | null>(null)
  const [metricStatus, setMetricStatus] = useState<{ id: number; loading: boolean; error: string } | null>(null)
  const [countRetry, setCountRetry] = useState(0)
  const [metricRetry, setMetricRetry] = useState(0)
  const countHeading = useRef<HTMLSpanElement>(null)
  const metricHeading = useRef<HTMLDivElement>(null)
  const countRetryFocus = useRef(false)
  const metricRetryFocus = useRef(false)
  useEffect(() => { countRetryFocus.current = false; metricRetryFocus.current = false }, [file.id])
  const countLoading = countStatus?.id !== file.id || countStatus.loading
  const metricLoading = metricStatus?.id !== file.id || metricStatus.loading
  const countError = countStatus?.id === file.id ? countStatus.error : ''
  const metricError = metricStatus?.id === file.id ? metricStatus.error : ''
  useEffect(() => {
    if (countRetryFocus.current && !countLoading && !countError) {
      countRetryFocus.current = false
      countHeading.current?.focus()
    }
  }, [countLoading, countError])
  useEffect(() => {
    if (metricRetryFocus.current && !metricLoading && !metricError) {
      metricRetryFocus.current = false
      metricHeading.current?.focus()
    }
  }, [metricLoading, metricError])
  const [retryKey, setRetryKey] = useState(0)
  const onOpenTypeRef = useRef(onOpenType)
  onOpenTypeRef.current = onOpenType
  const openType = useCallback((type: string) => onOpenTypeRef.current(type), [])
  const retry = useCallback(() => setRetryKey((key) => key + 1), [])
  useIndexEvents(file.id, (event) => {
    if (event.type === 'index_done' || event.type === 'reconcile') retry()
  })
  const [reindexErrors, setReindexErrors] = useState<Record<number, string>>({})
  const reindexErr = reindexErrors[file.id]
  const pendingReindex = useRef(new Set<number>())
  const [pendingIds, setPendingIds] = useState<Set<number>>(new Set())

  // Re-decode + re-index this file: rebuilds the event index, parsed schema, and
  // anomalies. The file transitions to "indexing" (reflected via SSE in file.state)
  // and back to "ready"; the metrics effect re-runs on that state change.
  const reindexing = file.state === 'indexing' || pendingIds.has(file.id)
  const doReindex = () => {
    if (pendingReindex.current.has(file.id)) return
    const id = file.id
    pendingReindex.current.add(id)
    setPendingIds(new Set(pendingReindex.current))
    setReindexErrors((errors) => ({ ...errors, [id]: '' }))
    api.reindex(id).catch((e: unknown) => setReindexErrors((errors) => ({ ...errors, [id]: e instanceof Error ? e.message : String(e) }))).finally(() => {
      pendingReindex.current.delete(id)
      setPendingIds(new Set(pendingReindex.current))
    })
  }

  useEffect(() => {
    let cancelled = false
    setCountStatus((s) => ({ id: file.id, loading: true, error: s?.id === file.id ? s.error : '' }))
    api.typeCounts(file.id).then((counts) => {
      if (!cancelled) setData((previous) => previous?.fileId === file.id && JSON.stringify(previous.counts) === JSON.stringify(counts) ? previous : { fileId: file.id, counts, metrics: previous?.fileId === file.id ? previous.metrics : null })
      if (!cancelled) setCountStatus({ id: file.id, loading: false, error: '' })
    }).catch((e: unknown) => { if (!cancelled) setCountStatus({ id: file.id, loading: false, error: e instanceof Error ? e.message : String(e) }) })
    return () => { cancelled = true }
  }, [file.id, file.state, retryKey, countRetry])

  useEffect(() => {
    let cancelled = false
    setMetricStatus((s) => ({ id: file.id, loading: true, error: s?.id === file.id ? s.error : '' }))
    api.metrics(file.id).then((metrics) => {
      if (!cancelled) setData((previous) => previous?.fileId === file.id && JSON.stringify(previous.metrics) === JSON.stringify(metrics) ? previous : { fileId: file.id, counts: previous?.fileId === file.id ? previous.counts : null, metrics })
      if (!cancelled) setMetricStatus({ id: file.id, loading: false, error: '' })
    }).catch((e: unknown) => { if (!cancelled) setMetricStatus({ id: file.id, loading: false, error: e instanceof Error ? e.message : String(e) }) })
    return () => { cancelled = true }
  }, [file.id, file.state, retryKey, metricRetry])

  const totalEvents = counts.reduce((n, c) => n + c.count, 0)
  const totalRows = counts.reduce((n, c) => n + c.rows_total, 0)
  const bytesByType = new Map((metrics?.by_type ?? []).map((b) => [b.type_name, b.bytes]))
  const decodeWarn = metrics ? metrics.decode.partial + metrics.decode.none + metrics.decode.errors > 0 : false

  const meta: [string, string][] = [
    ['Path', file.path],
    ['Size', fmtBytes(file.size)],
    ['Server version', file.server_version || '-'],
    ['Format', file.format_version ? `v${file.format_version}` : '-'],
    ['Checksum', file.checksum_algo || 'none'],
    ['Indexed by', file.indexed_by_adapter || '-'],
    ['State', file.state],
  ]

  const total = anomalies.length
  const byDetector = Object.entries(
    anomalies.reduce<Record<string, number>>((m, a) => {
      m[a.detector] = (m[a.detector] ?? 0) + 1
      return m
    }, {}),
  ).sort((a, b) => b[1] - a[1])

  const mutationCounts = counts.filter((c) => ROW_TYPES.has(c.type_name) && c.count > 0)
  const mutationRows = mutationCounts.reduce((n, c) => n + c.rows_total, 0)

  return (
    <div className="overview-view p-4 flex flex-col gap-6 w-full overflow-auto">
      <div className="flex items-start justify-between gap-2">
        <h1 className="view-heading wrap-anywhere" translate="no">{file.path.split('/').pop() || file.path}</h1>
        <Button
          variant="outline"
          onClick={doReindex}
          disabled={reindexing}
          aria-busy={reindexing}
          title="Re-decode and re-index this file (rebuilds the event index, parsed schema, and anomalies)"
        >
          <IconRefresh size={14} />
          Re-index
          {reindexing && <span className="sr-only"> in progress</span>}
        </Button>
      </div>

      {reindexErr && (
        <Alert variant="error" role="alert">
          <AlertDescription>{reindexErr}</AlertDescription>
          <AlertAction><Button variant="outline" onClick={doReindex} disabled={reindexing}>Retry re-index</Button></AlertAction>
        </Alert>
      )}

      {/* Balanced 2-column top grid: File Specifications + Health & Row Mutations */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {/* Left column: File Specifications */}
        <div className="p-4 flex h-full flex-col">
          <div className="section-heading mb-2">File specifications</div>
          <Table className="overview-file-specs table-fixed">
            <TableBody>
              {meta.map(([k, v]) => (
                <TableRow key={k}>
                  <TableCell className="w-[110px]">{k}</TableCell>
                  <TableCell className="whitespace-normal break-all" translate={k === 'Path' ? 'no' : undefined}>{v}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>

        {/* Right column: Health & Row Mutations */}
        <div className="p-4 flex h-full flex-col">
          <div className="flex items-center justify-between mb-2">
            <div className="section-heading">Health and data mutations</div>
            {total > 0 && (
              <Button variant="ghost" onClick={onShowAnomalies}>
                View all
                <IconArrowRight size={12} className="ml-1" />
              </Button>
            )}
          </div>

          {/* Anomaly summary badge strip */}
          {anomaliesError && <Alert variant="error"><AlertDescription>Could not load anomalies: {anomaliesError}</AlertDescription><AlertAction><Button variant="outline" onClick={onRetryAnomalies} disabled={anomaliesLoading}>Retry anomalies</Button></AlertAction></Alert>}
        {anomaliesLoading && <div role="status">Loading anomalies…</div>}
          {(!anomaliesLoading && !anomaliesError || total > 0) && <Alert
            variant={total > 0 ? 'warning' : 'default'}
            className="mb-2"
            {...(total > 0 ? clickable(onShowAnomalies) : {})}
          >
            {total === 0 ? (
              <div className="flex items-center gap-1.5">
                <IconCheck size={16} />
                <span>No anomalies detected in this binlog</span>
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span>Anomalies: {total}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {byDetector.map(([det, n]) => (
                    <Badge key={det} variant="secondary" size="sm">
                      {det} <strong className="ml-1">{n}</strong>
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </Alert>}
          {anomalies.filter((a) => a.event_pos != null || a.txn_id != null).slice(0, 1).map((a) => (
            <Button key={a.id} variant="link" className="justify-start" onClick={() => a.event_pos != null ? onOpenEvent(a.event_pos) : onOpenTxn(a.txn_id!)}>
              <span translate="no">{a.detector}</span>: {a.event_pos != null ? `event @ ${a.event_pos}` : `transaction #${a.txn_id}`}
            </Button>
          ))}

          {/* Row mutations breakdown table (relocated from sidebar) */}
          <div className="flex flex-col gap-1 flex-1">
            <div className="flex items-center justify-between mt-1">
              <span ref={countHeading} tabIndex={-1} className="section-heading">Row mutations</span>
              {countsData && <span>
                {mutationCounts.length > 0
                  ? `${fmtInt(mutationRows)} ${mutationRows === 1 ? 'row' : 'rows'} affected`
                  : '0 rows'}
              </span>}
            </div>

            {countError && <Alert variant="error"><AlertDescription>Could not load event counts: {countError}</AlertDescription><AlertAction><Button variant="outline" onClick={() => { if (!countLoading) { countRetryFocus.current = true; setCountRetry((n) => n + 1) } }} aria-disabled={countLoading}>Retry event counts</Button></AlertAction></Alert>}
        {countLoading && <div role="status">Loading event counts…</div>}
            {!countsData ? null : mutationCounts.length === 0 ? (
              <p className="py-2">No row mutation events (inserts/updates/deletes) found in this binlog.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Events</TableHead>
                    <TableHead className="text-right">Rows</TableHead>
                    <TableHead className="text-right">Bytes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {mutationCounts.map((c) => {
                    const bytes = bytesByType.get(c.type_name)
                    return (
                      <TableRow
                        key={c.type_name}
                        {...clickableRow(() => onOpenType(c.type_name))}
                        className="cursor-pointer"
                      >
                        <TableCell>
                          <KindBadge typeName={c.type_name} size="sm" />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{fmtInt(c.count)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {fmtInt(c.rows_total)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{fmtBytes(bytes)}</TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            )}

            {decodeWarn && (
              <Alert variant="warning" className="mt-2">
                Decoded stream contains partial frames or errors.
              </Alert>
            )}
          </div>
        </div>
      </div>

      {metricError && (
        <Alert variant="error" role="alert">
          <AlertDescription>Could not load metrics: {metricError}</AlertDescription>
          <AlertAction><Button variant="outline" onClick={() => { if (!metricLoading) { metricRetryFocus.current = true; setMetricRetry((n) => n + 1) } }} aria-disabled={metricLoading}>Retry metrics</Button></AlertAction>
        </Alert>
      )}

      {!metricLoading && !countLoading && !metricError && !countError && countsData && metrics && metrics.events === 0 && counts.length === 0 && (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No events indexed for this file.</EmptyTitle>
            <EmptyDescription>The file may still be indexing or contain no parseable events.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button variant="outline" onClick={doReindex}>
              re-index now
            </Button>
          </EmptyContent>
        </Empty>
      )}

      {metricLoading && !metrics && (
        <>
          <div ref={metricHeading} tabIndex={-1} className="section-heading">Metrics</div>
          <div role="status" aria-busy="true" aria-label="Loading metrics" className="flex flex-wrap gap-3"><span className="sr-only">Loading metrics...</span>{[0, 1, 2, 3].map((n) => <Skeleton key={n} className="h-32 min-w-40 flex-1 basis-40" />)}</div>
          <div className="section-heading">Event activity</div>
          <ChartLoading />
        </>
      )}
      {metrics && (
        <>
          <div ref={metricHeading} tabIndex={-1} className="section-heading">Metrics</div>
          <div className="overview-metrics flex flex-wrap gap-3">
            <Card data-density="compact" className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>Event size (avg)</CardDescription>
                <CardTitle className="metric-value">{fmtBytes(metrics.event_size.avg)}</CardTitle>
                <CardDescription>
                  {fmtBytes(metrics.event_size.min)} min · {fmtBytes(metrics.event_size.max)} max ·{' '}
                  {fmtBytes(metrics.event_size.total)} total
                </CardDescription>
              </CardHeader>
            </Card>
            <Card data-density="compact" className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>Events</CardDescription>
                <CardTitle className="metric-value">{fmtInt(metrics.events)}</CardTitle>
                <CardDescription>
                  {metrics.events_per_sec.toFixed(1)}/s · {fmtBytes(metrics.bytes_per_sec)}/s
                </CardDescription>
              </CardHeader>
            </Card>
            <Card data-density="compact" className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>Time span</CardDescription>
                <CardTitle className="metric-value">{fmtDuration(metrics.span_sec)}</CardTitle>
                <CardDescription>{fmtInt(metrics.txns.count)} {metrics.txns.count === 1 ? 'transaction' : 'transactions'}</CardDescription>
              </CardHeader>
            </Card>
            <Card data-density="compact" className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>Decode</CardDescription>
                <CardTitle className="metric-value">{fmtInt(metrics.decode.full)} full</CardTitle>
                {decodeWarn && <Badge variant="warning">Incomplete decoding</Badge>}
                <CardDescription>
                  {metrics.decode.partial} partial · {metrics.decode.none} none · {metrics.decode.errors} err
                </CardDescription>
              </CardHeader>
            </Card>
          </div>

          <div className="section-heading">Event activity</div>
          <Suspense fallback={<ChartLoading />}><MetricsCharts
            series={metrics.series}
            byType={metrics.by_type}
            onOpenType={openType}
          /></Suspense>
        </>
      )}

      <div className="section-heading">Breakdown</div>
      <div className="flex flex-wrap items-stretch gap-4">
        {metrics && metrics.largest_events.length > 0 && (
          <div className="p-4 flex min-w-0 flex-1 basis-72 flex-col" data-slot="breakdown-panel">
            <div className="section-heading mb-2">Largest events by size</div>
            <div className="min-h-0 flex-1 overflow-auto">
              <Table className="w-full table-fixed">
                <TableHeader className="sticky top-0 z-10">
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead className="w-14 text-right">Txn</TableHead>
                    <TableHead className="w-20 text-right">Size</TableHead>
                    <TableHead className="w-20 text-right" title="byte offset of the event in the binlog file">
                      offset
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.largest_events.map((e) => (
                    <TableRow key={e.pos} {...clickableRow(() => onOpenEvent(e.pos))} className="cursor-pointer">
                      <TableCell>
                        <KindBadge typeName={e.type_name} size="sm" />
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{e.txn_id ? `#${e.txn_id}` : '-'}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtBytes(e.size)}</TableCell>
                      <TableCell className="text-right tabular-nums">{e.pos}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {metrics && metrics.largest_txns.length > 0 && (
          <div className="p-4 flex min-w-0 flex-1 basis-72 flex-col" data-slot="breakdown-panel">
            <div className="section-heading mb-2">Largest transactions by event count</div>
            <div className="min-h-0 flex-1 overflow-auto">
              <Table className="w-full table-fixed">
                <TableHeader className="sticky top-0 z-10">
                  <TableRow>
                    <TableHead>Txn</TableHead>
                    <TableHead className="w-20 text-right">Events</TableHead>
                    <TableHead className="w-20 text-right">Rows</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.largest_txns.map((t) => (
                    <TableRow key={t.id} {...clickableRow(() => onOpenTxn(t.id))} className="cursor-pointer">
                      <TableCell className="whitespace-normal break-all" translate="no">
                        {t.gtid && t.gtid !== 'ANONYMOUS' ? (
                          <Tooltip>
                            <TooltipTrigger render={<span>{t.gtid}</span>} />
                            <TooltipPopup side="top" align="center">
                              {t.gtid}
                            </TooltipPopup>
                          </Tooltip>
                        ) : (
                          `#${t.id}`
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{fmtInt(t.events)}</TableCell>
                      <TableCell className="text-right tabular-nums">{fmtInt(t.rows)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        <div className="p-4 flex min-w-0 flex-1 basis-72 flex-col" data-slot="breakdown-panel">
          <div className="section-heading mb-2">Event types</div>
          {countLoading && !countsData ? (
            <div className="p-2">Loading…</div>
          ) : !countsData ? null : (
            <div className="min-h-0 flex-1 overflow-auto">
              <Table className="w-full table-fixed">
                <TableHeader className="sticky top-0 z-10">
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead className="w-20 text-right">Events</TableHead>
                    <TableHead className="w-20 text-right">Rows</TableHead>
                    <TableHead className="w-20 text-right">Bytes</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {counts.map((c) => {
                    const isRow = ROW_TYPES.has(c.type_name)
                    const bytes = bytesByType.get(c.type_name)
                    return (
                      <TableRow
                        key={c.type_name}
                        {...clickableRow(() => onOpenType(c.type_name))}
                        className="cursor-pointer"
                      >
                        <TableCell>
                          <KindBadge typeName={c.type_name} size="sm" />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{fmtInt(c.count)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {isRow ? fmtInt(c.rows_total) : ''}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{fmtBytes(bytes)}</TableCell>
                      </TableRow>
                    )
                  })}
                  <TableRow>
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtInt(totalEvents)}</TableCell>
                    <TableCell className="text-right tabular-nums">{fmtInt(totalRows)}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtBytes(metrics?.event_size.total)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
