import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { fmtInt } from '../lib/format'
import { useIndexEvents } from '../lib/sse'
import type { Anomaly, Severity } from '../lib/types'
import ViewLoading from '../components/ViewLoading'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from '@/components/ui/select'

const severityOptions = ['all', 'critical', 'high', 'medium', 'low'].map((value) => ({ value, label: value[0].toUpperCase() + value.slice(1) }))

interface AnomaliesViewProps {
  fileId: number
  onOpenTxn: (id: number) => void
  onOpenEvent: (pos: number) => void
  onViewEvents?: () => void
  anomalies?: Anomaly[]
  anomaliesLoading?: boolean
  anomaliesError?: string
  onRetryAnomalies?: () => void
}

const severityToBadgeVariant = (sev: Severity): 'destructive' | 'warning' | 'secondary' => {
  if (sev === 'critical' || sev === 'high') return 'destructive'
  if (sev === 'medium') return 'warning'
  return 'secondary'
}

export default function AnomaliesView({ fileId, onOpenTxn, onOpenEvent, onViewEvents, anomalies: sharedAnomalies, anomaliesLoading, anomaliesError, onRetryAnomalies }: AnomaliesViewProps) {
  const [localAnomalies, setAnomalies] = useState<Anomaly[]>([])
  const [sev, setSev] = useState<Severity | ''>('')
  const [localError, setErr] = useState('')
  const [detectionError, setDetectionError] = useState('')
  const [localLoading, setLoading] = useState(true)
  const [detectingFile, setDetectingFile] = useState<number | null>(null)
  const [reloadKey, setReloadKey] = useState(0)

  const [fetchKey, setFetchKey] = useState(0)
  const identity = useRef('')
  useIndexEvents(fileId, (event) => {
    if (event.type === 'anomalies_done' || event.type === 'reconcile') setFetchKey((key) => key + 1)
  })
  const currentFile = useRef(fileId)
  currentFile.current = fileId
  const shared = !sev && !!onRetryAnomalies
  const localMatches = identity.current === `${fileId}:${sev}`
  const anomalies = shared ? sharedAnomalies ?? [] : localMatches ? localAnomalies : []
  const loading = shared ? !!anomaliesLoading : !localMatches || localLoading
  const err = shared ? anomaliesError ?? '' : localMatches ? localError : ''
  const detecting = detectingFile === fileId

  useEffect(() => {
    if (shared) return
    let cancelled = false
    setLoading(true)
    const nextIdentity = `${fileId}:${sev}`
    if (identity.current !== nextIdentity) setAnomalies([])
    identity.current = nextIdentity
    setErr('')
    api
      .anomalies(fileId, sev)
      .then((a) => {
        if (cancelled) return
        setAnomalies(a)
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
  }, [fileId, sev, reloadKey, fetchKey, shared])

  useEffect(() => { setDetectionError('') }, [fileId])

  const rerunDetection = () => {
    if (detecting) return
    setDetectingFile(fileId)
    setDetectionError('')
    const requestedFile = fileId
    api
      .detect(fileId)
      .then(() => { if (currentFile.current === requestedFile) { if (shared) onRetryAnomalies?.(); else setReloadKey((k) => k + 1) } })
      .catch((e: unknown) => { if (currentFile.current === requestedFile) setDetectionError(e instanceof Error ? e.message : String(e)) })
      .finally(() => setDetectingFile((current) => current === requestedFile ? null : current))
  }

  return (
    <div className="flex flex-col h-full overflow-hidden min-h-0">
      <h1 className="sr-only">Anomalies</h1>
      <div className="flex items-center gap-3 px-4 py-2 border-b border-border shrink-0 p-3">
        <span>Severity</span>
        <Select items={severityOptions} value={sev || 'all'} onValueChange={(value) => setSev(!value || value === 'all' ? '' : value as Severity)}>
          <SelectTrigger aria-label="Severity" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {severityOptions.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectPopup>
        </Select>
        <Button variant="outline" onClick={rerunDetection} disabled={detecting}>
          {detecting ? 'Detecting…' : 'Re-run detection'}
        </Button>
      </div>
      {detectionError && (
        <Alert variant="error" role="alert"><AlertDescription>{detectionError}</AlertDescription><AlertAction><Button variant="outline" onClick={rerunDetection}>Retry detection</Button></AlertAction></Alert>
      )}
      {err && (
        <Alert variant="error" role="alert" className="flex items-center justify-between mb-0">
          <AlertDescription>{err}</AlertDescription>
          <AlertAction><Button variant="outline" onClick={shared ? onRetryAnomalies : () => setFetchKey((k) => k + 1)}>Retry anomalies</Button></AlertAction>
        </Alert>
      )}
      {loading && anomalies.length === 0 ? (
        <ViewLoading label="Loading anomalies…" />
      ) : !err && anomalies.length === 0 ? (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>{sev ? `No ${sev} anomalies in this file.` : 'No anomalies detected for this file.'}</EmptyTitle>
          </EmptyHeader>
          {sev ? <Button variant="outline" onClick={() => setSev('')}>Clear severity filter</Button> : onViewEvents && <Button variant="outline" onClick={onViewEvents}>View events</Button>}
        </Empty>
      ) : !err && anomalies.length > 0 ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <Table className="anomalies-table">
            <colgroup><col /><col /><col /><col /><col /><col /></colgroup>
            <TableHeader>
              <TableRow>
                <TableHead>Severity</TableHead>
                <TableHead>Detector</TableHead>
                <TableHead>db.table</TableHead>
                <TableHead className="text-right">Metric / threshold</TableHead>
                <TableHead>Message</TableHead>
                <TableHead>Link</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {anomalies.map((a) => (
                <TableRow key={a.id} data-severity={a.severity}>
                  <TableCell>
                    <Badge variant={severityToBadgeVariant(a.severity)} size="sm" data-severity={a.severity}>
                      {a.severity}
                    </Badge>
                  </TableCell>
                  <TableCell translate="no">{a.detector}</TableCell>
                  <TableCell translate="no">{[a.db_name, a.table_name].filter(Boolean).join('.')}</TableCell>
                  <TableCell className="tabular-nums text-right">
                    {a.threshold > 0 ? `${fmtInt(a.metric)} / ${fmtInt(a.threshold)}` : '-'}
                  </TableCell>
                  <TableCell className="wrap-anywhere">{a.message || '-'}</TableCell>
                  <TableCell>
                    {a.txn_id ? (
                      <Button variant="link" onClick={() => onOpenTxn(a.txn_id!)}>
                        txn #{a.txn_id}
                      </Button>
                    ) : a.event_pos ? (
                      <Button variant="link" onClick={() => onOpenEvent(a.event_pos!)}>
                        @ {a.event_pos}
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
