import { useEffect, useState } from 'react'
import { Dialog, DialogPopup, DialogTitle } from './ui/dialog'
import { Button } from './ui/button'
import Drawer from './Drawer'
import { api } from '../lib/api'
import type { EvidenceRef } from '../lib/dashboard'
import type { EventDetail, EventRow } from '../lib/types'

export default function DashboardInspector({
  target,
  close,
  timezone,
  fileName,
}: {
  target: EvidenceRef
  close: () => void
  timezone: 'utc' | 'local'
  fileName?: string
}) {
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
      <DialogPopup className="app-prose h-[85dvh] sm:max-w-3xl" showCloseButton={!event}>
        <DialogTitle className="sr-only">Inspect event {target.offset}</DialogTitle>
        {event ? (
          <Drawer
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
