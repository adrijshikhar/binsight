import { describe, it, expect, vi } from 'vitest'
import {
  clampWidth,
  clampDrawerWidth,
  parsePrefs,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  DRAWER_MIN_WIDTH,
  DRAWER_MAX_WIDTH,
  DRAWER_DEFAULT_WIDTH,
  loadPrefs,
  savePrefs,
  loadDrawerWidth,
  saveDrawerWidth,
  resolvePaneWidths,
} from './sidebarPrefs'

it('constrains panes to the container and restores preferred widths on growth', () => {
  const prefs = { collapsed: false, width: 300 }
  expect(resolvePaneWidths(1024, prefs, 700, true)).toEqual({ sidebar: 48, drawer: 456, collapsed: true })
  expect(resolvePaneWidths(1280, prefs, 700, true)).toEqual({ sidebar: 300, drawer: 460, collapsed: false })
  expect(resolvePaneWidths(1920, prefs, 700, true)).toEqual({ sidebar: 300, drawer: 700, collapsed: false })
  expect(resolvePaneWidths(1024, { ...prefs, collapsed: true }, 700, true)).toEqual({ sidebar: 48, drawer: 456, collapsed: true })
  expect(resolvePaneWidths(700, prefs, 700, false)).toEqual({ sidebar: 180, drawer: 0, collapsed: false })
})

it('uses defaults and ignores writes when storage is blocked', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('blocked') } })
    expect(loadPrefs()).toEqual({ collapsed: false, width: SIDEBAR_DEFAULT_WIDTH })
    expect(loadDrawerWidth()).toBe(DRAWER_DEFAULT_WIDTH)
    expect(() => savePrefs({ collapsed: true, width: 250 })).not.toThrow()
    expect(() => saveDrawerWidth(600)).not.toThrow()
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem: vi.fn(() => { throw new Error('blocked') }),
      setItem: vi.fn(() => { throw new Error('blocked') }),
    } })
    expect(loadPrefs()).toEqual({ collapsed: false, width: SIDEBAR_DEFAULT_WIDTH })
    expect(loadDrawerWidth()).toBe(DRAWER_DEFAULT_WIDTH)
    expect(() => savePrefs({ collapsed: true, width: 250 })).not.toThrow()
    expect(() => saveDrawerWidth(600)).not.toThrow()
  } finally {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
  }
})

describe('clampWidth', () => {
  it('keeps in-range widths (rounded)', () => {
    expect(clampWidth(240)).toBe(240)
    expect(clampWidth(240.6)).toBe(241)
  })

  it('clamps below min and above max', () => {
    expect(clampWidth(10)).toBe(SIDEBAR_MIN_WIDTH)
    expect(clampWidth(9999)).toBe(SIDEBAR_MAX_WIDTH)
  })

  it('falls back to default on non-finite input', () => {
    expect(clampWidth(NaN)).toBe(SIDEBAR_DEFAULT_WIDTH)
    expect(clampWidth(Infinity)).toBe(SIDEBAR_DEFAULT_WIDTH)
  })
})

describe('clampDrawerWidth', () => {
  it('keeps in-range widths (rounded)', () => {
    expect(clampDrawerWidth(640)).toBe(640)
    expect(clampDrawerWidth(639.4)).toBe(639)
  })

  it('clamps below min and above max', () => {
    expect(clampDrawerWidth(100)).toBe(DRAWER_MIN_WIDTH)
    expect(clampDrawerWidth(9999)).toBe(DRAWER_MAX_WIDTH)
  })

  it('falls back to default on non-finite input', () => {
    expect(clampDrawerWidth(NaN)).toBe(DRAWER_DEFAULT_WIDTH)
  })
})

describe('parsePrefs', () => {
  it('returns defaults when storage is empty', () => {
    expect(parsePrefs(null, null)).toEqual({ collapsed: false, width: SIDEBAR_DEFAULT_WIDTH })
  })

  it('reads collapsed only for the exact string "true"', () => {
    expect(parsePrefs('true', null).collapsed).toBe(true)
    expect(parsePrefs('false', null).collapsed).toBe(false)
    expect(parsePrefs('1', null).collapsed).toBe(false)
  })

  it('clamps a persisted out-of-range width', () => {
    expect(parsePrefs(null, '99999').width).toBe(SIDEBAR_MAX_WIDTH)
    expect(parsePrefs(null, '5').width).toBe(SIDEBAR_MIN_WIDTH)
  })

  it('falls back to default width on garbage', () => {
    expect(parsePrefs(null, 'abc').width).toBe(SIDEBAR_DEFAULT_WIDTH)
  })
})
