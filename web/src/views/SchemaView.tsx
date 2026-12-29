import { api } from '../lib/api'
import { useIndexedRows } from '../lib/useIndexedRows'
import { clickableRow } from '../lib/a11y'
import type { EventRow } from '../lib/types'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import TruncCell from '../components/TruncCell'
import KindBadge from '../components/KindBadge'

const DDL_PREFIXES = ['CREATE', 'ALTER', 'DROP', 'TRUNCATE']

function ddlKind(sql: string): string | null {
  const u = sql.trim().toUpperCase()
  return DDL_PREFIXES.find((p) => u.startsWith(p)) ?? null
}

function fmtTime(ts: number, timezone: 'utc' | 'local'): string {
  if (!ts) return ''
  return timezone === 'local'
    ? new Date(ts * 1000).toLocaleTimeString(undefined, { hour12: false })
    : new Date(ts * 1000).toISOString().slice(11, 19)
}

// One DDL row. The statement column uses the shared TruncCell, which shows the
// COMPLETE decoded statement in its tooltip (lazily fetched via fileId+pos) since
// the list only carries a truncated `summary` preview.
function DdlRow({
  fileId,
  e,
  onOpen,
  timezone,
}: {
  fileId: number
  e: EventRow
  onOpen: (pos: number) => void
  timezone: 'utc' | 'local'
}) {
  const kind = ddlKind(e.summary)
  return (
    <TableRow {...clickableRow(() => onOpen(e.pos))} className="cursor-pointer">
      <TableCell className="w-fit">
        <KindBadge typeName={kind ?? 'DDL'} size="sm" />
      </TableCell>
      <TableCell className="data-text">
        {e.ts ? (
          <time dateTime={new Date(e.ts * 1000).toISOString()} title={new Date(e.ts * 1000).toISOString()} tabIndex={0}>
            {fmtTime(e.ts, timezone)}
          </time>
        ) : null}
      </TableCell>
      <TruncCell label={e.summary} className="truncate" fileId={fileId} pos={e.pos} mono />
      <TableCell className="text-right tabular-nums">
        <Button
          variant="link"
          className="investigation-position"
          aria-label={'Open event at position ' + e.pos}
          onKeyDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation()
            onOpen(e.pos)
          }}
        >
          {e.pos}
        </Button>
      </TableCell>
    </TableRow>
  )
}

interface SchemaViewProps {
  fileId: number
  indexRevision?: number
  onOpenEvent: (pos: number) => void
  timezone?: 'utc' | 'local'
  onViewEvents?: () => void
}

async function loadDdl(fileId: number, isCurrent: () => boolean): Promise<EventRow[]> {
  const rows: EventRow[] = []
  const seen = new Set<number>()
  let cursor = 0
  do {
    seen.add(cursor)
    const page = await api.events({ file: fileId, type: 'QUERY', limit: 1000, cursor })
    rows.push(...page.events.filter((event) => ddlKind(event.summary)))
    cursor = page.next_cursor
  } while (isCurrent() && cursor && !seen.has(cursor))
  return rows
}

export default function SchemaView({
  fileId,
  onOpenEvent,
  timezone = 'utc',
  onViewEvents,
  indexRevision = 0,
}: SchemaViewProps) {
  const { rows: events, error: err, loading, retry } = useIndexedRows(fileId, indexRevision, loadDdl)

  return (
    <div className="investigation-view">
      <div className="investigation-heading">
        <h1 className="view-heading">Schema / DDL</h1>
        {!loading && !err && (
          <p>
            {events.length} statement{events.length === 1 ? '' : 's'}
          </p>
        )}
      </div>
      {err && (
        <Alert variant="error" role="alert" className="mb-0">
          {events.length > 0 && 'Schema data may be out of date. '}
          {err}{' '}
          <Button data-labeled variant="outline" onClick={retry}>
            Retry
          </Button>
        </Alert>
      )}
      {loading && events.length === 0 ? (
        <p className="p-4">loading schema timeline...</p>
      ) : events.length === 0 && !err ? (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No DDL statements in this file.</EmptyTitle>
          </EmptyHeader>
          {onViewEvents && (
            <Button data-labeled variant="outline" onClick={onViewEvents}>
              View events
            </Button>
          )}
        </Empty>
      ) : events.length > 0 ? (
        <div className="flex-1 overflow-y-auto">
          <Table className="secondary-table schema-table">
            <TableHeader>
              <TableRow>
                <TableHead>Kind</TableHead>
                <TableHead>Time ({timezone === 'local' ? 'Local' : 'UTC'})</TableHead>
                <TableHead>Statement</TableHead>
                <TableHead className="text-right">Position</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((e) => (
                <DdlRow key={e.pos} fileId={fileId} e={e} onOpen={onOpenEvent} timezone={timezone} />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  )
}
