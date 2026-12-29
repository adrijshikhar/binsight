import { Fragment, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, Info, X } from 'lucide-react'
import type React from 'react'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell, TableCaption } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { ExactInteger, type DiffResult, type RowImage } from '../lib/types'
import { CopyValue } from './CopyValue'
import { LoadingBlock } from './LoadingBlock'
import { formatRawJSON } from './formatRawJSON'
import { parseExactJSON } from '../lib/format'

// ── Shared primitives ─────────────────────────────────────────────────────

/** Small info bar above a grid (row count, page nav, nav labels). */
export function RowNav({ children }: { children: React.ReactNode }) {
  return <div className="mb-3 flex flex-wrap items-center gap-2">{children}</div>
}

// ── RowImages ─────────────────────────────────────────────────────────────

const ROWS_PAGE = 50

/** Paged list of before/after row images for DML events. */
export function RowImages({
  rows,
  colTypes,
  colNames = [],
}: {
  rows: RowImage[]
  colTypes: string[]
  colNames?: string[]
}) {
  const [page, setPage] = useState(0)
  const previousRef = useRef<HTMLButtonElement>(null)
  const nextRef = useRef<HTMLButtonElement>(null)
  const focusPage = useRef<'previous' | 'next' | null>(null)
  useEffect(() => {
    if (focusPage.current === 'previous') previousRef.current?.focus()
    if (focusPage.current === 'next') nextRef.current?.focus()
    focusPage.current = null
  }, [page])
  const visible = rows.slice(page * ROWS_PAGE, (page + 1) * ROWS_PAGE)
  const pages = Math.ceil(rows.length / ROWS_PAGE)
  return (
    <>
      <RowNav>
        Rows {rows.length ? page * ROWS_PAGE + 1 : 0} to {Math.min((page + 1) * ROWS_PAGE, rows.length)} of{' '}
        {rows.length}
        {pages > 1 && (
          <>
            {' · '}
            <Button
              data-labeled
              ref={previousRef}
              variant="outline"
              aria-label="Previous row images"
              disabled={page === 0}
              onClick={() => {
                if (page === 1) focusPage.current = 'next'
                setPage(page - 1)
              }}
            >
              Previous
            </Button>{' '}
            page {page + 1}/{pages}{' '}
            <Button
              data-labeled
              ref={nextRef}
              variant="outline"
              aria-label="Next row images"
              disabled={page >= pages - 1}
              onClick={() => {
                if (page + 1 >= pages - 1) focusPage.current = 'previous'
                setPage(page + 1)
              }}
            >
              Next
            </Button>
          </>
        )}
      </RowNav>
      {visible.map((r, i) => {
        const abs = page * ROWS_PAGE + i
        return <RowGrid key={abs} row={r} colTypes={colTypes} colNames={colNames} index={abs} />
      })}
    </>
  )
}

function RowGrid({
  row,
  colTypes,
  colNames,
  index,
}: {
  row: RowImage
  colTypes: string[]
  colNames: string[]
  index: number
}) {
  const n = Math.max(row.before?.length ?? 0, row.after?.length ?? 0)
  const [showNulls, setShowNulls] = useState(false)
  const nullIndices = Array.from({ length: n }, (_, i) => i).filter(
    (i) => row.before?.[i] === null && row.after?.[i] === null,
  )
  const grouped = nullIndices.length > 1
  return (
    <Table className="my-4 inspector-row-table">
      <TableCaption>row {index + 1}</TableCaption>
      <TableHeader>
        <TableRow>
          <TableHead>Column</TableHead>
          <TableHead>Before</TableHead>
          <TableHead>After</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {Array.from({ length: n }, (_, i) => {
          if (grouped && !showNulls && nullIndices.includes(i)) return null
          const b = row.before?.[i]
          const a = row.after?.[i]
          const changed = row.before && row.after && evidenceJSON(b) !== evidenceJSON(a)
          const added = !row.before && Boolean(row.after)
          const removed = Boolean(row.before) && !row.after
          return (
            <TableRow key={i}>
              <TableCell>
                {colNames[i] ?? `@${i + 1}`} {colTypes[i] ?? ''}
              </TableCell>
              <TableCell data-change={removed ? 'removed' : undefined}>
                {removed && <span>Removed </span>}
                <span className="inspector-value">{row.before ? fmtVal(b) : 'Missing'}</span>
              </TableCell>
              <TableCell data-change={added ? 'added' : changed ? 'modified' : undefined}>
                {added || changed ? (
                  <span className="inspector-row-change">
                    <span>{added ? 'Added' : 'Changed'}</span> <code>{fmtVal(a)}</code>
                  </span>
                ) : row.after ? (
                  <span className="inspector-value">{fmtVal(a)}</span>
                ) : (
                  'Missing'
                )}
              </TableCell>
            </TableRow>
          )
        })}
        {grouped && (
          <TableRow>
            <TableCell colSpan={3}>
              <Button data-labeled variant="ghost" aria-expanded={showNulls} onClick={() => setShowNulls(!showNulls)}>
                {showNulls ? 'Hide' : 'Show'} {nullIndices.length} columns with NULL values
              </Button>
            </TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  )
}

function evidenceJSON(value: unknown): string | undefined {
  if (value instanceof ExactInteger) return value.token
  if (Array.isArray(value)) return `[${value.map((item) => evidenceJSON(item) ?? 'null').join(',')}]`
  if (value && typeof value === 'object')
    return `{${Object.entries(value)
      .flatMap(([key, item]) => {
        const encoded = evidenceJSON(item)
        return encoded === undefined ? [] : [`${JSON.stringify(key)}:${encoded}`]
      })
      .join(',')}}`
  return JSON.stringify(value)
}

function fmtVal(v: unknown): string {
  if (v === undefined) return 'Missing'
  if (v === null) return 'NULL'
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
            <TableCell>{v || '-'}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}

// ── DiffView ─────────────────────────────────────────────────────────────

interface DiffViewProps {
  diff: DiffResult | null
}

/**
 * DiffView - multi-adapter comparison pane.
 *
 * Shows a diff grid with per-field agree/disagree/partial/disagree-hard
 * styling, plus per-adapter error banners and timing info in the nav bar.
 * Mirrors the oracle Drawer's DiffTab exactly.
 */
export default function DiffView({ diff }: DiffViewProps) {
  if (!diff) return <LoadingBlock>Comparing decoded values</LoadingBlock>

  // Nil Go slices/maps marshal to JSON null - default before use.
  const adapters = diff.adapters ?? []
  const fields = diff.fields ?? []
  const errors = diff.errors ?? {}
  const timing = diff.timing_ms ?? {}
  const errCount = Object.keys(errors).length
  const comparable = fields.some((field) => Object.keys(field.values).length > 1)
  const incomplete = fields.some((field) => field.partial || Object.keys(field.values).length < adapters.length)
  const sqlFields = fields.filter((field) => field.name === 'decoded.sql' && !field.agree)
  const otherFields = fields.filter((field) => !sqlFields.includes(field) && (!field.agree || field.partial))
  const matchingFields = fields.filter((field) => !sqlFields.includes(field) && field.agree && !field.partial)

  return (
    <>
      <RowNav>
        {errCount > 0 ? (
          <Badge variant="error">
            {errCount} adapter error{errCount > 1 ? 's' : ''}
          </Badge>
        ) : (diff.disagreement_count ?? 0) > 0 ? (
          <Badge variant="warning">
            {diff.disagreement_count} disagreement{diff.disagreement_count === 1 ? '' : 's'}
          </Badge>
        ) : !comparable ? (
          <Badge variant="secondary">No comparison</Badge>
        ) : incomplete ? (
          <Badge variant="secondary">Partial coverage</Badge>
        ) : (
          <Badge variant="secondary" data-status="agreement">
            <Check aria-hidden="true" /> all adapters agree
          </Badge>
        )}
        {' · '}
        {adapters.map((a) => `${a}: ${timing[a] ?? '?'}ms`).join(' · ')}
      </RowNav>
      {Object.entries(errors).map(([a, e]) => (
        <Alert key={a} variant="error" role="alert" className="mb-2">
          {a}: {e}
        </Alert>
      ))}
      {sqlFields.map((field) => (
        <section key={field.name} className="inspector-sql-comparison">
          <h3 className="section-heading">SQL difference</h3>
          <div className="data-text">decoded.sql</div>
          <div className="inspector-sql-sources">
            {adapters.map((adapter) => {
              const value = field.values[adapter]
              const reference = adapters
                .map((name) => field.values[name])
                .find((candidate) => candidate !== undefined && candidate !== value)
              const changed = value !== undefined && reference !== undefined && !field.partial
              return (
                <div key={adapter} data-change={changed ? 'modified' : undefined}>
                  <div className="inspector-sql-source">
                    <strong>{adapter}</strong>
                    {value !== undefined && <CopyValue value={value} label={`${adapter} SQL`} />}
                  </div>
                  <pre>{value === undefined ? 'Missing' : changed ? sqlDelta(reference, value) : value}</pre>
                </div>
              )
            })}
          </div>
        </section>
      ))}
      {fields.length === 0 ? (
        <div>no comparable fields for this event type</div>
      ) : (
        <>
          {otherFields.length > 0 && <h3 className="section-heading">Other fields</h3>}
          {otherFields.length > 0 && (
            <Table className="inspector-diff-table">
              <TableHeader>
                <TableRow>
                  <TableHead>Status</TableHead>
                  <TableHead>Field</TableHead>
                  {adapters.map((a) => (
                    <TableHead key={a}>{a}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {otherFields.map((f) => (
                  <DiffRow key={JSON.stringify([diff.pos, f.name])} field={f} adapters={adapters} />
                ))}
              </TableBody>
            </Table>
          )}
          {matchingFields.length > 0 && (
            <details>
              <summary>
                {matchingFields.length} matching field{matchingFields.length === 1 ? '' : 's'}
              </summary>
              <Table className="inspector-diff-table">
                <TableBody>
                  {matchingFields.map((field) => (
                    <DiffRow key={JSON.stringify([diff.pos, field.name])} field={field} adapters={adapters} />
                  ))}
                </TableBody>
              </Table>
            </details>
          )}
        </>
      )}
    </>
  )
}

// ── DiffRow ───────────────────────────────────────────────────────────────

/** The oracle adapter whose value is authoritative for "changed" emphasis. */
const ORACLE = 'gomysql'

function decodedRowImages(raw: string | undefined): RowImage[] | undefined {
  if (!raw) return
  try {
    const rows = parseExactJSON(raw)
    if (
      Array.isArray(rows) &&
      rows.length > 0 &&
      rows.every(
        (row: unknown) =>
          row !== null &&
          typeof row === 'object' &&
          (Array.isArray((row as RowImage).before) || Array.isArray((row as RowImage).after)),
      ) &&
      rows.some((row: RowImage) => row.before?.length || row.after?.length)
    )
      return rows as RowImage[]
  } catch {
    // Leave a decoder's malformed evidence available as source text.
  }
}

const FIELDS_PER_PAGE = 6

function StructuredRows({ adapters, values, id }: { adapters: string[]; values: Record<string, string>; id: string }) {
  const [rowIndex, setRowIndex] = useState(0)
  const [fieldPage, setFieldPage] = useState(0)
  const previousFields = useRef<HTMLButtonElement>(null)
  const nextFields = useRef<HTMLButtonElement>(null)
  const focusFields = useRef<'previous' | 'next' | null>(null)
  useEffect(() => {
    if (focusFields.current === 'previous') previousFields.current?.focus()
    if (focusFields.current === 'next') nextFields.current?.focus()
    focusFields.current = null
  }, [fieldPage])
  const decoded = useMemo(() => adapters.map((adapter) => decodedRowImages(values[adapter])), [adapters, values])
  const count = Math.max(0, ...decoded.map((rows) => rows?.length ?? 0))
  const index = Math.min(rowIndex, Math.max(0, count - 1))
  const images = (['before', 'after'] as const).flatMap((image) => {
    const columns = decoded.map((rows) => {
      const values = rows?.[index]?.[image]
      return Array.isArray(values) ? values : undefined
    })
    return columns.some((column) => column?.length) ? [{ image, columns }] : []
  })
  const fields = Math.max(0, ...images.flatMap(({ columns }) => columns.map((column) => column?.length ?? 0)))
  const paginated = fields > FIELDS_PER_PAGE
  const page = Math.min(fieldPage, Math.max(0, Math.ceil(fields / FIELDS_PER_PAGE) - 1))
  const start = page * FIELDS_PER_PAGE
  const end = Math.min(fields, start + FIELDS_PER_PAGE)
  const before = images.find(({ image }) => image === 'before')?.columns
  const visibleFields = Array.from({ length: end - start }, (_, offset) => {
    const field = start + offset
    const variants = images.map(({ image, columns }) => {
      const tokens = columns.map((column) => evidenceJSON(column?.[field]))
      return { image, columns, tokens, disagreement: tokens.some((token) => token !== tokens[0]) }
    })
    return { field, variants }
  })
  const hasDisagreement = visibleFields.some(({ variants }) => variants.some(({ disagreement }) => disagreement))
  const title = `Row ${index + 1} · Structured comparison`
  const changeRow = (row: number) => {
    setRowIndex(row)
    setFieldPage(0)
  }

  return (
    <div id={id} className="inspector-structured-sources">
      {adapters.map((adapter, i) => (
        <section key={adapter}>
          <div className="inspector-sql-source">
            <strong>{adapter}</strong>
            {values[adapter] !== undefined && <CopyValue value={values[adapter]} label={`${adapter} rows`} />}
          </div>
          {decoded[i] === undefined && (
            <pre>
              {values[adapter] === undefined
                ? 'Missing'
                : isLongJSON(values[adapter])
                  ? formatRawJSON(values[adapter])
                  : values[adapter]}
            </pre>
          )}
        </section>
      ))}
      {count > 1 && (
        <RowNav>
          <Button data-labeled variant="outline" disabled={index === 0} onClick={() => changeRow(index - 1)}>
            Previous row
          </Button>
          <span>
            Row {index + 1} of {count}
          </span>
          <Button data-labeled variant="outline" disabled={index + 1 >= count} onClick={() => changeRow(index + 1)}>
            Next row
          </Button>
        </RowNav>
      )}
      {paginated && (
        <div className="inspector-structured-pagination">
          <span role="status">
            Fields {start + 1}–{end} of {fields}
          </span>
          <Button
            data-labeled
            ref={previousFields}
            variant="outline"
            disabled={page === 0}
            onClick={() => {
              if (page === 1) focusFields.current = 'next'
              setFieldPage(page - 1)
            }}
          >
            Previous fields
          </Button>
          <Button
            data-labeled
            ref={nextFields}
            variant="outline"
            disabled={end === fields}
            onClick={() => {
              if (end + FIELDS_PER_PAGE >= fields) focusFields.current = 'previous'
              setFieldPage(page + 1)
            }}
          >
            Next fields
          </Button>
        </div>
      )}
      {fields > 0 && (
        <Table aria-label={title} className="inspector-structured-table">
          <TableCaption>
            <span className="inspector-structured-caption">
              <span>{title}</span>
              {hasDisagreement && <span className="inspector-structured-key">≠ Decoder disagreement</span>}
            </span>
          </TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{images.length > 1 ? 'Field / image' : 'Field'}</TableHead>
              {adapters.map((adapter) => (
                <TableHead key={adapter} scope="col">
                  {adapter}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          {visibleFields.map(({ field, variants }) => (
            <TableBody key={field} className="inspector-structured-field">
              {variants.map(({ image, columns, tokens, disagreement }) => (
                <TableRow key={image} data-decoder-disagreement={disagreement || undefined}>
                  <TableHead scope="row">
                    {field + 1} · {image === 'before' ? 'Before' : 'After'}
                    {disagreement && (
                      <>
                        <span aria-hidden="true" className="inspector-structured-disagreement">
                          {' '}
                          ≠
                        </span>
                        <span className="sr-only"> · Decoder disagreement</span>
                      </>
                    )}
                  </TableHead>
                  {adapters.map((adapter, i) => {
                    const value = columns[i]?.[field]
                    const prior = evidenceJSON(before?.[i]?.[field])
                    const changed =
                      image === 'after' && prior !== undefined && tokens[i] !== undefined && prior !== tokens[i]
                    const type = value instanceof ExactInteger ? 'number' : typeof value
                    return (
                      <TableCell key={adapter} className="inspector-value" data-field-mutation={changed || undefined}>
                        <span>{tokens[i] ?? 'Missing'}</span>
                        {(type === 'number' || type === 'string' || type === 'boolean') && (
                          <small className="inspector-evidence-type">{type}</small>
                        )}
                        {changed && <small className="inspector-structured-change">Changed</small>}
                      </TableCell>
                    )
                  })}
                </TableRow>
              ))}
            </TableBody>
          ))}
        </Table>
      )}
    </div>
  )
}

function DiffRow({ field, adapters }: { field: DiffResult['fields'][0]; adapters: string[] }) {
  const [expanded, setExpanded] = useState(false)
  const comparisonId = useId()
  const status =
    field.severity === 'info' ? 'advisory' : field.partial ? 'partial' : field.agree ? 'agreement' : 'disagreement'
  const isSQL = field.name === 'decoded.sql'
  const oracleVal = field.values[ORACLE] ?? field.values['go-mysql']
  const structured =
    field.name === 'decoded.rows' &&
    adapters.some((adapter) => /^\s*\[/.test(field.values[adapter] ?? '') || isLongJSON(field.values[adapter]))
  return (
    <Fragment>
      <TableRow>
        <TableCell>
          <Badge
            variant={status === 'disagreement' ? 'error' : 'secondary'}
            data-status={status}
            aria-label={status === 'advisory' ? 'Advisory' : status}
          >
            {status === 'advisory' && (
              <>
                <Info aria-hidden="true" />
                Advisory
              </>
            )}
            {status === 'partial' && 'Partial'}
            {status === 'agreement' && <Check aria-hidden="true" />}
            {status === 'disagreement' && <X aria-hidden="true" />}
          </Badge>
        </TableCell>
        <Tooltip disabled={!field.partial}>
          <TooltipTrigger render={<TableCell>{field.name}</TableCell>} />
          <TooltipPopup side="top" align="center">
            only some adapters decoded this field
          </TooltipPopup>
        </Tooltip>
        {structured ? (
          <TableCell colSpan={adapters.length}>
            <Button
              data-labeled
              variant="ghost"
              aria-expanded={expanded}
              aria-controls={comparisonId}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? 'Hide' : 'View'} structured rows
            </Button>
          </TableCell>
        ) : (
          adapters.map((a) => {
            const raw = field.values[a]
            const isChanged = status === 'disagreement' && oracleVal !== undefined && a !== ORACLE && raw !== oracleVal
            const value = isSQL ? (
              <>
                {raw !== undefined && <CopyValue value={raw} label={`${a} SQL`} />}
                <pre className="whitespace-pre-wrap">
                  {raw === undefined
                    ? 'Missing'
                    : isChanged && oracleVal !== undefined
                      ? sqlDelta(oracleVal, raw)
                      : raw}
                </pre>
              </>
            ) : (
              <span className="inspector-value">{raw ?? 'Missing'}</span>
            )
            return (
              <TableCell key={a} data-change={isChanged ? 'modified' : undefined}>
                {value}
              </TableCell>
            )
          })
        )}
      </TableRow>
      {structured && expanded && (
        <TableRow>
          <TableCell colSpan={adapters.length + 2}>
            <div className="inspector-structured-rows">
              <StructuredRows id={comparisonId} adapters={adapters} values={field.values} />
            </div>
          </TableCell>
        </TableRow>
      )}
    </Fragment>
  )
}

function isLongJSON(raw: string | undefined): boolean {
  if (!raw || raw.length < 120 || !/^[\s]*[\[{]/.test(raw)) return false
  try {
    JSON.parse(raw)
    return true
  } catch {
    return false
  }
}

// ── beautifySQL ───────────────────────────────────────────────────────────

function sqlDelta(before: string, after: string) {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (
    end < before.length - start &&
    end < after.length - start &&
    before[before.length - end - 1] === after[after.length - end - 1]
  )
    end++
  return (
    <>
      {after.slice(0, start)}
      {after.length - end > start && (
        <mark className="inspector-sql-delta">{after.slice(start, after.length - end)}</mark>
      )}
      {end > 0 && after.slice(-end)}
    </>
  )
}
