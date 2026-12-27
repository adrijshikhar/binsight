import { useEffect, useId, useRef, useState } from 'react'
import { TableCell } from '@/components/ui/table'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { api } from '../lib/api'

interface TruncCellProps {
  /** Preview text rendered in the cell (may be a server-truncated summary). */
  label: string
  className: string
  /**
   * When both are set, the tooltip lazily fetches the event detail on first
   * hover and shows the COMPLETE decoded statement (decoded.sql) instead of the
   * truncated preview - used for QUERY/DDL summary columns whose cell text ends
   * in `…`. Omit for columns whose text is already complete (e.g. db.table).
   */
  fileId?: number
  pos?: number
  /** Render the cell text in the monospace font (for SQL / code columns). */
  mono?: boolean
}

/**
 * A truncating table cell with a STATIC (anchored, not cursor-following) tooltip
 * shown ONLY when the text is actually clipped (scrollWidth > clientWidth),
 * measured when the tooltip requests to open so the first hover or focus
 * works after a resize. With fileId+pos it upgrades the tooltip to the full SQL.
 */
export default function TruncCell({ label, className, fileId, pos, mono }: TruncCellProps) {
  const tooltipId = useId()
  const ref = useRef<HTMLTableCellElement>(null)
  const [open, setOpen] = useState(false)
  const [full, setFull] = useState<string | null>(null)
  const key = `${fileId}:${pos}:${label}`
  const currentKey = useRef(key)
  currentKey.current = key
  useEffect(() => {
    setFull(null)
    setOpen(false)
  }, [key])

  const onOpenChange = (requested: boolean) => {
    const el = ref.current
    const preview = el?.firstElementChild
    const clipped = Boolean(
      requested &&
      label &&
      el &&
      (el.scrollWidth > el.clientWidth + 1 ||
        (preview && preview.scrollHeight > preview.clientHeight + 1) ||
        (fileId != null && pos != null && (label.endsWith('…') || label.endsWith('...')))),
    )
    setOpen(clipped)
    if (clipped && fileId != null && pos != null && full === null) {
      setFull('') // mark in-flight so we don't refetch on every re-hover
      api
        .detail(fileId, pos)
        .then((d) => {
          if (currentKey.current === key) setFull(d.decoded?.sql ?? label)
        })
        .catch(() => {
          if (currentKey.current === key) setFull(label)
        })
    }
  }

  const tip = full ? full : label
  return (
    <Tooltip open={open} onOpenChange={onOpenChange}>
      <TooltipTrigger
        render={
          <TableCell
            ref={ref}
            className={className}
            aria-label={label || undefined}
            aria-describedby={open ? tooltipId : undefined}
            tabIndex={label ? 0 : undefined}
            translate="no"
          >
            {mono ? <code>{label}</code> : label}
          </TableCell>
        }
      />
      <TooltipPopup align="start" side="top" className="trunc-cell-tooltip" id={tooltipId} role="tooltip">
        <div className={mono || fileId != null ? 'trunc-cell-tooltip-code' : undefined} translate="no">
          {tip}
        </div>
      </TooltipPopup>
    </Tooltip>
  )
}
