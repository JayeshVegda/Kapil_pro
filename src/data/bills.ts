import { recalculateAndPersistBillStatusesForCustomer } from '@/data/bill-statuses'
import { pb } from '@/data/pocketbase'
import { runDataOperation } from '@/data/reliability'
import { calculateBillTotals, type BillItemInput } from '@/domain/billing-calculations'
import { calculateBillingLineAmount, calculateBillingLineBags, type BillingItemMeta } from '@/domain/billing-modes'
import { salesReceiptConflicts } from '@/domain/sales-attached-receipts'
import {
  buildBookRegister,
  findMisfiledBills,
  getBookRange,
  isBillNoInBook,
  nextBillNoForBook,
  resolveCustomerBookSelection,
  type BillNumberRecord,
} from '@/domain/bill-books'

function isUniqueBillNumberError(error: unknown) {
  const response = (error as { response?: { data?: Record<string, { code?: string }> } })?.response
  const fields = response?.data ?? {}
  return ['book_no', 'bill_no'].some((field) => String(fields[field]?.code ?? '').includes('validation_not_unique'))
}

/** Bill numbers only — keeps book lookups light as the bill count grows. */
async function loadBillNumberRecords(bookNo?: number): Promise<BillNumberRecord[]> {
  const records = await pb.collection('bills').getFullList({
    ...(bookNo == null ? {} : { filter: pb.filter('book_no = {:bookNo}', { bookNo }) }),
    fields: 'id,book_no,bill_no,date,customer_name',
    sort: 'bill_no',
  })
  return records.map((record) => ({
    id: record.id,
    bookNo: Number(record.book_no ?? 0),
    billNo: Number(record.bill_no ?? 0),
    businessDate: String(record.date ?? '').slice(0, 10),
    customerName: String(record.customer_name ?? ''),
  }))
}

async function loadUsedBillNos(bookNo: number) {
  const records = await loadBillNumberRecords(bookNo)
  return records.map((record) => record.billNo).filter((billNo) => billNo > 0)
}

export async function assertBillNumberAvailable(bookNo: number, billNo: number) {
  if (!isBillNoInBook(bookNo, billNo)) {
    const { firstBillNo, lastBillNo } = getBookRange(bookNo)
    throw new Error(`Bill ${billNo} does not belong to book ${bookNo}. Book ${bookNo} holds bills ${firstBillNo}-${lastBillNo}.`)
  }
  const existing = await pb
    .collection('bills')
    .getFirstListItem(pb.filter('book_no = {:bookNo} && bill_no = {:billNo}', { bookNo, billNo }))
    .catch(() => null)
  if (existing) {
    const nextBillNo = await suggestNextBillNo(bookNo, billNo)
    const suggestion = nextBillNo == null ? 'book is full' : `Next available: ${bookNo}/${nextBillNo}`
    throw new Error(`Bill ${bookNo}/${billNo} already exists. ${suggestion}`)
  }
}

/** On a collision, suggest continuing the book — skipped numbers are torn pages and stay skipped. */
export async function suggestNextBillNo(bookNo: number, _billNo: number) {
  return nextBillNoForBook(bookNo, await loadUsedBillNos(bookNo))
}

/** Next number to write in the book (one past the highest used). */
export async function getNextBillNoForBook(bookNo: number) {
  return nextBillNoForBook(bookNo, await loadUsedBillNos(bookNo))
}

export async function getCustomerBookSelection(customerId: string, temporaryBookNo = 69) {
  if (!customerId) return null
  const latest = await pb.collection('bills').getList(1, 1, {
    filter: pb.filter('customer = {:customerId}', { customerId }),
    fields: 'id,book_no,date,created',
    sort: '-date,-created,-id',
  })
  const preferredBookNo = Number(latest.items[0]?.book_no ?? 0)
  if (!(preferredBookNo > 0)) return null
  const preferredNextBillNo = await getNextBillNoForBook(preferredBookNo)
  const temporaryNextBillNo = preferredBookNo === temporaryBookNo
    ? preferredNextBillNo
    : await getNextBillNoForBook(temporaryBookNo)
  return resolveCustomerBookSelection({ preferredBookNo, preferredNextBillNo, temporaryBookNo, temporaryNextBillNo })
}

export async function loadBookRegister() {
  const records = await loadBillNumberRecords()
  return {
    books: buildBookRegister(records),
    misfiled: findMisfiledBills(records),
  }
}

type SaveBillInput = {
  bookNo: number
  billNo: number
  date: string
  customerId: string
  customerName: string
  mktRate: number
  transport: number
  gstRate: number
  gstAmount: number
  lrList: string[]
  items: Array<BillItemInput & { itemId?: string; itemName: string } & BillingItemMeta>
}

export type QuickPaymentInput = {
  date: string
  amount: number
  mode: 'Cash' | 'Bank'
  note?: string
  standalone_draft?: string
}

export async function loadSalesBillReceiptConflicts(customerId: string, payments: QuickPaymentInput[], billRef: string) {
  if (!payments.length) return []
  const filter = pb.filter('customer = {:customerId}', { customerId })
  const [posted, pending] = await Promise.all([
    pb.collection('payments').getFullList({ filter, fields: 'id,customer,date,amount,note' }),
    pb.collection('payment_drafts').getFullList({ filter: filter + ' && status = "pending_review"', fields: 'id,customer,date,amount,mode,status' }),
  ])
  return salesReceiptConflicts(customerId, payments, posted, pending, billRef)
}

function generateRecordId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = crypto.getRandomValues(new Uint8Array(15))
  return Array.from(bytes, (byte) => chars[byte % chars.length]).join('')
}

export async function saveBillWithItems(input: SaveBillInput & { payments?: QuickPaymentInput[]; draftId?: string; newCustomer?: boolean }) {
  return runDataOperation('save-bill', async () => {
    const receipts = (input.payments ?? []).filter((row) => row.amount > 0)
    if (input.draftId && receipts.some((row) => row.date > input.date)) throw new Error('An attached receipt must be dated on or before the bill.')
    const links = receipts.flatMap((row) => row.standalone_draft ? [row.standalone_draft] : [])
    if (new Set(links).size !== links.length || (input.newCustomer && links.length)) throw new Error('Each linked standalone receipt must belong to this customer and be used only once.')
    if (input.draftId) {
      const draft = await pb.collection('bill_drafts').getOne(input.draftId)
      if (draft.status === 'approved' && draft.converted_bill && input.newCustomer && draft.muse_new_customer) return { billId: String(draft.converted_bill) }
      if (draft.status !== 'pending_review') throw new Error('This Sales draft was already processed.')
      if (Boolean(draft.muse_new_customer) !== Boolean(input.newCustomer)) throw new Error('Review this new-customer bill from AI Drafts.')
      if (input.newCustomer && (input.customerId !== draft.id || input.customerName !== String(draft.customer_name))) {
        throw new Error('The new customer must match the pending draft.')
      }
    } else if (input.newCustomer) throw new Error('New customer plus first bill requires a draft.')
    await assertBillNumberAvailable(input.bookNo, input.billNo)
    if (input.draftId && !input.newCustomer && (await loadSalesBillReceiptConflicts(input.customerId, receipts, `${input.bookNo}/${input.billNo}`)).length) {
      throw new Error('A receipt matches another draft or a posted payment. Confirm the match and link the pending receipt, or resolve it before saving.')
    }

    const totals = calculateBillTotals({
      items: input.items,
      transport: input.transport,
      gstRate: input.gstRate,
      gstAmountOverride: input.gstAmount,
    })

    const billId = generateRecordId()
    const batch = pb.createBatch()
    if (input.newCustomer) {
      const customers = await pb.collection('customers').getFullList({ fields: 'id,name,company_name,aliases' })
      const normalize = (value: unknown) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
      if (customers.some((row) => [row.name, row.company_name, ...String(row.aliases ?? '').split(/[,\n]/), ...String(row.aliases ?? '').split(/[\s,]+/)]
        .some((name) => normalize(name) === normalize(input.customerName)))) {
        throw new Error('A customer with this name or alias now exists. Reject this proposal and use the existing customer.')
      }
      batch.collection('customers').create({
        id: input.customerId, name: input.customerName, company_name: input.customerName, active: true, opening_balance: 0,
      })
    }

    batch.collection('bills').create({
      id: billId,
      book_no: input.bookNo,
      bill_no: input.billNo,
      bill_ref: `${input.bookNo}/${input.billNo}`,
      date: input.date,
      customer: input.customerId,
      customer_name: input.customerName,
      mkt: input.mktRate,
      transport: input.transport,
      gst_rate: input.gstRate,
      gst_amount: totals.gstAmount,
      lr_no: input.lrList.join(', '),
      status: 'pending',
    })

    for (const row of input.items) {
      batch.collection('bill_items').create({
        bill: billId,
        item: row.itemId || '',
        item_name: row.itemName,
        qty: row.qty,
        rate: row.rate,
        amount: calculateBillingLineAmount(row),
        bags: calculateBillingLineBags({ qty: row.qty, item: row }),
      })
    }
    for (const payment of receipts) {
      const baseNote = `Quick payment with bill ${input.bookNo}/${input.billNo}`
      const trimmedNote = payment.note?.trim() ?? ''
      const fullNote = !trimmedNote || trimmedNote === baseNote ? baseNote
        : trimmedNote.startsWith(baseNote + ' - ') ? trimmedNote : `${baseNote} - ${trimmedNote}`
      const paymentId = payment.standalone_draft ? generateRecordId() : undefined
      batch.collection('payments').create({
        ...(paymentId ? { id: paymentId, standalone_draft: payment.standalone_draft } : {}),
        customer: input.customerId,
        customer_name: input.customerName,
        date: payment.date,
        amount: payment.amount,
        mode: payment.mode,
        note: fullNote,
      })
      if (paymentId && payment.standalone_draft) batch.collection('payment_drafts').update(payment.standalone_draft, {
        status: 'approved', converted_payment: paymentId,
      })
    }
    if (input.draftId) {
      batch.collection('bill_drafts').update(input.draftId, {
        status: 'approved',
        converted_bill: billId,
      })
    }
    try {
      // Atomic request: header, line items, and quick payments commit together in one transaction.
      await batch.send()
    } catch (error) {
      if (input.newCustomer && input.draftId) {
        const saved = await pb.collection('bill_drafts').getOne(input.draftId).catch(() => null)
        if (saved?.status === 'approved' && saved.converted_bill) return { billId: String(saved.converted_bill) }
      }
      if (isUniqueBillNumberError(error)) {
        throw new Error(`Bill ${input.bookNo}/${input.billNo} was just taken by another save. Pick the next free number and try again.`, { cause: error })
      }
      throw new Error(error instanceof Error ? `Failed to save bill details: ${error.message}` : 'Failed to save bill details', {
        cause: error,
      })
    }
    try {
      await recalculateAndPersistBillStatusesForCustomer(input.customerId)
    } catch (error) {
      // The bill IS saved; a failed derived-status refresh must not look like a failed save.
      console.warn('[save-bill] status recalculation failed after save', error)
    }

    try {
      const { renderAndUploadBillJpg } = await import('@/lib/bill-jpg-upload')
      await renderAndUploadBillJpg(billId)
    } catch (error) {
      console.warn('[save-bill] bill JPG upload failed after save', error)
    }
    return { billId }
  })
}
