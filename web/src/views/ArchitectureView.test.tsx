import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ArchitectureView from './ArchitectureView'

function wrap(ui: React.ReactElement) {
  return render(ui)
}

describe('ArchitectureView', () => {
  it('renders the architecture title', () => {
    wrap(<ArchitectureView onClose={() => {}} />)
    expect(screen.getByText(/- Pluggable Decoder Architecture/)).toBeTruthy()
  })

  it('renders the subtitle', () => {
    wrap(<ArchitectureView onClose={() => {}} />)
    expect(screen.getByText(/Go core · no privileged library · adapters behind one interface/)).toBeTruthy()
  })

  it('fires onClose when the close button is clicked', async () => {
    const onClose = vi.fn()
    wrap(<ArchitectureView onClose={onClose} />)
    const btn = screen.getByRole('button', { name: /close architecture view/i })
    await userEvent.click(btn)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('renders all layer headings', () => {
    wrap(<ArchitectureView onClose={() => {}} />)
    expect(screen.getByText('Event sources')).toBeTruthy()
    expect(screen.getByText('The only contract core knows')).toBeTruthy()
    expect(screen.getByText('Adapters (2 shipped · 1 planned)')).toBeTruthy()
    expect(screen.getByText('Core (Go binary)')).toBeTruthy()
    expect(screen.getByText('Web UI (React + TS · go:embed · localhost)')).toBeTruthy()
  })

  it('renders adapter names', () => {
    wrap(<ArchitectureView onClose={() => {}} />)
    expect(screen.getByText('go-mysql')).toBeTruthy()
    expect(screen.getByText('mysqlbinlog')).toBeTruthy()
    expect(screen.getByText('connector-java')).toBeTruthy()
  })

  it('exposes named keyboard-scrollable code wells and real section targets', () => {
    wrap(<ArchitectureView />)
    for (const name of ['Decoder interface', 'Capabilities', 'Adapter roles']) {
      expect(screen.getByRole('region', { name }).getAttribute('tabindex')).toBe('0')
    }
    for (const link of screen.getAllByRole('link')) {
      expect(document.querySelector(link.getAttribute('href')!)?.getAttribute('tabindex')).toBe('-1')
    }
  })

  it('uses scoped layout hooks for layers and code blocks', () => {
    const { container } = wrap(<ArchitectureView onClose={() => {}} />)
    expect(container.querySelector('.architecture-content')).toBeTruthy()
    expect(container.querySelectorAll('.architecture-layer')).toHaveLength(5)
    expect(container.querySelectorAll('.architecture-pre').length).toBeGreaterThan(0)
  })

})
