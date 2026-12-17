import { describe, expect, it } from 'vitest'
import { parseCastingWorkingDraft, type CastingWorkingDraft } from '@/domain/casting-working-draft'

const working: CastingWorkingDraft = {
  date: '2026-11-28', coalKg: 20, coalRate: 12.5, workerSalary: 0, note: 'Waiting for batch 3',
  rows: [{ id: 'brass', name: 'Brass', rate: 770, qtyByBatch: [20, 0] }],
  batchNumbers: [1, 3], wireOut: [10, 0], mel: [2, 0], readyEdits: { brass: '800', coal: '0' },
  mathText: { 'qty|brass|batch-1': '20+10+' },
}

describe('local New Casting Session working draft', () => {
  it('round-trips deliberate zeroes, batch structure, rates, remarks and unfinished maths', () => {
    expect(parseCastingWorkingDraft(JSON.stringify(working))).toEqual(working)
  })

  it('restores old drafts without the removed Chol field or its unfinished calculation', () => {
    const legacy = { ...working, cholIn: 7, mathText: { ...working.mathText, 'chol-input': '7+' } }
    expect(parseCastingWorkingDraft(JSON.stringify(legacy))).toEqual(working)
  })

  it('ignores missing, corrupt or incompatible browser data safely', () => {
    expect(parseCastingWorkingDraft(null)).toBeNull()
    expect(parseCastingWorkingDraft('{')).toBeNull()
    expect(parseCastingWorkingDraft(JSON.stringify({ ...working, wireOut: [10] }))).toBeNull()
  })
})
