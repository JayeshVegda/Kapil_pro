import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/data/pocketbase', () => {
  const collectionMock = vi.fn()
  const createBatchMock = vi.fn()
  return {
    pb: {
      authStore: { record: { get: (field: string) => (field === 'email' ? 'admin@kapil.local' : '') } },
      filter: (expr: string) => expr,
      collection: collectionMock,
      createBatch: createBatchMock,
    },
  }
})

import { pb } from '@/data/pocketbase'
import { cancelPurchaseBill, createPurchaseBill, uncancelPurchaseBill, updatePurchaseBill } from './suppliers'

type BatchOp = { collection: string; op: 'create' | 'update' | 'delete'; id?: string; payload?: unknown }

function makeMockEnv() {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  const tables: Record<string, Record<string, ReturnType<typeof vi.fn>>> = {}
  const table = (name: string) => {
    if (!tables[name]) {
      tables[name] = {
        getOne: vi.fn(),
        getFullList: vi.fn().mockResolvedValue([]),
        getFirstListItem: vi.fn(),
        create: vi.fn(),
        update: vi.fn(),
        getList: vi.fn().mockResolvedValue({ totalItems: 0, items: [] }),
      }
    }
    return tables[name]
  }
  ;(pb.collection as unknown as ReturnType<typeof vi.fn>).mockImplementation(table)

  let ops: BatchOp[] = []
  let customSend: ((currentOps: BatchOp[]) => Promise<Array<{ status: number; body: unknown }>>) | null = null
  ;(pb.createBatch as unknown as ReturnType<typeof vi.fn>).mockImplementation(() => {
    ops = []
    const current = ops
    return {
      collection: (name: string) => ({
        create: (payload: unknown) => {
          current.push({ collection: name, op: 'create', payload })
        },
        update: (id: string, payload?: unknown) => {
          current.push({ collection: name, op: 'update', id, payload })
        },
        delete: (id: string) => {
          current.push({ collection: name, op: 'delete', id })
        },
      }),
      send: vi.fn().mockImplementation(async () =>
        customSend
          ? customSend(current)
          : current.map((op) => ({ status: op.op === 'delete' ? 204 : 200, body: { id: op.id, ...(op.payload as Record<string, unknown> ?? {}) } })),
      ),
    }
  })
  return {
    table,
    getOps: () => ops,
    setSend: (fn: typeof customSend) => {
      customSend = fn
    },
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('purchase write integrity guards', () => {
  beforeEach(() => vi.clearAllMocks())

  it('rejects negative quality_cut adjustments on create and update', async () => {
    makeMockEnv()
    await expect(
      createPurchaseBill({
        supplierId: 's1',
        inNo: 'IN-2627-0001',
        date: '2026-12-10',
        pool: 'kacha',
        taxMode: 'none',
        lines: [{ itemName: 'Brass', weightG: 1000, rateMilli: 500_000, amountPaise: 50_000 }],
        adjustments: [{ type: 'quality_cut', amountPaise: -5_000 }],
      }),
    ).rejects.toThrow(/quality cut must be positive/i)
  })

  it('enforces optimistic revision check on updatePurchaseBill and bumps revision', async () => {
    const env = makeMockEnv()
    env.table('purchase_bills').getOne.mockResolvedValue({
      id: 'b1', supplier: 's1', in_no: 'IN-001', date: '2026-12-10', pool: 'kacha', tax_mode: 'none', revision: 3,
    })
    env.table('purchase_bill_lines').getFullList.mockResolvedValue([
      { id: 'L1', bill: 'b1', item_name: 'Brass', weight_g: 1000, rate_milli: 500_000, amount_paise: 50_000 },
    ])

    await expect(
      updatePurchaseBill('b1', {
        expectedRevision: 2,
        supplierId: 's1',
        date: '2026-12-10',
        pool: 'kacha',
        taxMode: 'none',
        lines: [{ id: 'L1', itemName: 'Brass', weightG: 1000, rateMilli: 500_000, amountPaise: 50_000 }],
      }),
    ).rejects.toThrow(/modified by another session/i)

    await updatePurchaseBill('b1', {
      expectedRevision: 3,
      supplierId: 's1',
      date: '2026-12-10',
      pool: 'kacha',
      taxMode: 'none',
      lines: [{ id: 'L1', itemName: 'Brass', weightG: 1000, rateMilli: 500_000, amountPaise: 50_000 }],
    })
    expect(env.getOps()).toContainEqual({
      collection: 'purchase_bills',
      op: 'update',
      id: 'b1',
      payload: expect.objectContaining({ revision: 4 }),
    })
  })

  it('requires confirmation and trims/deletes pinned allocations when bill net drops below allocated total', async () => {
    const env = makeMockEnv()
    env.table('purchase_bills').getOne.mockResolvedValue({
      id: 'b1', supplier: 's1', in_no: 'IN-001', date: '2026-12-10', pool: 'kacha', tax_mode: 'none', revision: 0,
    })
    env.table('purchase_bill_lines').getFullList.mockResolvedValue([
      { id: 'L1', bill: 'b1', item_name: 'Brass', weight_g: 2000, rate_milli: 500_000, amount_paise: 100_000 },
    ])
    env.table('supplier_payment_allocations').getFullList.mockResolvedValue([
      { id: 'A1', payment: 'P1', bill: 'b1', amount_paise: 80_000 },
    ])

    await expect(
      updatePurchaseBill('b1', {
        supplierId: 's1',
        date: '2026-12-10',
        pool: 'kacha',
        taxMode: 'none',
        lines: [{ id: 'L1', itemName: 'Brass', weightG: 1000, rateMilli: 500_000, amountPaise: 50_000 }],
      }),
    ).rejects.toThrow(/reduces the bill net below its pinned payment allocations/i)

    await updatePurchaseBill('b1', {
      confirmAllocationAdjustment: true,
      supplierId: 's1',
      date: '2026-12-10',
      pool: 'kacha',
      taxMode: 'none',
      lines: [{ id: 'L1', itemName: 'Brass', weightG: 1000, rateMilli: 500_000, amountPaise: 50_000 }],
    })
    const ops = env.getOps()
    const allocIdx = ops.findIndex((o) => o.collection === 'supplier_payment_allocations' && o.op === 'update' && o.id === 'A1')
    const billIdx = ops.findIndex((o) => o.collection === 'purchase_bills' && o.op === 'update' && o.id === 'b1')
    expect(allocIdx).toBeGreaterThan(-1)
    expect(billIdx).toBeGreaterThan(allocIdx)
    expect(ops[allocIdx].payload).toEqual({ amount_paise: 50_000 })
  })

  it('requires confirmation and releases pinned allocations before voiding a bill', async () => {
    const env = makeMockEnv()
    env.table('purchase_bills').getOne.mockResolvedValue({
      id: 'b1', supplier: 's1', in_no: 'IN-001', date: '2026-12-10', pool: 'kacha', tax_mode: 'none', cancelled: false, revision: 1,
    })
    env.table('purchase_bill_lines').getFullList.mockResolvedValue([
      { id: 'L1', bill: 'b1', item_name: 'Brass', weight_g: 1000, rate_milli: 500_000, amount_paise: 50_000 },
    ])
    env.table('supplier_payment_allocations').getFullList.mockResolvedValue([
      { id: 'A1', payment: 'P1', bill: 'b1', amount_paise: 50_000 },
    ])

    await expect(cancelPurchaseBill('b1', 'Mistake')).rejects.toThrow(/pinned payment allocations/i)

    await cancelPurchaseBill('b1', 'Mistake', { confirmAllocationAdjustment: true, expectedRevision: 1 })
    const ops = env.getOps()
    expect(ops[0]).toEqual({ collection: 'supplier_payment_allocations', op: 'delete', id: 'A1' })
    expect(ops.some((o) => o.collection === 'purchase_bills' && o.op === 'update' && (o.payload as { revision: number }).revision === 2)).toBe(true)
  })

  it('validates inactive supplier on uncancelPurchaseBill and batches revision bump + audit', async () => {
    const env = makeMockEnv()
    env.table('purchase_bills').getOne.mockResolvedValue({
      id: 'b1', supplier: 's1', in_no: 'IN-001', date: '2026-12-10', pool: 'kacha', tax_mode: 'none', cancelled: true, revision: 2,
    })
    env.table('purchase_bill_lines').getFullList.mockResolvedValue([
      { id: 'L1', bill: 'b1', item_name: 'Brass', weight_g: 1000, rate_milli: 500_000, amount_paise: 50_000 },
    ])
    env.table('suppliers').getOne.mockResolvedValue({ id: 's1', company_name: 'Test', active: false })

    await expect(uncancelPurchaseBill('b1')).rejects.toThrow(/Reactivate this supplier/i)

    env.table('suppliers').getOne.mockResolvedValue({ id: 's1', company_name: 'Test', active: true })
    await uncancelPurchaseBill('b1', 2)
    const ops = env.getOps()
    expect(ops).toContainEqual({
      collection: 'purchase_bills',
      op: 'update',
      id: 'b1',
      payload: { cancelled: false, cancel_reason: '', revision: 3 },
    })
    expect(ops).toContainEqual({
      collection: 'purchase_audit_log',
      op: 'create',
      payload: expect.objectContaining({ collection: 'purchase_bills', record_id: 'b1', action: 'uncancel' }),
    })
  })

  it('retries auto-assigned in_no once when a concurrent transaction takes the sequence first', async () => {
    const env = makeMockEnv()
    env.table('purchase_bills').getFullList
      .mockResolvedValueOnce([{ in_no: 'IN-2627-0001' }])
      .mockResolvedValueOnce([{ in_no: 'IN-2627-0001' }, { in_no: 'IN-2627-0002' }])

    let attempts = 0
    env.setSend(async (currentOps) => {
      attempts++
      if (attempts === 1) {
        throw Object.assign(new Error('Unique error'), {
          status: 400,
          data: { data: { requests: { '0': { response: { data: { in_no: { code: 'validation_not_unique' } } } } } } },
        })
      }
      return currentOps.map((op) => ({ status: 200, body: { id: op.id, ...(op.payload as Record<string, unknown> ?? {}) } }))
    })

    const created = await createPurchaseBill({
      autoAssignInNo: true,
      supplierId: 's1',
      inNo: '',
      date: '2026-12-17',
      pool: 'kacha',
      taxMode: 'none',
      lines: [{ itemName: 'Brass', weightG: 1000, rateMilli: 500_000, amountPaise: 50_000 }],
    })
    expect(attempts).toBe(2)
    expect(created.inNo).toBe('IN-2627-0003')
  })
})
