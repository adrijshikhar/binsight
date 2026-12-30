import { act, renderHook, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { api } from './api'
import { useFindings } from './useFindings'
import type { Anomaly } from './types'

describe('shared findings', () => {
  it('ignores late results and refuses a clean response for a different snapshot', async () => {
    let finish!: () => void
    const fetch = vi
      .spyOn(api, 'findings')
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve({ status: 'ready', version: 'v1', values: [] })
        }),
      )
      .mockResolvedValueOnce({ status: 'error', error: 'Detector failed', version: 'v2', values: [] })
      .mockResolvedValueOnce({ status: 'ready', version: 'v2', values: [] })
    const { result, rerender } = renderHook((version: string) => useFindings(1, 0, 0, true, version), {
      initialProps: 'v1',
    })
    expect(result.current.state.status).toBe('loading')
    rerender('v2')
    await waitFor(() => expect(result.current.state.error).toBe('Detector failed'))
    await act(async () => finish())
    expect(result.current.state.status).toBe('error')
    rerender('v3')
    expect(result.current.state.status).toBe('loading')
    await waitFor(() => expect(result.current.state.status).toBe('error'))
    expect(result.current.state.error).toMatch(/changed/)
    fetch.mockRestore()
  })

  it('never carries a confirmed snapshot into a different file during detection', async () => {
    const finding = { id: 1, file_id: 1, severity: 'high', event_pos: 5212 } as Anomaly
    const fetch = vi.spyOn(api, 'findings').mockResolvedValueOnce({ status: 'ready', version: 'v1', values: [finding] })
    const { result, rerender } = renderHook((file: number) => useFindings(file, 0, 0, true, 'v1', file === 2), {
      initialProps: 1,
    })
    await waitFor(() => expect(result.current.findings).toEqual([finding]))
    rerender(2)
    expect(result.current.state.status).toBe('loading')
    expect(result.current.findings).toEqual([])
    fetch.mockRestore()
  })

  it('labels failed refreshes stale and clears old evidence on a rebuild', async () => {
    const finding = { id: 1, file_id: 1, severity: 'high', event_pos: 5212 } as Anomaly
    const fetch = vi
      .spyOn(api, 'findings')
      .mockResolvedValueOnce({ status: 'ready', version: 'v1', values: [finding], updated_at: '2026-12-01T00:00:00Z' })
      .mockRejectedValueOnce(new Error('Offline'))
    const { result, rerender } = renderHook(({ revision }) => useFindings(1, 0, revision), {
      initialProps: { revision: 0 },
    })
    await waitFor(() => expect(result.current.state.status).toBe('ready'))
    act(() => result.current.retry())
    await waitFor(() =>
      expect(result.current.state).toMatchObject({
        status: 'stale',
        error: 'Offline',
        updated_at: '2026-12-01T00:00:00Z',
      }),
    )
    expect(result.current.findings).toEqual([finding])
    let finish!: () => void
    fetch.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ status: 'ready', version: 'v2', values: [] })
      }),
    )
    rerender({ revision: 1 })
    expect(result.current.state.status).toBe('loading')
    expect(result.current.findings).toEqual([])
    await act(async () => finish())
    expect(result.current.state.status).toBe('ready')
    expect(result.current.findings).toEqual([])
    fetch.mockRestore()
  })
})
