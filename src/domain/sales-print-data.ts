import type { BillPrintLayoutProps } from '@/components/billing/bill-print-layout'
import { calculateBillTotalFromBase } from '@/domain/billing-calculations'
import { getAttachedPaymentBillRef } from '@/domain/bill-preview'
import { isOnOrBeforeDay } from '@/domain/financial-math'
import { formatCompanyName, formatCustomerDisplayName } from '@/lib/customer-display'

type PBRecord = Record<string, unknown> & { id: string }

type BillOption = {
  id: string
  billRef: string
  billNo: number
  bookNo: number
  date: string
  created: string
  createdTs: number
  customerId: string
  customerName: string
  printCustomerName: string
  mkt: number
  transport: number
  gstRate: number
  gstAmount: number
  lrNo: string
  total: number
  itemSummary: string
}

type BillPrintItem = {
  itemName: string
  qty: number
  rate: number
  amount: number
  bags: number
  type?: string
  unit?: string
  bagWeight?: number
}

const num = (value: unknown) => {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

const datePart = (value: unknown) => String(value ?? '').slice(0, 10)

function mapBillOption(
  row: PBRecord,
  customer?: PBRecord,
  itemRows: Array<{ itemName: string; qty: number }> = [],
  total = 0,
): BillOption {
  const displayName = customer
    ? formatCustomerDisplayName(customer.company_name, customer.name)
    : String(row.customer_name ?? 'Unknown')
  const printCustomerName = customer
    ? formatCompanyName(customer.company_name, customer.name)
    : String(row.customer_name ?? 'Unknown')
  const compact = itemRows
    .filter((entry) => entry.itemName)
    .slice(0, 2)
    .map((entry) => `${entry.itemName} ${Math.round(entry.qty)}kg`)
    .join(', ')
  const moreCount = itemRows.length > 2 ? ` +${itemRows.length - 2}` : ''
  const created = String(row.created ?? '')
  const createdTs = new Date(created).getTime() || 0

  return {
    id: row.id,
    billRef: String(row.bill_ref ?? ''),
    billNo: num(row.bill_no),
    bookNo: num(row.book_no),
    date: datePart(row.date),
    created,
    createdTs,
    customerId: String(row.customer ?? ''),
    customerName: displayName,
    printCustomerName,
    mkt: num(row.mkt),
    transport: num(row.transport),
    gstRate: num(row.gst_rate),
    gstAmount: num(row.gst_amount),
    lrNo: String(row.lr_no ?? ''),
    total,
    itemSummary: compact ? `${compact}${moreCount}` : itemRows.length ? '-' : 'Select to preview',
  }
}

export function buildSalesPrintData({ bills: billsRaw, billItems: billItemsRaw, payments: paymentsRaw, customers: customersRaw, items: itemsRaw }: {
  bills: PBRecord[]; billItems: PBRecord[]; payments: PBRecord[]; customers: PBRecord[]; items: PBRecord[]
}) {
  const customerById = new Map((customersRaw).map((row) => [row.id, row]))
  const itemById = new Map((itemsRaw).map((row) => [row.id, row]))
  const itemByName = new Map((itemsRaw).map((row) => [String(row.name ?? '').trim().toLowerCase(), row]))
  const itemBaseByBill = new Map<string, number>()
  const itemRowsByBill = new Map<string, Array<{ itemName: string; qty: number }>>()

  for (const row of billItemsRaw) {
    const billId = String(row.bill ?? '')
    itemBaseByBill.set(billId, (itemBaseByBill.get(billId) ?? 0) + num(row.amount))
    itemRowsByBill.set(billId, [
      ...(itemRowsByBill.get(billId) ?? []),
      { itemName: String(row.item_name ?? ''), qty: num(row.qty) },
    ])
  }

  const bills = (billsRaw).map((row) =>
    mapBillOption(
      row,
      customerById.get(String(row.customer ?? '')),
      itemRowsByBill.get(row.id) ?? [],
      calculateBillTotalFromBase(itemBaseByBill.get(row.id) ?? 0, num(row.transport), num(row.gst_rate), num(row.gst_amount)),
    ),
  )
  const billItems = (billItemsRaw).map((row): BillPrintItem & { billId: string } => {
    const master = itemById.get(String(row.item ?? '')) ?? itemByName.get(String(row.item_name ?? '').trim().toLowerCase())
    return {
      billId: String(row.bill ?? ''),
      itemName: String(row.item_name ?? ''),
      qty: num(row.qty),
      rate: num(row.rate),
      amount: num(row.amount),
      bags: num(row.bags),
      type: String(master?.type ?? ''),
      unit: String(master?.unit ?? ''),
      bagWeight: num(master?.bag_weight) || 50,
    }
  })
  const payments = (paymentsRaw).map((row) => ({
    id: String(row.id ?? ''),
    customerId: String(row.customer ?? ''),
    date: datePart(row.date),
    created: String(row.created ?? ''),
    createdTs: new Date(String(row.created ?? '')).getTime() || 0,
    amount: num(row.amount),
    note: String(row.note ?? ''),
  }))
  const customerOpeningById = new Map(
    (customersRaw).map((row) => [row.id, num(row.opening_balance)]),
  )

  return { bills, billItems, payments, customerOpeningById }
}

export function buildSalesPrintPreview(data: ReturnType<typeof buildSalesPrintData>, selectedBill: BillOption) {
  const allCustomerBills = data.bills
    .filter((bill) => bill.customerId === selectedBill.customerId && isOnOrBeforeDay(bill.date, selectedBill.date))
    .sort((a, b) => a.date.localeCompare(b.date) || a.billNo - b.billNo)
  const currentIdx = allCustomerBills.findIndex((bill) => bill.id === selectedBill.id)
  if (currentIdx < 0) return null

  const itemRows = data.billItems.filter((item) => item.billId === selectedBill.id)
  const itemBaseTotal = itemRows.reduce((sum, row) => sum + row.amount, 0)
  const gstAmount = selectedBill.gstAmount > 0 ? selectedBill.gstAmount : (itemBaseTotal * selectedBill.gstRate) / 100
  const currentBillTotal = itemBaseTotal + gstAmount + selectedBill.transport

  const priorBills = allCustomerBills.slice(0, currentIdx)
  const priorBillRefs = new Set(priorBills.map((bill) => bill.billRef))
  const allCustomerBillRefs = new Set(data.bills.filter((b) => b.customerId === selectedBill.customerId).map((b) => b.billRef))

  let previousBalance = data.customerOpeningById.get(selectedBill.customerId) ?? 0
  for (const bill of priorBills) {
    const rows = data.billItems.filter((item) => item.billId === bill.id)
    const base = rows.reduce((sum, row) => sum + row.amount, 0)
    previousBalance += calculateBillTotalFromBase(base, bill.transport, bill.gstRate, bill.gstAmount)
  }

  const previousBillDate = currentIdx > 0 ? allCustomerBills[currentIdx - 1].date : 'Opening'
  const priorBill = currentIdx > 0 ? allCustomerBills[currentIdx - 1] : null
  const priorCutoffDate = priorBill ? priorBill.date : ''
  const priorCutoffCreatedTs = priorBill ? priorBill.createdTs : 0
  const selectedBillCreatedTs = selectedBill.createdTs

  const paidBeforePrevious =
    currentIdx > 0
      ? data.payments
          .filter((entry) => {
            if (entry.customerId !== selectedBill.customerId) return false
            if (entry.amount <= 0) return false
            const attachedRef = getAttachedPaymentBillRef(entry.note)
            const isAttachedToRecordedBill = attachedRef !== null && allCustomerBillRefs.has(attachedRef)

            if (isAttachedToRecordedBill) {
              return priorBillRefs.has(attachedRef)
            }

            // Independent payment:
            if (entry.date < priorCutoffDate) return true
            if (entry.date === priorCutoffDate) {
              if (entry.createdTs <= 0 || priorCutoffCreatedTs <= 0) return true
              return entry.createdTs <= priorCutoffCreatedTs
            }
            return false
          })
          .reduce((sum, entry) => sum + entry.amount, 0)
      : 0
  previousBalance -= paidBeforePrevious

  const periodCreditEntries = data.payments
    .filter((entry) => {
      if (entry.customerId !== selectedBill.customerId) return false
      if (entry.amount <= 0) return false
      const attachedRef = getAttachedPaymentBillRef(entry.note)
      const isAttachedToRecordedBill = attachedRef !== null && allCustomerBillRefs.has(attachedRef)

      if (isAttachedToRecordedBill) {
        return attachedRef === selectedBill.billRef
      }

      // Independent payment:
      // Must be after priorCutoff
      if (priorBill) {
        if (entry.date < priorCutoffDate) return false
        if (entry.date === priorCutoffDate && entry.createdTs > 0 && priorCutoffCreatedTs > 0 && entry.createdTs <= priorCutoffCreatedTs) {
          return false
        }
      }
      // Must be on or before selectedBill
      if (entry.date > selectedBill.date) return false
      if (entry.date === selectedBill.date && entry.createdTs > 0 && selectedBillCreatedTs > 0 && entry.createdTs > selectedBillCreatedTs) {
        return false
      }

      return true
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.createdTs - b.createdTs)
  const periodCredits = periodCreditEntries.reduce((sum, entry) => sum + entry.amount, 0)

  const subtotal = previousBalance + currentBillTotal
  const finalTotal = subtotal - periodCredits

  return {
    selectedBill,
    itemRows,
    itemBaseTotal,
    gstAmount,
    currentBillTotal,
    totalQty: itemRows.reduce((sum, row) => sum + row.qty, 0),
    totalBags: itemRows.reduce((sum, row) => sum + row.bags, 0),
    previousBillDate,
    previousBalance,
    periodCreditEntries,
    periodCredits,
    subtotal,
    finalTotal,
    lrList: selectedBill.lrNo
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  }
}

export function salesPrintLayoutProps(preview: NonNullable<ReturnType<typeof buildSalesPrintPreview>>): BillPrintLayoutProps {
  return {
    bookNo: preview.selectedBill.bookNo,
    billNo: preview.selectedBill.billNo,
    date: preview.selectedBill.date,
    customerName: preview.selectedBill.printCustomerName,
    mkt: preview.selectedBill.mkt,
    itemRows: preview.itemRows,
    gstAmount: preview.gstAmount,
    transport: preview.selectedBill.transport,
    gstRate: preview.selectedBill.gstRate,
    currentBillTotal: preview.currentBillTotal,
    previousBalance: preview.previousBalance,
    previousBillDate: preview.previousBillDate,
    periodCreditEntries: preview.periodCreditEntries,
    subtotal: preview.subtotal,
    finalTotal: preview.finalTotal,
    totalQty: preview.totalQty,
    totalBags: preview.totalBags,
    lrList: preview.lrList,
  }
}
