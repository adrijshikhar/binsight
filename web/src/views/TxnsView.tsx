import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import { api } from '../lib/api'
import { fmtDuration, fmtInt, fmtTimestamp } from '../lib/format'
import { useDisplayPreferences } from '../lib/displayPreferences'
import { useIndexEvents } from '../lib/sse'
import { clickableRow } from '../lib/a11y'
import type { Severity, Txn } from '../lib/types'
import { Warning } from '../components/icons'
import ViewLoading from '../components/ViewLoading'
import { IconChevronDown, IconChevronUp } from '@tabler/icons-react'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'

export default function TxnsView(props: {
  fileId: number
  onOpenTxn: (id: number) => void
  txnSeverity: Map<number, Severity>
  onViewEvents?: () => void
}) {
  const { timezone } = useDisplayPreferences()
  const [txns, setTxns] = useState<Txn[]>([])
  const [sorting, setSorting] = useState<SortingState>([{ id: 'start_pos', desc: false }])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)

  const [fetchKey, setFetchKey] = useState(0)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const loadedFile = useRef(props.fileId)
  useIndexEvents(props.fileId, (event) => {
    if (event.type === 'index_done' || event.type === 'reconcile') setFetchKey((key) => key + 1)
  })

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErr('')
    if (loadedFile.current !== props.fileId) setTxns([])
    loadedFile.current = props.fileId
    api
      .txns(props.fileId)
      .then((t) => {
        if (cancelled) return
        setTxns(t)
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

  const columns = useMemo<ColumnDef<Txn>[]>(
    () => [
      { accessorKey: 'start_pos', sortDescFirst: false },
      { accessorKey: 'event_count', sortDescFirst: true },
      { id: 'rows', sortDescFirst: true, accessorFn: (txn) => txn.rows_inserted + txn.rows_updated + txn.rows_deleted },
      {
        id: 'duration',
        sortDescFirst: true,
        accessorFn: (txn) => (txn.commit_ts && txn.start_ts ? txn.commit_ts - txn.start_ts : 0),
      },
    ],
    [],
  )
  const table = useReactTable({
    data: txns,
    columns,
    state: { sorting },
    onSortingChange: setSorting,
    getRowId: (txn) => String(txn.id),
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    enableSortingRemoval: false,
    enableMultiSort: false,
    sortDescFirst: false,
  })

  // Per-file transaction ordinal (1-based, by start-pos rank) - the SAME scheme
  // the grouped Events view uses for its "txn N" headers, so the two views agree
  // regardless of GTID/anonymous. Keyed by txn id so it's stable across re-sorts.
  const ordinalById = useMemo(() => {
    const m = new Map<number, number>()
    ;[...txns].sort((a, b) => a.start_pos - b.start_pos).forEach((t, i) => m.set(t.id, i + 1))
    return m
  }, [txns])

  const sortIndicator = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? <IconChevronUp size={12} /> : sorted === 'desc' ? <IconChevronDown size={12} /> : null
  }
  const ariaSort = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'
  }

  return (
    <div className="flex flex-col gap-0 h-full min-h-0 overflow-hidden">
      <h1 ref={headingRef} tabIndex={-1} className="sr-only">Transactions</h1>
      {err && (
        <Alert variant="error" role="alert" className="flex items-center justify-between mb-0">
          <AlertDescription>{err}</AlertDescription>
          <AlertAction><Button variant="outline" onClick={() => { headingRef.current?.focus(); setFetchKey((k) => k + 1) }}>Retry transactions</Button></AlertAction>
        </Alert>
      )}
      {loading && txns.length === 0 && <ViewLoading label="Loading transactions…" />}
      {!loading && txns.length === 0 && !err && (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No transactions in this file.</EmptyTitle>
          </EmptyHeader>
          {props.onViewEvents && <Button variant="outline" onClick={props.onViewEvents}>View events</Button>}
        </Empty>
      )}
      {!err && txns.length > 0 && (
        <div className="min-h-0 flex-1 overflow-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-6"></TableHead>
                <TableHead aria-sort={ariaSort('start_pos')}>
                  <Button variant="ghost" onClick={table.getColumn('start_pos')?.getToggleSortingHandler()}>
                    txn / gtid{sortIndicator('start_pos')}
                  </Button>
                </TableHead>
                <TableHead>start</TableHead>
                <TableHead className="text-right" aria-sort={ariaSort('duration')}>
                  <Button variant="ghost" className="ml-auto -mr-2.5" onClick={table.getColumn('duration')?.getToggleSortingHandler()}>
                    duration{sortIndicator('duration')}
                  </Button>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSort('event_count')}>
                  <Button variant="ghost" className="ml-auto -mr-2.5" onClick={table.getColumn('event_count')?.getToggleSortingHandler()}>
                    events{sortIndicator('event_count')}
                  </Button>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSort('rows')}>
                  <Button variant="ghost" className="ml-auto -mr-2.5" onClick={table.getColumn('rows')?.getToggleSortingHandler()}>
                    I / U / D{sortIndicator('rows')}
                  </Button>
                </TableHead>
                <TableHead>status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map(({ original: t }) => (
                <TableRow key={t.id}>
                  <TableCell className="text-center w-6">
                    {props.txnSeverity.has(t.id) && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span
                              className="inline-flex items-center justify-center"
                              aria-label={`anomaly: ${props.txnSeverity.get(t.id)}`}
                            >
                              <Warning size={12} />
                            </span>
                          }
                        />
                        <TooltipPopup side="top" align="center">
                          {`anomaly: ${props.txnSeverity.get(t.id)}`}
                        </TooltipPopup>
                      </Tooltip>
                    )}
                  </TableCell>
                  <TableCell className="data-text wrap-anywhere" translate="no">
                    <Button variant="link" onClick={() => props.onOpenTxn(t.id)}>txn {ordinalById.get(t.id)}</Button>
                    <span className="ml-1.5">{t.gtid && t.gtid !== 'ANONYMOUS' ? t.gtid : `@ ${t.start_pos}`}</span>
                  </TableCell>
                  <TableCell className="data-text">
                    {fmtTimestamp(t.start_ts, timezone)}
                  </TableCell>
                  <TableCell className="tabular-nums">
                    {fmtDuration(t.status === 'incomplete' || !t.commit_ts || !t.start_ts ? undefined : t.commit_ts - t.start_ts)}
                  </TableCell>
                  <TableCell className="tabular-nums">{fmtInt(t.event_count)}</TableCell>
                  <TableCell className="tabular-nums">
                    {fmtInt(t.rows_inserted)} / {fmtInt(t.rows_updated)} / {fmtInt(t.rows_deleted)}
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        t.status === 'committed' ? 'secondary' : t.status === 'incomplete' ? 'destructive' : 'secondary'
                      }
                      size="sm"
                      className="cursor-inherit"
                      data-status={t.status}
                    >
                      {t.status}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </div>
  )
}
