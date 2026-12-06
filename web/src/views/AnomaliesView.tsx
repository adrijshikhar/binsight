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

interface AnomaliesViewProps {
  fileId: number
  onOpenTxn: (id: number) => void
  onOpenEvent: (pos: number) => void
  onViewEvents?: () => void
}

const severityToBadgeVariant = (sev: Severity): 'destructive' | 'warning' | 'secondary' => {
  if (sev === 'critical' || sev === 'high') return 'destructive'
  if (sev === 'medium') return 'warning'
  return 'secondary'
}

export default function AnomaliesView({ fileId, onOpenTxn, onOpenEvent, onViewEvents }: AnomaliesViewProps) {
  const [anomalies, setAnomalies] = useState<Anomaly[]>([])
  const [sev, setSev] = useState<Severity | ''>('')
  const [err, setErr] = useState('')
  const [detectionError, setDetectionError] = useState(false)
  const [loading, setLoading] = useState(true)
  const [detecting, setDetecting] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  const [fetchKey, setFetchKey] = useState(0)
  const identity = useRef('')
  useIndexEvents(fileId, (event) => {
    if (event.type === 'anomalies_done' || event.type === 'reconcile') setFetchKey((key) => key + 1)
  })
  const currentFile = useRef(fileId)
  currentFile.current = fileId

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    const nextIdentity = `${fileId}:${sev}`
    if (identity.current !== nextIdentity) setAnomalies([])
    identity.current = nextIdentity
    setErr('')
    setDetectionError(false)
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
  }, [fileId, sev, reloadKey, fetchKey])

  const rerunDetection = () => {
    if (detecting) return
    setDetecting(true)
    setErr('')
    setDetectionError(false)
    const requestedFile = fileId
    api
      .detect(fileId)
      .then(() => { if (currentFile.current === requestedFile) setReloadKey((k) => k + 1) })
      .catch((e: unknown) => { if (currentFile.current === requestedFile) { setErr(e instanceof Error ? e.message : String(e)); setDetectionError(true) } })
      .finally(() => setDetecting(false))
  }

  return (
    <div className="flex flex-col h-full overflow-hidden min-h-0">
      <h1 className="sr-only">Anomalies</h1>
      <div className="flex items-center gap-3 px-4 py-2 border-b border-border shrink-0 p-3">
        <span>Severity</span>
        <Select value={sev || 'all'} onValueChange={(value) => setSev(!value || value === 'all' ? '' : value as Severity)}>
          <SelectTrigger aria-label="Severity" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            <SelectItem value="all">all</SelectItem>
            <SelectItem value="critical">critical</SelectItem>
            <SelectItem value="high">high</SelectItem>
            <SelectItem value="medium">medium</SelectItem>
            <SelectItem value="low">low</SelectItem>
          </SelectPopup>
        </Select>
        <Button variant="outline" onClick={rerunDetection} disabled={detecting}>
          {detecting ? 'Detecting…' : 'Re-run detection'}
        </Button>
      </div>
      {err && (
        <Alert variant="error" role="alert" className="flex items-center justify-between mb-0">
          <AlertDescription>{err}</AlertDescription>
          <AlertAction><Button variant="outline" onClick={detectionError ? rerunDetection : () => setFetchKey((k) => k + 1)}>{detectionError ? 'Retry detection' : 'Retry anomalies'}</Button></AlertAction>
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
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>severity</TableHead>
                <TableHead>detector</TableHead>
                <TableHead>db.table</TableHead>
                <TableHead className="text-right">metric / threshold</TableHead>
                <TableHead>message</TableHead>
                <TableHead>link</TableHead>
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
