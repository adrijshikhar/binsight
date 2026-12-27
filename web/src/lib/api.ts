import { ExactInteger } from './types'
import type {
  AdapterInfo,
  Anomaly,
  BinlogFile,
  DiffResult,
  EventDetail,
  EventPage,
  FileMetrics,
  HexResult,
  Settings,
  Severity,
  StreamStatus,
  TableStat,
  Txn,
  TypeCount,
} from './types'

export function apiUrl(path: string): string {
  return `${(import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')}${path}`
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = signal ? await fetch(apiUrl(path), { signal }) : await fetch(apiUrl(path))
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error ?? res.statusText)
  }
  return res.json()
}

function parseDetail(rawJSON: string): EventDetail {
  const normalized = JSON.stringify(JSON.parse(rawJSON))
  let marker = '__binsight_integer__'
  while (normalized.includes(marker)) marker += '_'
  const protectedJSON = rawJSON.replace(/"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) => {
    if (token[0] === '"' || !/^-?\d+$/.test(token) || Number.isSafeInteger(Number(token))) return token
    return JSON.stringify(marker + token)
  })
  const detail = JSON.parse(protectedJSON, (_key, value: unknown) =>
    typeof value === 'string' && value.startsWith(marker) ? new ExactInteger(value.slice(marker.length)) : value,
  ) as EventDetail
  detail.rawJSON = rawJSON
  return detail
}

async function getDetail(path: string): Promise<EventDetail> {
  const res = await fetch(apiUrl(path))
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error(body.error ?? res.statusText)
  }
  return parseDetail(await res.text())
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
  events: (q: EventQuery, signal?: AbortSignal) => get<EventPage>(`/api/events?${eventQueryString(q)}`, signal),
  detail: (file: number, pos: number) => getDetail(`/api/events/${file}/${pos}`),
  hex: (file: number, pos: number, off = 0, len = 0) =>
    get<HexResult>(`/api/events/${file}/${pos}/hex?off=${off}&len=${len}`),
  diff: (file: number, pos: number) => get<DiffResult>(`/api/events/${file}/${pos}/diff`),
  typeCounts: (file: number) => get<TypeCount[]>(`/api/files/${file}/type-counts`),
  metrics: (file: number) => get<FileMetrics>(`/api/files/${file}/metrics`),
  txns: (file: number) => get<Txn[]>(`/api/txns?file=${file}`),
  tables: (file: number) => get<TableStat[]>(`/api/tables?file=${file}`),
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
