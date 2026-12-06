import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import { Tabs, TabsList, TabsTab } from '@/components/ui/tabs'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { Dialog, DialogPopup, DialogTitle, DialogHeader, DialogPanel } from '@/components/ui/dialog'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { IconAlertTriangle, IconArrowLeft, IconBinary, IconDatabase, IconSettings } from '@tabler/icons-react'
import { api, apiUrl } from './lib/api'
import type { Anomaly, BinlogFile, EventRow, Severity, StreamStatus } from './lib/types'
import Sidebar from './components/Sidebar'
import OverviewView from './views/OverviewView'
import { readUrlState, writeUrlState, pushUrlState, type UrlState } from './lib/url'
import { emptyFilters, type Filters } from './components/FilterBar'
import { IndexEventBusContext, createIndexEventBus } from './lib/sse'
import {
  loadPrefs,
  savePrefs,
  clampWidth,
  loadDrawerWidth,
  saveDrawerWidth,
  clampDrawerWidth,
  resolvePaneWidths,
} from './lib/sidebarPrefs'
const EventsView = lazy(() => import('./views/EventsView'))
const TxnsView = lazy(() => import('./views/TxnsView'))
const TablesView = lazy(() => import('./views/TablesView'))
const AnomaliesView = lazy(() => import('./views/AnomaliesView'))
const SchemaView = lazy(() => import('./views/SchemaView'))
const SettingsView = lazy(() => import('./views/SettingsView'))
const ArchitectureView = lazy(() => import('./views/ArchitectureView'))
const Drawer = lazy(() => import('./components/Drawer'))
const Agentation = import.meta.env.DEV && import.meta.env.MODE !== 'test'
  ? lazy(() => import('agentation').then(({ Agentation }) => ({ default: Agentation })))
  : null

export type MainTab =
  'overview' | 'events' | 'txns' | 'tables' | 'anomalies' | 'schema' | 'settings' | 'architecture' | 'how-it-works'

const VALID_TABS = new Set<MainTab>([
  'overview',
  'events',
  'txns',
  'tables',
  'anomalies',
  'schema',
  'settings',
  'architecture',
  'how-it-works',
])

function filtersFromUrl(u: UrlState): Filters {
  const csv = (v?: string) => v ? v.split(',').map((x) => x.trim()).filter(Boolean) : []
  return { ...emptyFilters, types: csv(u.type), dbs: csv(u.db), tables: csv(u.table), q: u.q ?? '' }
}

function txnFromUrl(u: UrlState): number[] {
  return (u.txn ?? '').split(',').filter((x) => /^\d+$/.test(x)).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0)
}

function isValidTab(s: string | undefined): s is MainTab {
  return VALID_TABS.has(s as MainTab)
}

function normalizeTab(s: string | undefined): MainTab {
  if (isValidTab(s) && s !== 'settings' && s !== 'architecture' && s !== 'how-it-works') return s
  return 'overview'
}

function tabFromUrl(u: UrlState, historyTab?: string): MainTab {
  if (u.tab === 'settings' || u.tab === 'architecture' || u.tab === 'how-it-works') {
    return normalizeTab(u.view ?? historyTab)
  }
  if (u.tab || u.view) return normalizeTab(u.tab ?? u.view)
  const filters = filtersFromUrl(u)
  return u.event !== undefined || filters.types.length || filters.dbs.length || filters.tables.length || filters.q || txnFromUrl(u).length ? 'events' : 'overview'
}

export default function App() {
  const [agentationAvailable, setAgentationAvailable] = useState(false)
  useEffect(() => {
    if (import.meta.env.DEV && import.meta.env.MODE !== 'test') {
      try {
        const key = `binsight-agentation-probe-${Math.random()}`
        window.localStorage.setItem(key, key)
        window.localStorage.removeItem(key)
        setAgentationAvailable(true)
      } catch {}
    }
  }, [])
  // Restore file/tab from URL on first mount
  const [initialUrl] = useState(readUrlState)
  const [files, setFiles] = useState<BinlogFile[]>([])
  const [fileId, setFileId] = useState<number>(initialUrl.file ?? 0)
  const [initialTab] = useState(() => tabFromUrl(initialUrl, window.history.state?.binsightDataTab))
  const [tab, setTab] = useState<MainTab>(initialTab)
  const [settingsOpen, setSettingsOpen] = useState(
    initialUrl.tab === 'settings',
  )
  const settingsVisited = useRef(settingsOpen)
  if (settingsOpen) settingsVisited.current = true
  const [architectureOpen, setArchitectureOpen] = useState(
    initialUrl.tab === 'architecture' || initialUrl.tab === 'how-it-works',
  )
  const [settingsSection, setSettingsSection] = useState<
    'decoding' | 'display' | 'anomalies' | 'streaming' | 'watch'
  >(() => {
    return 'decoding'
  })
  const activePanelRef = useRef<HTMLDivElement | null>(null)
  const keyboardNavigation = useRef(false)
  const focusEventsTab = useRef(false)
  useEffect(() => {
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') keyboardNavigation.current = true
    }
    const pointer = () => { keyboardNavigation.current = false }
    window.addEventListener('keydown', keyboard, true)
    window.addEventListener('pointerdown', pointer, true)
    return () => {
      window.removeEventListener('keydown', keyboard, true)
      window.removeEventListener('pointerdown', pointer, true)
    }
  }, [])
  useEffect(() => {
    if (tab !== 'events' || !focusEventsTab.current) return
    focusEventsTab.current = false
    if (!document.querySelector('[role="dialog"], [role="menu"], [role="listbox"]')) {
      document.getElementById('tab-events')?.focus()
    }
  }, [tab])

  const [selected, setSelected] = useState<EventRow | null>(null)
  const selectedRef = useRef(selected)
  selectedRef.current = selected
  const [selectedPos, setSelectedPos] = useState<number | undefined>(initialTab === 'events' ? initialUrl.event : undefined)
  const selectedPosRef = useRef(selectedPos)
  selectedPosRef.current = selectedPos
  const [txnIds, setTxnIds] = useState<number[]>(() => initialTab === 'events' ? txnFromUrl(initialUrl) : [])
  const [filters, setFilters] = useState<Filters>(() => initialTab === 'events' ? filtersFromUrl(initialUrl) : emptyFilters)
  const pushNext = useRef(false)
  const [navAction, setNavAction] = useState(0)
  const navigate = () => { pushNext.current = true; setNavAction((n) => n + 1) }
  const [filesErr, setFilesErr] = useState<string>('')
  const [filesResolved, setFilesResolved] = useState(false)
  const [filesRetrying, setFilesRetrying] = useState(false)
  const [streamStatus, setStreamStatus] = useState<StreamStatus | null>(null)
  const [transportStatus, setTransportStatus] = useState<'connecting' | 'connected' | 'disconnected'>('connecting')
  const [anomalyState, setAnomalyState] = useState<{ fileId: number, items: Anomaly[], loaded: boolean, loading: boolean, error: string }>({ fileId: 0, items: [], loaded: false, loading: false, error: '' })
  const anomalies = anomalyState.fileId === fileId ? anomalyState.items : []
  const anomaliesLoading = !!fileId && (anomalyState.fileId !== fileId || anomalyState.loading)
  const anomaliesError = anomalyState.fileId === fileId ? anomalyState.error : ''
  const [live, setLive] = useState(false)
  const [indexBus] = useState(createIndexEventBus)

  // Live follow mode is per-file: reset when active file changes
  useEffect(() => {
    setLive(false)
  }, [fileId])

  // Sidebar layout: collapsed (icon rail) + expanded width, persisted to
  // localStorage so the layout survives reloads.
  const [sidebar, setSidebar] = useState(loadPrefs)
  const paneRef = useRef<HTMLDivElement>(null)
  const [paneWidth, setPaneWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const pane = paneRef.current
    if (!pane) return
    const measure = () => setPaneWidth(pane.getBoundingClientRect().width || window.innerWidth)
    measure()
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(measure)
    })
    observer.observe(pane)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  useEffect(() => {
    savePrefs(sidebar)
  }, [sidebar])
  const toggleSidebar = () => setSidebar((s) => ({ ...s, collapsed: panes.collapsed ? false : true }))

  const [drawerWidth, setDrawerWidth] = useState(loadDrawerWidth)
  useEffect(() => {
    saveDrawerWidth(drawerWidth)
  }, [drawerWidth])
  const drawerOpen = !!selected && tab === 'events'
  const panes = resolvePaneWidths(paneWidth, sidebar, drawerWidth, drawerOpen)
  const sidebarConstrained = resolvePaneWidths(paneWidth, { ...sidebar, collapsed: false }, drawerWidth, drawerOpen).collapsed
  const resizeCleanup = useRef<(() => void) | null>(null)
  useEffect(() => () => resizeCleanup.current?.(), [])
  useEffect(() => {
    resizeCleanup.current?.()
  }, [drawerOpen, panes.collapsed])
  const setSidebarWidth = (width: number) => {
    const desired = clampWidth(width)
    const effective = resolvePaneWidths(paneWidth, { ...sidebar, width: desired }, drawerWidth, drawerOpen).sidebar
    setSidebar((s) => ({ ...s, width: effective }))
  }
  const setInspectorWidth = (width: number) => {
    const desired = clampDrawerWidth(width)
    setDrawerWidth(resolvePaneWidths(paneWidth, sidebar, desired, drawerOpen).drawer)
  }
  const startDrag = (e: React.PointerEvent, initial: number, update: (width: number) => void, direction: number) => {
    e.preventDefault()
    resizeCleanup.current?.()
    const handle = e.currentTarget
    const pointerId = e.pointerId
    const startX = e.clientX
    const previousUserSelect = document.body.style.userSelect
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) update(initial + direction * (ev.clientX - startX))
    }
    const end = (ev?: PointerEvent) => {
      if (ev && ev.pointerId !== pointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      handle.removeEventListener('lostpointercapture', end as EventListener)
      document.body.style.userSelect = previousUserSelect
      resizeCleanup.current = null
    }
    resizeCleanup.current = end
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    handle.addEventListener('lostpointercapture', end as EventListener)
    handle.setPointerCapture?.(pointerId)
  }

  const fileIdRef = useRef(fileId)
  fileIdRef.current = fileId
  const filesRequest = useRef(0)
  const anomaliesRequest = useRef(0)
  const streamRequest = useRef(0)
  const [bootstrapReady, setBootstrapReady] = useState(false)

  const refreshAnomalies = useCallback((id: number) => {
    const request = ++anomaliesRequest.current
    setAnomalyState(previous => ({ fileId: id, items: previous.fileId === id ? previous.items : [], loaded: previous.fileId === id && previous.loaded, loading: previous.fileId !== id || !previous.loaded || !!previous.error, error: '' }))
    api.anomalies(id).then((items) => {
      if (request === anomaliesRequest.current && fileIdRef.current === id) {
        setAnomalyState(previous => ({ fileId: id, items: previous.fileId === id && JSON.stringify(previous.items) === JSON.stringify(items) ? previous.items : items, loaded: true, loading: false, error: '' }))
      }
    }).catch((error: unknown) => {
      if (request === anomaliesRequest.current && fileIdRef.current === id) {
        setAnomalyState(previous => ({ fileId: id, items: previous.fileId === id ? previous.items : [], loaded: previous.fileId === id && previous.loaded, loading: false, error: error instanceof Error ? error.message : String(error) }))
      }
    })
  }, [])

  const retryAnomalies = () => {
    document.getElementById('main-content')?.focus()
    refreshAnomalies(fileId)
  }

  useEffect(() => {
    ++anomaliesRequest.current
    setAnomalyState({ fileId, items: [], loaded: false, loading: !!fileId, error: '' })
    if (fileId && bootstrapReady) refreshAnomalies(fileId)
  }, [fileId, bootstrapReady, refreshAnomalies])

  const refreshFiles = useCallback(() => {
    const request = ++filesRequest.current
    const requestedFile = fileIdRef.current
    return api
      .files()
      .then((fs) => {
        if (request !== filesRequest.current) return
        setFilesResolved(true)
        setFiles((previous) => JSON.stringify(previous) === JSON.stringify(fs) ? previous : fs)
        setFilesErr('')
        const fid = fileIdRef.current
        if (fid !== requestedFile) return
        if (!fid && fs.length > 0) setFileId(fs[0].id)
        // If the selected file was deleted/staled out of the list, reset selection.
        // Guard on a non-empty list so a transient empty poll response doesn't
        // blank the current selection.
        if (fid && fs.length > 0 && !fs.some((f) => f.id === fid)) {
          setFileId(fs[0].id)
          setSelected(null)
          setSelectedPos(undefined)
          setFilters(emptyFilters)
          setTxnIds([])
        }
      })
      .catch((e: unknown) => { if (request === filesRequest.current) { setFilesResolved(true); setFilesErr(e instanceof Error ? e.message : String(e)) } })
  }, [])

  const retryFiles = async () => {
    setFilesRetrying(true)
    await refreshFiles()
    setFilesRetrying(false)
    document.getElementById('main-content')?.focus()
  }

  useEffect(() => {
    const es = new EventSource(apiUrl('/api/stream'))
    let sseTimer: ReturnType<typeof setTimeout> | undefined
    const refreshStream = () => {
      const request = ++streamRequest.current
      api.streamStatus().then((status) => {
        if (request === streamRequest.current) setStreamStatus((previous) => JSON.stringify(previous) === JSON.stringify(status) ? previous : status)
      }).catch(() => {})
    }
    let started = false
    const reconcile = () => {
      refreshFiles()
      refreshStream()
      if (fileIdRef.current) refreshAnomalies(fileIdRef.current)
      indexBus.reconcile()
    }
    const start = () => {
      if (started) return
      started = true
      setBootstrapReady(true)
      refreshFiles()
      refreshStream()
    }
    const fallback = setTimeout(start, 1000)
    es.onopen = () => {
      setTransportStatus('connected')
      clearTimeout(fallback)
      if (started) reconcile()
      else start()
    }
    es.onerror = () => {
      setTransportStatus('disconnected')
      clearTimeout(fallback)
      start()
    }
    es.onmessage = (e) => {
      try {
        const rec = JSON.parse(e.data) as Record<string, unknown>
        if (!rec || typeof rec !== 'object') return
        if (rec.type === 'stream_status' && typeof rec.status === 'object' && rec.status !== null && typeof (rec.status as Record<string, unknown>).state === 'string') {
          ++streamRequest.current
          const status = rec.status as StreamStatus
          setStreamStatus((previous) => JSON.stringify(previous) === JSON.stringify(status) ? previous : status)
        } else if (typeof rec.file_id === 'number' && typeof rec.type === 'string') {
          if (rec.type === 'index_done' || rec.type === 'anomalies_done') indexBus.publish({ type: rec.type, file_id: rec.file_id })
          if (rec.type === 'anomalies_done' && rec.file_id === fileIdRef.current) refreshAnomalies(rec.file_id)
          if (rec.type === 'index_start' || rec.type === 'index_done' || rec.type === 'index_error' || rec.type === 'anomalies_done') {
            clearTimeout(sseTimer)
            sseTimer = setTimeout(refreshFiles, 750)
          }
        }
      } catch (ex) {
        if (!(ex instanceof SyntaxError)) console.warn('sse: unexpected payload', ex)
      }
    }
    const filesPoll = setInterval(refreshFiles, 5000)
    const reconcilePoll = setInterval(() => {
      if (fileIdRef.current) refreshAnomalies(fileIdRef.current)
      indexBus.reconcile()
    }, 30000)
    const streamPoll = setInterval(refreshStream, 10000)
    return () => {
      ++filesRequest.current
      ++anomaliesRequest.current
      ++streamRequest.current
      es.close()
      clearInterval(filesPoll)
      clearInterval(reconcilePoll)
      clearInterval(streamPoll)
      clearTimeout(fallback)
      clearTimeout(sseTimer)
    }
  }, [refreshFiles, refreshAnomalies, indexBus])

  // Resolve the selected pair together; stale responses never replace a newer selection.
  useEffect(() => {
    let current = true
    if (selectedRef.current?.file_id === fileId && selectedRef.current.pos === selectedPos) return
    setSelected(null)
    if (fileId && selectedPos !== undefined) {
      api.events({ file: fileId, from_pos: selectedPos, to_pos: selectedPos, limit: 1 })
        .then((page) => { if (current) setSelected(page.events.find((event) => event.pos === selectedPos) ?? null) })
        .catch(() => { if (current) setSelected(null) })
    }
    return () => { current = false }
  }, [fileId, selectedPos])

  // Navigation actions push; initial state, fallback, and filter edits replace.
  useEffect(() => {
    const state: UrlState = {
      file: fileId || undefined,
      tab: settingsOpen ? 'settings' : architectureOpen ? 'architecture' : tab !== 'overview' ? tab : undefined,
      view: settingsOpen || architectureOpen ? tab : undefined,
      event: tab === 'events' ? selectedPos : undefined,
      txn: tab === 'events' && txnIds.length ? txnIds.join(',') : undefined,
      type: tab === 'events' && filters.types.length ? filters.types.join(',') : undefined,
      db: tab === 'events' && filters.dbs.length ? filters.dbs.join(',') : undefined,
      table: tab === 'events' && filters.tables.length ? filters.tables.join(',') : undefined,
      q: tab === 'events' ? filters.q || undefined : undefined,
    }
    const historyState = { ...window.history.state, binsightDataTab: tab }
    if (pushNext.current) pushUrlState(state, historyState)
    else writeUrlState(state, historyState)
    pushNext.current = false
  }, [fileId, tab, selectedPos, txnIds, filters, settingsOpen, architectureOpen, navAction])

  useEffect(() => {
    const onPop = () => {
      const u = readUrlState()
      pushNext.current = false
      setFileId(u.file ?? 0)
      const nextTab = tabFromUrl(u, window.history.state?.binsightDataTab)
      const nextPos = nextTab === 'events' ? u.event : undefined
      setTab(nextTab)
      setSettingsOpen(u.tab === 'settings')
      setArchitectureOpen(u.tab === 'architecture' || u.tab === 'how-it-works')
      setFilters(nextTab === 'events' ? filtersFromUrl(u) : emptyFilters)
      setTxnIds(nextTab === 'events' ? txnFromUrl(u) : [])
      if (fileIdRef.current !== (u.file ?? 0) || selectedPosRef.current !== nextPos) setSelected(null)
      setSelectedPos(nextPos)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const file = files.find((f) => f.id === fileId)

  const { txnSeverity, posSeverity } = useMemo(() => {
    const txn = new Map<number, Severity>()
    const pos = new Map<number, Severity>()
    for (const a of anomalies) {
      if (a.txn_id && !txn.has(a.txn_id)) txn.set(a.txn_id, a.severity)
      if (a.event_pos && !pos.has(a.event_pos)) pos.set(a.event_pos, a.severity)
    }
    return { txnSeverity: txn, posSeverity: pos }
  }, [anomalies])

  const showEvents = () => {
    focusEventsTab.current = tab !== 'events' && keyboardNavigation.current &&
      !!activePanelRef.current?.contains(document.activeElement)
    setTab('events')
  }

  const closeInspector = () => {
    navigate()
    setSelected(null)
    setSelectedPos(undefined)
  }

  const openEvent = (pos: number) => {
    navigate()
    showEvents()
    setSelectedPos(pos)
  }

  const openTxn = (id: number) => {
    navigate()
    setTxnIds((prev) => (prev.includes(id) ? prev : [...prev, id]))
    showEvents()
  }

  const tabs: MainTab[] = ['overview', 'events', 'txns', 'tables', 'anomalies', 'schema']
  const tabLabel = (t: MainTab) =>
    t === 'overview'
      ? 'Overview'
      : t === 'events'
        ? 'Events'
        : t === 'txns'
          ? 'Transactions'
          : t === 'tables'
            ? 'Tables'
            : t === 'anomalies'
              ? 'Anomalies'
              : t === 'schema'
                ? 'Schema/DDL'
                : t

  return (
    <IndexEventBusContext.Provider value={indexBus}>
      <div className="app-prose flex h-dvh w-full flex-col overflow-hidden bg-background">
        <a className="skip-link" href="#main-content" onClick={(event) => {
          event.preventDefault()
          document.getElementById('main-content')?.focus()
        }}>
          Skip to main content
        </a>
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b px-4">
          {/* Left side: Brand + Active File breadcrumb */}
          <div className="flex items-center gap-3 min-w-0">
            <span className="app-brand shrink-0" translate="no">
              <span className="app-brand-icon">
                <svg className="app-brand-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path d="M4 6h16M4 12h10M4 18h14" strokeLinecap="round" />
                </svg>
              </span>
              <span>binsight</span>
            </span>

            {file && (
              <div className="flex items-center gap-1 min-w-0">
                <Tooltip>
                  <TooltipTrigger render={<span className="file-breadcrumb flex min-w-0 items-center" tabIndex={0} translate="no" />}>
                    <span className="file-breadcrumb-directory truncate">{file.path.slice(0, file.path.lastIndexOf('/') + 1)}</span>
                    <span className="file-breadcrumb-name truncate">{file.path.split('/').pop()}</span>
                  </TooltipTrigger>
                  <TooltipPopup className="trunc-popup" translate="no">{file.path}</TooltipPopup>
                </Tooltip>
              </div>
            )}
          </div>

          {/* Right side: Settings button */}
          <div className="flex items-center gap-2">
            <Button className="command-action" variant="ghost" onClick={() => { navigate(); setArchitectureOpen(true) }} aria-label="Architecture">
              Architecture
            </Button>
            <Button
              className="command-action"
              variant="ghost"
              onClick={() => {
                navigate()
                setSettingsSection('decoding')
                setSettingsOpen(true)
              }}
              aria-label="Settings"
            >
              <IconSettings size={14} />
              Settings
            </Button>
          </div>
        </header>

        <div ref={paneRef} className="relative flex min-h-0 flex-1 overflow-x-auto overflow-y-hidden">
          {true && (
            <nav
              className="relative h-full shrink-0 overflow-hidden border-r"
              style={{ width: panes.sidebar }}
              aria-label="Binlog files"
            >
              <Sidebar
                files={files}
                loading={!filesResolved}
                activeId={fileId}
                collapsed={panes.collapsed}
                constrained={sidebarConstrained}
                onToggle={toggleSidebar}
                onSelect={(id) => {
                  navigate()
                  setFileId(id)
                  setSelectedPos(undefined)
                  setSelected(null)
                  setFilters(emptyFilters)
                  setTxnIds([])
                  setTab('overview')
                }}
                onSettings={() => {
                  navigate()
                  setSettingsSection('decoding')
                  setSettingsOpen(true)
                }}
                onArchitecture={() => {
                  navigate()
                  setArchitectureOpen(true)
                }}
                streamStatus={streamStatus ?? undefined}
                transportStatus={transportStatus}
              />
              {!panes.collapsed && (
                <div
                  onPointerDown={(e) => startDrag(e, panes.sidebar, setSidebarWidth, 1)}
                  onKeyDown={(e: React.KeyboardEvent) => {
                    const STEP = 20
                    if (e.key === 'ArrowRight') {
                      e.preventDefault()
                      setSidebarWidth(panes.sidebar + STEP)
                    } else if (e.key === 'ArrowLeft') {
                      e.preventDefault()
                      setSidebarWidth(panes.sidebar - STEP)
                    }
                  }}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label="Resize sidebar"
                  aria-valuenow={panes.sidebar}
                  aria-valuemin={150}
                  aria-valuemax={480}
                  tabIndex={0}
                  title="Drag or use Arrow keys to resize"
                  className="absolute inset-y-0 right-0 z-10 w-2 cursor-col-resize"
                />
              )}
            </nav>
          )}

          <main id="main-content" tabIndex={-1} className="flex h-full min-w-0 flex-1 flex-col overflow-hidden">
            {filesErr && (
              <Alert variant="error">
                <IconAlertTriangle size={16} />
                <AlertDescription>File list unavailable: {filesErr}</AlertDescription>
                <AlertAction><Button variant="outline" onClick={retryFiles} disabled={filesRetrying} aria-label="Retry file list">Retry</Button></AlertAction>
              </Alert>
            )}
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              {true && (
                <Tabs
                  value={tab}
                  onValueChange={(value) => {
                    navigate()
                    if (value !== 'events') { setSelectedPos(undefined); setSelected(null); setFilters(emptyFilters); setTxnIds([]) }
                    setTab(value as MainTab)
                  }}
                  className="main-tabs shrink-0 overflow-x-auto"
                >
                  <TabsList variant="underline" aria-label="Views">
                    {tabs.map((t) => (
                      <TabsTab key={t} value={t} id={`tab-${t}`} aria-controls={`tabpanel-${t}`}>
                        {tabLabel(t)}
                      </TabsTab>
                    ))}
                  </TabsList>
                </Tabs>
              )}
              {filesResolved && files.length === 0 && !filesErr && (
                <div role="status" className="p-6">
                  No binlog files found.
                </div>
              )}

              {tabs.filter((item) => item !== tab).map((item) => (
                <div key={item} id={`tabpanel-${item}`} role="tabpanel" aria-labelledby={`tab-${item}`} hidden />
              ))}
              {/* Tab content - animated on tab switch */}
              <div ref={activePanelRef} className="flex min-h-0 flex-1 flex-col overflow-auto">
                <Suspense fallback={<div role="status" className="p-6">Loading…</div>}>
                {tab === 'overview' && (
                  <div
                    id="tabpanel-overview"
                    role="tabpanel"
                    aria-labelledby="tab-overview"
                    tabIndex={0}
                    className="flex min-h-0 flex-1 flex-col overflow-auto"
                  >
                    {file ? (
                      <OverviewView
                        file={file}
                        onOpenType={(type) => {
                          navigate()
                          setFilters({ ...emptyFilters, types: [type] })
                          showEvents()
                        }}
                        onOpenEvent={openEvent}
                        onOpenTxn={(id) => {
                          navigate()
                          setTxnIds([id])
                          showEvents()
                        }}
                        anomalies={anomalies}
                        anomaliesLoading={anomaliesLoading}
                        anomaliesError={anomaliesError}
                        onRetryAnomalies={retryAnomalies}
                        onShowAnomalies={() => { navigate(); setTab('anomalies') }}
                      />
                    ) : null}
                  </div>
                )}
                {tab === 'events' && (
                  <div
                    id="tabpanel-events"
                    role="tabpanel"
                    aria-labelledby="tab-events"
                    tabIndex={0}
                    className="flex min-h-0 flex-1 flex-col overflow-auto"
                  >
                    {anomaliesError && <Alert variant="error"><IconAlertTriangle size={16} /><AlertDescription>Anomalies unavailable: {anomaliesError}</AlertDescription><AlertAction><Button variant="outline" onClick={retryAnomalies} aria-label="Retry anomalies">Retry</Button></AlertAction></Alert>}
                    {anomaliesLoading && <div role="status" className="sr-only">Loading anomalies…</div>}
                    {fileId > 0 && <EventsView
                      fileId={fileId}
                      txnIds={txnIds}
                      filters={filters}
                      onFiltersChange={setFilters}
                      selectedPos={selectedPos ?? -1}
                      onSelect={(e) => { navigate(); setSelected(e); setSelectedPos(e.pos) }}
                      onCloseInspector={closeInspector}
                      posSeverity={posSeverity}
                      onRemoveTxn={(id) => setTxnIds((ids) => ids.filter((i) => i !== id))}
                      live={live}
                      onToggleLive={setLive}
                    />}
                  </div>
                )}
                {tab === 'txns' && (
                  <div
                    id="tabpanel-txns"
                    role="tabpanel"
                    aria-labelledby="tab-txns"
                    tabIndex={0}
                    className="flex min-h-0 flex-1 flex-col overflow-auto"
                  >
                    {fileId > 0 && <TxnsView fileId={fileId} onOpenTxn={openTxn} txnSeverity={txnSeverity} onViewEvents={showEvents} />}
                  </div>
                )}
                {tab === 'tables' && (
                  <div
                    id="tabpanel-tables"
                    role="tabpanel"
                    aria-labelledby="tab-tables"
                    tabIndex={0}
                    className="flex min-h-0 flex-1 flex-col overflow-auto"
                  >
                    {fileId > 0 && (
                      <TablesView
                        fileId={fileId}
                        onViewEvents={showEvents}
                        onOpenTable={(db, table) => {
                          navigate()
                          setFilters({ ...emptyFilters, dbs: [db], tables: [table] })
                          showEvents()
                        }}
                      />
                    )}
                  </div>
                )}
                {tab === 'anomalies' && (
                  <div
                    id="tabpanel-anomalies"
                    role="tabpanel"
                    aria-labelledby="tab-anomalies"
                    tabIndex={0}
                    className="flex min-h-0 flex-1 flex-col overflow-auto"
                  >
                    {fileId > 0 && <AnomaliesView fileId={fileId} anomalies={anomalies} anomaliesLoading={anomaliesLoading} anomaliesError={anomaliesError} onRetryAnomalies={retryAnomalies} onOpenTxn={openTxn} onOpenEvent={openEvent} onViewEvents={showEvents} />}
                  </div>
                )}
                {tab === 'schema' && (
                  <div
                    id="tabpanel-schema"
                    role="tabpanel"
                    aria-labelledby="tab-schema"
                    tabIndex={0}
                    className="flex min-h-0 flex-1 flex-col overflow-auto"
                  >
                    {fileId > 0 && <SchemaView fileId={fileId} onOpenEvent={openEvent} onViewEvents={showEvents} />}
                  </div>
                )}
                </Suspense>
              </div>
            </div>
          </main>

          {selected && tab === 'events' && (
            <div className="h-full shrink-0 overflow-hidden border-l" style={{ width: panes.drawer }}>
              <Suspense fallback={<div role="status" className="p-6">Loading…</div>}><Drawer
                fileId={fileId}
                event={selected}
                width={panes.drawer}
                onResizeStart={(e) => startDrag(e, panes.drawer, setInspectorWidth, -1)}
                onWidthChange={setInspectorWidth}
                onClose={closeInspector}
              /></Suspense>
            </div>
          )}
        </div>
      </div>
      {settingsVisited.current && <Suspense fallback={null}><SettingsView opened={settingsOpen} onClose={() => { navigate(); setSettingsOpen(false) }} initialSection={settingsSection} onOpenArchitecture={() => { navigate(); setSettingsOpen(false); setArchitectureOpen(true) }} /></Suspense>}
      <Dialog open={architectureOpen} onOpenChange={(open) => { navigate(); setArchitectureOpen(open) }}>
        <DialogPopup className="max-w-5xl" closeProps={{ 'aria-label': 'Close architecture' }}>
          <DialogHeader>
            <DialogTitle className="sr-only">Architecture</DialogTitle>
          </DialogHeader>
          <DialogPanel className="min-h-0 overflow-auto">
            {architectureOpen && <Suspense fallback={<div role="status">Loading…</div>}><ArchitectureView /></Suspense>}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      {agentationAvailable && Agentation && <Suspense fallback={null}><Agentation endpoint="http://localhost:4747" /></Suspense>}
    </IndexEventBusContext.Provider>
  )
}
