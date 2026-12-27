import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useFindings } from '../lib/useFindings'
import type { Anomaly, FindingsStatus, Severity } from '../lib/types'
import { Alert } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from '@/components/ui/select'
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip'
import { CircleAlert, TriangleAlert } from 'lucide-react'

interface AnomaliesViewProps {
  fileId: number
  onOpenTxn: (id: number) => void
  onOpenEvent: (pos: number, keyboard?: boolean) => void
  transactionOrdinals?: ReadonlyMap<number, number>
  findings?: Anomaly[]
  findingsState?: FindingsStatus
  onRetryFindings?: () => void
  severity?: Severity | ''
  onSeverityChange?: (severity: Severity | '') => void
}

const severityToBadgeVariant = (sev: Severity): 'destructive' | 'warning' | 'secondary' => {
  if (sev === 'critical' || sev === 'high') return 'destructive'
  if (sev === 'medium') return 'warning'
  return 'secondary'
}

const METRIC_UNITS: Record<string, string> = {
  huge_txn_rows: ' rows',
  bulk_row_event: ' rows',
  huge_txn_bytes: ' B',
  pos_wrap: ' B',
  long_txn: ' s',
}

function FindingCell({ finding }: { finding: Anomaly }) {
  const [open, setOpen] = useState(false)
  const description = finding.message || 'No decoded description'
  const table = [finding.db_name, finding.table_name].filter(Boolean).join('.')
  const unit = METRIC_UNITS[finding.detector] ?? ''
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger
        render={
          <TableCell
            className="anomaly-finding"
            tabIndex={0}
            onFocus={() => setOpen(true)}
            onBlur={() => setOpen(false)}
          >
            <span className="anomaly-finding-preview">{description}</span>
          </TableCell>
        }
      />
      <TooltipPopup align="start" side="top" className="trunc-cell-tooltip" role="tooltip">
        <div>{description}</div>
        {table && (
          <div>
            Table: <code>{table}</code>
          </div>
        )}
        {(finding.metric !== 0 || finding.threshold !== 0) && (
          <div>
            Observed {finding.metric}
            {unit} · Threshold {finding.threshold}
            {unit}
          </div>
        )}
      </TooltipPopup>
    </Tooltip>
  )
}

export default function AnomaliesView({
  fileId,
  onOpenTxn,
  onOpenEvent,
  transactionOrdinals,
  findings,
  findingsState,
  onRetryFindings,
  severity,
  onSeverityChange,
}: AnomaliesViewProps) {
  const fallback = useFindings(fileId, 0, 0, !findingsState)
  const currentFindings = findingsState ?? fallback.state
  const retryFindings = onRetryFindings ?? fallback.retry
  const [localSeverity, setLocalSeverity] = useState<Severity | ''>('')
  const sev = severity ?? localSeverity
  const setSev = (next: Severity | '') => (onSeverityChange ? onSeverityChange(next) : setLocalSeverity(next))
  const [err, setErr] = useState('')
  const [detecting, setDetecting] = useState(false)
  const detectRequest = useRef(0)
  const anomalies = (findingsState ? (findings ?? []) : fallback.findings).filter((a) => !sev || a.severity === sev)

  useEffect(() => {
    detectRequest.current++
    setDetecting(false)
    return () => {
      detectRequest.current++
    }
  }, [fileId])

  const rerunDetection = () => {
    if (detecting) return
    setErr('')
    setDetecting(true)
    const request = ++detectRequest.current
    api
      .detect(fileId)
      .then(() => {
        if (request === detectRequest.current) {
          retryFindings()
        }
      })
      .catch((e: unknown) => {
        if (request === detectRequest.current) {
          setErr(e instanceof Error ? e.message : String(e))
        }
      })
      .finally(() => {
        if (request === detectRequest.current) setDetecting(false)
      })
  }

  return (
    <div className="investigation-view">
      <div className="investigation-heading anomaly-heading">
        <div>
          <h1 className="view-heading">Anomalies</h1>
          {currentFindings.status === 'ready' && !err && (
            <p>
              {anomalies.length} finding{anomalies.length === 1 ? '' : 's'}
              {(['critical', 'high', 'medium', 'low'] as const).map((level) => {
                const count = anomalies.filter((a) => a.severity === level).length
                return count ? ` · ${count} ${level}` : ''
              })}
            </p>
          )}
        </div>
        <div className="anomaly-controls">
          <Select
            value={sev || 'all'}
            onValueChange={(value) => setSev(!value || value === 'all' ? '' : (value as Severity))}
          >
            <SelectTrigger aria-label="Severity" className="w-40">
              <SelectValue>{sev ? sev[0].toUpperCase() + sev.slice(1) : 'All severities'}</SelectValue>
            </SelectTrigger>
            <SelectPopup>
              <SelectItem value="all">All severities</SelectItem>
              <SelectItem value="critical">critical</SelectItem>
              <SelectItem value="high">high</SelectItem>
              <SelectItem value="medium">medium</SelectItem>
              <SelectItem value="low">low</SelectItem>
            </SelectPopup>
          </Select>
          <Button variant="outline" onClick={rerunDetection} disabled={detecting}>
            {detecting ? 'Detecting...' : 'Run detection'}
          </Button>
        </div>
      </div>
      {err && (
        <Alert variant="error" role="alert" className="flex items-center justify-between mb-0">
          <span>{err}</span>
          <Button variant="outline" className="ml-2" onClick={rerunDetection}>
            Retry
          </Button>
        </Alert>
      )}
      {currentFindings.status !== 'ready' && (
        <Alert
          variant={currentFindings.status === 'error' || currentFindings.error ? 'error' : 'default'}
          role={currentFindings.error ? 'alert' : 'status'}
          className="flex items-center justify-between gap-2"
        >
          <span>
            {currentFindings.status === 'error'
              ? 'Findings unavailable'
              : currentFindings.status === 'stale'
                ? 'Previously loaded findings may be out of date.'
                : 'Loading findings...'}
            {currentFindings.status === 'error' && currentFindings.error && <span>: {currentFindings.error}</span>}
          </span>
          {currentFindings.error && (
            <Button variant="outline" onClick={retryFindings}>
              Retry findings
            </Button>
          )}
        </Alert>
      )}
      {anomalies.length === 0 && !err && currentFindings.status === 'ready' ? (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>{sev ? 'No matching findings.' : 'No anomalies detected for this file.'}</EmptyTitle>
          </EmptyHeader>
          {sev && (
            <Button variant="outline" onClick={() => setSev('')}>
              Clear filters
            </Button>
          )}
        </Empty>
      ) : anomalies.length > 0 ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Table className="secondary-table anomaly-table">
            <TableHeader>
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Detector</TableHead>
                <TableHead>Finding</TableHead>
                <TableHead className="text-right">Position</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {anomalies.map((a) => (
                <TableRow key={a.id} data-severity={a.severity}>
                  <TableCell>
                    <Badge variant={severityToBadgeVariant(a.severity)} size="sm" data-severity={a.severity}>
                      {a.severity === 'low' ? <CircleAlert /> : <TriangleAlert />}
                      {a.severity}
                    </Badge>
                  </TableCell>
                  <TableCell>{a.detector}</TableCell>
                  <FindingCell finding={a} />
                  <TableCell className="text-right">
                    {a.event_pos != null ? (
                      <Button
                        variant="link"
                        className="investigation-position"
                        data-finding-event={a.event_pos}
                        onClick={(event) => onOpenEvent(a.event_pos!, event.detail === 0)}
                      >
                        @ {a.event_pos}
                      </Button>
                    ) : a.txn_id != null && a.txn_id > 0 ? (
                      <Button variant="link" className="investigation-position" onClick={() => onOpenTxn(a.txn_id!)}>
                        {transactionOrdinals?.has(a.txn_id)
                          ? `Txn ${transactionOrdinals.get(a.txn_id)}`
                          : `Transaction ID ${a.txn_id}`}
                      </Button>
                    ) : (
                      '-'
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  )
}
