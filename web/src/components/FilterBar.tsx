import { useId, useRef, useState } from 'react'
import type React from 'react'
import KindBadge from './KindBadge'
import FilterMultiSelect from './FilterMultiSelect'
import { IconX } from '@tabler/icons-react'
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
  const liveId = useId()
  const [jump, setJump] = useState('')
  const [jumpInvalid, setJumpInvalid] = useState(false)
  const internalRef = useRef<HTMLInputElement>(null)
  const qRef = props.searchRef ?? internalRef

  const handleJump = () => {
    if (jump.trim() === '') return
    const p = Number(jump)
    if (!/^\d+$/.test(jump) || !Number.isSafeInteger(p)) {
      setJumpInvalid(true)
      return
    }
    setJumpInvalid(false)
    props.onJump(p)
  }

  const hasActiveFilters =
    filters.q !== '' || filters.from_pos !== 0 || filters.to_pos !== 0 ||
    filters.types.length > 0 || filters.dbs.length > 0 || filters.tables.length > 0 || txnIds.length > 0

  const focusAfterRemoval = (button: HTMLElement) => {
    const buttons = Array.from(button.parentElement!.querySelectorAll<HTMLElement>('[data-filter-remove]'))
    const index = buttons.indexOf(button)
    const neighbor = buttons[index + 1] ?? buttons[index - 1]
    setTimeout(() => (neighbor?.isConnected ? neighbor : qRef.current)?.focus(), 0)
  }

  return (
    <div className="flex flex-col">
      {/* Tier 1: View mode, universal search, live toggle, jump to position */}
      <div className="events-toolbar-primary flex flex-wrap items-center gap-3 border-b p-3">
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

        <div className="min-w-40 flex-1 basis-64">
          <Input
            ref={qRef as React.Ref<HTMLInputElement>}
            aria-label="Search event summary"
          placeholder="Search summary…"
            value={filters.q}
            onChange={(e) => props.onChange({ ...filters, q: e.target.value })}
            className="w-full"
          />
        </div>

          <div className="events-toolbar-secondary flex flex-wrap items-center gap-3">
          {props.onToggleLive && (
            <Tooltip>
              <TooltipTrigger
                render={
                  <label htmlFor={liveId} className="flex items-center gap-1.5 cursor-pointer">
                    <Switch
                      id={liveId}
                      checked={props.live ?? false}
                      onCheckedChange={(checked) => props.onToggleLive?.(checked)}
                      aria-label="Follow new events as they are indexed"
                    />
                    <span>Live</span>
                  </label>
                }
              />
              <TooltipPopup>Tail new events incrementally as they arrive</TooltipPopup>
            </Tooltip>
          )}

          <div className="events-jump-control flex items-center gap-1 flex-nowrap">
            <Input
              aria-label="Jump to byte position"
              aria-invalid={jumpInvalid}
              aria-describedby={jumpInvalid ? 'jump-err' : undefined}
          placeholder="Jump to position…"
              value={jump}
              onChange={(e) => {
                setJump(e.target.value)
                if (jumpInvalid) setJumpInvalid(false)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleJump()
              }}
              className="w-40"
            />
            <Button
              type="button"
              onClick={handleJump}
              disabled={jump.trim() === ''}
              aria-label="Go to position"
              variant="outline"
            >
              Go
            </Button>
          </div>
        </div>
      </div>

      {jumpInvalid && (
        <div
          id="jump-err"
          role="alert"
          aria-live="polite"
          className="px-4 py-0.5 text-destructive text-destructive-foreground"
        >
          enter a valid byte offset
        </div>
      )}

      {/* Tier 2: Filters row with Type, Database, Table multi-selects and active filter chips */}
      <div className="flex flex-wrap items-center gap-2 border-b p-3">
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
        />

        {/* Active filter pills */}
        {(filters.types.length > 0 || filters.dbs.length > 0 || filters.tables.length > 0 || txnIds.length > 0) && (
          <span>Active:</span>
        )}
        {filters.types.map((t) => (
          <Button
            variant="outline"
            data-filter-remove
            key={`type-${t}`}
            aria-label={`Remove ${t} filter`}
            onClick={(e) => {
              focusAfterRemoval(e.currentTarget)
              props.onChange({ ...filters, types: filters.types.filter((x) => x !== t) })
            }}
          >
            <KindBadge typeName={t} size="sm" />
            <IconX aria-hidden="true" />
          </Button>
        ))}
        {filters.dbs.map((db) => (
          <Button
            variant="outline"
            data-filter-remove
            key={`db-${db}`}
            aria-label={`Remove database ${db} filter`}
            onClick={(e) => {
              focusAfterRemoval(e.currentTarget)
              props.onChange({ ...filters, dbs: filters.dbs.filter((x) => x !== db) })
            }}
          >
            Db: <span translate="no">{db}</span>
            <IconX aria-hidden="true" />
          </Button>
        ))}
        {filters.tables.map((tbl) => (
          <Button
            variant="outline"
            data-filter-remove
            key={`tbl-${tbl}`}
            aria-label={`Remove table ${tbl} filter`}
            onClick={(e) => {
              focusAfterRemoval(e.currentTarget)
              props.onChange({ ...filters, tables: filters.tables.filter((x) => x !== tbl) })
            }}
          >
            Table: <span translate="no">{tbl}</span>
            <IconX aria-hidden="true" />
          </Button>
        ))}

        {/* Active transaction badges */}
        {txnIds.map((id) => (
          <Button
            variant="outline"
            data-filter-remove
            key={`tx-${id}`}
            aria-label={`Remove txn ${id} filter`}
            onClick={(e) => {
              focusAfterRemoval(e.currentTarget)
              props.onRemoveTxn(id)
            }}
          >
            Txn #{id}
            <IconX aria-hidden="true" />
          </Button>
        ))}

        {/* Clear all filters */}
        {hasActiveFilters && (
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              props.onChange({ ...emptyFilters })
              txnIds.forEach((id) => props.onRemoveTxn(id))
              qRef.current?.focus()
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
    </div>
  )
}
