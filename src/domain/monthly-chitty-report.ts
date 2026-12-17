import { calculateBillTotalFromBase, calculateGstAmountFromBase } from './billing-calculations'
import { getBillingUnit, isGasBillingItem } from './billing-modes'
import type { CastingSessionWithInputs } from './casting-types'
import { buildOutstandingReport, type buildMonthlyExportReport } from './export-report-builders'
import { supplierPaymentActivity } from './purchase-log-metrics'
import type { PurchaseReadModel } from './purchase-read-model'
import { bundleToSettlementInput } from './supplier-bundle'
import { computeSupplierSettlement } from './supplier-settlement'
import { formatFullDate } from '@/lib/date'
import { computeBillNet } from './supplier-purchases'
import { getChittyMaterialRows } from '@/components/suppliers/bill-chitty'
import type { PdfMonthlySpec } from '@/lib/exports/pdf-engine'

type SalesData = Omit<Parameters<typeof buildMonthlyExportReport>[0], 'month'>
type Line = { name: string; qty: number; unit: string; amount: number; marketWeight?: number; marketValue?: number; comparableSales?: number }
const moneyFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 })
const fractionalMoneyFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const rounded = (value: number) => Math.round(value * 100) / 100
const money = (value: number) => {
  const amount = rounded(value)
  return `${amount < 0 ? '-' : ''}₹${(Number.isInteger(amount) ? moneyFormat : fractionalMoneyFormat).format(Math.abs(amount))}`
}
const qtyFormat = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 })
const kgFormat = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const qty = (value: number, unit: string) => `${(unit === 'kg' ? kgFormat : qtyFormat).format(value)} ${unit}`

function groupItems(lines: Line[]) {
  const grouped = new Map<string, Line>()
  for (const line of lines) {
    const key = JSON.stringify([line.name.toLowerCase(), line.unit])
    const existing = grouped.get(key)
    if (existing) {
      existing.qty += line.qty
      existing.amount += line.amount
      existing.marketWeight = (existing.marketWeight ?? 0) + (line.marketWeight ?? 0)
      existing.comparableSales = (existing.comparableSales ?? 0) + (line.comparableSales ?? 0)
      existing.marketValue = (existing.marketValue ?? 0) + (line.marketValue ?? 0)
    } else {
      grouped.set(key, { ...line })
    }
  }
  return [...grouped.values()].sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name))
}

export function buildMonthlyChittyReport(input: {
  month: string
  sales: SalesData
  purchase?: Pick<PurchaseReadModel, 'bills' | 'payments'> & Partial<Pick<PurchaseReadModel, 'supplierContexts'>>
  casting?: CastingSessionWithInputs[]
}): PdfMonthlySpec {
  const { month, sales, purchase, casting } = input
  const inMonth = (row: { date: string }) => row.date.slice(0, 7) === month
  const nextMonth = new Date(`${month}-01T00:00:00Z`)
  nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1, 0)
  const asOf = nextMonth.toISOString().slice(0, 10)
  const first = `${month}-01`
  const prior = new Date(`${first}T00:00:00Z`)
  prior.setUTCDate(0)
  const beforeMonth = prior.toISOString().slice(0, 10)
  const salesBills = sales.bills.filter(inMonth).sort((a, b) => a.date.localeCompare(b.date) || a.bookNo - b.bookNo || a.billNo - b.billNo)
  const customerPayments = sales.payments.filter(inMonth)
  const purchaseBills = (purchase?.bills ?? []).filter((bill) => !bill.cancelled && inMonth(bill))
  const supplierPayments = (purchase?.payments ?? []).filter((payment) => !payment.cancelled && inMonth(payment))
  const sessions = (casting ?? []).filter((session) => !session.voided && inMonth(session))
  const chitties: PdfMonthlySpec['chitties'] = []
  const overview: PdfMonthlySpec['overview'] = []
  const analysis: PdfMonthlySpec['analysis'] = []
  const salesRows: string[][] = []
  const purchaseRows: string[][] = []
  const castingRows: string[][] = []
  const receiptsByCustomer = new Map<string, { total: number; count: number }>()
  const billedByCustomer = new Map<string, number>()
  const weeks = new Map<number, { billed: number; collected: number; bought: number; paid: number; wire: number; sellValue: number; marketValue: number; matchedKg: number }>()
  function week(date: string) {
    const key = Math.floor((Number(date.slice(8,10)) - 1) / 7) * 7 + 1
    const row = weeks.get(key) ?? { billed: 0, collected: 0, bought: 0, paid: 0, wire: 0, sellValue: 0, marketValue: 0, matchedKg: 0 }
    weeks.set(key, row)
    return row
  }
  const activity = new Map<string, { billed: number; received: number; bought: number; paid: number; output: number; entries: string[][] }>()
  const customerNames = new Map(sales.customers.map((customer) => [customer.id, customer.name]))
  const sorted = <T extends {date: string}>(rows: T[]) => rows.sort((a, b) => a.date.localeCompare(b.date))
  const briefItems = (items: Line[]) => [...new Set(items.map((item) => item.name))].join(', ')
  const column = (header: string, width: number, align: 'left' | 'right' = 'left') => ({header, width, align})
  function day(date: string) {
    const key = date.slice(0, 10)
    const row = activity.get(key) ?? { billed: 0, received: 0, bought: 0, paid: 0, output: 0, entries: [] }
    activity.set(key, row)
    return row
  }
  function addItemAnalysis(title: string, lines: Line[], showMarket = false) {
    const items = groupItems(lines)
    if (!items.length) return
    analysis.push({
      kind: 'table', title, group: 'items',
      columns: [
        { header: 'Item' }, { header: 'Quantity', align: 'right' },
        { header: showMarket ? 'Avg sell rate' : 'Avg rate', align: 'right' },
        ...(showMarket ? [{ header: 'Avg market / kg', align: 'right' as const }, { header: 'Spread / kg', align: 'right' as const }] : []),
        { header: 'Item value', align: 'right' },
      ],
      rows: items.map((line) => [
        line.name, qty(line.qty, line.unit), line.qty > 0 ? money(line.amount / line.qty) : '—',
        ...(showMarket ? [
          line.marketWeight ? money((line.marketValue ?? 0) / line.marketWeight) : '—',
          line.marketWeight ? money(((line.comparableSales ?? 0) - (line.marketValue ?? 0)) / line.marketWeight) : '—',
        ] : []),
        money(line.amount),
      ]),
      footerRow: ['Total item value', '', '', ...(showMarket ? ['', ''] : []), money(items.reduce((sum, item) => sum + item.amount, 0))],
    })
  }

  const salesItems: Line[] = []
  const salesBillIds = new Set(salesBills.map((bill) => bill.id))
  const itemsById = new Map(sales.items.map((item) => [item.id, item]))
  const salesLinesByBill = new Map<string, typeof sales.lines>()
  for (const line of sales.lines) {
    if (!salesBillIds.has(line.billId)) continue
    const lines = salesLinesByBill.get(line.billId) ?? []
    lines.push(line)
    salesLinesByBill.set(line.billId, lines)
  }
  let billed = 0
  let salesGst = 0
  let salesTransport = 0
  for (const bill of salesBills) {
    const lines = salesLinesByBill.get(bill.id) ?? []
    const items = lines.map((line) => {
      const item = itemsById.get(line.itemId)
      const unit = getBillingUnit(item ?? {})
      const marketWeight = isGasBillingItem(item ?? {}) && bill.marketRate > 0 && line.qty > 0 ? line.qty : 0
      return {
        name: line.itemName || item?.name || 'Unknown item', qty: line.qty, unit, amount: line.amount,
        marketWeight, marketValue: marketWeight * bill.marketRate, comparableSales: marketWeight ? line.amount : 0,
      }
    })
    salesItems.push(...items)
    const base = items.reduce((sum, item) => sum + item.amount, 0)
    const gst = calculateGstAmountFromBase(base, bill.gstRate, bill.gstAmount)
    const total = calculateBillTotalFromBase(base, bill.transport, bill.gstRate, bill.gstAmount)
    salesGst += gst
    salesTransport += bill.transport
    billed += total
    billedByCustomer.set(bill.customerId, (billedByCustomer.get(bill.customerId) ?? 0) + total)
    const weekly = week(bill.date)
    weekly.billed += total
    for (const item of items) {
      weekly.matchedKg += item.marketWeight
      weekly.marketValue += item.marketValue
      weekly.sellValue += item.comparableSales
    }
    day(bill.date).billed += total
    const ref = `${bill.bookNo}/${bill.billNo}`
    salesRows.push([
      `${formatFullDate(bill.date)}\n${ref}${bill.marketRate > 0 ? `\nMkt ${money(bill.marketRate)}` : ''}`, bill.customerName, items.map((item) => item.name).join('\n'),
      items.map((item) => qty(item.qty, item.unit)).join('\n'),
      lines.map((line) => money(line.rate)).join('\n'),
      items.map((item) => money(item.amount)).join('\n'),
      [gst ? `GST ${money(gst)}` : '', bill.transport ? `Freight ${money(bill.transport)}` : ''].filter(Boolean).join('\n') || '—',
      money(total),
    ])
    day(bill.date).entries.push(['Invoice', [bill.customerName, briefItems(items)].filter(Boolean).join(' · '), money(total)])
    chitties.push({ module: 'Sales', kind: 'bill', id: bill.id, date: bill.date })
  }
  let collected = 0
  for (const payment of customerPayments) {
    collected += payment.amount
    week(payment.date).collected += payment.amount
    const receipts = receiptsByCustomer.get(payment.customerId) ?? { total: 0, count: 0 }
    receipts.total += payment.amount
    receipts.count++
    receiptsByCustomer.set(payment.customerId, receipts)
    day(payment.date).received += payment.amount
    day(payment.date).entries.push(['Collected', customerNames.get(payment.customerId) ?? 'Unknown customer', money(payment.amount)])
  }
  overview.push({ title: 'Sales', metrics: [
    { label: 'Invoiced', value: money(billed) },
    { label: 'Collected', value: money(collected) },
    { label: 'Invoices', value: String(salesBills.length) },
    { label: 'Receipts', value: String(customerPayments.length) },
    { label: 'Average invoice', value: salesBills.length ? money(billed / salesBills.length) : '—' },
  ] })
  addItemAnalysis('Sales by item · excluding bill charges', salesItems, true)

  analysis.push({ kind: 'table', title: 'Sales register', group: 'sales',
    columns: [column('Date / bill', 11), column('Party', 14), column('Items', 19), column('Qty', 10, 'right'), column('Rate', 9, 'right'), column('Line value', 12, 'right'), column('GST / freight', 13, 'right'), column('Invoice total', 12, 'right')],
    note: 'Mkt is the brass market rate recorded on the bill, in ₹/kg.',
    rows: salesRows, footerRow: ['Month total', '', '', '', '', money(salesItems.reduce((sum, row) => sum + row.amount, 0)), `GST ${money(salesGst)}\nFreight ${money(salesTransport)}`, money(billed)],
  })

  analysis.push({kind: 'table', title: 'Receipts by customer', group: 'receipts',
    columns: [column('Customer', 58), column('Receipts', 17, 'right'), column('Collected', 25, 'right')],
    rows: [...receiptsByCustomer].sort((a,b) => b[1].total - a[1].total).map(([id, row]) => [customerNames.get(id) ?? 'Unknown customer', row.count, money(row.total)]),
    footerRow: ['Month total', customerPayments.length, money(collected)],
  })

  const supplierBought = new Map<string, number>()
  const supplierPaid = new Map<string, number>()
  if (purchase) {
    let bought = 0
    let boughtKg = 0
    let purchaseGst = 0
    let adjustmentsAndRound = 0
    let paid = 0
    let refunds = 0
    const purchaseItems: Line[] = []
    for (const bill of sorted((purchase.bills ?? []).filter(inMonth))) {
      const ref = `${formatFullDate(bill.date)}\n${bill.inNo}`
      if (bill.cancelled) {
        purchaseRows.push([ref, bill.supplierName, 'Voided · excluded from totals', '', '', '', '', '', 'Void'])
        continue
      }
      bought += bill.netPaise
      supplierBought.set(bill.supplierId, (supplierBought.get(bill.supplierId) ?? 0) + bill.netPaise)
      week(bill.date).bought += bill.netPaise / 100
      day(bill.date).bought += bill.netPaise / 100
      const materialRows = getChittyMaterialRows({ lines: bill.lines, bardan: bill.bardan }).lines
      const lines = materialRows.map((line) => ({ name: line.itemName, qty: line.grossG / 1000, unit: 'kg', amount: line.netPaise / 100 }))
      boughtKg += lines.reduce((sum, item) => sum + item.qty, 0)
      purchaseItems.push(...lines)
      const net = computeBillNet(bill.lines, bill.adjustments, bill.bardan, bill.taxMode, bill.gstRateBp)
      const gst = bill.taxMode === 'gst' ? net.taxPaise : 0
      const changes = bill.netPaise - gst - materialRows.reduce((sum, row) => sum + row.netPaise, 0)
      purchaseGst += gst
      adjustmentsAndRound += changes
      const status = { open: 'Unpaid', partial: 'Part paid', nil: 'Paid in full', cancelled: 'Void' }[bill.status]
      purchaseRows.push([
        ref, bill.supplierName, lines.map((line) => line.name).join('\n'),
        lines.map((line) => qty(line.qty, 'kg')).join('\n'),
        materialRows.map((line) => `₹${qtyFormat.format(line.rateMilli / 1000)}`).join('\n'),
        lines.map((line) => money(line.amount)).join('\n'),
        [gst ? `GST ${money(gst / 100)}` : '', changes ? `Adj. ${money(changes / 100)}` : '', net.rcmLiabilityPaise ? `RCM* ${money(net.rcmLiabilityPaise / 100)}` : ''].filter(Boolean).join('\n') || '—',
        money(bill.netPaise / 100),
        [status, ...(bill.duePaise > 0 ? [`Due ${money(bill.duePaise / 100)}`] : [])].join('\n'),
      ])
      day(bill.date).entries.push(['Purchase', [bill.supplierName, briefItems(lines)].filter(Boolean).join(' · '), money(bill.netPaise / 100)])
      chitties.push({ module: 'Purchase', kind: 'bill', id: bill.id, date: bill.date })
    }
    for (const payment of supplierPayments) {
      const { direction } = supplierPaymentActivity(payment.kind)
      if (direction === 'incoming') {
        refunds += payment.amountPaise
        day(payment.date).entries.push(['Supplier refund', payment.supplierName, money(payment.amountPaise / 100)])
      }
      if (direction === 'non-cash') {
        day(payment.date).entries.push([supplierPaymentActivity(payment.kind).label, payment.supplierName, money(payment.amountPaise / 100)])
      }
      if (direction === 'outgoing') {
        paid += payment.amountPaise
        week(payment.date).paid += payment.amountPaise / 100
        supplierPaid.set(payment.supplierId, (supplierPaid.get(payment.supplierId) ?? 0) + payment.amountPaise)
        day(payment.date).paid += payment.amountPaise / 100
        day(payment.date).entries.push(['Paid out', payment.supplierName, money(payment.amountPaise / 100)])
      }
    }
    overview.push({ title: 'Purchase', metrics: [
      { label: 'Purchase bills', value: money(bought / 100) },
      { label: 'Paid to suppliers', value: money(paid / 100) },
      { label: 'Chargeable weight', value: qty(boughtKg, 'kg') },
      { label: 'Bills', value: String(purchaseBills.length) },
      { label: 'Average purchase bill', value: purchaseBills.length ? money(bought / 100 / purchaseBills.length) : '—' },
      ...(refunds ? [{ label: 'Supplier refunds received', value: money(refunds / 100) }] : []),
    ] })
    addItemAnalysis('Purchases by material · after bag deductions', purchaseItems)
    analysis.push({ kind: 'table', title: 'Purchase register', group: 'purchase',
      columns: [column('Date / bill', 12), column('Supplier', 12), column('Materials', 15), column('Chargeable', 11, 'right'), column('Rate / kg', 8, 'right'), column('Line value', 10, 'right'), column('Tax / adj.', 11, 'right'), column('Net bill', 11, 'right'), column('Payment status', 10)],
      rows: purchaseRows, footerRow: ['Month total', '', '', qty(boughtKg, 'kg'), '', money(purchaseItems.reduce((sum, line) => sum + line.amount, 0)), `GST ${money(purchaseGst / 100)}\nAdj. ${money(adjustmentsAndRound / 100)}`, money(bought / 100), ''],
      note: 'RCM is shown separately and excluded from bill net. Payment status reflects the bill at export time.',

    })
  }

  if (casting) {
    let castKg = 0
    let metalKg = 0
    let runs = 0
    let melKg = 0
    let readyCost = 0
    let readyKg = 0
    const castingItems: Line[] = []
    for (const session of sorted(sessions)) {
      castKg += session.totalWireOut
      week(session.date).wire += session.totalWireOut
      metalKg += session.totalInputKg
      runs += session.unit
      melKg += session.totalMel
      if (session.finalProductCostPerKg > 0 && session.totalWireOut > 0) {
        readyCost += session.finalProductCostPerKg * session.totalWireOut
        readyKg += session.totalWireOut
      }
      day(session.date).output += session.totalWireOut
      const linesByRate = new Map<string, Line & { rate: number }>()
      for (const input of session.inputs) {
        const name = input.materialName.trim() || 'Unknown material'
        const key = JSON.stringify([name.toLowerCase(), input.rate])
        const line = linesByRate.get(key) ?? { name, qty: 0, unit: 'kg', amount: 0, rate: input.rate }
        line.qty += input.qty
        line.amount += input.amount
        linesByRate.set(key, line)
      }
      const lines = [...linesByRate.values()].sort((a, b) => a.name.localeCompare(b.name) || a.rate - b.rate)
      castingItems.push(...lines)
      castingRows.push([
        formatFullDate(session.date), String(session.unit), lines.map((line) => line.name).join('\n'),
        lines.map((line) => `${qty(line.qty, 'kg')} @ ₹${qtyFormat.format(line.rate)}`).join('\n'),
        qty(session.totalInputKg, 'kg'), qty(session.totalWireOut, 'kg'), qty(session.totalMel, 'kg'),
        session.finalProductCostPerKg > 0 ? money(session.finalProductCostPerKg) : '—',
      ])
      day(session.date).entries.push(['Casting', briefItems(lines) || 'Casting session', qty(session.totalWireOut, 'kg')])
      chitties.push({ module: 'Casting', kind: 'session', id: session.id, date: session.date })
    }
    overview.push({ title: 'Casting', metrics: [
      { label: 'Wire out', value: qty(castKg, 'kg') },
      { label: 'Recorded metal in', value: qty(metalKg, 'kg') },
      { label: 'Sessions', value: String(sessions.length) },
      { label: 'Batches', value: String(runs) },
      { label: 'Mel', value: qty(melKg, 'kg') },
      { label: 'Avg ready cost / kg', value: readyKg ? money(readyCost / readyKg) : '—' },
    ] })
    addItemAnalysis('Casting material used', castingItems)
    analysis.push({ kind: 'table', title: 'Casting register', group: 'casting',
      columns: [column('Date', 12), column('Batches', 7, 'right'), column('Materials', 23), column('Qty @ rate', 18, 'right'), column('Metal in*', 10, 'right'), column('Wire out', 10, 'right'), column('Mel', 8, 'right'), column('Ready / kg', 12, 'right')],
      rows: castingRows, footerRow: ['Month total', String(runs), '', '', qty(metalKg, 'kg'), qty(castKg, 'kg'), qty(melKg, 'kg'), ''],
      note: 'Recorded metal in and wire out are independent. Wire out can exceed the recorded input.',
    })
  }

  analysis.push({
    kind: 'table', title: 'Daily activity', group: 'activity',
    columns: [column('Date', 14), column('Activity', 17), column('Party and items', 53), column('Value', 16, 'right')],
    rows: [...activity].sort(([a], [b]) => a.localeCompare(b)).flatMap(([date, row]) => [
      [formatFullDate(date), 'Day total', [
        row.billed ? `Billed ${money(row.billed)}` : '', row.received ? `Collected ${money(row.received)}` : '',
        row.bought ? `Bought ${money(row.bought)}` : '', row.paid ? `Paid out ${money(row.paid)}` : '',
        row.output ? `Wire out ${qty(row.output, 'kg')}` : '',
      ].filter(Boolean).join(' · '), ''],
      ...row.entries.map((entry) => ['', ...entry]),
    ]),
  })
  analysis.push({ kind: 'table', title: 'Weekly activity and rates', group: 'trends',
    columns: [column('Days of month', 13), column('Invoiced', 14, 'right'), column('Collected', 14, 'right'),
      ...(purchase ? [column('Bought', 14, 'right'), column('Paid out', 14, 'right')] : []),
      ...(casting ? [column('Wire out', 13, 'right')] : []),
      column('Sell / kg', 11, 'right'), column('Market / kg', 11, 'right'), column('Spread / kg', 11, 'right')],
    rows: [...weeks.entries()].sort(([a], [b]) => a - b).map(([day, row]) => [
      `${day}–${Math.min(day + 6, nextMonth.getUTCDate())}`, money(row.billed), money(row.collected),
      ...(purchase ? [money(row.bought), money(row.paid)] : []),
      ...(casting ? [qty(row.wire, 'kg')] : []),
      row.matchedKg ? money(row.sellValue / row.matchedKg) : '—',
      row.matchedKg ? money(row.marketValue / row.matchedKg) : '—',
      row.matchedKg ? money((row.sellValue - row.marketValue) / row.matchedKg) : '—',
    ]),
    note: 'Market means recorded brass market rate. Spread compares selling and market rates on the same matched kg.',
  })
  const customerSnapshot = (date: string) => new Map(buildOutstandingReport({
    ...sales, asOf: date, customerId: '', status: 'all',
    customers: sales.customers.map((customer) => ({
      ...customer, openingBalance: (customer.openingBalanceDate ?? '') <= date ? customer.openingBalance : 0,
    })),
  }).rows.map((row) => [row.customerId, rounded(row.closingBalance)]))
  const customerOpening = customerSnapshot(beforeMonth)
  const customerClosing = customerSnapshot(asOf)
  const customerRows = [...new Set([...customerOpening.keys(), ...customerClosing.keys(), ...billedByCustomer.keys(), ...receiptsByCustomer.keys()])].map((id) => ({
    name: customerNames.get(id) ?? 'Unknown customer',
    opening: customerOpening.get(id) ?? 0, closing: customerClosing.get(id) ?? 0,
    billed: billedByCustomer.get(id) ?? 0, received: receiptsByCustomer.get(id)?.total ?? 0,
  })).sort((a, b) => b.closing - a.closing)
  const salesOpening = customerRows.reduce((total, row) => total + Math.max(0, row.opening), 0)
  const receivable = customerRows.reduce((total, row) => total + Math.max(0, row.closing), 0)
  const customerAdvances = customerRows.reduce((total, row) => total + Math.max(0, -row.closing), 0)
  const salesOther = rounded(receivable - salesOpening - billed + collected)
  analysis.push({ kind: 'table', title: 'Customer balances', group: 'balances',
    columns: [column('Customer', 34), column('Opening net', 14, 'right'), column('Invoiced', 13, 'right'), column('Collected', 13, 'right'), column('Owes us', 13, 'right'), column('Advance', 13, 'right')],
    rows: customerRows.map((row) => [row.name, money(row.opening), money(row.billed), money(row.received), money(Math.max(0, row.closing)), money(Math.max(0, -row.closing))]),
    footerRow: ['Total', money(customerRows.reduce((n, row) => n + row.opening, 0)), money(billed), money(collected), money(receivable), money(customerAdvances)],
    note: 'Opening net includes customer advances as negative balances. Owes us lists only positive amounts.',
  })

  function supplierSnapshot(bundle: Parameters<typeof bundleToSettlementInput>[0], asOfDate: string) {
    const through = (date: string) => date.slice(0, 10) <= asOfDate
    const bills = bundle.bills.filter((bill) => through(bill.date))
    const payments = bundle.payments.filter((payment) => through(payment.date))
    const billIds = new Set(bills.map((bill) => bill.id))
    const paymentIds = new Set(payments.map((payment) => payment.id))
    return computeSupplierSettlement(bundleToSettlementInput({
      ...bundle, bills, payments,
      supplier: through(bundle.supplier.openingBalanceDate) ? bundle.supplier : { ...bundle.supplier, openingKachaPaise: 0, openingGstPaise: 0 },
      bardan: bundle.bardan.filter((entry) => billIds.has(entry.billId) && through(entry.date)),
      allocations: bundle.allocations.filter((pin) => billIds.has(pin.billId) && paymentIds.has(pin.paymentId)),
    }))
  }
  const supplierRows = [...(purchase?.supplierContexts?.values() ?? [])].map(({ bundle }) => {
    const opening = supplierSnapshot(bundle, beforeMonth)
    const close = supplierSnapshot(bundle, asOf)
    return {
      name: bundle.supplier.companyName,
      opening: opening.pools.kacha.outstandingPaise + opening.pools.gst.outstandingPaise,
      openingAdvance: opening.pools.kacha.advancePaise + opening.pools.gst.advancePaise,
      billed: supplierBought.get(bundle.supplier.id) ?? 0, paid: supplierPaid.get(bundle.supplier.id) ?? 0,
      kacha: close.pools.kacha.outstandingPaise, gst: close.pools.gst.outstandingPaise,
      advance: close.pools.kacha.advancePaise + close.pools.gst.advancePaise,
    }
  }).filter((row) => row.opening || row.openingAdvance || row.billed || row.paid || row.kacha || row.gst || row.advance)
    .sort((a, b) => b.kacha + b.gst - a.kacha - a.gst)
  const supplierTotal = (key: 'opening' | 'billed' | 'paid' | 'kacha' | 'gst' | 'advance') => supplierRows.reduce((total, row) => total + row[key], 0)
  const payable = supplierTotal('kacha') + supplierTotal('gst')
  const purchaseOther = payable - supplierTotal('opening') - supplierTotal('billed') + supplierTotal('paid')
  if (purchase) analysis.push({ kind: 'table', title: 'Supplier balances', group: 'balances',
    columns: [column('Supplier', 25), column('Opening due', 13, 'right'), column('Billed', 13, 'right'), column('Paid out', 13, 'right'), column('Kacha due', 12, 'right'), column('GST-pool due', 12, 'right'), column('Advance', 12, 'right')],
    rows: supplierRows.map((row) => [row.name, money(row.opening/100), money(row.billed/100), money(row.paid/100), money(row.kacha/100), money(row.gst/100), money(row.advance/100)]),
    footerRow: ['Total', ...(['opening','billed','paid','kacha','gst','advance'] as const).map((key) => money(supplierTotal(key)/100))],
    note: 'GST-pool due is the outstanding balance on bills in that pool. GST tax is shown in the Purchase register.',
  })
  const balances = { asOf: formatFullDate(asOf), sections: [
    { title: 'Customers owe us', total: money(receivable),
      detail: [
        { label: 'Opening dues', value: money(salesOpening) },
        { label: '+ Invoiced', value: money(billed) },
        { label: '− Collected', value: money(collected) },
        ...(salesOther ? [{ label: '± Advances / other movement', value: money(salesOther) }] : []),
      ], rows: [] },
    ...(purchase ? [{ title: 'We owe suppliers', total: money(payable / 100),
      detail: [
        { label: 'Opening dues', value: money(supplierTotal('opening') / 100) },
        { label: '+ Purchase bills', value: money(supplierTotal('billed') / 100) },
        { label: '− Paid out', value: money(supplierTotal('paid') / 100) },
        ...(purchaseOther ? [{ label: '± Credits / other movement', value: money(purchaseOther / 100) }] : []),
      ], rows: [] }] : []),
  ] }
  const order = { Sales: 0, Purchase: 1, Casting: 2 }
  chitties.sort((a, b) => order[a.module] - order[b.module] || a.date.localeCompare(b.date))
  return { monthLabel: new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`)), overview, analysis, balances, chitties }
}
