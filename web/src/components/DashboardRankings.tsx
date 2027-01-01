import { Database, ArrowRight, TriangleAlert } from 'lucide-react'
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import {
  readDashboard,
  type DashboardPanel,
  type DashboardRequest,
  type DashboardResponse,
  type EvidenceRef,
  type PanelSpec,
  type Source,
  type TableActivity,
  type Transaction,
} from '../lib/dashboard'
import { fmtBytes } from '../lib/format'
import { Badge } from './ui/badge'
import { Button } from './ui/button'
import { Dialog, DialogHeader, DialogPopup, DialogTitle } from './ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table'
import '../styles/dashboard-rankings.css'

type Context = {
  panel: PanelSpec
  request: DashboardRequest
  sources: Source[]
  timezone: 'utc' | 'local'
  onInspect: (ref: EvidenceRef) => void
  onConflict: () => void
}
type Props = Context & { result: DashboardPanel; children: ReactNode }
type Target = Pick<Transaction, 'txn' | 'file' | 'source'> | TableActivity
type Selection = { row: Target; opener: HTMLButtonElement }
const operations = ['insert', 'update', 'delete'] as const
const count = new Intl.NumberFormat('en-US').format
function qualified(row: TableActivity) {
  return [row.database, row.table].filter(Boolean).join('.') || 'Unknown table'
}
function origin(row: Pick<Transaction, 'source' | 'file'>, sources: Source[]) {
  const name = sources.find((s) => s.id === row.source)?.name ?? row.source
  return name === row.file ? name : name + ' / ' + row.file
}
function timestamp(ts: number, timezone: Context['timezone']) {
  const date = new Date(ts * 1000)
  if (timezone === 'local') date.setMinutes(date.getMinutes() - date.getTimezoneOffset())
  const text = date.toISOString().slice(0, 19).replace('T', ' ')
  return <time title={text}>{text.slice(11)}</time>
}
function Transactions({ rows, context }: { rows: Transaction[]; context: Context }) {
  const [selected, setSelected] = useState<Selection>()
  return (
    <>
      <Table aria-label="Committed transactions" className="dashboard-ranks">
        <TableHeader>
          <TableRow>
            <TableHead>Transaction</TableHead>
            <TableHead>Source / file</TableHead>
            <TableHead>Commit ({context.timezone.toUpperCase()})</TableHead>
            <TableHead className="text-right">Rows</TableHead>
            <TableHead className="text-right">Size</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.source + ':' + row.txn}>
              <TableCell>
                <button onClick={(e) => setSelected({ row, opener: e.currentTarget })}>#{row.txn}</button>
              </TableCell>
              <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                {origin(row, context.sources)}
              </TableCell>
              <TableCell>{timestamp(row.ts, context.timezone)}</TableCell>
              <TableCell className="text-right">{count(row.rows)}</TableCell>
              <TableCell className="text-right" title={count(row.bytes) + ' bytes'}>
                {fmtBytes(row.bytes)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {selected && <Detail context={context} selection={selected} close={() => setSelected(undefined)} />}
    </>
  )
}

function Detail({
  context,
  selection: { row, opener },
  close,
}: {
  context: Context
  selection: Selection
  close: () => void
}) {
  const [page, setPage] = useState(0)
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<DashboardResponse>()
  const [error, setError] = useState<'conflict' | 'failed'>()
  const title = useRef<HTMLHeadingElement>(null)
  const { request, panel } = context
  const onConflict = useEffectEvent(context.onConflict)
  const [scope] = useState(request)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const detail = {
      panel: panel.id,
      source: row.source,
      page,
      ...('txn' in row ? { txn: row.txn } : { database: row.database, table: row.table }),
    }
    setError(undefined)
    setResult(undefined)
    title.current?.focus()
    readDashboard({ ...scope, detail }, signal)
      .then((data) => {
        if (signal.aborted) return
        if (data.panels.find((p) => p.id === panel.id)?.error) setError('failed')
        else setResult(data)
      })
      .catch((e) => {
        if (signal.aborted) return
        if (e.status === 409) {
          setError('conflict')
          onConflict()
        } else setError('failed')
      })
    return () => controller.abort()
  }, [scope, panel.id, row, page, attempt])
  const transaction = 'txn' in row
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogPopup finalFocus={() => opener} className="app-prose sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle ref={title} tabIndex={-1} className="mr-8 break-all">
            {transaction ? 'Transaction #' + row.txn : 'Transactions for ' + qualified(row)}
          </DialogTitle>
          <span className="text-muted-foreground break-all">{origin(row, context.sources)}</span>
        </DialogHeader>
        {error ? (
          <div role="alert" className="p-4">
            {error === 'conflict' ? (
              'Data changed. Close this dialog and refresh the dashboard.'
            ) : (
              <>
                Could not load details. <Button onClick={() => retry((n) => n + 1)}>Retry</Button>
              </>
            )}
          </div>
        ) : !result ? (
          <div role="status" className="p-4">
            Loading details…
          </div>
        ) : transaction ? (
          result.members?.length ? (
            <Table
              className="dashboard-ranks"
              aria-label="Transaction events"
              onKeyDown={(event) => {
                const buttons = Array.from(event.currentTarget.querySelectorAll('button'))
                const index = buttons.indexOf(event.target as HTMLButtonElement)
                if (index < 0) return
                const destination = { ArrowUp: index - 1, ArrowDown: index + 1, Home: 0, End: buttons.length - 1 }[
                  event.key
                ]
                if (destination == null) return
                event.preventDefault()
                buttons[destination]?.focus()
              }}
            >
              <TableHeader>
                <TableRow>
                  <TableHead>Position</TableHead>
                  <TableHead>Time ({context.timezone.toUpperCase()})</TableHead>
                  <TableHead>Event</TableHead>
                  <TableHead>Summary</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {result.members.map((member) => (
                  <TableRow key={member.ref.event_id}>
                    <TableCell>
                      <button onClick={() => context.onInspect(member.ref)}>{member.ref.offset}</button>
                    </TableCell>
                    <TableCell>{timestamp(member.ts, context.timezone)}</TableCell>
                    <TableCell>{member.type}</TableCell>
                    <TableCell className="whitespace-normal break-all">{member.summary}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="p-4">No events found.</p>
          )
        ) : result.transactions?.length ? (
          <Transactions rows={result.transactions} context={{ ...context, request: scope }} />
        ) : (
          <p className="p-4">No matching transactions.</p>
        )}
        {result && (page > 0 || result.more) && (
          <div className="flex items-center justify-end gap-2 p-3">
            <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            Page {page + 1}
            <Button variant="outline" disabled={!result.more} onClick={() => setPage(page + 1)}>
              Next
            </Button>
          </div>
        )}
      </DialogPopup>
    </Dialog>
  )
}

export default function DashboardRankings({ children, result, ...context }: Props) {
  const [selected, setSelected] = useState<Selection>()
  const tables = context.panel.metric === 'tables'
  const anomalies = context.panel.metric === 'anomalies'
  const shown = tables ? result.tables.length : anomalies ? result.findings.length : result.transactions.length
  const [expanded, setExpanded] = useState(false)
  const first = result.findings[0]
  const shared =
    anomalies && first && result.findings.every((row) => row.source === first.source && row.file === first.file)
  const visible = expanded ? result.findings : result.findings.slice(0, 2)
  const peak = Math.max(1, ...result.tables.map((row) => row.rows))
  return (
    <>
      <div className="dashboard-rank-heading">
        {children}
        {!shown ? (
          <span className="text-muted-foreground">
            {result.partial
              ? 'No matches in available data.'
              : anomalies
                ? 'No anomalies in this selection.'
                : tables
                  ? 'No matching row changes.'
                  : 'No matching committed transactions.'}
          </span>
        ) : (
          <span className="text-muted-foreground">
            {anomalies && visible.length < result.total
              ? visible.length + ' of ' + count(result.total) + ' in selection'
              : (shown < result.total ? 'Top ' + count(shown) + ' of ' : '') + count(result.total)}
          </span>
        )}
        {shared && (
          <span className="db-origin" title={origin(first, context.sources)}>
            <Database size={14} />
            <span>{origin(first, context.sources)}</span>
          </span>
        )}
        {anomalies && shown > 2 && (
          <Button variant="link" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            {expanded ? 'Show less' : 'View ' + (shown === result.total ? 'all ' : 'top ') + shown}
            <ArrowRight />
          </Button>
        )}
      </div>
      {anomalies && result.untimed > 0 && <small>{count(result.untimed)} untimed findings excluded</small>}
      {!shown ? null : anomalies ? (
        <Table aria-label="Anomalies" className="dashboard-ranks anomaly-table">
          <TableHeader>
            <TableRow>
              <TableHead>Severity</TableHead>
              <TableHead>Time ({context.timezone.toUpperCase()})</TableHead>
              <TableHead>Transaction</TableHead>
              <TableHead>Statement</TableHead>
              {!shared && <TableHead>Source / file</TableHead>}
              <TableHead className="text-right">Position</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((row) => {
              const { ref, txn, source, file } = row
              return (
                <TableRow key={source + ':' + row.id}>
                  <TableCell>
                    <Badge data-severity={row.severity}>
                      <TriangleAlert size={14} />
                      {row.severity}
                    </Badge>
                  </TableCell>
                  <TableCell>{timestamp(row.ts, context.timezone)}</TableCell>
                  <TableCell>{txn || '—'}</TableCell>
                  <TableCell className="whitespace-normal [overflow-wrap:anywhere]" title={row.rule}>
                    {row.statement || row.rule}
                  </TableCell>
                  {!shared && (
                    <TableCell className="whitespace-normal [overflow-wrap:anywhere]">
                      {origin(row, context.sources)}
                    </TableCell>
                  )}
                  <TableCell className="text-right">
                    {ref ? (
                      <button
                        className="inline-flex items-center gap-3"
                        aria-label={'Position ' + ref.offset}
                        onClick={() => context.onInspect(ref)}
                      >
                        {ref.offset}
                        <ArrowRight size={14} />
                      </button>
                    ) : txn ? (
                      <button onClick={(e) => setSelected({ row: { txn, source, file }, opener: e.currentTarget })}>
                        #{txn}
                      </button>
                    ) : (
                      'Unavailable'
                    )}
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      ) : tables ? (
        <Table aria-label="Table activity" className="dashboard-ranks dashboard-activity">
          <TableHeader>
            <TableRow>
              <TableHead>Table / source</TableHead>
              <TableHead>Activity</TableHead>
              {operations.map((op) => (
                <TableHead key={op} className="text-right capitalize">
                  <i style={{ background: 'var(--chart-' + op + ')' }} />
                  {op}
                </TableHead>
              ))}
              <TableHead className="text-right">Rows</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {result.tables.map((row) => (
              <TableRow key={JSON.stringify([row.source, row.database, row.table])}>
                <TableCell>
                  {row.table ? (
                    <button onClick={(e) => setSelected({ row, opener: e.currentTarget })}>{qualified(row)}</button>
                  ) : (
                    'Unknown table'
                  )}
                  <div className="text-muted-foreground">
                    {context.sources.find((s) => s.id === row.source)?.name ?? row.source}
                  </div>
                </TableCell>
                <TableCell>
                  <div className="dashboard-rank-bar" aria-hidden="true">
                    {operations.map((op) => (
                      <span
                        key={op}
                        style={{ width: (row[op] / peak) * 100 + '%', background: 'var(--chart-' + op + ')' }}
                      />
                    ))}
                  </div>
                </TableCell>
                {operations.map((op) => (
                  <TableCell key={op} className="text-right">
                    {count(row[op])}
                  </TableCell>
                ))}
                <TableCell className="text-right">{count(row.rows)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : (
        <Transactions context={context} rows={result.transactions} />
      )}
      {selected && <Detail context={context} selection={selected} close={() => setSelected(undefined)} />}
    </>
  )
}
