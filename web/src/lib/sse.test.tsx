import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { createIndexEventBus, IndexEventBusContext, useIndexEvents } from './sse'

describe('scoped index subscriptions', () => {
  it('routes repeated completion and reconciliation only to the matching file, and unsubscribes', () => {
    const bus = createIndexEventBus()
    const one = vi.fn()
    const two = vi.fn()
    function Probe({ file, callback }: { file: number; callback: typeof one }) {
      useIndexEvents(file, callback)
      return null
    }
    const view = render(<IndexEventBusContext.Provider value={bus}><Probe file={1} callback={one} /><Probe file={2} callback={two} /></IndexEventBusContext.Provider>)
    bus.publish({ type: 'index_progress', file_id: 1 })
    bus.publish({ type: 'index_done', file_id: 2 })
    bus.publish({ type: 'index_done', file_id: 1 })
    bus.publish({ type: 'index_done', file_id: 1 })
    bus.reconcile()
    expect(one.mock.calls.map(([event]) => event.type)).toEqual(['index_done', 'index_done', 'reconcile'])
    expect(two.mock.calls.map(([event]) => event.type)).toEqual(['index_done', 'reconcile'])
    view.unmount()
    bus.reconcile()
    expect(one).toHaveBeenCalledTimes(3)
  })
})
