import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import HelpView from './HelpView'

describe('HelpView', () => {
  it('includes recovery guidance for failed requests', () => {
    render(<HelpView opened onClose={vi.fn()} onCustomize={vi.fn()} initialTopic="missing" />)
    expect(screen.getByRole('heading', { name: 'Data failed to load' })).toBeTruthy()
    expect(screen.getByText(/failed request does not mean the file is empty/i)).toBeTruthy()
  })
  it('finds guidance across all topics and clears search before dismissing on Escape', async () => {
    const onClose = vi.fn()
    render(<HelpView opened onClose={onClose} onCustomize={vi.fn()} />)
    const search = screen.getByRole('searchbox', { name: 'Search Help' })
    fireEvent.change(search, { target: { value: 'table map' } })
    fireEvent.click(screen.getByRole('button', { name: /table maps.*missing results/i }))
    expect(screen.getByRole('heading', { name: /missing table maps/i })).toBeTruthy()
    fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' })
    expect((search as HTMLInputElement).value).toBe('')
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('keeps the query when returning from customization for a found command', async () => {
    const onCustomize = vi.fn()
    const props = { onClose: vi.fn(), onCustomize }
    const view = render(<HelpView opened {...props} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'next event' } })
    fireEvent.click(screen.getByRole('button', { name: /select next event.*keyboard shortcuts/i }))
    fireEvent.click(screen.getByRole('button', { name: 'Customize shortcuts' }))
    expect(onCustomize).toHaveBeenCalledWith('next-event')
    view.rerender(<HelpView opened={false} {...props} />)
    view.rerender(<HelpView opened {...props} />)
    await waitFor(() => expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('next event'))
  })

  it('customizes the single matching command directly from search', () => {
    const onCustomize = vi.fn()
    render(<HelpView opened onClose={vi.fn()} onCustomize={onCustomize} />)
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'next event' } })
    fireEvent.click(screen.getByRole('button', { name: 'Customize shortcuts' }))
    expect(onCustomize).toHaveBeenCalledWith('next-event')
  })
})
