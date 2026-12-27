import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardPanel } from '@/components/ui/card'
import { Close } from '../components/icons'
import { ArrowDown as IconArrowDown } from 'lucide-react'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { Braces, Database, Folder, Monitor, Settings2 } from 'lucide-react'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'

const DECODER_PATH = [
  { Icon: Folder, label: 'Binlog file', detail: 'Path and offset' },
  { Icon: Braces, label: 'Decoder', detail: 'Normalized event' },
  { Icon: Database, label: 'Go core', detail: 'Index and services' },
  { Icon: Monitor, label: 'Web UI', detail: 'Events and details' },
]

const DECODER_CAPABILITIES = [
  { name: 'go-mysql', status: 'Built in', values: [true, true, true, true, true] },
  { name: 'mysqlbinlog', status: 'External', values: [true, false, false, false, true] },
  { name: 'connector-java', status: 'Planned', values: [null, null, null, null, null] },
]

interface ArchitectureProps {
  onClose?: () => void
  onOpenSettings?: () => void
}

function ArchitectureOverview({ onOpenSettings }: ArchitectureProps) {
  return (
    <section id="architecture-overview" className="architecture-overview" tabIndex={-1}>
      <h3 className="section-heading" tabIndex={-1}>
        How events reach the inspector
      </h3>
      <p>
        The decoder reads local binlogs and remote streams through the same path once the stream is written to disk.
      </p>
      <ol className="architecture-flow">
        {DECODER_PATH.map(({ Icon, label, detail }) => (
          <li key={label}>
            <strong>
              <Icon aria-hidden="true" />
              {label}
            </strong>
            <span>{detail}</span>
          </li>
        ))}
      </ol>
      <h3 className="section-heading">Decoder capabilities</h3>
      <Table aria-label="Decoder capabilities">
        <TableHeader>
          <TableRow>
            {['Adapter', 'Status', 'Full scan', 'Seek', 'Resume', 'Stream', 'Row images'].map((label) => (
              <TableHead key={label}>{label}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {DECODER_CAPABILITIES.map(({ name, status, values }) => (
            <TableRow key={name}>
              <TableCell className="data-text">{name}</TableCell>
              <TableCell>{status}</TableCell>
              {values.map((available, index) => (
                <TableCell key={index}>{available === null ? '-' : available ? 'Yes' : 'No'}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <p>
        The index stores metadata. Opening an event decodes its row values. Hex reads original bytes directly from the
        file.
      </p>
      <div className="architecture-roles-link">
        <div>
          <h3 className="section-heading">Decoder roles</h3>
          <p>Choose adapters for indexing, event details and comparison.</p>
        </div>
        {onOpenSettings && (
          <Button variant="outline" onClick={onOpenSettings}>
            <Settings2 aria-hidden="true" />
            Adapters & roles
          </Button>
        )}
      </div>
    </section>
  )
}

// In-app rendering of the pluggable-decoder architecture diagram, so anyone
// opening the tool can understand how it fits together. Mirrors
// docs/pluggable-architecture.html.

interface LayerProps {
  label: string
  children: ReactNode
  className?: string
  id?: string
}

function Layer({ label, children, className, id }: LayerProps) {
  return (
    <section id={id} className={`architecture-layer ${className ?? ''}`} tabIndex={-1}>
      <h4 className="architecture-layer-label" tabIndex={-1}>
        {label}
      </h4>
      {children}
    </section>
  )
}

function Arrow({ note }: { note: string }) {
  return (
    <div className="architecture-arrow">
      <IconArrowDown size={16} strokeWidth={1.8} aria-hidden="true" />
      <code>{note}</code>
    </div>
  )
}

function Box({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <Card className={`architecture-box ${className ?? ''}`}>
      <CardPanel>{children}</CardPanel>
    </Card>
  )
}

/** Plain-English meaning of each capability + the role/feature it unlocks.
 *  This is the canonical "what is what" the Settings page links to. */
const CAP_GLOSSARY: { cap: string; what: string; unlocks: string }[] = [
  {
    cap: 'FullScan',
    what: 'Decode an entire binlog file start-to-finish in one pass.',
    unlocks: 'indexer role - building the SQLite index',
  },
  {
    cap: 'SeekDecode',
    what: 'Decode a single event at a given byte offset, without reading the whole file first.',
    unlocks: 'detail role - the drawer & jump-to-position',
  },
  {
    cap: 'ResumeDecode',
    what: 'Resume decoding from the last committed offset via a true seek, instead of re-parsing the prefix.',
    unlocks: 'incremental append-index - the live tail',
  },
  {
    cap: 'RemoteStream',
    what: 'Connect to a live MySQL/MariaDB server as a replica and stream its binlog events.',
    unlocks: 'remote streaming',
  },
  {
    cap: 'RowImages',
    what: 'Decode the actual before/after column values carried inside row events.',
    unlocks: 'Rows & Diff views',
  },
]

function CapGlossary() {
  return (
    <div className="architecture-glossary" id="capabilities">
      <div className="architecture-box-title">What each capability means</div>
      {CAP_GLOSSARY.map(({ cap, what, unlocks }) => (
        <div key={cap} className="architecture-glossary-row">
          <Badge variant="secondary" size="sm" className="architecture-glossary-badge">
            {cap}
          </Badge>
          <div>
            {what} <span>→ unlocks {unlocks}.</span>
          </div>
        </div>
      ))}
    </div>
  )
}

function CapBadges({ caps }: { caps: string[] }) {
  return (
    <div className="architecture-badges">
      {caps.map((cap) => (
        <Badge key={cap} variant="secondary" size="sm">
          {cap}
        </Badge>
      ))}
    </div>
  )
}

export function ArchitectureContent({ onClose, onOpenSettings }: ArchitectureProps = {}) {
  const [section, setSection] = useState('overview')
  const contentRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const content = contentRef.current
    if (!content) return
    let scroller = content.parentElement
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement
    if (!scroller) return
    const viewport = scroller
    const updateSection = () => {
      const sections = Array.from(content.querySelectorAll<HTMLElement>('.architecture-sections > section[id]'))
      if (!sections.length) return
      if (
        viewport.scrollHeight > viewport.clientHeight &&
        viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 1
      ) {
        setSection(sections[sections.length - 1].id.replace('architecture-', ''))
        return
      }
      const edge = viewport.getBoundingClientRect().top + 48
      let current = sections[0]
      for (const candidate of sections) {
        if (candidate.getBoundingClientRect().top <= edge) current = candidate
      }
      setSection(current.id.replace('architecture-', ''))
    }
    viewport.addEventListener('scroll', updateSection, { passive: true })
    return () => viewport.removeEventListener('scroll', updateSection)
  }, [])
  return (
    <div className="architecture-content" ref={contentRef}>
      {/* Header */}
      {onClose && (
        <div className="architecture-header">
          <div>
            <div className="architecture-title">
              <code>binsight</code>
              <h3>- Pluggable Decoder Architecture</h3>
            </div>
            <p className="architecture-subtitle">
              Go core · no privileged library · adapters behind one interface · roles assigned by config
            </p>
          </div>
          {onClose && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close architecture view">
                    <Close aria-hidden="true" />
                  </Button>
                }
              />
              <TooltipPopup>Close architecture view</TooltipPopup>
            </Tooltip>
          )}
        </div>
      )}

      <div className="architecture-browser">
        <nav className="architecture-section-links" aria-label="Architecture sections">
          {[
            ['overview', 'Overview'],
            ['sources', 'Event sources'],
            ['contract', 'Decoder contract'],
            ['adapters', 'Adapters'],
            ['core', 'Core'],
            ['web', 'Web UI'],
          ].map(([id, label]) => (
            <a
              key={id}
              aria-current={section === id ? 'location' : undefined}
              href={`#architecture-${id}`}
              onClick={(event) => {
                event.preventDefault()
                setSection(id)
                const heading = document.getElementById(`architecture-${id}`)?.querySelector<HTMLElement>('h3, h4')
                heading?.focus({ preventScroll: true })
                heading?.scrollIntoView({ block: 'start' })
              }}
            >
              {label}
            </a>
          ))}
        </nav>
        <div className="architecture-sections">
          <ArchitectureOverview onOpenSettings={onOpenSettings} />
          <Layer id="architecture-sources" label="Event Sources">
            <div className="architecture-row">
              <Box>
                <div className="mb-1">Directory watch</div>
                <div>
                  Scan dir / <code>binlog.index</code> · magic-byte check · fsnotify tail of growing file (live mode A)
                </div>
              </Box>
              <Box>
                <div className="flex items-center gap-1.5 mb-1">
                  <span>Remote stream</span>
                  <Badge size="sm" variant="secondary">
                    shipped
                  </Badge>
                </div>
                <div>
                  Direct TCP connection to source MySQL/MariaDB server using replication protocol (live mode B). Spools
                  to temp binlog file, indexer processes identical code path. Exposes local port, browser interacts with
                  stream as a normal file. GTID-set resume (else file+pos), always txn-boundary aligned; cap + prune
                  retention.
                </div>
              </Box>
            </div>
          </Layer>

          <Arrow note="file path + offset" />

          {/* Interface */}
          <Layer id="architecture-contract" label="The Only Contract Core Knows" className="architecture-interface">
            <div className="architecture-cols">
              <Box>
                <pre className="architecture-pre">{`type Decoder interface {
    Name() string
    Capabilities() Capabilities
    Decode(ctx, src Source, opts DecodeOpts) (EventStream, error)
}`}</pre>
              </Box>
              <Box>
                <pre className="architecture-pre">{`type Capabilities struct {
    FullScan     bool // eligible: indexer
    SeekDecode   bool // eligible: detail view
    ResumeDecode bool // eligible: incremental append-index (true seek)
    RemoteStream bool // eligible: remote streaming
    RowImages    bool // decodes row values
}`}</pre>
              </Box>
            </div>
            <div className="architecture-glossary-panel">
              <CapGlossary />
            </div>
          </Layer>

          <Arrow note="implemented by" />

          {/* Adapters */}
          <Layer id="architecture-adapters" label="Adapters (2 shipped · 1 planned)">
            <div className="flex flex-col gap-2">
              <div className="architecture-row">
                <Box className="architecture-builtin">
                  <div className="flex items-center gap-1.5 mb-1">
                    <span>go-mysql</span>
                    <Badge size="sm" variant="secondary">
                      builtin · in-process
                    </Badge>
                  </div>
                  <div>
                    Default indexer + detail + stream. Compiled in, but holds no special status - just adapter #1.
                  </div>
                  <CapBadges caps={['FullScan', 'SeekDecode', 'ResumeDecode', 'RemoteStream', 'RowImages']} />
                </Box>
                <Box className="architecture-exec">
                  <div className="flex items-center gap-1.5 mb-1">
                    <span>mysqlbinlog</span>
                    <Badge size="sm" variant="warning">
                      exec · subprocess
                    </Badge>
                  </div>
                  <div>
                    Wraps the official CLI, parses its text → JSON-lines. Output marked{' '}
                    <code>decode_confidence: partial</code> where text is lossy.
                  </div>
                  <CapBadges caps={['FullScan', 'RowImages']} />
                </Box>
                <Box className="architecture-exec architecture-planned">
                  <div className="flex items-center gap-1.5 mb-1">
                    <span>connector-java</span>
                    <Badge size="sm" variant="warning">
                      exec · subprocess
                    </Badge>
                    <Badge size="sm" variant="secondary">
                      planned
                    </Badge>
                  </div>
                  <div>
                    Planned: ~200-line CLI wrapping mysql-binlog-connector-java (Debezium family) → JSON-lines. Drop-in:
                    register in config, zero core changes. Not yet implemented.
                  </div>
                  <CapBadges caps={['FullScan', 'SeekDecode', 'RowImages']} />
                </Box>
              </div>

              <div className="architecture-cols">
                {/* roles */}
                <div className="architecture-roles">
                  <div className="mb-1.5">roles, not hardcode (configured in Settings)</div>
                  <pre className="architecture-pre">{`adapters:
  go-mysql:       { type: builtin }
  mysqlbinlog:    { type: exec }
  connector-java: { type: exec }   # planned

roles:
  indexer: go-mysql                # swap → re-index prompted
  detail:  go-mysql
  diff:    [go-mysql, mysqlbinlog] # N-way compare set
  stream:  go-mysql                # shipped`}</pre>
                </div>

                {/* normalized event schema */}
                <div className="architecture-roles architecture-schema">
                  <div className="mb-1.5">normalized event schema v1 - the real coupling point</div>
                  <div className="architecture-schema-layers">
                    <Box>
                      <div className="mb-1">header</div>
                      <div>
                        19-byte common header. Mandatory. Byte-identical across correct adapters - disagreement = broken
                        adapter.
                      </div>
                    </Box>
                    <Box>
                      <div className="mb-1">decoded</div>
                      <div>Best-effort canonical decode: tables, row values, SQL. Adapters fill what they can.</div>
                    </Box>
                    <Box>
                      <div className="mb-1">native</div>
                      <div>
                        Adapter-specific rendering, opaque. Preserved verbatim - this is what the diff view compares.
                      </div>
                    </Box>
                  </div>
                </div>
              </div>
            </div>
          </Layer>

          <Arrow note="JSON-lines (exec) / structs (builtin) - same schema" />

          {/* Core */}
          <Layer id="architecture-core" label="Core (Go binary)">
            <div className="architecture-cols">
              <Box>
                <div className="mb-1">Indexer</div>
                <div>
                  Streams events from the <code>indexer</code>-role adapter. Metadata only - no row values. On growth it{' '}
                  <strong>true-seeks from the committed boundary</strong> (<code>last_indexed_offset</code>) and appends
                  only the new tail. Positions come from a running byte accumulator, so &gt; 4 GiB files (uint32{' '}
                  <code>end_log_pos</code> wrap) index correctly.
                </div>
              </Box>
              <Box>
                <div className="mb-1">SQLite index</div>
                <div>
                  <code>files · events · txns · tables · anomalies · decode_errors</code>
                  <br />
                  Metadata only. Records which adapter built it. A post-index anomaly engine flags oversized/long txns
                  and the 4 GiB position wrap.
                </div>
              </Box>
              <Box>
                <div className="mb-1">Diff engine</div>
                <div>
                  Lazy, per-event, at click time: runs all <code>diff</code>-role adapters at one offset, aligns by
                  schema layer, flags disagreements.
                </div>
              </Box>
              <Box>
                <div className="mb-1">Hex service</div>
                <div>
                  Adapter-independent. Raw bytes read straight from the file via offset, header fields annotated + CRC32
                  checked.
                </div>
              </Box>
            </div>
          </Layer>

          <Arrow note="REST/JSON + SSE" />

          {/* Web UI */}
          <Layer id="architecture-web" label="Web UI (React + TS · go:embed · localhost)">
            <div className="architecture-row">
              <Box>
                <div className="mb-1">Event list</div>
                <div>
                  Cursor-paginated on <code>pos</code>; filters compose: type / db / table / txn / position.
                  Txn-grouped.
                </div>
              </Box>
              <Box>
                <div className="mb-1">Detail drawer</div>
                <div>Type-aware: row before/after, TABLE_MAP mapping, GTID/XID, diff, hex, raw JSON.</div>
              </Box>
              <Box>
                <div className="mb-1">Transactions</div>
                <div>GTID → BEGIN → rows → Xid grouped; rows in/up/del, duration, incomplete flagged.</div>
              </Box>
              <Box>
                <div className="mb-1">Tables</div>
                <div>Per-table column types, op counts, row counts, byte share.</div>
              </Box>
            </div>
          </Layer>
        </div>
      </div>
    </div>
  )
}

export default function ArchitectureView(props: ArchitectureProps = {}) {
  return <ArchitectureContent {...props} />
}
