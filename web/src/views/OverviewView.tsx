import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../lib/api'
import { fmtBytes, transactionOrdinals } from '../lib/format'
import { clickableRow, useRetryFocus } from '../lib/a11y'
import MetricsCharts from '../components/MetricsCharts'
import { LoadingBlock } from '../components/LoadingBlock'
import { EventSequence, type SequenceSelection } from '../components/EventSequence'
import type { Anomaly, BinlogFile, FileMetrics, FindingsStatus, Txn, TypeCount } from '../lib/types'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent } from '@/components/ui/empty'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { ArrowRight as IconArrowRight, Check as IconCheck, RefreshCw as IconRefresh } from 'lucide-react'
import { Info, TriangleAlert } from 'lucide-react'
import KindBadge from '../components/KindBadge'
import TruncCell from '../components/TruncCell'
import { notifySettings } from '@/lib/settingsNotice'
import { ActionButton, ActionFooter } from '@/components/ActionFooter'
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from '@/components/ui/dialog'

const ROW_TYPES = new Set([
  'WRITE_ROWS_V2',
  'WRITE_ROWS_V1',
  'UPDATE_ROWS_V2',
  'UPDATE_ROWS_V1',
  'DELETE_ROWS_V2',
  'DELETE_ROWS_V1',
])
const SEVERITIES = ['critical', 'high', 'medium', 'low']

// fmtDuration renders a second count compactly, e.g. 5 -> "5s", 3700 -> "1h 1m".
function fmtDuration(sec: number): string {
  if (sec < 60) return `${sec}s`
  if (sec < 3600) return `${Math.floor(sec / 60)}m ${sec % 60}s`
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}m`
}

export interface OverviewViewProps {
  file: BinlogFile
  onOpenType: (type: string) => void
  onOpenEvent: (pos: number) => void
  onOpenChartEvent?: (pos: number, selection: SequenceSelection) => void
  chartRestore?: SequenceSelection
  onOpenTxn: (id: number) => void
  anomalies: Anomaly[]
  findingsState?: FindingsStatus
  onRetryFindings?: () => void
  onShowAnomalies: () => void
  timezone?: 'utc' | 'local'
  indexRevision?: number
}

type ReindexJob = {
  phase: 'requesting' | 'scheduled' | 'failed'
  revision: number
  indexedAt: string
  fileState: BinlogFile['state']
  fileError: BinlogFile['error']
  error?: string
}

// OverviewView is the readable per-file dashboard: file metadata, computed
// metrics (size/throughput/decode + event-time chart + largest events/txns),
// and the full event-type matrix with per-type byte totals. Clicking a row
// type, event, or transaction navigates to the relevant view.
export default function OverviewView({
  file,
  onOpenType,
  onOpenEvent,
  onOpenChartEvent,
  chartRestore,
  onOpenTxn,
  anomalies,
  findingsState = { status: 'ready' },
  onRetryFindings,
  onShowAnomalies,
  timezone = 'utc',
  indexRevision = 0,
}: OverviewViewProps) {
  const [counts, setCounts] = useState<TypeCount[]>([])
  const [metrics, setMetrics] = useState<FileMetrics | null>(null)
  const [transactions, setTransactions] = useState<Txn[]>([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [retryKey, setRetryKey] = useState(0)
  const [reindexJobs, setReindexJobs] = useState<Record<number, ReindexJob>>({})
  const [confirmFile, setConfirmFile] = useState<number>()
  const cancelReindex = useRef<HTMLButtonElement>(null)
  const reindexInvoker = useRef<HTMLButtonElement | null>(null)
  const pendingReindex = useRef(new Set<number>())
  const requestReindex = (button: HTMLButtonElement) => {
    reindexInvoker.current = button
    setConfirmFile(file.id)
  }

  const job = reindexJobs[file.id]
  const completed =
    job &&
    (job.revision !== indexRevision ||
      job.indexedAt !== file.indexed_at ||
      (file.state === 'error' && (job.fileState !== file.state || job.fileError !== file.error)))
  const scheduled = job?.phase === 'scheduled' && !completed
  const reindexing = file.state === 'indexing' || job?.phase === 'requesting' || scheduled
  const reindexErr =
    job?.phase === 'failed'
      ? job.error
      : !reindexing && file.state === 'error' && file.magic_ok
        ? file.error || 'The file could not be re-indexed.'
        : ''
  const retryReindex = useRetryFocus(job?.phase === 'requesting', job?.error)
  const doReindex = async () => {
    if (reindexing || confirmFile !== file.id || pendingReindex.current.has(file.id)) return
    pendingReindex.current.add(file.id)
    setConfirmFile(undefined)
    const updateJob = (phase: ReindexJob['phase'], error?: string) => {
      setReindexJobs((jobs) => ({
        ...jobs,
        [file.id]: {
          phase,
          revision: indexRevision,
          indexedAt: file.indexed_at,
          fileState: file.state,
          fileError: file.error,
          error,
        },
      }))
    }
    updateJob('requesting')
    try {
      await api.reindex(file.id)
      updateJob('scheduled')
      notifySettings('Re-index scheduled')
    } catch (error) {
      updateJob('failed', error instanceof Error ? error.message : String(error))
    } finally {
      pendingReindex.current.delete(file.id)
    }
  }

  useEffect(() => {
    let cancelled = false
    Promise.all([api.typeCounts(file.id), api.metrics(file.id)])
      .then(([c, m]) => {
        if (cancelled) return
        setCounts(c)
        setMetrics(m)
        setErr('')
      })
      .catch((e: unknown) => {
        if (!cancelled) setErr(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [file.id, indexRevision, retryKey])

  const totalEvents = counts.reduce((n, c) => n + c.count, 0)
  const ordinals = useMemo(() => transactionOrdinals(transactions, file.id), [transactions, file.id])
  const transactionLabel = (id: number) => (ordinals.has(id) ? `Txn ${ordinals.get(id)}` : `Transaction ID ${id}`)
  const observedSpan =
    metrics != null &&
    metrics.events > 0 &&
    metrics.first_ts > 0 &&
    metrics.last_ts > metrics.first_ts &&
    metrics.span_sec > 0
  const oneTimestamp =
    metrics != null && metrics.events > 0 && metrics.first_ts > 0 && metrics.first_ts === metrics.last_ts
  const totalRows = counts.reduce((n, c) => n + c.rows_total, 0)
  const bytesByType = new Map((metrics?.by_type ?? []).map((b) => [b.type_name, b.bytes]))
  const decodeWarn = metrics ? metrics.decode.partial + metrics.decode.none + metrics.decode.errors > 0 : false

  const meta: [string, string][] = [
    ['Server', file.server_version || 'Unknown'],
    ['Binlog format', file.format_version ? `v${file.format_version}` : 'Unknown'],
    ['Checksum', file.checksum_algo || 'none'],
    ['Indexed by', file.indexed_by_adapter || 'Unknown'],
    [
      'Fully decoded',
      metrics ? `${metrics.decode.full.toLocaleString()} / ${metrics.events.toLocaleString()}` : 'Unknown',
    ],
  ]
  const dateTime = new Intl.DateTimeFormat('en-GB', {
    dateStyle: 'medium',
    timeStyle: 'medium',
    timeZone: timezone === 'utc' ? 'UTC' : undefined,
  })
  const firstEvent =
    metrics && metrics.events > 0 && metrics.first_ts > 0 ? dateTime.format(metrics.first_ts * 1000) : ''
  const updated = Date.parse(findingsState.updated_at ?? '')
  const mutationsTotal = counts.reduce((n, c) => n + (ROW_TYPES.has(c.type_name) ? c.rows_total : 0), 0)

  const knownFindings =
    findingsState.status === 'partial' || findingsState.status === 'ready' || findingsState.status === 'stale'
  const orderedFindings = (knownFindings ? [...anomalies] : []).sort(
    (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity),
  )
  const eventFindings = new Map(
    (findingsState.status === 'stale' ? [] : [...orderedFindings])
      .reverse()
      .flatMap(({ event_pos, severity }) => (event_pos == null ? [] : [[event_pos, severity] as const])),
  )

  const mutationCounts = counts.filter((c) => ROW_TYPES.has(c.type_name) && c.count > 0)

  return (
    <div className="overview-view p-4 flex flex-col gap-4 w-full overflow-auto">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h1 className="view-heading">Overview</h1>
          <p className="overview-metadata">
            {metrics
              ? [
                  `${metrics.events.toLocaleString()} ${metrics.events === 1 ? 'event' : 'events'}`,
                  `${metrics.txns.count.toLocaleString()} ${metrics.txns.count === 1 ? 'transaction' : 'transactions'}`,
                  fmtBytes(file.size),
                  firstEvent && `${firstEvent} ${timezone === 'utc' ? 'UTC' : 'local time'}`,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : file.path.split('/').pop()}
          </p>
        </div>
        <Button
          data-labeled
          variant="outline"
          onClick={(event) => requestReindex(event.currentTarget)}
          ref={retryReindex}
          aria-busy={reindexing}
          disabled={reindexing}
          aria-describedby={reindexErr ? 'overview-reindex-error' : undefined}
          title="Re-decode and re-index this file (rebuilds the event index, parsed schema, and anomalies)"
        >
          <span data-width-label="Re-index scheduled" className="reindex-label">
            <span>
              <IconRefresh size={16} strokeWidth={1.8} />
              {file.state === 'indexing'
                ? 'Indexing...'
                : job?.phase === 'requesting'
                  ? 'Scheduling...'
                  : scheduled
                    ? 'Re-index scheduled'
                    : reindexErr
                      ? 'Retry re-index'
                      : 'Re-index'}
            </span>
          </span>
        </Button>
      </div>

      {reindexErr && (
        <Alert id="overview-reindex-error" variant="error" role="alert">
          {reindexErr}
        </Alert>
      )}

      <section className="overview-findings" aria-label="File findings">
        <div className="event-sequence-heading">
          <div className="findings-heading">
            <h2 className="section-heading">
              Anomalies{' '}
              {findingsState.status === 'ready' && orderedFindings.length > 0 && <span>{orderedFindings.length}</span>}
            </h2>
            {findingsState.status === 'stale' && (
              <div className="findings-stale" role="status">
                <TriangleAlert size={14} aria-hidden="true" />
                Out of date
                {Number.isFinite(updated) && (
                  <time dateTime={findingsState.updated_at}>
                    Last checked {dateTime.format(updated)} {timezone === 'utc' ? 'UTC' : 'local time'}
                  </time>
                )}
                {findingsState.error && <span>{findingsState.error}</span>}
                {onRetryFindings && (
                  <Button variant="ghost" onClick={onRetryFindings}>
                    Retry
                  </Button>
                )}
              </div>
            )}
          </div>
          {orderedFindings.length > 0 && (
            <div className="overview-findings-actions">
              <span className="overview-metadata data-text">
                {[...new Set(orderedFindings.map((finding) => finding.detector))].join(' · ')}
              </span>
              <Button data-labeled variant="ghost" onClick={onShowAnomalies}>
                View all
              </Button>
            </div>
          )}
        </div>
        {findingsState.status === 'loading' && <p role="status">Checking findings…</p>}
        {findingsState.status === 'ready' && orderedFindings.length === 0 && (
          <Alert role="status">
            <IconCheck size={16} aria-hidden="true" />
            <span>No anomalies detected in this binlog.</span>
          </Alert>
        )}
        {(findingsState.status === 'error' || findingsState.status === 'partial') && (
          <Alert variant={findingsState.status === 'error' ? 'error' : 'warning'} role="status">
            <TriangleAlert aria-hidden="true" />
            <AlertTitle>
              {findingsState.status === 'partial'
                ? anomalies.length
                  ? `Partial results · ${anomalies.length}`
                  : 'Partial results'
                : 'Findings unavailable'}
            </AlertTitle>
            <AlertDescription>
              {findingsState.error || (findingsState.status === 'error' && 'Could not read findings for this file.')}
              {Number.isFinite(updated) && (
                <time dateTime={findingsState.updated_at}>
                  {' '}
                  · {dateTime.format(updated)} {timezone === 'utc' ? 'UTC' : 'local time'}
                </time>
              )}
            </AlertDescription>
            {onRetryFindings && (findingsState.status === 'error' || findingsState.error) && (
              <AlertAction>
                <Button data-labeled variant="outline" onClick={onRetryFindings}>
                  Retry
                </Button>
              </AlertAction>
            )}
          </Alert>
        )}
        {orderedFindings.slice(0, 4).map((anomaly, index) => (
          <div
            key={`${anomaly.detector}:${anomaly.event_pos}:${anomaly.txn_id}:${index}`}
            className="overview-finding"
            data-primary={index === 0 || undefined}
            data-severity={anomaly.severity}
          >
            <span className="overview-severity">
              {anomaly.severity === 'low' ? <Info aria-hidden="true" /> : <TriangleAlert aria-hidden="true" />}
              {anomaly.severity}
            </span>
            <span className="overview-finding-message data-text" title={anomaly.message}>
              {anomaly.message.replace(/^DDL alongside DML: /, '') || anomaly.detector}
            </span>
            {anomaly.event_pos != null && (
              <Button
                data-labeled
                variant={index === 0 ? 'default' : 'link'}
                onClick={() => onOpenEvent(anomaly.event_pos!)}
              >
                {index === 0 ? 'Open event' : 'Event'} {anomaly.event_pos}
                {index === 0 && <IconArrowRight size={16} strokeWidth={1.8} aria-hidden="true" />}
              </Button>
            )}
          </div>
        ))}
      </section>
      <EventSequence
        key={file.id}
        fileId={file.id}
        indexRevision={indexRevision}
        onOpenEvent={onOpenChartEvent ?? onOpenEvent}
        restore={chartRestore}
        onOpenTxn={onOpenTxn}
        onTransactions={setTransactions}
        findings={eventFindings}
      />

      <div className="overview-summary-grid">
        <section>
          <div className="event-sequence-heading">
            <h2 className="section-heading">Row mutations</h2>
            {!loading && !err && (
              <span className="overview-metadata">
                {mutationsTotal.toLocaleString()} {mutationsTotal === 1 ? 'row change' : 'row changes'}
              </span>
            )}
          </div>
          {mutationsTotal > 0 && (
            <div className="overview-mutation-share" aria-hidden="true">
              {mutationCounts
                .filter((item) => item.rows_total > 0)
                .map((item) => (
                  <span
                    key={item.type_name}
                    data-kind={item.type_name.split('_')[0]}
                    style={{ flexGrow: item.rows_total }}
                  />
                ))}
            </div>
          )}
          {err ? (
            <Alert variant="error" role="alert">
              <TriangleAlert aria-hidden="true" />
              <AlertTitle>Row mutations unavailable</AlertTitle>
              <AlertDescription>{err}</AlertDescription>
              <AlertAction>
                <Button data-labeled variant="outline" onClick={() => setRetryKey((k) => k + 1)}>
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          ) : loading ? null : mutationCounts.length === 0 ? (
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
                        <span className="overview-operation" data-kind={c.type_name.split('_')[0]} title={c.type_name}>
                          {c.type_name.startsWith('WRITE')
                            ? 'Insert'
                            : c.type_name.startsWith('UPDATE')
                              ? 'Update'
                              : 'Delete'}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{c.count.toLocaleString()}</TableCell>
                      <TableCell className="text-right tabular-nums">{c.rows_total.toLocaleString()}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {bytes !== undefined ? fmtBytes(bytes) : '-'}
                      </TableCell>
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
        </section>
        <section>
          <h2 className="section-heading">File properties</h2>
          <Table className="table-fixed">
            <TableBody>
              {meta.map(([label, value]) => (
                <TableRow key={label}>
                  <TableHead scope="row">{label}</TableHead>
                  <TableCell className="text-right tabular-nums">{value}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <details>
            <summary>More file information</summary>
            <dl className="overview-file-details">
              <dt>Path</dt>
              <dd>{file.path}</dd>
              <dt>Size</dt>
              <dd>{fmtBytes(file.size)}</dd>
              <dt>State</dt>
              <dd>{file.state}</dd>
            </dl>
          </details>
        </section>
      </div>
      {!loading && !err && metrics && metrics.events === 0 && counts.length === 0 && (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No events indexed for this file.</EmptyTitle>
            <EmptyDescription>The file may still be indexing or contain no parseable events.</EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button
              data-labeled
              variant="outline"
              onClick={(event) => requestReindex(event.currentTarget)}
              disabled={reindexing}
            >
              re-index now
            </Button>
          </EmptyContent>
        </Empty>
      )}

      {metrics && (
        <>
          <h2 className="section-heading">Metrics</h2>
          <div className="flex flex-wrap gap-3">
            <Card className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>event size (avg)</CardDescription>
                <CardTitle className="metric-value">{fmtBytes(metrics.event_size.avg)}</CardTitle>
                <CardDescription>
                  {fmtBytes(metrics.event_size.min)} min · {fmtBytes(metrics.event_size.max)} max ·{' '}
                  {fmtBytes(metrics.event_size.total)} total
                </CardDescription>
              </CardHeader>
            </Card>
            <Card className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>events</CardDescription>
                <CardTitle className="metric-value">{metrics.events.toLocaleString()}</CardTitle>
                <CardDescription>
                  {observedSpan
                    ? `${metrics.events_per_sec.toFixed(1)} events/s · ${fmtBytes(metrics.bytes_per_sec)}/s over recorded span`
                    : 'Rate unavailable'}
                </CardDescription>
              </CardHeader>
            </Card>
            <Card className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>time span</CardDescription>
                {observedSpan ? (
                  <CardTitle className="metric-value">{fmtDuration(metrics.span_sec)}</CardTitle>
                ) : (
                  <CardDescription>{oneTimestamp ? 'One recorded timestamp' : 'No recorded time span'}</CardDescription>
                )}
                <CardDescription>
                  {metrics.txns.count.toLocaleString()} {metrics.txns.count === 1 ? 'transaction' : 'transactions'}
                </CardDescription>
              </CardHeader>
            </Card>
            <Card className="min-w-40 flex-1 basis-40">
              <CardHeader>
                <CardDescription>decode</CardDescription>
                <CardTitle className="metric-value">{metrics.decode.full.toLocaleString()} full</CardTitle>
                {decodeWarn && <Badge variant="warning">Incomplete decoding</Badge>}
                <CardDescription>
                  {metrics.decode.partial} partial · {metrics.decode.none} none · {metrics.decode.errors} err
                </CardDescription>
              </CardHeader>
            </Card>
          </div>

          <div className="section-heading">Event activity</div>
          <MetricsCharts
            series={metrics.series}
            byType={metrics.by_type}
            onOpenType={onOpenType}
            loading={loading}
            error={err || undefined}
            onRetry={() => setRetryKey((k) => k + 1)}
            timezone={timezone}
          />
        </>
      )}

      <h2 className="section-heading">Breakdown</h2>
      <div className="overview-breakdown-grid">
        {metrics && metrics.largest_events.length > 0 && (
          <div className="py-3 flex min-w-0 flex-1 basis-72 flex-col" data-slot="breakdown-panel">
            <h3 className="section-heading mb-2">Largest events by size</h3>
            <div className="min-h-0 flex-1 overflow-auto">
              <Table className="w-full table-fixed">
                <TableHeader className="sticky top-0 z-10">
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead className="w-28">Transaction</TableHead>
                    <TableHead className="w-16 text-right">Size</TableHead>
                    <TableHead className="w-24 text-right" title="Byte position in the binlog file">
                      Position
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.largest_events.map((e) => (
                    <TableRow key={e.pos} {...clickableRow(() => onOpenEvent(e.pos))} className="cursor-pointer">
                      <TableCell title={e.type_name}>
                        <KindBadge typeName={e.type_name} size="sm" />
                      </TableCell>
                      {e.txn_id ? (
                        <TruncCell className="data-text" label={transactionLabel(e.txn_id)} />
                      ) : (
                        <TableCell>Unassigned</TableCell>
                      )}
                      <TableCell className="text-right tabular-nums">{fmtBytes(e.size)}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        <Button
                          variant="link"
                          className="investigation-position"
                          aria-label={`Open event at position ${e.pos}`}
                          onKeyDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpenEvent(e.pos)
                          }}
                        >
                          {e.pos}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        {metrics && metrics.largest_txns.length > 0 && (
          <div className="py-3 flex min-w-0 flex-1 basis-72 flex-col" data-slot="breakdown-panel">
            <h3 className="section-heading mb-2">Largest transactions by event count</h3>
            <div className="min-h-0 flex-1 overflow-auto">
              <Table className="w-full table-fixed">
                <TableHeader className="sticky top-0 z-10">
                  <TableRow>
                    <TableHead>Transaction</TableHead>
                    <TableHead className="w-20 text-right">Events</TableHead>
                    <TableHead className="w-20 text-right">Rows</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {metrics.largest_txns.map((t) => (
                    <TableRow key={t.id} {...clickableRow(() => onOpenTxn(t.id))} className="cursor-pointer">
                      <TableCell className="data-text">
                        <Button
                          variant="link"
                          className="investigation-position"
                          onKeyDown={(event) => event.stopPropagation()}
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpenTxn(t.id)
                          }}
                        >
                          {transactionLabel(t.id)}
                        </Button>
                        {t.gtid && t.gtid !== 'ANONYMOUS' && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <span className="overview-txn-gtid" tabIndex={0} aria-label={t.gtid}>
                                  {t.gtid}
                                </span>
                              }
                            />
                            <TooltipPopup side="top" align="start" className="trunc-cell-tooltip" role="tooltip">
                              {t.gtid}
                            </TooltipPopup>
                          </Tooltip>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{t.events.toLocaleString()}</TableCell>
                      <TableCell className="text-right tabular-nums">{t.rows.toLocaleString()}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          </div>
        )}

        <div className="py-3 flex min-w-0 flex-1 basis-72 flex-col" data-slot="breakdown-panel">
          <h3 className="section-heading mb-2">Event types</h3>
          {err ? (
            <p>Event type breakdown unavailable.</p>
          ) : loading ? (
            <LoadingBlock>Loading event types</LoadingBlock>
          ) : (
            <div className="min-h-0 flex-1 overflow-auto">
              <Table className="w-full table-auto">
                <TableHeader className="sticky top-0 z-10">
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Events</TableHead>
                    <TableHead className="text-right">Rows</TableHead>
                    <TableHead className="text-right">Bytes</TableHead>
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
                        <TableCell title={c.type_name}>
                          <KindBadge typeName={c.type_name} size="sm" />
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{c.count.toLocaleString()}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {isRow && c.rows_total > 0 ? c.rows_total.toLocaleString() : ''}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {bytes === undefined ? '' : fmtBytes(bytes)}
                        </TableCell>
                      </TableRow>
                    )
                  })}
                  <TableRow>
                    <TableCell>total</TableCell>
                    <TableCell className="text-right tabular-nums">{totalEvents.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{totalRows.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {fmtBytes(metrics?.event_size.total ?? 0)}
                    </TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </div>
      <Dialog
        open={confirmFile === file.id}
        onOpenChange={(open) => {
          if (!open) setConfirmFile(undefined)
        }}
      >
        <DialogPopup
          className="settings-confirmation"
          showCloseButton={false}
          initialFocus={cancelReindex}
          finalFocus={() => reindexInvoker.current ?? true}
        >
          <DialogHeader>
            <DialogTitle className="section-heading">Re-index this file?</DialogTitle>
            <DialogDescription>
              Re-index <strong>{file.path.split('/').pop()}</strong>. This rebuilds the event index, transactions,
              schema and findings. The source binlog stays intact.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <ActionFooter>
              <ActionButton
                ref={cancelReindex}
                action="cancel"
                variant="outline"
                onClick={() => setConfirmFile(undefined)}
              >
                Cancel
              </ActionButton>
              <ActionButton action="reindex" onClick={doReindex}>
                Re-index
              </ActionButton>
            </ActionFooter>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  )
}
