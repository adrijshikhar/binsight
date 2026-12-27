import { IconFile, IconFileAlert, IconLayoutSidebar, IconLayoutSidebarRight } from '@tabler/icons-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import type { BinlogFile, StreamStatus } from '../lib/types'
import { fmtBytes } from '../lib/format'

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// StreamChip
// ---------------------------------------------------------------------------

/** Badge showing current remote-streaming state. Hidden when disabled. */
function StreamChip({ status, collapsed }: { status: StreamStatus; collapsed: boolean }) {
  if (status.state === 'disabled') return null
  const tooltip = `Stream: ${status.state} (${status.file || 'no file'}:${status.pos})${status.skipped_events ? ` · ${status.skipped_events} skipped` : ''}`
  const variantMap: Record<string, 'secondary' | 'warning' | 'destructive' | 'outline'> = {
    streaming: 'secondary',
    reconnecting: 'warning',
    connecting: 'outline',
    error: 'destructive',
  }
  const variant = variantMap[status.state] ?? 'outline'
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span className="sidebar-stream inline-flex mx-3.5 mb-1.5 shrink-0" role="group" aria-label={tooltip} tabIndex={0}>
            <Badge size="sm" variant={variant} role="status" aria-label={`Stream: ${status.state}`}>
              {collapsed ? ({ streaming: 'Live', reconnecting: 'Retry', connecting: 'Wait', error: 'Error' }[status.state] ?? status.state) : `Stream: ${status.state}`}
            </Badge>
          </span>
        }
      />
      <TooltipPopup>{tooltip}</TooltipPopup>
    </Tooltip>
  )
}

// ---------------------------------------------------------------------------
// SidebarProps
// ---------------------------------------------------------------------------

export interface SidebarProps {
  files: BinlogFile[]
  loading?: boolean
  activeId: number
  collapsed: boolean
  constrained?: boolean
  onToggle: () => void
  onSelect: (id: number) => void
  onSettings?: () => void
  onArchitecture?: () => void
  streamStatus?: StreamStatus
  transportStatus?: 'connecting' | 'connected' | 'disconnected'
}

// ---------------------------------------------------------------------------
// Sidebar
// ---------------------------------------------------------------------------

export default function Sidebar({
  files,
  loading = false,
  activeId,
  collapsed,
  constrained = false,
  onToggle,
  onSelect,
  onSettings,
  onArchitecture,
  streamStatus,
  transportStatus,
}: SidebarProps) {
  const transport = transportStatus && (
    <Tooltip>
      <TooltipTrigger render={
        <span className={collapsed ? 'sidebar-stream inline-flex mb-1.5' : 'sidebar-stream inline-flex mx-3.5 mb-1.5'} tabIndex={0}>
          <Badge variant={transportStatus === 'disconnected' ? 'warning' : 'secondary'} role="status" aria-label={`Index updates: ${transportStatus}`}>
            {collapsed ? ({ connecting: 'Wait', connected: 'On', disconnected: 'Off' }[transportStatus]) : `Updates: ${transportStatus}`}
          </Badge>
        </span>
      } />
      <TooltipPopup side="right">Index updates: {transportStatus}</TooltipPopup>
    </Tooltip>
  )
  // -------------------------------------------------------------------------
  // Collapsed icon rail
  // -------------------------------------------------------------------------
  if (collapsed) {
    return (
      <div className="flex flex-col items-center py-3 h-full gap-0.5">
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={constrained ? undefined : onToggle}
                aria-label={constrained ? 'Cannot expand sidebar: not enough space' : 'Expand sidebar'}
                aria-disabled={constrained || undefined}
                aria-expanded={false}
              >
                <IconLayoutSidebarRight size={16} aria-hidden="true" />
              </Button>
            }
          />
          <TooltipPopup side="right">{constrained ? 'Not enough space to expand sidebar' : 'Expand sidebar'}</TooltipPopup>
        </Tooltip>

        {transport}
        {streamStatus && <StreamChip status={streamStatus} collapsed={collapsed} />}

        <div role="region" aria-label="Files" tabIndex={0} className="flex min-h-0 flex-col items-center flex-1 w-full gap-0.5 overflow-y-auto">
          {loading && <div role="status" className="sidebar-loading"><span className="sr-only">Loading files…</span><Skeleton aria-hidden="true" className="m-2 size-8" /></div>}
          {files.map((f) => {
            const fileName = f.path.split('/').pop() ?? f.path
            const fileLabel = `${fileName} - ${f.state}${f.error ? `: ${f.error}` : ''}${f.anomaly_count ? ` · ${f.anomaly_count} ${f.anomaly_count === 1 ? 'anomaly' : 'anomalies'}` : ''}${f.remote ? ' · remote' : ''}`
            const tipText = `${f.path}${fileLabel.slice(fileName.length)}`
            return (
              <Tooltip key={f.id}>
                <TooltipTrigger
                  render={
                    <Button
                      variant={f.id === activeId ? 'secondary' : 'ghost'}
                      size="icon"
                      onClick={() => onSelect(f.id)}
                      aria-label={fileLabel}
                      aria-pressed={f.id === activeId}
                      className="sidebar-file"
                    >
                      {f.anomaly_count ? <IconFileAlert aria-hidden="true" /> : <IconFile aria-hidden="true" />}
                    </Button>
                  }
                />
                <TooltipPopup side="right" translate="no">{tipText}</TooltipPopup>
              </Tooltip>
            )
          })}
        </div>
      </div>
    )
  }

  // -------------------------------------------------------------------------
  // Expanded sidebar
  // -------------------------------------------------------------------------
  return (
    <div className="flex flex-col h-full gap-0">
      {/* Header row: "Files" label + collapse toggle */}
      <div className="flex items-center justify-between px-3.5 pb-2 pt-3 shrink-0">
        <span>Files</span>
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon-xs"
                onClick={onToggle}
                aria-label="Collapse sidebar"
                aria-expanded={true}
              >
                <IconLayoutSidebar size={16} aria-hidden="true" />
              </Button>
            }
          />
          <TooltipPopup>Collapse sidebar</TooltipPopup>
        </Tooltip>
      </div>

      {transport}
      {streamStatus && <StreamChip status={streamStatus} collapsed={collapsed} />}

      {/* File list */}
      <div role="region" aria-label="Files" tabIndex={0} className="flex min-h-0 flex-col flex-1 overflow-y-auto">
        {loading && <div role="status" className="sidebar-loading px-3.5 py-2"><span className="sr-only">Loading files…</span><div aria-hidden="true" className="flex flex-col gap-3"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /><Skeleton className="h-4 w-3/4" /></div></div>}
        {files.map((f) => {
          const fileName = f.path.split('/').pop() ?? f.path
          const tipText = f.error ? `${f.path} - error: ${f.error}` : f.path
          const fileLabel = `${fileName} - ${f.state}${f.error ? `: ${f.error}` : ''}${f.anomaly_count ? ` · ${f.anomaly_count} ${f.anomaly_count === 1 ? 'anomaly' : 'anomalies'}` : ''}${f.remote ? ' · remote' : ''}`
          const isActive = f.id === activeId

          const rightSection = (
            <div className="flex items-center gap-1 shrink-0">
              {!!f.anomaly_count && (
                <Badge size="sm" variant="destructive" className="shrink-0">
                  {f.anomaly_count}
                </Badge>
              )}
              {f.remote && (
                <Badge size="sm" variant="secondary" className="shrink-0">
                  remote
                </Badge>
              )}
            </div>
          )

          return (
            <Tooltip key={f.id}>
              <TooltipTrigger
                render={
                  <Button
                    variant={isActive ? 'secondary' : 'ghost'}
                    aria-pressed={isActive}
                    onClick={() => onSelect(f.id)}
                    aria-label={fileLabel}
                    className="sidebar-file h-auto w-full justify-between text-left sm:h-auto"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <div className="flex flex-col min-w-0">
                        <span className="truncate" translate="no">{fileName}</span>
                        <span className="flex items-center gap-2">
                          <span>{fmtBytes(f.size)}</span>
                          <Badge
                            size="sm"
                            data-status={f.state}
                            variant={
                              f.state === 'error'
                                ? 'error'
                                : f.state === 'indexing'
                                  ? 'warning'
                                  : f.state === 'growing'
                                    ? 'info'
                                    : 'secondary'
                            }
                          >
                            {f.state}
                          </Badge>
                        </span>
                      </div>
                    </div>
                    {rightSection}
                  </Button>
                }
              />
              <TooltipPopup side="right" translate="no">{tipText}</TooltipPopup>
            </Tooltip>
          )
        })}
      </div>
    </div>
  )
}
