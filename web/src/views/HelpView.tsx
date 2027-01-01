import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogFooter, DialogHeader, DialogPopup, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Tabs, TabsList, TabsPanel, TabsTab } from '@/components/ui/tabs'
import { Tooltip, TooltipPopup, TooltipTrigger } from '@/components/ui/tooltip'
import { formatShortcut, SHORTCUT_COMMANDS, useShortcutBindings, type ShortcutId } from '@/lib/shortcuts'

const TOPICS = {
  keyboard: 'Keyboard shortcuts',
  paging: 'Paging & tooltips',
  missing: 'Missing results',
}

export type HelpTopic = keyof typeof TOPICS

type HelpItem = {
  id: string
  topic: HelpTopic
  label: string
  group?: string
  key?: string
  shortcut?: ShortcutId
  body?: string
}

const FIXED_KEYS = [
  { label: 'Go to the entered byte position', group: 'Events', key: 'Enter' },
  { label: 'Open the focused row', group: 'Navigation', key: 'Enter or Space' },
  { label: 'Move to the next control', group: 'Navigation', key: 'Tab' },
  { label: 'Move to the previous control', group: 'Navigation', key: 'Shift + Tab' },
  { label: 'Switch sections in Settings', group: 'Navigation', key: 'Up or Down' },
  { label: 'Close the active dialog', group: 'Navigation', key: 'Escape' },
  { label: 'Move the focused divider', group: 'Workspace', key: 'Left or Right' },
]

const ARTICLES: HelpItem[] = [
  {
    id: 'row-images',
    topic: 'paging',
    label: 'Page through row images',
    body: 'The inspector shows up to 50 row images per page. Previous and Next keep the same event selected.',
  },
  {
    id: 'hex-absolute',
    topic: 'paging',
    label: 'Page through original bytes',
    body: 'The Hex tab reads windows of up to 4 KiB. The ranges show absolute file offsets, including the final byte of each window.',
  },
  {
    id: 'annotations',
    topic: 'paging',
    label: 'Reveal clipped text and byte annotations',
    body: 'Focus or hover a clipped value to see its full text. In Hex, focus or hover a byte to see its offset and field.',
  },
  {
    id: 'filters',
    topic: 'missing',
    label: 'Active filters',
    body: 'A search or filter can hide the records you expect. Review the active filters in Events and use Clear filters to widen the results.',
  },
  {
    id: 'boundaries',
    topic: 'missing',
    label: 'Missing transaction boundaries',
    body: 'Some events have no recorded transaction boundary. Open Events and switch to Flat to see them alongside transaction events.',
  },
  {
    id: 'table-maps',
    topic: 'missing',
    label: 'Missing table maps',
    body: 'A row event may lack its table name when its TABLE_MAP event is outside the file. Find the event by byte position and inspect Hex.',
  },
  {
    id: 'ddl',
    topic: 'missing',
    label: 'No schema changes in this file',
    body: 'Schema / DDL shows changes recorded in the selected file. Choose an earlier file to look for CREATE or ALTER statements.',
  },
  {
    id: 'decoder',
    topic: 'missing',
    label: 'Decoded fields are unavailable',
    body: 'Decoders may supply different fields. Diff shows which sources reported a value. View Hex for the original bytes.',
  },
  {
    id: 'load-error',
    topic: 'missing',
    label: 'Data failed to load',
    body: 'A failed request does not mean the file is empty. Retry without changing your filters.',
  },
]

const ROW_RANGES = ['Rows 1 to 50 of 120', 'Rows 51 to 100 of 120', 'Rows 101 to 120 of 120']
const BYTE_RANGES = ['File bytes 1,024 to 5,119', 'File bytes 5,120 to 9,215']

function PagingExample({ ranges }: { ranges: string[] }) {
  const [position, setPosition] = useState(0)
  const previous = useRef<HTMLButtonElement>(null)
  const next = useRef<HTMLButtonElement>(null)
  const focus = useRef<typeof previous | null>(null)
  useLayoutEffect(() => {
    focus.current?.current?.focus()
    focus.current = null
  }, [position])
  const move = (delta: number) => {
    const page = position + delta
    if (page === 0) focus.current = next
    if (page === ranges.length - 1) focus.current = previous
    setPosition(page)
  }
  return (
    <div className="help-example">
      <output className="data-text" aria-live="polite">
        {ranges[position]}
      </output>
      <Button data-labeled variant="outline" ref={previous} disabled={position === 0} onClick={() => move(-1)}>
        Previous
      </Button>
      <Button
        data-labeled
        variant="outline"
        ref={next}
        disabled={position === ranges.length - 1}
        onClick={() => move(1)}
      >
        Next
      </Button>
    </div>
  )
}

interface HelpViewProps {
  opened: boolean
  onClose: () => void
  onCustomize: (command?: ShortcutId) => void
  initialTopic?: HelpTopic
  returnFocus?: HTMLElement | null
}

export default function HelpView({
  opened,
  onClose,
  onCustomize,
  initialTopic = 'keyboard',
  returnFocus,
}: HelpViewProps) {
  const bindings = useShortcutBindings()
  const [topicOverride, setTopic] = useState<HelpTopic | null>(null)
  const [query, setQuery] = useState('')
  const [match, setMatch] = useState<HelpItem | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const selectedItem = useRef<string | null>(null)
  const savedScroll = useRef(0)
  const handingOff = useRef(false)
  const topic = topicOverride ?? initialTopic
  const keywords = query.trim().toLowerCase()

  const shortcutItems: HelpItem[] = [
    ...SHORTCUT_COMMANDS.map(({ id, label, scope }): HelpItem => ({
      id,
      label,
      group: scope,
      topic: 'keyboard',
      key: formatShortcut(bindings[id]),
      shortcut: id,
    })),
    ...FIXED_KEYS.map(({ label, group, key }): HelpItem => ({ id: label, label, group, key, topic: 'keyboard' })),
  ]
  const results =
    keywords && !match
      ? [...shortcutItems, ...ARTICLES].filter((item) =>
          [item.label, item.body, item.group, item.key, TOPICS[item.topic]].join(' ').toLowerCase().includes(keywords),
        )
      : null

  const clear = () => {
    setQuery('')
    setMatch(null)
    searchRef.current?.focus()
  }
  const close = () => {
    clear()
    setTopic(null)
    savedScroll.current = 0
    onClose()
  }
  const jump = (item: HelpItem) => {
    selectedItem.current = item.id
    setMatch(item)
    setTopic(item.topic)
  }
  const focusMatch = (item: HelpItem, node: HTMLElement | null) => {
    if (!node || selectedItem.current !== item.id) return
    selectedItem.current = null
    node.scrollIntoView?.({ block: 'nearest' })
    node.focus({ preventScroll: true })
  }

  return (
    <Dialog
      open={opened}
      onOpenChange={(open, details) => {
        if (open) return
        if (details.reason === 'escape-key' && query) {
          details.cancel()
          clear()
          return
        }
        close()
      }}
    >
      <DialogPopup
        className="help-dialog"
        initialFocus={searchRef}
        finalFocus={() => (handingOff.current ? false : (returnFocus ?? true))}
        closeProps={{ 'aria-label': 'Close Help' }}
      >
        <DialogHeader>
          <DialogTitle className="view-heading">Help</DialogTitle>
          <Input
            ref={searchRef}
            type="search"
            aria-label="Search Help"
            placeholder="Search by action, key or topic"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setMatch(null)
            }}
          />
        </DialogHeader>
        <Tabs
          className="help-topics"
          value={topic}
          onValueChange={(value) => {
            setTopic(value as HelpTopic)
            setQuery('')
            setMatch(null)
            if (panel.current) panel.current.scrollTop = 0
          }}
        >
          <TabsList variant="underline" aria-label="Help topics" className="workspace-underlined-tabs help-topic-list">
            {(Object.keys(TOPICS) as HelpTopic[]).map((key) => (
              <TabsTab key={key} value={key}>
                {TOPICS[key]}
              </TabsTab>
            ))}
          </TabsList>
          <TabsPanel
            className="help-results"
            value={topic}
            ref={(node) => {
              panel.current = node
              if (node && opened && handingOff.current) {
                node.scrollTop = savedScroll.current
                handingOff.current = false
              }
            }}
          >
            {results ? (
              <>
                <p role="status">
                  {results.length ? `${results.length} ${results.length === 1 ? 'result' : 'results'}` : 'No matches'}
                </p>
                {results.length ? (
                  results.map((item) => (
                    <Button
                      data-labeled
                      key={item.id}
                      variant="ghost"
                      className="help-search-result"
                      onClick={() => jump(item)}
                    >
                      {item.label}
                      <span>{TOPICS[item.topic]}</span>
                    </Button>
                  ))
                ) : (
                  <Button data-labeled variant="outline" onClick={clear}>
                    Clear search
                  </Button>
                )}
              </>
            ) : topic === 'keyboard' ? (
              ['Events', 'Navigation', 'Workspace'].map((group) => (
                <section key={group} className="help-shortcut-group">
                  <h3 className="panel-heading">{group}</h3>
                  <dl>
                    {shortcutItems
                      .filter((item) => item.group === group)
                      .map((item) => (
                        <div
                          key={item.id}
                          className="help-shortcut-line"
                          tabIndex={-1}
                          ref={(node) => focusMatch(item, node)}
                        >
                          <dt>{item.label}</dt>
                          <dd>{item.key === 'Unassigned' ? item.key : <kbd>{item.key}</kbd>}</dd>
                        </div>
                      ))}
                  </dl>
                </section>
              ))
            ) : (
              ARTICLES.filter((item) => item.topic === topic).map((item) => (
                <section key={item.id} className="help-article" tabIndex={-1} ref={(node) => focusMatch(item, node)}>
                  <h3 className="section-heading">{item.label}</h3>
                  <p>{item.body}</p>
                  {item.id === 'row-images' && <PagingExample ranges={ROW_RANGES} />}
                  {item.id === 'hex-absolute' && <PagingExample ranges={BYTE_RANGES} />}
                  {item.id === 'annotations' && (
                    <div className="help-example">
                      <code>53 32 23 6A</code>
                      <Tooltip>
                        <TooltipTrigger
                          render={
                            <Button variant="outline" aria-label="Inspect example byte 02">
                              02
                            </Button>
                          }
                        />
                        <TooltipPopup>File offset 5,216 · type code · QUERY</TooltipPopup>
                      </Tooltip>
                      <code>01 00 00</code>
                    </div>
                  )}
                </section>
              ))
            )}
          </TabsPanel>
        </Tabs>
        <DialogFooter className="help-footer">
          <Button
            data-labeled
            variant="link"
            onClick={() => {
              savedScroll.current = panel.current?.scrollTop ?? 0
              handingOff.current = true
              onCustomize(match?.shortcut ?? (results && results.length === 1 ? results[0].shortcut : undefined))
            }}
          >
            Customize shortcuts <ArrowRight aria-hidden="true" />
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  )
}
