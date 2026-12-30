import { useEffect, useState } from 'react'
import { Dialog, DialogPopup, DialogTitle } from './ui/dialog'
import { Button } from './ui/button'
import Drawer from './Drawer'
import { api } from '../lib/api'
import type { EvidenceRef } from '../lib/dashboard'
import type { EventDetail, EventRow } from '../lib/types'

export default function DashboardInspector({
  target: initial,
  close,
  timezone,
  fileName,
}: {
  target: EvidenceRef
  close: () => void
  timezone: 'utc' | 'local'
  fileName?: string
}) {
  const [target, setTarget] = useState(initial)
  const [expanded, setExpanded] = useState(false)
  const [neighbors, setNeighbors] = useState<{ previous?: EventRow; next?: EventRow }>({})
  useEffect(() => {
    const file = Number(target.file_id),
      pos = Number(target.offset)
    if (!Number.isSafeInteger(file) || !Number.isSafeInteger(pos)) return
    let active = true
    Promise.all([api.events({ file, to_pos: pos - 1, tail: 1 }), api.events({ file, from_pos: pos + 1, limit: 1 })])
      .then(([before, after]) => {
        if (active) setNeighbors({ previous: before.events[0], next: after.events[0] })
      })
      .catch(() => {
        if (active) setNeighbors({})
      })
    return () => {
      active = false
    }
  }, [target])
  function neighbor(row?: EventRow) {
    if (
      !row ||
      !Number.isSafeInteger(row.id) ||
      !Number.isSafeInteger(row.pos) ||
      String(row.file_id) !== target.file_id
    )
      return
    return {
      label: String(row.pos),
      onSelect: () => {
        // Retain the original generation and revision so a rebuild rejects the lookup.
        const next = { ...target, event_id: String(row.id), offset: String(row.pos) }
        history.replaceState({ ...history.state, binsightEvidence: next }, '')
        setEvent(undefined)
        setNeighbors({})
        setTarget(next)
      },
    }
  }
  const [event, setEvent] = useState<EventRow & { detail: EventDetail }>()
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    api
      .detail(Number(target.file_id), Number(target.offset), target)
      .then((detail) => {
        const { header, decoded, decode_confidence } = detail
        if (active)
          setEvent({
            ...header,
            detail,
            id: Number(target.event_id),
            file_id: Number(target.file_id),
            pos: Number(target.offset),
            end_pos: Number(target.offset) + header.size,
            rows_count: decoded?.rows?.length ?? 0,
            summary: decoded?.sql ?? '',
            decode_confidence,
          })
      })
      .catch((e) => {
        if (active) setError(e.message || 'Could not read this event.')
      })
    return () => {
      active = false
    }
  }, [target])
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogPopup
        className={expanded ? 'app-prose h-[94dvh] w-[96vw] sm:max-w-[96vw]' : 'app-prose h-[85dvh] sm:max-w-3xl'}
        showCloseButton={!event}
      >
        <DialogTitle className="sr-only">Inspect event {target.offset}</DialogTitle>
        {event ? (
          <Drawer
            expanded={expanded}
            onToggleExpand={() => setExpanded(!expanded)}
            previous={neighbor(neighbors.previous)}
            next={neighbor(neighbors.next)}
            evidence={target}
            initialDetail={event.detail}
            fileId={event.file_id}
            event={event}
            timezone={timezone}
            fileName={fileName}
            onClose={close}
          />
        ) : error ? (
          <div className="p-6" role="alert">
            {error} Return to the dashboard and refresh the evidence.<Button onClick={close}>Back to dashboard</Button>
          </div>
        ) : (
          <div role="status" className="p-6">
            Loading event…
          </div>
        )}
      </DialogPopup>
    </Dialog>
  )
}
