import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { PointerEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogPopup, DialogTitle, DialogHeader, DialogPanel } from '@/components/ui/dialog'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent } from '@/components/ui/empty'
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip'
import { CircleHelp, Clock3, FileText, Moon, Sun, TriangleAlert } from 'lucide-react'
import { animatePanelEnter, animatePanelExit, cancelPanelMotion } from './lib/motion'
import { api } from './lib/api'
import { useFindings } from './lib/useFindings'
import { readEventViewState, type EventViewState } from './lib/investigation'
import type { BinlogFile, EventRow, Settings, Severity, StreamStatus, Txn } from './lib/types'
import Sidebar, { type WorkspaceView } from './components/Sidebar'
import { emptyFilters, type Filters } from './components/FilterBar'
import { buildUrlState, readUrlState, writeUrlState, pushUrlState, type UrlState } from './lib/url'
import { SSEContext, type IndexEvent } from './lib/sse'
import {
  loadPrefs,
  savePrefs,
  clampWidth,
  loadDrawerWidth,
  saveDrawerWidth,
  DRAWER_MIN_WIDTH,
  DRAWER_MAX_WIDTH,
  SIDEBAR_RAIL_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
} from './lib/sidebarPrefs'
import { useColorScheme } from './lib/colorScheme'
import { useMediaQuery } from './lib/useMediaQuery'
import { transactionOrdinals } from './lib/format'
import { formatShortcut, getShortcutCommand, useShortcutBindings, type ShortcutId } from './lib/shortcuts'
import EventsView from './views/EventsView'
import OverviewView from './views/OverviewView'
import type { SequenceSelection } from './components/EventSequence'
import TxnsView from './views/TxnsView'
import TablesView from './views/TablesView'
import AnomaliesView from './views/AnomaliesView'
import SchemaView from './views/SchemaView'
import SettingsView, { type SettingsViewProps } from './views/SettingsView'
import ArchitectureView from './views/ArchitectureView'
import HelpView, { type HelpTopic } from './views/HelpView'
import Drawer from './components/Drawer'

function normalizeTab(tab: string | undefined): WorkspaceView {
  switch (tab) {
    case 'events':
    case 'txns':
    case 'tables':
    case 'anomalies':
    case 'schema':
      return tab
    default:
      return 'overview'
  }
}

function splitFilter(value?: string) {
  return (
    value
      ?.split(',')
      .map((item) => item.trim())
      .filter(Boolean) ?? []
  )
}

function readFilters(url: UrlState): Filters {
  return {
    types: splitFilter(url.type),
    dbs: splitFilter(url.db),
    tables: splitFilter(url.table),
    q: url.q ?? '',
    from_pos: url.from ?? 0,
    to_pos: url.to ?? 0,
  }
}

function readTxnIds(url: UrlState) {
  return splitFilter(url.txn)
    .map(Number)
    .filter((id) => Number.isSafeInteger(id) && id > 0)
}

function transactionRebuildAliases(previous: ReadonlyMap<number, Txn>, current: Txn[]) {
  const byStart = new Map<number, Txn[]>()
  for (const txn of current) {
    const atPosition = byStart.get(txn.start_pos) ?? []
    atPosition.push(txn)
    byStart.set(txn.start_pos, atPosition)
  }
  const aliases = new Map<number, number | null>()
  for (const old of previous.values()) {
    const hasGtid = old.gtid && old.gtid !== 'ANONYMOUS'
    const matches = byStart
      .get(old.start_pos)
      ?.filter((txn) => txn.file_id === old.file_id && (!hasGtid || txn.gtid === old.gtid))
    const match = matches?.length === 1 ? matches[0].id : null
    if (match !== old.id) aliases.set(old.id, match)
  }
  return aliases
}

function remapTxnIds(ids: number[], aliases?: ReadonlyMap<number, number | null>) {
  if (!aliases) return { mapped: ids, removed: 0 }
  let removed = 0
  const mapped = new Set<number>()
  for (const id of ids) {
    const replacement = aliases.get(id)
    if (replacement === null) removed += 1
    else mapped.add(replacement ?? id)
  }
  return { mapped: [...mapped], removed }
}

function beginResize(event: PointerEvent, update: (dx: number) => void) {
  event.preventDefault()
  const startX = event.clientX
  const handle = event.currentTarget as HTMLElement
  handle.setPointerCapture?.(event.pointerId)
  document.body.classList.add('workspace-resizing')
  const move = (pointer: globalThis.PointerEvent) => update(pointer.clientX - startX)
  const stop = () => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', stop)
    window.removeEventListener('pointercancel', stop)
    document.body.classList.remove('workspace-resizing')
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', stop)
  window.addEventListener('pointercancel', stop)
}

function IconAction({
  label,
  shortcut,
  onClick,
  children,
}: {
  label: string
  shortcut?: string | null
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            aria-label={label}
            aria-keyshortcuts={shortcut ? formatShortcut(shortcut) : undefined}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>
        {label}
        {shortcut && (
          <>
            {' '}
            <kbd>{formatShortcut(shortcut)}</kbd>
          </>
        )}
      </TooltipPopup>
    </Tooltip>
  )
}

const MIN_EVENT_LIST_WIDTH = 520
const SEVERITY_RANK: Record<Severity, number> = { low: 1, medium: 2, high: 3, critical: 4 }

function strongestSeverity(map: Map<number, Severity>, key: number, severity: Severity) {
  const current = map.get(key)
  if (!current || SEVERITY_RANK[severity] > SEVERITY_RANK[current]) map.set(key, severity)
}

export default function App() {
  const [initialUrl] = useState(readUrlState)
  const eventViewRef = useRef<EventViewState | undefined>(
    readEventViewState(window.history.state?.binsightEvents, initialUrl.file ?? 0),
  )
  const [files, setFiles] = useState<BinlogFile[]>([])
  const [filesLoaded, setFilesLoaded] = useState(false)
  const [rescanState, setRescanState] = useState<'idle' | 'pending' | 'scheduled' | 'failed'>('idle')
  const [fileId, setFileId] = useState(initialUrl.file ?? 0)
  const [tab, setTab] = useState<WorkspaceView>(initialUrl.event ? 'events' : normalizeTab(initialUrl.tab))
  const [filters, setFilters] = useState(() => readFilters(initialUrl))
  const [txnIds, setTxnIds] = useState(() => readTxnIds(initialUrl))
  const [severity, setSeverity] = useState<Severity | ''>(initialUrl.severity ?? '')
  const txnIdsRef = useRef(txnIds)
  txnIdsRef.current = txnIds
  const [removedTxnFilters, setRemovedTxnFilters] = useState(0)
  const [eventPos, setEventPos] = useState(initialUrl.event)
  const [rebuiltRevision, setRebuiltRevision] = useState(0)
  const [selection, setSelection] = useState<{ event: EventRow; revision: number } | null>(null)
  const selected =
    selection?.revision === rebuiltRevision && selection.event.file_id === fileId && selection.event.pos === eventPos
      ? selection.event
      : null
  const [eventLinkError, setEventLinkError] = useState<{ pos: number; message: string } | null>(null)
  const [eventLinkAttempt, setEventLinkAttempt] = useState(0)
  const [orderedEvents, setOrderedEvents] = useState<EventRow[]>([])
  const [filesErr, setFilesErr] = useState('')
  const [lastIndexEvent, setLastIndexEvent] = useState<IndexEvent | null>(null)
  const [streamStatus, setStreamStatus] = useState<StreamStatus | null>(null)
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting')
  const [transactions, setTransactions] = useState<Txn[]>([])
  const [workspaceSettings, setWorkspaceSettings] = useState<Settings | null>(null)
  const [live, setLive] = useState(false)
  const [sidebar, setSidebar] = useState(loadPrefs)
  const [splitRailExpanded, setSplitRailExpanded] = useState(false)
  const narrowWindow = useMediaQuery('(max-width: 1319px)')
  const autoCollapseRail = tab === 'events' && narrowWindow && !sidebar.collapsed
  const railCollapsed = sidebar.collapsed || (autoCollapseRail && !splitRailExpanded)
  const [drawerWidth, setDrawerWidth] = useState(loadDrawerWidth)
  const [workspaceWidth, setWorkspaceWidth] = useState(() => window.innerWidth)
  const sidebarMax =
    tab === 'events'
      ? Math.min(
          SIDEBAR_MAX_WIDTH,
          Math.max(SIDEBAR_MIN_WIDTH, workspaceWidth - MIN_EVENT_LIST_WIDTH - DRAWER_MIN_WIDTH),
        )
      : SIDEBAR_MAX_WIDTH
  const displayedSidebarWidth = railCollapsed ? SIDEBAR_RAIL_WIDTH : Math.min(sidebar.width, sidebarMax)
  const drawerMax = Math.min(
    DRAWER_MAX_WIDTH,
    Math.max(DRAWER_MIN_WIDTH, workspaceWidth - displayedSidebarWidth - MIN_EVENT_LIST_WIDTH),
  )
  const drawerMin = Math.min(DRAWER_MIN_WIDTH, drawerMax)
  const displayedDrawerWidth = Math.min(drawerWidth, drawerMax)
  const sidebarElement = useRef<HTMLElement>(null)
  const sidebarOpening = useRef(false)
  const inspectorOpening = useRef(false)
  const pointerGesture = useRef(false)
  const inspectorRouteOpening = useRef<{ pos: number; time: number } | null>(null)
  useLayoutEffect(() => {
    if (!sidebarOpening.current) return
    sidebarOpening.current = false
    animatePanelEnter(sidebarElement.current, 'sidebar')
  }, [railCollapsed])
  useLayoutEffect(() => {
    if (!selected) return
    const route = inspectorRouteOpening.current
    inspectorRouteOpening.current = null
    if (!inspectorOpening.current && !(route?.pos === selected.pos && performance.now() - route.time < 350)) return
    inspectorOpening.current = false
    animatePanelEnter(document.querySelector<HTMLElement>('.workspace-inspector'), 'inspector')
  }, [selected])
  useEffect(
    () => () => {
      cancelPanelMotion('sidebar')
      cancelPanelMotion('inspector')
    },
    [],
  )
  const [settingsOpen, setSettingsOpen] = useState(initialUrl.tab === 'settings')
  const [architectureOpen, setArchitectureOpen] = useState(
    initialUrl.tab === 'architecture' || initialUrl.tab === 'how-it-works',
  )
  const [helpOpen, setHelpOpen] = useState(false)
  const [helpTopic, setHelpTopic] = useState<HelpTopic>('keyboard')
  const [settingsSection, setSettingsSection] = useState<SettingsViewProps['initialSection']>('decoding')
  const [editedShortcut, setEditedShortcut] = useState<ShortcutId>()
  const [helpReturnFocus, setHelpReturnFocus] = useState<HTMLElement | null>(null)
  const [settingsReturnFocus, setSettingsReturnFocus] = useState<HTMLElement | null>(null)
  const fromHelp = useRef(false)
  const fromSettings = useRef(false)
  const eventOrigin = useRef<HTMLElement | null>(null)
  const focusInspector = useRef(false)
  const returnFindingFocus = useRef<{ file: number; pos: number } | null>(null)
  const historyFocus = useRef<{
    file: number
    pos?: number
    tab?: string
    byte?: number
    previous: Element | null
  } | null>(null)
  const fileIdRef = useRef(fileId)
  fileIdRef.current = fileId
  const historyAction = useRef<'replace' | 'pop' | 'push'>('replace')
  const [historyRevision, setHistoryRevision] = useState(0)
  const chartEntry = useRef<{ token: number; fileId: number; selection: SequenceSelection } | null>(null)
  const chartToken = useRef(0)
  const [chartRestore, setChartRestore] = useState<SequenceSelection>()
  const request = useRef(0)
  const fileListRequest = useRef(0)
  const availableFiles = useRef<BinlogFile[] | null>(null)
  const lastReadyFile = useRef<BinlogFile | null>(null)
  const knownTransactions = useRef(new Map<number, Map<number, Txn>>())
  const rebuiltTransactions = useRef(new Map<number, Map<number, number | null>>())
  const pendingTxnRebuild = useRef<number | null>(null)
  const [eventsRevision, setEventsRevision] = useState(0)
  const [overviewRevisions, setOverviewRevisions] = useState<Record<number, number>>({})
  const shortcuts = useShortcutBindings()
  const overlayOpen = settingsOpen || architectureOpen || helpOpen
  const { resolved, setPreference } = useColorScheme()
  const timezone = workspaceSettings?.timezone === 'local' ? 'local' : 'utc'

  useEffect(() => savePrefs(sidebar), [sidebar])
  useEffect(() => saveDrawerWidth(drawerWidth), [drawerWidth])
  useEffect(() => {
    const onResize = () => setWorkspaceWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  useEffect(() => {
    if (!autoCollapseRail) setSplitRailExpanded(false)
  }, [autoCollapseRail])
  useEffect(() => {
    let active = true
    api
      .settings()
      .then((settings) => {
        if (active) setWorkspaceSettings(settings)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [])

  const changeFile = useCallback((id: number, resetFilters: boolean) => {
    if (eventViewRef.current?.file !== id) eventViewRef.current = undefined
    chartEntry.current = null
    setChartRestore(undefined)
    setFileId(id)
    setSelection(null)
    setEventPos(undefined)
    setLive(false)
    setOrderedEvents([])
    setRemovedTxnFilters(0)
    eventOrigin.current = null
    request.current += 1
    if (resetFilters) {
      setSeverity('')
      setTxnIds([])
      setFilters(emptyFilters)
    }
  }, [])

  const refreshFiles = useCallback(() => {
    const requestId = ++fileListRequest.current
    api
      .files()
      .then((next) => {
        if (requestId !== fileListRequest.current) return
        availableFiles.current = next
        setFiles(next)
        setFilesLoaded(true)
        setFilesErr('')
        const fid = fileIdRef.current
        if (!next.length && !fid && readUrlState().event !== undefined) {
          historyAction.current = 'replace'
          changeFile(0, true)
          return
        }
        if ((fid || next.length) && !next.some((file) => file.id === fid)) {
          historyAction.current = 'replace'
          if (fid) changeFile(next[0]?.id ?? 0, true)
          else setFileId(next[0].id)
        }
      })
      .catch((error: unknown) => {
        if (requestId === fileListRequest.current) setFilesErr(error instanceof Error ? error.message : String(error))
      })
  }, [changeFile])

  useEffect(() => {
    refreshFiles()
    const source = new EventSource('/api/stream')
    let sequence = 0
    let previouslyConnected = false
    let reconnecting = false
    let timer: ReturnType<typeof setTimeout> | undefined
    source.onopen = () => {
      if (previouslyConnected && reconnecting) {
        clearTimeout(timer)
        refreshFiles()
        pollStream()
        if (fileIdRef.current) setLastIndexEvent({ type: 'reconnected', file_id: fileIdRef.current, seq: ++sequence })
      }
      previouslyConnected = true
      reconnecting = false
      setConnection('connected')
    }
    source.onerror = () => {
      reconnecting = true
      setConnection('reconnecting')
    }
    source.onmessage = (event) => {
      setConnection('connected')
      clearTimeout(timer)
      timer = setTimeout(refreshFiles, 750)
      try {
        const message = JSON.parse(event.data)
        if (message?.type === 'stream_status' && typeof message.status?.state === 'string') {
          setStreamStatus(message.status as StreamStatus)
        } else if (typeof message?.file_id === 'number' && typeof message.type === 'string') {
          const fileId = message.file_id
          const revision = ++sequence
          setLastIndexEvent({ type: message.type, file_id: fileId, seq: revision })
          if (message.type === 'index_done' || message.type === 'index_error') {
            setOverviewRevisions((revisions) => ({ ...revisions, [fileId]: revision }))
          }
        }
      } catch (error) {
        if (!(error instanceof SyntaxError)) console.warn('sse: unexpected payload', error)
      }
    }
    const filesPoll = setInterval(refreshFiles, 5000)
    const pollStream = () =>
      api
        .streamStatus()
        .then(setStreamStatus)
        .catch(() => {})
    pollStream()
    const streamPoll = setInterval(pollStream, 10000)
    return () => {
      source.close()
      clearTimeout(timer)
      clearInterval(filesPoll)
      clearInterval(streamPoll)
    }
  }, [refreshFiles])

  const lastIndexDone =
    lastIndexEvent?.file_id === fileId &&
    (lastIndexEvent.type === 'index_done' ||
      lastIndexEvent.type === 'reconnected' ||
      lastIndexEvent.type === 'anomalies_done')
      ? lastIndexEvent.seq
      : 0
  // Ignore global index messages so other files' updates don't fetch this file.
  const [indexRevision, setIndexRevision] = useState(0)
  useEffect(() => {
    if (lastIndexDone) setIndexRevision(lastIndexDone)
  }, [lastIndexDone])
  const file = files.find((item) => item.id === fileId)
  const previousReady = lastReadyFile.current
  const replacedIndex =
    !!file &&
    file.state === 'ready' &&
    previousReady?.id === file.id &&
    (file.indexed_by_adapter !== previousReady.indexed_by_adapter ||
      file.last_indexed_offset < previousReady.last_indexed_offset ||
      (file.size === previousReady.size &&
        file.last_indexed_offset === previousReady.last_indexed_offset &&
        file.indexed_at !== previousReady.indexed_at))
  const rebuilding = file?.state === 'indexing' || replacedIndex
  const {
    findings: anomalies,
    state: findingsState,
    retry: retryFindings,
  } = useFindings(fileId, indexRevision, rebuiltRevision * 2 + (rebuilding ? 1 : 0), !rebuilding)
  useEffect(() => {
    if (!fileId) return
    let active = true
    if (tab === 'events' || tab === 'txns' || tab === 'anomalies' || pendingTxnRebuild.current === fileId)
      api
        .txns(fileId)
        .then((values) => {
          if (!active || fileIdRef.current !== fileId) return
          const current = values.filter((txn) => txn.file_id === fileId)
          const known = knownTransactions.current.get(fileId) ?? new Map<number, Txn>()
          if (pendingTxnRebuild.current === fileId) {
            const replacements = transactionRebuildAliases(known, current)
            const aliases = rebuiltTransactions.current.get(fileId) ?? new Map<number, number | null>()
            for (const [source, target] of aliases) {
              if (target !== null && replacements.has(target)) aliases.set(source, replacements.get(target)!)
            }
            for (const [source, target] of replacements) aliases.set(source, target)
            rebuiltTransactions.current.set(fileId, aliases)
            const ids = txnIdsRef.current
            const { mapped, removed } = remapTxnIds(ids, replacements)
            if (mapped.length !== ids.length || mapped.some((id, index) => id !== ids[index])) {
              historyAction.current = 'replace'
              setTxnIds(mapped)
            }
            if (removed) setRemovedTxnFilters(removed)
            known.clear()
            pendingTxnRebuild.current = null
            setEventsRevision((revision) => revision + 1)
          }
          // A notification can expose fresh IDs before the file-list poll confirms the rebuild.
          // Retain old identities until that confirmation and a successful replacement fetch.
          for (const txn of current) if (!known.has(txn.id)) known.set(txn.id, txn)
          knownTransactions.current.set(fileId, known)
          setTransactions(current)
        })
        .catch(() => {})
    return () => {
      active = false
    }
  }, [fileId, indexRevision, rebuiltRevision, tab])

  useEffect(() => {
    if (eventPos === undefined || !fileId || selected) return
    setEventLinkError(null)
    const sequence = ++request.current
    api
      .events({ file: fileId, from_pos: eventPos, to_pos: eventPos, limit: 1 })
      .then((page) => {
        if (request.current !== sequence) return
        const event = page.events.find((item) => item.file_id === fileId && item.pos === eventPos)
        if (event) setSelection({ event, revision: rebuiltRevision })
        else {
          setEventLinkError({ pos: eventPos, message: 'No indexed event at position ' + eventPos + '.' })
        }
      })
      .catch(() => {
        if (request.current === sequence)
          setEventLinkError({ pos: eventPos, message: 'Could not load event ' + eventPos + '.' })
      })
    return () => {
      if (request.current === sequence) request.current += 1
    }
  }, [fileId, eventPos, selected, eventLinkAttempt, rebuiltRevision])

  const urlState: UrlState = {
    file: fileId || undefined,
    tab: tab !== 'overview' ? tab : undefined,
    event: eventPos,
    txn: txnIds.join(',') || undefined,
    db: filters.dbs.join(',') || undefined,
    table: filters.tables.join(',') || undefined,
    type: filters.types.join(',') || undefined,
    q: filters.q || undefined,
    from: filters.from_pos || undefined,
    to: filters.to_pos || undefined,
    severity: tab === 'anomalies' ? severity || undefined : undefined,
  }
  useEffect(() => {
    const action = historyAction.current
    historyAction.current = 'push'
    if (action === 'pop') return
    if (action === 'replace') writeUrlState(urlState)
    else {
      pushUrlState(urlState)
      if (tab === 'events' && eventViewRef.current?.file === fileId) {
        window.history.replaceState({ ...window.history.state, binsightEvents: eventViewRef.current }, '')
      }
    }
  }, [fileId, tab, eventPos, txnIds, filters, severity, historyRevision])

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const snapshot = readUrlState()
      historyAction.current = 'pop'
      const id = snapshot.file ?? 0
      eventViewRef.current = readEventViewState(event.state?.binsightEvents, id)
      const known = availableFiles.current
      if (known && ((id && !known.some((file) => file.id === id)) || (!known.length && snapshot.event !== undefined))) {
        historyAction.current = 'replace'
        changeFile(known[0]?.id ?? 0, true)
        setTab(normalizeTab(snapshot.tab))
        setHistoryRevision((value) => value + 1)
        return
      }
      if (id !== fileIdRef.current) changeFile(id, false)
      const nextTab = snapshot.event ? 'events' : normalizeTab(snapshot.tab)
      const origin = event.state?.binsightFindingOrigin
      returnFindingFocus.current =
        nextTab === 'anomalies' && origin?.file === id && Number.isSafeInteger(origin?.pos) ? origin : null
      const restoredInspector = readEventViewState(event.state?.binsightEvents, id)?.inspector
      historyFocus.current =
        nextTab === 'events'
          ? {
              file: id,
              pos: snapshot.event,
              tab: restoredInspector && restoredInspector.pos === snapshot.event ? restoredInspector.tab : undefined,
              byte: restoredInspector && restoredInspector.pos === snapshot.event ? restoredInspector.byte : undefined,
              previous: document.activeElement,
            }
          : null
      const entry = chartEntry.current
      setChartRestore(
        nextTab === 'overview' && entry?.fileId === id && entry.token === event.state?.binsightChart
          ? entry.selection
          : undefined,
      )
      setTab(nextTab)
      setSeverity(snapshot.severity ?? '')
      setFilters(readFilters(snapshot))
      const ids = readTxnIds(snapshot)
      const aliases = rebuiltTransactions.current.get(id)
      const { mapped, removed } = remapTxnIds(ids, aliases)
      if (mapped.length !== ids.length || mapped.some((txnId, index) => txnId !== ids[index]))
        historyAction.current = 'replace'
      setTxnIds(mapped)
      if (removed) setRemovedTxnFilters(removed)
      setSelection((current) =>
        current?.event.file_id === id && current.event.pos === snapshot.event ? current : null,
      )
      setEventPos(snapshot.event)
      setHistoryRevision((value) => value + 1)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [changeFile])

  useEffect(() => {
    if (tab !== 'overview') setChartRestore(undefined)
  }, [tab])

  useEffect(() => {
    if (!file || file.state !== 'ready') return
    const previous = lastReadyFile.current
    lastReadyFile.current = file
    if (previous?.id !== file.id) return
    const replaced =
      file.indexed_by_adapter !== previous.indexed_by_adapter ||
      file.last_indexed_offset < previous.last_indexed_offset ||
      (file.size === previous.size &&
        file.last_indexed_offset === previous.last_indexed_offset &&
        file.indexed_at !== previous.indexed_at)
    if (replaced) {
      chartEntry.current = null
      setChartRestore(undefined)
      pendingTxnRebuild.current = file.id
      setRebuiltRevision((revision) => revision + 1)
    }
  }, [file])
  const { txnSeverity, posSeverity } = useMemo(() => {
    const txnSeverity = new Map<number, Severity>()
    const posSeverity = new Map<number, Severity>()
    for (const anomaly of anomalies) {
      const eventPosition = anomaly.event_pos
      const txnId =
        anomaly.txn_id ??
        (eventPosition == null
          ? undefined
          : transactions.find(
              (txn) => txn.file_id === fileId && txn.start_pos <= eventPosition && eventPosition < txn.end_pos,
            )?.id)
      if (txnId) strongestSeverity(txnSeverity, txnId, anomaly.severity)
      if (anomaly.event_pos) strongestSeverity(posSeverity, anomaly.event_pos, anomaly.severity)
    }
    return { txnSeverity, posSeverity }
  }, [anomalies, fileId, transactions])
  const ordinals = useMemo(() => transactionOrdinals(transactions, fileId), [transactions, fileId])

  const closeDrawer = useCallback(() => {
    request.current += 1
    setSelection(null)
    setEventPos(undefined)
    const origin = eventOrigin.current
    eventOrigin.current = null
    window.requestAnimationFrame(() => {
      if (origin?.isConnected) origin.focus()
      else {
        const pos = origin?.dataset.eventPosition
        const row = pos && document.querySelector<HTMLElement>('[data-event-position="' + pos + '"]')
        if (row) row.focus()
        else document.querySelector<HTMLElement>('[aria-label="Search event summary"]')?.focus()
      }
    })
  }, [])

  const selectEvent = useCallback(
    (event: EventRow) => {
      request.current += 1
      if (eventViewRef.current?.file === event.file_id && eventViewRef.current.inspector) {
        eventViewRef.current = {
          ...eventViewRef.current,
          inspector: { pos: event.pos, tab: eventViewRef.current.inspector.tab },
        }
      }
      setEventPos(event.pos)
      setSelection({ event, revision: rebuiltRevision })
    },
    [rebuiltRevision],
  )
  const clearEventForFilter = () => {
    if (eventPos === undefined) return
    request.current += 1
    setSelection(null)
    setEventPos(undefined)
    eventOrigin.current = null
  }
  const openEvent = (pos: number, fromKeyboard?: boolean) => {
    if (!selected && pointerGesture.current && !fromKeyboard) {
      inspectorRouteOpening.current = { pos, time: performance.now() }
    }
    eventOrigin.current = document.activeElement as HTMLElement
    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const keyboard = fromKeyboard ?? !!origin?.matches(':focus-visible')
    if (keyboard && tab === 'anomalies' && Number(origin?.dataset.findingEvent) === pos) {
      window.history.replaceState({ ...window.history.state, binsightFindingOrigin: { file: fileId, pos } }, '')
    }
    focusInspector.current = keyboard
    setFilters(emptyFilters)
    setTxnIds([])
    setSelection((current) => (current?.event.file_id === fileId && current.event.pos === pos ? current : null))
    setEventPos(pos)
    setTab('events')
  }
  const openChartEvent = (pos: number, selection: SequenceSelection) => {
    const token = ++chartToken.current
    chartEntry.current = { token, fileId, selection }
    window.history.replaceState({ ...window.history.state, binsightChart: token }, '')
    historyAction.current = 'push'
    openEvent(pos)
  }
  const openTxn = (id: number) => {
    setFilters(emptyFilters)
    setTxnIds([id])
    setTab('events')
  }
  const changeFilters = (next: Filters) => {
    clearEventForFilter()
    if (
      filters.q !== '' &&
      next.q !== '' &&
      next.q !== filters.q &&
      next.types === filters.types &&
      next.dbs === filters.dbs &&
      next.tables === filters.tables &&
      next.from_pos === filters.from_pos &&
      next.to_pos === filters.to_pos
    ) {
      historyAction.current = 'replace'
    }
    setFilters(next)
  }
  const chooseTab = (view: WorkspaceView) => {
    if (tab === 'events' && view !== 'events') {
      request.current += 1
      setSelection(null)
      setEventPos(undefined)
    }
    setTab(view)
  }
  useEffect(() => {
    if (!focusInspector.current || tab !== 'events' || !selected) return
    focusInspector.current = false
    if (document.activeElement === document.body || document.activeElement === eventOrigin.current) {
      document.querySelector<HTMLElement>('[aria-label="Event inspector"] [role="tab"][aria-selected="true"]')?.focus()
    }
  }, [tab, selected])
  useEffect(() => {
    const origin = returnFindingFocus.current
    if (!origin || tab !== 'anomalies' || origin.file !== fileId || findingsState.status === 'loading') return
    returnFindingFocus.current = null
    if (document.activeElement === document.body)
      document.querySelector<HTMLElement>(`[data-finding-event="${origin.pos}"]`)?.focus()
  }, [tab, fileId, findingsState.status, anomalies])
  useEffect(() => {
    const pending = historyFocus.current
    if (!pending || tab !== 'events' || pending.file !== fileId) return
    const root = document.querySelector('.workspace-shell')
    if (!root) return
    let observer: MutationObserver | undefined
    const attempt = () => {
      if (historyFocus.current !== pending) return
      if (document.activeElement !== document.body && document.activeElement !== pending.previous) {
        historyFocus.current = null
        observer?.disconnect()
        return
      }
      let target: HTMLElement | null = null
      if (pending.pos === undefined)
        target = document.querySelector<HTMLElement>('.workspace-views a[aria-current="page"]')
      else if (selected?.pos === pending.pos) {
        const inspector = document.querySelector('.workspace-inspector')
        if (pending.tab === 'hex' && pending.byte !== undefined) {
          target = inspector?.querySelector<HTMLElement>('[data-byte][tabindex="0"]') ?? null
          if (!target && inspector?.querySelector('[role="alert"]'))
            target = inspector.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
        } else target = inspector?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]') ?? null
      }
      if (target) {
        historyFocus.current = null
        observer?.disconnect()
        target.focus()
      }
    }
    observer = new MutationObserver(attempt)
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['tabindex', 'aria-selected'],
    })
    attempt()
    return () => observer?.disconnect()
  }, [tab, fileId, selected, historyRevision])
  const openHelp = useCallback((topic: HelpTopic = 'keyboard') => {
    setHelpReturnFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setHelpTopic(topic)
    setHelpOpen(true)
  }, [])
  useEffect(() => {
    if (overlayOpen) return
    const keyDown = (event: KeyboardEvent) => {
      if (getShortcutCommand(event, shortcuts) === 'help') {
        event.preventDefault()
        openHelp()
      } else if (event.key === 'Escape' && !event.defaultPrevented && eventPos !== undefined) {
        closeDrawer()
      }
    }
    window.addEventListener('keydown', keyDown)
    return () => window.removeEventListener('keydown', keyDown)
  }, [closeDrawer, eventPos, openHelp, overlayOpen, shortcuts])

  const selectedIndex = selected ? orderedEvents.findIndex((event) => event.pos === selected.pos) : -1
  const neighbor = (row: EventRow | undefined) =>
    row && {
      label: 'Event ' + row.pos + ' · ' + row.type_name,
      onSelect: () => selectEvent(row),
    }
  const pathParts = file?.path.split('/').filter(Boolean) ?? []
  const fileName = pathParts[pathParts.length - 1]
  const directory = pathParts[pathParts.length - 2]
  const contextFile = (
    <div className="workspace-file-context">
      {tab === 'events' && <h1 className="view-heading events-context-title">Events</h1>}
      <FileText size={16} aria-hidden="true" />
      {directory && (
        <span className="workspace-file-directory" aria-hidden="true">
          {directory} <span>›</span>
        </span>
      )}
      <span className="workspace-file-name" title={file?.path}>
        {fileName ?? 'No file selected'}
      </span>
      {file && (
        <span className="workspace-file-state" data-state={file.state}>
          {file.state}
        </span>
      )}
    </div>
  )
  const nextTheme = resolved === 'dark' ? 'light' : 'dark'
  const contextActions = (
    <div className="workspace-actions" role="group" aria-label="Workspace actions">
      <span className="workspace-timezone">
        <Clock3 size={14} aria-hidden="true" /> {workspaceSettings?.timezone === 'local' ? 'Local' : 'UTC'}
      </span>
      <IconAction label="Help" shortcut={shortcuts.help} onClick={() => openHelp()}>
        <CircleHelp />
      </IconAction>
      <IconAction label={'Switch to ' + nextTheme + ' theme'} onClick={() => setPreference(nextTheme)}>
        {resolved === 'dark' ? <Sun /> : <Moon />}
      </IconAction>
    </div>
  )
  const saveEventView = (patch: Partial<EventViewState>) => {
    const current = readEventViewState(window.history.state?.binsightEvents, fileId) ??
      eventViewRef.current ?? { file: fileId, grouped: true, sorting: [] }
    const next = { ...current, ...patch, file: fileId }
    eventViewRef.current = next
    window.history.replaceState({ ...window.history.state, binsightEvents: next }, '')
  }
  const inspector = selected && !replacedIndex && (
    <div className="workspace-inspector" style={{ width: displayedDrawerWidth }}>
      <Drawer
        key={rebuiltRevision}
        fileId={fileId}
        fileName={fileName}
        event={selected}
        initialInspector={
          (readEventViewState(window.history.state?.binsightEvents, fileId) ?? eventViewRef.current)?.inspector
        }
        onInspectorChange={(value) => saveEventView({ inspector: value })}
        transactionOrdinal={selected.txn_id ? ordinals.get(selected.txn_id) : undefined}
        findings={anomalies.filter(
          (anomaly) =>
            anomaly.event_pos === selected.pos ||
            (anomaly.event_pos == null && selected.txn_id != null && anomaly.txn_id === selected.txn_id),
        )}
        previous={selectedIndex > 0 ? neighbor(orderedEvents[selectedIndex - 1]) : undefined}
        next={selectedIndex >= 0 ? neighbor(orderedEvents[selectedIndex + 1]) : undefined}
        width={displayedDrawerWidth}
        minWidth={drawerMin}
        maxWidth={drawerMax}
        timezone={timezone}
        onResizeStart={(event) => {
          let previous = displayedDrawerWidth
          beginResize(event, (delta) => {
            const width = Math.min(drawerMax, Math.max(drawerMin, displayedDrawerWidth - delta))
            if (width === previous) return
            previous = width
            setDrawerWidth(width)
          })
        }}
        onWidthChange={setDrawerWidth}
        onClose={closeDrawer}
      />
    </div>
  )
  const noFile = (!filesLoaded && !filesErr) || (!fileId && (filesLoaded || !filesErr))
  const rescan = async () => {
    setRescanState('pending')
    try {
      await api.rescan()
      setRescanState('scheduled')
      refreshFiles()
    } catch {
      setRescanState('failed')
    }
  }

  return (
    <SSEContext.Provider value={lastIndexEvent}>
      <div
        className="workspace-shell app-prose"
        onClickCapture={(event) => {
          if (event.detail <= 0 || !(event.target instanceof Element)) return
          pointerGesture.current = true
          window.setTimeout(() => {
            pointerGesture.current = false
          }, 0)
          if (!selected && event.target.closest('.events-data-table tr[data-event-position]')) {
            inspectorOpening.current = true
            window.setTimeout(() => {
              inspectorOpening.current = false
            }, 0)
          } else if (selected && event.target.closest('button[aria-label="Close drawer"]')) {
            animatePanelExit(document.querySelector<HTMLElement>('.workspace-inspector'), 'inspector')
          } else if (selected && event.target.closest('.events-data-table tr[data-event-position]')) {
            cancelPanelMotion('inspector')
          }
        }}
        onKeyDownCapture={() => {
          inspectorRouteOpening.current = null
          cancelPanelMotion('sidebar')
          cancelPanelMotion('inspector')
        }}
        onPointerDownCapture={(event) => {
          inspectorRouteOpening.current = null
          if (!(event.target instanceof Element)) return
          if (event.target.closest('.workspace-sidebar-resize')) cancelPanelMotion('sidebar')
          if (event.target.closest('[aria-label="Resize details panel"]')) cancelPanelMotion('inspector')
        }}
      >
        <a className="workspace-skip" href="#workspace-main">
          Skip to main content
        </a>
        <aside
          ref={sidebarElement}
          className="workspace-sidebar"
          aria-label="Workspace sidebar"
          style={{ width: displayedSidebarWidth }}
        >
          <Sidebar
            files={files}
            activeId={fileId}
            activeView={tab}
            findingsState={findingsState}
            findingsCount={anomalies.length}
            viewHref={(view) =>
              '?' +
              buildUrlState({
                ...urlState,
                tab: view === 'overview' ? undefined : view,
                event: view === 'events' ? eventPos : undefined,
              })
            }
            onViewChange={chooseTab}
            collapsed={railCollapsed}
            onToggle={(pointer) => {
              if (pointer) {
                if (railCollapsed) {
                  sidebarOpening.current = true
                  window.setTimeout(() => {
                    sidebarOpening.current = false
                  }, 0)
                } else animatePanelExit(sidebarElement.current, 'sidebar')
              }
              if (autoCollapseRail) setSplitRailExpanded((value) => !value)
              else {
                if (tab === 'events' && narrowWindow && sidebar.collapsed) setSplitRailExpanded(true)
                setSidebar((value) => ({ ...value, collapsed: !value.collapsed }))
              }
            }}
            onSelect={(id) => {
              if (id !== fileId) changeFile(id, true)
            }}
            onSettings={() => {
              setSettingsReturnFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null)
              setEditedShortcut(undefined)
              setSettingsSection('decoding')
              setSettingsOpen(true)
            }}
            streamStatus={streamStatus ?? undefined}
            indexConnection={connection}
          />
          {!railCollapsed && (
            <div
              onPointerDown={(event) => {
                let previous = displayedSidebarWidth
                beginResize(event, (delta) => {
                  const width = Math.min(sidebarMax, clampWidth(displayedSidebarWidth + delta))
                  if (width === previous) return
                  previous = width
                  setSidebar((value) => ({ ...value, width }))
                })
              }}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
                event.preventDefault()
                const width = Math.min(
                  sidebarMax,
                  clampWidth(displayedSidebarWidth + (event.key === 'ArrowRight' ? 20 : -20)),
                )
                if (width !== displayedSidebarWidth) setSidebar((value) => ({ ...value, width }))
              }}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize sidebar"
              aria-valuenow={displayedSidebarWidth}
              aria-valuemin={SIDEBAR_MIN_WIDTH}
              aria-valuemax={sidebarMax}
              tabIndex={0}
              className="workspace-sidebar-resize"
            />
          )}
        </aside>
        <main id="workspace-main" tabIndex={-1} className="workspace-main">
          {filesErr && (
            <Alert variant="error">
              <TriangleAlert />
              <AlertDescription className="self-center wrap-anywhere">
                File list unavailable: {filesErr}
              </AlertDescription>
              <AlertAction>
                <Button variant="outline" onClick={refreshFiles}>
                  Retry
                </Button>
              </AlertAction>
            </Alert>
          )}
          {eventLinkError && eventLinkError.pos === eventPos && !selected && (
            <Alert variant="error">
              <TriangleAlert />
              <AlertDescription className="self-center">{eventLinkError.message}</AlertDescription>
              <AlertAction className="flex-wrap">
                <Button variant="outline" onClick={() => setEventLinkAttempt((value) => value + 1)}>
                  Retry event
                </Button>
                <Button variant="ghost" onClick={closeDrawer}>
                  Clear event selection
                </Button>
              </AlertAction>
            </Alert>
          )}
          {removedTxnFilters > 0 && (
            <Alert role="status">
              <AlertDescription>
                {removedTxnFilters === 1
                  ? 'A transaction filter was cleared'
                  : `${removedTxnFilters} transaction filters were cleared`}{' '}
                because the transactions could not be verified in the rebuilt file. Choose a transaction to narrow the
                results.
                <Button variant="ghost" onClick={() => setRemovedTxnFilters(0)}>
                  Dismiss
                </Button>
              </AlertDescription>
            </Alert>
          )}
          {noFile ? (
            <>
              <header className="workspace-context">
                {contextFile}
                {contextActions}
              </header>
              <Empty className="workspace-no-file" role="status">
                <EmptyHeader>
                  <EmptyTitle>{filesLoaded ? 'No binlog files found.' : 'Loading binlog files'}</EmptyTitle>
                  {filesLoaded && (
                    <EmptyDescription>
                      Add a binlog file to the configured watch directory, then rescan.
                    </EmptyDescription>
                  )}
                </EmptyHeader>
                {filesLoaded && (
                  <EmptyContent>
                    <Button variant="outline" disabled={rescanState === 'pending'} onClick={rescan}>
                      {rescanState === 'pending' ? 'Requesting rescan' : 'Rescan files'}
                    </Button>
                    {rescanState === 'scheduled' && <span>Rescan scheduled.</span>}
                    {rescanState === 'failed' && <span role="alert">Could not schedule a rescan. Try again.</span>}
                  </EmptyContent>
                )}
              </Empty>
            </>
          ) : tab === 'events' ? (
            <EventsView
              key={fileId}
              fileId={fileId}
              initialViewState={
                readEventViewState(window.history.state?.binsightEvents, fileId) ?? eventViewRef.current
              }
              historyRevision={historyRevision}
              onViewStateChange={saveEventView}
              txnIds={txnIds}
              filters={filters}
              onFiltersChange={changeFilters}
              onChangeTxns={(ids) => {
                clearEventForFilter()
                setTxnIds(ids)
              }}
              onMissingResultsHelp={() => openHelp('missing')}
              transactionOrdinals={ordinals}
              txnSeverity={txnSeverity}
              timezone={timezone}
              pageSize={workspaceSettings?.page_size}
              rebuiltRevision={eventsRevision}
              selectedPos={eventPos ?? -1}
              selectedTimestamp={replacedIndex ? undefined : selected?.ts}
              onSelect={(event) => {
                if (!selected) {
                  eventOrigin.current = document.querySelector<HTMLElement>('[data-event-position="' + event.pos + '"]')
                }
                selectEvent(event)
              }}
              onOrderedEvents={setOrderedEvents}
              posSeverity={posSeverity}
              findingsState={findingsState}
              onRetryFindings={retryFindings}
              anomalyCount={anomalies.length}
              onShowAnomalies={() => chooseTab('anomalies')}
              live={live}
              onToggleLive={setLive}
              shortcutsEnabled={!overlayOpen}
              contextFile={contextFile}
              contextActions={contextActions}
              inspector={inspector}
            />
          ) : (
            <>
              <header className="workspace-context">
                {contextFile}
                {contextActions}
              </header>
              <div className="workspace-content">
                {tab === 'overview' && file && (
                  <OverviewView
                    file={file}
                    timezone={timezone}
                    indexRevision={overviewRevisions[file.id]}
                    chartRestore={chartRestore}
                    onOpenChartEvent={openChartEvent}
                    onOpenType={(type) => {
                      setFilters({ ...emptyFilters, types: [type] })
                      setTxnIds([])
                      setTab('events')
                    }}
                    onOpenEvent={openEvent}
                    onOpenTxn={openTxn}
                    anomalies={anomalies}
                    findingsState={findingsState}
                    onRetryFindings={retryFindings}
                    onShowAnomalies={() => setTab('anomalies')}
                  />
                )}
                {tab === 'txns' && fileId > 0 && (
                  <TxnsView
                    key={rebuiltRevision}
                    fileId={fileId}
                    timezone={timezone}
                    onOpenTxn={openTxn}
                    txnSeverity={txnSeverity}
                    findingsState={findingsState}
                    onRetryFindings={retryFindings}
                    onViewEvents={() => chooseTab('events')}
                  />
                )}
                {tab === 'tables' && fileId > 0 && (
                  <TablesView
                    key={rebuiltRevision}
                    fileId={fileId}
                    onOpenEvent={openEvent}
                    onViewSchema={() => chooseTab('schema')}
                    onOpenTable={(db, table) => {
                      setFilters({ ...emptyFilters, dbs: [db], tables: [table] })
                      setTxnIds([])
                      setTab('events')
                    }}
                  />
                )}
                {tab === 'anomalies' && fileId > 0 && (
                  <AnomaliesView
                    key={rebuiltRevision}
                    fileId={fileId}
                    severity={severity}
                    onSeverityChange={(value) => {
                      historyAction.current = 'replace'
                      setSeverity(value)
                    }}
                    findings={anomalies}
                    findingsState={findingsState}
                    onRetryFindings={retryFindings}
                    transactionOrdinals={ordinals}
                    onOpenTxn={openTxn}
                    onOpenEvent={openEvent}
                  />
                )}
                {tab === 'schema' && fileId > 0 && (
                  <SchemaView
                    key={rebuiltRevision}
                    fileId={fileId}
                    timezone={timezone}
                    onOpenEvent={openEvent}
                    onViewEvents={() => chooseTab('events')}
                  />
                )}
              </div>
            </>
          )}
        </main>
      </div>
      <SettingsView
        opened={settingsOpen}
        selectedFile={file}
        files={filesLoaded && !filesErr ? files : undefined}
        onSaved={setWorkspaceSettings}
        returnFocus={settingsReturnFocus}
        initialSection={settingsSection}
        initialCommand={editedShortcut}
        onClose={() => {
          setSettingsOpen(false)
          if (fromHelp.current) {
            fromHelp.current = false
            setHelpOpen(true)
          }
        }}
        onOpenArchitecture={() => {
          fromSettings.current = true
          setSettingsOpen(false)
          setArchitectureOpen(true)
        }}
      />
      <Dialog
        open={architectureOpen}
        onOpenChange={(open) => {
          setArchitectureOpen(open)
          if (!open && fromSettings.current) {
            fromSettings.current = false
            setSettingsOpen(true)
          }
        }}
      >
        <DialogPopup className="architecture-dialog" closeProps={{ 'aria-label': 'Close architecture' }}>
          <DialogHeader>
            <DialogTitle className="view-heading">Architecture</DialogTitle>
          </DialogHeader>
          <DialogPanel className="architecture-dialog-content">
            <ArchitectureView
              key={architectureOpen ? 'architecture-open' : 'architecture-closed'}
              onOpenSettings={() => {
                fromSettings.current = false
                setArchitectureOpen(false)
                setSettingsSection('decoding')
                setSettingsOpen(true)
              }}
            />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
      <HelpView
        opened={helpOpen}
        initialTopic={helpTopic}
        onClose={() => setHelpOpen(false)}
        returnFocus={helpReturnFocus}
        onCustomize={(command) => {
          fromHelp.current = true
          setEditedShortcut(command)
          setHelpOpen(false)
          setSettingsSection('keyboard')
          setSettingsOpen(true)
        }}
      />
    </SSEContext.Provider>
  )
}
