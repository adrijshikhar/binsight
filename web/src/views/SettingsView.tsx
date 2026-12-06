import { useEffect, useRef, useState } from 'react'
import { api } from '../lib/api'
import type { AdapterInfo, Settings } from '../lib/types'
import { useColorScheme, type ThemePreference } from '../lib/colorScheme'
import { useSettingsSource } from '../lib/displayPreferences'
import { Dialog, DialogPopup, DialogTitle, DialogHeader, DialogPanel, DialogFooter } from '@/components/ui/dialog'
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
import { Input } from '@/components/ui/input'
import { Checkbox } from '@/components/ui/checkbox'
import { RadioGroup, Radio } from '@/components/ui/radio-group'
import { Switch } from '@/components/ui/switch'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Alert, AlertAction, AlertDescription } from '@/components/ui/alert'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { toastManager } from '@/components/ui/toast'

const GIB = 1073741824

function isSettings(value: unknown): value is Settings {
  if (!value || typeof value !== 'object') return false
  const s = value as Record<string, unknown>
  if (!s.roles || typeof s.roles !== 'object' || !s.anomaly || typeof s.anomaly !== 'object' ||
      !s.stream || typeof s.stream !== 'object') return false
  const roles = s.roles as Record<string, unknown>
  const anomaly = s.anomaly as Record<string, unknown>
  const stream = s.stream as Record<string, unknown>
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n)
  return finite(s.port) && finite(s.page_size) &&
    typeof s.data_dir === 'string' && typeof s.watch_dir === 'string' && typeof s.mysqlbinlog_path === 'string' &&
    (s.timezone === 'utc' || s.timezone === 'local') &&
    typeof roles.indexer === 'string' && typeof roles.detail === 'string' &&
    Array.isArray(roles.diff) && roles.diff.every((item) => typeof item === 'string') &&
    [anomaly.txn_bytes, anomaly.txn_rows, anomaly.txn_seconds, anomaly.event_rows,
      stream.port, stream.server_id, stream.max_spool_bytes].every(finite) &&
    typeof stream.enabled === 'boolean' && typeof stream.host === 'string' &&
    typeof stream.user === 'string' && typeof stream.password === 'string' &&
    (stream.flavor === 'mysql' || stream.flavor === 'mariadb') &&
    (s.stream_password_set === undefined || typeof s.stream_password_set === 'boolean')
}

/** What each adapter capability means - surfaced as a tooltip on the badge so
 *  the opaque UPPERCASE labels (FULLSCAN, SEEKDECODE, etc.) are self-explaining. */
const CAP_DESC: Record<string, string> = {
  FullScan: 'Can index an entire binlog file in one decode pass - eligible to be the indexer.',
  SeekDecode: 'Can decode a single event at a byte offset - powers the detail drawer / jump-to-position.',
  ResumeDecode: 'Can resume decoding from the last committed offset - used for the incremental live tail.',
  RemoteStream: 'Can connect to a MySQL/MariaDB server as a replica and stream its binlogs.',
  RowImages: 'Surfaces before/after row images - needed for the Rows and Diff views.',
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
  { id: 'decoding', label: 'Adapters & roles' },
  { id: 'display', label: 'Display' },
  { id: 'anomalies', label: 'Anomalies' },
  { id: 'streaming', label: 'Remote streaming' },
  { id: 'watch', label: 'Watch' },
  { id: 'advanced', label: 'Backup & transfer' },
] as const

type SectionId = (typeof SECTIONS)[number]['id']

export interface SettingsViewProps {
  opened?: boolean
  onClose: () => void
  initialSection?: SectionId
  onOpenArchitecture?: () => void
}

export default function SettingsView(props: SettingsViewProps) {
  const { preference, setPreference } = useColorScheme()
  const source = useSettingsSource()
  const [settings, setSettings] = useState<Settings | null>(null)
  const [adapters, setAdapters] = useState<AdapterInfo[]>([])
  const [loadError, setLoadError] = useState<string>('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [importError, setImportError] = useState<string>('')
  const [saving, setSaving] = useState(false)
  const [restarting, setRestarting] = useState(false)
  const [rescanning, setRescanning] = useState(false)
  const [confirmation, setConfirmation] = useState<'close' | 'architecture' | 'restart' | null>(null)
  const confirmationOrigin = useRef<HTMLElement | null>(null)
  const lastFocused = useRef<HTMLElement | null>(null)
  const [adapterError, setAdapterError] = useState('')
  const [adapterAttempt, setAdapterAttempt] = useState(0)
  const originalRef = useRef<Settings | null>(null)
  const [active, setActive] = useState<SectionId>(props.initialSection ?? 'decoding')
  const importInputRef = useRef<HTMLInputElement | null>(null)
  const adaptersRequested = useRef(false)
  const session = useRef(0)
  const wasOpen = useRef(false)
  const loadedSession = useRef(-1)
  const importRequest = useRef(0)
  const savingRef = useRef(false)
  const saveSessionRef = useRef(-1)
  const restartingRef = useRef(false)
  const rescanningRef = useRef(false)
  const isOpen = props.opened !== false
  if (wasOpen.current !== isOpen) {
    wasOpen.current = isOpen
    session.current++
    importRequest.current++
  }
  useEffect(() => {
    if (!isOpen) setConfirmation(null)
  }, [isOpen])

  // Number fields as numbers or null when clearing input
  const [pageSize, setPageSize] = useState<number | null>(500)
  const [port, setPort] = useState<number | null>(3306)
  const [serverId, setServerId] = useState<number | null>(1)
  const [maxSpoolGb, setMaxSpoolGb] = useState<number | null>(0)
  const [spoolEdited, setSpoolEdited] = useState(false)
  const [txnBytes, setTxnBytes] = useState<number | null>(0)
  const [txnRows, setTxnRows] = useState<number | null>(0)
  const [txnSeconds, setTxnSeconds] = useState<number | null>(0)
  const [eventRows, setEventRows] = useState<number | null>(0)

  useEffect(() => {
    if (props.opened === false) return
    if (saving && saveSessionRef.current !== session.current) return
    if (loadedSession.current === session.current) return
    let live = true
    setLoadError('')
    const load = source ? (source.settings ? Promise.resolve(source.settings) : null) : api.settings()
    load
      ?.then((s) => {
        if (!live) return
        loadedSession.current = session.current
        originalRef.current = s
        setSettings(s)
        setPageSize(s.page_size)
        setPort(s.stream.port)
        setServerId(s.stream.server_id)
        setMaxSpoolGb(s.stream.max_spool_bytes / 1_000_000_000)
        setSpoolEdited(false)
        setTxnBytes(s.anomaly.txn_bytes)
        setTxnRows(s.anomaly.txn_rows)
        setTxnSeconds(s.anomaly.txn_seconds)
        setEventRows(s.anomaly.event_rows)
      })
      .catch((e: unknown) => {
        if (live) setLoadError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      live = false
    }
  }, [loadAttempt, props.opened, source?.settings, saving])

  useEffect(() => {
    if (props.opened === false || active !== 'decoding' || adaptersRequested.current) return
    adaptersRequested.current = true
    setAdapterError('')
    api.adapters().then(setAdapters).catch(() => {
      setAdapterError('Could not load adapters.')
    })
  }, [props.opened, active, adapterAttempt])

  const requestCloseRef = useRef(props.onClose)
  requestCloseRef.current = props.onClose
  const renderLoaded = (settings: Settings) => {
  const indexerOptions = adapters.filter((a) => a.capabilities.FullScan).map((a) => ({ value: a.name, label: a.name }))
  const timezoneOptions = [{ value: 'utc', label: 'UTC' }, { value: 'local', label: 'Local' }]
  const detailOptions = adapters
    .filter((a) => a.capabilities.FullScan || a.capabilities.SeekDecode)
    .map((a) => ({ value: a.name, label: a.name }))

  const isNumericValid = (n: number | null, min = 0) => n !== null && Number.isFinite(n) && n >= min

  const canSave =
    isNumericValid(pageSize, 1) &&
    isNumericValid(port, 1) &&
    isNumericValid(serverId, 1) &&
    isNumericValid(maxSpoolGb, 0) &&
    isNumericValid(txnBytes, 0) &&
    isNumericValid(txnRows, 0) &&
    isNumericValid(txnSeconds, 0) &&
    isNumericValid(eventRows, 0) &&
    (!settings.stream.enabled || (!!settings.stream.host.trim() && !!settings.stream.user.trim()))

  /** Build payload with all numeric state coerced (fallback to safe defaults). */
  const buildPayload = (): Settings | null => {
    if (!settings || !canSave) return null
    return {
      ...settings,
      page_size: pageSize!,
      anomaly: {
        txn_bytes: txnBytes!,
        txn_rows: txnRows!,
        txn_seconds: txnSeconds!,
        event_rows: eventRows!,
      },
      stream: {
        ...settings.stream,
        port: port!,
        server_id: serverId!,
        max_spool_bytes: spoolEdited ? Math.round(maxSpoolGb! * 1_000_000_000) : settings.stream.max_spool_bytes,
      },
    }
  }

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setSettings({ ...settings, [k]: v })

  const save = () => {
    if (!canSave || savingRef.current) return
    const payload = buildPayload()
    if (!payload) return
    const saveSession = session.current
    saveSessionRef.current = saveSession
    savingRef.current = true
    setSaving(true)
    api
      .saveSettings(payload)
      .then((saved) => {
        source?.setSettings(saved)
        toastManager.add({
          type: 'info',
          title: 'Settings saved',
          description: 'Settings saved successfully',
        })
        if (session.current === saveSession && wasOpen.current) {
          setSettings(saved)
          props.onClose()
        }
      })
      .catch((e: unknown) => {
        toastManager.add({
          type: 'error',
          title: 'Save failed',
          description: e instanceof Error ? e.message : String(e),
        })
      })
      .finally(() => { savingRef.current = false; setSaving(false) })
  }

  const handleImport = (e: React.ChangeEvent<HTMLInputElement>) => {
    setImportError('')
    const file = e.target.files?.[0]
    if (!file) return
    const request = ++importRequest.current
    file
      .text()
      .then((txt) => {
        if (request !== importRequest.current) return
        let parsed: unknown
        try {
          parsed = JSON.parse(txt)
        } catch {
          setImportError('invalid settings JSON')
          return
        }
        if (!isSettings(parsed)) {
          setImportError('malformed settings: invalid or missing fields')
          return
        }
        const s = parsed
        setSettings(s)
        setPageSize(s.page_size)
        setPort(s.stream.port)
        setServerId(s.stream.server_id)
        setMaxSpoolGb(s.stream.max_spool_bytes / 1_000_000_000)
        setSpoolEdited(false)
        setTxnBytes(s.anomaly.txn_bytes)
        setTxnRows(s.anomaly.txn_rows)
        setTxnSeconds(s.anomaly.txn_seconds)
        setEventRows(s.anomaly.event_rows)
        toastManager.add({
          type: 'info',
          title: 'Settings imported',
          description: 'Imported - review and Save to apply',
        })
      })
      .catch((err: unknown) => {
        if (request !== importRequest.current) return
        setImportError(err instanceof Error ? err.message : 'failed to read file')
      })
  }

  const original = originalRef.current
  const dirty = !!original && (
    JSON.stringify(settings) !== JSON.stringify(original) ||
    pageSize !== original.page_size || port !== original.stream.port || serverId !== original.stream.server_id ||
    maxSpoolGb !== original.stream.max_spool_bytes / 1_000_000_000 ||
    txnBytes !== original.anomaly.txn_bytes || txnRows !== original.anomaly.txn_rows ||
    txnSeconds !== original.anomaly.txn_seconds || eventRows !== original.anomaly.event_rows
  )
  const cancelConfirmation = () => {
    const origin = confirmationOrigin.current
    if (origin?.isConnected) origin.focus()
    else document.querySelector<HTMLButtonElement>('[aria-label="Close settings"]')?.focus()
    setConfirmation(null)
  }
  const askConfirmation = (action: 'close' | 'architecture' | 'restart') => {
    confirmationOrigin.current = lastFocused.current
    setConfirmation(action)
  }
  const requestClose = () => {
    if (confirmation) cancelConfirmation()
    else if (dirty) askConfirmation('close')
    else props.onClose()
  }
  const restart = () => {
    if (restartingRef.current) return
    restartingRef.current = true
    setRestarting(true)
    api.restartStreamFromCurrent()
      .then(() => toastManager.add({ type: 'info', title: 'Restart scheduled', description: 'Streaming restart scheduled' }))
      .catch((e: unknown) => toastManager.add({ type: 'error', title: 'Restart failed', description: e instanceof Error ? e.message : String(e) }))
      .finally(() => { restartingRef.current = false; setRestarting(false) })
  }
  const confirmAction = () => {
    const action = confirmation
    setConfirmation(null)
    if (action === 'close') props.onClose()
    else if (action === 'architecture') props.onOpenArchitecture?.()
    else if (action === 'restart') { restart(); requestAnimationFrame(() => confirmationOrigin.current?.focus()) }
  }

  requestCloseRef.current = requestClose
  const txnBytesHint = humanizeBytes(txnBytes)

  return (
    <>
        <DialogPanel className="min-h-0 flex-1">
          <Tabs
            value={active}
            orientation="vertical"
            className="min-h-0 items-start sm:flex-row"
            onValueChange={(v) => setActive((v as SectionId) ?? 'decoding')}
          >
            <TabsList className="settings-nav w-full h-fit shrink-0 rounded-none bg-transparent p-0 sm:w-48 sm:flex-col sm:items-stretch">
                {SECTIONS.map((s) => (
                  <TabsTab key={s.id} value={s.id} className="rounded-md">
                    {s.label}
                  </TabsTab>
                ))}
            </TabsList>

            {/* Adapters & roles */}
            <TabsPanel value="decoding" className="settings-panel min-w-0">
              <div className="flex flex-col gap-4">
                <div className="space-y-3">
                  <h3 className="panel-heading mb-2">Adapters</h3>
                  <p className="mb-3">
                    Decoders available to the viewer and what each can do. Hover a capability for a one-line definition,
                    or{' '}
                    <Button variant="link" onClick={() => {
                      if (dirty) askConfirmation('architecture')
                      else props.onOpenArchitecture?.()
                    }}>
                      explore Architecture
                    </Button>.
                  </p>
                  {adapterError && <Alert variant="error" role="alert"><AlertDescription>{adapterError}</AlertDescription><AlertAction><Button variant="outline" onClick={() => { adaptersRequested.current = false; setAdapterAttempt((n) => n + 1) }}>Retry adapters</Button></AlertAction></Alert>}
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="text-left whitespace-nowrap">Name</TableHead>
                        <TableHead className="text-left">Capabilities</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {adapters.map((a) => (
                        <TableRow key={a.name}>
                          <TableCell className="align-top whitespace-nowrap" translate="no">{a.name}</TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {Object.entries(a.capabilities)
                                .filter(([, v]) => v)
                                .map(([k]) => (
                                  <Tooltip key={k}>
                                    <TooltipTrigger
                                      render={
                                        <button type="button" className="inline-flex" aria-label={`${k}: ${CAP_DESC[k] ?? k}`}>
                                          <Badge variant="outline" size="sm" className="cursor-help" translate="no">
                                            {k}
                                          </Badge>
                                        </button>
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
                </div>

                <div className="space-y-3">
                  <h3 className="panel-heading mb-2">Roles</h3>
                  <p className="mb-3">Which adapter handles indexing, the detail drawer, and the diff oracle.</p>
                  <div className="flex flex-col gap-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                      <div className="flex flex-col gap-1.5 w-full">
                        <Label htmlFor="select-indexer">Indexer</Label>
                        <Select
                          items={indexerOptions}
                          value={settings.roles.indexer}
                          onValueChange={(v) => v && set('roles', { ...settings.roles, indexer: v })}
                        >
                          <SelectTrigger id="select-indexer" aria-label="indexer">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            {indexerOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                <span translate="no">{opt.label}</span>
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                      <div className="flex flex-col gap-1.5 w-full">
                        <Label htmlFor="select-detail">Detail</Label>
                        <Select
                          items={detailOptions}
                          value={settings.roles.detail}
                          onValueChange={(v) => v && set('roles', { ...settings.roles, detail: v })}
                        >
                          <SelectTrigger id="select-detail" aria-label="detail">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectPopup>
                            {detailOptions.map((opt) => (
                              <SelectItem key={opt.value} value={opt.value}>
                                <span translate="no">{opt.label}</span>
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                      </div>
                    </div>

                    <div className="flex flex-col gap-2">
                      <Label>Diff set</Label>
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
                              <span translate="no">{a.name}</span>
                            </label>
                          )
                        })}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </TabsPanel>

            {/* Display */}
            <TabsPanel value="display" className="settings-panel min-w-0">
              <div className="flex flex-col gap-4">
                <div className="space-y-3">
                  <h3 className="panel-heading mb-2">Theme & appearance</h3>
                  <p className="mb-3">Choose interface appearance or sync with system preferences.</p>
                  <RadioGroup
                    aria-label="Theme"
                    value={preference}
                    onValueChange={(val) => setPreference(val as ThemePreference)}
                    className="settings-theme"
                  >
                    {([['dark', 'Dark'], ['light', 'Light'], ['auto', 'System']] as const).map(([value, label]) => (
                      <label key={value}>
                        <Radio value={value} />
                        {label}
                      </label>
                    ))}
                  </RadioGroup>
                </div>

                <div className="space-y-3">
                  <h3 className="panel-heading mb-2">Display</h3>
                  <p className="mb-3">Pagination and timestamp display.</p>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-page-size">Page size</Label>
                      <NumberField
                        value={pageSize}
                        onValueChange={(v) => setPageSize(v)}
                        min={1}
                        step={1}
                        className="w-full"
                      >
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease page size" />
                          <NumberFieldInput id="field-page-size" aria-label="page size"  aria-invalid={!isNumericValid(pageSize, 1)} aria-describedby={!isNumericValid(pageSize, 1) ? "field-page-size-error" : undefined} />
                          <NumberFieldIncrement aria-label="Increase page size" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(pageSize, 1) && <span id="field-page-size-error">Enter a number at least 1.</span>}
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-timezone">Timezone</Label>
                      <Select
                        items={timezoneOptions}
                        value={settings.timezone}
                        onValueChange={(v) => v && set('timezone', v as Settings['timezone'])}
                      >
                        <SelectTrigger id="field-timezone" aria-label="timezone">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          {timezoneOptions.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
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
                <h3 className="panel-heading mb-2">Anomaly thresholds</h3>
                <p className="mb-3">
                  Limits that flag oversized/long transactions. Saving re-runs anomaly detection on all indexed files.
                </p>
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <div className="flex items-center gap-1.5">
                        <Label htmlFor="field-txn-bytes">Txn bytes</Label>
                        {txnBytesHint && <span id="txn-bytes-hint">{txnBytesHint}</span>}
                      </div>
                      <NumberField
                        value={txnBytes}
                        onValueChange={(v) => setTxnBytes(v)}
                        min={0}
                        step={1}
                        className="w-full"
                      >
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease txn bytes" />
                          <NumberFieldInput id="field-txn-bytes" aria-label="txn bytes"  aria-invalid={!isNumericValid(txnBytes, 0)} aria-describedby={!isNumericValid(txnBytes, 0) ? "field-txn-bytes-error" : txnBytesHint ? "txn-bytes-hint" : undefined} />
                          <NumberFieldIncrement aria-label="Increase txn bytes" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(txnBytes, 0) && <span id="field-txn-bytes-error">Enter a number at least 0.</span>}
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-txn-rows">Txn rows</Label>
                      <NumberField
                        value={txnRows}
                        onValueChange={(v) => setTxnRows(v)}
                        min={0}
                        step={1}
                        className="w-full"
                      >
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease txn rows" />
                          <NumberFieldInput id="field-txn-rows" aria-label="txn rows"  aria-invalid={!isNumericValid(txnRows, 0)} aria-describedby={!isNumericValid(txnRows, 0) ? "field-txn-rows-error" : undefined} />
                          <NumberFieldIncrement aria-label="Increase txn rows" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(txnRows, 0) && <span id="field-txn-rows-error">Enter a number at least 0.</span>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-txn-seconds">Txn seconds</Label>
                      <NumberField
                        value={txnSeconds}
                        onValueChange={(v) => setTxnSeconds(v)}
                        min={0}
                        step={1}
                        className="w-full"
                      >
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease txn seconds" />
                          <NumberFieldInput id="field-txn-seconds" aria-label="txn seconds"  aria-invalid={!isNumericValid(txnSeconds, 0)} aria-describedby={!isNumericValid(txnSeconds, 0) ? "field-txn-seconds-error" : undefined} />
                          <NumberFieldIncrement aria-label="Increase txn seconds" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(txnSeconds, 0) && <span id="field-txn-seconds-error">Enter a number at least 0.</span>}
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-event-rows">Event rows</Label>
                      <NumberField
                        value={eventRows}
                        onValueChange={(v) => setEventRows(v)}
                        min={0}
                        step={1}
                        className="w-full"
                      >
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease event rows" />
                          <NumberFieldInput id="field-event-rows" aria-label="event rows"  aria-invalid={!isNumericValid(eventRows, 0)} aria-describedby={!isNumericValid(eventRows, 0) ? "field-event-rows-error" : undefined} />
                          <NumberFieldIncrement aria-label="Increase event rows" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(eventRows, 0) && <span id="field-event-rows-error">Enter a number at least 0.</span>}
                    </div>
                  </div>
                </div>
              </div>
            </TabsPanel>

            {/* Remote streaming */}
            <TabsPanel value="streaming" className="settings-panel min-w-0">
              <div className="space-y-3">
                <h3 className="panel-heading mb-2">Remote streaming</h3>
                <p className="mb-3">Stream events directly from a MySQL/MariaDB server via the binlog protocol.</p>
                <div className="flex flex-col gap-3">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <Switch
                      checked={settings.stream.enabled}
                      onCheckedChange={(checked) => set('stream', { ...settings.stream, enabled: checked })}
                      aria-label="enabled"
                    />
                    <span>Enabled</span>
                  </label>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-host">Host</Label>
                      <Input
                        id="stream-host"
                        aria-invalid={settings.stream.enabled && !settings.stream.host.trim()}
                        aria-describedby={settings.stream.enabled && !settings.stream.host.trim() ? "stream-host-error" : undefined}
                        aria-label="host"
                        autoComplete="off"
                        value={settings.stream.host}
                        onChange={(e) => set('stream', { ...settings.stream, host: e.target.value })}
                      />
                      {settings.stream.enabled && !settings.stream.host.trim() && <span id="stream-host-error">Enter a host when streaming is enabled.</span>}
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-port">Port</Label>
                      <NumberField value={port} onValueChange={(v) => setPort(v)} min={1} step={1} className="w-full">
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease port" />
                          <NumberFieldInput id="field-port" aria-label="port"  aria-invalid={!isNumericValid(port, 1)} aria-describedby={!isNumericValid(port, 1) ? "field-port-error" : undefined} />
                          <NumberFieldIncrement aria-label="Increase port" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(port, 1) && <span id="field-port-error">Enter a number at least 1.</span>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-user">User</Label>
                      <Input
                        id="stream-user"
                        aria-invalid={settings.stream.enabled && !settings.stream.user.trim()}
                        aria-describedby={settings.stream.enabled && !settings.stream.user.trim() ? "stream-user-error" : undefined}
                        aria-label="user"
                        autoComplete="username"
                        value={settings.stream.user}
                        onChange={(e) => set('stream', { ...settings.stream, user: e.target.value })}
                      />
                      {settings.stream.enabled && !settings.stream.user.trim() && <span id="stream-user-error">Enter a user when streaming is enabled.</span>}
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-password">Password</Label>
                      <Input
                        id="stream-password"
                        aria-label="password"
                        type="password"
                        autoComplete="current-password"
                        aria-describedby="password-hint"
                        placeholder={settings.stream_password_set ? 'stored - type to replace' : ''}
                        value={settings.stream.password}
                        onChange={(e) => set('stream', { ...settings.stream, password: e.target.value })}
                      />
                      <span id="password-hint">{settings.stream_password_set ? "Leave blank to keep the stored password." : "Password not set."}</span>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="stream-flavor">Flavor</Label>
                      <Select
                        value={settings.stream.flavor}
                        onValueChange={(v) =>
                          v && set('stream', { ...settings.stream, flavor: v as 'mysql' | 'mariadb' })
                        }
                      >
                        <SelectTrigger id="stream-flavor" aria-label="flavor">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectPopup>
                          <SelectItem value="mysql">mysql</SelectItem>
                          <SelectItem value="mariadb">mariadb</SelectItem>
                        </SelectPopup>
                      </Select>
                    </div>
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-server-id">Server id</Label>
                      <NumberField
                        value={serverId}
                        onValueChange={(v) => setServerId(v)}
                        min={1}
                        step={1}
                        className="w-full"
                      >
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease server id" />
                          <NumberFieldInput id="field-server-id" aria-label="server id"  aria-invalid={!isNumericValid(serverId, 1)} aria-describedby={!isNumericValid(serverId, 1) ? "field-server-id-error" : undefined} />
                          <NumberFieldIncrement aria-label="Increase server id" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(serverId, 1) && <span id="field-server-id-error">Enter a number at least 1.</span>}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-start">
                    <div className="flex flex-col gap-1.5 w-full">
                      <Label htmlFor="field-max-spool">Max spool (GB)</Label>
                      <NumberField
                        value={maxSpoolGb}
                        onValueChange={(v) => { setMaxSpoolGb(v); setSpoolEdited(true) }}
                        min={0}
                        step={0.01}
                        className="w-full"
                      >
                        <NumberFieldGroup>
                          <NumberFieldDecrement aria-label="Decrease max spool" />
                          <NumberFieldInput id="field-max-spool" aria-label="max spool (GB)"  aria-invalid={!isNumericValid(maxSpoolGb, 0)} aria-describedby={!isNumericValid(maxSpoolGb, 0) ? "field-max-spool-error" : undefined} />
                          <NumberFieldIncrement aria-label="Increase max spool" />
                        </NumberFieldGroup>
                      </NumberField>
                      {!isNumericValid(maxSpoolGb, 0) && <span id="field-max-spool-error">Enter a number at least 0.</span>}
                    </div>
                    <div aria-hidden="true" />
                  </div>

                  {settings.stream.enabled && (
                    <Button
                      variant="outline"
                      disabled={restarting}
                      aria-busy={restarting}
                      onClick={() => askConfirmation('restart')}
                    >
                      Restart from current position
                    </Button>
                  )}
                </div>
              </div>
            </TabsPanel>

            {/* Watch */}
            <TabsPanel value="watch" className="settings-panel min-w-0">
              <div className="space-y-3">
                <h3 className="panel-heading mb-2">Watch</h3>
                <p className="mb-3">Local directory scanned for binlog files.</p>
                <p className="mb-3">
                  watching: <code>{settings.watch_dir}</code>
                </p>
                <Button
                  variant="outline"
                  disabled={rescanning}
                  aria-busy={rescanning}
                  onClick={() => {
                    if (rescanningRef.current) return
                    rescanningRef.current = true
                    setRescanning(true)
                    api
                      .rescan()
                      .then(() =>
                        toastManager.add({
                          type: 'info',
                          title: 'Rescan scheduled',
                          description: 'Directory rescan scheduled',
                        }),
                      )
                      .catch((e: unknown) =>
                        toastManager.add({
                          type: 'error',
                          title: 'Rescan failed',
                          description: e instanceof Error ? e.message : String(e),
                        }),
                      )
                      .finally(() => { rescanningRef.current = false; setRescanning(false) })
                  }}
                >
                  Rescan now
                </Button>
              </div>
            </TabsPanel>

            {/* Backup & transfer */}
            <TabsPanel value="advanced" className="settings-panel min-w-0">
              <div className="flex flex-col gap-4">
                <div className="space-y-3">
                  <h3 className="panel-heading mb-2">Backup & configuration transfer</h3>
                  <p className="mb-3.5">
                    Export your active settings as a JSON file or restore configuration from a previously saved JSON
                    file.
                  </p>
                  <div className="flex gap-2 items-center">
                    <Button
                      variant="outline"
                      render={
                        <a
                          href={`data:application/json,${encodeURIComponent(JSON.stringify(buildPayload() ?? settings, null, 2))}`}
                          download="binsight-settings.json"
                        />
                      }
                    >
                      Export JSON
                    </Button>
                    <Button variant="outline" onClick={() => importInputRef.current?.click()}>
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
                </div>
              </div>
            </TabsPanel>
          </Tabs>
        </DialogPanel>

        {/* Modal footer: Cancel / Save */}
        <DialogFooter>
          {confirmation ? (
            <Alert role="alert">
              <AlertDescription>{confirmation === 'restart' ? 'Restart streaming from the current server position? This will discard the spool.' : 'Discard unsaved settings changes?'}</AlertDescription>
              <AlertAction>
                <Button variant="outline" autoFocus onClick={cancelConfirmation}>Keep editing</Button>
                <Button onClick={confirmAction}>{confirmation === 'restart' ? 'Restart streaming' : 'Discard changes'}</Button>
              </AlertAction>
            </Alert>
          ) : <>
          <span className="sr-only" role="status">{saving ? 'Saving settings' : restarting ? 'Restarting streaming' : rescanning ? 'Scheduling rescan' : ''}</span>
          <Button variant="outline" onClick={requestClose}>
            Cancel
          </Button>
          {!canSave && <span role="status">Enter valid values in all numeric fields to save.</span>}
          <Button onClick={save} disabled={saving || !canSave} aria-busy={saving} aria-label="Save settings">
            Save
          </Button>
          </>}
        </DialogFooter>
    </>
  )
  }

  return (
    <Dialog open={props.opened ?? true} onOpenChange={(open) => { if (!open) requestCloseRef.current() }}>
      <DialogPopup className="max-w-4xl sm:h-[min(80vh,640px)]" closeProps={{ 'aria-label': 'Close settings' }} onFocusCapture={(event) => {
        if (!confirmation && event.target !== event.currentTarget) lastFocused.current = event.target as HTMLElement
      }} onKeyDownCapture={(event) => {
        if (event.key === 'Escape' && confirmation) { event.preventDefault(); event.stopPropagation(); requestCloseRef.current() }
      }}>
        <DialogHeader><DialogTitle>Settings</DialogTitle></DialogHeader>
        {settings && !(saving && saveSessionRef.current !== session.current) ? renderLoaded(settings) : (
          <DialogPanel className="min-h-0 flex-1">
            {(loadError || source?.error) ? (
              <Alert variant="error">
                <AlertDescription>{loadError || source?.error}</AlertDescription>
                <AlertAction><Button variant="outline" onClick={() => {
                  if (source) { setLoadError(''); source.retry() }
                  else setLoadAttempt((n) => n + 1)
                }}>Retry settings</Button></AlertAction>
              </Alert>
            ) : <span role="status">Loading settings…</span>}
          </DialogPanel>
        )}
      </DialogPopup>
    </Dialog>
  )
}
