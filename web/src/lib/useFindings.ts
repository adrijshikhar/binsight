import { useEffect, useState } from 'react'
import { api } from './api'
import type { Anomaly, FindingsStatus } from './types'

type Data = { file: number; revision: number; indexRevision: number; values: Anomaly[] } & FindingsStatus
const empty: Anomaly[] = []

export function useFindings(file: number, indexRevision = 0, revision = 0, enabled = true, version?: string) {
  const [data, setData] = useState<Data | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled || !file) return
    let active = true
    const request = { file, revision, indexRevision, version }
    setData((previous) =>
      previous?.file === file &&
      previous.revision === revision &&
      (!version || previous.version === version) &&
      previous.values.length
        ? { ...previous, indexRevision, status: 'stale', error: undefined }
        : { ...request, values: empty, status: 'loading' },
    )
    api
      .findings(file)
      .then((result) => {
        if (!active) return
        if (version && result.version !== version) {
          throw new Error('Findings changed while loading. Refreshing the file list…')
        }
        if (!Array.isArray(result.values)) throw new Error('Missing findings data.')
        setData({
          ...request,
          ...result,
          values: result.status === 'loading' || result.status === 'error' ? empty : result.values,
        })
      })
      .catch((error: unknown) => {
        if (!active) return
        const message = error instanceof Error ? error.message : String(error)
        setData((previous) =>
          previous?.status === 'stale'
            ? { ...previous, error: message }
            : { ...request, values: empty, status: 'error', error: message },
        )
      })
    return () => {
      active = false
    }
  }, [enabled, file, indexRevision, revision, attempt, version])
  const current =
    enabled &&
    data?.file === file &&
    data.revision === revision &&
    data.indexRevision === indexRevision &&
    (!version || data.version === version)
  const state: FindingsStatus = current ? data : { status: 'loading' }
  return { findings: current ? data.values : empty, state, retry: () => setAttempt((value) => value + 1) }
}
