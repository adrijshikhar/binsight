import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { render, screen, fireEvent, within } from '@testing-library/react'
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

    // Others fall back to neutral muted-foreground
    expect(colorFor('ROTATE')).toBe('var(--muted-foreground)')
    expect(colorFor('FORMAT_DESCRIPTION')).toBe('var(--muted-foreground)')
    expect(colorFor('TABLE_MAP')).toBe('var(--muted-foreground)')
    expect(colorFor('UNKNOWN_TYPE')).toBe('var(--muted-foreground)')
  })
})

describe('MetricsCharts rendering', () => {
  it('summarizes a single recorded timestamp and exposes keyboard type drill-down', () => {
    const open = vi.fn()
    render(
      <MetricsCharts
        series={[{ t: 1700000000, count: 3, bytes: 512, dml: 0, query: 3, other: 0, by_type: { QUERY: 3 } }]}
        byType={[{ type_name: 'QUERY', events: 3, bytes: 512 }]}
        onOpenType={open}
      />,
    )
    expect(screen.getByText(/3 events · 512 B/)).toBeTruthy()
    expect(screen.queryByText('Events over time')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Open QUERY events/ }))
    expect(open).toHaveBeenCalledWith('QUERY')
  })

  it('provides a keyboard-operable toggle for multi-bucket series', () => {
    const bucket = { t: 1700000000, count: 1, bytes: 32, dml: 0, query: 1, other: 0, by_type: { QUERY: 1 } }
    render(
      <MetricsCharts
        series={[bucket, { ...bucket, t: bucket.t + 10 }]}
        byType={[{ type_name: 'QUERY', events: 2, bytes: 64 }]}
        onOpenType={vi.fn()}
      />,
    )
    const toggle = screen.getByRole('button', { name: 'QUERY series' })
    expect(toggle.getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-pressed')).toBe('false')
  })

  it('keeps type counts in a compact activity data column', () => {
    render(
      <MetricsCharts
        series={[{ t: 1700000000, count: 3, bytes: 512, dml: 0, query: 3, other: 0, by_type: { QUERY: 3 } }]}
        byType={[{ type_name: 'QUERY', events: 3, bytes: 512 }]}
        onOpenType={vi.fn()}
      />,
    )
    expect(screen.getByRole('columnheader', { name: 'Type counts' })).toBeTruthy()
    expect(screen.getByText('QUERY: 3')).toBeTruthy()
  })
  it('shows the event type and byte total as one compact readout', () => {
    render(
      <ChartTooltip active bytes label="DELETE_ROWS_V1" payload={[{ name: 'bytes', dataKey: 'bytes', value: 61 }]} />,
    )
    expect(within(screen.getByText('DELETE_ROWS_V1').parentElement!).getByText('61 B')).toBeTruthy()
    expect(screen.queryByText('bytes', { exact: true })).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })

  it('keeps the time and separate counts in a multi-series readout', () => {
    render(
      <ChartTooltip
        active
        time
        label={1700000000}
        payload={[
          { name: 'QUERY', dataKey: 'QUERY', value: 1000 },
          { name: 'XID', dataKey: 'XID', value: 2 },
        ]}
      />,
    )
    expect(screen.getByText('22:13:20 UTC')).toBeTruthy()
    expect(screen.getByText('QUERY').parentElement?.textContent).toContain((1000).toLocaleString())
    expect(screen.getByText('XID').parentElement?.textContent).toContain('2')
    expect(screen.queryByRole('table')).toBeNull()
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
    expect(screen.getByText('Events over time')).toBeTruthy()
    expect(screen.getByText('Bytes per bucket')).toBeTruthy()
    expect(screen.queryByText('bytes/sec over time')).toBeNull()
    expect(screen.getByRole('table', { name: 'Activity data' })).toBeTruthy()
    expect(screen.getByText('Bytes by type')).toBeTruthy()
    expect(screen.getByText('Event types over time')).toBeTruthy()
  })
})
