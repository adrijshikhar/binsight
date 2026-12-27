import { expect, it } from 'vitest'
import { transactionOrdinals } from './format'
import type { Txn } from './types'

it('numbers transactions by complete file order rather than ID, GTID or page order', () => {
  const txn = (id: number, start_pos: number, file_id = 5): Txn => ({
    id,
    start_pos,
    file_id,
    gtid: '',
    end_pos: start_pos + 1,
    start_ts: 0,
    commit_ts: 0,
    event_count: 1,
    rows_inserted: 0,
    rows_updated: 0,
    rows_deleted: 0,
    status: 'committed',
  })
  const complete = [txn(31, 40), txn(400, 10), txn(15, 20), txn(31, 5, 6)]
  expect([...transactionOrdinals(complete, 5)]).toEqual([
    [400, 1],
    [15, 2],
    [31, 3],
  ])
  expect([...transactionOrdinals(complete, 6)]).toEqual([[31, 1]])
})
