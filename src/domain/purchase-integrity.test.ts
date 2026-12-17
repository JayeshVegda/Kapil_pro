import { describe, expect, it } from 'vitest'
import {
  findDuplicateSupplierBillNos,
  reconcileBillAllocations,
  validateBillAdjustments,
} from './supplier-purchases'
import { buildSupplierLedger } from './supplier-ledger'
import { buildPurchaseReadModel } from './purchase-read-model'
import { bardanFixture, billFixture, lineFixture, paymentFixture, supplierFixture } from '@/test/purchase-fixtures'

describe('purchase integrity domain rules', () => {
  it('enforces positive quality_cut while allowing signed labour, transport and other adjustments', () => {
    expect(() =>
      validateBillAdjustments([
        { type: 'quality_cut', amountPaise: 5_000 },
        { type: 'labour', amountPaise: -2_500 },
        { type: 'transport', amountPaise: 1_200 },
        { type: 'other', amountPaise: -500 },
      ]),
    ).not.toThrow()

    expect(() => validateBillAdjustments([{ type: 'quality_cut', amountPaise: -1_000 }])).toThrow(/quality cut must be positive/i)
    expect(() => validateBillAdjustments([{ type: 'labour', amountPaise: 0 }])).toThrow(/non-zero/i)
    expect(() => validateBillAdjustments([{ type: 'unknown', amountPaise: 100 }])).toThrow(/invalid type/i)
  })

  it('trims or clears allocations when bill net drops, pool changes or bill cancels', () => {
    const shrunk = reconcileBillAllocations({
      billNetPaise: 40_000,
      cancelled: false,
      poolChanged: false,
      allocations: [
        { id: 'a1', paymentId: 'p1', amountPaise: 25_000 },
        { id: 'a2', paymentId: 'p2', amountPaise: 30_000 },
        { id: 'a3', paymentId: 'p3', amountPaise: 10_000 },
      ],
    })
    expect(shrunk.updates).toEqual([{ id: 'a2', paymentId: 'p2', beforeAmountPaise: 30_000, nextAmountPaise: 15_000 }])
    expect(shrunk.deletes).toEqual([{ id: 'a3', paymentId: 'p3', beforeAmountPaise: 10_000 }])
    expect(shrunk.releasedPaise).toBe(25_000)

    const cancelled = reconcileBillAllocations({
      billNetPaise: 100_000,
      cancelled: true,
      poolChanged: false,
      allocations: [{ id: 'a1', paymentId: 'p1', amountPaise: 25_000 }],
    })
    expect(cancelled.deletes).toEqual([{ id: 'a1', paymentId: 'p1', beforeAmountPaise: 25_000 }])
    expect(cancelled.releasedPaise).toBe(25_000)
  })

  it('detects duplicate active supplier_bill_no per supplier case-insensitively', () => {
    const bills = [
      billFixture({ id: 'b1', supplierId: 's1', inNo: 'IN-001', supplierBillNo: 'INV-101' }),
      billFixture({ id: 'b2', supplierId: 's1', inNo: 'IN-002', supplierBillNo: 'INV-102', cancelled: true }),
      billFixture({ id: 'b3', supplierId: 's2', inNo: 'IN-003', supplierBillNo: 'INV-101' }),
    ]
    expect(findDuplicateSupplierBillNos(bills, 's1', ' inv-101 ')).toHaveLength(1)
    expect(findDuplicateSupplierBillNos(bills, 's1', 'INV-101', 'b1')).toHaveLength(0)
    expect(findDuplicateSupplierBillNos(bills, 's1', 'INV-102')).toHaveLength(0)
  })

  it('carries cash_back memoPaise in ledger without altering debit/credit or closing balance', () => {
    const ledger = buildSupplierLedger({
      bills: [{ id: 'b1', date: '2026-10-01', created: '2026-10-01', pool: 'kacha', taxMode: 'none', gstRateBp: 0 }],
      lines: [{ billId: 'b1', amountPaise: 100_000 }],
      bardan: [
        { id: 'bd1', billId: 'b1', date: '2026-10-02', created: '2026-10-02', method: 'cash_back', creditPaise: 0, cashAmountPaise: 25_000, note: 'Bag refund' },
      ],
      payments: [],
      openingKachaPaise: 0,
      openingGstPaise: 0,
    })
    const cashRow = ledger.entries.find((e) => e.kind === 'cash_back')
    expect(cashRow?.amountPaise).toBe(0)
    expect(cashRow?.memoPaise).toBe(25_000)
    expect(ledger.closingPaise).toBe(100_000)
  })

  it('computes netWeightG/deductedBardanG and caps stale allocations in read model', () => {
    const model = buildPurchaseReadModel(
      [supplierFixture()],
      {
        bills: [
          billFixture({ id: 'b1', pool: 'kacha' }),
          billFixture({ id: 'b2', pool: 'kacha', cancelled: true }),
        ],
        lines: [
          lineFixture({ id: 'l1', billId: 'b1', weightG: 50_000, rateMilli: 10_000, amountPaise: 50_000 }),
          lineFixture({ id: 'l2', billId: 'b2', weightG: 20_000, rateMilli: 10_000, amountPaise: 20_000 }),
        ],
        adjustments: [],
        bardan: [
          bardanFixture({ id: 'bd1', billId: 'b1', rateLineId: 'l1', bardanG: 2_000, rateMilli: 10_000, method: 'deduct', creditPaise: 2_000 }),
        ],
        payments: [paymentFixture({ id: 'p1', pool: 'kacha', amountPaise: 100_000 })],
        allocations: [
          { id: 'al1', paymentId: 'p1', billId: 'b1', amountPaise: 90_000, created: '' },
          { id: 'al2', paymentId: 'p1', billId: 'b2', amountPaise: 10_000, created: '' },
        ],
      },
      '2026-10-10',
    )
    const bill1 = model.bills.find((b) => b.id === 'b1')!
    expect(bill1.deductedBardanG).toBe(2_000)
    expect(bill1.netWeightG).toBe(48_000)
    const pay1 = model.payments.find((p) => p.id === 'p1')!
    expect(pay1.allocations).toEqual([{ billId: 'b1', inNo: 'IN-001', amountPaise: 48_000, isManual: true }])
  })
})
