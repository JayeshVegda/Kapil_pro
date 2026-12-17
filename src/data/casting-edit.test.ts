import { beforeEach, describe, expect, it, vi } from 'vitest'
import { pb } from './pocketbase'
import { listPurchaseItems } from './suppliers'
import { loadCastingMaterials, restoreCastingSession, saveCastingSession, updateCastingSession, updateCastingSessionHeader, voidCastingSession } from './casting'

vi.mock('@/data/pocketbase', () => ({ pb: { collection: vi.fn(), createBatch: vi.fn() } }))

const getFullList = vi.fn(async (_options?: { filter?: string; sort?: string }) => [
  { id: 'brass-master', name: 'Brass', active: true, casting_enabled: true },
  { id: 'coal-master', name: 'Coal', active: true, casting_enabled: false },
  { id: 'old-master', name: 'Merobal', active: false, casting_enabled: true, merged_into: 'zinc-master' },
])
const getOne = vi.fn().mockResolvedValue({ cost_formula_version: 2, coal_rate: 11, worker_salary: 200, chol_in: 6 })
const updateHeader = vi.fn().mockResolvedValue({})
const create = vi.fn()
const update = vi.fn()
const send = vi.fn().mockResolvedValue([{ status: 200 }])

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(pb.collection).mockImplementation((collection) => ({
    getOne, update: updateHeader, getFullList,
    getList: vi.fn().mockResolvedValue({ totalPages: 1, items: collection === 'purchase_items' ? [{ id: 'brass-master', name: 'Brass' }] : [] }),
  }) as unknown as ReturnType<typeof pb.collection>)
  vi.mocked(pb.createBatch).mockReturnValue({
    collection: (collection: string) => ({
      create: (record: unknown) => create(collection, record),
      update: (id: string, record: unknown) => update(collection, id, record),
    }),
    send,
  } as unknown as ReturnType<typeof pb.createBatch>)
})

describe('casting log edits', () => {
  it('loads the shared catalogue without a wire filter and hides merged rows and Casting-ineligible materials', async () => {
    expect((await listPurchaseItems()).map((row) => row.name)).toEqual(['Brass', 'Coal'])
    expect((await loadCastingMaterials()).map((row) => row.name)).toEqual(['Brass'])
    expect(getFullList.mock.calls.every(([options]) => options?.filter === undefined)).toBe(true)
  })

  it('voids and restores the same session without rewriting batches', async () => {
    await expect(voidCastingSession('session', '   ')).rejects.toThrow('Enter a reason')
    await voidCastingSession('session', 'Duplicate ticket')
    await restoreCastingSession('session')
    expect(updateHeader.mock.calls).toEqual([
      ['session', { voided: true, void_reason: 'Duplicate ticket' }],
    ])
    expect(update).toHaveBeenCalledExactlyOnceWith('casting_sessions', 'session', { voided: false, void_reason: '', voided_at: '' })
    expect(send).toHaveBeenCalledExactlyOnceWith()
  })

  it('links manual Casting inputs to the material master and saves Chol in', async () => {
    await saveCastingSession({
      date: '2026-11-24', note: '', cholIn: 4.5,
      batches: [{ batchNumber: 1, wireOut: 9, mel: 1, inputs: [{ materialName: 'Brass', qty: 10, rate: 700 }] }],
    })
    expect(create).toHaveBeenCalledWith('casting_sessions', expect.objectContaining({ chol_in: 4.5 }))
    expect(create).toHaveBeenCalledWith('casting_batch_inputs', expect.objectContaining({ shared_material: 'brass-master' }))
  })

  it('updates remarks and date without writing batches or material records', async () => {
    await updateCastingSessionHeader('session', { date: '2026-11-24', note: 'Updated remarks' })
    expect(updateHeader).toHaveBeenCalledExactlyOnceWith('session', { date: '2026-11-24', note: 'Updated remarks' })
    expect(pb.createBatch).not.toHaveBeenCalled()
  })

  it('saves ready-rate-only edits without replacing any material or batch rows', async () => {
    getOne.mockResolvedValueOnce({ ready_cost_overrides: null })
    const readyCostOverrides = { metal: 720, baravo: 100, coal: 20, worker: 0 }
    await updateCastingSessionHeader('session', { date: '2026-11-24', note: 'Estimate', readyCostOverrides })
    expect(updateHeader).toHaveBeenCalledExactlyOnceWith('session', {
      date: '2026-11-24', note: 'Estimate', ready_cost_overrides: readyCostOverrides, final_product_cost_per_kg: 840,
    })
    expect(pb.createBatch).not.toHaveBeenCalled()
  })

  it('retains batch numbers, individual rates, and material IDs in a full update', async () => {
    await updateCastingSession('session', {
      date: '2026-11-24', note: 'Two batches', coalKg: 18, coalRate: 12, workerSalary: 300,
      batches: [1, 3].map((batchNumber) => ({
        batchNumber, wireOut: 9, mel: 1,
        inputs: [{ materialId: 'brass-master', materialName: 'Brass', qty: 10, rate: 700 + batchNumber }],
      })),
    })
    const batches = create.mock.calls.filter(([collection]) => collection === 'casting_batches').map(([, body]) => body)
    expect(batches.map((batch) => batch.batch_number)).toEqual([1, 3])
    expect(create).toHaveBeenCalledWith('casting_batch_inputs', expect.objectContaining({ batch: batches[0].id, shared_material: 'brass-master', rate: 701 }))
    expect(create).toHaveBeenCalledWith('casting_batch_inputs', expect.objectContaining({ batch: batches[1].id, shared_material: 'brass-master', rate: 703 }))
    expect(update).toHaveBeenCalledWith('casting_sessions', 'session', expect.objectContaining({ unit: 2, chol_in: 6, coal_kg: 18, coal_rate: 12, worker_salary: 300 }))
    expect(send).toHaveBeenCalledTimes(1)
  })
})
