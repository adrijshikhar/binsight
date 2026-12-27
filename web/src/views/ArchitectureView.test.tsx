import { describe, it, expect, vi } from 'vitest'
import React from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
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

  it('shows the decoder path and returns from the overview to adapter settings', async () => {
    const onOpenSettings = vi.fn()
    wrap(<ArchitectureView onOpenSettings={onOpenSettings} />)
    expect(screen.getByRole('heading', { name: 'How events reach the inspector' })).toBeTruthy()
    expect(screen.getByRole('table', { name: 'Decoder capabilities' })).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'Adapters & roles' }))
    expect(onOpenSettings).toHaveBeenCalledOnce()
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
    expect(screen.getByText('Event Sources')).toBeTruthy()
    expect(screen.getByText('The Only Contract Core Knows')).toBeTruthy()
    expect(screen.getByText('Adapters (2 shipped · 1 planned)')).toBeTruthy()
    expect(screen.getByText('Core (Go binary)')).toBeTruthy()
    expect(screen.getByText('Web UI (React + TS · go:embed · localhost)')).toBeTruthy()
  })

  it('focuses and aligns the destination heading', async () => {
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView
    wrap(<ArchitectureView />)
    await userEvent.click(screen.getByRole('link', { name: 'Adapters' }))
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Adapters (2 shipped · 1 planned)' }))
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
  })

  it('updates the current section when scrolling without moving focus', async () => {
    const { container } = wrap(
      <div style={{ overflowY: 'auto', height: 200 }}>
        <ArchitectureView />
      </div>,
    )
    const scroller = container.firstElementChild as HTMLElement
    Object.defineProperties(scroller, {
      clientHeight: { configurable: true, value: 200 },
      scrollHeight: { configurable: true, value: 1000 },
      scrollTop: { configurable: true, writable: true, value: 800 },
    })
    const link = screen.getByRole('link', { name: 'Adapters' })
    link.focus()
    const sections = container.querySelectorAll<HTMLElement>('.architecture-sections > section[id]')
    sections.forEach((section, index) => {
      vi.spyOn(section, 'getBoundingClientRect').mockReturnValue({ top: index * 100 - 250 } as DOMRect)
    })
    scroller.scrollTop = 300
    fireEvent.scroll(scroller)
    expect(screen.getByRole('link', { name: 'Decoder contract' }).getAttribute('aria-current')).toBe('location')
    scroller.scrollTop = 800
    fireEvent.scroll(scroller)
    expect(screen.getByRole('link', { name: 'Web UI' }).getAttribute('aria-current')).toBe('location')
    expect(document.activeElement).toBe(link)
  })

  it('renders adapter names', () => {
    wrap(<ArchitectureView onClose={() => {}} />)
    expect(screen.getByRole('row', { name: /go-mysql built in/i })).toBeTruthy()
    expect(screen.getByRole('row', { name: /mysqlbinlog external/i })).toBeTruthy()
    expect(screen.getByRole('row', { name: /connector-java planned/i })).toBeTruthy()
  })

  it('uses scoped layout hooks for layers and code blocks', () => {
    const { container } = wrap(<ArchitectureView onClose={() => {}} />)
    expect(container.querySelector('.architecture-content')).toBeTruthy()
    expect(container.querySelectorAll('.architecture-layer')).toHaveLength(5)
    expect(container.querySelectorAll('.architecture-pre').length).toBeGreaterThan(0)
  })
})
