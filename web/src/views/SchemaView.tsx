import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import { useIndexEvents } from '../lib/sse'
import { fmtTimestamp } from '../lib/format'
import { useDisplayPreferences } from '../lib/displayPreferences'
import type { EventRow } from '../lib/types'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@/components/ui/table'
import TruncCell from '../components/TruncCell'
import KindBadge from '../components/KindBadge'
import ViewLoading from '../components/ViewLoading'

const DDL_PREFIXES = ['CREATE', 'ALTER', 'DROP', 'RENAME', 'TRUNCATE']

function ddlKind(sql: string): string | null {
  const u = sql.trim().toUpperCase()
  return DDL_PREFIXES.find((p) => u.startsWith(p) && (u.length === p.length || ' \t('.includes(u[p.length]))) ?? null
}

// One DDL row. The statement column uses the shared TruncCell, which shows the
// COMPLETE decoded statement in its tooltip (lazily fetched via fileId+pos) since
// the list only carries a truncated `summary` preview.
function DdlRow({ fileId, e, onOpen }: { fileId: number; e: EventRow; onOpen: (pos: number) => void }) {
  const kind = ddlKind(e.summary)
  const { timezone } = useDisplayPreferences()
  return (
    <TableRow>
      <TableCell className="data-text text-right"><Button variant="link" aria-label={`Open event at ${e.pos}`} onClick={() => onOpen(e.pos)}>{e.pos}</Button></TableCell>
      <TableCell className="w-fit whitespace-nowrap data-text">
        {fmtTimestamp(e.ts, timezone)}
      </TableCell>
      <TableCell className="w-fit">
        <KindBadge typeName={kind ?? 'DDL'} size="sm" />
      </TableCell>
      <TruncCell label={e.summary} className="truncate" fileId={fileId} pos={e.pos} mono />
    </TableRow>
  )
}

interface SchemaViewProps {
  fileId: number
  onOpenEvent: (pos: number) => void
  onViewEvents?: () => void
}

export default function SchemaView({ fileId, onOpenEvent, onViewEvents }: SchemaViewProps) {
  const [events, setEvents] = useState<EventRow[]>([])
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(true)
  const [cursor, setCursor] = useState(0)
  const [searched, setSearched] = useState(0)
  const [total, setTotal] = useState(0)
  const [retry, setRetry] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const generation = useRef(0)
  const loadedFile = useRef(fileId)
  useIndexEvents(fileId, (event) => {
    if (event.type === 'index_done' || event.type === 'reconcile') {
      generation.current++
      setRefresh((key) => key + 1)
    }
  })
  const headingRef = useRef<HTMLHeadingElement>(null)
  const retryRef = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  useEffect(() => {
    if (!loading && restoreFocus.current) {
      if (err) retryRef.current?.focus()
      else headingRef.current?.focus()
      restoreFocus.current = false
    }
  }, [loading, err])

  const beginAction = () => {
    restoreFocus.current = true
    headingRef.current?.focus()
  }

  const load = (next: number, current: number) => {
    setLoading(true)
    setErr('')
    api.events({ file: fileId, type: 'QUERY', limit: 1000, ...(next ? { cursor: next } : {}) })
      .then((page) => {
        if (generation.current !== current) return
        setEvents((previous) => next ? [...previous, ...page.events.filter((e) => ddlKind(e.summary))] : page.events.filter((e) => ddlKind(e.summary)))
        setCursor(page.next_cursor)
        setSearched((previous) => (next ? previous : 0) + page.events.length)
        setTotal(page.total)
      })
      .catch((e: unknown) => { if (generation.current === current) setErr(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (generation.current === current) setLoading(false) })
  }

  useEffect(() => {
    const current = ++generation.current
    if (loadedFile.current !== fileId) setEvents([])
    loadedFile.current = fileId
    setCursor(0)
    setSearched(0)
    load(0, current)
    return () => { generation.current++ }
  }, [fileId, retry, refresh])

  return (
    <div className="flex flex-col gap-0 h-full overflow-hidden">
      <h1 ref={headingRef} tabIndex={-1} className="sr-only">Schema</h1>
      {err && (
        <Alert variant="error" role="alert" className="mb-0">
          <AlertDescription>{err}</AlertDescription>
          <AlertAction><Button ref={retryRef} variant="outline" onClick={() => { beginAction(); cursor ? load(cursor, generation.current) : setRetry((n) => n + 1) }}>Retry schema</Button></AlertAction>
        </Alert>
      )}
      {loading && events.length === 0 ? (
        <ViewLoading label="Loading schema timeline…" />
      ) : !err && !loading && events.length === 0 && !cursor ? (
        <Empty role="status">
          <EmptyHeader>
            <EmptyTitle>No DDL statements in this file.</EmptyTitle>
          </EmptyHeader>
          {onViewEvents && <Button variant="outline" onClick={onViewEvents}>View events</Button>}
        </Empty>
      ) : events.length > 0 ? (
        <div className="flex-1 overflow-y-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-right">pos</TableHead>
                <TableHead>time</TableHead>
                <TableHead>kind</TableHead>
                <TableHead>statement</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {events.map((e) => (
                <DdlRow key={e.pos} fileId={fileId} e={e} onOpen={onOpenEvent} />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      {!err && !loading && searched > 0 && <p className="p-4" role="status">Searched {searched} of {total} QUERY {total === 1 ? 'event' : 'events'}.</p>}
      {cursor > 0 && !err && <Button variant="outline" disabled={loading} onClick={() => { beginAction(); load(cursor, generation.current) }}>Load more</Button>}
    </div>
  )
}
