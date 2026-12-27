import { describe, expect, it } from 'vitest'
import { buildUrlState, parseUrlState, pushUrlState, writeUrlState } from './url'

describe('investigation URLs', () => {
  it('round-trips a valid findings severity and ignores unknown values', () => {
    expect(parseUrlState(buildUrlState({ file: 1, tab: 'anomalies', severity: 'high' })).severity).toBe('high')
    expect(parseUrlState('?file=1&severity=unknown').severity).toBeUndefined()
  })
  it('preserves entry metadata and hash when replacing, and retains the hash when pushing', () => {
    history.replaceState({ binsightChart: 12 }, '', '/?file=1#focus')
    writeUrlState({ file: 1, tab: 'events' })
    expect(history.state).toEqual({ binsightChart: 12 })
    expect(location.hash).toBe('#focus')
    pushUrlState({ file: 1, tab: 'tables' })
    expect(location.hash).toBe('#focus')
    expect(history.state).toBeNull()
  })
})
