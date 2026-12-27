import { describe, expect, it } from 'vitest'
import { DEFAULT_SHORTCUT_BINDINGS, getShortcutCommand, shortcutConflict } from './shortcuts'

describe('shortcuts', () => {
  it('resolves edited and unassigned commands from the same bindings', () => {
    const bindings = { ...DEFAULT_SHORTCUT_BINDINGS, 'next-event': 'n', help: null }
    expect(getShortcutCommand(new KeyboardEvent('keydown', { key: 'n' }), bindings)).toBe('next-event')
    expect(getShortcutCommand(new KeyboardEvent('keydown', { key: 'j' }), bindings)).toBeUndefined()
    expect(getShortcutCommand(new KeyboardEvent('keydown', { key: '?', shiftKey: true }), bindings)).toBeUndefined()
    expect(
      getShortcutCommand(new KeyboardEvent('keydown', { key: '?', shiftKey: true }), DEFAULT_SHORTCUT_BINDINGS),
    ).toBe('help')
    expect(
      getShortcutCommand(new KeyboardEvent('keydown', { key: ':', shiftKey: true }), {
        ...bindings,
        'next-event': ':',
      }),
    ).toBe('next-event')
    expect(getShortcutCommand(new KeyboardEvent('keydown', { key: 'N', shiftKey: true }), bindings)).toBeUndefined()
  })

  it('leaves editable controls, composition, and modifier combinations alone', () => {
    const input = document.createElement('input')
    const event = new KeyboardEvent('keydown', { key: 'j' })
    input.dispatchEvent(event)
    expect(getShortcutCommand(event, DEFAULT_SHORTCUT_BINDINGS)).toBeUndefined()
    expect(
      getShortcutCommand(new KeyboardEvent('keydown', { key: 'j', metaKey: true }), DEFAULT_SHORTCUT_BINDINGS),
    ).toBeUndefined()
    expect(
      getShortcutCommand(new KeyboardEvent('keydown', { key: 'j', isComposing: true }), DEFAULT_SHORTCUT_BINDINGS),
    ).toBeUndefined()
  })

  it('identifies conflicts across event and workspace scopes', () => {
    expect(shortcutConflict(DEFAULT_SHORTCUT_BINDINGS, 'help', 'j')).toContain('Select next event')
    expect(shortcutConflict(DEFAULT_SHORTCUT_BINDINGS, 'next-event', 'n')).toBeUndefined()
    expect(shortcutConflict(DEFAULT_SHORTCUT_BINDINGS, 'help', 'Escape')).toMatch(/reserved/i)
  })
})
