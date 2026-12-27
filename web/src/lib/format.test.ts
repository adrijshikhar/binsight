import { describe, expect, it } from 'vitest'
import { fmtBytes, fmtDuration, fmtInt, fmtTimestamp } from './format'

describe('display formatters', () => {
  it('preserves zero and distinguishes missing values', () => {
    expect(fmtBytes(0)).toBe('0\u00a0B')
    expect(fmtBytes(undefined)).toBe('-')
    expect(fmtInt(0)).toBe('0')
    expect(fmtInt(null)).toBe('-')
    expect(fmtDuration(0)).toBe('0\u00a0s')
    expect(fmtDuration(undefined)).toBe('-')
    expect(fmtDuration(3661)).toBe('1\u00a0h 1\u00a0m 1\u00a0s')
    expect(fmtDuration(60)).toBe('1\u00a0m 0\u00a0s')
  })
  it('uses decimal byte units at boundaries', () => {
    expect(fmtBytes(999)).toBe('999\u00a0B')
    expect(fmtBytes(1000)).toBe('1.0\u00a0KB')
    expect(fmtBytes(1_000_000)).toBe('1.0\u00a0MB')
    expect(fmtBytes(1_000_000_000)).toBe('1.0\u00a0GB')
  })
  it('formats timestamps using the chosen timezone', () => {
    const ts = 1704067200
    expect(fmtTimestamp(ts, 'utc')).toBe(new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' }).format(ts * 1000))
    expect(fmtTimestamp(ts, 'local')).toBe(new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium' }).format(ts * 1000))
    expect(fmtTimestamp(undefined)).toBe('-')
    expect(fmtTimestamp(ts, 'legacy' as 'utc')).toBe(fmtTimestamp(ts, 'utc'))
  })
})
