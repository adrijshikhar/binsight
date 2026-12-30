import { useLayoutEffect, useEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, Copy, GripVertical, Pencil, Plus, SlidersHorizontal, Undo2, X } from 'lucide-react'
import { apiUrl } from '../lib/apiUrl'
import type { DashboardDefinition, Metric, PanelSpec, Source } from '../lib/dashboard'
import { Button } from './ui/button'
import { Input } from './ui/input'
import { Dialog, DialogPopup, DialogTitle, DialogDescription, DialogFooter, DialogHeader } from './ui/dialog'
import { Tooltip, TooltipPopup, TooltipTrigger } from './ui/tooltip'
import FilterMultiSelect from './FilterMultiSelect'
import '../styles/dashboard-editor.css'

type Options = {
  definition: DashboardDefinition
  defaults: DashboardDefinition
  sources: Source[]
  onChange: (next: DashboardDefinition) => void
  guard?: RefObject<((navigate: () => void) => void) | undefined>
}

const labels: Record<Metric, string> = {
  throughput: 'Binlog throughput',
  events: 'Events by type',
  anomalies: 'Anomalies',
  tables: 'Table activity',
  transactions: 'Transactions',
}
const endpoint = apiUrl('/api/dashboards')
function copyOf(view: DashboardDefinition): DashboardDefinition {
  return { ...view, id: undefined, revision: undefined, name: view.name.slice(0, 75) + ' copy' }
}
async function listViews(): Promise<DashboardDefinition[]> {
  const response = await fetch(endpoint)
  if (!response.ok) throw new Error('Cannot load saved views.')
  const views: DashboardDefinition[] = await response.json()
  return views
    .filter(
      (view) =>
        view?.id &&
        typeof view.name === 'string' &&
        Array.isArray(view.panels) &&
        view.panels.length &&
        view.panels.every((panel) => panel?.id && Object.keys(labels).includes(panel.metric)),
    )
    .map((view) => ({
      ...view,
      panels: view.panels.map((panel) => (panel.bucket === 0 ? { ...panel, bucket: undefined } : panel)),
    }))
}

export function useDashboardEditor({ definition, defaults, sources, onChange, guard }: Options) {
  const [original, setOriginal] = useState<DashboardDefinition>()
  const [undo, setUndo] = useState<DashboardDefinition[]>([])
  const [selected, select] = useState<string>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirm, setConfirm] = useState<() => void>()
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [views, setViews] = useState<DashboardDefinition[]>()
  const [loadError, setLoadError] = useState(false)
  const [notice, setNotice] = useState('')
  const keep = useRef<HTMLButtonElement>(null)
  const trigger = useRef<HTMLElement | null>(null)
  const reopen = useRef<HTMLButtonElement>(null)
  const resizing = useRef(false)
  const panelTitle = useRef<HTMLInputElement>(null)
  const editButton = useRef<HTMLButtonElement>(null)
  const { panels } = definition
  const panel = panels.find((p) => p.id === selected)
  const editing = !!original
  const dirty = editing && JSON.stringify(original) !== JSON.stringify(definition)

  useEffect(() => {
    if (!open) return
    let active = true
    setLoadError(false)
    setViews(undefined)
    listViews().then(
      (next) => {
        if (active) setViews(next)
      },
      () => {
        if (active) setLoadError(true)
      },
    )
    return () => {
      active = false
    }
  }, [open])

  useEffect(() => {
    if (!dirty) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [dirty])

  function finish(view: DashboardDefinition) {
    setOriginal(undefined)
    select(undefined)
    setUndo([])
    setError('')
    setConflict(false)
    setNotice('')
    onChange(view)
  }
  function leave(navigate: () => void) {
    if (pending) return
    if (!dirty) return navigate()
    trigger.current = document.activeElement as HTMLElement
    setConfirm(() => navigate)
  }
  useEffect(() => {
    if (!guard || !editing) return
    guard.current = (navigate) =>
      leave(() => {
        finish(original)
        navigate()
      })
    return () => {
      guard.current = undefined
    }
  })
  useLayoutEffect(() => {
    if (selected) panelTitle.current?.focus()
  }, [selected])
  function show(id: string) {
    if (selected === id) panelTitle.current?.focus()
    else select(id)
  }
  function closeSettings() {
    select(undefined)
    requestAnimationFrame(() => reopen.current?.focus())
  }
  function edit() {
    if (!original) setOriginal(definition)
    show(panel?.id ?? panels[0].id)
    setNotice('')
  }
  function change(next: DashboardDefinition) {
    if (pending) return
    if (!resizing.current) setUndo([...undo.slice(-49), definition])
    if (!conflict) setError('')
    onChange(next)
  }
  function layout(next: PanelSpec[]) {
    change({ ...definition, panels: next })
  }
  function update(patch: Partial<PanelSpec>) {
    layout(panels.map((p) => (p.id === selected ? { ...p, ...patch } : p)))
  }
  function move(from: number, to: number) {
    if (from < 0 || to < 0 || to >= panels.length || from === to) return
    const next = [...panels]
    next.splice(to, 0, ...next.splice(from, 1))
    layout(next)
    setNotice(`${panels[from].title} moved to position ${to + 1} of ${panels.length}.`)
  }
  async function save(view: DashboardDefinition) {
    if (!view.name.trim()) return setError('Enter a dashboard name.')
    const invalid = view.panels.find((p) => !p.title?.trim())
    if (invalid) {
      show(invalid.id)
      return setError('Enter a panel title.')
    }
    setPending(true)
    try {
      const response = await fetch(endpoint, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(view),
      })
      if (!response.ok) {
        if (response.status === 409) setConflict(true)
        const message = await response.json().catch(() => null)
        setError(message?.error || 'Could not save dashboard. Try again.')
        return
      }
      const saved = await response.json()
      finish(saved)
      setNotice('Dashboard saved.')
      requestAnimationFrame(() => editButton.current?.focus())
    } catch {
      setError('Could not save dashboard. Try again.')
    } finally {
      setPending(false)
    }
  }
  async function reload() {
    setPending(true)
    try {
      const latest = (await listViews()).find((v) => v.id === definition.id)
      if (!latest) throw new Error()
      finish(latest)
    } catch {
      setError('Could not reload dashboard. Your draft is still open.')
    } finally {
      setPending(false)
    }
  }
  function choose(view: DashboardDefinition, duplicate = false) {
    setOpen(false)
    leave(() => {
      if (!duplicate) return finish(view)
      finish(copyOf(view))
      setOriginal(original ?? definition)
      show(view.panels[0].id)
    })
  }
  const matches = views?.filter((v) => v.name.toLowerCase().includes(search.trim().toLowerCase()))
  const picker = (
    <>
      <Button
        aria-label="Saved views"
        title={definition.name}
        variant="ghost"
        disabled={pending}
        onClick={() => {
          setSearch('')
          setOpen(true)
        }}
      >
        <span className="max-w-56 truncate">{definition.name || 'Untitled dashboard'}</span> <ChevronDown />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogPopup>
          <DialogHeader>
            <DialogTitle>Saved views</DialogTitle>
            <div className="flex gap-2">
              <Input
                type="search"
                aria-label="Search saved views"
                placeholder="Search saved views"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
              {search && (
                <Button variant="ghost" onClick={() => setSearch('')}>
                  Clear
                </Button>
              )}
            </div>
          </DialogHeader>
          <div className="overflow-auto px-6 pb-6">
            {[defaults, ...(matches ?? [])].map((view) => (
              <div className="flex items-center gap-1" key={view.id ?? 'default'}>
                <Button variant="ghost" className="min-w-0 flex-1 justify-start" onClick={() => choose(view)}>
                  <span className="truncate">{view.name}</span>
                  {view.id && views?.some((v) => v.id !== view.id && v.name === view.name) && (
                    <small>{view.id.slice(0, 8)}</small>
                  )}
                  {!view.id && <small>Built-in</small>}
                </Button>
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label={'Duplicate ' + view.name}
                  onClick={() => choose(view, true)}
                >
                  <Copy />
                </Button>
              </div>
            ))}
            {loadError ? (
              <p role="alert">Cannot load saved views. Reopen to retry.</p>
            ) : !matches ? (
              <p>Loading…</p>
            ) : (
              !matches.length && (
                <p className="p-3 text-muted-foreground">{search ? 'No matching views.' : 'No saved views yet.'}</p>
              )
            )}
          </div>
        </DialogPopup>
      </Dialog>
      <Dialog
        open={!!confirm}
        onOpenChange={(value) => {
          if (!value) setConfirm(undefined)
        }}
      >
        <DialogPopup initialFocus={keep} finalFocus={trigger} showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Discard draft?</DialogTitle>
            <DialogDescription>Unsaved dashboard changes will be lost.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button ref={keep} variant="outline" onClick={() => setConfirm(undefined)}>
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirm(undefined)
                confirm?.()
              }}
            >
              Discard draft
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
      <span role="status" className="sr-only">
        {notice}
      </span>
    </>
  )
  const toolbar = !editing ? (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button ref={editButton} variant="ghost" size="icon" aria-label="Edit dashboard" onClick={edit}>
            <Pencil />
          </Button>
        }
      />
      <TooltipPopup>Edit dashboard</TooltipPopup>
    </Tooltip>
  ) : (
    <fieldset disabled={pending} className="mb-3 flex flex-wrap items-center gap-1">
      <Button
        variant="ghost"
        disabled={panels.length >= 12}
        onClick={() => {
          const added: PanelSpec = { id: 'panel-' + Date.now(), metric: 'events', title: labels.events }
          layout([...panels, added])
          show(added.id)
        }}
      >
        <Plus />
        Add panel
      </Button>
      <Button
        variant="ghost"
        disabled={!undo.length}
        onClick={() => {
          const previous = undo[undo.length - 1]
          setUndo(undo.slice(0, -1))
          onChange(previous)
          if (selected && !previous.panels.some((p) => p.id === selected)) select(previous.panels[0].id)
        }}
      >
        <Undo2 />
        Undo
      </Button>
      <Button
        variant="ghost"
        onClick={() => {
          layout(defaults.panels)
          show(defaults.panels[0].id)
        }}
      >
        Reset layout
      </Button>
      {!panel && (
        <Button ref={reopen} variant="ghost" onClick={edit}>
          Panel settings
        </Button>
      )}
      <Button
        variant="outline"
        onClick={() =>
          leave(() => {
            finish(original)
            requestAnimationFrame(() => editButton.current?.focus())
          })
        }
      >
        Discard draft
      </Button>
      {conflict ? (
        <>
          <Button variant="outline" onClick={reload}>
            Reload
          </Button>
          <Button onClick={() => save(copyOf(definition))}>Save as a copy</Button>
        </>
      ) : (
        <Button loading={pending} onClick={() => save(definition)}>
          Save dashboard
        </Button>
      )}
      {error && (
        <span role="alert" className="basis-full text-destructive-foreground">
          {error}
        </span>
      )}
    </fieldset>
  )

  const chart = panel?.metric === 'events' || panel?.metric === 'throughput'
  const index = panels.findIndex((p) => p.id === selected)
  const available = (id: string) => sources.some((s) => s.id === id && s.state === 'ready')
  const missing = definition.sources?.filter((id) => !available(id))
  const settings =
    editing && panel ? (
      <aside
        aria-label="Panel settings"
        className="dashboard-editor"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented) {
            e.stopPropagation()
            closeSettings()
          }
        }}
      >
        <div className="flex items-center justify-between">
          <strong>Panel settings</strong>
          <Button size="icon" variant="ghost" aria-label="Close panel settings" onClick={closeSettings}>
            <X />
          </Button>
        </div>
        <fieldset disabled={pending}>
          <label>
            Dashboard name
            <Input
              maxLength={80}
              value={definition.name}
              onChange={(e) => change({ ...definition, name: e.target.value })}
            />
          </label>
          <label>
            Panel title
            <Input
              ref={panelTitle}
              maxLength={80}
              value={panel.title ?? ''}
              onChange={(e) => update({ title: e.target.value })}
            />
          </label>
          {missing?.length ? (
            <div role="alert">
              {missing.length} dashboard source(s) unavailable.
              <Button
                variant="link"
                onClick={() => change({ ...definition, sources: definition.sources?.filter(available) })}
              >
                {missing.length === definition.sources?.length ? 'Use all sources' : 'Remove unavailable sources'}
              </Button>
            </div>
          ) : null}
          <div className="grid gap-1">
            Sources
            <FilterMultiSelect
              className="w-full"
              label="Inherit dashboard sources"
              options={sources.filter((s) => s.state === 'ready').map((s) => s.id)}
              value={panel.sources ?? []}
              onChange={(ids) => update({ sources: ids.length ? ids : undefined })}
              summaryNoun="sources"
              renderOption={(id) => sources.find((s) => s.id === id)?.name ?? 'Unavailable source'}
            />
          </div>
          <label>
            Metric
            <select
              value={panel.metric}
              onChange={(e) => {
                const metric = e.target.value as Metric
                update({
                  metric,
                  title: panel.title === labels[panel.metric] ? labels[metric] : panel.title,
                  bucket: undefined,
                  breakdown: undefined,
                  visualization: undefined,
                  markers: undefined,
                  cursor: undefined,
                })
              }}
            >
              {Object.entries(labels).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {chart && (
            <>
              <label>
                Visualization
                <select
                  value={panel.visualization ?? (panel.metric === 'events' ? 'bars' : 'line')}
                  onChange={(e) => update({ visualization: e.target.value as PanelSpec['visualization'] })}
                >
                  <option value="bars">Bars</option>
                  <option value="line">Line</option>
                  <option value="table">Table</option>
                </select>
              </label>
              <label>
                Bucket
                <select
                  value={panel.bucket ?? 0}
                  onChange={(e) => update({ bucket: Number(e.target.value) || undefined })}
                >
                  {[0, 1, 5, 10, 30, 60, 300, 3600].map((n) => (
                    <option key={n} value={n}>
                      {n ? n + ' s' : 'Auto'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Breakdown
                <select
                  value={panel.breakdown ?? ''}
                  onChange={(e) => update({ breakdown: (e.target.value || undefined) as PanelSpec['breakdown'] })}
                >
                  <option value="">Auto</option>
                  {panel.metric === 'events' ? (
                    <option value="type">Event type</option>
                  ) : (
                    <option value="source">Source</option>
                  )}
                </select>
              </label>
              <div className="flex gap-3">
                {(['markers', 'cursor'] as const).map((key) => (
                  <label key={key}>
                    <input
                      type="checkbox"
                      checked={panel[key] !== false}
                      onChange={(e) => update({ [key]: e.target.checked })}
                    />{' '}
                    {key === 'markers' ? 'Markers' : 'Cursor values'}
                  </label>
                ))}
              </div>
            </>
          )}
          <label>
            Width
            <select
              value={panel.width ?? 'full'}
              onChange={(e) => update({ width: e.target.value as PanelSpec['width'] })}
            >
              <option value="half">Half</option>
              <option value="full">Full</option>
            </select>
          </label>
          <label>
            Height · {panel.height ?? 280} px
            <input
              className="block w-full"
              type="range"
              min="144"
              max="960"
              step="8"
              value={panel.height ?? 280}
              onPointerDown={() => {
                resizing.current = true
                setUndo([...undo.slice(-49), definition])
              }}
              onLostPointerCapture={() => {
                resizing.current = false
              }}
              onPointerUp={() => {
                resizing.current = false
              }}
              onBlur={() => {
                resizing.current = false
              }}
              onChange={(e) => update({ height: e.target.valueAsNumber })}
            />
          </label>
          <div className="flex gap-2">
            <Button variant="outline" disabled={index === 0} onClick={() => move(index, index - 1)}>
              Move up
            </Button>
            <Button variant="outline" disabled={index === panels.length - 1} onClick={() => move(index, index + 1)}>
              Move down
            </Button>
          </div>
          <Button
            variant="ghost"
            disabled={panels.length === 1}
            onClick={() => {
              const rest = panels.filter((p) => p.id !== selected)
              layout(rest)
              show(rest[Math.min(index, rest.length - 1)].id)
            }}
          >
            Remove panel
          </Button>
        </fieldset>
      </aside>
    ) : null

  function actions(item: PanelSpec) {
    if (!editing) return null
    const from = panels.findIndex((p) => p.id === item.id)
    return (
      <div className="flex" data-editor-panel={item.id}>
        <Button
          variant="ghost"
          size="icon"
          disabled={pending}
          className="touch-none cursor-grab"
          aria-label={'Move ' + item.title}
          title="Drag or use arrow keys"
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              e.preventDefault()
              move(from, from + (e.key === 'ArrowUp' ? -1 : 1))
            }
          }}
          onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerUp={(e) => {
            const target = document
              .elementFromPoint(e.clientX, e.clientY)
              ?.closest('[data-panel-id],article')
              ?.querySelector<HTMLElement>('[data-editor-panel]')
            if (target)
              move(
                from,
                panels.findIndex((p) => p.id === target.dataset.editorPanel),
              )
          }}
        >
          <GripVertical />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          disabled={pending}
          aria-label={'Edit ' + item.title}
          aria-pressed={selected === item.id}
          onClick={() => show(item.id)}
        >
          <SlidersHorizontal />
        </Button>
      </div>
    )
  }
  return { editing, picker, toolbar, settings, edit, actions }
}
