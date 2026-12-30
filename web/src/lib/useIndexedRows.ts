import { useEffect, useState } from 'react'

interface IndexedRows<T> {
  file: number
  rows: T[]
  error: string
  loading: boolean
}

export function useIndexedRows<T>(
  fileId: number,
  revision: number,
  load: (fileId: number, isCurrent: () => boolean) => Promise<T[]>,
) {
  const [snapshot, setSnapshot] = useState<IndexedRows<T>>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let current = true
    setSnapshot((previous) => ({
      file: fileId,
      rows: previous?.file === fileId ? previous.rows : [],
      error: '',
      loading: previous?.file !== fileId || previous.loading || !!previous.error,
    }))
    load(fileId, () => current)
      .then((rows) => {
        if (current) setSnapshot({ file: fileId, rows, error: '', loading: false })
      })
      .catch((error: unknown) => {
        if (current) {
          setSnapshot((previous) => ({
            file: fileId,
            rows: previous?.file === fileId ? previous.rows : [],
            error: error instanceof Error ? error.message : String(error),
            loading: false,
          }))
        }
      })
    return () => {
      current = false
    }
  }, [fileId, revision, attempt, load])

  const result = snapshot?.file === fileId ? snapshot : { rows: [], error: '', loading: true }
  return { ...result, retry: () => setAttempt((value) => value + 1) }
}
