import type { SortingState } from '@tanstack/react-table'

export type EventViewState = {
  file: number
  grouped: boolean
  sorting: SortingState
  anchor?: { pos: number; offset: number }
  inspector?: { pos: number; tab: 'details' | 'diff' | 'hex' | 'json'; byte?: number }
}

export function readEventViewState(value: unknown, file: number): EventViewState | undefined {
  if (!value || typeof value !== 'object') return undefined
  const candidate = value as Partial<EventViewState>
  if (candidate.file !== file || typeof candidate.grouped !== 'boolean' || !Array.isArray(candidate.sorting))
    return undefined
  const sorting = candidate.sorting
    .filter((item) => item && ['pos', 'ts', 'rows', 'size'].includes(item.id) && typeof item.desc === 'boolean')
    .slice(0, 1)
    .map(({ id, desc }) => ({ id, desc }))
  const result: EventViewState = { file, grouped: candidate.grouped, sorting }
  const anchor = candidate.anchor
  if (anchor && Number.isSafeInteger(anchor.pos) && anchor.pos >= 0 && Number.isFinite(anchor.offset)) {
    result.anchor = { pos: anchor.pos, offset: anchor.offset }
  }
  const inspector = candidate.inspector
  if (
    inspector &&
    Number.isSafeInteger(inspector.pos) &&
    inspector.pos >= 0 &&
    ['details', 'diff', 'hex', 'json'].includes(inspector.tab)
  ) {
    result.inspector = { pos: inspector.pos, tab: inspector.tab }
    if (Number.isSafeInteger(inspector.byte) && inspector.byte! >= inspector.pos) result.inspector.byte = inspector.byte
  }
  return result
}
