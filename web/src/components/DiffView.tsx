import { useState } from 'react'
import type React from 'react'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { ExactInteger } from '../lib/types'
import type { DiffResult, RowImage } from '../lib/types'

// ── Shared primitives ─────────────────────────────────────────────────────

/** Small info bar above a grid (row count, page nav, nav labels). */
export function RowNav({ children }: { children: React.ReactNode }) {
  return <div className="mb-3 flex flex-wrap items-center gap-2">{children}</div>
}

// ── RowImages ─────────────────────────────────────────────────────────────

const ROWS_PAGE = 50

/** Paged list of before/after row images for DML events. */
export function RowImages({ rows, colTypes }: { rows: RowImage[]; colTypes: string[] }) {
  const [page, setPage] = useState(0)
  const visible = rows.slice(page * ROWS_PAGE, (page + 1) * ROWS_PAGE)
  const pages = Math.ceil(rows.length / ROWS_PAGE)
  return (
    <>
      <RowNav>
        {rows.length} row image{rows.length === 1 ? '' : 's'}
        {pages > 1 && (
          <>
            {' · '}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Previous row images"
              disabled={page === 0}
              onClick={() => setPage(page - 1)}
            >
              &lsaquo;
            </Button>{' '}
            page {page + 1}/{pages}{' '}
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Next row images"
              disabled={page >= pages - 1}
              onClick={() => setPage(page + 1)}
            >
              &rsaquo;
            </Button>
          </>
        )}
      </RowNav>
      {visible.map((r, i) => {
        const abs = page * ROWS_PAGE + i
        return <RowGrid key={abs} row={r} colTypes={colTypes} index={abs} />
      })}
    </>
  )
}

function RowGrid({ row, colTypes, index }: { row: RowImage; colTypes: string[]; index: number }) {
  const n = Math.max(row.before?.length ?? 0, row.after?.length ?? 0)
  return (
    <Table className="my-4">
      <TableCaption>Row {index + 1}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Col</TableHead>
          <TableHead>Before</TableHead>
          <TableHead>After</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {Array.from({ length: n }, (_, i) => {
          const b = row.before?.[i]
          const a = row.after?.[i]
          const changed = row.before && row.after && evidenceJSON(b) !== evidenceJSON(a)
          const added = !row.before && Boolean(row.after)
          return (
            <TableRow key={i}>
              <TableCell>
                @{i + 1} {colTypes[i] ?? ''}
              </TableCell>
              <TableCell translate="no">{row.before ? fmtVal(b) : '-'}</TableCell>
              <TableCell translate="no" data-change={added ? 'added' : changed ? 'modified' : undefined}>
                {added || changed ? (
                  <Badge variant={added ? 'success' : 'warning'}>{fmtVal(a)}</Badge>
                ) : row.after ? (
                  fmtVal(a)
                ) : (
                  '-'
                )}
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}

function evidenceJSON(value: unknown): string | undefined {
  if (value instanceof ExactInteger) return value.token
  if (Array.isArray(value)) return `[${value.map((item) => evidenceJSON(item) ?? 'null').join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .flatMap(([key, item]) => {
        const encoded = evidenceJSON(item)
        return encoded === undefined ? [] : [`${JSON.stringify(key)}:${encoded}`]
      })
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function fmtVal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL'
  if (v instanceof ExactInteger) return v.token
  if (typeof v === 'string') return JSON.stringify(v)
  if (typeof v === 'object') return evidenceJSON(v) ?? ''
  return String(v)
}

// ── KV ───────────────────────────────────────────────────────────────────

/** Key/value table - structural events (GTID, XID, TABLE_MAP…). */
export function KV({ pairs, note }: { pairs: [string, string][]; note?: string }) {
  return (
    <Table>
      {note && <TableCaption>{note}</TableCaption>}
      <TableHeader>
        <TableRow>
          <TableHead>Field</TableHead>
          <TableHead>Value</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {pairs.map(([k, v]) => (
          <TableRow key={k}>
            <TableCell>{k}</TableCell>
            <TableCell translate="no">{v || '-'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

// ── DiffView ─────────────────────────────────────────────────────────────

interface DiffViewProps {
  diff: DiffResult | null
  onRetry?: () => void
}

/**
 * DiffView - multi-adapter comparison pane.
 *
 * Shows a diff grid with per-field agree/disagree/partial/disagree-hard
 * styling, plus per-adapter error banners and timing info in the nav bar.
 * Mirrors the oracle Drawer's DiffTab exactly.
 */
export default function DiffView({ diff, onRetry }: DiffViewProps) {
  if (!diff) return <div>Running diff adapters&hellip;</div>

  // Nil Go slices/maps marshal to JSON null - default before use.
  const adapters = diff.adapters ?? []
  const fields = diff.fields ?? []
  const errors = diff.errors ?? {}
  const timing = diff.timing_ms ?? {}
  const errCount = Object.keys(errors).length
  const comparable = fields.some((field) => Object.keys(field.values).length > 1)
  const incomplete = fields.some((field) => field.partial || Object.keys(field.values).length < 2)
  const informational = fields.some((field) => !field.agree && field.severity === 'info')

  return (
    <>
      <RowNav>
        {errCount > 0 && (
          <Badge variant="error">
            {errCount} adapter error{errCount > 1 ? 's' : ''}
          </Badge>
        )}
        {(diff.disagreement_count ?? 0) > 0 ? (
          <Badge variant="warning">{diff.disagreement_count} disagreement{diff.disagreement_count === 1 ? '' : 's'}</Badge>
        ) : !comparable ? (
          <Badge variant="secondary">No comparison</Badge>
        ) : incomplete || errCount > 0 ? (
          <Badge variant="secondary">Partial coverage</Badge>
        ) : informational ? (
          <Badge variant="secondary">Informational differences</Badge>
        ) : (
          <Badge variant="secondary" data-status="agreement">
            ✓ all adapters agree
          </Badge>
        )}
        {adapters.length > 0 && <> · {adapters.map((a) => `${a}: ${timing[a] ?? '?'}ms`).join(' · ')}</>}
      </RowNav>
      {Object.entries(errors).map(([a, e]) => (
        <Alert key={a} variant="error" role="alert" className="mb-2">
          <AlertDescription>{a}: {e}</AlertDescription>
          {onRetry && <AlertAction><Button variant="outline" onClick={onRetry} aria-label={`Retry ${a} comparison`}>Retry</Button></AlertAction>}
        </Alert>
      ))}
      {fields.length === 0 ? (
        <div>No comparable fields for this event type</div>
      ) : (
        <Table className="inspector-diff" render={<div role="region" aria-label="Adapter comparison" tabIndex={0} />}>
          <TableHeader>
            <TableRow>
              <TableHead>Status</TableHead>
              <TableHead>Field</TableHead>
              {adapters.map((a) => (
                <TableHead key={a} translate="no">{a}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {fields.map((f) => (
              <DiffRow key={f.name} field={f} adapters={adapters} />
            ))}
          </TableBody>
        </Table>
      )}
    </>
  )
}

// ── DiffRow ───────────────────────────────────────────────────────────────

function DiffRow({ field, adapters }: { field: DiffResult['fields'][0]; adapters: string[] }) {
  const status = !field.agree ? (field.severity === 'info' ? 'information' : 'disagreement')
    : field.partial ? 'partial' : Object.keys(field.values).length < 2 ? 'no-comparison' : 'agreement'
  const label = status === 'information' ? 'Informational difference' : status === 'partial' ? 'Partial coverage'
    : status === 'no-comparison' ? 'No comparison' : status === 'agreement' ? 'Agreement' : 'Disagreement'
  const isSQL = field.name === 'decoded.sql'
  return (
    <TableRow>
      <TableCell>
        <Badge variant={status === 'disagreement' ? (field.severity === 'header' ? 'error' : 'warning') : 'secondary'} data-status={status}>
          {label}{status === 'disagreement' ? ` (${field.severity})` : ''}
        </Badge>
      </TableCell>
      <TableCell translate="no">{field.name}</TableCell>
      {adapters.map((a) => {
        const raw = field.values[a] ?? '-'
        const isChanged = status === 'disagreement' && Object.prototype.hasOwnProperty.call(field.values, a)
        const value = isSQL ? <pre>{beautifySQL(raw)}</pre> : raw
        return (
          <TableCell key={a} translate="no" data-change={isChanged ? 'modified' : undefined} data-severity={isChanged ? field.severity : undefined}>{value}</TableCell>
        )
      })}
    </TableRow>
  )
}

// ── beautifySQL ───────────────────────────────────────────────────────────

/**
 * Puts a CREATE/ALTER column list one definition per line so the two
 * adapters' SQL can be compared line-for-line. Non-DDL passes through.
 */
function beautifySQL(sql: string): string {
  const s = sql.trim()
  if (!/^(CREATE|ALTER)\s/i.test(s) || !s.includes('(')) return s
  let depth = 0
  let out = ''
  for (const c of s) {
    if (c === '(') {
      depth++
      out += depth === 1 ? ' (\n  ' : c
    } else if (c === ')') {
      depth--
      out += depth === 0 ? '\n)' : c
    } else if (c === ',' && depth === 1) {
      out += ',\n  '
    } else {
      out += c
    }
  }
  return out
}
