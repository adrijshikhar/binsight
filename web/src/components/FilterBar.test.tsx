import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import FilterBar, { emptyFilters, type Filters } from './FilterBar'

// jsdom doesn't implement ResizeObserver.
;(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class ResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

// jsdom doesn't implement matchMedia
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
})

function wrap(ui: React.ReactNode) {
  return render(<div data-theme="dark">{ui}</div>)
}

function makeProps(overrides: Partial<Parameters<typeof FilterBar>[0]> = {}) {
  return {
    filters: { ...emptyFilters },
    grouped: false,
    txnIds: [],
    dbOptions: ['mydb', 'testdb'],
    tableOptions: ['users', 'orders'],
    onChange: vi.fn(),
    onRemoveTxn: vi.fn(),
    onToggleGrouped: vi.fn(),
    onJump: vi.fn(),
    ...overrides,
  }
}

const openFilters = () => fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
const openJump = () => fireEvent.click(screen.getByRole('button', { name: 'Jump to position' }))

describe('FilterBar', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('closes the Type popup before dismissing the Filters disclosure', async () => {
    const user = userEvent.setup()
    wrap(<FilterBar {...makeProps()} />)
    const filters = screen.getByRole('button', { name: 'Filters' })
    await user.click(filters)
    await user.click(screen.getByRole('button', { name: 'Show Type options' }))
    expect(await screen.findByRole('listbox')).toBeTruthy()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('listbox')).toBeNull())
    expect(filters.getAttribute('aria-expanded')).toBe('true')
    await user.keyboard('{Escape}')
    expect(filters.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(filters)
  })

  it('renders type, db, and table MultiSelects', () => {
    wrap(<FilterBar {...makeProps()} />)
    openFilters()
    expect(screen.getByPlaceholderText('Type')).toBeTruthy()
    expect(screen.getByPlaceholderText('Database')).toBeTruthy()
    expect(screen.getByPlaceholderText('Table')).toBeTruthy()
  })

  it('renders search input', () => {
    wrap(<FilterBar {...makeProps()} />)
    expect(screen.getByRole('textbox', { name: /search event summary/i })).toBeTruthy()
  })

  it('renders jump to position input', () => {
    wrap(<FilterBar {...makeProps()} />)
    openJump()
    expect(screen.getByRole('textbox', { name: /jump to byte position/i })).toBeTruthy()
  })

  it('renders flat/grouped segmented control', () => {
    wrap(<FilterBar {...makeProps()} />)
    expect(screen.getByRole('radio', { name: /flat/i })).toBeTruthy()
    expect(screen.getByRole('radio', { name: /grouped/i })).toBeTruthy()
  })

  it('onChange called when search query changes', () => {
    const onChange = vi.fn()
    wrap(<FilterBar {...makeProps({ onChange })} />)
    const searchInput = screen.getByRole('textbox', { name: /search event summary/i })
    fireEvent.change(searchInput, { target: { value: 'SELECT' } })
    expect(onChange).toHaveBeenCalledWith({ ...emptyFilters, q: 'SELECT' })
  })

  it('onChange called when db MultiSelect option is selected', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    wrap(<FilterBar {...makeProps({ onChange })} />)
    openFilters()
    const dbInput = screen.getByRole('combobox', { name: /database|db/i })
    await user.click(dbInput)
    const opt = await screen.findByRole('option', { name: /mydb/i })
    fireEvent.click(opt)
    await waitFor(() => {
      expect(onChange).toHaveBeenCalled()
      const callArg: Filters = onChange.mock.calls[onChange.mock.calls.length - 1][0]
      expect(callArg.dbs).toContain('mydb')
    })
  })

  it('jump input: invalid input shows error message', () => {
    wrap(<FilterBar {...makeProps()} />)
    openJump()
    const jumpInput = screen.getByRole('textbox', { name: /jump to byte position/i })
    fireEvent.change(jumpInput, { target: { value: 'not-a-number' } })
    const goBtn = screen.getByRole('button', { name: /go to position/i })
    fireEvent.click(goBtn)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText('Enter a valid byte offset.')).toBeTruthy()
  })

  it('jump input: negative number shows error message', () => {
    wrap(<FilterBar {...makeProps()} />)
    openJump()
    const jumpInput = screen.getByRole('textbox', { name: /jump to byte position/i })
    fireEvent.change(jumpInput, { target: { value: '-5' } })
    const goBtn = screen.getByRole('button', { name: /go to position/i })
    fireEvent.click(goBtn)
    expect(screen.getByRole('alert')).toBeTruthy()
  })

  it('rejects partial numbers without losing the draft', () => {
    const onJump = vi.fn()
    wrap(<FilterBar {...makeProps({ onJump })} />)
    openJump()
    const jumpInput = screen.getByRole<HTMLInputElement>('textbox', { name: /jump to byte position/i })
    fireEvent.change(jumpInput, { target: { value: '1024oops' } })
    fireEvent.keyDown(jumpInput, { key: 'Enter' })
    expect(onJump).not.toHaveBeenCalled()
    expect(jumpInput.value).toBe('1024oops')
    expect(jumpInput.getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id)
  })

  it('jump input: valid number calls onJump', () => {
    const onJump = vi.fn()
    wrap(<FilterBar {...makeProps({ onJump })} />)
    openJump()
    const jumpInput = screen.getByRole('textbox', { name: /jump to byte position/i })
    fireEvent.change(jumpInput, { target: { value: '1024' } })
    const goBtn = screen.getByRole('button', { name: /go to position/i })
    fireEvent.click(goBtn)
    expect(onJump).toHaveBeenCalledWith(1024)
    expect(screen.queryByRole('alert')).toBeFalsy()
  })

  it('jump input: pressing Enter with valid number calls onJump', () => {
    const onJump = vi.fn()
    wrap(<FilterBar {...makeProps({ onJump })} />)
    openJump()
    const jumpInput = screen.getByRole('textbox', { name: /jump to byte position/i })
    fireEvent.change(jumpInput, { target: { value: '2048' } })
    fireEvent.keyDown(jumpInput, { key: 'Enter' })
    expect(onJump).toHaveBeenCalledWith(2048)
  })

  it('Go button is disabled when jump input is empty', () => {
    wrap(<FilterBar {...makeProps()} />)
    openJump()
    const goBtn = screen.getByRole('button', { name: /go to position/i }) as HTMLButtonElement
    expect(goBtn.disabled).toBe(true)
  })

  it('txnIds pills rendered with remove buttons', () => {
    const onRemoveTxn = vi.fn()
    wrap(<FilterBar {...makeProps({ txnIds: [42, 99], onRemoveTxn })} />)
    expect(screen.getByText('Transaction ID 42')).toBeTruthy()
    expect(screen.getByText('Transaction ID 99')).toBeTruthy()
    expect(screen.getByLabelText('Remove Transaction ID 42 filter')).toBeTruthy()
    expect(screen.getByLabelText('Remove Transaction ID 99 filter')).toBeTruthy()
  })

  it('onRemoveTxn called when pill remove button clicked', () => {
    const onRemoveTxn = vi.fn()
    wrap(<FilterBar {...makeProps({ txnIds: [42], onRemoveTxn })} />)
    const removeBtn = screen.getByLabelText('Remove Transaction ID 42 filter')
    fireEvent.click(removeBtn)
    expect(onRemoveTxn).toHaveBeenCalledWith(42)
  })

  it('no txn pills shown when txnIds is empty', () => {
    wrap(<FilterBar {...makeProps({ txnIds: [] })} />)
    expect(screen.queryByText(/Transaction ID/)).toBeFalsy()
  })

  it('onToggleGrouped called when segmented control changes from flat to grouped', () => {
    const onToggleGrouped = vi.fn()
    wrap(<FilterBar {...makeProps({ grouped: false, onToggleGrouped })} />)
    const groupedOption = screen.getByRole('radio', { name: /grouped/i })
    fireEvent.click(groupedOption)
    expect(onToggleGrouped).toHaveBeenCalled()
  })

  it('onToggleGrouped not called when same value selected', () => {
    const onToggleGrouped = vi.fn()
    wrap(<FilterBar {...makeProps({ grouped: false, onToggleGrouped })} />)
    const flatOption = screen.getByRole('radio', { name: /flat/i })
    fireEvent.click(flatOption)
    expect(onToggleGrouped).not.toHaveBeenCalled()
  })

  it('renders active filter pills for types, dbs, and tables with remove buttons', () => {
    const onChange = vi.fn()
    wrap(
      <FilterBar
        {...makeProps({
          filters: {
            ...emptyFilters,
            types: ['WRITE_ROWS_V2', 'UPDATE_ROWS_V2'],
            dbs: ['mydb'],
            tables: ['users'],
          },
          onChange,
        })}
      />,
    )
    expect(screen.getByText('db: mydb')).toBeTruthy()
    expect(screen.getByText('table: users')).toBeTruthy()
    expect(screen.getByLabelText('Remove WRITE_ROWS_V2 filter')).toBeTruthy()
    expect(screen.getByLabelText('Remove UPDATE_ROWS_V2 filter')).toBeTruthy()
    expect(screen.getByLabelText('Remove database mydb filter')).toBeTruthy()
    expect(screen.getByLabelText('Remove table users filter')).toBeTruthy()

    const removeTypeBtn = screen.getByLabelText('Remove WRITE_ROWS_V2 filter')
    fireEvent.click(removeTypeBtn)
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        types: ['UPDATE_ROWS_V2'],
      }),
    )
  })

  it('clear all button clears all active filters and transactions', () => {
    const onChange = vi.fn()
    const onRemoveTxn = vi.fn()
    wrap(
      <FilterBar
        {...makeProps({
          filters: {
            ...emptyFilters,
            types: ['WRITE_ROWS_V2'],
            dbs: ['mydb'],
          },
          txnIds: [42],
          onChange,
          onRemoveTxn,
        })}
      />,
    )
    const clearAllBtn = screen.getByRole('button', { name: /clear filters|clear all/i })
    fireEvent.click(clearAllBtn)
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({
        types: [],
        dbs: [],
        tables: [],
      }),
    )
    expect(onRemoveTxn).toHaveBeenCalledWith(42)
  })

  it('keeps the complete long table name available on its remove button', () => {
    const name = 'binlog_partition_' + 'X'.repeat(39)
    const onChange = vi.fn()
    wrap(<FilterBar {...makeProps({ onChange, filters: { ...emptyFilters, tables: [name, 'types_all'] } })} />)
    const remove = screen.getByRole('button', { name: `Remove table ${name} filter` })
    expect(remove.querySelector('[title]')?.getAttribute('title')).toBe(name)
    fireEvent.click(remove)
    expect(onChange).toHaveBeenCalledWith({ ...emptyFilters, tables: ['types_all'] })
  })

  it('emptyFilters has expected shape', () => {
    expect(emptyFilters).toEqual({
      types: [],
      dbs: [],
      tables: [],
      q: '',
      from_pos: 0,
      to_pos: 0,
    })
  })
})
