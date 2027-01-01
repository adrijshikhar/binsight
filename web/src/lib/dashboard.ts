import { apiUrl } from './apiUrl'
export type EvidenceRef = {
  index_generation: string
  file_id: string
  index_revision: string
  event_id: string
  offset: string
}
export type Metric = 'throughput' | 'events' | 'anomalies' | 'tables' | 'transactions'
export type Interval = { start: number; end: number } // UTC seconds
export type PanelSpec = {
  id: string
  metric: Metric
  title?: string
  sources?: string[]
  bucket?: number
  breakdown?: 'source' | 'type'
  visualization?: 'line' | 'bars' | 'table'
  markers?: boolean
  cursor?: boolean
  width?: 'full' | 'half'
  height?: number
}
export type RefreshMode = 'paused' | 'index' | '10s' | '30s' | '1m' | '2m'
export type Scope = { range?: Interval; sources?: string[]; database?: string; table?: string; operation?: string }
export type DashboardDefinition = Scope & {
  id?: string
  revision?: number
  name: string
  panels: PanelSpec[]
  refresh: RefreshMode
  relative_seconds?: number
}
export type DashboardRequest = Scope & {
  panels: PanelSpec[]
  pin?: Interval
  snapshot?: string
  detail?: { panel: string; source: string; database?: string; table?: string; txn?: string; page?: number }
  check?: boolean
}
export type Source = { id: string; name: string; file_id: string; state: string; span?: Interval }
export type SourceLimit = { sources: Source[]; limit: number }
export type Counts = { query: number; insert: number; update: number; delete: number; other: number }
export type Bucket = Interval &
  Counts & {
    total: number
    other_types?: Record<string, number>
    rate?: number
    covered: number
    rates: Record<string, number>
    ddl: number
    findings: number
    ref?: EvidenceRef
  }
export type Finding = {
  id: string
  severity: string
  ts: number
  statement: string
  rule: string
  source: string
  file: string
  txn?: string
  ref?: EvidenceRef
}
export type TableActivity = {
  database: string
  table: string
  source: string
  file: string
  insert: number
  update: number
  delete: number
  rows: number
}
export type Transaction = {
  txn: string
  ts: number
  source: string
  file: string
  bytes: number
  rows: number
  ref: EvidenceRef
}
export type Member = { size?: number; ts: number; summary: string; type: string; ref: EvidenceRef }
export type DashboardPanel = {
  id: string
  sources: string[]
  error?: string
  partial?: string
  ordered?: Member[]
  buckets: Bucket[]
  summary: Bucket
  findings: Finding[]
  tables: TableActivity[]
  transactions: Transaction[]
  total: number
  untimed: number
}
export type DashboardResponse = {
  source_limit?: number
  snapshot: string
  range: Interval
  sources: Source[]
  panels: DashboardPanel[]
  members?: Member[]
  transactions?: Transaction[]
  more?: boolean
  ordered?: boolean
}
export async function readDashboard(request: DashboardRequest, signal?: AbortSignal): Promise<DashboardResponse> {
  const response = await fetch(apiUrl('/api/dashboard?request=' + encodeURIComponent(JSON.stringify(request))), {
    signal,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw Object.assign(new Error(body?.error || response.statusText), {
      status: response.status,
      sourceLimit: body?.limit ? body : undefined,
    })
  }
  return response.json()
}
