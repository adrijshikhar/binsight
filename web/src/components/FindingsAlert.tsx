import { Alert } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import type { FindingsStatus } from '../lib/types'

export function FindingsAlert({
  state,
  count,
  onRetry,
  className,
  unavailable = 'Findings unavailable',
}: {
  state?: FindingsStatus
  count?: number
  onRetry?: () => void
  className?: string
  unavailable?: string
}) {
  if (!state || state.status === 'ready') return null
  const messages = {
    loading: 'Loading findings...',
    stale: 'Previously loaded findings may be out of date.',
    error: unavailable,
    partial: count ? `Partial results · ${count}` : 'Partial results',
  }
  const failed = state.status === 'error' || !!state.error
  return (
    <Alert variant={failed ? 'error' : 'default'} role={failed ? 'alert' : 'status'} className={className}>
      <span>
        {messages[state.status]}
        {state.updated_at && state.status === 'stale' && <time dateTime={state.updated_at}> · {state.updated_at}</time>}
        {state.error && <span>: {state.error}</span>}
      </span>
      {failed && onRetry && (
        <Button data-labeled variant="outline" onClick={onRetry}>
          Retry findings
        </Button>
      )}
    </Alert>
  )
}
