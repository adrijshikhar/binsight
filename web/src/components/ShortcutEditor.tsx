import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { RotateCcw, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DEFAULT_SHORTCUT_BINDINGS,
  SHORTCUT_COMMANDS,
  formatShortcut,
  hasShortcutModifiers,
  shortcutConflict,
  type ShortcutBindings,
  type ShortcutId,
} from '@/lib/shortcuts'

interface ShortcutEditorProps {
  bindings: ShortcutBindings
  focusedCommand?: ShortcutId
  recording: ShortcutId | null
  onRecordingChange: (id: ShortcutId | null) => void
  onChange: (bindings: ShortcutBindings) => void
}

export function ShortcutEditor({
  bindings,
  focusedCommand,
  recording,
  onRecordingChange,
  onChange,
}: ShortcutEditorProps) {
  const [error, setError] = useState('')
  const focusTarget = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    focusTarget.current?.focus({ preventScroll: true })
    focusTarget.current?.scrollIntoView?.({ block: 'nearest' })
  }, [focusedCommand])

  const start = (id: ShortcutId) => {
    setError('')
    onRecordingChange(id)
  }
  const assign = (id: ShortcutId, key: string | null) => {
    const problem = key && shortcutConflict(bindings, id, key)
    setError(problem || '')
    if (problem) {
      onRecordingChange(id)
      return
    }
    onChange({ ...bindings, [id]: key })
    onRecordingChange(null)
  }
  const record = (event: KeyboardEvent<HTMLButtonElement>, id: ShortcutId) => {
    if (recording !== id || event.nativeEvent.isComposing || event.repeat) return
    if (['Control', 'Alt', 'Meta', 'Shift'].includes(event.key)) return
    if (event.key === 'Tab') {
      onRecordingChange(null)
      return
    }
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') {
      onRecordingChange(null)
    } else if (hasShortcutModifiers(event.nativeEvent)) {
      setError('Choose one key without Control, Alt or Meta. Shift can enter punctuation.')
    } else {
      assign(id, event.key.toLowerCase())
    }
  }

  return (
    <div className="shortcut-editor">
      <h3 className="section-heading">Keyboard shortcuts</h3>
      <p>Select a key to change it. Shortcuts are saved in this browser.</p>
      {(['Events', 'Workspace'] as const).map((scope) => (
        <section key={scope} className="help-shortcut-group">
          <h4 className="panel-heading">{scope}</h4>
          {SHORTCUT_COMMANDS.filter((command) => command.scope === scope).map(({ id, label }) => {
            const listening = recording === id
            const problem = listening && error
            const description = `shortcut-${id}`
            return (
              <div key={id} className="shortcut-editor-row">
                <span>{label}</span>
                <Button
                  data-labeled
                  id={`record-shortcut-${id}`}
                  ref={focusedCommand === id ? focusTarget : undefined}
                  variant="outline"
                  aria-label={`Record ${label}`}
                  aria-describedby={description}
                  aria-invalid={!!problem}
                  onClick={() => start(id)}
                  onKeyDown={(event) => record(event, id)}
                >
                  {listening ? 'Press a key...' : formatShortcut(bindings[id])}
                </Button>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Clear ${label}`}
                        disabled={bindings[id] === null}
                        onClick={() => assign(id, null)}
                      >
                        <X aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipPopup>Clear binding</TooltipPopup>
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label={`Reset ${label}`}
                        disabled={bindings[id] === DEFAULT_SHORTCUT_BINDINGS[id]}
                        onClick={() => {
                          assign(id, DEFAULT_SHORTCUT_BINDINGS[id])
                          document.getElementById(`record-shortcut-${id}`)?.focus()
                        }}
                      >
                        <RotateCcw aria-hidden="true" />
                      </Button>
                    }
                  />
                  <TooltipPopup>Reset binding</TooltipPopup>
                </Tooltip>
                <span
                  id={description}
                  className={problem ? 'shortcut-error' : 'sr-only'}
                  role={problem ? 'alert' : undefined}
                >
                  {problem || (listening ? 'Press a key or Escape to cancel recording.' : formatShortcut(bindings[id]))}
                </span>
              </div>
            )
          })}
        </section>
      ))}
      <Button
        data-labeled
        variant="link"
        onClick={() => {
          onRecordingChange(null)
          onChange(DEFAULT_SHORTCUT_BINDINGS)
        }}
      >
        Restore defaults
      </Button>
    </div>
  )
}
