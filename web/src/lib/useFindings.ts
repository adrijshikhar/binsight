import { useEffect, useState } from 'react'
import { api } from './api'
import type { Anomaly, FindingsStatus } from './types'

type Data = { file: number; revision: number; indexRevision: number; values: Anomaly[] } & FindingsStatus
const empty: Anomaly[] = []

export function useFindings(
  file: number,
  indexRevision = 0,
  revision = 0,
  enabled = true,
  version?: string,
  detecting = false,
) {
  const [data, setData] = useState<Data | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled || !file || detecting) return
    let active = true
    const request = { file, revision, indexRevision, version }
    api
      .findings(file)
      .then((result) => {
        if (!active) return
        if (result.status === 'loading') return
        if (version && result.version !== version) {
          throw new Error('Findings changed while loading. Refreshing the file list…')
        }
        if (!Array.isArray(result.values)) throw new Error('Missing findings data.')
        setData({
          ...request,
          ...result,
          values: result.status === 'error' ? empty : result.values,
        })
      })
      .catch((error: unknown) => {
        if (!active) return
        const message = error instanceof Error ? error.message : String(error)
        setData((previous) =>
          previous?.file === file && previous.revision === revision && previous.values.length
            ? { ...previous, status: 'stale', error: message }
            : { ...request, values: empty, status: 'error', error: message },
        )
      })
    return () => {
      active = false
    }
  }, [enabled, file, indexRevision, revision, attempt, version, detecting])
  const current =
    enabled &&
    data?.file === file &&
    data.revision === revision &&
    (data.status !== 'error' || (data.indexRevision === indexRevision && (!version || data.version === version)))
  const state: FindingsStatus = current ? data : { status: 'loading' }
  return { findings: current ? data.values : empty, state, retry: () => setAttempt((value) => value + 1) }
}
