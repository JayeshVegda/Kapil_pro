import { useMemo } from 'react'
import { StickyNote } from 'lucide-react'
import { computeBillNet } from '@/domain/supplier-purchases'
import { formatFullDate } from '@/lib/date'
import { purchaseReceiptBagCount } from '@/domain/purchase-receipt-memos'
import { formatPaiseInr } from '@/lib/inr-format'
import { gramsToKgText } from '@/domain/supplier-units'

export type ChittyLine = {
  id?: string
  settlementLineIndex?: number
  itemName: string
  weightG: number
  rateMilli: number
  amountPaise: number
  bardanG?: number
  bardanText?: string
}
export type ChittyAdjustment = { type: string; amountPaise: number; note?: string }
export type ChittyBardan = {
  rateLineId?: string
  rateLineIndex?: number
  itemName?: string
  bagCount?: number
  bardanG: number
  rateMilli: number
  method: string
  creditPaise: number
  cashAmountPaise: number
  date: string
  note: string
}
export type ChittyPaymentRow = {
  hasNote?: boolean
  creditLabel?: string
  date: string
  mode: string
  reference: string
  amountPaise: number
  pinned: boolean
}
export type ChittyStatus = 'open' | 'partial' | 'nil' | 'cancelled'

export type BillChittyData = {
  inNo: string
  date: string
  supplierName: string
  /** Pool drives the firm-heading ink: kacha = slate-950, gst = red. */
  pool?: 'kacha' | 'gst'
  taxMode: string
  gstRateBp: number
  supplierBillNo: string
  bagsAtReceiptKg?: number | null
  vehicleNo?: string
  lines: ChittyLine[]
  adjustments: ChittyAdjustment[]
  bardan: ChittyBardan[]
  paidRows: ChittyPaymentRow[]
  advancePaise?: number
  cancelled?: boolean
  cancelReason?: string
  statusOverride?: ChittyStatus
}

export type ChittyTotals = {
  linesTotalPaise: number
  bardanCreditPaise: number
  qualityCutPaise: number
  otherAdjustmentsPaise: number
  taxablePaise: number
  taxPaise: number
  rcmLiabilityPaise: number
  roundOffPaise: number
  netPaise: number
  paidPaise: number
  duePaise: number
  advancePaise: number
  status: ChittyStatus
}

/**
 * Shared totals calculation for view and preview modes.
 */
export function computeChittyTotals(data: BillChittyData, _mode: 'view' | 'preview' = 'view'): ChittyTotals {
  const net = computeBillNet(
    data.lines.map((l) => ({ amountPaise: l.amountPaise })),
    data.adjustments.map((a) => ({ type: a.type, amountPaise: a.amountPaise })),
    data.bardan.map((b) => ({ method: b.method, creditPaise: b.creditPaise, cashAmountPaise: b.cashAmountPaise })),
    data.taxMode,
    data.gstRateBp,
  )
  const paidPaise = data.paidRows.reduce((sum, row) => sum + row.amountPaise, 0)
  const duePaise = Math.max(0, net.netPaise - paidPaise)
  const advancePaise = data.cancelled ? 0 : Math.max(0, data.advancePaise ?? paidPaise - net.netPaise)
  const status: ChittyStatus = data.cancelled
    ? 'cancelled'
    : (data.statusOverride ?? (duePaise === 0 ? 'nil' : paidPaise > 0 ? 'partial' : 'open'))
  return {
    linesTotalPaise: net.linesTotalPaise,
    bardanCreditPaise: net.bardanDeductPaise,
    qualityCutPaise: net.qualityCutPaise,
    otherAdjustmentsPaise: net.otherAdjustmentsPaise,
    taxablePaise: net.taxablePaise,
    taxPaise: net.taxPaise,
    rcmLiabilityPaise: net.rcmLiabilityPaise,
    roundOffPaise: net.roundOffPaise,
    netPaise: net.netPaise,
    paidPaise,
    duePaise,
    advancePaise,
    status,
  }
}

const adjustmentNames: Record<string, string> = { labour: 'Labour', transport: 'Transport', quality_cut: 'Quality Cut' }
const rateDisplay = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2 })
const weightDisplay = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 })
const chittyWeight = new Intl.NumberFormat('en-IN', { useGrouping: false, minimumFractionDigits: 3, maximumFractionDigits: 3 })
const formatLineWeight = (grams: number) => chittyWeight.format(grams / 1000)
const breakdownCardClass = 'mt-2 rounded-md border border-border bg-secondary/70 px-2 py-2 text-[11px] leading-snug print:[print-color-adjust:exact]'
export const formatChittyRate = (rateMilli: number) => `₹${rateDisplay.format(rateMilli / 1000)}`
const signedMoney = (paise: number) => `${paise < 0 ? '−' : '+'}${formatPaiseInr(Math.abs(paise))}`


export function StatusStamp({ status }: { status: ChittyStatus }) {
  const styles: Record<ChittyStatus, string> = {
    open: 'border-rose-300 text-rose-600 bg-rose-50/50',
    partial: 'border-amber-300 text-amber-700 bg-amber-50/50',
    nil: 'border-emerald-300 text-emerald-700 bg-emerald-50/50',
    cancelled: 'border-slate-400 text-slate-500 bg-slate-50 line-through',
  }
  return (
    <span
      className={`inline-flex items-center rounded border px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider ${styles[status]}`}
    >
      {status}
    </span>
  )
}

export function getChittyMaterialRows(data: Pick<BillChittyData, 'lines' | 'bardan'>) {
  const lines = data.lines.map((line, index) => {
    const entries = data.bardan.filter((entry) => {
      if (entry.rateLineId) return entry.rateLineId === line.id
      if (entry.rateLineIndex !== undefined) return entry.rateLineIndex === (line.settlementLineIndex ?? index)
      return data.lines.length === 1
    })
    const deductions = entries.filter((entry) => entry.method === 'deduct')
    const lessG = deductions.reduce((sum, entry) => sum + entry.bardanG, 0)
    const creditPaise = deductions.reduce((sum, entry) => sum + entry.creditPaise, 0)
    const mismatchRates = [...new Set(
      deductions
        .filter((entry) => entry.rateMilli > 0 && entry.rateMilli !== line.rateMilli)
        .map((entry) => `${formatChittyRate(entry.rateMilli)}/kg`),
    )]
    return {
      ...line, lessG, creditPaise,
      settlementLabels: [
        ...(mismatchRates.length > 0 ? [`Bardan @ ${mismatchRates.join(', ')}`] : []),
        ...entries.flatMap((entry) => {
          if (entry.method === 'in_kind') return ['Settled in kind']
          if (entry.method === 'cash_back') return [`Cash memo · ${formatPaiseInr(entry.cashAmountPaise)}`]
          if (entry.method === 'advance') return [`Pool credit · ${formatPaiseInr(entry.creditPaise)}`]
          return []
        }),
      ],
      bags: purchaseReceiptBagCount(line.bardanText) || entries.reduce((sum, entry) => sum + (entry.bagCount ?? 0), 0),
      grossG: line.weightG - lessG,
      netPaise: line.amountPaise - creditPaise,
    }
  })
  const showBardanColumns = lines.some((line) => line.bags > 0 || line.lessG > 0 || line.settlementLabels.length > 0)
  return { lines, showBardanColumns }
}

export function BillChitty({
  data,
  mode = 'view',
  density = 'regular',
}: {
  data: BillChittyData
  mode?: 'view' | 'preview'
  density?: 'regular' | 'comfortable' | 'dialog' | 'compact-print'
}) {
  const totals = computeChittyTotals(data, mode)
  const supplier = data.supplierName.trim()
  const compactPrint = density === 'compact-print'
  const isGst = data.pool === 'gst' || data.taxMode === 'gst'
  const bagWeight = data.bagsAtReceiptKg ?? 0
  const details = [
    ['Supplier invoice no.', data.supplierBillNo.trim()],
    ['Bag weight memo', bagWeight > 0 ? `${weightDisplay.format(bagWeight)} kg` : ''],
    ['Vehicle no.', data.vehicleNo?.trim()],
  ]
  const adjustments = data.adjustments.filter((row) => row.amountPaise !== 0).map((row) => {
    const note = row.note?.trim().replace(/^other$/i, '')
    return {
      label: note || adjustmentNames[row.type] || 'Adjustment',
      amount: row.type === 'quality_cut' ? -row.amountPaise : row.amountPaise,
      hasNote: Boolean(note),
    }
  })
  const gstRateLabel = data.taxMode === 'gst' && totals.taxPaise > 0 ? `GST ${data.gstRateBp / 100}%` : null
  const gstAmount = gstRateLabel ? signedMoney(totals.taxPaise) : null
  const adjustmentsTotal = adjustments.reduce((sum, row) => sum + row.amount, 0)
  const paidRows = data.paidRows.filter((row) => row.amountPaise !== 0)
  const { lines, showBardanColumns } = getChittyMaterialRows(data)
  const unassignedCredit = totals.bardanCreditPaise - lines.reduce((sum, line) => sum + line.creditPaise, 0)

  return (
    <article aria-label="Purchase bill" className={`${supplier ? compactPrint ? 'purchase-compact-chitty' : 'print-chitty' : 'print:hidden'} @container mx-auto w-full border border-border bg-card text-xs text-foreground ${compactPrint ? 'rounded-md p-2' : density === 'dialog' ? 'max-w-2xl rounded-xl p-4 shadow-sm sm:p-5' : 'max-w-2xl rounded-xl p-4 shadow-sm sm:p-6'}`}>
      <header className={`border-b-2 pb-2.5 ${compactPrint ? 'px-1.5' : 'pb-3'} ${isGst ? 'border-due' : 'border-foreground'}`}>
        <div className={`flex justify-between gap-x-3 gap-y-1 ${compactPrint ? 'items-start' : 'flex-wrap items-baseline gap-x-4'}`}>
          <div data-chitty-part="supplier" className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-[11px] font-semibold tracking-wide text-muted-foreground">SUPPLIER</span>
            <span className={`min-w-0 break-words text-sm font-bold ${supplier ? 'text-foreground' : 'text-due'}`}>
              {supplier || 'Supplier not selected'}
            </span>
          </div>
          <div className={`shrink-0 tabular-nums ${compactPrint ? 'text-right leading-tight' : 'flex items-baseline gap-3'}`}>
            <p className={`font-mono text-xs font-bold ${isGst ? 'text-due' : 'text-foreground'}`}>Bill No: {data.inNo || '—'}</p>
            <p className="text-xs text-muted-foreground">Date: {data.date ? formatFullDate(data.date) : '—'}</p>
          </div>
        </div>
        {details.some(([, value]) => value) && <dl className="mt-1.5 flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground">
          {details.map(([label, value]) => value && <div key={label} className="min-w-0"><dt className="inline font-semibold">{label} </dt><dd className="inline break-words">{value}</dd></div>)}
        </dl>}
        {data.cancelled && <p className="mt-1 font-bold text-due">VOID</p>}
      </header>

      <div className={compactPrint ? 'mt-1.5 block' : `mt-2 hidden print:block ${showBardanColumns ? '@lg:block' : '@sm:block'}`}>
        <table className="w-full border-collapse text-left tabular-nums">
          <thead className="border-b border-border bg-muted text-muted-foreground">
            <tr>
              <th scope="col" className="rounded-tl-md py-2 pl-2 pr-1">Item</th>
              <th scope="col" className="px-1 py-2 text-right">Total Wt</th>
              {showBardanColumns && <>
                <th scope="col" className="px-1 py-2 text-right">Bardan</th>
                <th scope="col" aria-label="Bardan weight deducted in kilograms" className="px-1 py-2 text-right">B Less</th>
                <th scope="col" className="px-1 py-2 text-right">Net Wt</th>
              </>}
              <th scope="col" className="px-1 py-2 text-right">Rate</th>
              <th scope="col" className="rounded-tr-md py-2 pl-1 pr-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {lines.map((line, index) => (
              <tr key={line.id || index}>
                <th scope="row" className="wrap-anywhere py-2 pl-2 pr-1 font-semibold">{line.itemName}{line.settlementLabels.length > 0 && <span className="block font-normal text-muted-foreground">{line.settlementLabels.join(' · ')}</span>}</th>
                <td className="whitespace-nowrap px-1 py-2 text-right">{formatLineWeight(line.weightG)}</td>
                {showBardanColumns && <>
                  <td className="px-1 py-2 text-right">{line.bags || '—'}</td>
                  <td className="whitespace-nowrap px-1 py-2 text-right">{line.lessG ? formatLineWeight(line.lessG) : '—'}</td>
                  <td className="whitespace-nowrap px-1 py-2 text-right font-semibold">{formatLineWeight(line.grossG)}</td>
                </>}
                <td className="whitespace-nowrap px-1 py-2 text-right">{formatChittyRate(line.rateMilli)}</td>
                <td className="whitespace-nowrap py-2 pl-1 pr-2 text-right font-semibold">{formatPaiseInr(line.netPaise)}</td>
              </tr>
            ))}
            {unassignedCredit !== 0 && <tr><th colSpan={showBardanColumns ? 6 : 3} scope="row" className="py-1 pl-2">Unassigned Bardan deduction</th><td className="pr-2 text-right">{signedMoney(-unassignedCredit)}</td></tr>}
            {gstRateLabel && (
              <tr>
                <td colSpan={showBardanColumns ? 5 : 2} />
                <td className="whitespace-nowrap px-1 py-2 text-right font-semibold">{gstRateLabel}</td>
                <td className="whitespace-nowrap py-2 pl-1 pr-2 text-right font-semibold">{gstAmount}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {!compactPrint && <div className={`mt-2 print:hidden ${showBardanColumns ? '@lg:hidden' : '@sm:hidden'}`}>
        <ol className="divide-y divide-border/50">
          {lines.map((line, index) => (
            <li key={line.id || index} className="py-2">
              <div className="flex justify-between gap-2 font-semibold"><span className="min-w-0 break-words">{line.itemName}</span><span className="shrink-0 tabular-nums">{formatPaiseInr(line.netPaise)}</span></div>
              <dl className="mt-0.5 flex flex-wrap gap-x-3 gap-y-1 tabular-nums text-muted-foreground">
                <div><dt className="inline">Total Wt </dt><dd className="inline whitespace-nowrap">{formatLineWeight(line.weightG)}</dd></div>
                {showBardanColumns && <>
                  <div><dt className="inline">Bardan </dt><dd className="inline whitespace-nowrap">{line.bags || '—'}</dd></div>
                  <div><dt className="inline">B Less </dt><dd className="inline whitespace-nowrap">{line.lessG ? formatLineWeight(line.lessG) : '—'}</dd></div>
                  <div><dt className="inline">Net Wt </dt><dd className="inline whitespace-nowrap font-semibold text-foreground">{formatLineWeight(line.grossG)}</dd></div>
                </>}
                <div><dt className="inline">Rate </dt><dd className="inline whitespace-nowrap">{formatChittyRate(line.rateMilli)}</dd></div>
              </dl>
              {line.settlementLabels.length > 0 && <p className="mt-0.5 text-muted-foreground">{line.settlementLabels.join(' · ')}</p>}
            </li>
          ))}
          {unassignedCredit !== 0 && <li className="flex justify-between gap-2 py-1"><span>Unassigned Bardan deduction</span><span>{signedMoney(-unassignedCredit)}</span></li>}
          {gstRateLabel && <li className="flex justify-end gap-4 py-2 font-semibold tabular-nums"><span>{gstRateLabel}</span><span className="whitespace-nowrap">{gstAmount}</span></li>}
        </ol>
      </div>}

      {adjustments.length > 0 && <section data-chitty-part="breakdown" className={breakdownCardClass}>
        <h2 className="font-bold text-foreground">ADJUSTMENTS</h2>
        <dl className="mt-1 divide-y divide-border/60">
          {adjustments.map((row, index) => <div key={index} className="flex items-baseline justify-between gap-3 py-1">
            <dt className="min-w-0 break-words text-xs text-foreground">
              {row.hasNote && <StickyNote size={13} className="mr-1 inline-block align-text-bottom text-muted-foreground" aria-hidden="true" />}
              {row.amount < 0 ? 'Less' : 'Add'}: {row.label}
            </dt>
            <dd data-chitty-part="adjustment-amount" className={`shrink-0 font-mono text-sm font-bold tabular-nums ${row.amount < 0 ? 'text-due' : 'text-success'}`}>
              {signedMoney(row.amount)}
            </dd>
          </div>)}
          {adjustments.length > 1 && <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-border pt-1.5 font-semibold text-foreground"><dt className="text-xs">Adjustments total</dt><dd className="font-mono text-sm font-bold tabular-nums">{signedMoney(adjustmentsTotal)}</dd></div>}
        </dl>
      </section>}

      <section data-chitty-part="net" className="mt-1.5 rounded-md border border-border bg-secondary/80 px-2.5 py-1.5">
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5">
          <h2 className="text-xs font-bold tracking-wide text-foreground">BILL NET AMOUNT</h2>
          <strong className="font-mono text-base font-extrabold leading-tight tabular-nums text-foreground">{formatPaiseInr(totals.netPaise)}</strong>
        </div>
      </section>

      {totals.rcmLiabilityPaise > 0 && <p className="mt-2 text-muted-foreground">RCM liability ({data.gstRateBp / 100}%) · {signedMoney(totals.rcmLiabilityPaise)} · outside bill net</p>}

      {paidRows.length > 0 && <section data-chitty-part="breakdown" className={breakdownCardClass}>
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-bold text-foreground">PAYMENT</h2>
          {paidRows.length > 1 && (
            <span className="text-[11px] font-medium text-muted-foreground">{paidRows.length} credits</span>
          )}
        </div>
        <dl className="mt-1 divide-y divide-border/60">
          {paidRows.map((row, index) => {
            const label = row.creditLabel || (row.date ? `Paid on ${formatFullDate(row.date)}` : row.reference || 'Credit applied')
            return (
              <div key={index} className="flex items-baseline justify-between gap-3 py-1">
                <dt className="min-w-0 break-words text-xs text-foreground">
                  {row.hasNote && <StickyNote size={13} className="mr-1 inline-block align-text-bottom text-due" role="img" aria-label="Payment note recorded" />}
                  {label}{row.mode ? ` (${row.mode})` : ''}
                </dt>
                <dd data-chitty-part="credit-amount" className="shrink-0 font-mono text-base font-extrabold tabular-nums text-due">
                  {signedMoney(-row.amountPaise)}
                </dd>
              </div>
            )
          })}
          {paidRows.length > 1 && (
            <div className="mt-1 flex items-baseline justify-between gap-3 border-t border-border pt-1.5">
              <dt className="text-xs font-bold text-foreground">Total Credit</dt>
              <dd data-chitty-part="credit-total" className="shrink-0 font-mono text-base font-black tabular-nums text-due">
                {signedMoney(-totals.paidPaise)}
              </dd>
            </div>
          )}
        </dl>
      </section>}

      <section data-chitty-part="due" className={`mt-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t-2 px-2 pt-2.5 ${isGst ? 'border-due' : 'border-foreground'}`}>
        <h2 className="font-bold tracking-wide text-foreground">{totals.duePaise === 0 && totals.advancePaise > 0 ? 'ADVANCE' : 'BALANCE DUE'}</h2>
        {totals.status === 'cancelled' ? <strong className="text-muted-foreground">VOID</strong>
          : totals.duePaise > 0 ? <strong className="font-mono text-xl font-black tabular-nums text-due">{formatPaiseInr(totals.duePaise)}</strong>
          : totals.advancePaise > 0 ? <strong className="font-mono text-xl font-black tabular-nums text-success">{formatPaiseInr(totals.advancePaise)}</strong>
          : !supplier || !data.lines.length ? <strong className="text-muted-foreground">—</strong>
          : <strong className="text-base font-black text-success whitespace-nowrap">PAID IN FULL</strong>}
      </section>

    </article>
  )
}

/**
 * Dedicated KPI box rendered immediately after Bill Chitty.
 * Displays:
 * 1. Purchase rate/price for the items & overall average
 * 2. Amount and details of last payment paid
 * 3. Operational metadata not represented in Bill Chitty (Kacha/GST, status, settlement, notes)
 */
export function BillChittyKpiBox({
  data,
  duePaise,
  lastPayment,
}: {
  data: BillChittyData
  duePaise?: number
  lastPayment?: { amountPaise: number; date: string; mode?: string; reference?: string } | null
}) {
  const totals = computeChittyTotals(data, 'view')
  const totalWeightG = data.lines.reduce((s, l) => s + (l.weightG || 0), 0)
  const effectiveDuePaise = duePaise !== undefined ? duePaise : totals.duePaise

  // Last payment info from data.paidRows or prop
  const effectiveLastPayment = useMemo(() => {
    if (data.paidRows.length > 0) {
      const sorted = [...data.paidRows].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
      return sorted[0]
    }
    return lastPayment ?? null
  }, [data.paidRows, lastPayment])

  // Average purchase rate across all lines (milli-rupees per kg)
  const avgRateMilli =
    totalWeightG > 0
      ? Math.round((totals.linesTotalPaise * 10000) / totalWeightG)
      : data.lines[0]?.rateMilli ?? 0

  const isGst = data.pool === 'gst' || data.taxMode === 'gst'

  return (
    <section aria-label="Bill settlement" className="rounded-xl border border-slate-200 bg-white p-4 text-slate-900 print:hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div>
          <h4 className="text-sm font-semibold">Bill settlement</h4>
          <p className="mt-0.5 text-xs text-slate-500">{data.inNo || 'New bill'}{data.supplierName ? ` · ${data.supplierName}` : ''}</p>
        </div>
        <div className="flex gap-1.5 text-xs">
          <span className="rounded border border-slate-200 bg-slate-50 px-2 py-1">{isGst ? 'GST' : 'Kacha'}</span>
          <span className={`rounded border px-2 py-1 ${data.cancelled ? 'border-slate-200 bg-slate-50 text-slate-600' : effectiveDuePaise <= 0 ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : totals.paidPaise > 0 ? 'border-amber-200 bg-amber-50 text-amber-800' : 'border-rose-200 bg-rose-50 text-rose-800'}`}>
            {data.cancelled ? 'Cancelled' : effectiveDuePaise <= 0 ? 'Paid' : totals.paidPaise > 0 ? 'Part paid' : 'Unpaid'}
          </span>
        </div>
      </div>
      <div className="grid grid-cols-1 divide-y divide-slate-100 sm:grid-cols-3 sm:divide-x sm:divide-y-0">
        <div className="py-3 sm:pr-4"><p className="text-xs text-slate-500">Bill amount</p><p className="mt-1 font-mono text-lg font-semibold tabular-nums">{formatPaiseInr(totals.netPaise)}</p><p className="mt-1 text-xs text-slate-500">{totalWeightG > 0 ? `${gramsToKgText(totalWeightG)} kg gross` : 'No weight'}{avgRateMilli > 0 ? ` · Avg ${formatChittyRate(avgRateMilli)}/kg` : ''}</p></div>
        <div className="py-3 sm:px-4"><p className="text-xs text-slate-500">Paid so far</p><p className="mt-1 font-mono text-lg font-semibold tabular-nums text-emerald-700">{formatPaiseInr(totals.paidPaise)}</p><p className="mt-1 text-xs text-slate-500">{effectiveLastPayment ? `Last ${effectiveLastPayment.date ? formatFullDate(effectiveLastPayment.date) : 'credit'} · ${formatPaiseInr(effectiveLastPayment.amountPaise)}` : 'No payment recorded'}</p></div>
        <div className="py-3 sm:pl-4"><p className="text-xs text-slate-500">Still to pay</p><p className={`mt-1 font-mono text-lg font-semibold tabular-nums ${effectiveDuePaise > 0 ? 'text-rose-700' : 'text-emerald-700'}`}>{formatPaiseInr(Math.max(0, effectiveDuePaise))}</p><p className="mt-1 text-xs text-slate-500">{data.bardan.length > 0 ? `${data.bardan.length} bardan entries` : 'No bardan recorded'}</p></div>
      </div>
      {data.lines.length > 0 && <div className="flex flex-wrap gap-x-4 gap-y-1 border-t border-slate-100 pt-3 text-xs text-slate-600">{data.lines.map((line, index) => <span key={`${line.itemName}-${index}`}>{line.itemName} · {gramsToKgText(line.weightG)} kg @ {formatChittyRate(line.rateMilli)}/kg</span>)}</div>}
    </section>
  )
}
