import { describe, expect, it } from 'vitest'
import { readEventViewState } from './investigation'

describe('event history state', () => {
  it('drops invalid untrusted anchors and inspector values', () => {
    expect(
      readEventViewState(
        {
          file: 1,
          grouped: false,
          sorting: [{ id: 'size', desc: true }],
          anchor: { pos: NaN, offset: Infinity },
          inspector: { pos: -1, tab: 'invented', byte: 2 },
          extra: 'bad',
        },
        1,
      ),
    ).toEqual({ file: 1, grouped: false, sorting: [{ id: 'size', desc: true }] })
    expect(readEventViewState({ file: 2, grouped: true, sorting: [] }, 1)).toBeUndefined()
  })
})
