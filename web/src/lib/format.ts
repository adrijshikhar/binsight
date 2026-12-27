const integers = new Intl.NumberFormat()
const scaled = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
const timestamps = {
  utc: new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' }),
  local: new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }),
}

export function fmtInt(n: number | null | undefined): string {
  return n == null ? '-' : integers.format(n)
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '-'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = n
  let unit = 0
  while (Math.abs(value) >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit++
  }
  return `${(unit ? scaled : integers).format(value)}\u00a0${units[unit]}`
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds == null) return '-'
  if (seconds < 0) return `-${fmtDuration(-seconds)}`
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const parts = hours ? [`${integers.format(hours)}\u00a0h`] : []
  if (hours || minutes) parts.push(`${integers.format(minutes)}\u00a0m`)
  parts.push(`${integers.format(seconds % 60)}\u00a0s`)
  return parts.join(' ')
}

export function fmtTimestamp(seconds: number | null | undefined, timezone: 'utc' | 'local' = 'utc'): string {
  if (seconds == null) return '-'
  return timestamps[timezone === 'local' ? 'local' : 'utc'].format(seconds * 1000)
}
