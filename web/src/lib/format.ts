import { ExactInteger, type Txn } from './types'

// fmtBytes renders a byte count with a space before a scaled unit,
// e.g. 75 → "75 B", 1536 → "1.5 KB", 3221225 → "3.1 MB".
export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

export function transactionOrdinals(transactions: readonly Txn[], fileId: number): ReadonlyMap<number, number> {
  const ordered = transactions
    .filter((txn) => txn.file_id === fileId)
    .sort((a, b) => a.start_pos - b.start_pos || a.id - b.id)
  return new Map(ordered.map((txn, index) => [txn.id, index + 1]))
}

/** Preserve integers outside JavaScript's safe range when reading raw decoder evidence. */
export function parseExactJSON(raw: string): unknown {
  const parsed = JSON.parse(raw)
  const normalized = JSON.stringify(parsed)
  let marker = '__binsight_integer__'
  while (normalized.includes(marker)) marker += '_'
  const protectedJSON = raw.replace(/"(?:[^"\\]|\\.)*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/g, (token) => {
    if (token[0] === '"' || !/^-?\d+$/.test(token) || Number.isSafeInteger(Number(token))) return token
    return JSON.stringify(marker + token)
  })
  return JSON.parse(protectedJSON, (_key, value: unknown) =>
    typeof value === 'string' && value.startsWith(marker) ? new ExactInteger(value.slice(marker.length)) : value,
  )
}
