import { createContext, useContext, useEffect, useRef } from 'react'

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

export type IndexNotification = { type: 'index_done' | 'anomalies_done' | 'reconcile'; file_id: number }
type Listener = (event: IndexNotification) => void

export function createIndexEventBus() {
  const listeners = new Map<number, Set<Listener>>()
  return {
    subscribe(fileId: number, callback: Listener) {
      const group = listeners.get(fileId) ?? new Set<Listener>()
      group.add(callback)
      listeners.set(fileId, group)
      return () => {
        group.delete(callback)
        if (!group.size) listeners.delete(fileId)
      }
    },
    publish(event: { type: string; file_id: number }) {
      if (event.type !== 'index_done' && event.type !== 'anomalies_done') return
      const type = event.type
      listeners.get(event.file_id)?.forEach((callback) => callback({ type, file_id: event.file_id }))
    },
    reconcile() {
      listeners.forEach((group, fileId) => group.forEach((callback) => callback({ type: 'reconcile', file_id: fileId })))
    },
  }
}

export const IndexEventBusContext = createContext<ReturnType<typeof createIndexEventBus> | null>(null)

export function useIndexEvents(fileId: number, callback: Listener) {
  const bus = useContext(IndexEventBusContext)
  const latest = useRef({ fileId, callback })
  latest.current = { fileId, callback }
  useEffect(() => bus?.subscribe(fileId, (event) => {
    if (latest.current.fileId === event.file_id) latest.current.callback(event)
  }), [bus, fileId])
}
