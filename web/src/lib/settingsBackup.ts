import type { Settings } from './types'

export const TIMEZONES = { utc: 'UTC', local: 'Local' }
export const STREAM_FLAVORS = { mysql: 'MySQL', mariadb: 'MariaDB' }
export const THRESHOLD_LABELS = {
  txn_bytes: 'Bytes per transaction',
  txn_rows: 'Rows per transaction',
  txn_seconds: 'Seconds per transaction',
  event_rows: 'Rows per event',
} satisfies Record<keyof Settings['anomaly'], string>

type NullableFields<T, K extends keyof T = keyof T> = Omit<T, K> & { [P in K]: T[P] | null }

export type SettingsDraft = Omit<Settings, 'page_size' | 'anomaly' | 'stream'> & {
  page_size: number | null
  anomaly: NullableFields<Settings['anomaly']>
  stream: NullableFields<Settings['stream'], 'port' | 'server_id' | 'max_spool_bytes'>
}

export function mergeSettingsBackup(saved: Settings, draft: SettingsDraft, incoming: Settings): SettingsDraft {
  // Local edits take precedence while a backup supplies values for untouched fields.
  function pick<T>(base: T, edited: T, imported: T): T {
    return JSON.stringify(base) === JSON.stringify(edited) ? imported : edited
  }
  return {
    ...draft,
    page_size: pick(saved.page_size, draft.page_size, incoming.page_size),
    timezone: pick(saved.timezone, draft.timezone, incoming.timezone),
    roles: {
      indexer: pick(saved.roles.indexer, draft.roles.indexer, incoming.roles.indexer),
      detail: pick(saved.roles.detail, draft.roles.detail, incoming.roles.detail),
      diff: pick(saved.roles.diff, draft.roles.diff, incoming.roles.diff),
    },
    anomaly: {
      txn_bytes: pick(saved.anomaly.txn_bytes, draft.anomaly.txn_bytes, incoming.anomaly.txn_bytes),
      txn_rows: pick(saved.anomaly.txn_rows, draft.anomaly.txn_rows, incoming.anomaly.txn_rows),
      txn_seconds: pick(saved.anomaly.txn_seconds, draft.anomaly.txn_seconds, incoming.anomaly.txn_seconds),
      event_rows: pick(saved.anomaly.event_rows, draft.anomaly.event_rows, incoming.anomaly.event_rows),
    },
    stream: {
      ...draft.stream,
      enabled: pick(saved.stream.enabled, draft.stream.enabled, incoming.stream.enabled),
      host: pick(saved.stream.host, draft.stream.host, incoming.stream.host),
      port: pick(saved.stream.port, draft.stream.port, incoming.stream.port),
      user: pick(saved.stream.user, draft.stream.user, incoming.stream.user),
      flavor: pick(saved.stream.flavor, draft.stream.flavor, incoming.stream.flavor),
      server_id: pick(saved.stream.server_id, draft.stream.server_id, incoming.stream.server_id),
      max_spool_bytes: pick(
        saved.stream.max_spool_bytes,
        draft.stream.max_spool_bytes,
        incoming.stream.max_spool_bytes,
      ),
    },
  }
}

export function settingsChanges(saved: Settings, draft: SettingsDraft) {
  type Value = string | number | boolean | null
  const fields: [string, Value, Value][] = [
    ['Display / Page size', saved.page_size, draft.page_size],
    ['Display / Timezone', TIMEZONES[saved.timezone], TIMEZONES[draft.timezone]],
    ['Adapters / Indexer', saved.roles.indexer, draft.roles.indexer],
    ['Adapters / Event details', saved.roles.detail, draft.roles.detail],
    ['Streaming / Enabled', saved.stream.enabled, draft.stream.enabled],
    ['Streaming / Host', saved.stream.host, draft.stream.host],
    ['Streaming / Port', saved.stream.port, draft.stream.port],
    ['Streaming / User', saved.stream.user, draft.stream.user],
    ['Streaming / Flavor', STREAM_FLAVORS[saved.stream.flavor], STREAM_FLAVORS[draft.stream.flavor]],
    ['Streaming / Server ID', saved.stream.server_id, draft.stream.server_id],
    ['Streaming / Maximum spool bytes', saved.stream.max_spool_bytes, draft.stream.max_spool_bytes],
  ]
  for (const key of Object.keys(THRESHOLD_LABELS) as (keyof Settings['anomaly'])[]) {
    const before = saved.anomaly[key]
    const after = draft.anomaly[key]
    fields.push([
      `Anomalies / ${THRESHOLD_LABELS[key]}`,
      before === 0 ? 'Default (0)' : before,
      after === 0 ? 'Default (0)' : after,
    ])
  }
  const removed = saved.roles.diff.filter((name) => !draft.roles.diff.includes(name))
  const added = draft.roles.diff.filter((name) => !saved.roles.diff.includes(name))
  for (const name of removed) fields.push(['Adapters / Compare with', name, ''])
  for (const name of added) fields.push(['Adapters / Compare with', '', name])
  if (!added.length && !removed.length) {
    fields.push(['Adapters / Comparison order', saved.roles.diff.join(', '), draft.roles.diff.join(', ')])
  }
  function display(value: Value): string {
    if (value === null) return 'Needs correction'
    if (value === '') return 'Unset'
    if (typeof value === 'boolean') return value ? 'On' : 'Off'
    return value.toLocaleString()
  }
  return fields
    .filter(([, before, after]) => before !== after)
    .map(([label, before, after]) => ({
      label,
      before: display(before),
      after: display(after),
      kind: before === '' ? 'Added' : after === '' ? 'Removed' : 'Changed',
    }))
}
