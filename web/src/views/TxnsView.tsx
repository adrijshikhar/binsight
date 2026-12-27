import { useEffect, useMemo, useRef, useState } from 'react'
import {
  getCoreRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'
import { api } from '../lib/api'
import { clickableRow } from '../lib/a11y'
import { transactionOrdinals } from '../lib/format'
import type { FindingsStatus, Severity, Txn } from '../lib/types'
import { Warning } from '../components/icons'
import { ChevronDown as IconChevronDown, ChevronUp as IconChevronUp } from 'lucide-react'
import { Alert } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'

function durationSeconds(txn: Txn): number | undefined {
  return txn.start_ts > 0 && txn.commit_ts >= txn.start_ts ? txn.commit_ts - txn.start_ts : undefined
}

export default function TxnsView(props: {
  fileId: number
  onOpenTxn: (id: number) => void
  txnSeverity: Map<number, Severity>
  findingsState?: FindingsStatus
  onRetryFindings?: () => void
  timezone?: 'utc' | 'local'
  onViewEvents?: () => void
}) {
  const [txns, setTxns] = useState<Txn[]>([])
  const [sorting, setSorting] = useState<SortingState>([{ id: 'start_pos', desc: false }])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)

  const [fetchKey, setFetchKey] = useState(0)
  const afterTransactions = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setErr('')
    setTxns([])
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
        accessorFn: durationSeconds,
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

  const ordinalById = useMemo(() => transactionOrdinals(txns, props.fileId), [txns, props.fileId])
  const timeZone = props.timezone === 'local' ? undefined : 'UTC'
  const timeFormatter = useMemo(
    () =>
      new Intl.DateTimeFormat('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
        timeZone,
      }),
    [timeZone],
  )
  const firstTimestamp = txns.reduce(
    (earliest, txn) => (txn.start_ts > 0 && (earliest === 0 || txn.start_ts < earliest) ? txn.start_ts : earliest),
    0,
  )
  const firstDate =
    firstTimestamp &&
    `${new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeZone,
    }).format(firstTimestamp * 1000)} ${timeZone ?? 'local time'}`

  const sortIndicator = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? (
      <IconChevronUp size={14} strokeWidth={1.8} />
    ) : sorted === 'desc' ? (
      <IconChevronDown size={14} strokeWidth={1.8} />
    ) : null
  }
  const ariaSort = (key: string) => {
    const sorted = table.getColumn(key)?.getIsSorted()
    return sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : 'none'
  }

  return (
    <div className="investigation-view">
      <div className="investigation-heading txn-heading">
        <div>
          <h1 className="view-heading">Transactions</h1>
          {!loading && !err && (
            <p>
              {txns.length} transaction{txns.length === 1 ? '' : 's'} ·{' '}
              {txns
                .reduce((sum, txn) => sum + txn.rows_inserted + txn.rows_updated + txn.rows_deleted, 0)
                .toLocaleString()}{' '}
              row changes{firstDate ? ` · ${firstDate}` : ''}
            </p>
          )}
        </div>
        {!loading && !err && txns.length > 0 && (
          <Button variant="outline" onClick={() => afterTransactions.current?.focus()}>
            Skip transactions
          </Button>
        )}
      </div>
      {props.findingsState && props.findingsState.status !== 'ready' && (
        <Alert role="status" className="flex items-center justify-between gap-2">
          <span>
            {props.findingsState.status === 'loading'
              ? 'Loading findings...'
              : props.findingsState.status === 'stale'
                ? 'Previously loaded findings may be out of date.'
                : 'Findings unavailable. Transaction warnings cannot be verified.'}
          </span>
          {props.findingsState.error && (
            <Button variant="outline" onClick={props.onRetryFindings}>
              Retry findings
            </Button>
          )}
        </Alert>
      )}
      {err && (
        <Alert variant="error" role="alert" className="flex items-center justify-between mb-0">
          <span>{err}</span>
          <Button variant="outline" className="ml-2" onClick={() => setFetchKey((k) => k + 1)}>
            Retry
          </Button>
        </Alert>
      )}
      {loading && txns.length === 0 && <p className="p-4">loading transactions...</p>}
      {!loading && txns.length === 0 && !err && (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No transactions in this file.</EmptyTitle>
          </EmptyHeader>
          {props.onViewEvents && (
            <Button variant="outline" onClick={props.onViewEvents}>
              View events
            </Button>
          )}
        </Empty>
      )}
      {!loading && !err && txns.length > 0 && (
        <div className="min-h-0 flex-1 overflow-auto">
          <Table className="secondary-table txn-table">
            <TableHeader>
              <TableRow>
                <TableHead aria-sort={ariaSort('start_pos')}>
                  <Button variant="ghost" onClick={table.getColumn('start_pos')?.getToggleSortingHandler()}>
                    Transaction{sortIndicator('start_pos')}
                  </Button>
                </TableHead>
                <TableHead className="text-right">Start position</TableHead>
                <TableHead>Start time ({props.timezone === 'local' ? 'Local' : 'UTC'})</TableHead>
                <TableHead className="text-right" aria-sort={ariaSort('duration')}>
                  <Button
                    variant="ghost"
                    className="ml-auto"
                    onClick={table.getColumn('duration')?.getToggleSortingHandler()}
                  >
                    Duration{sortIndicator('duration')}
                  </Button>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSort('event_count')}>
                  <Button
                    variant="ghost"
                    className="ml-auto"
                    onClick={table.getColumn('event_count')?.getToggleSortingHandler()}
                  >
                    Events{sortIndicator('event_count')}
                  </Button>
                </TableHead>
                <TableHead className="text-right" aria-sort={ariaSort('rows')}>
                  <Button
                    variant="ghost"
                    className="ml-auto"
                    onClick={table.getColumn('rows')?.getToggleSortingHandler()}
                  >
                    Rows{sortIndicator('rows')}
                  </Button>
                </TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map(({ original: t }) => (
                <TableRow key={t.id} {...clickableRow(() => props.onOpenTxn(t.id))} className="cursor-pointer">
                  <TableCell className="data-text">
                    <Tooltip>
                      <TooltipTrigger render={<span tabIndex={0}>Txn {ordinalById.get(t.id)}</span>} />
                      <TooltipPopup className="trunc-cell-tooltip trunc-cell-tooltip-code">
                        {t.gtid && t.gtid !== 'ANONYMOUS' ? t.gtid : `Indexed transaction ${t.id}`}
                      </TooltipPopup>
                    </Tooltip>
                    {props.txnSeverity.has(t.id) && (
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <span
                              className="transaction-warning event-row-severity"
                              data-severity={props.txnSeverity.get(t.id)}
                              tabIndex={0}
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
                  <TableCell className="text-right data-text">{t.start_pos}</TableCell>
                  <TableCell className="data-text">
                    {t.start_ts > 0 ? (
                      <time dateTime={new Date(t.start_ts * 1000).toISOString()}>
                        {timeFormatter.format(t.start_ts * 1000)}
                      </time>
                    ) : (
                      <span aria-label="Start time unavailable">-</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {durationSeconds(t) !== undefined ? (
                      `${durationSeconds(t)} s`
                    ) : (
                      <span aria-label="Duration unavailable">-</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{t.event_count}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    <Tooltip>
                      <TooltipTrigger
                        render={<span tabIndex={0}>{t.rows_inserted + t.rows_updated + t.rows_deleted}</span>}
                      />
                      <TooltipPopup>
                        Insert {t.rows_inserted} · Update {t.rows_updated} · Delete {t.rows_deleted}
                      </TooltipPopup>
                    </Tooltip>
                  </TableCell>
                  <TableCell>
                    <Badge
                      variant={
                        t.status === 'committed' ? 'secondary' : t.status === 'incomplete' ? 'destructive' : 'secondary'
                      }
                      size="sm"
                      className="cursor-inherit"
                      data-status={t.status.replace('_', ' ')}
                    >
                      {t.status.replace('_', ' ')}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          <p className="txn-precision-note" tabIndex={-1} ref={afterTransactions}>
            {firstTimestamp > 0 ? 'Timestamps have one-second precision.' : 'Transaction start times are unavailable.'}
          </p>
        </div>
      )}
    </div>
  )
}
