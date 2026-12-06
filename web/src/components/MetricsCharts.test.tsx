import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import MetricsCharts, { colorFor, ChartTooltip } from './MetricsCharts'
import type { Bucket, TypeBytes } from '../lib/types'

describe('MetricsCharts color mapping', () => {
  it('maps event types to semantic theme variables', () => {
    // Write events must be data-insert
    expect(colorFor('WRITE_ROWS_V1')).toBe('var(--data-insert)')
    expect(colorFor('WRITE_ROWS_V2')).toBe('var(--data-insert)')

    // Update events must be data-update
    expect(colorFor('UPDATE_ROWS_V1')).toBe('var(--data-update)')
    expect(colorFor('UPDATE_ROWS_V2')).toBe('var(--data-update)')

    // Delete events must be data-delete
    expect(colorFor('DELETE_ROWS_V1')).toBe('var(--data-delete)')
    expect(colorFor('DELETE_ROWS_V2')).toBe('var(--data-delete)')

    // Query events must be data-query
    expect(colorFor('QUERY')).toBe('var(--data-query)')
    expect(colorFor('CREATE')).toBe('var(--data-query)')
    expect(colorFor('ALTER')).toBe('var(--data-query)')
    expect(colorFor('DROP')).toBe('var(--data-delete)')
    expect(colorFor('TRUNCATE')).toBe('var(--data-update)')

    // Others fall back to neutral muted-foreground
    expect(colorFor('ROTATE')).toBe('var(--muted-foreground)')
    expect(colorFor('FORMAT_DESCRIPTION')).toBe('var(--muted-foreground)')
    expect(colorFor('TABLE_MAP')).toBe('var(--muted-foreground)')
    expect(colorFor('UNKNOWN_TYPE')).toBe('var(--muted-foreground)')
  })
})

describe('MetricsCharts rendering', () => {
  it('formats tooltip byte values and preserves the category label', () => {
    render(<ChartTooltip active bytes label="QUERY" payload={[{ name: 'bytes', dataKey: 'bytes', value: 1024 }]} />)
    expect(screen.getByText('QUERY')).toBeTruthy()
    expect(screen.getByText('1.0 KB')).toBeTruthy()
  })

  it('shows the bucket byte sum and its timestamp in the selected clock', () => {
    render(<ChartTooltip active bytes time timezone="utc" label={1704067200} payload={[{ name: 'bytes', dataKey: 'bytes', value: 2000 }]} />)
    expect(screen.getByText('2.0 KB')).toBeTruthy()
    expect(screen.getByText(new Intl.DateTimeFormat(undefined, { dateStyle: 'short', timeStyle: 'medium', timeZone: 'UTC' }).format(1704067200000))).toBeTruthy()
  })

  it('omits zero-count stack entries without hiding zero values in other charts', () => {
    const payload = [
      { name: 'QUERY', dataKey: 'QUERY', value: 0 },
      { name: 'XID', dataKey: 'XID', value: 2 },
    ]
    const { rerender } = render(<ChartTooltip active positiveOnly payload={payload} />)
    expect(screen.queryByText('QUERY')).toBeNull()
    expect(screen.getByText('XID')).toBeTruthy()
    rerender(<ChartTooltip active payload={payload} />)
    expect(screen.getByText('QUERY')).toBeTruthy()
  })

  it('renders empty message when series is empty', () => {
    render(<MetricsCharts series={[]} byType={[]} onOpenType={vi.fn()} />)
    expect(screen.getByText('no event activity to chart')).toBeTruthy()
  })

  it('renders loading state', () => {
    const { container } = render(<MetricsCharts series={[]} byType={[]} onOpenType={vi.fn()} loading />)
    expect(container.querySelectorAll('[aria-busy="true"]').length).toBeGreaterThan(0)
  })

  it('renders error alert and retry button', () => {
    const onRetry = vi.fn()
    render(<MetricsCharts series={[]} byType={[]} onOpenType={vi.fn()} error="Network timeout" onRetry={onRetry} />)
    expect(screen.getByRole('alert')).toBeTruthy()
    expect(screen.getByText(/Network timeout/)).toBeTruthy()
    const retryBtn = screen.getByRole('button', { name: /retry/i })
    fireEvent.click(retryBtn)
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('renders chart regions for populated series', () => {
    const mockSeries: Bucket[] = [
      { t: 1700000000, count: 10, bytes: 1024, dml: 10, query: 0, other: 0, by_type: { WRITE_ROWS_V2: 10 } },
      { t: 1700000010, count: 5, bytes: 512, dml: 5, query: 0, other: 0, by_type: { WRITE_ROWS_V2: 5 } },
    ]
    const mockByType: TypeBytes[] = [{ type_name: 'WRITE_ROWS_V2', events: 15, bytes: 1536 }]

    const { container } = render(<MetricsCharts series={mockSeries} byType={mockByType} onOpenType={vi.fn()} />)

    // Chart panels exist with proper accessible roles/labels
    const chartImgs = container.querySelectorAll('[role="img"]')
    expect(chartImgs.length).toBe(4)
    expect(screen.getByText('events over time')).toBeTruthy()
    expect(screen.getByText('bytes per time bucket')).toBeTruthy()
    expect(screen.getByText('bytes by type')).toBeTruthy()
    expect(screen.getByText('event types over time')).toBeTruthy()
  })

  it('provides keyboard-operable series and type actions outside the charts', () => {
    const onOpenType = vi.fn()
    render(<MetricsCharts series={[{ t: 1, count: 1, bytes: 42, dml: 1, query: 0, other: 0, by_type: { WRITE_ROWS_V2: 1 } }]} byType={[{ type_name: 'WRITE_ROWS_V2', events: 1, bytes: 42 }]} onOpenType={onOpenType} />)
    const toggle = screen.getByRole('button', { name: /WRITE_ROWS_V2 series/i })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByText('Event type data and actions'))
    fireEvent.click(screen.getByRole('button', { name: /open WRITE_ROWS_V2 events/i }))
    expect(onOpenType).toHaveBeenCalledWith('WRITE_ROWS_V2')
  })
})
