import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { fmtBytes, fmtInt } from '../lib/format'
import { useIndexEvents } from '../lib/sse'
import { clickable } from '../lib/a11y'
import type { TableStat } from '../lib/types'
import ViewLoading from '../components/ViewLoading'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardHeader, CardTitle, CardDescription, CardPanel } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'

export default function TablesView(props: { fileId: number; onOpenTable: (db: string, table: string) => void; onViewEvents?: () => void }) {
  const [tables, setTables] = useState<TableStat[]>([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)

  const [fetchKey, setFetchKey] = useState(0)
  const loadedFile = useRef(props.fileId)
  useIndexEvents(props.fileId, (event) => {
    if (event.type === 'index_done' || event.type === 'reconcile') setFetchKey((key) => key + 1)
  })

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErr('')
    if (loadedFile.current !== props.fileId) setTables([])
    loadedFile.current = props.fileId
    api
      .tables(props.fileId)
      .then((t) => {
        if (cancelled) return
        setTables(t)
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
  }, [props.fileId, fetchKey])

  const totalBytes = tables.reduce((n, t) => n + t.bytes_total, 0)
  const totalRows = tables.reduce((n, t) => n + t.rows_total, 0)
  const totalIns = tables.reduce((n, t) => n + t.inserts, 0)
  const totalUpd = tables.reduce((n, t) => n + t.updates, 0)
  const totalDel = tables.reduce((n, t) => n + t.deletes, 0)

  return (
    <div className="flex flex-col gap-4 p-4 h-full overflow-y-auto overflow-auto">
      <h1 className="sr-only">Tables</h1>
      {err && (
        <Alert variant="error" role="alert" className="flex items-center justify-between">
          <AlertDescription>{err}</AlertDescription>
          <AlertAction><Button variant="outline" onClick={() => setFetchKey((k) => k + 1)}>Retry tables</Button></AlertAction>
        </Alert>
      )}
      {loading && tables.length === 0 && <ViewLoading label="Loading tables…" />}
      {!loading && !err && tables.length === 0 && (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No tables in this file.</EmptyTitle>
            <EmptyDescription>
              Tables appear once TABLE_MAP events are indexed. Try re-indexing the file if you expect data.
            </EmptyDescription>
          </EmptyHeader>
          {props.onViewEvents && <Button variant="outline" onClick={props.onViewEvents}>View events</Button>}
        </Empty>
      )}
      {tables.length > 0 && (
        <div className="flex items-center justify-between gap-4 pb-2 border-b border-border shrink-0">
          <div className="flex items-center gap-3">
            <span>
              {tables.length} {tables.length === 1 ? 'table' : 'tables'} indexed
            </span>
            <span>·</span>
            <span>{fmtInt(totalRows)} {totalRows === 1 ? 'mutation' : 'mutations'}</span>
            <span>·</span>
            <span>{fmtBytes(totalBytes)} payload</span>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="success" size="sm" data-kind="WRITE">
              +{totalIns} ins
            </Badge>
            <Badge variant="warning" size="sm" data-kind="UPDATE">
              ~{totalUpd} upd
            </Badge>
            <Badge variant="error" size="sm" data-kind="DELETE">
              -{totalDel} del
            </Badge>
          </div>
        </div>
      )}
      <div className="tables-grid">
        {tables.map((t) => {
          let cols: string[] = []
          try {
            cols = JSON.parse(t.column_types_json)
          } catch {
            /* tolerate bad json */
          }
          return (
            <Card key={t.id} data-density="compact">
              <CardHeader>
                <CardTitle className="min-w-0" translate="no">
                  <Tooltip>
                    <TooltipTrigger render={<Button variant="link" className="max-w-full min-w-0" onClick={() => props.onOpenTable(t.db_name, t.table_name)}><span className="truncate">{t.db_name}.{t.table_name}</span></Button>} />
                    <TooltipPopup align="start"><span className="wrap-anywhere" translate="no">{t.db_name}.{t.table_name}</span></TooltipPopup>
                  </Tooltip>
                </CardTitle>
                <CardDescription>{cols.length > 0 ? cols.join(', ') : 'No TABLE_MAP seen'}</CardDescription>
              </CardHeader>
              <CardPanel>
                <div className="flex items-center gap-2 mb-2">
                  <Badge variant="success" size="sm" data-kind="WRITE">
                    {t.inserts} ins
                  </Badge>
                  <Badge variant="warning" size="sm" data-kind="UPDATE">
                    {t.updates} upd
                  </Badge>
                  <Badge variant="error" size="sm" data-kind="DELETE">
                    {t.deletes} del
                  </Badge>
                </div>
                <CardDescription>
                  {fmtInt(t.rows_total)} {t.rows_total === 1 ? 'row' : 'rows'} · {fmtBytes(t.bytes_total)} ·{' '}
                  {(totalBytes ? (t.bytes_total / totalBytes) * 100 : 0).toFixed(1)}% of table bytes
                </CardDescription>
              </CardPanel>
            </Card>
          )
        })}
      </div>
    </div>
  )
}
