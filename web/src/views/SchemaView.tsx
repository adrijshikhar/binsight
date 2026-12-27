import { useEffect, useState } from 'react'
import { api } from '../lib/api'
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
  onOpenEvent: (pos: number) => void
  timezone?: 'utc' | 'local'
  onViewEvents?: () => void
}

export default function SchemaView({ fileId, onOpenEvent, timezone = 'utc', onViewEvents }: SchemaViewProps) {
  const [events, setEvents] = useState<EventRow[]>([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setEvents([])
    setErr('')
    // QUERY events only; DDL filtering happens client-side.
    const load = async () => {
      const all: EventRow[] = []
      let cursor = 0
      const seen = new Set<number>()
      do {
        seen.add(cursor)
        const page = await api.events({ file: fileId, type: 'QUERY', limit: 1000, cursor })
        if (cancelled) return
        all.push(...page.events.filter((event) => ddlKind(event.summary)))
        if (!page.next_cursor || seen.has(page.next_cursor)) break
        cursor = page.next_cursor
      } while (!cancelled)
      return all
    }
    load()
      .then((all) => {
        if (cancelled) return
        setEvents(all ?? [])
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
  }, [fileId, retry])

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
          {err}{' '}
          <Button variant="outline" onClick={() => setRetry((value) => value + 1)}>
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
            <Button variant="outline" onClick={onViewEvents}>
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
