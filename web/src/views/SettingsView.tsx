import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  Archive,
  ChevronRight,
  Download,
  Folder,
  Keyboard,
  Layers,
  Monitor,
  Network,
  Radio,
  RotateCcw,
  TriangleAlert,
  Upload,
} from 'lucide-react'
import { api } from '../lib/api'
import { useRetryFocus } from '../lib/a11y'
import type { AdapterInfo, BinlogFile, Settings } from '../lib/types'
import { useColorScheme, type DensityPreference, type ThemePreference } from '../lib/colorScheme'
import { ActionButton, ActionFooter } from '@/components/ActionFooter'
import { DensityPreview } from '@/components/DensityPreview'
import { ShortcutEditor } from '@/components/ShortcutEditor'
import {
  Dialog,
  DialogDescription,
  DialogPopup,
  DialogTitle,
  DialogHeader,
  DialogPanel,
  DialogFooter,
} from '@/components/ui/dialog'
import { Tabs, TabsList, TabsTab, TabsPanel } from '@/components/ui/tabs'
import { Select, SelectTrigger, SelectValue, SelectPopup, SelectItem } from '@/components/ui/select'
import {
  NumberField,
  NumberFieldGroup,
  NumberFieldDecrement,
  NumberFieldIncrement,
  NumberFieldInput,
} from '@/components/ui/number-field'
import { Label } from '@/components/ui/label'
import { RadioGroupPrimitive, RadioPrimitive } from '@/components/ui/radio-group'
import { segmentedControlItemVariants, segmentedControlRootClassName } from '@/lib/segmented-control'
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { notifySettings } from '@/lib/settingsNotice'
import {
  mergeSettingsBackup,
  settingsChanges,
  STREAM_FLAVORS,
  THRESHOLD_LABELS,
  TIMEZONES,
  type SettingsDraft,
} from '@/lib/settingsBackup'
import { setShortcutBindings, useShortcutBindings, type ShortcutBindings, type ShortcutId } from '@/lib/shortcuts'

const GIB = 1073741824

/** What each adapter capability means - surfaced as a tooltip on the badge so
 *  the opaque UPPERCASE labels (FULLSCAN, SEEKDECODE, etc.) are self-explaining. */
const CAP_DESC: Record<string, string> = {
  FullScan: 'Can index an entire binlog file in one decode pass - eligible to be the indexer.',
  SeekDecode: 'Can decode a single event at a byte offset - powers the detail drawer / jump-to-position.',
  ResumeDecode: 'Can resume decoding from the last committed offset - used for the incremental live tail.',
  RemoteStream: 'Can connect to a MySQL/MariaDB server as a replica and stream its binlogs.',
  RowImages: 'Surfaces before/after row images - needed for the Rows and Diff views.',
}
const CAP_LABEL: Record<string, string> = {
  FullScan: 'Full scan',
  SeekDecode: 'Seek',
  ResumeDecode: 'Resume',
  RemoteStream: 'Remote streaming',
  RowImages: 'Row images',
}

/** Humanize a byte count into a GiB/MiB/KiB hint for the txn-bytes threshold. */
function humanizeBytes(n: number | null): string {
  if (!n || n <= 0) return ''
  if (n >= GIB) return `= ${(n / GIB).toFixed(2)} GiB`
  if (n >= 1048576) return `= ${(n / 1048576).toFixed(2)} MiB`
  if (n >= 1024) return `= ${(n / 1024).toFixed(2)} KiB`
  return `= ${n} B`
}

/** Section ids - kept identical to the original so external callers don't break. */
const SECTIONS = [
  { id: 'decoding', label: 'Adapters & roles', Icon: Layers },
  { id: 'display', label: 'Display', Icon: Monitor },
  { id: 'anomalies', label: 'Anomalies', Icon: TriangleAlert },
  { id: 'streaming', label: 'Remote streaming', Icon: Radio },
  { id: 'watch', label: 'Watch', Icon: Folder },
  { id: 'advanced', label: 'Backup & transfer', Icon: Archive },
  { id: 'keyboard', label: 'Keyboard shortcuts', Icon: Keyboard },
] as const

export type SettingsSectionId = (typeof SECTIONS)[number]['id']
type Confirmation = { kind: 'discard' } | { kind: 'restart' } | { kind: 'indexer'; file?: BinlogFile }

function SettingsNumberField({
  id,
  label,
  value,
  onChange,
  error,
  min = 1,
  max,
  step = 1,
  format,
}: {
  id: string
  label: string
  value: number | null
  onChange: (value: number | null) => void
  error?: string
  min?: number
  max?: number
  step?: number
  format?: Intl.NumberFormatOptions
}) {
  const errorId = `${id}-error`
  return (
    <div className="flex flex-col gap-1.5 w-full">
      <Label htmlFor={id}>{label}</Label>
      <NumberField
        value={value}
        onValueChange={onChange}
        min={min}
        max={max}
        step={step}
        format={format}
        allowOutOfRange
      >
        <NumberFieldGroup>
          <NumberFieldDecrement aria-label={`Decrease ${label.toLowerCase()}`} />
          <NumberFieldInput id={id} aria-invalid={!!error} aria-describedby={error ? errorId : undefined} />
          <NumberFieldIncrement aria-label={`Increase ${label.toLowerCase()}`} />
        </NumberFieldGroup>
      </NumberField>
      {error && (
        <p id={errorId} className="settings-field-error">
          {error}
        </p>
      )}
    </div>
  )
}

function redactSettings(settings: Settings): Settings {
  return { ...settings, stream: { ...settings.stream, password: '' } }
}

function isSettingsImport(value: unknown): value is Settings {
  if (!value || typeof value !== 'object') return false
  const { roles, stream, anomaly, timezone, page_size } = value as Partial<Settings>
  return (
    Number.isSafeInteger(page_size) &&
    (timezone === 'utc' || timezone === 'local') &&
    !!roles &&
    typeof roles.indexer === 'string' &&
    typeof roles.detail === 'string' &&
    Array.isArray(roles.diff) &&
    roles.diff.every((name) => typeof name === 'string') &&
    !!anomaly &&
    [anomaly.txn_bytes, anomaly.txn_rows, anomaly.txn_seconds, anomaly.event_rows].every(Number.isSafeInteger) &&
    !!stream &&
    typeof stream.enabled === 'boolean' &&
    typeof stream.host === 'string' &&
    !/[/@\s]/.test(stream.host) &&
    typeof stream.user === 'string' &&
    (stream.flavor === 'mysql' || stream.flavor === 'mariadb') &&
    [stream.port, stream.server_id, stream.max_spool_bytes].every(Number.isSafeInteger)
  )
}

function fileName(file: BinlogFile) {
  return file.path.split(/[/\\]/).pop() || file.path
}

export interface SettingsViewProps {
  opened?: boolean
  onClose: () => void
  onSaved?: (settings: Settings) => void
  initialSection?: SettingsSectionId
  initialCommand?: ShortcutId
  selectedFile?: BinlogFile
  files?: readonly BinlogFile[]
  returnFocus?: HTMLElement | null
  onOpenArchitecture?: () => void
}

export default function SettingsView(props: SettingsViewProps) {
  const { preference, setPreference, setThemePreview, densityPreference, setDensityPreference } = useColorScheme()
  const [themeDraft, setThemeDraft] = useState<ThemePreference | null>(null)
  const [densityDraft, setDensityDraft] = useState<DensityPreference | null>(null)
  const savedShortcuts = useShortcutBindings()
  const [shortcutDraft, setShortcutDraft] = useState<ShortcutBindings | null>(null)
  const [recording, setRecording] = useState<ShortcutId | null>(null)
  const [settings, setSettings] = useState<Settings | null>(null)
  const savedSettings = useRef<Settings | null>(null)
  const [loadedAdapters, setLoadedAdapters] = useState<AdapterInfo[] | null>(null)
  const [loadError, setLoadError] = useState<string>('')
  const [adapterError, setAdapterError] = useState('')
  const [settingsAttempt, retrySettings] = useState(0)
  const [adaptersAttempt, retryAdapters] = useState(0)
  const [importError, setImportError] = useState<string>('')
  const [importStaged, setImportStaged] = useState(false)
  const [readingImport, setReadingImport] = useState(false)
  const importVersion = useRef(0)
  const stageImport = useRef<(value: Settings) => void>(() => {})
  const [saveError, setSaveError] = useState<string>('')
  const [restartError, setRestartError] = useState<string>('')
  const [rescanError, setRescanError] = useState('')
  const [scheduleError, setScheduleError] = useState<{ file: BinlogFile; message: string } | null>(null)
  const [pending, setPending] = useState<'save' | 'reindex' | 'restart' | 'rescan' | null>(null)
  const busy = pending !== null
  const retrySave = useRetryFocus(pending === 'save', saveError)
  const retryRescan = useRetryFocus(pending === 'rescan', rescanError)
  const [active, setActive] = useState<SettingsSectionId>(props.initialSection ?? 'decoding')
  const validationFocus = useRef<string>(null)
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
  const lastConfirmation = useRef<Confirmation>(null)
  const safeAction = useRef<HTMLButtonElement>(null)
  const confirmationInvoker = useRef<HTMLElement>(null)
  const architectureInvoker = useRef<HTMLButtonElement>(null)
  const returningFromArchitecture = useRef(false)
  const importInputRef = useRef<HTMLInputElement | null>(null)

  // Number fields as numbers or null when clearing input
  const [pageSize, setPageSize] = useState<number | null>(500)
  const [port, setPort] = useState<number | null>(3306)
  const [serverId, setServerId] = useState<number | null>(1)
  const [spoolGibDraft, setSpoolGibDraft] = useState<number | null>()
  const [txnBytes, setTxnBytes] = useState<number | null>(0)
  const [txnRows, setTxnRows] = useState<number | null>(0)
  const [txnSeconds, setTxnSeconds] = useState<number | null>(0)
  const [eventRows, setEventRows] = useState<number | null>(0)

  const opened = props.opened ?? true
  const density = densityDraft ?? densityPreference
  const shortcuts = shortcutDraft ?? savedShortcuts
  const adapters = loadedAdapters ?? []

  useLayoutEffect(() => {
    if (returningFromArchitecture.current) return
    if (opened) setActive(props.initialSection ?? 'decoding')
    else {
      savedSettings.current = null
      setSettings(null)
      setLoadError('')
    }
  }, [opened, props.initialSection])

  useLayoutEffect(() => {
    if (!validationFocus.current) return
    document.getElementById(validationFocus.current)?.focus()
    validationFocus.current = null
  }, [active])

  useLayoutEffect(() => {
    if (!opened || themeDraft === null) return
    setThemePreview(themeDraft)
    return () => setThemePreview(null)
  }, [opened, themeDraft, setThemePreview])

  const applySettings = useCallback((s: Settings) => {
    setSettings(s)
    setPageSize(s.page_size)
    setPort(s.stream.port)
    setServerId(s.stream.server_id)
    setSpoolGibDraft(undefined)
    setTxnBytes(s.anomaly.txn_bytes)
    setTxnRows(s.anomaly.txn_rows)
    setTxnSeconds(s.anomaly.txn_seconds)
    setEventRows(s.anomaly.event_rows)
  }, [])

  useEffect(() => {
    if (!opened || savedSettings.current) return
    let live = true
    setLoadError('')
    api
      .settings()
      .then((s) => {
        if (!live) return
        const safe = redactSettings(s)
        savedSettings.current = safe
        applySettings(safe)
      })
      .catch((e: unknown) => {
        if (live) setLoadError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      live = false
    }
  }, [applySettings, opened, settingsAttempt])

  useEffect(() => {
    if (!opened || loadedAdapters) return
    let live = true
    setAdapterError('')
    api
      .adapters()
      .then((result) => {
        if (live) setLoadedAdapters(result)
      })
      .catch((error: unknown) => {
        if (live) setAdapterError(error instanceof Error ? error.message : String(error))
      })
    return () => {
      live = false
    }
  }, [adaptersAttempt, loadedAdapters, opened])

  const discard = () => {
    importVersion.current += 1
    setReadingImport(false)
    if (savedSettings.current) applySettings(savedSettings.current)
    setThemeDraft(null)
    setDensityDraft(null)
    setShortcutDraft(null)
    setRecording(null)
    setConfirmation(null)
    setScheduleError(null)
    setRestartError('')
    setRescanError('')
    setImportError('')
    setImportStaged(false)
    setSaveError('')
    props.onClose()
  }

  if (!opened) return null

  if (!settings)
    return (
      <Dialog
        open={true}
        onOpenChange={(open) => {
          if (!open) discard()
        }}
      >
        <DialogPopup className="max-w-4xl sm:h-[min(80vh,640px)]" closeProps={{ 'aria-label': 'Close settings' }}>
          <DialogHeader>
            <DialogTitle className="view-heading">Settings</DialogTitle>
          </DialogHeader>
          <DialogPanel className="min-h-0 flex-1">
            {loadError ? (
              <Alert variant="error">
                <AlertDescription>{loadError}</AlertDescription>
                <ActionButton
                  action="retry"
                  variant="outline"
                  aria-label="Retry loading settings"
                  onClick={() => retrySettings((attempt) => attempt + 1)}
                >
                  Retry
                </ActionButton>
              </Alert>
            ) : (
              <p role="status">Loading settings...</p>
            )}
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    )

  const indexerOptions = adapters.filter((a) => a.capabilities.FullScan).map((a) => ({ value: a.name, label: a.name }))
  const detailOptions = adapters
    .filter((a) => a.capabilities.FullScan || a.capabilities.SeekDecode)
    .map((a) => ({ value: a.name, label: a.name }))

  const maxSpoolGib =
    spoolGibDraft === undefined ? Number((settings.stream.max_spool_bytes / GIB).toFixed(2)) : spoolGibDraft

  const validInteger = (n: number | null, min = 0) => n !== null && Number.isSafeInteger(n) && n >= min
  const validThresholds = [txnBytes, txnRows, txnSeconds, eventRows].every((value) => validInteger(value))
  const maxPort = 65535
  const maxServerId = 4_294_967_295
  const numericErrors = {
    pageSize: validInteger(pageSize, 1) ? undefined : 'Enter a whole number greater than zero.',
    port:
      port !== null && validInteger(port, 1) && port <= maxPort
        ? undefined
        : `Enter a whole number from 1 to ${maxPort}.`,
    serverId:
      serverId !== null && validInteger(serverId, 1) && serverId <= maxServerId
        ? undefined
        : `Enter a whole number from 1 to ${maxServerId}.`,
    spool:
      maxSpoolGib !== null && Number.isFinite(maxSpoolGib) && maxSpoolGib >= 0
        ? undefined
        : 'Enter zero or a positive number in GiB.',
  }
  const validNumbers = validThresholds && !Object.values(numericErrors).some(Boolean)
  const hiddenIssue = (
    [
      { id: 'field-page-size', label: 'Page size', section: 'display', error: numericErrors.pageSize },
      { id: 'field-port', label: 'Port', section: 'streaming', error: numericErrors.port },
      { id: 'field-server-id', label: 'Server ID', section: 'streaming', error: numericErrors.serverId },
      { id: 'field-max-spool', label: 'Maximum spool (GiB)', section: 'streaming', error: numericErrors.spool },
    ] as const
  ).find(({ section, error }) => error && section !== active)
  const validIndexer = !adapters.length || indexerOptions.some(({ value }) => value === settings.roles.indexer)
  const validDetail = !adapters.length || detailOptions.some(({ value }) => value === settings.roles.detail)
  const validDiff =
    settings.roles.diff.length > 0 &&
    (!adapters.length || settings.roles.diff.every((name) => adapters.some((adapter) => adapter.name === name)))
  const validHost = !settings.stream.enabled || !!settings.stream.host.trim()
  const validUser = !settings.stream.enabled || !!settings.stream.user.trim()
  const canSave =
    validNumbers && validIndexer && validDetail && validDiff && validHost && validUser && !recording && !readingImport

  const draft: SettingsDraft = {
    ...settings,
    page_size: pageSize,
    anomaly: {
      ...settings.anomaly,
      txn_bytes: txnBytes,
      txn_rows: txnRows,
      txn_seconds: txnSeconds,
      event_rows: eventRows,
    },
    stream: {
      ...settings.stream,
      port,
      server_id: serverId,
      max_spool_bytes:
        spoolGibDraft === undefined
          ? settings.stream.max_spool_bytes
          : spoolGibDraft === null
            ? null
            : Math.round(spoolGibDraft * GIB),
    },
  }

  const payload = validNumbers ? (draft as Settings) : null
  const importChanges = importStaged && savedSettings.current ? settingsChanges(savedSettings.current, draft) : []
  stageImport.current = (incoming) => {
    if (!savedSettings.current) return
    const merged = mergeSettingsBackup(savedSettings.current, draft, incoming)
    setSettings({
      ...settings,
      timezone: merged.timezone,
      roles: merged.roles,
      stream: {
        ...merged.stream,
        port: merged.stream.port ?? settings.stream.port,
        server_id: merged.stream.server_id ?? settings.stream.server_id,
        max_spool_bytes: merged.stream.max_spool_bytes ?? settings.stream.max_spool_bytes,
      },
    })
    if (merged.stream.max_spool_bytes !== draft.stream.max_spool_bytes) setSpoolGibDraft(undefined)
    setPageSize(merged.page_size)
    setPort(merged.stream.port)
    setServerId(merged.stream.server_id)
    setTxnBytes(merged.anomaly.txn_bytes)
    setTxnRows(merged.anomaly.txn_rows)
    setTxnSeconds(merged.anomaly.txn_seconds)
    setEventRows(merged.anomaly.event_rows)
    setImportStaged(true)
  }
  const serverDirty = !payload || JSON.stringify(payload) !== JSON.stringify(savedSettings.current)
  const localDraft = themeDraft !== null || densityDraft !== null || shortcutDraft !== null
  const localDirty =
    (themeDraft !== null && themeDraft !== preference) ||
    (densityDraft !== null && densityDraft !== densityPreference) ||
    JSON.stringify(shortcuts) !== JSON.stringify(savedShortcuts)
  const indexerChanged = settings.roles.indexer !== savedSettings.current?.roles.indexer
  const streamChanged = payload && JSON.stringify(payload.stream) !== JSON.stringify(savedSettings.current?.stream)
  const eligibleFile =
    props.selectedFile?.magic_ok && props.selectedFile.state !== 'indexing' && props.selectedFile.state !== 'stale'
      ? props.selectedFile
      : undefined

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings({ ...settings, [k]: v })

  const confirm = (action: Confirmation) => {
    confirmationInvoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    lastConfirmation.current = action
    setConfirmation(action)
  }

  const close = () => {
    if (busy) return
    if (serverDirty || localDirty) confirm({ kind: 'discard' })
    else discard()
  }

  const scheduleReindex = async (file: BinlogFile) => {
    try {
      await api.reindex(file.id)
      setScheduleError(null)
      notifySettings('Re-index scheduled')
      props.onClose()
    } catch (error) {
      setScheduleError({ file, message: error instanceof Error ? error.message : String(error) })
    }
  }

  const save = async (file?: BinlogFile) => {
    if (!canSave || busy || !payload || (!serverDirty && !localDirty)) return
    setPending('save')
    try {
      const browserOnly = localDraft && !serverDirty
      const saved = browserOnly ? settings : redactSettings(await api.saveSettings(payload))
      savedSettings.current = saved
      applySettings(saved)
      if (themeDraft !== null) setPreference(themeDraft)
      if (densityDraft !== null) setDensityPreference(densityDraft)
      if (shortcutDraft !== null) setShortcutBindings(shortcutDraft)
      setThemeDraft(null)
      setDensityDraft(null)
      setShortcutDraft(null)
      setImportStaged(false)
      setSaveError('')
      if (!browserOnly) props.onSaved?.(saved)
      if (file) {
        setPending('reindex')
        await scheduleReindex(file)
      } else {
        notifySettings('Settings saved')
        props.onClose()
      }
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : String(e))
    } finally {
      setPending(null)
    }
  }

  const requestSave = () => {
    if (!canSave || busy || (!serverDirty && !localDirty)) return
    if (indexerChanged) confirm({ kind: 'indexer', file: eligibleFile })
    else void save()
  }

  const executeConfirmation = async () => {
    if (!confirmation) return
    setConfirmation(null)
    if (confirmation.kind === 'discard') {
      discard()
    } else if (confirmation.kind === 'indexer') {
      if (confirmation.file?.id !== eligibleFile?.id) {
        setSaveError('The selected file changed. Review the new selection before saving.')
        return
      }
      await save(confirmation.file)
    } else {
      setPending('restart')
      setRestartError('')
      try {
        await api.restartStreamFromCurrent()
        notifySettings('Restart scheduled')
      } catch (error) {
        setRestartError(error instanceof Error ? error.message : String(error))
      } finally {
        setPending(null)
      }
    }
  }

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError('')
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    const version = ++importVersion.current
    setReadingImport(true)
    file
      .text()
      .then((txt) => {
        if (version !== importVersion.current) return
        let parsed: unknown
        try {
          parsed = JSON.parse(txt)
        } catch {
          setImportError('invalid settings JSON')
          return
        }
        if (!isSettingsImport(parsed)) {
          setImportError(
            'Malformed settings. Check that the file includes valid adapter, threshold and streaming settings.',
          )
          return
        }
        stageImport.current(parsed)
      })
      .catch((err: unknown) => {
        if (version === importVersion.current)
          setImportError(err instanceof Error ? err.message : 'Failed to read file.')
      })
      .finally(() => {
        if (version === importVersion.current) setReadingImport(false)
      })
  }

  const rescan = async () => {
    if (busy) return
    setPending('rescan')
    setRescanError('')
    try {
      await api.rescan()
      notifySettings('Rescan scheduled')
    } catch (error) {
      setRescanError(error instanceof Error ? error.message : String(error))
    } finally {
      setPending(null)
    }
  }

  const txnBytesHint = humanizeBytes(txnBytes)
  const dialogAction = confirmation ?? lastConfirmation.current
  const confirmationTitle =
    dialogAction?.kind === 'discard'
      ? 'Discard unsaved changes?'
      : dialogAction?.kind === 'restart'
        ? 'Restart remote streaming?'
        : dialogAction?.file
          ? 'Save changes and re-index this file?'
          : 'Save the new default indexer?'

  return (
    <Dialog
      open={opened}
      onOpenChange={(open, details) => {
        if (open) return
        if (details.reason === 'escape-key' && recording) setRecording(null)
        else close()
      }}
    >
      <DialogPopup
        className="settings-dialog"
        initialFocus={() => {
          if (returningFromArchitecture.current) {
            returningFromArchitecture.current = false
            return architectureInvoker.current ?? true
          }
          return props.initialCommand
            ? (document.getElementById(`record-shortcut-${props.initialCommand}`) ?? true)
            : true
        }}
        finalFocus={() => props.returnFocus ?? true}
        closeProps={{ 'aria-label': 'Close settings' }}
      >
        <DialogHeader>
          <DialogTitle className="view-heading">Settings</DialogTitle>
        </DialogHeader>

        <DialogPanel className="settings-content">
          <Tabs
            value={active}
            orientation="vertical"
            className="settings-layout"
            inert={busy}
            onValueChange={(v) => {
              setRecording(null)
              setActive(v as SettingsSectionId)
            }}
          >
            <div className="settings-navigation">
              <TabsList aria-label="Settings sections" className="settings-section-tabs">
                {SECTIONS.map(({ id, label, Icon }) => (
                  <TabsTab key={id} value={id} className="settings-section-tab">
                    <Icon aria-hidden="true" />
                    {label}
                  </TabsTab>
                ))}
              </TabsList>
              {props.onOpenArchitecture && (
                <Button
                  data-labeled
                  ref={architectureInvoker}
                  variant="ghost"
                  className="settings-architecture-link"
                  onClick={() => {
                    setRecording(null)
                    returningFromArchitecture.current = true
                    props.onOpenArchitecture?.()
                  }}
                >
                  <Network aria-hidden="true" />
                  Architecture
                  <ChevronRight aria-hidden="true" />
                </Button>
              )}
            </div>

            {/* Adapters & roles */}
            <TabsPanel value="decoding" className="settings-panel min-w-0">
              <div className="flex flex-col gap-4">
                <div className="space-y-3">
                  <h3 className="section-heading mb-2">Adapters & roles</h3>
                  <p className="mb-3">
                    Choose which decoder handles each task. Focus or hover a capability for its definition.
                  </p>
                  {adapterError ? (
                    <Alert variant="error">
                      <AlertDescription>{adapterError}</AlertDescription>
                      <ActionButton
                        action="retry"
                        variant="outline"
                        aria-label="Retry loading adapters"
                        onClick={() => retryAdapters((attempt) => attempt + 1)}
                      >
                        Retry
                      </ActionButton>
                    </Alert>
                  ) : !loadedAdapters ? (
                    <p role="status">Loading adapters...</p>
                  ) : !loadedAdapters.length ? (
                    <p>No adapters are available.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="text-left whitespace-nowrap">Adapter</TableHead>
                          <TableHead className="text-left">Capabilities</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {adapters.map((a) => (
                          <TableRow key={a.name}>
                            <TableCell className="align-top whitespace-nowrap">{a.name}</TableCell>
                            <TableCell>
                              <div className="flex flex-wrap gap-1">
                                {Object.entries(a.capabilities)
                                  .filter(([, v]) => v)
                                  .map(([k]) => (
                                    <Tooltip key={k}>
                                      <TooltipTrigger
                                        render={
                                          <span tabIndex={0} className="settings-capability inline-flex">
                                            <Badge variant="secondary" size="lg" className="cursor-help">
                                              {CAP_LABEL[k] ?? k}
                                            </Badge>
                                          </span>
                                        }
                                      />
                                      <TooltipPopup>{CAP_DESC[k] ?? k}</TooltipPopup>
                                    </Tooltip>
                                  ))}
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  )}
                </div>

                <div className="space-y-3">
                  <div className="flex flex-col gap-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                      <div className="flex flex-col gap-1.5 w-full">
                        <Label htmlFor="select-indexer">Indexer</Label>
                        <Select
                          disabled={!adapters.length}
                          items={indexerOptions}
                          value={settings.roles.indexer}
                          onValueChange={(v) => v && set('roles', { ...settings.roles, indexer: v })}
                        >
                          <SelectTrigger
                            id="select-indexer"
                            aria-invalid={!validIndexer}
                            aria-describedby={!validIndexer ? 'indexer-error' : undefined}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            {indexerOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        {!validIndexer && (
                          <p id="indexer-error" className="settings-field-error">
                            Choose an adapter that supports full scans.
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col gap-1.5 w-full">
                        <Label htmlFor="select-detail">Event details</Label>
                        <Select
                          disabled={!adapters.length}
                          items={detailOptions}
                          value={settings.roles.detail}
                          onValueChange={(v) => v && set('roles', { ...settings.roles, detail: v })}
                        >
                          <SelectTrigger
                            id="select-detail"
                            aria-invalid={!validDetail}
                            aria-describedby={!validDetail ? 'detail-error' : undefined}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            {detailOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                {opt.label}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        {!validDetail && (
                          <p id="detail-error" className="settings-field-error">
                            Choose an adapter that can decode event details.
                          </p>
                        )}
                      </div>
                    </div>

                    <fieldset
                      className="flex flex-col gap-2"
                      disabled={!adapters.length}
                      aria-describedby={!validDiff ? 'diff-error' : undefined}
                    >
                      <legend className="panel-heading">Compare with</legend>
                      <div className="flex flex-wrap items-center gap-4 mt-1.5">
                        {adapters.map((a) => {
                          const isChecked = settings.roles.diff.includes(a.name)
                          return (
                            <label key={a.name} className="flex items-center gap-2 cursor-pointer">
                              <Checkbox
                                checked={isChecked}
                                onCheckedChange={(checked) => {
                                  const next = checked
                                    ? [...settings.roles.diff, a.name]
                                    : settings.roles.diff.filter((d) => d !== a.name)
                                  set('roles', { ...settings.roles, diff: next })
                                }}
                              />
                              <span>{a.name}</span>
                            </label>
                          )
                        })}
                      </div>
                      {!validDiff && (
                        <p id="diff-error" className="settings-field-error">
                          Choose at least one available decoder to compare.
                        </p>
                      )}
                    </fieldset>
                  </div>
                  {indexerChanged && (
                    <p>
                      {eligibleFile
                        ? 'Save all changes to confirm the default indexer and review the selected file.'
                        : 'No eligible file is selected. Saving will change the default indexer only.'}
                    </p>
                  )}
                </div>
              </div>
            </TabsPanel>

            {/* Display */}
            <TabsPanel value="display" className="settings-panel min-w-0">
              <div className="flex flex-col gap-4">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="section-heading">Appearance</h3>
                    <Button
                      data-labeled
                      variant="outline"
                      disabled={busy}
                      onClick={() => {
                        setThemeDraft('dark')
                        setDensityDraft('standard')
                      }}
                    >
                      <RotateCcw aria-hidden="true" />
                      Restore defaults
                    </Button>
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-1.5">
                      <span className="panel-heading" id="display-theme">
                        Theme
                      </span>
                      <Tabs
                        value={themeDraft ?? preference}
                        onValueChange={(value) => setThemeDraft(value as ThemePreference)}
                      >
                        <TabsList aria-labelledby="display-theme">
                          <TabsTab value="dark" disabled={busy}>
                            Dark
                          </TabsTab>
                          <TabsTab value="midnight" disabled={busy}>
                            Midnight
                          </TabsTab>
                          <TabsTab value="light" disabled={busy}>
                            Light
                          </TabsTab>
                          <TabsTab value="auto" disabled={busy}>
                            System
                          </TabsTab>
                        </TabsList>
                      </Tabs>
                    </div>
                    <div className="space-y-1.5">
                      <span className="panel-heading" id="display-density">
                        Density
                      </span>
                      <RadioGroupPrimitive
                        aria-labelledby="display-density"
                        className={segmentedControlRootClassName}
                        value={density}
                        disabled={busy}
                        onValueChange={(value) => setDensityDraft(value as DensityPreference)}
                      >
                        <RadioPrimitive.Root
                          value="standard"
                          className={segmentedControlItemVariants({ state: 'checked' })}
                        >
                          Standard
                        </RadioPrimitive.Root>
                        <RadioPrimitive.Root
                          value="compact"
                          className={segmentedControlItemVariants({ state: 'checked' })}
                        >
                          Compact
                        </RadioPrimitive.Root>
                      </RadioGroupPrimitive>
                    </div>
                  </div>
                  <DensityPreview density={density} />
                  <p>Compact puts the file and filters on one line when space allows.</p>
                </div>

                <div className="space-y-3">
                  <h3 className="section-heading">Pagination and time</h3>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <SettingsNumberField
                      id="field-page-size"
                      label="Page size"
                      value={pageSize}
                      onChange={setPageSize}
                      error={numericErrors.pageSize}
                    />
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-timezone">Timezone</Label>
                      <Select
                        items={TIMEZONES}
                        value={settings.timezone}
                        onValueChange={(v) => v && set('timezone', v as Settings['timezone'])}
                      >
                        <SelectTrigger id="field-timezone" aria-label="Timezone">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          {Object.entries(TIMEZONES).map(([value, label]) => (
                            <SelectItem key={value} value={value}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  </div>
                </div>
              </div>
            </TabsPanel>

            {/* Anomalies */}
            <TabsPanel value="anomalies" className="settings-panel min-w-0">
              <div className="space-y-3">
                <h3 className="section-heading mb-2">Anomaly thresholds</h3>
                <p>Use zero to restore a default threshold.</p>
                <div className="grid grid-cols-2 gap-3">
                  {(
                    [
                      ['txn_bytes', txnBytes, setTxnBytes, txnBytesHint],
                      ['txn_rows', txnRows, setTxnRows],
                      ['txn_seconds', txnSeconds, setTxnSeconds],
                      ['event_rows', eventRows, setEventRows],
                    ] as const
                  ).map(([field, value, onChange, hint]) => {
                    const id = `field-${field}`
                    const label = THRESHOLD_LABELS[field]
                    const invalid = !validInteger(value)
                    return (
                      <div key={id} className="flex flex-col gap-1.5">
                        <div className="flex items-center gap-2">
                          <Label htmlFor={id}>{label}</Label>
                          {hint && <span id={`${id}-hint`}>{hint}</span>}
                        </div>
                        <NumberField value={value} onValueChange={onChange} min={0} step={1} allowOutOfRange>
                          <NumberFieldGroup>
                            <NumberFieldDecrement aria-label={`Decrease ${label}`} />
                            <NumberFieldInput
                              id={id}
                              aria-label={label}
                              aria-invalid={invalid}
                              aria-describedby={invalid ? `${id}-error` : hint ? `${id}-hint` : undefined}
                            />
                            <NumberFieldIncrement aria-label={`Increase ${label}`} />
                          </NumberFieldGroup>
                        </NumberField>
                        {invalid && (
                          <p id={`${id}-error`} className="settings-field-error">
                            Enter a nonnegative whole number.
                          </p>
                        )}
                      </div>
                    )
                  })}
                </div>
                <p className="settings-form-note">Saving runs anomaly detection again on every indexed file.</p>
              </div>
            </TabsPanel>

            {/* Remote streaming */}
            <TabsPanel value="streaming" className="settings-panel min-w-0">
              <div className="space-y-3">
                <div className="settings-stream-header">
                  <div>
                    <h3 className="section-heading mb-2">Remote streaming</h3>
                    <p>Read a MySQL or MariaDB binlog from a replication source.</p>
                  </div>
                  <Switch
                    checked={settings.stream.enabled}
                    onCheckedChange={(checked) => set('stream', { ...settings.stream, enabled: checked })}
                    aria-label="Enable remote streaming"
                  />
                </div>
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-host">Host</Label>
                      <Input
                        id="stream-host"
                        aria-label="Host"
                        aria-invalid={!validHost}
                        aria-describedby={!validHost ? 'stream-host-error' : undefined}
                        autoComplete="off"
                        value={settings.stream.host}
                        onChange={(e) => set('stream', { ...settings.stream, host: e.target.value })}
                      />
                      {!validHost && (
                        <p id="stream-host-error" className="settings-field-error">
                          Enter a host to enable streaming.
                        </p>
                      )}
                    </div>
                    <SettingsNumberField
                      id="field-port"
                      label="Port"
                      value={port}
                      onChange={setPort}
                      max={maxPort}
                      format={{ useGrouping: false }}
                      error={numericErrors.port}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-user">User</Label>
                      <Input
                        id="stream-user"
                        aria-label="User"
                        aria-invalid={!validUser}
                        aria-describedby={!validUser ? 'stream-user-error' : undefined}
                        autoComplete="username"
                        value={settings.stream.user}
                        onChange={(e) => set('stream', { ...settings.stream, user: e.target.value })}
                      />
                      {!validUser && (
                        <p id="stream-user-error" className="settings-field-error">
                          Enter a user to enable streaming.
                        </p>
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-password">Password</Label>
                      <Input
                        id="stream-password"
                        aria-label="Password"
                        type="password"
                        autoComplete="current-password"
                        placeholder={settings.stream_password_set ? 'Stored. Type to replace.' : ''}
                        value={settings.stream.password}
                        onChange={(e) => set('stream', { ...settings.stream, password: e.target.value })}
                      />
                      {!settings.stream_password_set && <span>No password stored.</span>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-flavor">Flavor</Label>
                      <Select
                        items={STREAM_FLAVORS}
                        value={settings.stream.flavor}
                        onValueChange={(v) =>
                          v && set('stream', { ...settings.stream, flavor: v as 'mysql' | 'mariadb' })
                        }
                      >
                        <SelectTrigger id="stream-flavor" aria-label="Flavor">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="mysql">MySQL</SelectItem>
                          <SelectItem value="mariadb">MariaDB</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                    <SettingsNumberField
                      id="field-server-id"
                      label="Server ID"
                      value={serverId}
                      onChange={setServerId}
                      max={maxServerId}
                      format={{ useGrouping: false }}
                      error={numericErrors.serverId}
                    />
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <SettingsNumberField
                      id="field-max-spool"
                      label="Maximum spool (GiB)"
                      value={maxSpoolGib}
                      onChange={setSpoolGibDraft}
                      min={0}
                      step={0.01}
                      error={numericErrors.spool}
                    />
                    <div aria-hidden="true" />
                  </div>

                  {savedSettings.current?.stream.enabled && settings.stream.enabled && (
                    <>
                      <div className="settings-stream-restart">
                        <p>Restarting discards the local spool.</p>
                        <Button
                          data-labeled
                          variant="outline"
                          disabled={busy || !!streamChanged}
                          onClick={() => confirm({ kind: 'restart' })}
                        >
                          <RotateCcw aria-hidden="true" />
                          Restart from current position
                        </Button>
                      </div>
                      {streamChanged && <p>Save streaming changes before restarting.</p>}
                      {restartError && (
                        <Alert variant="error">
                          <AlertDescription>{restartError}</AlertDescription>
                        </Alert>
                      )}
                    </>
                  )}
                </div>
              </div>
            </TabsPanel>

            {/* Watch */}
            <TabsPanel value="watch" className="settings-panel min-w-0">
              <div className="space-y-3">
                <h3 className="section-heading mb-2">Watch</h3>
                <p className="mb-3">Local directory scanned for binlog files.</p>
                <p className="mb-3">
                  watching: <code>{settings.watch_dir}</code>
                </p>
                {rescanError && (
                  <Alert variant="error">
                    <AlertDescription>{rescanError}</AlertDescription>
                  </Alert>
                )}
                <Button
                  data-labeled
                  variant="outline"
                  ref={retryRescan}
                  disabled={busy}
                  aria-busy={pending === 'rescan'}
                  onClick={rescan}
                >
                  <span data-width-label="Scheduling rescan...">
                    <span>
                      {pending === 'rescan' ? 'Scheduling rescan...' : rescanError ? 'Retry rescan' : 'Rescan now'}
                    </span>
                  </span>
                </Button>
                {props.files && (
                  <section className="settings-watch-files">
                    <h4 className="section-heading">Local files</h4>
                    {props.files.some((file) => !file.remote) ? (
                      <ul>
                        {props.files
                          .filter((file) => !file.remote)
                          .map((file) => (
                            <li key={file.id}>
                              <span className="data-text">{fileName(file)}</span>
                              <span>{file.state}</span>
                            </li>
                          ))}
                      </ul>
                    ) : (
                      <p>No local files indexed.</p>
                    )}
                  </section>
                )}
              </div>
            </TabsPanel>

            {/* Backup & transfer */}
            <TabsPanel value="advanced" className="settings-panel min-w-0">
              <div className="flex flex-col gap-4">
                <div className="space-y-3">
                  <h3 className="section-heading">Backup & transfer</h3>
                  <p>Export your settings or review a backup before applying its changes.</p>
                  <div className="settings-transfer-row">
                    <div>
                      <h4 className="panel-heading">Export settings</h4>
                      <p>Download binsight-settings.json without the password.</p>
                    </div>
                    <Button
                      data-labeled
                      variant="outline"
                      render={
                        <a
                          href={`data:application/json,${encodeURIComponent(JSON.stringify(redactSettings(payload ?? settings), null, 2))}`}
                          download="binsight-settings.json"
                        />
                      }
                    >
                      <Download aria-hidden="true" />
                      Export JSON
                    </Button>
                  </div>
                  <div className="settings-transfer-row">
                    <div>
                      <h4 className="panel-heading">Import settings</h4>
                      <p>Choose a JSON backup. Existing edits take precedence over imported values.</p>
                    </div>
                    <Button data-labeled variant="outline" onClick={() => importInputRef.current?.click()}>
                      <Upload aria-hidden="true" />
                      Import JSON
                    </Button>
                    <input
                      ref={importInputRef}
                      id="import-json"
                      type="file"
                      accept="application/json"
                      className="hidden"
                      onChange={handleImport}
                    />
                  </div>
                  {importError && (
                    <Alert variant="error" role="alert" aria-live="assertive" className="mt-3">
                      <AlertDescription>{importError}</AlertDescription>
                    </Alert>
                  )}
                  {importStaged && (
                    <section className="space-y-2">
                      <h4 className="section-heading" id="review-imported-settings">
                        Review imported settings
                      </h4>
                      <p role="status">
                        {importChanges.length
                          ? 'Imported as a draft. Select Save all changes to apply it.'
                          : 'Imported as a draft. No backup values differ from your saved settings.'}
                      </p>
                      {importChanges.length > 0 && (
                        <Table aria-labelledby="review-imported-settings" className="settings-import-review">
                          <TableHeader>
                            <TableRow>
                              <TableHead>Setting</TableHead>
                              <TableHead>Saved</TableHead>
                              <TableHead>Draft</TableHead>
                              <TableHead>Change</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {importChanges.map(({ label, before, after, kind }) => (
                              <TableRow key={`${label}:${before}:${after}`}>
                                <TableCell>{label}</TableCell>
                                <TableCell>{before}</TableCell>
                                <TableCell>{after}</TableCell>
                                <TableCell data-change={kind === 'Changed' ? 'modified' : kind.toLowerCase()}>
                                  {kind}
                                </TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      )}
                    </section>
                  )}
                </div>
              </div>
            </TabsPanel>
            <TabsPanel value="keyboard" className="settings-panel min-w-0">
              <ShortcutEditor
                bindings={shortcuts}
                focusedCommand={props.initialCommand}
                recording={recording}
                onRecordingChange={setRecording}
                onChange={setShortcutDraft}
              />
            </TabsPanel>
          </Tabs>
        </DialogPanel>

        <DialogFooter className="settings-save-footer">
          {scheduleError && (
            <Alert variant="error">
              <AlertDescription>
                <strong>Settings saved. Re-index could not start.</strong>
                <span>
                  {fileName(scheduleError.file)}: {scheduleError.message}
                </span>
              </AlertDescription>
              <AlertAction>
                <ActionButton
                  action="retry"
                  variant="outline"
                  aria-label="Retry re-index"
                  disabled={busy}
                  onClick={async () => {
                    setPending('reindex')
                    try {
                      await scheduleReindex(scheduleError.file)
                    } finally {
                      setPending(null)
                    }
                  }}
                >
                  Retry
                </ActionButton>
              </AlertAction>
            </Alert>
          )}
          <div className="settings-save-bar">
            {saveError && (
              <p className="settings-field-error" role="alert">
                {saveError}
              </p>
            )}
            {hiddenIssue ? (
              <Button
                data-labeled
                variant="link"
                disabled={busy}
                onClick={() => {
                  validationFocus.current = hiddenIssue.id
                  setRecording(null)
                  setActive(hiddenIssue.section)
                }}
              >
                Fix {hiddenIssue.label} in {SECTIONS.find(({ id }) => id === hiddenIssue.section)?.label}
              </Button>
            ) : (
              !saveError && (localDirty || serverDirty) && <p>Unsaved changes</p>
            )}
            <ActionFooter>
              <ActionButton action="cancel" variant="outline" onClick={close} disabled={busy}>
                Cancel
              </ActionButton>
              <ActionButton
                ref={retrySave}
                aria-busy={pending === 'save'}
                action={saveError ? 'retry' : 'save'}
                onClick={requestSave}
                disabled={busy || !canSave || (!serverDirty && !localDirty)}
              >
                {pending === 'save' ? 'Saving...' : saveError ? 'Retry save' : 'Save all changes'}
              </ActionButton>
            </ActionFooter>
          </div>
        </DialogFooter>
        <Dialog
          open={confirmation !== null}
          onOpenChange={(open) => {
            if (!open) setConfirmation(null)
          }}
        >
          <DialogPopup
            className="settings-confirmation"
            showCloseButton={false}
            aria-hidden={confirmation === null}
            initialFocus={safeAction}
            finalFocus={() => confirmationInvoker.current ?? true}
          >
            <DialogHeader>
              <DialogTitle className="section-heading">{confirmationTitle}</DialogTitle>
              <DialogDescription>
                {dialogAction?.kind === 'discard' ? (
                  'Discard your changes to Settings and keep the last saved preferences.'
                ) : dialogAction?.kind === 'restart' ? (
                  'Start from the current server position and delete the existing stream spool.'
                ) : (
                  <>
                    Save all edits and set <strong>{settings.roles.indexer}</strong> as the default indexer.{' '}
                    {dialogAction?.file ? (
                      <>
                        Re-index <strong>{fileName(dialogAction.file)}</strong>. The binlog stays intact.
                      </>
                    ) : (
                      'No eligible file is selected. No file will be re-indexed.'
                    )}
                    {streamChanged &&
                      (settings.stream.enabled
                        ? ' These streaming changes will also restart the connection.'
                        : ' Saving will also apply changes to remote streaming.')}
                  </>
                )}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <ActionFooter>
                <ActionButton
                  ref={safeAction}
                  action={dialogAction?.kind === 'discard' ? 'keep-editing' : 'cancel'}
                  variant="outline"
                  onClick={() => setConfirmation(null)}
                >
                  {dialogAction?.kind === 'discard' ? 'Keep editing' : 'Cancel'}
                </ActionButton>
                {dialogAction?.kind === 'discard' ? (
                  <ActionButton action="discard" variant="destructive" onClick={executeConfirmation}>
                    Discard changes
                  </ActionButton>
                ) : dialogAction?.kind === 'restart' ? (
                  <ActionButton action="restart" variant="destructive" onClick={executeConfirmation}>
                    Restart
                  </ActionButton>
                ) : (
                  <ActionButton action={dialogAction?.file ? 'reindex' : 'save'} onClick={executeConfirmation}>
                    {dialogAction?.file ? 'Re-index' : 'Save all changes'}
                  </ActionButton>
                )}
              </ActionFooter>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      </DialogPopup>
    </Dialog>
  )
}
