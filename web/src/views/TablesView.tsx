import { useEffect, useState } from 'react'
import { api, lookupTableMap } from '../lib/api'
import { clickableRow } from '../lib/a11y'
import type { TableStat } from '../lib/types'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription } from '@/components/ui/empty'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { fmtBytes } from '../lib/format'
import TruncCell from '../components/TruncCell'

export default function TablesView(props: {
  fileId: number
  onOpenTable: (db: string, table: string) => void
  onOpenEvent?: (pos: number) => void
  onViewSchema?: () => void
}) {
  const [tables, setTables] = useState<TableStat[]>([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [selected, setSelected] = useState<number | null>(null)
  const [tableMap, setTableMap] = useState<{ names: string[] | null; pos: number } | null>(null)
  const selectedTable = tables.find((table) => table.id === (selected ?? tables[0]?.id))
  useEffect(() => {
    let cancelled = false
    setTableMap(null)
    if (selectedTable) {
      let count = 0
      try {
        const types: unknown = JSON.parse(selectedTable.column_types_json)
        if (Array.isArray(types)) count = types.length
      } catch {
        /* Invalid metadata cannot establish column names. */
      }
      lookupTableMap(props.fileId, selectedTable.db_name, selectedTable.table_name, count)
        .then((result) => {
          if (!cancelled) setTableMap(result)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [props.fileId, selectedTable])

  const [fetchKey, setFetchKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    setSelected(null)
    setLoading(true)
    setErr('')
    setTables([])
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
    <div className="investigation-view investigation-tables">
      <div className="investigation-heading">
        <h1 className="view-heading">Tables</h1>
        {!loading && !err && (
          <p>
            {tables.length} {tables.length === 1 ? 'table' : 'tables'} · {totalRows.toLocaleString()} row changes ·{' '}
            {fmtBytes(totalBytes)} of row events
          </p>
        )}
      </div>
      {err && (
        <Alert variant="error" role="alert" className="flex items-center justify-between">
          <span>{err}</span>
          <Button variant="outline" className="ml-2" onClick={() => setFetchKey((k) => k + 1)}>
            Retry
          </Button>
        </Alert>
      )}
      {loading && tables.length === 0 && <p className="py-2">loading tables...</p>}
      {!loading && !err && tables.length === 0 && (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No tables in this file.</EmptyTitle>
            <EmptyDescription>
              Tables appear once TABLE_MAP events are indexed. Try re-indexing the file if you expect data.
            </EmptyDescription>
          </EmptyHeader>
          {props.onViewSchema && (
            <Button variant="outline" onClick={props.onViewSchema}>
              View schema
            </Button>
          )}
        </Empty>
      )}
      {tables.length > 1 && (
        <div className="flex items-center justify-end gap-2 pb-2" aria-label="Totals across all tables">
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
      )}
      {tables.length > 0 && (
        <>
          <Table className="secondary-table table-stats" render={<div tabIndex={0} aria-label="Table statistics" />}>
            <TableHeader>
              <TableRow>
                <TableHead>Database / table</TableHead>
                <TableHead className="text-right">Inserts</TableHead>
                <TableHead className="text-right">Updates</TableHead>
                <TableHead className="text-right">Deletes</TableHead>
                <TableHead className="text-right">Rows</TableHead>
                <TableHead className="text-right">Bytes</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {tables.map((table) => (
                <TableRow
                  key={table.id}
                  {...clickableRow(() => setSelected(table.id))}
                  data-state={(selected ?? tables[0].id) === table.id ? 'selected' : undefined}
                >
                  <TruncCell label={table.db_name + '.' + table.table_name} className="data-text" mono />
                  <TableCell className="text-right data-text table-inserts">{table.inserts}</TableCell>
                  <TableCell className="text-right data-text table-updates">{table.updates}</TableCell>
                  <TableCell className="text-right data-text table-deletes">{table.deletes}</TableCell>
                  <TableCell className="text-right data-text">{table.rows_total}</TableCell>
                  <TableCell className="text-right data-text">{fmtBytes(table.bytes_total)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {tables
            .filter((table) => table.id === (selected ?? tables[0].id))
            .map((table) => {
              let columns: unknown = []
              try {
                columns = JSON.parse(table.column_types_json)
              } catch {
                /* Invalid metadata has no usable columns. */
              }
              const types = Array.isArray(columns) ? columns : []
              return (
                <section key={table.id}>
                  <div className="table-detail-heading">
                    <h2 className="section-heading">Column types</h2>
                    <span>
                      {types.length} column{types.length === 1 ? '' : 's'} from TABLE_MAP
                    </span>
                    {tableMap && props.onOpenEvent && (
                      <Button variant="outline" onClick={() => props.onOpenEvent!(tableMap.pos)}>
                        Open table map
                      </Button>
                    )}
                    <Button variant="outline" onClick={() => props.onOpenTable(table.db_name, table.table_name)}>
                      View table events
                    </Button>
                  </div>
                  {types.length ? (
                    <ol className="table-column-types">
                      {types.map((type, index) => (
                        <li key={index}>
                          <span>{index + 1}</span>
                          <code>{tableMap?.names?.[index] ?? `@${index + 1}`}</code>
                          <code>{String(type)}</code>
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <p>No column types available.</p>
                  )}
                </section>
              )
            })}
        </>
      )}
    </div>
  )
}
