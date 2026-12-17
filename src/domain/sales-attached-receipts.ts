import { getAttachedPaymentBillRef } from '@/domain/bill-preview'

export type AttachedReceipt = { date: string; amount: number; mode: string; standalone_draft?: string }
type ReceiptRecord = { id: string; customer?: unknown; date?: unknown; amount?: unknown; mode?: unknown; status?: unknown; note?: unknown }

export function salesReceiptConflicts(customerId: string, receipts: AttachedReceipt[], posted: ReceiptRecord[], pending: ReceiptRecord[], billRef = '') {
  const matches = (row: ReceiptRecord, receipt: AttachedReceipt) =>
    row.customer === customerId && String(row.date ?? '').slice(0, 10) === receipt.date && Number(row.amount) === receipt.amount
  return receipts.flatMap((receipt, index) => {
    const existing = posted.filter((row) => matches(row, receipt) && (!billRef || getAttachedPaymentBillRef(String(row.note ?? '')) !== billRef))
    const drafts = pending.filter((row) => row.status === 'pending_review' && matches(row, receipt))
    const linked = drafts.find((row) => row.id === receipt.standalone_draft && row.mode === receipt.mode)
    const others = drafts.filter((row) => row.id !== linked?.id)
    if (!existing.length && !others.length && (!receipt.standalone_draft || linked)) return []
    return [{
      index, date: receipt.date, amount: receipt.amount,
      postedPaymentIds: existing.map((row) => row.id),
      standaloneDrafts: others.map((row) => ({ id: row.id, mode: String(row.mode ?? '') })),
      invalidLink: Boolean(receipt.standalone_draft && !linked),
    }]
  })
}
