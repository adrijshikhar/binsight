import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import DiffView, { RowImages } from './DiffView'
import type { DiffResult } from '../lib/types'

// jsdom doesn't implement matchMedia - Mantine's color-scheme hook needs it.
Object.defineProperty(window, 'matchMedia', {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  }),
})

function wrap(ui: React.ReactElement) {
  return render(<div data-theme="dark">{ui}</div>)
}

function makeDiff(overrides: Partial<DiffResult> = {}): DiffResult {
  return {
    pos: 100,
    adapters: ['gomysql', 'mysqlbinlog'],
    fields: [],
    errors: {},
    timing_ms: { gomysql: 1, mysqlbinlog: 2 },
    disagreement_count: 0,
    ...overrides,
  }
}

describe('DiffView', () => {
  it.each(['', 'Missing', '  SELECT 1\n  '])('copies only supplied SQL from a partial agreement (%j)', async (sql) => {
    const user = userEvent.setup()
    const write = vi.spyOn(navigator.clipboard, 'writeText')
    wrap(
      <DiffView
        diff={makeDiff({
          fields: [
            {
              name: 'decoded.sql',
              agree: true,
              partial: true,
              severity: 'decoded',
              values: { gomysql: sql },
            },
          ],
        })}
      />,
    )
    expect(screen.getByText('Partial')).toBeTruthy()
    expect(within(screen.getByText('decoded.sql').closest('tr')!).getAllByRole('button')).toHaveLength(1)
    expect(screen.queryByRole('button', { name: 'Copy mysqlbinlog SQL' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Copy gomysql SQL' }))
    expect(write).toHaveBeenCalledWith(sql)
    write.mockRestore()
  })
  it('labels decoder confidence as advisory and reserves conflict markers for counted disagreements', () => {
    const { container } = wrap(
      <DiffView
        diff={makeDiff({
          disagreement_count: 1,
          fields: [
            { name: 'confidence', agree: false, severity: 'info', values: { gomysql: 'full', mysqlbinlog: 'partial' } },
            { name: 'decoded.rows', agree: false, severity: 'decoded', values: { gomysql: 'x', mysqlbinlog: 'y' } },
          ],
        })}
      />,
    )
    const advisory = screen.getByText('Advisory').closest('tr')!
    expect(within(advisory).getByLabelText('Advisory')).toBeTruthy()
    expect(advisory.querySelector('[data-change]')).toBeNull()
    expect(container.querySelectorAll('[data-status="disagreement"]')).toHaveLength(1)
  })
  it('expands long row JSON with exact evidence and original copy values', () => {
    const raw = `[null,"NULL",900719925474099312345,{"text":"${'x'.repeat(140)}"}]`
    const { container } = wrap(
      <DiffView
        diff={makeDiff({
          adapters: ['alpha', 'beta'],
          fields: [{ name: 'decoded.rows', agree: false, severity: 'decoded', values: { alpha: raw } }],
        })}
      />,
    )
    const button = screen.getByRole('button', { name: 'View structured rows' })
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(container.querySelector('.inspector-structured-sources')).toBeNull()
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    expect(button.textContent).toBe('Hide structured rows')
    const disclosure = container.querySelector('.inspector-structured-sources')!
    expect(disclosure.id).toBe(button.getAttribute('aria-controls'))
    expect(disclosure.querySelector('pre')?.textContent).toContain('900719925474099312345')
    expect(disclosure.querySelector('pre')?.textContent).toContain('"NULL"')
    expect(disclosure.querySelector('pre')?.textContent).toContain('null')
    expect(screen.getByRole('button', { name: 'Copy alpha rows' })).toBeTruthy()
    expect(container.textContent).toContain('Missing')
  })
  it('aligns row images by one-based field and copies exact adapter evidence', async () => {
    const user = userEvent.setup()
    const clipboard = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined)
    const raw = ' [ { "before": [null,900719925474099312345], "after": [1] } ] '
    wrap(
      <DiffView
        diff={makeDiff({
          adapters: ['alpha', 'beta'],
          fields: [
            {
              name: 'decoded.rows',
              agree: false,
              severity: 'decoded',
              values: {
                alpha: raw,
                beta: '[{"before":["NULL"],"after":[1]}]',
              },
            },
          ],
        })}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'View structured rows' }))
    const before = screen.getByRole('table', { name: 'Row 1 · Structured comparison' })
    const first = within(before).getByRole('row', { name: /^1 · Before/ })
    const second = within(before).getByRole('row', { name: /^2 · Before/ })
    expect(within(first).getByRole('rowheader').textContent).toContain('1 · Before')
    expect(within(first).getByText('null')).toBeTruthy()
    expect(within(first).getByText('"NULL"')).toBeTruthy()
    expect(within(second).getByText('900719925474099312345')).toBeTruthy()
    expect(within(second).getByText('Missing')).toBeTruthy()
    expect(within(before).getByRole('row', { name: /^1 · After/ })).toBeTruthy()
    await user.click(screen.getByRole('button', { name: 'Copy alpha rows' }))
    expect(clipboard).toHaveBeenCalledWith(raw)
  })

  it('pairs fields, pages six at a time, and distinguishes mutation from decoder disagreement', async () => {
    const user = userEvent.setup()
    const before = [11, ...Array(16).fill(null)]
    const after = before.map((value, i) => (i === 4 ? '0.0000' : value))
    const oracle = { before, after }
    const alternate = {
      before: before.map((value) => (value === null ? 'NULL' : String(value))),
      after: after.map((value) => (value === null ? 'NULL' : String(value))),
    }
    const nextRow = { after: ['second row'] }
    const fixture = (pos: number) =>
      makeDiff({
        pos,
        adapters: ['alpha', 'beta'],
        fields: [
          {
            name: 'decoded.rows',
            agree: false,
            severity: 'decoded',
            values: {
              alpha: JSON.stringify([oracle, nextRow]),
              beta: JSON.stringify([alternate, nextRow]),
            },
          },
        ],
      })
    const { rerender } = wrap(<DiffView diff={fixture(4791)} />)
    await user.click(screen.getByRole('button', { name: 'View structured rows' }))
    expect(screen.getByText('Fields 1–6 of 17')).toBeTruthy()
    expect(screen.getByText('≠ Decoder disagreement')).toBeTruthy()
    const first = screen.getByRole('row', { name: /^1 · After/ })
    expect(first.hasAttribute('data-decoder-disagreement')).toBe(true)
    expect(first.querySelector('[data-field-mutation]')).toBeNull()
    const changed = screen.getByRole('row', { name: /^5 · After/ })
    expect(within(changed).getAllByText('"0.0000"')).toHaveLength(2)
    expect(changed.querySelectorAll('[data-field-mutation]')).toHaveLength(2)
    expect(changed.hasAttribute('data-decoder-disagreement')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Next fields' }))
    expect(screen.getByText('Fields 7–12 of 17')).toBeTruthy()
    await user.keyboard('{Enter}')
    expect(screen.getByText('Fields 13–17 of 17')).toBeTruthy()
    expect(screen.getByRole('row', { name: /^17 · After/ })).toBeTruthy()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Previous fields' }))
    await user.click(screen.getByRole('button', { name: 'Next row' }))
    expect(screen.queryByText(/Fields .* of 17/)).toBeNull()
    expect(screen.queryByText('≠ Decoder disagreement')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Previous row' }))
    expect(screen.getByText('Fields 1–6 of 17')).toBeTruthy()
    rerender(<DiffView diff={fixture(5212)} />)
    await user.click(screen.getByRole('button', { name: 'View structured rows' }))
    expect(screen.getByText('Fields 1–6 of 17')).toBeTruthy()
  })

  it('shows raw source when a decoder returns empty or malformed row images', async () => {
    const user = userEvent.setup()
    wrap(
      <DiffView
        diff={makeDiff({
          adapters: ['alpha', 'beta'],
          fields: [
            {
              name: 'decoded.rows',
              agree: false,
              severity: 'decoded',
              values: { alpha: '[{"before":[]}]', beta: '[broken' },
            },
          ],
        })}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'View structured rows' }))
    expect(screen.getByText('[{"before":[]}]')).toBeTruthy()
    expect(screen.getByText('[broken')).toBeTruthy()
    expect(screen.queryByRole('table', { name: 'Row 1 · Before' })).toBeNull()
  })
  it('groups only repeated unchanged NULL pairs and exposes removed values', () => {
    const { rerender } = render(
      <RowImages rows={[{ before: [null, null, 'value'], after: [null, null, 'value'] }]} colTypes={[]} />,
    )
    expect(screen.queryByText('NULL')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Show 2 columns with NULL values/ }))
    expect(screen.getAllByText('NULL')).toHaveLength(4)
    rerender(<RowImages rows={[{ before: ['old'], after: undefined }]} colTypes={[]} />)
    expect(screen.getByText('Removed')).toBeTruthy()
  })
  it('renders long changed values as recoverable evidence rather than a nowrap badge', () => {
    const value = 'x'.repeat(2000)
    const { container } = wrap(
      <DiffView
        diff={makeDiff({
          adapters: ['go-mysql', 'mysqlbinlog'],
          disagreement_count: 1,
          fields: [
            {
              name: 'decoded.rows',
              agree: false,
              severity: 'decoded',
              values: { 'go-mysql': 'before', mysqlbinlog: value },
            },
          ],
        })}
      />,
    )
    const cell = container.querySelector('[data-change="modified"]')!
    expect(cell.textContent).toBe(value)
    expect(cell.querySelector('[data-slot="badge"]')).toBeNull()
    expect(cell.querySelector('.inspector-value')).toBeTruthy()
  })
  it('marks removed and added SQL from available sources without changing copy values', () => {
    const { container } = wrap(
      <DiffView
        diff={makeDiff({
          disagreement_count: 1,
          adapters: ['alpha', 'beta'],
          fields: [
            {
              name: 'decoded.sql',
              agree: false,
              partial: false,
              severity: 'decoded',
              values: { alpha: ' SELECT old suffix', beta: ' SELECT new suffix' },
            },
          ],
        })}
      />,
    )
    expect(Array.from(container.querySelectorAll('mark')).map((mark) => mark.textContent)).toEqual(['old', 'new'])
    expect(screen.getByRole('button', { name: 'Copy alpha SQL' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Copy beta SQL' })).toBeTruthy()
  })
  it('returns focus to previous on the last row-image page', () => {
    render(<RowImages rows={Array.from({ length: 120 }, () => ({ after: [1] }))} colTypes={[]} />)
    fireEvent.click(screen.getByRole('button', { name: 'Next row images' }))
    fireEvent.click(screen.getByRole('button', { name: 'Next row images' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Previous row images' }))
  })
  it('does not claim agreement without comparable fields', () => {
    wrap(<DiffView diff={makeDiff()} />)
    expect(screen.queryByText(/all adapters agree/i)).toBeNull()
    expect(screen.getByText(/no comparison/i)).toBeTruthy()
  })

  it('highlights only the differing SQL substring without changing source text', () => {
    const { container } = wrap(
      <DiffView
        diff={makeDiff({
          disagreement_count: 1,
          fields: [
            {
              name: 'decoded.sql',
              agree: false,
              partial: false,
              severity: 'decoded',
              values: { gomysql: ' SELECT 10', mysqlbinlog: ' SELECT 11' },
            },
          ],
        })}
      />,
    )
    expect(Array.from(container.querySelectorAll('mark')).map((mark) => mark.textContent)).toEqual(['0', '1'])
    expect(container.textContent).toContain(' SELECT 11')
  })

  it('distinguishes null, missing and literal NULL in row evidence', () => {
    render(<RowImages rows={[{ before: [null, 'NULL'], after: [undefined, 'NULL'] }]} colTypes={[]} />)
    expect(screen.getByText('NULL')).toBeTruthy()
    expect(screen.getByText('Missing')).toBeTruthy()
    expect(screen.getAllByText('"NULL"')).toHaveLength(2)
  })

  it('shows disagreement count when disagreements exist', () => {
    const diff = makeDiff({
      disagreement_count: 1,
      fields: [
        {
          name: 'decoded.table',
          agree: false,
          partial: false,
          severity: 'decoded',
          values: { gomysql: 'foo', mysqlbinlog: 'bar' },
        },
      ],
    })
    wrap(<DiffView diff={diff} />)
    expect(screen.getByText(/1 disagreement/i)).toBeTruthy()
  })

  it('disagree row carries the disagree data state', () => {
    const diff = makeDiff({
      disagreement_count: 1,
      fields: [
        {
          name: 'decoded.table',
          agree: false,
          partial: false,
          severity: 'decoded',
          values: { gomysql: 'oracle_val', mysqlbinlog: 'other_val' },
        },
      ],
    })
    const { container } = wrap(<DiffView diff={diff} />)
    // At least one cell should carry a class that includes "disagree" (CSS Modules mangles names)
    const disagreeCells = container.querySelectorAll('[data-status="disagreement"]')
    expect(disagreeCells.length).toBeGreaterThan(0)
  })

  it('changed value cell carries modified data state on a disagree row', () => {
    const diff = makeDiff({
      disagreement_count: 1,
      fields: [
        {
          name: 'decoded.table',
          agree: false,
          partial: false,
          severity: 'decoded',
          values: { gomysql: 'oracle_val', mysqlbinlog: 'other_val' },
        },
      ],
    })
    const { container } = wrap(<DiffView diff={diff} />)
    // The non-oracle value should be in a cell with modified data state
    const changedCells = container.querySelectorAll('[data-change="modified"]')
    expect(changedCells.length).toBeGreaterThan(0)
    // It should display the differing value
    expect(changedCells[0].textContent).toBe('other_val')
  })

  it('agree row carries the agree data state and no modified data state', () => {
    const diff = makeDiff({
      disagreement_count: 0,
      fields: [
        {
          name: 'decoded.table',
          agree: true,
          partial: false,
          severity: 'decoded',
          values: { gomysql: 'same', mysqlbinlog: 'same' },
        },
      ],
    })
    const { container } = wrap(<DiffView diff={diff} />)
    const agreeCells = container.querySelectorAll('[data-status="agreement"]')
    expect(agreeCells.length).toBeGreaterThan(0)
    const changedCells = container.querySelectorAll('[data-change="modified"]')
    expect(changedCells.length).toBe(0)
  })

  it('does NOT render "all adapters agree" when adapter errors exist', () => {
    const diff = makeDiff({
      disagreement_count: 0,
      errors: { mysqlbinlog: 'mysqlbinlog exited: exit status 1' },
    })
    wrap(<DiffView diff={diff} />)
    expect(screen.queryByText(/all adapters agree/i)).toBeNull()
    expect(screen.getByText(/1 adapter error/i)).toBeTruthy()
    expect(screen.getByText(/mysqlbinlog: mysqlbinlog exited: exit status 1/i)).toBeTruthy()
  })

  it('marks agreement with data-status="agreement" and row additions with data-change="added"', () => {
    const diff = makeDiff({
      disagreement_count: 0,
      fields: [
        {
          name: 'decoded.table',
          agree: true,
          partial: false,
          severity: 'decoded',
          values: { gomysql: 'users', mysqlbinlog: 'users' },
        },
      ],
    })
    const { container: diffContainer } = wrap(<DiffView diff={diff} />)
    const agreement = diffContainer.querySelector('[data-status="agreement"]')
    expect(agreement).toBeTruthy()
    expect(agreement?.getAttribute('data-status')).toBe('agreement')

    // Test RowImages addition
    const { container: rowContainer } = render(
      <RowImages rows={[{ before: undefined, after: ['new_row_val'] }]} colTypes={['VARCHAR']} />,
    )
    const addition = rowContainer.querySelector('[data-change="added"]')
    expect(addition).toBeTruthy()
    expect(addition?.getAttribute('data-change')).toBe('added')
  })
})
