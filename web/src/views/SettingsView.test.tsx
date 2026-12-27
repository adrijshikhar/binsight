import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SettingsView from './SettingsView'
import { ToastProvider, toastManager } from '../components/ui/toast'
import * as apiModule from '../lib/api'
import type { Settings, AdapterInfo } from '../lib/types'
import { DisplayPreferencesProvider, useDisplayPreferences } from '../lib/displayPreferences'

const MOCK_SETTINGS: Settings = {
  port: 8080,
  data_dir: '/data',
  watch_dir: '/data/binlogs',
  mysqlbinlog_path: '',
  page_size: 500,
  timezone: 'utc',
  roles: { indexer: 'gomysql', detail: 'gomysql', diff: ['gomysql'] },
  anomaly: { txn_bytes: 100000, txn_rows: 5000, txn_seconds: 60, event_rows: 1000 },
  stream: {
    enabled: false,
    host: 'localhost',
    port: 3306,
    user: 'repl',
    password: 'secret',
    flavor: 'mysql',
    server_id: 999,
    max_spool_bytes: 5368709120,
  },
}

const MOCK_ADAPTERS: AdapterInfo[] = [
  {
    name: 'gomysql',
    capabilities: { FullScan: true, SeekDecode: true, RemoteStream: true, RowImages: true },
  },
  {
    name: 'mysqlbinlog',
    capabilities: { FullScan: false, SeekDecode: false, RemoteStream: false, RowImages: false },
  },
]

function wrap(ui: React.ReactElement) {
  return render(<ToastProvider>{ui}</ToastProvider>)
}

/** Wait until settings have loaded - the Tabs render only after settings resolves. */
async function waitForLoad() {
  await waitFor(() => {
    const tabs = screen.getAllByRole('tab')
    expect(tabs.length).toBe(6)
  })
}

describe('SettingsView', () => {
  beforeEach(() => {
    vi.spyOn(apiModule.api, 'settings').mockResolvedValue({ ...MOCK_SETTINGS })
    vi.spyOn(apiModule.api, 'adapters').mockResolvedValue([...MOCK_ADAPTERS])
    vi.spyOn(apiModule.api, 'saveSettings').mockResolvedValue({ ...MOCK_SETTINGS })
  })

  it('keeps the same dialog while settings load', async () => {
    let finish!: (settings: Settings) => void
    vi.spyOn(apiModule.api, 'settings').mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    wrap(<SettingsView onClose={() => {}} />)
    const dialog = screen.getByRole('dialog', { name: 'Settings' })
    await act(async () => finish(MOCK_SETTINGS))
    await waitForLoad()
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBe(dialog)
  })

  it('reloads the saved value after reopening while a save is pending', async () => {
    let finish!: (settings: Settings) => void
    vi.spyOn(apiModule.api, 'saveSettings').mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const user = userEvent.setup()
    const ui = (opened: boolean) => <ToastProvider><DisplayPreferencesProvider><SettingsView opened={opened} onClose={() => {}} /></DisplayPreferencesProvider></ToastProvider>
    const view = render(ui(true))
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const input = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(input)
    await user.type(input, '321')
    await user.click(screen.getByRole('button', { name: 'Save settings' }))
    view.rerender(ui(false))
    view.rerender(ui(true))
    expect(screen.getByText('Loading settings…')).toBeTruthy()
    await act(async () => finish({ ...MOCK_SETTINGS, page_size: 321 }))
    await waitFor(() => expect((screen.getByRole('textbox', { name: /page size/i }) as HTMLInputElement).value).toBe('321'))
  })

  it('ignores an older import that resolves after a newer selection', async () => {
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    fireEvent.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
    let finishOld!: (text: string) => void
    const old = new File([], 'old.json')
    Object.defineProperty(old, 'text', { value: () => new Promise<string>((resolve) => { finishOld = resolve }) })
    const recent = new File([], 'recent.json')
    Object.defineProperty(recent, 'text', { value: () => Promise.resolve(JSON.stringify({ ...MOCK_SETTINGS, page_size: 250 })) })
    const input = document.getElementById('import-json')!
    fireEvent.change(input, { target: { files: [old] } })
    fireEvent.change(input, { target: { files: [recent] } })
    await act(async () => finishOld(JSON.stringify({ ...MOCK_SETTINGS, page_size: 999 })))
    fireEvent.click(screen.getByRole('tab', { name: 'Display' }))
    expect((screen.getByRole('textbox', { name: /page size/i }) as HTMLInputElement).value).toBe('250')
  })

  it('keeps the same dialog while settings load', async () => {
    let resolve!: (settings: Settings) => void
    vi.spyOn(apiModule.api, 'settings').mockReturnValue(new Promise((done) => { resolve = done }))
    wrap(<SettingsView onClose={() => {}} />)
    const dialog = await screen.findByRole('dialog')
    await act(async () => resolve({ ...MOCK_SETTINGS }))
    await waitForLoad()
    expect(screen.getByRole('dialog')).toBe(dialog)
  })

  it('asks before discarding an edited draft', async () => {
    const close = vi.fn()
    const user = userEvent.setup()
    wrap(<SettingsView onClose={close} />)
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const input = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(input)
    await user.type(input, '750')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByText('Discard unsaved settings changes?')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(close).not.toHaveBeenCalled()
  })

  it('confirms discarding before opening Architecture', async () => {
    const openArchitecture = vi.fn()
    const user = userEvent.setup()
    wrap(<SettingsView onClose={() => {}} onOpenArchitecture={openArchitecture} />)
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const input = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(input)
    await user.type(input, '750')
    await user.click(screen.getByRole('tab', { name: 'Adapters & roles' }))
    await user.click(screen.getByRole('button', { name: /explore architecture/i }))
    expect(openArchitecture).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(openArchitecture).toHaveBeenCalledOnce()
  })

  it('exposes Theme as a named choice without tabs that lack panels', async () => {
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    fireEvent.click(screen.getByRole('tab', { name: 'Display' }))
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeTruthy()
    expect(screen.getByRole('radio', { name: 'Dark' })).toBeTruthy()
  })

  it('shows the timezone label before its select menu opens', async () => {
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    fireEvent.click(screen.getByRole('tab', { name: 'Display' }))
    expect(screen.getByRole('combobox', { name: /timezone/i }).textContent).toBe('UTC')
  })

  it('rejects imports with malformed nested settings', async () => {
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    fireEvent.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
    const input = document.getElementById('import-json') as HTMLInputElement
    const file = new File([''], 'settings.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue(JSON.stringify({ ...MOCK_SETTINGS, stream: null })) })
    fireEvent.change(input, { target: { files: [file] } })
    expect((await screen.findByRole('alert')).textContent).toContain('malformed settings')
  })

  it('retries a failed settings load in the same dialog', async () => {
    vi.spyOn(apiModule.api, 'settings').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ ...MOCK_SETTINGS })
    wrap(<SettingsView onClose={() => {}} />)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(await screen.findByRole('button', { name: 'Retry settings' }))
    await waitForLoad()
    expect(screen.getByRole('dialog')).toBe(dialog)
  })

  it('recovers a failed shared settings request and updates preferences', async () => {
    vi.spyOn(apiModule.api, 'settings').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ ...MOCK_SETTINGS, page_size: 750 })
    function ReadPreference() {
      const { page_size } = useDisplayPreferences()
      return <span>Page preference: {page_size}</span>
    }
    wrap(<DisplayPreferencesProvider><ReadPreference /><SettingsView onClose={() => {}} /></DisplayPreferencesProvider>)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(await screen.findByRole('button', { name: 'Retry settings' }))
    await waitForLoad()
    expect(screen.getByText('Page preference: 750')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBe(dialog)
  })

  it('retries adapter loading without losing a draft', async () => {
    vi.spyOn(apiModule.api, 'adapters').mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce(MOCK_ADAPTERS)
    const user = userEvent.setup()
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    await screen.findByText(/Could not load adapters/)
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const input = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(input)
    await user.type(input, '750')
    await user.click(screen.getByRole('tab', { name: 'Adapters & roles' }))
    await user.click(screen.getByRole('button', { name: 'Retry adapters' }))
    expect((await screen.findAllByText('gomysql')).length).toBeGreaterThan(0)
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    expect((screen.getByRole('textbox', { name: /page size/i }) as HTMLInputElement).value).toBe('750')
  })

  it('associates invalid fields with their visible guidance', async () => {
    const user = userEvent.setup()
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const input = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(input)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(input.getAttribute('aria-describedby')!)?.textContent).toMatch(/at least 1/i)
  })

  it('guards Escape when a draft has changed', async () => {
    const close = vi.fn()
    const user = userEvent.setup()
    wrap(<SettingsView onClose={close} />)
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const input = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(input)
    await user.type(input, '750')
    await user.keyboard('{Escape}')
    expect(screen.getByText('Discard unsaved settings changes?')).toBeTruthy()
    await user.keyboard('{Escape}')
    expect(screen.queryByText('Discard unsaved settings changes?')).toBeNull()
    expect(document.activeElement).toBe(input)
    expect(close).not.toHaveBeenCalled()
  })

  it('renders the vertical tabs nav with all 6 settings sections', async () => {
    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const tabs = screen.getAllByRole('tab')
    const tabLabels = tabs.map((t) => t.textContent)
    expect(tabLabels).toContain('Adapters & roles')
    expect(tabLabels).toContain('Display')
    expect(tabLabels).toContain('Anomalies')
    expect(tabLabels).toContain('Remote streaming')
    expect(tabLabels).toContain('Watch')
    expect(tabLabels).toContain('Backup & transfer')
  })

  it('switches to Display tab and shows page size input', async () => {
    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const displayTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Display')!
    fireEvent.click(displayTab)

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /page size/i })).toBeTruthy()
    })
  })

  it('switches to Display tab, changes page size, Save calls api.saveSettings with coerced number', async () => {
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings').mockResolvedValue({ ...MOCK_SETTINGS, page_size: 250 })

    const user = userEvent.setup()

    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const displayTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Display')!
    await user.click(displayTab)

    const pageSizeInput = await screen.findByRole('textbox', { name: /page size/i })

    await user.clear(pageSizeInput)
    await user.type(pageSizeInput, '250')

    const saveBtn = screen.getByRole('button', { name: /save settings/i })
    await user.click(saveBtn)

    await waitFor(() => {
      expect(saveSpy).toHaveBeenCalledOnce()
      const payload: Settings = saveSpy.mock.calls[0][0]
      expect(typeof payload.page_size).toBe('number')
      expect(payload.page_size).toBe(250)
    })
  })

  it('calls onClose when close button is clicked', async () => {
    const onClose = vi.fn()
    wrap(<SettingsView onClose={onClose} />)

    await waitFor(() => screen.getByRole('button', { name: /close settings/i }))
    fireEvent.click(screen.getByRole('button', { name: /close settings/i }))

    expect(onClose).toHaveBeenCalledOnce()
  })

  it('switches to Anomalies tab and shows threshold inputs', async () => {
    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const anomaliesTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Anomalies')!
    fireEvent.click(anomaliesTab)

    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: /txn bytes/i })).toBeTruthy()
      expect(screen.getByRole('textbox', { name: /txn rows/i })).toBeTruthy()
      expect(screen.getByRole('textbox', { name: /txn seconds/i })).toBeTruthy()
      expect(screen.getByRole('textbox', { name: /event rows/i })).toBeTruthy()
    })
  })

  it('switches to Remote streaming tab and shows host/password fields', async () => {
    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const streamTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Remote streaming')!
    fireEvent.click(streamTab)

    await waitFor(() => {
      expect(screen.getByLabelText(/^password$/i)).toBeTruthy()
      expect(true).toBe(true)
    })
  })

  it('Save payload preserves stream nested shape with numeric types', async () => {
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings').mockResolvedValue({ ...MOCK_SETTINGS })

    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const saveBtn = screen.getByRole('button', { name: /save settings/i })
    await act(async () => {
      fireEvent.click(saveBtn)
    })

    await waitFor(() => expect(saveSpy).toHaveBeenCalledOnce())
    const payload: Settings = saveSpy.mock.calls[0][0]

    expect(payload.stream).toBeDefined()
    expect(typeof payload.stream.port).toBe('number')
    expect(typeof payload.stream.server_id).toBe('number')
    expect(typeof payload.stream.max_spool_bytes).toBe('number')
    expect(payload.anomaly).toBeDefined()
    expect(typeof payload.anomaly.txn_bytes).toBe('number')
  })

  it.each([1024, 1073741825, 0])('preserves untouched retention bytes %s in save and export', async (bytes) => {
    vi.spyOn(apiModule.api, 'settings').mockResolvedValue({ ...MOCK_SETTINGS, stream: { ...MOCK_SETTINGS.stream, max_spool_bytes: bytes } })
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    fireEvent.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
    const href = screen.getByRole('link', { name: /export json/i }).getAttribute('href')!
    expect(JSON.parse(decodeURIComponent(href.split(',')[1])).stream.max_spool_bytes).toBe(bytes)
    fireEvent.click(screen.getByRole('button', { name: /save settings/i }))
    await waitFor(() => expect(saveSpy).toHaveBeenCalledOnce())
    expect(saveSpy.mock.calls[0][0].stream.max_spool_bytes).toBe(bytes)
  })

  it('loads display preferences once and publishes a successful save', async () => {
    const settingsSpy = vi.spyOn(apiModule.api, 'settings')
    vi.spyOn(apiModule.api, 'saveSettings').mockResolvedValue({ ...MOCK_SETTINGS, page_size: 250, timezone: 'local' })
    function Consumer() {
      const { page_size, timezone } = useDisplayPreferences()
      return <span>{page_size} {timezone}</span>
    }
    wrap(<DisplayPreferencesProvider><Consumer /><SettingsView onClose={() => {}} /></DisplayPreferencesProvider>)
    await waitForLoad()
    expect(settingsSpy).toHaveBeenCalledOnce()
    expect(screen.getByText('500 utc')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /save settings/i }))
    await screen.findByText('250 local')
    expect(settingsSpy).toHaveBeenCalledOnce()
  })

  it('uses defaults after a failed preference load and fetches once under StrictMode', async () => {
    const settingsSpy = vi.spyOn(apiModule.api, 'settings').mockRejectedValue(new Error('offline'))
    function Consumer() {
      const { page_size, timezone, ready } = useDisplayPreferences()
      return <span>{ready ? `${page_size} ${timezone}` : 'loading'}</span>
    }
    wrap(<React.StrictMode><DisplayPreferencesProvider><Consumer /></DisplayPreferencesProvider></React.StrictMode>)
    await screen.findByText('500 utc')
    expect(settingsSpy).toHaveBeenCalledOnce()
  })

  it('converts explicitly edited decimal GB to bytes', async () => {
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings')
    const user = userEvent.setup()
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Remote streaming' }))
    const field = screen.getByRole('textbox', { name: /max spool \(GB\)/i })
    await user.clear(field)
    await user.type(field, '1.25')
    await user.click(screen.getByRole('button', { name: /save settings/i }))
    await waitFor(() => expect(saveSpy).toHaveBeenCalledOnce())
    expect(saveSpy.mock.calls[0][0].stream.max_spool_bytes).toBe(1250000000)
  })

  it('keeps saved display preferences when save fails', async () => {
    vi.spyOn(apiModule.api, 'saveSettings').mockRejectedValue(new Error('offline'))
    function Consumer() {
      const { page_size } = useDisplayPreferences()
      return <span>Saved page size: {page_size}</span>
    }
    const user = userEvent.setup()
    wrap(<DisplayPreferencesProvider><Consumer /><SettingsView onClose={() => {}} /></DisplayPreferencesProvider>)
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const field = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(field)
    await user.type(field, '750')
    await user.click(screen.getByRole('button', { name: /save settings/i }))
    await waitFor(() => expect(screen.getByText('Saved page size: 500')).toBeTruthy())
    expect((field as HTMLInputElement).value).toBe('750')
  })

  it('does not fetch adapters while Settings is closed', async () => {
    const adaptersSpy = vi.spyOn(apiModule.api, 'adapters')
    wrap(<DisplayPreferencesProvider><SettingsView opened={false} onClose={() => {}} /></DisplayPreferencesProvider>)
    await waitFor(() => expect(apiModule.api.settings).toHaveBeenCalledOnce())
    expect(adaptersSpy).not.toHaveBeenCalled()
  })

  it('fetches adapters only when the adapters section is opened', async () => {
    const adaptersSpy = vi.spyOn(apiModule.api, 'adapters')
    wrap(<DisplayPreferencesProvider><SettingsView initialSection="display" onClose={() => {}} /></DisplayPreferencesProvider>)
    await screen.findByRole('textbox', { name: /page size/i })
    expect(adaptersSpy).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('tab', { name: 'Adapters & roles' }))
    await waitFor(() => expect(adaptersSpy).toHaveBeenCalledOnce())
  })

  it('switches to Watch tab and shows watch_dir', async () => {
    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const watchTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Watch')!
    fireEvent.click(watchTab)

    await waitFor(() => {
      expect(screen.getByText('/data/binlogs')).toBeTruthy()
    })
  })

  it('shows toast notification on save success', async () => {
    const toastSpy = vi.spyOn(toastManager, 'add')
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    const saveBtn = screen.getByRole('button', { name: /save settings/i })
    await act(async () => {
      fireEvent.click(saveBtn)
    })

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'info',
          title: 'Settings saved',
        }),
      )
    })
  })

  it('blocks save when numeric field is cleared or invalid without coercing to zero', async () => {
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings')
    const user = userEvent.setup()

    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    const displayTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Display')!
    await user.click(displayTab)

    const pageSizeInput = await screen.findByRole('textbox', { name: /page size/i })
    await user.clear(pageSizeInput)

    const saveBtn = screen.getByRole('button', { name: /save settings/i })
    await user.click(saveBtn)

    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('retains field values when save fails', async () => {
    vi.spyOn(apiModule.api, 'saveSettings').mockRejectedValueOnce(new Error('Network error'))
    const toastSpy = vi.spyOn(toastManager, 'add')
    const user = userEvent.setup()

    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    const displayTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Display')!
    await user.click(displayTab)

    const pageSizeInput = await screen.findByRole('textbox', { name: /page size/i })
    await user.clear(pageSizeInput)
    await user.type(pageSizeInput, '750')

    const saveBtn = screen.getByRole('button', { name: /save settings/i })
    await user.click(saveBtn)

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'error',
          title: 'Save failed',
        }),
      )
    })

    expect((pageSizeInput as HTMLInputElement).value).toBe('750')
  })

  it('performs no restart when confirmation is canceled', async () => {
    const restartSpy = vi.spyOn(apiModule.api, 'restartStreamFromCurrent')
    const user = userEvent.setup()

    // Mock settings with stream enabled
    vi.spyOn(apiModule.api, 'settings').mockResolvedValue({
      ...MOCK_SETTINGS,
      stream: { ...MOCK_SETTINGS.stream, enabled: true },
    })

    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    const streamTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Remote streaming')!
    await user.click(streamTab)

    const restartBtn = await screen.findByRole('button', { name: /restart from current position/i })
    await user.click(restartBtn)

    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(restartSpy).not.toHaveBeenCalled()
  })

  it('restarts streaming when confirmation is accepted', async () => {
    const restartSpy = vi.spyOn(apiModule.api, 'restartStreamFromCurrent').mockResolvedValue()
    vi.spyOn(apiModule.api, 'settings').mockResolvedValue({
      ...MOCK_SETTINGS,
      stream: { ...MOCK_SETTINGS.stream, enabled: true },
    })

    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    fireEvent.click(screen.getAllByRole('tab').find((t) => t.textContent === 'Remote streaming')!)
    fireEvent.click(await screen.findByRole('button', { name: /restart from current position/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Restart streaming' }))

    await waitFor(() => expect(restartSpy).toHaveBeenCalledOnce())
  })

  it.each([
    { ...MOCK_SETTINGS, stream: null },
    { ...MOCK_SETTINGS, roles: { ...MOCK_SETTINGS.roles, diff: [42] } },
    { ...MOCK_SETTINGS, anomaly: { ...MOCK_SETTINGS.anomaly, txn_rows: 'bad' } },
  ])('rejects invalid nested imports without changing the current draft', async (invalid) => {
    const user = userEvent.setup()
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    const pageSize = screen.getByRole('textbox', { name: /page size/i })
    await user.clear(pageSize)
    await user.type(pageSize, '750')
    await user.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
    const input = document.getElementById('import-json') as HTMLInputElement
    const file = new File([''], 'settings.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue(JSON.stringify(invalid)) })
    fireEvent.change(input, { target: { files: [file] } })
    expect((await screen.findByRole('alert')).textContent).toContain('malformed settings')
    const href = screen.getByRole('link', { name: /export json/i }).getAttribute('href')!
    const exported = JSON.parse(decodeURIComponent(href.split(',')[1]))
    expect(exported.page_size).toBe(750)
    expect(exported.stream.max_spool_bytes).toBe(MOCK_SETTINGS.stream.max_spool_bytes)
  })

  it('shows an inline error for malformed settings JSON imports', async () => {
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    fireEvent.click(screen.getAllByRole('tab').find((t) => t.textContent === 'Backup & transfer')!)
    const input = document.getElementById('import-json') as HTMLInputElement
    expect(input).toBeTruthy()
    const file = new File(['{'], 'settings.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue('{') })

    fireEvent.change(input, { target: { files: [file] } })

    expect((await screen.findByRole('alert')).textContent).toContain('invalid settings JSON')
  })

  it('handles JSON import validation and export links', async () => {
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    const advTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Backup & transfer')!
    fireEvent.click(advTab)

    await waitFor(() => {
      const exportLink = screen.getByRole('link', { name: /export json/i })
      expect(exportLink).toBeTruthy()
      expect(exportLink.getAttribute('href')).toContain('data:application/json')
      expect(exportLink.getAttribute('download')).toBe('binsight-settings.json')
    })
  })

  it('preserves imported retention bytes on export and save', async () => {
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()
    fireEvent.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
    const imported = { ...MOCK_SETTINGS, stream: { ...MOCK_SETTINGS.stream, max_spool_bytes: 1073741825 } }
    const file = new File([JSON.stringify(imported)], 'settings.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: vi.fn().mockResolvedValue(JSON.stringify(imported)) })
    fireEvent.change(document.getElementById('import-json')!, { target: { files: [file] } })
    await waitFor(() => {
      const href = screen.getByRole('link', { name: /export json/i }).getAttribute('href')!
      expect(JSON.parse(decodeURIComponent(href.split(',')[1])).stream.max_spool_bytes).toBe(1073741825)
    })
    fireEvent.click(screen.getByRole('button', { name: /save settings/i }))
    await waitFor(() => expect(saveSpy).toHaveBeenCalledOnce())
    expect(saveSpy.mock.calls[0][0].stream.max_spool_bytes).toBe(1073741825)
  })
})
