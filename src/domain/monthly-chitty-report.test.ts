import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { createMonthlyChittyPdf } from '@/lib/exports/pdf-engine'
import { buildPurchaseReadModel } from './purchase-read-model'
import { buildMonthlyChittyReport } from './monthly-chitty-report'

it('reconciles the selected month and prints six compact chitties before continuing', async () => {
  const salesBill = { id: 's1', date: '2026-11-01', customerId: 'c', customerName: 'Sample buyer', bookNo: 2, billNo: 3, marketRate: 800, transport: 50, gstRate: 0, gstAmount: 0, lrNo: '' }
  const saleLine = { id: 'line1', billId: 's1', itemId: 'i1', itemName: 'Product A', qty: 2, rate: 850, amount: 1700, bags: 1 }
  const supplierPayment = { id: 'p1', date: '2026-11-02', created: '', supplierId: 'p', supplierName: 'Sample supplier', pool: 'kacha' as const, kind: 'payment', mode: 'cash', reference: '', payeeName: '', privateNote: '', photos: [], amountPaise: 50000, appliedPaise: 0, advancePaise: 0, cancelled: false, cancelReason: '', allocations: [] }
  const purchaseBill = { id: 'b1', inNo: 'IN-001', date: '2026-11-01', created: '', supplierId: 'p', supplierName: 'Sample supplier', pool: 'kacha' as const, taxMode: 'none', gstRateBp: 0, supplierBillNo: '', vehicleNo: '', privateNote: 'private test note', userNote: '', bagsAtReceiptKg: null, photos: [], cancelled: false, cancelReason: '', totalWeightG: 2000, totalKg: 2, netPaise: 150000, paidPaise: 0, duePaise: 150000, status: 'open' as const, bardanPending: false, bardanEntryCount: 0, adjustments: [], bardan: [], lines: [{ id: 'bl1', billId: 'b1', itemId: 'b', itemName: 'Brass', weightG: 2000, rateMilli: 750000, amountPaise: 150000, created: '' }] }
  const session = { id: 'cast1', date: '2026-11-30', costFormulaVersion: 2 as const, coalKg: 0, coalRate: 0, workerSalary: 0, unit: 4, wireOut: 3, wastage: 0.5, cholIn: 0, totalWireOut: 3, totalMel: 0.5, costPerKg: 650, metalCostPerKg: 600, coalCostPerKg: 0, workerCostPerKg: 0, finalProductCostPerKg: 680, totalInputCost: 1200, totalInputKg: 2, note: '', createdAt: '', updatedAt: '', batches: [], inputs: [{ id: 'ci1', sessionId: 'cast1', materialName: 'Pata', qty: 2, rate: 600, amount: 1200 }] }
  const contexts = buildPurchaseReadModel([{
    id: 'p', companyName: 'Sample supplier', contactName: '', phone: '', gstNo: '', city: '', notes: '',
    openingKachaPaise: 0, openingGstPaise: 10000, openingBalanceDate: '2026-10-01', active: true, created: '',
  }], {
    bills: [{ ...purchaseBill, groupId: '' }],
    lines: purchaseBill.lines, adjustments: [], bardan: [], allocations: [],
    payments: [supplierPayment, { ...supplierPayment, id: 'later', date: '2026-12-01', amountPaise: 60000 }],
  }).supplierContexts
  const report = buildMonthlyChittyReport({
    month: '2026-11',
    sales: {
      customers: [{ id: 'c', name: 'Sample buyer' }], items: [{ id: 'i1', name: 'Product A', type: 'gas' }, { id: 'i2', name: 'Widget', type: 'electronic', unit: 'pcs' }],
      bills: [
        salesBill, { ...salesBill, id: 's2', billNo: 4, marketRate: 900 },
        { ...salesBill, id: 'outside', date: '2026-12-01' },
        ...Array.from({ length: 3 }, (_, i) => ({ ...salesBill, id: `extra${i}`, billNo: 5 + i, transport: 0 })),
      ],
      lines: [
        saleLine, { ...saleLine, id: 'line2', billId: 's2', qty: 6, rate: 950, amount: 5700 },
        { ...saleLine, id: 'line3', itemId: 'i2', itemName: 'Widget', qty: 1, rate: 110, amount: 110 },
      ],
      payments: [{ id: 'pay1', date: '2026-11-02', customerId: 'c', amount: 700 }, { id: 'pay2', date: '2026-12-01', customerId: 'c', amount: 900 }],
    },
    purchase: {
      supplierContexts: contexts,
      bills: [purchaseBill, { ...purchaseBill, id: 'cancelled', cancelled: true }],
      payments: [supplierPayment, { ...supplierPayment, kind: 'refund_received' }, { ...supplierPayment, kind: 'bardan_advance' }, { ...supplierPayment, cancelled: true }],
    },
    casting: [session, { ...session, id: 'voided', voided: true }],
  })
  expect(report.overview.map((section) => section.title)).toEqual(['Sales', 'Purchase', 'Casting'])
  expect(report.overview[0].metrics).toContainEqual({ label: 'Collected', value: '₹700' })
  expect(report.overview[1].metrics).toContainEqual({ label: 'Paid to suppliers', value: '₹500' })
  expect(report.analysis[0].rows).toEqual([
    ['Product A', '8.000 kg', '₹925', '₹875', '₹50', '₹7,400'],
    ['Widget', '1 pcs', '₹110', '—', '—', '₹110'],
  ])
  expect(report.chitties).toHaveLength(7)
  expect(report.chitties.map((entry) => entry.module)).toEqual([
    'Sales', 'Sales', 'Sales', 'Sales', 'Sales', 'Purchase', 'Casting',
  ])
  expect(report.chitties.every((entry) => entry.id !== 'pay1')).toBe(true)
  expect(report.balances.sections[0]).toMatchObject({ title: 'Customers owe us', total: '₹6,910' })
  expect(report.balances.sections[1]).toMatchObject({
    title: 'We owe suppliers', total: '₹1,100',
    detail: [{ label: 'Opening dues', value: '₹100' }, { label: '+ Purchase bills', value: '₹1,500' }, { label: '− Paid out', value: '₹500' }],
  })
  expect(report.balances.asOf).toBe('30-11-2026')
  expect(report.analysis.find((section) => section.group === 'sales')?.rows[0]).toEqual([
    '01-11-2026\n2/3\nMkt ₹800', 'Sample buyer', 'Product A\nWidget', '2.000 kg\n1 pcs', '₹850\n₹110', '₹1,700\n₹110', 'Freight ₹50', '₹1,860',
  ])
  expect(report.analysis.find((section) => section.group === 'activity')?.rows).toContainEqual([
    '', 'Invoice', 'Sample buyer · Product A, Widget', '₹1,860',
  ])
  expect(JSON.stringify(report)).not.toContain('private test note')

  if (process.env.PDF_EMIT_DIR && process.env.PDF_CHITTY_FIXTURE) {
    const bytes = new Uint8Array(readFileSync(process.env.PDF_CHITTY_FIXTURE))
    const doc = await createMonthlyChittyPdf(report)
    const appendix = await createMonthlyChittyPdf(report, async () => ({ bytes, cssWidth: 350 }))
    expect(doc.getNumberOfPages()).toBe(9)
    expect(appendix.getNumberOfPages()).toBe(3)
    writeFileSync(join(process.env.PDF_EMIT_DIR, 'monthly-appendix.pdf'), new Uint8Array(appendix.output('arraybuffer')))
    writeFileSync(join(process.env.PDF_EMIT_DIR, 'monthly-chitties.pdf'), new Uint8Array(doc.output('arraybuffer')))
    const longName = 'Sample material with a longer name and a second line'
    const crowded = await createMonthlyChittyPdf({
      ...report,
      analysis: report.analysis.map((table, i) => i === 0
        ? { ...table, rows: Array.from({ length: 80 }, (_, j) => [`${longName} ${j}`, '1,234.567 kg', '₹999.99', '₹900.00', '₹12,34,567.89']) }
        : table),
    })
    expect(crowded.getNumberOfPages()).toBeGreaterThan(9)
    writeFileSync(join(process.env.PDF_EMIT_DIR, 'monthly-chitties-crowded.pdf'), new Uint8Array(crowded.output('arraybuffer')))
  }
})
