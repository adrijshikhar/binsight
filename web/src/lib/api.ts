import type { EvidenceRef } from './dashboard'

import { parseExactJSON } from './format'
import { apiUrl } from './apiUrl'
import type {
  AdapterInfo,
  Anomaly,
  BinlogFile,
  DiffResult,
  EventDetail,
  EventPage,
  FileMetrics,
  FindingsResult,
  HexResult,
  Settings,
  Severity,
  StreamStatus,
  TableStat,
  Txn,
  TypeCount,
  EventRow,
} from './types'

function evidencePath(file: number, pos: number, ref?: EvidenceRef, suffix = '') {
  const path = '/api/events/' + (ref?.file_id ?? file) + '/' + (ref?.offset ?? pos) + suffix
  if (!ref) return path
  const { index_generation, index_revision, event_id } = ref
  return path + (suffix.includes('?') ? '&' : '?') + new URLSearchParams({ index_generation, index_revision, event_id })
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(apiUrl(path))
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error ?? res.statusText)
  }
  return res.json()
}

async function getDetail(path: string): Promise<EventDetail> {
  const res = await fetch(apiUrl(path))
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error ?? res.statusText)
  }
  const rawJSON = await res.text()
  const detail = parseExactJSON(rawJSON) as EventDetail
  detail.rawJSON = rawJSON
  return detail
}

export interface EventQuery {
  file: number
  type?: string // comma-separated for multi-select
  db?: string
  table?: string
  txn?: string | number // comma-separated ids for multi-select
  from_ts?: number
  to_ts?: number
  from_pos?: number
  to_pos?: number
  q?: string
  cursor?: number
  limit?: number
  tail?: number // >0: fetch the newest N events (live tail); server ignores cursor
}

export function eventQueryString(q: EventQuery): string {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) {
    if (v !== undefined && v !== '' && (v !== 0 || k === 'from_pos')) p.set(k, String(v))
  }
  if (!p.has('file')) p.set('file', String(q.file))
  return p.toString()
}

export const api = {
  files: () => get<BinlogFile[]>('/api/files'),
  events: (q: EventQuery) => get<EventPage>(`/api/events?${eventQueryString(q)}`),
  detail: (file: number, pos: number, ref?: EvidenceRef) => getDetail(evidencePath(file, pos, ref)),
  hex: (file: number, pos: number, off = 0, len = 0, ref?: EvidenceRef) =>
    get<HexResult>(evidencePath(file, pos, ref, `/hex?off=${off}&len=${len}`)),
  diff: (file: number, pos: number, ref?: EvidenceRef) => get<DiffResult>(evidencePath(file, pos, ref, '/diff')),
  typeCounts: (file: number) => get<TypeCount[]>(`/api/files/${file}/type-counts`),
  metrics: (file: number) => get<FileMetrics>(`/api/files/${file}/metrics`),
  txns: (file: number) => get<Txn[]>(`/api/txns?file=${file}`),
  tables: (file: number) => get<TableStat[]>(`/api/tables?file=${file}`),
  findings: (file: number) => get<FindingsResult>(`/api/anomalies?file=${file}&include_status=1`),
  anomalies: (file: number, severity?: Severity | '') =>
    get<Anomaly[]>(`/api/anomalies?file=${file}${severity ? `&severity=${severity}` : ''}`),
  detect: async (file: number): Promise<void> => {
    const res = await fetch(apiUrl(`/api/files/${file}/detect`), { method: 'POST' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(body.error ?? res.statusText)
    }
  },
  settings: () => get<Settings>('/api/settings'),
  adapters: () => get<AdapterInfo[]>('/api/adapters'),
  saveSettings: async (s: Settings): Promise<Settings> => {
    const res = await fetch(apiUrl('/api/settings'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(s),
    })
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(body.error ?? res.statusText)
    }
    return res.json()
  },
  rescan: async (): Promise<void> => {
    const res = await fetch(apiUrl('/api/rescan'), { method: 'POST' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(body.error ?? res.statusText)
    }
  },
  reindex: async (file: number): Promise<void> => {
    const res = await fetch(apiUrl(`/api/files/${file}/reindex`), { method: 'POST' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(body.error ?? res.statusText)
    }
  },
  streamStatus: () => get<StreamStatus>('/api/stream/status'),
  restartStreamFromCurrent: async (): Promise<void> => {
    const res = await fetch(apiUrl('/api/stream/restart-from-current'), { method: 'POST' })
    if (!res.ok) {
      const body = await res.json().catch(() => ({ error: res.statusText }))
      throw new Error(body.error ?? res.statusText)
    }
  },
}

export async function lookupTableMap(
  fileId: number,
  db: string,
  table: string,
  count: number,
  before?: number,
  tableId?: number,
): Promise<{ names: string[] | null; pos: number } | null> {
  if (!db || !table || (before != null && before <= 0) || !count) return null
  const page = await api.events({
    file: fileId,
    type: 'TABLE_MAP',
    db,
    table,
    ...(before != null ? { to_pos: before - 1 } : {}),
    tail: 1,
  })
  const map = page.events?.[0]
  if (
    !map ||
    map.file_id !== fileId ||
    (before != null && map.pos >= before) ||
    map.db_name !== db ||
    map.table_name !== table
  )
    return null
  if (tableId != null && map.table_id !== tableId) return null
  const detail = await api.detail(fileId, map.pos)
  const decoded = detail.decoded
  if (!decoded || decoded.db !== db || decoded.table !== table || (tableId != null && decoded.table_id !== tableId))
    return null
  const names = decoded.column_names
  return {
    names: names?.length === count && names.every((name) => typeof name === 'string' && name.length > 0) ? names : null,
    pos: map.pos,
  }
}

export function lookupColumnNames(fileId: number, event: EventRow, count: number) {
  return lookupTableMap(fileId, event.db_name ?? '', event.table_name ?? '', count, event.pos, event.table_id)
}
