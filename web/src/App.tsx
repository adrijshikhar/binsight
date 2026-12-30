import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, PointerEvent, ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogPopup, DialogTitle, DialogHeader, DialogPanel } from '@/components/ui/dialog'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Empty, EmptyHeader, EmptyTitle, EmptyDescription, EmptyContent } from '@/components/ui/empty'
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip'
import { CircleHelp, Clock3, FileText, Moon, Sun, TriangleAlert } from 'lucide-react'
import { api } from './lib/api'
import { apiUrl } from './lib/apiUrl'
import { useFindings } from './lib/useFindings'
import { readEventViewState, type EventViewState } from './lib/investigation'
import type { BinlogFile, EventRow, Settings, Severity, StreamStatus, Txn } from './lib/types'
import Sidebar, { type WorkspaceView } from './components/Sidebar'
import { emptyFilters, type Filters } from './components/FilterBar'
import { buildUrlState, readUrlState, writeUrlState, pushUrlState, type UrlState } from './lib/url'
import { createStreamStore, SSEContext, type IndexEvent } from './lib/sse'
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
import DashboardView, { type DashboardSession } from './views/DashboardView'
import DashboardInspector from './components/DashboardInspector'
import type { EvidenceRef } from './lib/dashboard'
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
    case 'dashboard':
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

type TransactionAliases = { to: number; ids: ReadonlyMap<number, number | null> }

function translateTxnFilters(ids: number[], revision: number, aliases: TransactionAliases[]) {
  let mapped = ids
  let removed = 0
  for (const entry of aliases) {
    if (revision >= entry.to) continue
    const result = remapTxnIds(mapped, entry.ids)
    mapped = result.mapped
    removed += result.removed
    revision = entry.to
  }
  return { mapped, removed, revision }
}

function isRebuild(previous: BinlogFile, current: BinlogFile) {
  if (previous.index_revision !== undefined && current.index_revision !== undefined)
    return previous.index_revision !== current.index_revision
  return (
    current.indexed_by_adapter !== previous.indexed_by_adapter ||
    current.last_indexed_offset < previous.last_indexed_offset ||
    (current.size === previous.size &&
      current.last_indexed_offset === previous.last_indexed_offset &&
      current.indexed_at !== previous.indexed_at)
  )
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
  const dashboardSession = useRef<DashboardSession | undefined>(undefined)
  const dashboardGuard = useRef<((navigate: () => void) => void) | undefined>(undefined)
  const [evidence, setEvidence] = useState<EvidenceRef>()
  const inspect = (target: EvidenceRef) => {
    history.pushState({ ...history.state, binsightEvidence: target }, '')
    setEvidence(target)
  }
  const [tab, setTab] = useState<WorkspaceView>(initialUrl.event ? 'events' : normalizeTab(initialUrl.tab))
  const [filters, setFilters] = useState(() => readFilters(initialUrl))
  const [txnIds, setTxnIds] = useState(() => readTxnIds(initialUrl))
  const [severity, setSeverity] = useState<Severity | ''>(initialUrl.severity ?? '')
  const txnIdsRef = useRef(txnIds)
  txnIdsRef.current = txnIds
  const [removedTxnFilters, setRemovedTxnFilters] = useState(0)
  const [eventPos, setEventPos] = useState(initialUrl.event)
  const [fileRebuilds, setFileRebuilds] = useState<Record<number, number>>({})
  const rebuiltRevision = fileRebuilds[fileId] ?? 0
  const txnFilterRevision = useRef(0)
  const [txnAttempt, setTxnAttempt] = useState(0)
  const retryTransactions = () => setTxnAttempt((value) => value + 1)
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
  const [completedIndex, setCompletedIndex] = useState<IndexEvent | null>(null)
  const [stream] = useState(createStreamStore)
  const [connection, setConnection] = useState<'connecting' | 'connected' | 'reconnecting'>('connecting')
  const [txnSnapshot, setTxnSnapshot] = useState<{
    file: number
    revision: number
    values: Txn[]
    loading: boolean
    error: string
  }>()
  const file = files.find((item) => item.id === fileId)
  const [indexingFile, setIndexingFile] = useState<number | null>(null)
  const rebuilding = file?.state === 'indexing' || indexingFile === fileId
  const currentTxns =
    !rebuilding && txnSnapshot?.file === fileId && txnSnapshot.revision === rebuiltRevision ? txnSnapshot : undefined
  const transactions = useMemo(() => currentTxns?.values ?? [], [currentTxns?.values])
  const [workspaceSettings, setWorkspaceSettings] = useState<Settings | null>(null)
  const [live, setLive] = useState(false)
  const [sidebar, setSidebar] = useState(loadPrefs)
  const [splitRailExpanded, setSplitRailExpanded] = useState(false)
  const narrowWindow = useMediaQuery('(max-width: 1199px)')
  const autoCollapseRail = narrowWindow && !sidebar.collapsed
  const railCollapsed = sidebar.collapsed || (autoCollapseRail && !splitRailExpanded)
  const [drawerWidth, setDrawerWidth] = useState(loadDrawerWidth)
  const [workspaceWidth, setWorkspaceWidth] = useState(() => window.innerWidth)
  const sidebarMax = Math.min(
    SIDEBAR_MAX_WIDTH,
    Math.max(SIDEBAR_MIN_WIDTH, workspaceWidth - MIN_EVENT_LIST_WIDTH - DRAWER_MIN_WIDTH),
  )
  const expandedSidebarWidth = Math.min(sidebar.width, sidebarMax)
  const displayedSidebarWidth = railCollapsed ? SIDEBAR_RAIL_WIDTH : expandedSidebarWidth
  const drawerMax = Math.min(
    DRAWER_MAX_WIDTH,
    Math.max(DRAWER_MIN_WIDTH, workspaceWidth - displayedSidebarWidth - MIN_EVENT_LIST_WIDTH),
  )
  const drawerMin = Math.min(DRAWER_MIN_WIDTH, drawerMax)
  const displayedDrawerWidth = Math.min(drawerWidth, drawerMax)
  const sidebarElement = useRef<HTMLElement>(null)
  const [sidebarMoving, setSidebarMoving] = useState(false)
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)')
  useLayoutEffect(() => {
    // A reversal before the first paint can leave no transition to finish.
    if (sidebarMoving && (reducedMotion || !sidebarElement.current?.getAnimations?.().length)) setSidebarMoving(false)
  }, [sidebarMoving, railCollapsed, reducedMotion])
  const inspectorElement = useRef<HTMLDivElement>(null)
  const pointerGesture = useRef(false)
  const inspectorRouteOpening = useRef<{ pos: number; time: number } | null>(null)
  const [inspectorMotion, setInspectorMotion] = useState<
    { direction: 'open' } | { direction: 'close'; event: EventRow; revision: number }
  >()
  const closing =
    inspectorMotion?.direction === 'close' &&
    inspectorMotion.revision === rebuiltRevision &&
    inspectorMotion.event.file_id === fileId &&
    eventPos === undefined &&
    tab === 'events'
  const inspectorEvent = closing ? inspectorMotion.event : selected
  useLayoutEffect(() => {
    if (inspectorMotion && (reducedMotion || !inspectorEvent || !inspectorElement.current?.getAnimations?.().length)) {
      setInspectorMotion(undefined)
    }
  }, [inspectorMotion, inspectorEvent, reducedMotion])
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
  const appending = useRef(new Set<number>())
  const readyFiles = useRef(new Map<number, BinlogFile>())
  const knownTransactions = useRef(new Map<number, { revision: number; byId: Map<number, Txn> }>())
  const rebuiltTransactions = useRef(new Map<number, TransactionAliases[]>())
  const historicalTxnFilters = useRef(new Map<number, Set<number>>())
  const pendingIndexEvent = useRef<IndexEvent | null>(null)
  const indexSequence = useRef(0)
  const [overviewRevisions, setOverviewRevisions] = useState<Record<number, number>>({})
  const shortcuts = useShortcutBindings()
  const overlayOpen = settingsOpen || architectureOpen || helpOpen
  const { resolved, setPreference } = useColorScheme()
  const [lastDark, setLastDark] = useState<'dark' | 'midnight'>('dark')
  const timezone = workspaceSettings?.timezone === 'local' ? 'local' : 'utc'

  useEffect(() => savePrefs(sidebar), [sidebar])
  useEffect(() => saveDrawerWidth(drawerWidth), [drawerWidth])
  useEffect(() => {
    const onResize = () => {
      setSidebarMoving(false)
      setInspectorMotion(undefined)
      setWorkspaceWidth(window.innerWidth)
    }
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
      txnFilterRevision.current = 0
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
        const fid = fileIdRef.current
        const previousFile = availableFiles.current?.find((item) => item.id === fid)
        // Keep the published prefix while the server stages an append.
        next = next.map((item) =>
          item.state === 'indexing' && appending.current.has(item.id)
            ? (readyFiles.current.get(item.id) ?? item)
            : item,
        )
        const rebuilt: number[] = []
        for (const item of next) {
          if (item.state !== 'ready') continue
          const previous = readyFiles.current.get(item.id)
          if (previous && isRebuild(previous, item)) rebuilt.push(item.id)
          // An append can finish before the stream opens or while a notification is dropped.
          if (
            item.id === fid &&
            previousFile &&
            pendingIndexEvent.current?.file_id !== fid &&
            (previousFile.state === 'indexing' || item.last_indexed_offset > previousFile.last_indexed_offset)
          ) {
            const seq = ++indexSequence.current
            pendingIndexEvent.current = { type: 'index_done', file_id: fid, seq }
          }
          readyFiles.current.set(item.id, item)
        }
        if (rebuilt.length) {
          setFileRebuilds((revisions) => {
            const updated = { ...revisions }
            for (const id of rebuilt) updated[id] = (updated[id] ?? 0) + 1
            return updated
          })
          if (chartEntry.current && rebuilt.includes(chartEntry.current.fileId)) {
            chartEntry.current = null
            setChartRestore(undefined)
          }
        }
        availableFiles.current = next
        setIndexingFile(null)
        setFiles(next)
        if (pendingIndexEvent.current) {
          setLastIndexEvent(pendingIndexEvent.current)
          const { file_id, seq } = pendingIndexEvent.current
          setOverviewRevisions((revisions) => ({ ...revisions, [file_id]: seq }))
          setCompletedIndex(pendingIndexEvent.current)
          pendingIndexEvent.current = null
        }
        setFilesLoaded(true)
        setFilesErr('')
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
    const source = new EventSource(apiUrl('/api/stream'))
    let reconnecting = false
    let timer: ReturnType<typeof setTimeout> | undefined
    source.onopen = () => {
      if (reconnecting) {
        clearTimeout(timer)
        if (fileIdRef.current)
          pendingIndexEvent.current = { type: 'reconnected', file_id: fileIdRef.current, seq: ++indexSequence.current }
        refreshFiles()
        pollStream()
      }
      reconnecting = false
      setConnection('connected')
    }
    source.onerror = () => {
      appending.current.clear()
      reconnecting = true
      setConnection('reconnecting')
    }
    source.onmessage = (event) => {
      setConnection('connected')
      try {
        const message = JSON.parse(event.data)
        if (message?.type === 'stream_status' && typeof message.status?.state === 'string') {
          stream.publish(message.status as StreamStatus)
        } else if (typeof message?.file_id === 'number' && typeof message.type === 'string') {
          const fileId = message.file_id
          if (message.type === 'index_start' && message.append === true) {
            appending.current.add(fileId)
            return
          }
          if (['index_start', 'index_done', 'index_error'].includes(message.type)) appending.current.delete(fileId)
          if (message.type === 'index_progress') return
          clearTimeout(timer)
          timer = setTimeout(refreshFiles, 750)
          const revision = ++indexSequence.current
          const indexEvent = { type: message.type, file_id: fileId, seq: revision }
          // Block old transaction IDs immediately, even if a pre-index poll is still in flight.
          if (message.type === 'index_start' && fileId === fileIdRef.current) {
            fileListRequest.current++
            setIndexingFile(fileId)
          }
          // Read file revisions before letting Events or transaction lookups refresh.
          if (message.type.startsWith('anomalies_') && fileId === fileIdRef.current) {
            clearTimeout(timer)
            refreshFiles()
          } else if (message.type === 'index_done') {
            if (fileId === fileIdRef.current) pendingIndexEvent.current = indexEvent
            else setLastIndexEvent(indexEvent)
          } else {
            setLastIndexEvent(indexEvent)
          }
          if (message.type === 'index_error') {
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
        .then(stream.publish)
        .catch(() => {})
    pollStream()
    const streamPoll = setInterval(pollStream, 10000)
    return () => {
      source.close()
      clearTimeout(timer)
      clearInterval(filesPoll)
      clearInterval(streamPoll)
    }
  }, [refreshFiles, stream])

  const indexDataRevision = completedIndex?.file_id === fileId ? completedIndex.seq : 0
  const txnFiltersBlocked = txnIds.length > 0 && txnFilterRevision.current < rebuiltRevision
  const {
    findings: anomalies,
    state: findingsState,
    retry: retryFindings,
  } = useFindings(
    fileId,
    indexDataRevision,
    rebuiltRevision * 2 + (rebuilding ? 1 : 0),
    !!file && !rebuilding,
    file?.findings_version,
    file?.findings_status === 'loading',
  )
  useEffect(() => {
    if (rebuilding) {
      setTxnSnapshot(undefined)
      return
    }
    if (!fileId || !['events', 'txns', 'anomalies'].includes(tab)) return
    let active = true
    const identity = { file: fileId, revision: rebuiltRevision }
    setTxnSnapshot((previous) => ({
      ...identity,
      values: previous?.file === fileId && previous.revision === rebuiltRevision ? previous.values : [],
      loading:
        previous?.file !== fileId || previous.revision !== rebuiltRevision || previous.loading || !!previous.error,
      error: '',
    }))
    api
      .txns(fileId)
      .then((values) => {
        if (!active || fileIdRef.current !== fileId) return
        const current = values.filter((txn) => txn.file_id === fileId)
        const known = knownTransactions.current.get(fileId)
        const aliases = rebuiltTransactions.current.get(fileId) ?? []
        if (rebuiltRevision > (known?.revision ?? 0)) {
          const usedIds = historicalTxnFilters.current.get(fileId) ?? new Set<number>()
          const previous = new Map<number, Txn>()
          for (const id of usedIds) {
            const txn = known?.byId.get(id)
            if (txn) previous.set(id, txn)
          }
          const replacements = transactionRebuildAliases(previous, current)
          for (const replacement of replacements.values()) {
            if (replacement !== null) usedIds.add(replacement)
          }
          historicalTxnFilters.current.set(fileId, usedIds)
          aliases.push({ to: rebuiltRevision, ids: replacements })
          rebuiltTransactions.current.set(fileId, aliases)
        }
        const ids = txnIdsRef.current
        if (txnFilterRevision.current < rebuiltRevision) {
          const { mapped, removed } = translateTxnFilters(ids, txnFilterRevision.current, aliases)
          txnFilterRevision.current = rebuiltRevision
          if (mapped.length !== ids.length || mapped.some((id, index) => id !== ids[index])) {
            historyAction.current = 'replace'
            setTxnIds(mapped)
          } else if (ids.length) {
            historyAction.current = 'replace'
            setHistoryRevision((value) => value + 1)
          }
          if (removed) setRemovedTxnFilters(removed)
        }
        const byId = known?.revision === rebuiltRevision ? known.byId : new Map<number, Txn>()
        for (const txn of current) if (!byId.has(txn.id)) byId.set(txn.id, txn)
        knownTransactions.current.set(fileId, { revision: rebuiltRevision, byId })
        setTxnSnapshot({ ...identity, values: current, loading: false, error: '' })
      })
      .catch((error: unknown) => {
        if (!active || fileIdRef.current !== fileId) return
        const message = error instanceof Error ? error.message : String(error)
        setTxnSnapshot(
          (previous) => previous && { ...previous, loading: false, error: message || 'Transactions unavailable.' },
        )
      })
    return () => {
      active = false
    }
  }, [fileId, indexDataRevision, rebuiltRevision, rebuilding, tab, txnAttempt])

  useEffect(() => {
    if (eventPos === undefined || !fileId || selected) return
    setEventLinkError(null)
    const sequence = ++request.current
    api
      .events({ file: fileId, from_pos: eventPos, to_pos: eventPos, limit: 1 })
      .then((page) => {
        if (request.current !== sequence) return
        const event = page.events.find((item) => item.file_id === fileId && item.pos === eventPos)
        const route = inspectorRouteOpening.current
        inspectorRouteOpening.current = null
        if (event) {
          if (route?.pos === event.pos && performance.now() - route.time < 350)
            setInspectorMotion({ direction: 'open' })
          setSelection({ event, revision: rebuiltRevision })
        } else {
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
    if (txnIds.length) {
      const usedIds = historicalTxnFilters.current.get(fileId) ?? new Set<number>()
      for (const id of txnIds) usedIds.add(id)
      historicalTxnFilters.current.set(fileId, usedIds)
    }
    if (action === 'pop' || tab === 'dashboard') return
    if (action === 'replace') writeUrlState(urlState)
    else pushUrlState(urlState)
    window.history.replaceState(
      {
        ...window.history.state,
        ...(tab === 'events' && eventViewRef.current?.file === fileId && { binsightEvents: eventViewRef.current }),
        binsightTxnRevision: txnFilterRevision.current,
      },
      '',
    )
  }, [fileId, tab, eventPos, txnIds, filters, severity, historyRevision])

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      const snapshot = readUrlState()
      if (dashboardGuard.current && snapshot.tab !== 'dashboard') {
        history.pushState({ dashboardScope: dashboardSession.current?.request }, '', '?view=dashboard')
        dashboardGuard.current(() => history.back())
        return
      }
      setEvidence(snapshot.tab === 'dashboard' ? event.state?.binsightEvidence : undefined)
      if (snapshot.tab === 'dashboard') {
        historyAction.current = 'push'
        setTab('dashboard')
        setEventPos(undefined)
        setSelection(null)
        return
      }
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
      const revision = event.state?.binsightTxnRevision
      const {
        mapped,
        removed,
        revision: mappedRevision,
      } = translateTxnFilters(
        ids,
        Number.isSafeInteger(revision) ? revision : 0,
        rebuiltTransactions.current.get(id) ?? [],
      )
      txnFilterRevision.current = mappedRevision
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

  const { txnSeverity, posSeverity } = useMemo(() => {
    const txnSeverity = new Map<number, Severity>()
    const posSeverity = new Map<number, Severity>()
    if (findingsState.status === 'stale') return { txnSeverity, posSeverity }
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
  }, [anomalies, fileId, transactions, findingsState.status])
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
    txnFilterRevision.current = rebuiltRevision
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
  const navigate = (go: () => void) => {
    if (tab === 'dashboard' && dashboardGuard.current) dashboardGuard.current(go)
    else go()
  }
  const chooseTab = (view: WorkspaceView) =>
    navigate(() => {
      if (view === 'dashboard' && tab !== 'dashboard') history.pushState(null, '', '?view=dashboard')
      if (tab === 'events' && view !== 'events') {
        request.current += 1
        setSelection(null)
        setEventPos(undefined)
      }
      setTab(view)
    })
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

  const selectedIndex = inspectorEvent ? orderedEvents.findIndex((event) => event.pos === inspectorEvent.pos) : -1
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
  const nextTheme = resolved === 'light' ? lastDark : 'light'
  const contextActions = (
    <div className="workspace-actions" role="group" aria-label="Workspace actions">
      <span className="workspace-timezone">
        <Clock3 size={14} aria-hidden="true" /> {workspaceSettings?.timezone === 'local' ? 'Local' : 'UTC'}
      </span>
      <IconAction label="Help" shortcut={shortcuts.help} onClick={() => openHelp()}>
        <CircleHelp />
      </IconAction>
      <IconAction
        label={'Switch to ' + nextTheme + ' theme'}
        onClick={() => {
          if (resolved !== 'light') setLastDark(resolved)
          setPreference(nextTheme)
        }}
      >
        {resolved !== 'light' ? <Sun /> : <Moon />}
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
  const inspector = inspectorEvent && (
    <div
      ref={inspectorElement}
      className="workspace-inspector"
      data-toggling={inspectorMotion?.direction}
      inert={closing}
      style={{ '--inspector-width': displayedDrawerWidth + 'px' } as CSSProperties}
      onTransitionEnd={(event) => {
        if (event.target === event.currentTarget && event.propertyName === 'width') setInspectorMotion(undefined)
      }}
    >
      <Drawer
        key={rebuiltRevision}
        fileId={fileId}
        fileName={fileName}
        event={inspectorEvent}
        initialInspector={
          (readEventViewState(window.history.state?.binsightEvents, fileId) ?? eventViewRef.current)?.inspector
        }
        onInspectorChange={(value) => saveEventView({ inspector: value })}
        transactionOrdinal={inspectorEvent.txn_id ? ordinals.get(inspectorEvent.txn_id) : undefined}
        findings={(findingsState.status === 'stale' ? [] : anomalies).filter(
          (anomaly) =>
            anomaly.event_pos === inspectorEvent.pos ||
            (anomaly.event_pos == null && inspectorEvent.txn_id != null && anomaly.txn_id === inspectorEvent.txn_id),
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
        onClose={() => {
          if (pointerGesture.current && !reducedMotion) {
            setInspectorMotion({ direction: 'close', event: inspectorEvent, revision: rebuiltRevision })
          }
          closeDrawer()
        }}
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
        }}
        onKeyDownCapture={() => {
          inspectorRouteOpening.current = null
          setSidebarMoving(false)
          setInspectorMotion(undefined)
        }}
        onPointerDownCapture={(event) => {
          inspectorRouteOpening.current = null
          if (!(event.target instanceof Element)) return
          if (event.target.closest('.workspace-sidebar-resize')) setSidebarMoving(false)
          if (event.target.closest('[aria-label="Resize details panel"]')) setInspectorMotion(undefined)
        }}
      >
        <a className="workspace-skip" href="#workspace-main">
          Skip to main content
        </a>
        <aside
          ref={sidebarElement}
          data-toggling={sidebarMoving ? (railCollapsed ? 'close' : 'open') : undefined}
          className="workspace-sidebar"
          aria-label="Workspace sidebar"
          style={{ width: displayedSidebarWidth, '--expanded-width': expandedSidebarWidth + 'px' } as CSSProperties}
          onTransitionEnd={(event) => {
            if (event.target === event.currentTarget && event.propertyName === 'width') setSidebarMoving(false)
          }}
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
            moving={sidebarMoving}
            onToggle={(pointer) => {
              setSidebarMoving(pointer && !reducedMotion)
              if (autoCollapseRail) setSplitRailExpanded((value) => !value)
              else {
                if (narrowWindow && sidebar.collapsed) setSplitRailExpanded(true)
                setSidebar((value) => ({ ...value, collapsed: !value.collapsed }))
              }
            }}
            onSelect={(id) => {
              navigate(() => {
                if (id !== fileId) changeFile(id, true)
                if (tab === 'dashboard') setTab('overview')
              })
            }}
            onSettings={() => {
              setSettingsReturnFocus(document.activeElement instanceof HTMLElement ? document.activeElement : null)
              setEditedShortcut(undefined)
              setSettingsSection('decoding')
              setSettingsOpen(true)
            }}
            stream={stream}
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
          {tab === 'dashboard' ? (
            <>
              <DashboardView
                files={files}
                timezone={timezone}
                connection={connection}
                header={contextActions}
                onInspect={inspect}
                session={dashboardSession}
                guard={dashboardGuard}
              />
              {evidence && (
                <DashboardInspector
                  key={evidence.event_id}
                  target={evidence}
                  timezone={timezone}
                  fileName={files
                    .find((f) => String(f.id) === evidence.file_id)
                    ?.path.split('/')
                    .pop()}
                  close={() => history.back()}
                />
              )}
            </>
          ) : noFile ? (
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
                if (!txnFiltersBlocked || ids.length === 0) txnFilterRevision.current = rebuiltRevision
                setTxnIds(ids)
              }}
              onMissingResultsHelp={() => openHelp('missing')}
              transactionOrdinals={ordinals}
              txnSeverity={txnSeverity}
              timezone={timezone}
              pageSize={workspaceSettings?.page_size}
              rebuiltRevision={rebuiltRevision}
              txnFilterRecovery={txnFiltersBlocked ? (currentTxns?.error ? 'error' : 'loading') : undefined}
              onRetryTxnFilters={retryTransactions}
              selectedPos={eventPos ?? -1}
              selectedTimestamp={selected?.ts}
              onSelect={(event) => {
                if (!selected) {
                  setInspectorMotion(pointerGesture.current && !reducedMotion ? { direction: 'open' } : undefined)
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
                    key={`${file.id}:${rebuiltRevision}`}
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
                    transactions={transactions}
                    loading={!currentTxns || currentTxns.loading}
                    error={currentTxns?.error ?? ''}
                    retry={retryTransactions}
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
                    indexRevision={indexDataRevision}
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
                    onDetectionFinished={file?.findings_version ? refreshFiles : retryFindings}
                    transactionOrdinals={ordinals}
                    onOpenTxn={openTxn}
                    onOpenEvent={openEvent}
                  />
                )}
                {tab === 'schema' && fileId > 0 && (
                  <SchemaView
                    key={rebuiltRevision}
                    fileId={fileId}
                    indexRevision={indexDataRevision}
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
