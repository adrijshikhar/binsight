import { describe, it, expect, vi, beforeEach } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, waitFor, act, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SettingsView from './SettingsView'
import { ToastProvider, toastManager } from '../components/ui/toast'
import * as apiModule from '../lib/api'
import type { Settings, AdapterInfo, BinlogFile } from '../lib/types'
import { ColorSchemeProvider } from '../lib/colorScheme'
import { SHORTCUT_STORAGE_KEY } from '../lib/shortcuts'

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

const SELECTED_FILE = {
  id: 17,
  path: '/data/binlogs/mysql-bin.000017',
  magic_ok: true,
  state: 'ready',
} as BinlogFile

async function chooseIndexer(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('combobox', { name: /indexer/i }))
  await user.click(await screen.findByRole('option', { name: 'alternate' }))
}

function wrap(ui: React.ReactElement) {
  return render(
    <ColorSchemeProvider>
      <ToastProvider>{ui}</ToastProvider>
    </ColorSchemeProvider>,
  )
}

/** Wait until settings have loaded - the Tabs render only after settings resolves. */
async function waitForLoad() {
  await waitFor(() => {
    const tabs = screen.getAllByRole('tab').filter((tab) => tab.closest('[aria-orientation="vertical"]'))
    expect(tabs.length).toBe(7)
  })
}

describe('SettingsView', () => {
  beforeEach(() => {
    localStorage.clear()
    vi.spyOn(apiModule.api, 'settings').mockResolvedValue({ ...MOCK_SETTINGS })
    vi.spyOn(apiModule.api, 'adapters').mockResolvedValue([...MOCK_ADAPTERS])
    vi.spyOn(apiModule.api, 'saveSettings').mockResolvedValue({ ...MOCK_SETTINGS })
  })

  it('shows independent retries when settings and adapters cannot load', async () => {
    vi.spyOn(apiModule.api, 'settings').mockRejectedValueOnce(new Error('Settings unavailable'))
    vi.spyOn(apiModule.api, 'adapters').mockRejectedValueOnce(new Error('Adapters unavailable'))
    wrap(<SettingsView onClose={() => {}} />)
    expect((await screen.findByRole('alert')).textContent).toContain('Settings unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading settings' }))
    await waitForLoad()
    expect((await screen.findByRole('alert')).textContent).toContain('Adapters unavailable')
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading adapters' }))
    expect(await screen.findByRole('cell', { name: 'gomysql' })).toBeTruthy()
    expect(apiModule.api.settings).toHaveBeenCalledTimes(2)
    expect(apiModule.api.adapters).toHaveBeenCalledTimes(2)
  })

  it('shows a pending rescan, prevents duplicate requests, and keeps its error available for retry', async () => {
    let reject!: (reason: Error) => void
    const scan = vi
      .spyOn(apiModule.api, 'rescan')
      .mockReturnValueOnce(
        new Promise((_, fail) => {
          reject = fail
        }),
      )
      .mockResolvedValue(undefined)
    wrap(<SettingsView initialSection="watch" onClose={() => {}} />)
    const user = userEvent.setup()
    const schedule = await screen.findByRole<HTMLButtonElement>('button', { name: 'Rescan now' })
    schedule.focus()
    // jsdom keeps focus when a button becomes disabled.
    schedule.addEventListener('click', () => schedule.blur(), { once: true })
    await user.keyboard('{Enter}')
    expect(schedule.disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Scheduling rescan...', busy: true })).toBe(schedule)
    expect(document.activeElement).toBe(document.body)
    fireEvent.click(schedule)
    expect(scan).toHaveBeenCalledOnce()
    await act(async () => reject(new Error('Scanner unavailable')))
    expect((await screen.findByRole('alert')).textContent).toContain('Scanner unavailable')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry rescan' }))
    await user.keyboard('{Enter}')
    await waitFor(() => expect(scan).toHaveBeenCalledTimes(2))
  })

  it('previews theme and density and restores saved appearance on cancel and unmount', async () => {
    const onClose = vi.fn()
    const view = wrap(<SettingsView initialSection="display" onClose={onClose} />)
    await waitForLoad()

    fireEvent.click(screen.getByRole('tab', { name: 'Midnight' }))
    expect(document.documentElement.dataset.theme).toBe('midnight')
    expect(localStorage.getItem('binsight-theme')).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: 'Light' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Compact' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(screen.getByRole('figure', { name: 'Event layout preview' }).dataset.layout).toBe('compact')
    expect(localStorage.getItem('binsight-theme')).toBeNull()
    expect(localStorage.getItem('binsight-density')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(document.documentElement.dataset.theme).toBe('light')
    fireEvent.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(onClose).toHaveBeenCalledOnce()
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('radio', { name: 'Standard' }).getAttribute('aria-checked')).toBe('true')

    fireEvent.click(screen.getByRole('tab', { name: 'Light' }))
    view.rerender(
      <ColorSchemeProvider>
        <ToastProvider />
      </ColorSchemeProvider>,
    )
    expect(document.documentElement.dataset.theme).toBe('dark')
  })

  it('stages an indexer, confirms with safe focus, and retries just the selected file after scheduling fails', async () => {
    const user = userEvent.setup()
    vi.spyOn(apiModule.api, 'adapters').mockResolvedValue([
      ...MOCK_ADAPTERS,
      { ...MOCK_ADAPTERS[0], name: 'alternate' },
    ])
    const save = vi
      .spyOn(apiModule.api, 'saveSettings')
      .mockRejectedValueOnce(new Error('Could not write settings'))
      .mockResolvedValue({ ...MOCK_SETTINGS, roles: { ...MOCK_SETTINGS.roles, indexer: 'alternate' } })
    const reindex = vi
      .spyOn(apiModule.api, 'reindex')
      .mockRejectedValueOnce(new Error('Unavailable'))
      .mockResolvedValue(undefined)
    const onClose = vi.fn()
    wrap(<SettingsView selectedFile={SELECTED_FILE} onClose={onClose} />)
    await chooseIndexer(user)
    expect(save).not.toHaveBeenCalled()
    expect(reindex).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Save all changes' }))
    const confirm = await screen.findByRole('dialog', { name: 'Save changes and re-index this file?' })
    expect(confirm.textContent).toContain('mysql-bin.000017')
    const cancel = within(confirm).getByRole('button', { name: 'Cancel' })
    await waitFor(() => expect(document.activeElement).toBe(cancel))
    await user.click(cancel)
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByRole('combobox', { name: /indexer/i }).textContent).toContain('alternate')

    await user.click(screen.getByRole('button', { name: 'Save all changes' }))
    await user.click(screen.getByRole('button', { name: 'Re-index' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not write settings')
    expect(reindex).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Retry save' }))
    await user.click(screen.getByRole('button', { name: 'Re-index' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Settings saved. Re-index could not start.')
    expect(save).toHaveBeenCalledTimes(2)
    expect(reindex).toHaveBeenCalledWith(17)
    expect(onClose).not.toHaveBeenCalled()
    expect((screen.getByRole('button', { name: 'Save all changes' }) as HTMLButtonElement).disabled).toBe(true)

    await user.click(screen.getByRole('button', { name: 'Retry re-index' }))
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce())
    expect(save).toHaveBeenCalledTimes(2)
    expect(reindex.mock.calls).toEqual([[17], [17]])
  })

  it('keeps invalid thresholds editable and identifies the error at the field', async () => {
    const user = userEvent.setup()
    const save = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView initialSection="anomalies" onClose={() => {}} />)
    const rows = (await screen.findByRole('textbox', { name: 'Rows per transaction' })) as HTMLInputElement
    await user.clear(rows)
    await user.type(rows, '-1')
    expect(rows.value).toBe('-1')
    expect(rows.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(rows.getAttribute('aria-describedby')!)?.textContent).toContain(
      'nonnegative whole number',
    )
    expect((screen.getByRole('button', { name: 'Save all changes' }) as HTMLButtonElement).disabled).toBe(true)
    await user.clear(rows)
    await user.type(rows, '0')
    await user.click(screen.getByRole('button', { name: 'Save all changes' }))
    expect(save).toHaveBeenCalledOnce()
  })

  it('edits shortcut bindings without an API write and rejects a conflicting key while recording', async () => {
    const user = userEvent.setup()
    const save = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView initialSection="keyboard" initialCommand="next-event" onClose={() => {}} />)
    const record = await screen.findByRole('button', { name: 'Record Select next event' })
    await waitFor(() => expect(document.activeElement).toBe(record))
    await user.click(record)
    await user.keyboard('k')
    expect((await screen.findByRole('alert')).textContent).toContain('Select previous event')
    expect((screen.getByRole('button', { name: 'Save all changes' }) as HTMLButtonElement).disabled).toBe(true)
    await user.keyboard('n')
    expect(localStorage.getItem(SHORTCUT_STORAGE_KEY)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Save all changes' }))
    expect(save).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem(SHORTCUT_STORAGE_KEY)!)['next-event']).toBe('n')
  })

  it('keeps appearance edits after failed save and persists them after success', async () => {
    let fail!: (error: Error) => void
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings').mockReturnValueOnce(
      new Promise((_, reject) => {
        fail = reject
      }),
    )
    const user = userEvent.setup()
    wrap(<SettingsView initialSection="display" onClose={() => {}} />)
    await waitForLoad()

    fireEvent.click(screen.getByRole('tab', { name: 'Light' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Compact' }))
    const field = screen.getByRole('textbox', { name: 'Page size' })
    await user.clear(field)
    await user.type(field, '250')
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save all changes' })
    save.focus()
    // jsdom keeps focus when a button becomes disabled.
    save.addEventListener('click', () => save.blur(), { once: true })
    await user.keyboard('{Enter}')
    expect(save.disabled).toBe(true)
    expect(screen.getByRole('button', { name: 'Saving...', busy: true })).toBe(save)
    expect(screen.getByRole('button', { name: 'Cancel' }).getAttribute('aria-busy')).toBeNull()
    expect(saveSpy).toHaveBeenCalledOnce()
    expect(document.activeElement).toBe(document.body)
    await act(async () => fail(new Error('Offline')))
    expect(screen.getByRole('alert').textContent).toContain('Offline')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Retry save' }))
    expect((field as HTMLInputElement).value).toBe('250')
    expect(document.documentElement.dataset.theme).toBe('light')
    expect(localStorage.getItem('binsight-theme')).toBeNull()
    expect(localStorage.getItem('binsight-density')).toBeNull()

    await user.keyboard('{Enter}')
    await waitFor(() => expect(saveSpy).toHaveBeenCalledTimes(2))
    expect(localStorage.getItem('binsight-theme')).toBe('light')
    expect(localStorage.getItem('binsight-density')).toBe('compact')

    fireEvent.click(screen.getByRole('button', { name: 'Restore defaults' }))
    expect(document.documentElement.dataset.theme).toBe('dark')
    expect(screen.getByRole('radio', { name: 'Standard' }).getAttribute('aria-checked')).toBe('true')
    expect(localStorage.getItem('binsight-theme')).toBe('light')
    expect(localStorage.getItem('binsight-density')).toBe('compact')
  })

  it.each([
    ['streaming', 'Remote streaming', 'Port', '3306', '70000', 'Enter a whole number from 1 to 65535.'],
    ['streaming', 'Remote streaming', 'Server ID', '51789', '4294967296', 'Enter a whole number from 1 to 4294967295.'],
    ['streaming', 'Remote streaming', 'Maximum spool (GiB)', '5', '', 'Enter zero or a positive number in GiB.'],
    ['display', 'Display', 'Page size', '500', '', 'Enter a whole number greater than zero.'],
  ] as const)('points to invalid %s settings for %s: %s', async (section, tab, label, valid, invalid, error) => {
    vi.spyOn(apiModule.api, 'settings').mockResolvedValue({
      ...MOCK_SETTINGS,
      stream: { ...MOCK_SETTINGS.stream, server_id: 51789 },
    })
    const user = userEvent.setup()
    wrap(<SettingsView initialSection={section} onClose={() => {}} />)
    const field = (await screen.findByRole('textbox', { name: label })) as HTMLInputElement
    expect(field.value).toBe(valid)
    await user.clear(field)
    if (invalid) await user.type(field, invalid)
    const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save all changes' })
    expect(save.disabled).toBe(true)
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(screen.getByRole('textbox', { name: label, description: error })).toBe(field)

    await user.click(screen.getByRole('tab', { name: 'Watch' }))
    await user.click(screen.getByRole('button', { name: `Fix ${label} in ${tab}` }))
    const returned = screen.getByRole<HTMLInputElement>('textbox', { name: label, description: error })
    expect(document.activeElement).toBe(returned)
    expect(returned.value).toBe(invalid)
    await user.clear(returned)
    await user.type(returned, valid)
    expect(returned.getAttribute('aria-invalid')).toBe('false')
    expect(returned.getAttribute('aria-describedby')).toBeNull()
    expect(save.disabled).toBe(true)
  })

  it('reflects the server threshold after saving zero to restore its default', async () => {
    const user = userEvent.setup()
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings').mockResolvedValue({
      ...MOCK_SETTINGS,
      anomaly: { ...MOCK_SETTINGS.anomaly, txn_rows: 10_000 },
    })
    wrap(<SettingsView initialSection="anomalies" onClose={() => {}} />)
    const field = (await screen.findByRole('textbox', { name: 'Rows per transaction' })) as HTMLInputElement
    await user.clear(field)
    await user.type(field, '0')
    await user.click(screen.getByRole('button', { name: /save all changes/i }))

    expect(saveSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        anomaly: expect.objectContaining({ txn_rows: 0 }),
      }),
    )
    await waitFor(() => expect(field.value.replace(/\D/g, '')).toBe('10000'))
  })

  it.each([1024, 1_073_741_825])(
    'preserves the exact %s-byte spool limit when other settings change',
    async (max_spool_bytes) => {
      vi.spyOn(apiModule.api, 'settings').mockResolvedValue({
        ...MOCK_SETTINGS,
        stream: { ...MOCK_SETTINGS.stream, max_spool_bytes },
      })
      const saveSpy = vi.spyOn(apiModule.api, 'saveSettings')
      const user = userEvent.setup()
      wrap(<SettingsView initialSection="display" onClose={() => {}} />)
      const field = await screen.findByRole('textbox', { name: 'Page size' })
      await user.clear(field)
      await user.type(field, '250')
      fireEvent.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
      const exported = screen.getByRole('link', { name: 'Export JSON' }).getAttribute('href')!
      const file = JSON.parse(decodeURIComponent(exported.split(',')[1])) as Settings
      expect(file.stream.max_spool_bytes).toBe(max_spool_bytes)

      fireEvent.click(screen.getByRole('button', { name: 'Save all changes' }))
      expect(saveSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          stream: expect.objectContaining({ max_spool_bytes }),
        }),
      )
    },
  )

  it('saves browser appearance without updating unedited server settings', async () => {
    const saveSpy = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView initialSection="display" onClose={() => {}} />)
    expect((await screen.findByRole('combobox', { name: 'Timezone' })).textContent).toContain('UTC')

    fireEvent.click(screen.getByRole('tab', { name: 'Light' }))
    fireEvent.click(screen.getByRole('radio', { name: 'Compact' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save all changes' }))
    expect(localStorage.getItem('binsight-theme')).toBe('light')
    expect(localStorage.getItem('binsight-density')).toBe('compact')
    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('renders the vertical tabs nav with all 7 settings sections', async () => {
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

    const saveBtn = screen.getByRole('button', { name: /save all changes/i })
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
      expect(screen.getByRole('textbox', { name: /Bytes per transaction/i })).toBeTruthy()
      expect(screen.getByRole('textbox', { name: /Rows per transaction/i })).toBeTruthy()
      expect(screen.getByRole('textbox', { name: /Seconds per transaction/i })).toBeTruthy()
      expect(screen.getByRole('textbox', { name: /Rows per event/i })).toBeTruthy()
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

    wrap(<SettingsView initialSection="display" onClose={() => {}} />)

    fireEvent.change(await screen.findByRole('textbox', { name: 'Page size' }), { target: { value: '250' } })

    const saveBtn = screen.getByRole('button', { name: /save all changes/i })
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

  it('switches to Watch tab and shows watch_dir', async () => {
    wrap(<SettingsView onClose={() => {}} />)

    await waitForLoad()

    const watchTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Watch')!
    fireEvent.click(watchTab)

    await waitFor(() => {
      expect(screen.getByText('/data/binlogs')).toBeTruthy()
    })
  })

  it('shows the current local file list and excludes remote streams in Watch', async () => {
    const remote = { ...SELECTED_FILE, id: 18, path: '/stream/remote.binlog', remote: true }
    const { rerender } = wrap(
      <SettingsView initialSection="watch" onClose={() => {}} files={[SELECTED_FILE, remote]} />,
    )
    expect(await screen.findByText('mysql-bin.000017')).toBeTruthy()
    expect(screen.queryByText('remote.binlog')).toBeNull()
    rerender(
      <ColorSchemeProvider>
        <ToastProvider>
          <SettingsView initialSection="watch" onClose={() => {}} files={[]} />
        </ToastProvider>
      </ColorSchemeProvider>,
    )
    expect(screen.getByText('No local files indexed.')).toBeTruthy()
  })

  it('shows toast notification on save success', async () => {
    const toastSpy = vi.spyOn(toastManager, 'add')
    wrap(<SettingsView initialSection="display" onClose={() => {}} />)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Page size' }), { target: { value: '250' } })

    const saveBtn = screen.getByRole('button', { name: /save all changes/i })
    await act(async () => {
      fireEvent.click(saveBtn)
    })

    await waitFor(() => {
      expect(toastSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'success',
          title: 'Settings saved',
          actionProps: expect.objectContaining({ children: 'Dismiss' }),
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

    const saveBtn = screen.getByRole('button', { name: /save all changes/i })
    await user.click(saveBtn)

    expect(saveSpy).not.toHaveBeenCalled()
  })

  it('retains field values when save fails', async () => {
    vi.spyOn(apiModule.api, 'saveSettings').mockRejectedValueOnce(new Error('Network error'))
    const user = userEvent.setup()

    wrap(<SettingsView onClose={() => {}} />)
    await waitForLoad()

    const displayTab = screen.getAllByRole('tab').find((t) => t.textContent === 'Display')!
    await user.click(displayTab)

    const pageSizeInput = await screen.findByRole('textbox', { name: /page size/i })
    await user.clear(pageSizeInput)
    await user.type(pageSizeInput, '750')

    const saveBtn = screen.getByRole('button', { name: /save all changes/i })
    await user.click(saveBtn)

    expect((await screen.findByRole('alert')).textContent).toContain('Network error')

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
    const confirmation = await screen.findByRole('dialog', { name: 'Restart remote streaming?' })
    await user.click(within(confirmation).getByRole('button', { name: 'Cancel' }))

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
    const confirmation = await screen.findByRole('dialog', { name: 'Restart remote streaming?' })
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Restart' }))

    await waitFor(() => expect(restartSpy).toHaveBeenCalledOnce())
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

  it('marks an imported backup as a draft and excludes its password from export', async () => {
    const save = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView initialSection="advanced" onClose={() => {}} />)
    await waitForLoad()
    const imported = new File([], 'settings.json', { type: 'application/json' })
    Object.defineProperty(imported, 'text', { value: () => Promise.resolve(JSON.stringify(MOCK_SETTINGS)) })
    fireEvent.change(document.getElementById('import-json')!, { target: { files: [imported] } })
    expect(await screen.findByText(/imported as a draft/i)).toBeTruthy()
    const exported = screen.getByRole('link', { name: 'Export JSON' }).getAttribute('href')!
    expect((JSON.parse(decodeURIComponent(exported.split(',')[1])) as Settings).stream.password).toBe('')
    expect(save).not.toHaveBeenCalled()
  })

  it('reviews only editable imported deltas and retains local paths and explicit drafts', async () => {
    const user = userEvent.setup()
    const save = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView initialSection="streaming" onClose={() => {}} />)
    await user.type(await screen.findByLabelText('Password'), 'typed-local-secret')
    await user.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
    const backup = {
      ...MOCK_SETTINGS,
      port: 9999,
      data_dir: '/foreign/data',
      watch_dir: '/foreign/watch',
      mysqlbinlog_path: '/foreign/mysqlbinlog',
      page_size: 250,
      roles: { ...MOCK_SETTINGS.roles, diff: ['gomysql', 'mysqlbinlog'] },
      anomaly: { ...MOCK_SETTINGS.anomaly, txn_rows: 0 },
      stream: { ...MOCK_SETTINGS.stream, host: '', password: 'imported-secret' },
    }
    const file = new File([], 'backup.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', { value: () => Promise.resolve(JSON.stringify(backup)) })
    fireEvent.change(document.getElementById('import-json')!, { target: { files: [file] } })
    const review = await screen.findByRole('table', { name: 'Review imported settings' })
    expect(within(review).getByRole('row', { name: /page size.*500.*250.*changed/i })).toBeTruthy()
    expect(within(review).getByRole('row', { name: /host.*localhost.*unset.*removed/i })).toBeTruthy()
    expect(within(review).getByRole('row', { name: /compare with.*unset.*mysqlbinlog.*added/i })).toBeTruthy()
    expect(within(review).getByRole('row', { name: /rows per transaction.*5,000.*default.*changed/i })).toBeTruthy()
    expect(review.textContent).not.toMatch(new RegExp('/foreign|secret|password', 'i'))
    expect(save).not.toHaveBeenCalled()
    await user.click(screen.getByRole('tab', { name: 'Watch' }))
    expect(screen.getByText('/data/binlogs')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Save all changes' }))
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        port: 8080,
        watch_dir: '/data/binlogs',
        data_dir: '/data',
        mysqlbinlog_path: '',
        page_size: 250,
        stream: expect.objectContaining({ host: '', password: 'typed-local-secret' }),
      }),
    )
  })

  it('keeps an explicitly cleared field through import and discards the entire draft only after confirmation', async () => {
    const user = userEvent.setup()
    const save = vi.spyOn(apiModule.api, 'saveSettings')
    wrap(<SettingsView initialSection="display" onClose={() => {}} />)
    await user.clear(await screen.findByRole('textbox', { name: 'Page size' }))
    await user.click(screen.getByRole('tab', { name: 'Backup & transfer' }))
    const file = new File([], 'backup.json', { type: 'application/json' })
    Object.defineProperty(file, 'text', {
      value: () => Promise.resolve(JSON.stringify({ ...MOCK_SETTINGS, page_size: 250 })),
    })
    fireEvent.change(document.getElementById('import-json')!, { target: { files: [file] } })
    const review = await screen.findByRole('table', { name: 'Review imported settings' })
    expect(within(review).getByRole('row', { name: /page size.*500.*needs correction/i })).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Save all changes' }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Keep editing' }))
    expect(screen.getByRole('table', { name: 'Review imported settings' })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await user.click(screen.getByRole('button', { name: 'Discard changes' }))
    expect(screen.queryByRole('table', { name: 'Review imported settings' })).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Display' }))
    expect((screen.getByRole('textbox', { name: 'Page size' }) as HTMLInputElement).value).toBe('500')
    expect(save).not.toHaveBeenCalled()
  })
})
