import { useId, useRef, useState } from 'react'
import type React from 'react'
import KindBadge from './KindBadge'
import FilterMultiSelect from './FilterMultiSelect'
import { CornerDownRight, ListFilter, Search, XIcon } from 'lucide-react'
import { Input } from '@/components/ui/input'

import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipTrigger, TooltipPopup } from '@/components/ui/tooltip'
import { RadioGroupPrimitive, RadioPrimitive } from '@/components/ui/radio-group'
import { segmentedControlRootClassName, segmentedControlItemVariants } from '@/lib/segmented-control'

export interface Filters {
  types: string[]
  dbs: string[]
  tables: string[]
  q: string
  from_pos: number
  to_pos: number
}

export const emptyFilters: Filters = { types: [], dbs: [], tables: [], q: '', from_pos: 0, to_pos: 0 }

const EVENT_TYPES = [
  'QUERY',
  'TABLE_MAP',
  'WRITE_ROWS_V1',
  'WRITE_ROWS_V2',
  'UPDATE_ROWS_V1',
  'UPDATE_ROWS_V2',
  'DELETE_ROWS_V1',
  'DELETE_ROWS_V2',
  'XID',
  'GTID',
  'ANONYMOUS_GTID',
  'ROTATE',
  'FORMAT_DESCRIPTION',
  'PREVIOUS_GTIDS',
  'STOP',
]

export interface FilterBarProps {
  filters: Filters
  grouped: boolean
  txnIds: number[]
  dbOptions: string[]
  tableOptions: string[]
  tableDatabases?: Map<string, string[]>
  transactionOrdinals?: ReadonlyMap<number, number>
  onChangeTxns?: (txnIds: number[]) => void
  searchShortcut?: string
  onChange: (f: Filters) => void
  onRemoveTxn: (id: number) => void
  onToggleGrouped: () => void
  onJump: (pos: number) => void
  searchRef?: React.RefObject<HTMLInputElement | null>
  live?: boolean
  onToggleLive?: (live: boolean) => void
}

export default function FilterBar(props: FilterBarProps) {
  const { filters, txnIds } = props
  const jumpId = useId()
  const filtersId = useId()
  const [panel, setPanel] = useState<'filters' | 'jump' | null>(null)
  const [jump, setJump] = useState('')
  const [jumpInvalid, setJumpInvalid] = useState(false)
  const internalRef = useRef<HTMLInputElement>(null)
  const qRef = props.searchRef ?? internalRef

  const jumpRef = useRef<HTMLInputElement>(null)
  const jumpTrigger = useRef<HTMLButtonElement>(null)
  const filtersTrigger = useRef<HTMLButtonElement>(null)
  const toolsRef = useRef<HTMLDivElement>(null)

  const handleJump = () => {
    if (jump.trim() === '') return
    const p = Number(jump)
    if (!/^\d+$/.test(jump.trim()) || !Number.isSafeInteger(p)) {
      setJumpInvalid(true)
      return
    }
    setJumpInvalid(false)
    props.onJump(p)
    setPanel(null)
    jumpTrigger.current?.focus()
  }

  const hasActiveFilters =
    filters.types.length > 0 ||
    filters.dbs.length > 0 ||
    filters.tables.length > 0 ||
    txnIds.length > 0 ||
    !!filters.q ||
    !!filters.from_pos ||
    !!filters.to_pos

  const transactionLabel = (id: number) => {
    const ordinal = props.transactionOrdinals?.get(id)
    return ordinal === undefined ? `Transaction ID ${id}` : `Txn ${ordinal}`
  }
  const onRemove = (remove: () => void) => {
    remove()
    window.requestAnimationFrame(() => {
      const next = toolsRef.current?.querySelector<HTMLElement>('[data-filter-remove]')
      ;(next ?? qRef.current)?.focus()
    })
  }

  const jumpControls = (
    <div id={jumpId} className="events-jump-panel" hidden={panel !== 'jump'}>
      <div className="events-jump-control flex items-center gap-2">
        <Input
          ref={jumpRef}
          aria-label="Jump to byte position"
          aria-invalid={jumpInvalid}
          aria-describedby={jumpInvalid ? `${jumpId}-error` : undefined}
          placeholder="Byte position"
          inputMode="numeric"
          value={jump}
          onChange={(e) => {
            setJump(e.target.value)
            if (jumpInvalid) setJumpInvalid(false)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') handleJump()
          }}
        />
        <Button
          data-labeled
          type="button"
          onClick={handleJump}
          disabled={jump.trim() === ''}
          aria-label="Go to position"
          variant="outline"
        >
          Go
        </Button>
      </div>
      {jumpInvalid && (
        <div id={`${jumpId}-error`} role="alert">
          Enter a valid byte offset.
        </div>
      )}
    </div>
  )

  return (
    <div
      className="events-toolbar"
      ref={toolsRef}
      onKeyDownCapture={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || !panel) return
        event.preventDefault()
        // Leave the first Escape to the open combobox. Once closed, intercept
        // Escape before the input can clear active filters.
        if (panel === 'filters' && event.currentTarget.querySelector('[role="combobox"][aria-expanded="true"]')) return
        event.stopPropagation()
        setPanel(null)
        const trigger = panel === 'filters' ? filtersTrigger : jumpTrigger
        trigger.current?.focus()
      }}
    >
      <div className="events-toolbar-primary">
        <div className="events-search-field">
          <Search size={14} aria-hidden="true" />
          <Input
            ref={qRef}
            aria-label="Search event summary"
            placeholder="Search summary"
            value={filters.q}
            onChange={(e) => props.onChange({ ...filters, q: e.target.value })}
          />
          {props.searchShortcut && (
            <kbd className="events-search-shortcut" aria-hidden="true">
              {props.searchShortcut}
            </kbd>
          )}
        </div>
        <Button
          data-labeled
          ref={filtersTrigger}
          variant="outline"
          aria-expanded={panel === 'filters'}
          aria-controls={filtersId}
          onClick={() => setPanel(panel === 'filters' ? null : 'filters')}
        >
          <ListFilter /> Filters
        </Button>
        <Button
          data-labeled
          ref={jumpTrigger}
          variant="outline"
          aria-expanded={panel === 'jump'}
          aria-controls={jumpId}
          aria-label="Jump to position"
          onClick={() => {
            setPanel(panel === 'jump' ? null : 'jump')
            if (panel !== 'jump') window.requestAnimationFrame(() => jumpRef.current?.focus())
          }}
        >
          <CornerDownRight /> <span className="jump-label">Jump to position</span>
        </Button>
        {props.onToggleLive && (
          <Tooltip>
            <TooltipTrigger render={<label className="events-live-control" />}>
              Live
              <Switch
                checked={props.live ?? false}
                onCheckedChange={props.onToggleLive}
                aria-label="Follow new events as they are indexed"
              />
            </TooltipTrigger>
            <TooltipPopup>Follow new events as they are indexed</TooltipPopup>
          </Tooltip>
        )}
        <RadioGroupPrimitive
          aria-label="View mode"
          className={segmentedControlRootClassName}
          value={props.grouped ? 'grouped' : 'flat'}
          onValueChange={(val) => {
            const wantsGrouped = val === 'grouped'
            if (wantsGrouped !== props.grouped) props.onToggleGrouped()
          }}
        >
          <RadioPrimitive.Root
            className={segmentedControlItemVariants({ className: 'grow', state: 'checked' })}
            value="flat"
            aria-label="Flat"
          >
            Flat
          </RadioPrimitive.Root>
          <RadioPrimitive.Root
            className={segmentedControlItemVariants({ className: 'grow', state: 'checked' })}
            value="grouped"
            aria-label="Grouped"
          >
            Grouped
          </RadioPrimitive.Root>
        </RadioGroupPrimitive>
      </div>
      <div className="events-toolbar-details">
        {jumpControls}
        <div id={filtersId} className="events-filter-options" hidden={panel !== 'filters'}>
          <FilterMultiSelect
            label="Type"
            summaryNoun="types"
            options={EVENT_TYPES}
            value={filters.types}
            onChange={(types) => props.onChange({ ...filters, types })}
            renderOption={(item) => <KindBadge typeName={item} size="sm" />}
          />

          <FilterMultiSelect
            label="Database"
            summaryNoun="dbs"
            options={props.dbOptions}
            value={filters.dbs}
            onChange={(dbs) => props.onChange({ ...filters, dbs })}
          />

          <FilterMultiSelect
            label="Table"
            summaryNoun="tables"
            options={props.tableOptions}
            value={filters.tables}
            onChange={(tables) => props.onChange({ ...filters, tables })}
            renderOption={(table) => (
              <>
                {table}
                {props.tableDatabases?.get(table)?.length ? (
                  <span className="event-option-context">{props.tableDatabases.get(table)?.join(', ')}</span>
                ) : null}
              </>
            )}
          />
          {props.onChangeTxns && (
            <FilterMultiSelect
              label="Transaction"
              summaryNoun="transactions"
              options={Array.from(props.transactionOrdinals?.keys() ?? [], String)}
              value={txnIds.map(String)}
              onChange={(ids) => props.onChangeTxns?.(ids.map(Number))}
              renderOption={(id) => transactionLabel(Number(id))}
            />
          )}
        </div>
        {hasActiveFilters && (
          <div className="events-filter-chips" role="group" aria-label="Active filters">
            {filters.types.map((t) => (
              <Button
                data-labeled
                variant="outline"
                data-filter-remove
                key={`type-${t}`}
                aria-label={`Remove ${t} filter`}
                onClick={() =>
                  onRemove(() => props.onChange({ ...filters, types: filters.types.filter((x) => x !== t) }))
                }
              >
                <KindBadge typeName={t} size="sm" />
                <XIcon />
              </Button>
            ))}
            {filters.dbs.map((db) => (
              <Button
                data-labeled
                variant="outline"
                data-filter-remove
                key={`db-${db}`}
                aria-label={`Remove database ${db} filter`}
                onClick={() => onRemove(() => props.onChange({ ...filters, dbs: filters.dbs.filter((x) => x !== db) }))}
              >
                <span className="filter-choice-label" title={db}>
                  db: {db}
                </span>
                <XIcon />
              </Button>
            ))}
            {filters.tables.map((tbl) => (
              <Button
                data-labeled
                variant="outline"
                data-filter-remove
                key={`tbl-${tbl}`}
                aria-label={`Remove table ${tbl} filter`}
                onClick={() =>
                  onRemove(() => props.onChange({ ...filters, tables: filters.tables.filter((x) => x !== tbl) }))
                }
              >
                <span className="filter-choice-label" title={tbl}>
                  table: {tbl}
                </span>
                <XIcon />
              </Button>
            ))}

            {/* Active transaction badges */}
            {txnIds.map((id) => (
              <Button
                data-labeled
                variant="outline"
                data-filter-remove
                key={`tx-${id}`}
                aria-label={`Remove ${transactionLabel(id)} filter`}
                onClick={() => onRemove(() => props.onRemoveTxn(id))}
              >
                <span className="filter-choice-label">{transactionLabel(id)}</span>
                <XIcon />
              </Button>
            ))}

            {/* Clear all filters */}
            {hasActiveFilters && (
              <Button
                data-labeled
                variant="ghost"
                type="button"
                onClick={() => {
                  props.onChange(emptyFilters)
                  if (props.onChangeTxns) props.onChangeTxns([])
                  else txnIds.forEach((id) => props.onRemoveTxn(id))
                  qRef.current?.focus()
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
