import { useSyncExternalStore } from 'react'

export const SHORTCUT_COMMANDS = [
  { id: 'search', label: 'Search event summaries', scope: 'Events', defaultKey: '/' },
  { id: 'next-event', label: 'Select next event', scope: 'Events', defaultKey: 'j' },
  { id: 'previous-event', label: 'Select previous event', scope: 'Events', defaultKey: 'k' },
  { id: 'toggle-grouping', label: 'Switch between grouped and flat rows', scope: 'Events', defaultKey: 't' },
  { id: 'help', label: 'Open Help', scope: 'Workspace', defaultKey: '?' },
] as const

export type ShortcutId = (typeof SHORTCUT_COMMANDS)[number]['id']
export type ShortcutBindings = Record<ShortcutId, string | null>

export const DEFAULT_SHORTCUT_BINDINGS = Object.fromEntries(
  SHORTCUT_COMMANDS.map(({ id, defaultKey }) => [id, defaultKey]),
) as ShortcutBindings

export const SHORTCUT_STORAGE_KEY = 'binsight-shortcuts'
const CHANGE_EVENT = 'binsight-shortcuts-change'

export function formatShortcut(key: string | null | undefined) {
  return key?.toUpperCase() || 'Unassigned'
}

export function shortcutConflict(bindings: ShortcutBindings, id: ShortcutId, key: string) {
  if (!/^[!-~]$/.test(key)) return 'Choose one letter, digit or punctuation key. Navigation keys are reserved.'
  const other = SHORTCUT_COMMANDS.find((command) => command.id !== id && bindings[command.id] === key.toLowerCase())
  if (other) return `${formatShortcut(key)} is assigned to ${other.label}. Choose a different key.`
}

export function hasShortcutModifiers(event: KeyboardEvent) {
  return event.ctrlKey || event.altKey || event.metaKey || (event.shiftKey && /^[a-z]$/i.test(event.key))
}

export function getShortcutCommand(event: KeyboardEvent, bindings: ShortcutBindings): ShortcutId | undefined {
  if (event.defaultPrevented || event.isComposing || hasShortcutModifiers(event)) return
  if (
    event.target instanceof Element &&
    event.target.closest(
      'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"]',
    )
  )
    return
  const key = event.key.toLowerCase()
  return SHORTCUT_COMMANDS.find(({ id }) => bindings[id] === key)?.id
}

let previousStoredValue: string | null | undefined
let activeBindings = DEFAULT_SHORTCUT_BINDINGS

function readBindings(): ShortcutBindings {
  try {
    const raw = localStorage.getItem(SHORTCUT_STORAGE_KEY)
    if (raw === previousStoredValue) return activeBindings
    previousStoredValue = raw
    activeBindings = DEFAULT_SHORTCUT_BINDINGS
    if (!raw) return activeBindings
    const values: unknown = JSON.parse(raw)
    if (typeof values !== 'object' || values === null) return activeBindings
    const proposed = { ...DEFAULT_SHORTCUT_BINDINGS }
    for (const { id } of SHORTCUT_COMMANDS) {
      const key = (values as Record<string, unknown>)[id]
      if (key === null || (typeof key === 'string' && /^[!-~]$/.test(key))) {
        proposed[id] = key?.toLowerCase() ?? null
      }
    }
    if (SHORTCUT_COMMANDS.every(({ id }) => proposed[id] === null || !shortcutConflict(proposed, id, proposed[id]))) {
      activeBindings = proposed
    }
  } catch {
    // Malformed or blocked preferences leave the current usable bindings.
  }
  return activeBindings
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key === SHORTCUT_STORAGE_KEY || event.key === null) listener()
  }
  window.addEventListener('storage', onStorage)
  window.addEventListener(CHANGE_EVENT, listener)
  return () => {
    window.removeEventListener('storage', onStorage)
    window.removeEventListener(CHANGE_EVENT, listener)
  }
}

export function useShortcutBindings() {
  return useSyncExternalStore(subscribe, readBindings, () => DEFAULT_SHORTCUT_BINDINGS)
}

export function setShortcutBindings(bindings: ShortcutBindings) {
  readBindings()
  activeBindings = bindings
  try {
    previousStoredValue = JSON.stringify(bindings)
    localStorage.setItem(SHORTCUT_STORAGE_KEY, previousStoredValue)
  } catch {
    // The preferences still apply within this session.
    try {
      previousStoredValue = localStorage.getItem(SHORTCUT_STORAGE_KEY)
    } catch {}
  }
  window.dispatchEvent(new Event(CHANGE_EVENT))
}
