import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from './api'
import type { Settings } from './types'

type DisplayPreferences = Pick<Settings, 'timezone' | 'page_size'>
const defaults: DisplayPreferences = { timezone: 'utc', page_size: 500 }

type SettingsSource = { settings: Settings | null; error: string; setSettings: (settings: Settings) => void; retry: () => void }
const SettingsContext = createContext<SettingsSource | null>(null)

export function DisplayPreferencesProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState('')
  const request = useRef<Promise<Settings> | null>(null)
  const load = () => {
    setError('')
    request.current ??= api.settings()
    request.current.then(setSettings).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }
  const retry = () => { request.current = null; load() }
  useEffect(() => { load() }, [])
  return <SettingsContext.Provider value={{ settings, error, setSettings, retry }}>{children}</SettingsContext.Provider>
}

export function useSettingsSource() {
  return useContext(SettingsContext)
}

export function useDisplayPreferences(): DisplayPreferences & { ready: boolean } {
  const source = useSettingsSource()
  return { ...(source?.settings ?? defaults), ready: !source || !!source.settings || !!source.error }
}
