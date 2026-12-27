import { describe, expect, it, vi } from 'vitest'
import { clickable, clickableRow } from './a11y'

describe('keyboard activation helpers', () => {
  it.each([clickable, clickableRow])('marks controls for centralized cursor styling', (helper) => {
    const activate = vi.fn()
    const props = helper(activate)
    expect(props['data-clickable']).toBe(true)
    expect(props).not.toHaveProperty('style')
    props.onKeyDown({ key: 'Enter', preventDefault: vi.fn() } as never)
    expect(activate).toHaveBeenCalledOnce()
  })
})
