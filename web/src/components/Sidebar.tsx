import { createStreamStore } from '../lib/sse'
import { useEffect, useState, useSyncExternalStore } from 'react'
import {
  Braces,
  Database,
  LayoutDashboard,
  ChartNoAxesCombined,
  Layers,
  List,
  PanelLeft,
  Radio,
  Settings,
  Table2,
  TriangleAlert,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { fmtBytes } from '../lib/format'
import type { BinlogFile, FindingsStatus } from '../lib/types'

const VIEWS = [
  { id: 'dashboard', label: 'Dashboards', icon: LayoutDashboard },
  { id: 'overview', label: 'Overview', icon: ChartNoAxesCombined },
  { id: 'events', label: 'Events', icon: List },
  { id: 'txns', label: 'Transactions', icon: Layers },
  { id: 'tables', label: 'Tables', icon: Table2 },
  { id: 'anomalies', label: 'Anomalies', icon: TriangleAlert },
  { id: 'schema', label: 'Schema / DDL', icon: Braces },
] as const

export type WorkspaceView = (typeof VIEWS)[number]['id']

function BrandMark() {
  return (
    <span className="app-brand-icon">
      <svg
        className="app-brand-mark"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
      >
        <path d="M4 6h16M4 12h10M4 18h14" strokeLinecap="round" />
      </svg>
    </span>
  )
}

function findingsLabel(status?: FindingsStatus['status'], count?: number) {
  if (status === 'error') return 'Unavailable'
  if (status === 'stale') return 'Out of date'
  if (status === 'loading') return 'Checking…'
  if (status === 'partial') return count ? `Partial · ${count}` : 'Partial'
  return count || null
}

function FindingsCount({
  status,
  count,
  updated,
}: {
  status?: FindingsStatus['status']
  count?: number
  updated?: string
}) {
  const [confirmed, setConfirmed] = useState<number>()
  useEffect(() => {
    if (status === 'loading') {
      const timer = window.setTimeout(() => setConfirmed(undefined), 1000)
      return () => window.clearTimeout(timer)
    }
    setConfirmed(status === 'ready' ? count : undefined)
  }, [status, count])
  const checking = status === 'loading' && confirmed !== undefined
  const label = checking ? confirmed || null : findingsLabel(status, count)
  return label ? (
    <span
      className="workspace-view-count"
      aria-busy={checking}
      title={checking ? 'Checking for new findings…' : updated}
    >
      {label}
    </span>
  ) : null
}

export interface SidebarProps {
  files: BinlogFile[]
  activeId: number
  activeView?: WorkspaceView
  viewHref?: (view: WorkspaceView) => string
  onViewChange?: (view: WorkspaceView) => void
  collapsed: boolean
  moving?: boolean
  onToggle: (pointer: boolean) => void
  onSelect: (id: number) => void
  onSettings?: () => void
  onArchitecture?: () => void
  stream: ReturnType<typeof createStreamStore>
  indexConnection?: 'connecting' | 'connected' | 'reconnecting'
  findingsState?: FindingsStatus
  findingsCount?: number
}

export default function Sidebar({
  files,
  activeId,
  activeView,
  viewHref,
  onViewChange,
  collapsed: targetCollapsed,
  moving,
  onToggle,
  onSelect,
  onSettings,
  stream,
  indexConnection,
  findingsState,
  findingsCount,
}: SidebarProps) {
  const activeFile = files.find((file) => file.id === activeId)
  const collapsed = targetCollapsed && !moving
  const dashboard = activeView === 'dashboard'
  const toggleLabel = targetCollapsed ? 'Expand sidebar' : 'Collapse sidebar'
  return (
    <div className="workspace-rail" data-collapsed={collapsed}>
      <div className="workspace-rail-header">
        {!collapsed && (
          <span className="app-brand">
            <BrandMark />
            <span>binsight</span>
          </span>
        )}
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                size="icon"
                aria-label={toggleLabel}
                aria-expanded={!targetCollapsed}
                onClick={(event) => onToggle(event.detail > 0)}
              />
            }
          >
            {collapsed ? <BrandMark /> : <PanelLeft />}
          </TooltipTrigger>
          <TooltipPopup side="right">{toggleLabel}</TooltipPopup>
        </Tooltip>
      </div>
      {onViewChange && (
        <nav className="workspace-views" aria-label="Views">
          {VIEWS.map(({ id, label, icon: Icon }) => {
            const link = (
              <a
                href={viewHref?.(id) ?? '?tab=' + id}
                aria-current={activeView === id ? 'page' : undefined}
                aria-label={label}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
                  event.preventDefault()
                  onViewChange(id)
                }}
              >
                <Icon size={16} aria-hidden="true" />
                {!collapsed && <span>{label}</span>}
                {!collapsed && id === 'anomalies' && (
                  <FindingsCount
                    key={activeId + ':' + activeFile?.index_revision}
                    status={findingsState?.status ?? activeFile?.findings_status}
                    count={findingsState ? findingsCount : activeFile?.anomaly_count}
                    updated={findingsState?.updated_at ?? activeFile?.findings_updated_at}
                  />
                )}
              </a>
            )
            return (
              <div key={id}>
                {collapsed ? (
                  <Tooltip>
                    <TooltipTrigger render={link} />
                    <TooltipPopup side="right">{label}</TooltipPopup>
                  </Tooltip>
                ) : (
                  link
                )}
              </div>
            )
          })}
        </nav>
      )}
      <div className="workspace-files" role="group" aria-label="Sources">
        <div className="workspace-files-heading" aria-hidden={targetCollapsed}>
          Sources
        </div>
        {files.map((file) => {
          const name = file.path.split('/').pop() ?? file.path
          const description = file.error ? name + ' - error: ' + file.error : name + ' - ' + file.state
          const tooltip =
            (file.error ? description : file.path) +
            (file.server_version ? ' · ' + file.server_version : '') +
            (file.remote ? ' · remote' : '')
          return (
            <Tooltip key={file.id}>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size={collapsed ? 'icon' : 'default'}
                    aria-pressed={dashboard ? undefined : file.id === activeId}
                    aria-label={description}
                    className="workspace-file-entry"
                    onClick={() => onSelect(file.id)}
                  >
                    {file.state === 'error' ? (
                      <TriangleAlert className="workspace-file-error" aria-hidden="true" />
                    ) : (
                      <Database aria-hidden="true" />
                    )}
                    {!collapsed && (
                      <span className="workspace-file-entry-content">
                        <span className="workspace-file-name">{name}</span>
                        <span className="workspace-file-metadata">
                          <span className="workspace-file-state" data-state={file.state}>
                            {file.state}
                          </span>
                          {file.remote && <span>remote</span>}
                          {!onViewChange && (
                            <span title={file.findings_updated_at}>
                              {findingsLabel(file.findings_status, file.anomaly_count)}
                            </span>
                          )}
                          <span className="workspace-file-size">{fmtBytes(file.size)}</span>
                        </span>
                      </span>
                    )}
                  </Button>
                }
              />
              <TooltipPopup side="right">{tooltip}</TooltipPopup>
            </Tooltip>
          )
        })}
      </div>
      <StreamIndicator stream={stream} collapsed={collapsed} />
      {onSettings && (
        <div className="workspace-rail-footer">
          <Tooltip disabled={!collapsed}>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size={collapsed ? 'icon' : 'default'}
                  className="workspace-settings-button"
                  aria-label="Settings"
                  onClick={onSettings}
                />
              }
            >
              <Settings /> {!collapsed && <span>Settings</span>}
            </TooltipTrigger>
            <TooltipPopup side="right">Settings</TooltipPopup>
          </Tooltip>
        </div>
      )}
      {indexConnection && (
        <div className="workspace-index-status" role="status">
          <Radio size={14} aria-hidden="true" />
          <span className={collapsed ? 'sr-only' : undefined}>{'Index updates ' + indexConnection}</span>
        </div>
      )}
    </div>
  )
}

function StreamIndicator({ stream, collapsed }: Pick<SidebarProps, 'stream' | 'collapsed'>) {
  const streamStatus = useSyncExternalStore(stream.subscribe, stream.getSnapshot)
  if (!streamStatus || streamStatus.state === 'disabled') return null
  return (
    <div className="workspace-stream-status">
      <Tooltip>
        <TooltipTrigger
          render={
            <Badge
              variant={streamStatus.state === 'error' ? 'error' : 'secondary'}
              role="status"
              aria-label={'Stream: ' + streamStatus.state}
            />
          }
        >
          {collapsed ? <Radio size={14} /> : streamStatus.state}
        </TooltipTrigger>
        <TooltipPopup side="right">
          {'Stream: ' + streamStatus.state + ' (' + (streamStatus.file || 'no file') + ':' + streamStatus.pos + ')'}
        </TooltipPopup>
      </Tooltip>
    </div>
  )
}
