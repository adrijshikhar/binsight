import { describe, it, expect } from 'vitest'
import React from 'react'
import { render, screen } from '@testing-library/react'
import DiffView, { RowImages } from './DiffView'
import type { DiffResult } from '../lib/types'
import mysql8Diff from './diff-mysql8-1547.json'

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
    adapters: ['go-mysql', 'mysqlbinlog'],
    fields: [],
    errors: {},
    timing_ms: { 'go-mysql': 1, mysqlbinlog: 2 },
    disagreement_count: 0,
    ...overrides,
  }
}

describe('DiffView', () => {
  it('does not claim agreement without comparable fields', () => {
    wrap(<DiffView diff={makeDiff()} />)
    expect(screen.queryByText(/all adapters agree/i)).toBeNull()
    expect(screen.getAllByText(/no comparison/i).length).toBeGreaterThan(0)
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
          values: { 'go-mysql': 'foo', mysqlbinlog: 'bar' },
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
          values: { 'go-mysql': 'first_val', mysqlbinlog: 'other_val' },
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
          values: { 'go-mysql': 'first_val', mysqlbinlog: 'other_val' },
        },
      ],
    })
    const { container } = wrap(<DiffView diff={diff} />)
    const changedCells = container.querySelectorAll('[data-change="modified"]')
    expect(changedCells).toHaveLength(2)
    expect(changedCells[0].textContent).toBe('first_val')
    expect(changedCells[1].textContent).toBe('other_val')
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
          values: { 'go-mysql': 'same', mysqlbinlog: 'same' },
        },
      ],
    })
    const { container } = wrap(<DiffView diff={diff} />)
    const agreeCells = container.querySelectorAll('[data-status="agreement"]')
    expect(agreeCells.length).toBeGreaterThan(0)
    expect(screen.getByText(/all adapters agree/i)).toBeTruthy()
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
          values: { 'go-mysql': 'users', mysqlbinlog: 'users' },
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

  it('distinguishes partial coverage and informational differences from agreement', () => {
    const { container } = wrap(<DiffView diff={makeDiff({ fields: [
      { name: 'decoded.rows', agree: true, partial: true, severity: 'decoded', values: { 'go-mysql': '[1]' } },
      { name: 'confidence', agree: false, partial: false, severity: 'info', values: { 'go-mysql': 'full', mysqlbinlog: 'partial' } },
    ] })} />)
    expect(container.querySelector('[data-status="partial"]')?.textContent).toMatch(/partial/i)
    expect(container.querySelector('[data-status="information"]')?.textContent).toMatch(/information/i)
    expect(screen.queryByText(/all adapters agree/i)).toBeNull()
  })

  it('shows both values from the MySQL 8 sample row disagreement at offset 1547', () => {
    const { container } = wrap(<DiffView diff={mysql8Diff as DiffResult} />)
    expect(screen.getByRole('region', { name: 'Adapter comparison' }).getAttribute('tabindex')).toBe('0')
    expect(screen.getByText('1 disagreement(s)')).toBeTruthy()
    const cells = container.querySelectorAll('[data-change="modified"]')
    expect(cells).toHaveLength(2)
    expect(cells[0].textContent).toContain('18446744073709551615')
    expect(cells[1].textContent).toContain('-1 (18446744073709551615)')
    expect(container.querySelector('[data-status="information"]')?.textContent).toContain('Informational')
  })

  it('identifies header disagreements separately from decoded disagreements', () => {
    const { container } = wrap(<DiffView diff={makeDiff({ disagreement_count: 1, fields: [
      { name: 'header.size', agree: false, severity: 'header', values: { 'go-mysql': '10', mysqlbinlog: '11' } },
    ] })} />)
    expect(container.querySelector('[data-status="disagreement"]')?.textContent).toContain('header')
    expect(container.querySelectorAll('[data-severity="header"]')).toHaveLength(2)
  })

  it.each([1, 2])('does not claim agreement when %i adapter(s) fail', (count) => {
    const errors: Record<string, string> = count === 1 ? { mysqlbinlog: 'failed' } : { mysqlbinlog: 'failed', 'go-mysql': 'failed' }
    wrap(<DiffView diff={makeDiff({ errors, fields: count === 1 ? [
      { name: 'header.pos', agree: true, severity: 'header', values: { 'go-mysql': '1547' } },
    ] : [] })} />)
    expect(screen.queryByText(/all adapters agree/i)).toBeNull()
    expect(screen.getAllByText(/no comparison/i).length).toBeGreaterThan(0)
  })
})
