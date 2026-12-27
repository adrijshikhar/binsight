import { useEffect, useMemo, useState } from 'react'
import { api } from './api'
import type { Anomaly, FindingsStatus } from './types'

type Data = { file: number; revision: number; indexRevision: number; values: Anomaly[] } & FindingsStatus

export function useFindings(file: number, indexRevision = 0, revision = 0, enabled = true) {
  const [data, setData] = useState<Data | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled || !file) return
    let active = true
    setData((previous) =>
      previous?.file === file &&
      previous.revision === revision &&
      (previous.status === 'ready' || previous.status === 'stale')
        ? { ...previous, indexRevision, status: 'stale', error: undefined }
        : { file, revision, indexRevision, values: [], status: 'loading' },
    )
    api
      .anomalies(file)
      .then((values) => {
        if (active) setData({ file, revision, indexRevision, values, status: 'ready' })
      })
      .catch((error: unknown) => {
        if (active)
          setData((previous) => ({
            file,
            revision,
            indexRevision,
            values: previous?.file === file && previous.revision === revision ? previous.values : [],
            status:
              previous?.file === file && previous.revision === revision && previous.status === 'stale'
                ? 'stale'
                : 'error',
            error: error instanceof Error ? error.message : String(error),
          }))
      })
    return () => {
      active = false
    }
  }, [enabled, file, indexRevision, revision, attempt])
  const current = data?.file === file && data.revision === revision
  const findings = useMemo(() => (current ? data!.values : []), [current, data])
  const state: FindingsStatus = current
    ? data.indexRevision === indexRevision
      ? data
      : { status: 'stale' }
    : { status: 'loading' }
  return { findings, state, retry: () => setAttempt((value) => value + 1) }
}
