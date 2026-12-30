import React, { createContext, useContext, useEffect, useLayoutEffect, useState } from 'react'

type Theme = 'dark' | 'midnight' | 'light'
export type ThemePreference = Theme | 'auto'
export type DensityPreference = 'standard' | 'compact'

export interface ColorSchemeContextValue {
  preference: ThemePreference
  resolved: Theme
  setPreference: (val: ThemePreference) => void
  setThemePreview: (val: ThemePreference | null) => void
  densityPreference: DensityPreference
  setDensityPreference: (val: DensityPreference) => void
}

const STORAGE_KEY = 'binsight-theme'
const LEGACY_STORAGE_KEY = 'mantine-color-scheme-value'
const DENSITY_STORAGE_KEY = 'binsight-density'

export function getSystemScheme(): 'dark' | 'light' {
  if (typeof window === 'undefined' || !window.matchMedia) return 'dark'
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  } catch {
    return 'dark'
  }
}

export function getStoredPreference(): ThemePreference {
  try {
    const val = localStorage.getItem(STORAGE_KEY) ?? localStorage.getItem(LEGACY_STORAGE_KEY)
    if (val === 'dark' || val === 'midnight' || val === 'light' || val === 'auto') return val
  } catch {
    // blocked or unavailable storage
  }
  return 'dark'
}

function getStoredDensity(): DensityPreference {
  try {
    if (localStorage.getItem(DENSITY_STORAGE_KEY) === 'compact') return 'compact'
  } catch {
    // blocked or unavailable storage
  }
  return 'standard'
}

export function resolveScheme(pref: ThemePreference): Theme {
  if (pref === 'auto') return getSystemScheme()
  return pref
}

export function applySchemeToDOM(resolved: Theme) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.setAttribute('data-theme', resolved)
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', resolved === 'light' ? 'light' : 'dark')
  document
    .querySelector('meta[name="theme-color"]')
    ?.setAttribute('content', resolved === 'midnight' ? '#010102' : resolved === 'dark' ? '#141516' : '#f5f7fb')
  root.classList.toggle('dark', resolved !== 'light')
}

// Initial script application before React mounts to prevent flash
export function applyInitialScheme(): { preference: ThemePreference; resolved: Theme } {
  const preference = getStoredPreference()
  const resolved = resolveScheme(preference)
  applySchemeToDOM(resolved)
  return { preference, resolved }
}

const ColorSchemeContext = createContext<ColorSchemeContextValue>({
  preference: 'dark',
  resolved: 'dark',
  setPreference: () => {},
  setThemePreview: () => {},
  densityPreference: 'standard',
  setDensityPreference: () => {},
})

export function ColorSchemeProvider({ children }: { children: React.ReactNode }) {
  const [preference, setPrefState] = useState<ThemePreference>(() => getStoredPreference())
  const [themePreview, setThemePreview] = useState<ThemePreference | null>(null)
  const [densityPreference, setDensityState] = useState(getStoredDensity)
  const [systemScheme, setSystemScheme] = useState<'dark' | 'light'>(() => getSystemScheme())

  const activePreference = themePreview ?? preference
  const resolved = activePreference === 'auto' ? systemScheme : activePreference

  const setPreference = (newPref: ThemePreference) => {
    setPrefState(newPref)
    try {
      localStorage.setItem(STORAGE_KEY, newPref)
      localStorage.setItem(LEGACY_STORAGE_KEY, newPref === 'midnight' ? 'dark' : newPref)
    } catch {
      // ignore
    }
  }

  const setDensityPreference = (density: DensityPreference) => {
    setDensityState(density)
    try {
      localStorage.setItem(DENSITY_STORAGE_KEY, density)
    } catch {
      // Density remains available for this session.
    }
  }

  useLayoutEffect(() => {
    applySchemeToDOM(resolved)
  }, [resolved])

  useLayoutEffect(() => {
    document.documentElement.dataset.workspaceDensity = densityPreference
  }, [densityPreference])

  // Listen to matchMedia changes for auto mode
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    let mq: MediaQueryList
    try {
      mq = window.matchMedia('(prefers-color-scheme: dark)')
    } catch {
      return
    }
    const handler = (e: MediaQueryListEvent) => {
      setSystemScheme(e.matches ? 'dark' : 'light')
    }
    if (mq.addEventListener) {
      mq.addEventListener('change', handler)
      return () => mq.removeEventListener('change', handler)
    } else if (mq.addListener) {
      mq.addListener(handler)
      return () => mq.removeListener(handler)
    }
  }, [])

  // Listen to cross-tab storage changes
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === STORAGE_KEY || e.key === LEGACY_STORAGE_KEY || e.key === null) setPrefState(getStoredPreference())
      if (e.key === DENSITY_STORAGE_KEY || e.key === null) setDensityState(getStoredDensity())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  return (
    <ColorSchemeContext.Provider
      value={{ preference, resolved, setPreference, setThemePreview, densityPreference, setDensityPreference }}
    >
      {children}
    </ColorSchemeContext.Provider>
  )
}

export function useColorScheme(): ColorSchemeContextValue {
  return useContext(ColorSchemeContext)
}
