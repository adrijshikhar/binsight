import type { StreamStatus } from './types'
import { createContext, useContext } from 'react'

// IndexEvent is the parsed payload of an SSE message from /api/stream. `seq` is
// a monotonic counter so consumers re-run effects even on repeated (type,file)
// pairs.
export interface IndexEvent {
  type: string
  file_id: number
  seq: number
}

export const SSEContext = createContext<IndexEvent | null>(null)

export function useIndexEvent(): IndexEvent | null {
  return useContext(SSEContext)
}

// Stream offsets change on every write. Only the sidebar needs to subscribe.
export function createStreamStore() {
  let status: StreamStatus | undefined
  const listeners = new Set<() => void>()
  return {
    getSnapshot: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    publish(next: StreamStatus) {
      if (status?.state === next.state && status.file === next.file && status.pos === next.pos) return
      status = next
      listeners.forEach((listener) => listener())
    },
  }
}
