import { useState, type ReactElement } from 'react'
import { EyeOff } from 'lucide-react'
import {
  BarChart,
  Bar,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ResponsiveContainer,
  Label,
  type BarShapeProps,
} from 'recharts'
import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { Empty, EmptyHeader, EmptyTitle } from '@/components/ui/empty'
import { Table, TableBody, TableRow, TableCell, TableHead, TableHeader } from '@/components/ui/table'
import { fmtBytes } from '../lib/format'
import type { Bucket, TypeBytes } from '../lib/types'
import { kindToDataAttr } from './KindBadge'

// Scheme-aware chrome: semantic CSS vars flip automatically between
// light/dark. Recharts renders SVG, where `fill`/`stroke="var(--x)"` resolve
// fine, so charts track the active color scheme with no JS recompute.
const MUTED = 'var(--muted-foreground)'
const BORDER = 'var(--border)'
const AXIS = { stroke: MUTED } as const
const GRID = BORDER
const PANEL_H = 300 // chart height; panel ≈ 340 to match the Breakdown panels
const TOP_TYPES = 8

const chartRoles: Record<string, string> = { WRITE: 'insert', UPDATE: 'update', DELETE: 'delete', QUERY: 'query' }

export function colorFor(type: string, part: 'fill' | 'edge' = 'fill'): string {
  const role = chartRoles[kindToDataAttr(type)] ?? 'other'
  return part === 'edge' ? `var(--chart-${role}-edge, none)` : `var(--chart-${role})`
}

// Draw the edge inside each segment so the stack height and narrow bars stay exact.
export function EventBar({ x, y, width, height, fill, stroke }: BarShapeProps) {
  return (
    <>
      <rect x={x} y={y} width={width} height={height} fill={fill} />
      <rect className="chart-segment-edge" x={x} y={y} width={Math.min(1, width)} height={height} fill={stroke} />
    </>
  )
}

// bucket start ts is unix seconds; show wall-clock time.
function fmtTime(t: number, timezone: 'utc' | 'local'): string {
  const date = new Date(t * 1000)
  return timezone === 'local' ? date.toLocaleTimeString() : date.toISOString().slice(11, 19)
}

interface TipItem {
  value?: number | string
  name?: string
  color?: string
  dataKey?: string | number
}

// Recharts positions the readout beside the active bucket or type.
export function ChartTooltip({
  active,
  payload,
  label,
  bytes = false,
  time = false,
  positiveOnly = false,
  timezone = 'utc',
}: {
  active?: boolean
  payload?: TipItem[]
  label?: number | string
  bytes?: boolean
  time?: boolean
  positiveOnly?: boolean
  timezone?: 'utc' | 'local'
}) {
  if (!active || !payload) return null
  const items = positiveOnly ? payload.filter((p) => Number(p.value ?? 0) > 0) : payload
  if (items.length === 0) return null
  const category = !time && items.length === 1 ? label : undefined
  return (
    <div className="activity-chart-readout">
      {time && label != null && (
        <div className="activity-chart-time">
          {fmtTime(Number(label), timezone)} {timezone === 'local' ? 'Local' : 'UTC'}
        </div>
      )}
      <dl>
        {items.map((p) => (
          <div key={String(p.dataKey)}>
            <dt>{category ?? (p.dataKey === 'count' ? 'Events' : p.dataKey === 'bytes' ? 'Total' : p.name)}</dt>
            <dd>{bytes ? fmtBytes(Number(p.value)) : p.value?.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}

// TypeTick is a clickable Y-axis category label, so tiny bars (whose hit area
// is too small to click) are still openable via their type name.
function TypeTick({
  x,
  y,
  payload,
  onSelect,
}: {
  x?: number
  y?: number
  payload?: { value?: string }
  onSelect: (t: string) => void
}) {
  const v = payload?.value ?? ''
  return (
    <text x={x} y={y} dy={3} textAnchor="end" fill={MUTED} className="cursor-pointer" onClick={() => v && onSelect(v)}>
      <title>{`filter events: ${v}`}</title>
      {v}
    </text>
  )
}

function Panel({
  title,
  summary,
  height,
  wide,
  children,
}: {
  title: string
  summary?: string
  height?: number
  wide?: boolean
  children: ReactElement
}) {
  return (
    <div className={wide ? 'min-w-0 w-full' : 'min-w-0 flex-1 basis-64'}>
      <div className="activity-chart-title">{title}</div>
      <div className="activity-chart" role="img" aria-label={summary ?? title}>
        <ResponsiveContainer width="100%" height={height ?? PANEL_H}>
          {children}
        </ResponsiveContainer>
      </div>
    </div>
  )
}

export interface MetricsChartsProps {
  series: Bucket[]
  byType: TypeBytes[]
  onOpenType: (type: string) => void
  loading?: boolean
  error?: string
  onRetry?: () => void
  timezone?: 'utc' | 'local'
}

// MetricsCharts renders the Overview activity charts: a 3-up row (event count,
// byte throughput, bytes-by-type) plus a full-width chart stacking every event
// type over time. All data is pre-aggregated server-side.
export default function MetricsCharts({
  series,
  byType,
  onOpenType,
  loading,
  error,
  onRetry,
  timezone = 'utc',
}: MetricsChartsProps) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({})
  const toggle = (key: string) => setHidden((h) => ({ ...h, [key]: !h[key] }))

  if (loading) {
    return (
      <div className="flex w-full flex-col gap-4 p-4">
        <div className="flex flex-wrap gap-4">
          {(['Events over time', 'Bytes per bucket', 'Bytes by type'] as const).map((title) => (
            <div key={title} className="min-w-0 flex-1 basis-64" aria-busy="true">
              <div className="activity-chart-title">{title}</div>
              <Skeleton className="h-60 w-full" aria-label="loading chart" />
            </div>
          ))}
        </div>
        <div className="min-w-0 w-full" aria-busy="true">
          <div className="activity-chart-title">Event types over time</div>
          <Skeleton className="h-60 w-full" aria-label="loading chart" />
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex w-full flex-col gap-4 p-4">
        <Alert variant="error" role="alert" className="flex items-center justify-between">
          <span>Chart data unavailable: {error}</span>
          {onRetry && (
            <Button data-labeled variant="outline" className="ml-2" onClick={onRetry}>
              retry
            </Button>
          )}
        </Alert>
      </div>
    )
  }

  if (series.length === 0) {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyTitle>no event activity to chart</EmptyTitle>
        </EmptyHeader>
      </Empty>
    )
  }
  const topTypes = byType.slice(0, TOP_TYPES)

  // Every event type present in the file, ordered by total bytes, used as the
  // stack order + legend for the wide chart.
  const allTypes = byType.map((t) => t.type_name)
  const stacked = series.map((b) => {
    const row: Record<string, number> = { t: b.t }
    for (const ty of allTypes) if (b.by_type?.[ty] != null) row[ty] = b.by_type[ty]
    return row
  })
  const stackMax = series.reduce(
    (max, bucket) =>
      Math.max(
        max,
        allTypes.reduce((sum, type) => sum + (bucket.by_type?.[type] ?? 0), 0),
      ),
    1,
  )

  // Accessible hidden summary table describing chart series for screen readers / colorblind users.
  const writeTotal = byType.filter((b) => b.type_name.startsWith('WRITE_ROWS')).reduce((n, b) => n + b.bytes, 0)
  const deleteTotal = byType.filter((b) => b.type_name.startsWith('DELETE_ROWS')).reduce((n, b) => n + b.bytes, 0)

  return (
    <div className="flex w-full flex-col gap-4 p-4">
      {/* Visually hidden accessible summary for colorblind users - describes the WRITE/DELETE color coding */}
      <table className="sr-only" aria-label="Chart data summary: WRITE_ROWS series (green) vs DELETE_ROWS series (red)">
        <caption>Event bytes by write vs delete operations</caption>
        <thead>
          <tr>
            <th>Series</th>
            <th>Color</th>
            <th>Total bytes</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>WRITE_ROWS (inserts)</td>
            <td>green</td>
            <td>{fmtBytes(writeTotal)}</td>
          </tr>
          <tr>
            <td>DELETE_ROWS (deletes)</td>
            <td>red</td>
            <td>{fmtBytes(deleteTotal)}</td>
          </tr>
        </tbody>
      </table>

      {series.length === 1 && (
        <p>
          Recorded at {fmtTime(series[0].t, timezone)} {timezone === 'local' ? 'Local' : 'UTC'} ·{' '}
          {series[0].count.toLocaleString()} events · {fmtBytes(series[0].bytes)}. File order is shown above.
        </p>
      )}
      <div className="flex flex-wrap gap-4">
        {series.length > 1 && (
          <>
            <Panel title="Events over time" summary={`Event count across ${series.length} time buckets`}>
              <BarChart data={series} margin={{ top: 4, right: 8, bottom: 20, left: 0 }}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="t" tickFormatter={(t) => fmtTime(t, timezone)} minTickGap={32} {...AXIS}>
                  <Label
                    value={`Time (${timezone === 'local' ? 'Local' : 'UTC'})`}
                    offset={-4}
                    position="insideBottom"
                    fill={MUTED}
                  />
                </XAxis>
                <YAxis width="auto" padding={{ top: 12 }} {...AXIS} />
                <Tooltip content={<ChartTooltip time timezone={timezone} />} isAnimationActive={false} />
                <Bar dataKey="count" fill="var(--primary)" maxBarSize={48} />
              </BarChart>
            </Panel>

            <Panel title="Bytes per bucket" summary="Bytes in each recorded bucket">
              <BarChart data={series} margin={{ top: 4, right: 8, bottom: 20, left: 0 }}>
                <CartesianGrid vertical={false} stroke={GRID} />
                <XAxis dataKey="t" tickFormatter={(t) => fmtTime(t, timezone)} minTickGap={32} {...AXIS}>
                  <Label
                    value={`Time (${timezone === 'local' ? 'Local' : 'UTC'})`}
                    offset={-4}
                    position="insideBottom"
                    fill={MUTED}
                  />
                </XAxis>
                <YAxis tickFormatter={(v) => fmtBytes(Number(v))} width="auto" padding={{ top: 12 }} {...AXIS} />
                <Tooltip content={<ChartTooltip time bytes timezone={timezone} />} isAnimationActive={false} />
                <Bar dataKey="bytes" fill="var(--primary)" maxBarSize={48} />
              </BarChart>
            </Panel>
          </>
        )}
        <Panel title="Bytes by type" summary="Total bytes per event type">
          <BarChart data={topTypes} layout="vertical" margin={{ top: 4, right: 12, bottom: 4, left: 4 }}>
            <CartesianGrid horizontal={false} stroke={GRID} />
            <XAxis type="number" tickFormatter={(v) => fmtBytes(Number(v))} {...AXIS} />
            <YAxis
              type="category"
              dataKey="type_name"
              width={200}
              tick={<TypeTick onSelect={onOpenType} />}
              interval={0}
            />
            <Tooltip content={<ChartTooltip bytes />} isAnimationActive={false} />
            <Bar
              dataKey="bytes"
              cursor="pointer"
              onClick={(_, index) => {
                const t = topTypes[index]
                if (t) onOpenType(t.type_name)
              }}
            >
              {topTypes.map((entry) => (
                <Cell key={entry.type_name} fill={colorFor(entry.type_name)} />
              ))}
            </Bar>
          </BarChart>
        </Panel>
      </div>
      <div className="activity-type-links" aria-label="Open event types">
        {topTypes.map((item) => (
          <div key={item.type_name}>
            <Button
              data-labeled
              variant="link"
              aria-label={`Open ${item.type_name} events`}
              onClick={() => onOpenType(item.type_name)}
            >
              {item.type_name}
            </Button>
            <span>{fmtBytes(item.bytes)}</span>
          </div>
        ))}
      </div>

      {series.length > 1 && (
        <>
          <div className="flex flex-wrap gap-2" aria-label="Visible chart series">
            {allTypes.map((type) => (
              <Button
                data-labeled
                key={type}
                variant={hidden[type] ? 'outline' : 'secondary'}
                aria-label={`${type} series`}
                aria-pressed={!hidden[type]}
                onClick={() => toggle(type)}
              >
                <span className="grid size-4 place-items-center" aria-hidden="true">
                  {hidden[type] ? (
                    <EyeOff />
                  ) : (
                    <span className="activity-series-key" data-kind={kindToDataAttr(type)} />
                  )}
                </span>
                {type}
              </Button>
            ))}
          </div>
          <Panel
            title="Event types over time"
            summary="Counts of every event type stacked over time. WRITE_ROWS shown in green, DELETE_ROWS in red."
            wide
          >
            <BarChart data={stacked} margin={{ top: 4, right: 8, bottom: 24, left: 0 }}>
              <CartesianGrid vertical={false} stroke={GRID} />
              <XAxis dataKey="t" tickFormatter={(t) => fmtTime(t, timezone)} minTickGap={48} {...AXIS}>
                <Label
                  value={`Time (${timezone === 'local' ? 'Local' : 'UTC'})`}
                  offset={-2}
                  position="insideBottom"
                  fill={MUTED}
                />
              </XAxis>
              <YAxis width="auto" domain={[0, stackMax]} allowDataOverflow padding={{ top: 12 }} {...AXIS} />
              <Tooltip content={<ChartTooltip time positiveOnly timezone={timezone} />} isAnimationActive={false} />
              {/* Stack order: put DELETE (red) at bottom, WRITE (green) above it so they are not directly adjacent */}
              {allTypes
                .slice()
                .sort((a, b) => {
                  const rank = (t: string) => (t.startsWith('DELETE_ROWS') ? 0 : t.startsWith('WRITE_ROWS') ? 2 : 1)
                  return rank(a) - rank(b)
                })
                .map((ty) => (
                  <Bar
                    key={ty}
                    dataKey={ty}
                    name={ty}
                    stackId="a"
                    shape={EventBar}
                    fill={colorFor(ty)}
                    stroke={colorFor(ty, 'edge')}
                    hide={hidden[ty]}
                    maxBarSize={48}
                  />
                ))}
            </BarChart>
          </Panel>
        </>
      )}
      <details className="activity-data">
        <summary>View activity data</summary>
        <Table aria-label="Activity data">
          <TableHeader>
            <TableRow>
              <TableHead>Time</TableHead>
              <TableHead className="activity-number">Events</TableHead>
              <TableHead className="activity-number">Bytes</TableHead>
              <TableHead>Type counts</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {series.map((bucket, index) => (
              <TableRow key={`${bucket.t}-${index}`}>
                <TableCell>
                  {timezone === 'local'
                    ? new Date(bucket.t * 1000).toLocaleString()
                    : new Date(bucket.t * 1000).toISOString()}
                </TableCell>
                <TableCell className="activity-number">{bucket.count}</TableCell>
                <TableCell className="activity-number">{bucket.bytes}</TableCell>
                <TableCell>
                  <ul>
                    {allTypes.map((type) => (
                      <li key={type}>
                        {type}: {bucket.by_type?.[type] ?? 'Not recorded'}
                      </li>
                    ))}
                  </ul>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </details>
    </div>
  )
}
