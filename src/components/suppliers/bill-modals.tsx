import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownRight, ArrowLeft, CreditCard, ImageIcon, IndianRupee, Landmark, Package, ReceiptText, Upload, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { toUserMessage } from '@/app/errors'
import { invalidateAfterSupplierPurchaseWrite } from '@/app/query-invalidation'
import { DateInput } from '@/components/ui/date-input'
import {
  addPurchaseBardanEntry,
  cancelPurchaseBill,
  cancelSupplierPayment,
  createSupplierPayment,
  updatePurchaseBardanEntry,
  voidPurchaseBardanEntry,
  type PurchaseBardanView,
} from '@/data/suppliers'
import { purchaseBillQueryOptions, supplierContextQueryOptions, supplierPaymentsQueryOptions } from '@/data/purchase-queries'
import { validateManualPins, type SupplierPool } from '@/domain/supplier-settlement'
import { computeBillNet, PURCHASE_BARDAN_METHODS } from '@/domain/supplier-purchases'
import {
  buildSupplierPaymentWorkflow,
  prepareSupplierPaymentInput,
  type SupplierPaymentDraft,
  type SupplierPaymentKind,
} from '@/domain/supplier-payment-workflow'
import { SUPPLIER_PAYMENT_MODES, supplierPaymentNeedsReference, type SupplierPaymentMode } from '@/domain/supplier-payment-modes'
import { lineAmountPaise, milliToRateText, rupeesToPaise } from '@/domain/supplier-units'
import { purchaseReceiptBagCount, remainingPurchaseBags } from '@/domain/purchase-receipt-memos'
import { formatFullDate, getLocalIsoDate } from '@/lib/date'
import { formatPaiseInr } from '@/lib/inr-format'
import { PaymentAmountInput } from '@/components/ui/payment-amount-input'
import { PurchaseDialog, PurchaseReadNotice } from './purchase-dialog'
import { getPurchaseReadState, requirePurchaseRecord } from './purchase-read-state'
import { buttonClass } from '@/components/ui/form-control-classes'
import type { MusePurchaseAction } from '@/domain/muse-purchase-actions'

const MODAL_INPUT =
  'h-9 w-full rounded-md border border-slate-300 bg-white px-2.5 text-sm text-slate-800 outline-none transition focus:border-slate-500 focus:ring-1 focus:ring-slate-400/30'
const MODAL_LABEL = 'text-xs font-medium text-slate-600'

function ErrorText({ error }: { error?: string }) {
  if (!error) return null
  return <p className="text-xs text-rose-600">{error}</p>
}

// ---------------------------------------------------------------------------
// Add / Edit Bardan
// ---------------------------------------------------------------------------

const BARDAN_METHOD_OPTIONS: Array<{
  method: (typeof PURCHASE_BARDAN_METHODS)[number]
  label: string
  hint: string
}> = [
  { method: 'deduct', label: 'Deduct', hint: 'kg × rate' },
  { method: 'in_kind', label: 'In Kind', hint: 'Settled, nil' },
  { method: 'cash_back', label: 'Cash Back', hint: 'Memo only' },
  { method: 'advance', label: 'Advance', hint: 'Pool credit' },
]

export function AddBardanModal({
  billId,
  onClose,
  draft,
  entry,
  onBack,
}: {
  billId: string
  onClose: () => void
  entry?: PurchaseBardanView
  draft?: Extract<MusePurchaseAction, { kind: 'bardan' }> & { id: string }
  onBack?: () => void
}) {
  const queryClient = useQueryClient()
  const [kgStr, setKgStr] = useState(draft ? String(draft.weightG / 1000) : entry ? String(entry.bardanG / 1000) : '')
  const [method, setMethod] = useState<(typeof PURCHASE_BARDAN_METHODS)[number]>(
    draft?.method ?? PURCHASE_BARDAN_METHODS.find((m) => m === entry?.method) ?? 'deduct',
  )
  const [lineId, setLineId] = useState(draft?.lineId ?? entry?.rateLineId ?? '')
  const [bagCountText, setBagCountText] = useState<string | null>(
    draft ? String(draft.bagCount) : entry ? String(entry.bagCount ?? '') : null,
  )
  const [date, setDate] = useState(draft?.date ?? entry?.date ?? getLocalIsoDate())
  const [note, setNote] = useState(entry?.note ?? '')
  const [cashStr, setCashStr] = useState(entry?.cashAmountPaise ? String(entry.cashAmountPaise / 100) : '')
  const [errorText, setErrorText] = useState('')

  const billQuery = useQuery(purchaseBillQueryOptions(billId))
  const billState = getPurchaseReadState(billQuery, billQuery.data?.bill.id === billId ? billQuery.data : null)
  const bill = billState.status === 'ready' ? billState.record : null
  const lines = bill?.lines ?? []
  const expectedLines = lines.filter((line) => purchaseReceiptBagCount(line.receiptMemo) > 0)
  const otherEntries = (bill?.bardan ?? []).filter((row) => row.id !== entry?.id)
  const pendingLines = expectedLines.filter((line) => remainingPurchaseBags(line, otherEntries) > 0)
  const selectedLine =
    lines.find((l) => l.id === lineId) ??
    (pendingLines.length === 1 ? pendingLines[0] : lines.length === 1 ? lines[0] : undefined)
  const expectedCount = purchaseReceiptBagCount(selectedLine?.receiptMemo)
  const remainingBags = selectedLine ? remainingPurchaseBags(selectedLine, otherEntries) : 0
  const bagCount = bagCountText === null ? remainingBags : purchaseReceiptBagCount(bagCountText)
  const grams = /^\d{1,9}(?:\.\d{1,3})?$/.test(kgStr.trim()) ? Math.round(Number(kgStr) * 1000) : 0
  const rateMilli = selectedLine?.rateMilli ?? entry?.rateMilli ?? 0
  const creditPaise = method === 'deduct' || method === 'advance' ? lineAmountPaise(grams, rateMilli) : 0
  const cashPaise = method === 'cash_back' && /^\d{1,10}(?:\.\d{1,2})?$/.test(cashStr.trim()) ? rupeesToPaise(Number(cashStr)) : 0
  const needsRate = method === 'deduct' || method === 'advance'
  const bagLimitError = expectedCount > 0 && bagCount > remainingBags
    ? `Only ${remainingBags} bag${remainingBags === 1 ? '' : 's'} remaining on this item.`
    : ''
  const canSave = Boolean(
    bill &&
      !bill.bill.cancelled &&
      selectedLine &&
      grams > 0 &&
      (!needsRate || creditPaise > 0) &&
      (method !== 'cash_back' || cashPaise > 0) &&
      (!bagCountText?.trim() || bagCount > 0) &&
      (!expectedCount || (bagCount > 0 && bagCount <= remainingBags)),
  )
  const currentNet = bill
    ? computeBillNet(lines, bill.adjustments, bill.bardan, bill.bill.taxMode, bill.bill.gstRateBp).netPaise
    : null
  const revisedNet =
    bill && method === 'deduct'
      ? computeBillNet(lines, bill.adjustments, [...otherEntries, { method, creditPaise, cashAmountPaise: 0 }], bill.bill.taxMode, bill.bill.gstRateBp).netPaise
      : null
  const rateUpdated = Boolean(entry && needsRate && rateMilli > 0 && entry.rateMilli !== rateMilli)

  const addMutation = useMutation({
    mutationFn: async () => {
      const currentBill = requirePurchaseRecord(billState, 'Bill')
      if (grams <= 0) throw new Error('Enter a valid bardan weight in kg.')
      if (!canSave) throw new Error('Check the Bardan item, bag count, rate and amount.')
      const input = {
        actionDraftId: draft?.id,
        billId: currentBill.bill.id,
        bardanG: grams,
        bagCount: bagCount || undefined,
        rateLineId: selectedLine?.id,
        rateMilli,
        method,
        creditPaise,
        cashAmountPaise: cashPaise,
        date: date || currentBill.bill.date,
        note: note.trim(),
      }
      if (entry) await updatePurchaseBardanEntry(entry.id, input, entry.revision ?? 0)
      else await addPurchaseBardanEntry(input)
      return currentBill.bill.supplierId
    },
    onSuccess: async (supplierId) => {
      await invalidateAfterSupplierPurchaseWrite(queryClient, supplierId)
      onClose()
    },
    onError: (err) => setErrorText(toUserMessage(err)),
  })

  return (
    <PurchaseDialog
      title={entry ? 'Edit Bardan' : 'Add Bardan'}
      width="max-w-2xl"
      onClose={onClose}
      onSubmit={() => {
        if (!canSave || addMutation.isPending) return
        addMutation.mutate()
      }}
      canSubmit={canSave}
      submitting={addMutation.isPending}
      submitLabel={entry ? 'Update Bardan' : 'Save Bardan'}
    >
      {!bill ? (
        <PurchaseReadNotice state={billState} subject="Bill" />
      ) : (
        <div className="space-y-3">
          {/* Bill context + optional back link */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              {onBack && (
                <button
                  type="button"
                  onClick={onBack}
                  className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
                >
                  <ArrowLeft size={12} /> All Bardan
                </button>
              )}
              <span className="font-mono font-bold text-slate-900">{bill.bill.inNo}</span>
              <span className="text-slate-500">· {formatFullDate(bill.bill.date)}</span>
            </div>
            {currentNet !== null && (
              <span className="text-slate-600">
                Current net <strong className="font-mono text-slate-900">{formatPaiseInr(currentNet)}</strong>
              </span>
            )}
          </div>

          {/* Method segmented selector */}
          <div className="space-y-1">
            <span className={MODAL_LABEL}>Settlement Method</span>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4 rounded-lg border border-slate-200 bg-slate-50 p-1">
              {BARDAN_METHOD_OPTIONS.map((opt) => {
                const active = method === opt.method
                return (
                  <button
                    key={opt.method}
                    type="button"
                    onClick={() => setMethod(opt.method)}
                    className={`rounded-md px-2.5 py-1.5 text-left transition ${
                      active
                        ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-300'
                        : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
                    }`}
                  >
                    <span className="block text-xs font-semibold">{opt.label}</span>
                    <span className="block text-[11px] text-slate-500">{opt.hint}</span>
                  </button>
                )
              })}
            </div>
          </div>

          {/* Main fields */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className={MODAL_LABEL}>Item &amp; Rate</span>
              <select
                aria-label="Bardan rate line"
                className={MODAL_INPUT}
                value={selectedLine?.id ?? ''}
                onChange={(e) => {
                  setLineId(e.target.value)
                  setBagCountText(null)
                  setErrorText('')
                }}
              >
                <option value="" disabled>
                  Choose a bill line
                </option>
                {lines.map((line) => {
                  const lineRem = remainingPurchaseBags(line, otherEntries)
                  const hasBags = purchaseReceiptBagCount(line.receiptMemo) > 0
                  return (
                    <option key={line.id} value={line.id}>
                      {line.itemName} · ₹{milliToRateText(line.rateMilli)}/kg{hasBags ? ` (${lineRem} bags left)` : ''}
                    </option>
                  )
                })}
              </select>
            </label>

            <label className="flex flex-col gap-1">
              <div className="flex items-center justify-between gap-2">
                <span className={MODAL_LABEL}>
                  Bags{expectedCount > 0 ? ` (${remainingBags} of ${expectedCount} left)` : ''}
                </span>
                {expectedCount > 0 && bagCount !== remainingBags && (
                  <button
                    type="button"
                    onClick={() => setBagCountText(String(remainingBags))}
                    className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-700 hover:bg-slate-200"
                  >
                    Use {remainingBags}
                  </button>
                )}
              </div>
              <input
                className={MODAL_INPUT}
                inputMode="numeric"
                value={bagCountText ?? (remainingBags || '')}
                placeholder="Not recorded"
                onChange={(event) => {
                  setBagCountText(event.target.value)
                  setErrorText('')
                }}
              />
              {bagLimitError && <span className="text-[11px] text-rose-600">{bagLimitError}</span>}
            </label>

            <label className="flex flex-col gap-1">
              <span className={MODAL_LABEL}>Bardan Weight (kg) *</span>
              <input
                className={`${MODAL_INPUT} font-mono tabular-nums`}
                type="text"
                inputMode="decimal"
                placeholder="e.g. 24.000"
                value={kgStr}
                onChange={(e) => {
                  setKgStr(e.target.value)
                  setErrorText('')
                }}
                autoFocus
              />
            </label>

            <label className="flex flex-col gap-1">
              <span className={MODAL_LABEL}>Settlement Date</span>
              <DateInput className={MODAL_INPUT} value={date || bill.bill.date} onChange={setDate} />
            </label>

            {method === 'cash_back' && (
              <label className="flex flex-col gap-1 sm:col-span-2">
                <span className={MODAL_LABEL}>Cash Back Amount (₹) *</span>
                <input
                  className={`${MODAL_INPUT} font-mono tabular-nums`}
                  type="text"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={cashStr}
                  onChange={(e) => setCashStr(e.target.value)}
                />
              </label>
            )}

            <label className="flex flex-col gap-1 sm:col-span-2">
              <span className={MODAL_LABEL}>Note (optional)</span>
              <input
                className={MODAL_INPUT}
                type="text"
                placeholder="e.g. 24 plastic bags returned"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
          </div>

          {/* Live impact preview */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-xs text-slate-700">
            {method === 'deduct' && (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono font-semibold text-slate-900">
                    {(grams / 1000).toFixed(3)} kg
                  </span>{' '}
                  × <span className="font-mono">₹{milliToRateText(rateMilli)}/kg</span> ={' '}
                  <strong className="font-mono text-emerald-700">{formatPaiseInr(creditPaise)} deduction</strong>
                  {rateUpdated && (
                    <span className="mt-0.5 block text-[11px] text-amber-800">
                      Updated from saved ₹{milliToRateText(entry!.rateMilli)}/kg to current bill rate.
                    </span>
                  )}
                </div>
                {revisedNet !== null && (
                  <div className="text-right">
                    <span className="text-[11px] text-slate-500">Revised bill net</span>
                    <div className="font-mono font-bold text-slate-900">{formatPaiseInr(revisedNet)}</div>
                  </div>
                )}
              </div>
            )}
            {method === 'in_kind' && 'Settled in kind — no money effect on bill payable.'}
            {method === 'cash_back' && (
              <>
                Memo cash back: <strong className="font-mono">{formatPaiseInr(cashPaise)}</strong> — recorded for memo only, no effect on payable.
              </>
            )}
            {method === 'advance' && (
              <>
                Creates an advance payment of <strong className="font-mono text-emerald-700">{formatPaiseInr(creditPaise)}</strong> in the{' '}
                <strong className="uppercase">{bill.bill.pool}</strong> pool.
              </>
            )}
          </div>
          <ErrorText error={errorText} />
        </div>
      )}
    </PurchaseDialog>
  )
}

// ---------------------------------------------------------------------------
// Record Payment (single bill or multi-pin)
// ---------------------------------------------------------------------------

export type PaymentPinTarget = { billId: string; inNo: string; duePaise: number }

const bardanMethodLabels: Record<string, string> = {
  deduct: 'Bill deduction', in_kind: 'In kind', cash_back: 'Cash memo', advance: 'Supplier credit',
}

export function ManageBardanModal({ billId, onClose }: { billId: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const billQuery = useQuery(purchaseBillQueryOptions(billId))
  const billState = getPurchaseReadState(billQuery, billQuery.data?.bill.id === billId ? billQuery.data : null)
  const bill = billState.status === 'ready' ? billState.record : null
  const [editor, setEditor] = useState<PurchaseBardanView | 'new' | null>(null)
  const [voidEntry, setVoidEntry] = useState<PurchaseBardanView | null>(null)
  const [reason, setReason] = useState('')
  const voidMutation = useMutation({
    mutationFn: (entry: PurchaseBardanView) => voidPurchaseBardanEntry(billId, entry.id, reason, entry.revision ?? 0),
    onSuccess: async () => {
      if (bill) await invalidateAfterSupplierPurchaseWrite(queryClient, bill.bill.supplierId)
      setVoidEntry(null)
    },
  })

  // If the bill has no Bardan records yet and isn't cancelled, jump straight to the clean Add Bardan editor.
  if (bill && !bill.bill.cancelled && !editor && !voidEntry && bill.bardan.length === 0 && !(bill.voidedBardan?.length)) {
    return <AddBardanModal billId={billId} onClose={onClose} />
  }
  if (editor) {
    return (
      <AddBardanModal
        billId={billId}
        entry={editor === 'new' ? undefined : editor}
        onBack={() => setEditor(null)}
        onClose={onClose}
      />
    )
  }
  if (voidEntry) {
    return (
      <PurchaseDialog
        title="Void Bardan"
        tone="danger"
        onClose={() => setVoidEntry(null)}
        onSubmit={() => voidMutation.mutate(voidEntry)}
        canSubmit={reason.trim().length > 0}
        submitting={voidMutation.isPending}
        submitLabel="Void Bardan"
      >
        <p className="text-sm text-slate-600">Voiding reverses this settlement and any linked supplier credit. The entry stays in history.</p>
        <label className="flex flex-col gap-1">
          <span className={MODAL_LABEL}>Reason (required)</span>
          <input className={MODAL_INPUT} value={reason} onChange={(event) => setReason(event.target.value)} autoFocus />
        </label>
        {voidMutation.error && <ErrorText error={toUserMessage(voidMutation.error)} />}
      </PurchaseDialog>
    )
  }

  const totalCreditPaise = bill ? bill.bardan.reduce((sum, item) => sum + item.creditPaise, 0) : 0
  const totalBardanKg = bill ? bill.bardan.reduce((sum, item) => sum + item.bardanG, 0) / 1000 : 0

  return (
    <PurchaseDialog
      title="Manage Bardan"
      width="max-w-2xl"
      onClose={onClose}
      onSubmit={() => setEditor('new')}
      canSubmit={Boolean(bill && !bill.bill.cancelled)}
      submitting={false}
      submitLabel={bill?.bill.cancelled ? '' : 'Add Bardan'}
    >
      {!bill ? (
        <PurchaseReadNotice state={billState} subject="Bill" />
      ) : (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
            <div className="flex items-center gap-2">
              <Package size={14} className="text-slate-500" />
              <span className="font-mono font-bold text-slate-900">{bill.bill.inNo}</span>
              <span className="text-slate-500">· {formatFullDate(bill.bill.date)}</span>
            </div>
            <div className="flex items-center gap-3 text-slate-600">
              <span>
                Total <strong className="font-mono text-slate-900">{totalBardanKg.toFixed(3)} kg</strong>
              </span>
              <span>
                Credit <strong className="font-mono text-emerald-700">{formatPaiseInr(totalCreditPaise)}</strong>
              </span>
            </div>
          </div>

          <div className="max-h-[52vh] space-y-2 overflow-y-auto">
            {!bill.bardan.length && !bill.voidedBardan?.length && (
              <p className="text-sm text-muted-foreground">No Bardan settlements recorded.</p>
            )}
            {[...bill.bardan, ...(bill.voidedBardan ?? [])].map((entry) => {
              const lineItemName = bill.lines.find((line) => line.id === entry.rateLineId)?.itemName ?? 'Unassigned item'
              return (
                <article
                  key={entry.id}
                  className={`rounded-lg border p-3 text-xs transition ${
                    entry.cancelled ? 'border-slate-200 bg-slate-50/70 opacity-75' : 'border-slate-200 bg-white'
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-sm font-semibold text-slate-900">{lineItemName}</strong>
                        <span
                          className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                            entry.cancelled
                              ? 'bg-slate-200 text-slate-600'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {entry.cancelled ? 'Voided' : bardanMethodLabels[entry.method]}
                        </span>
                      </div>
                      <p className="mt-1 text-xs text-slate-600">
                        {formatFullDate(entry.date)} ·{' '}
                        {entry.bagCount ? `${entry.bagCount} bags` : 'Count unknown'} ·{' '}
                        <span className="font-mono font-semibold text-slate-800">{(entry.bardanG / 1000).toFixed(3)} kg</span>
                        {entry.rateMilli > 0 && ` @ ₹${milliToRateText(entry.rateMilli)}/kg`}
                        {(entry.creditPaise > 0 || entry.cashAmountPaise > 0) && (
                          <>
                            {' '}·{' '}
                            <strong className="font-mono text-emerald-700">
                              {formatPaiseInr(entry.creditPaise || entry.cashAmountPaise)}
                            </strong>
                          </>
                        )}
                      </p>
                      {entry.note && <p className="mt-1 break-words text-xs text-slate-600">{entry.note}</p>}
                      {entry.cancelled && entry.cancelReason && (
                        <p className="mt-1 break-words text-xs text-rose-700">Void reason: {entry.cancelReason}</p>
                      )}
                    </div>
                    {!entry.cancelled && !bill.bill.cancelled && (
                      <div className="flex shrink-0 items-center gap-1.5">
                        <button type="button" className={buttonClass('secondary')} onClick={() => setEditor(entry)}>
                          Edit
                        </button>
                        <button
                          type="button"
                          className={buttonClass('secondary')}
                          onClick={() => {
                            voidMutation.reset()
                            setReason('')
                            setVoidEntry(entry)
                          }}
                        >
                          Void
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              )
            })}
          </div>
        </div>
      )}
    </PurchaseDialog>
  )
}

export function RecordPaymentModal({
  supplierId,
  supplierName,
  pool,
  pins,
  onClose,
}: {
  supplierId: string
  supplierName?: string
  pool: 'kacha' | 'gst'
  pins: PaymentPinTarget[]
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [amountRupees, setAmountRupees] = useState<number>(() => pins.reduce((sum, pin) => sum + pin.duePaise, 0) / 100)
  const [mode, setMode] = useState<SupplierPaymentMode>('cash')
  const [reference, setReference] = useState('')
  const [errorText, setErrorText] = useState('')

  const supplierQuery = useQuery(supplierContextQueryOptions(supplierId))
  const supplierState = getPurchaseReadState(supplierQuery, supplierQuery.data?.bundle.supplier.id === supplierId ? supplierQuery.data : null)
  const context = supplierState.status === 'ready' ? supplierState.record : null
  const currentBills = context?.settlement.pools[pool].bills.filter((bill) => bill.status !== 'cancelled') ?? []
  const currentPins = pins.flatMap((pin) => {
    const bill = currentBills.find((candidate) => candidate.billId === pin.billId)
    return bill ? [{ ...pin, duePaise: bill.duePaise }] : []
  })
  const targetsState = getPurchaseReadState(supplierQuery, context && currentPins.length === pins.length ? currentPins : null)
  const totalDuePaise = currentPins.reduce((sum, pin) => sum + pin.duePaise, 0)
  const amountPaise = rupeesToPaise(amountRupees)
  const needsReference = supplierPaymentNeedsReference(mode)

  const draft: SupplierPaymentDraft = {
    supplierId, date: getLocalIsoDate(), pool, kind: 'payment', amountPaise, mode, reference, payeeName: '', privateNote: '',
  }
  const workflow = context && targetsState.status === 'ready' ? buildSupplierPaymentWorkflow(context, {
    ...draft, selectedBillIds: new Set(currentPins.map((pin) => pin.billId)), pinOrder: 'selection',
  }) : null
  const allocationPlan = workflow?.allocations ?? []
  const pinnedTotalPaise = allocationPlan.reduce((sum, a) => sum + a.amountPaise, 0)
  const advancePaise = Math.max(0, amountPaise - (workflow?.allocationPreview.appliedToDuesPaise ?? 0))
  const validation = validateManualPins(
    pool,
    amountPaise,
    allocationPlan.map((a) => ({ billId: a.billId, billPool: pool, billDuePaise: currentPins.find((p) => p.billId === a.billId)?.duePaise ?? 0, pinnedPaise: a.amountPaise })),
  )

  const saveMutation = useMutation({
    mutationFn: async () => {
      requirePurchaseRecord(supplierState, 'Supplier')
      requirePurchaseRecord(targetsState, 'Bill')
      if (amountPaise <= 0) throw new Error('Payment amount must be greater than zero.')
      if (!validation.valid) throw new Error(validation.error ?? 'Invalid allocation.')
      if (needsReference && !reference.trim()) throw new Error(`Reference is required for ${mode.toUpperCase()}.`)
      return createSupplierPayment(prepareSupplierPaymentInput(draft, workflow))
    },
    onSuccess: async (saved) => {
      await invalidateAfterSupplierPurchaseWrite(queryClient, saved.supplierId)
      onClose()
    },
    onError: (err) => setErrorText(toUserMessage(err)),
  })

  return (
    <PurchaseDialog
      title={`Record Payment${supplierName ? ` · ${supplierName}` : ''}`}
      onClose={onClose}
      onSubmit={() => saveMutation.mutate()}
      canSubmit={supplierState.status === 'ready' && targetsState.status === 'ready' && amountPaise > 0 && validation.valid && (!needsReference || reference.trim().length > 0)}
      submitting={saveMutation.isPending}
      submitLabel="Save Payment"
    >
      {supplierState.status !== 'ready' ? <PurchaseReadNotice state={supplierState} subject="Supplier" />
        : targetsState.status !== 'ready' ? <PurchaseReadNotice state={targetsState} subject="Bill" /> : <>
      <div className="rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-xs text-slate-600">
        {pins.length === 1 ? (
          <>
            Pinned to <span className="font-mono font-semibold text-slate-800">{pins[0].inNo || 'bill'}</span> · due{' '}
            <span className="font-mono">{formatPaiseInr(currentPins[0].duePaise)}</span>
          </>
        ) : (
          <>Pinned to {pins.length} bills · total due <span className="font-mono">{formatPaiseInr(totalDuePaise)}</span></>
        )}
      </div>
      <div className="grid grid-cols-2 gap-2.5">
        <label className="flex flex-col gap-1">
          <span className={MODAL_LABEL}>Amount (₹)</span>
          <PaymentAmountInput value={amountRupees} onChange={setAmountRupees} className={MODAL_INPUT} />
        </label>
        <label className="flex flex-col gap-1">
          <span className={MODAL_LABEL}>Mode</span>
          <select className={MODAL_INPUT} value={mode} onChange={(e) => setMode(e.target.value as SupplierPaymentMode)}>
                {SUPPLIER_PAYMENT_MODES.map((option) => <option key={option} value={option}>{option === 'cash' ? 'Cash' : option === 'cheque' ? 'Cheque' : option === 'other' ? 'Other' : option.toUpperCase()}</option>)}
          </select>
        </label>
      </div>
      {needsReference && (
        <label className="flex flex-col gap-1">
          <span className={MODAL_LABEL}>Reference / UTR (required)</span>
          <input className={MODAL_INPUT} type="text" value={reference} onChange={(e) => setReference(e.target.value)} />
        </label>
      )}
      <p className="rounded-md border border-emerald-100 bg-emerald-50/60 px-2.5 py-1.5 text-xs text-slate-700">
        Pinned <strong className="font-mono">{formatPaiseInr(pinnedTotalPaise)}</strong>
        {advancePaise > 0 && (
          <>
            {' '}· advance <strong className="font-mono">{formatPaiseInr(advancePaise)}</strong>
          </>
        )}
        {pins.length === 1 && pinnedTotalPaise > 0 ? (
          <>
            {' '}· after saving, this bill's due drops from{' '}
            <span className="font-mono">{formatPaiseInr(currentPins[0].duePaise)}</span> to{' '}
            <span className="font-mono font-semibold text-slate-800">{formatPaiseInr(Math.max(0, currentPins[0].duePaise - pinnedTotalPaise))}</span>
          </>
        ) : pinnedTotalPaise > 0 ? (
          <> · pinned dues drop by {formatPaiseInr(pinnedTotalPaise)} in total</>
        ) : null}
      </p>
      <ErrorText error={errorText} />
      </>}
    </PurchaseDialog>
  )
}

// ---------------------------------------------------------------------------
// Attach Payment (strictly pinned to one chitty only, full Purchase Payment UX)
// ---------------------------------------------------------------------------

const ATTACH_KIND_OPTIONS: Array<{ kind: Exclude<SupplierPaymentKind, 'refund_received'>; label: string }> = [
  { kind: 'payment', label: 'Payment' },
  { kind: 'paid_on_behalf', label: 'Paid for them (Labour/Freight)' },
  { kind: 'settle_off', label: 'Small settle-off difference' },
]

export function AttachPaymentModal({
  billId,
  inNo,
  supplierId,
  supplierName,
  pool,
  duePaise: initialDuePaise,
  onClose,
}: {
  billId: string
  inNo: string
  supplierId: string
  supplierName?: string
  pool: SupplierPool
  duePaise: number
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [date, setDate] = useState(() => getLocalIsoDate())
  const [kind, setKind] = useState<Exclude<SupplierPaymentKind, 'refund_received'>>('payment')
  const [mode, setMode] = useState<SupplierPaymentMode>('cash')
  const [amountRupees, setAmountRupees] = useState<number>(() => (initialDuePaise > 0 ? initialDuePaise / 100 : 0))
  const [reference, setReference] = useState('')
  const [payeeName, setPayeeName] = useState('')
  const [privateNote, setPrivateNote] = useState('')
  const [photos, setPhotos] = useState<File[]>([])
  const [errorText, setErrorText] = useState('')

  const supplierQuery = useQuery(supplierContextQueryOptions(supplierId))
  const supplierState = getPurchaseReadState(supplierQuery, supplierQuery.data?.bundle.supplier.id === supplierId ? supplierQuery.data : null)
  const context = supplierState.status === 'ready' ? supplierState.record : null
  const billRow = context?.settlement.pools[pool].bills.find((b) => b.billId === billId && b.status !== 'cancelled') ?? null
  const targetState = getPurchaseReadState(supplierQuery, context ? billRow : null)
  const billDetail = context?.bundle.bills.find((b) => b.id === billId) ?? null
  const billDuePaise = billRow?.duePaise ?? 0
  const billNetPaise = billRow?.netPaise ?? 0
  const billPaidPaise = billRow?.paidPaise ?? 0

  const amountPaise = rupeesToPaise(amountRupees)
  const needsReference = supplierPaymentNeedsReference(mode)
  const exceedsBillDue = Boolean(billRow && amountPaise > billDuePaise)
  const payeeMissing = kind === 'paid_on_behalf' && !payeeName.trim()

  const draft: SupplierPaymentDraft = {
    supplierId,
    date,
    pool,
    kind,
    amountPaise,
    mode,
    reference,
    payeeName,
    privateNote,
  }
  const workflow =
    context && billRow && billDuePaise > 0
      ? buildSupplierPaymentWorkflow(context, {
          pool,
          date,
          kind,
          amountPaise,
          selectedBillIds: new Set([billId]),
          pinOrder: 'selection',
        })
      : null

  const validation =
    billRow && amountPaise > 0 && !exceedsBillDue
      ? validateManualPins(pool, amountPaise, [
          {
            billId,
            billPool: pool,
            billDuePaise,
            pinnedPaise: amountPaise,
          },
        ])
      : { valid: false as const, error: undefined }

  const appliedToBillPaise = !exceedsBillDue && amountPaise > 0 ? Math.min(amountPaise, billDuePaise) : 0
  const remainingBillDuePaise = Math.max(0, billDuePaise - appliedToBillPaise)
  const chittyCoveragePercent =
    billNetPaise > 0 ? Math.min(100, Math.round(((billPaidPaise + appliedToBillPaise) / billNetPaise) * 100)) : 100
  const existingCredits = billRow?.creditsApplied ?? []
  const resolvedSupplierName = supplierName || context?.bundle.supplier.companyName || 'Supplier'

  const canSubmit = Boolean(
    supplierState.status === 'ready' &&
      targetState.status === 'ready' &&
      billDuePaise > 0 &&
      amountPaise > 0 &&
      !exceedsBillDue &&
      validation.valid &&
      !payeeMissing &&
      (!needsReference || reference.trim().length > 0),
  )

  const saveMutation = useMutation({
    mutationFn: async () => {
      const currentContext = requirePurchaseRecord(supplierState, 'Supplier')
      const currentBill = currentContext.settlement.pools[pool].bills.find((b) => b.billId === billId && b.status !== 'cancelled')
      if (!currentBill) throw new Error('Bill not found.')
      if (currentBill.duePaise <= 0) throw new Error('This chitty is already settled (NIL).')
      if (amountPaise <= 0) throw new Error('Payment amount must be greater than zero.')
      if (amountPaise > currentBill.duePaise) {
        throw new Error(`Attached payment cannot exceed this chitty's remaining due (${formatPaiseInr(currentBill.duePaise)}).`)
      }
      if (kind === 'paid_on_behalf' && !payeeName.trim()) {
        throw new Error('Payee name is required when paying on behalf.')
      }
      if (needsReference && !reference.trim()) {
        throw new Error(`Reference number is required for ${mode.toUpperCase()} payments.`)
      }
      const pinCheck = validateManualPins(pool, amountPaise, [
        {
          billId,
          billPool: pool,
          billDuePaise: currentBill.duePaise,
          pinnedPaise: amountPaise,
        },
      ])
      if (!pinCheck.valid) throw new Error(pinCheck.error ?? 'Invalid chitty allocation.')
      const payload = prepareSupplierPaymentInput(draft, workflow)
      return createSupplierPayment({
        ...payload,
        photos: photos.length > 0 ? photos : undefined,
      })
    },
    onSuccess: async (saved) => {
      await invalidateAfterSupplierPurchaseWrite(queryClient, saved.supplierId)
      onClose()
    },
    onError: (err) => setErrorText(toUserMessage(err)),
  })

  return (
    <PurchaseDialog
      title={`Attach Payment · ${inNo}${resolvedSupplierName ? ` · ${resolvedSupplierName}` : ''}`}
      width="max-w-4xl"
      onClose={onClose}
      onSubmit={() => saveMutation.mutate()}
      canSubmit={canSubmit}
      submitting={saveMutation.isPending}
      submitLabel="Save Attached Payment"
    >
      {supplierState.status !== 'ready' ? (
        <PurchaseReadNotice state={supplierState} subject="Supplier" />
      ) : targetState.status !== 'ready' || !billRow ? (
        <PurchaseReadNotice state={targetState} subject="Bill" />
      ) : (
        <div className="space-y-4">
          {/* Locked single-chitty header strip */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded bg-slate-900 px-2 py-0.5 text-[11px] font-semibold text-white">
                <CreditCard size={11} /> Locked to {inNo} only
              </span>
              <span className="font-semibold text-slate-900">{resolvedSupplierName}</span>
              {billDetail?.date && <span className="text-slate-500">· Bill date {formatFullDate(billDetail.date)}</span>}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="rounded bg-white px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-700 ring-1 ring-slate-200">
                {pool}
              </span>
              <span className="rounded bg-white px-2 py-0.5 text-[11px] font-bold uppercase tracking-wider text-slate-700 ring-1 ring-slate-200">
                {mode}
              </span>
            </div>
          </div>

          {billDuePaise <= 0 && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-900">
              This chitty is already settled (<strong>NIL</strong>). No remaining due is left to attach a payment to.
            </div>
          )}

          {/* Wide 2-column layout modeled on Purchase Payment */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            {/* LEFT: Entry Form */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-7">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700">Payment Entry</h4>
                <p className="mt-0.5 text-xs text-slate-500">
                  Every rupee entered here pins directly to chitty <strong className="font-mono text-slate-700">{inNo}</strong> without touching other bills.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1">
                  <span className={MODAL_LABEL}>Payment Date</span>
                  <DateInput className={MODAL_INPUT} value={date} onChange={setDate} />
                </label>

                <label className="flex flex-col gap-1">
                  <span className={MODAL_LABEL}>Payment Type</span>
                  <select
                    value={kind}
                    onChange={(e) => setKind(e.target.value as Exclude<SupplierPaymentKind, 'refund_received'>)}
                    className={MODAL_INPUT}
                  >
                    {ATTACH_KIND_OPTIONS.map((opt) => (
                      <option key={opt.kind} value={opt.kind}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </label>

                <div className="sm:col-span-2">
                  <span className={`${MODAL_LABEL} mb-1 block`}>Payment Mode</span>
                  <div className="grid grid-cols-3 gap-1 rounded-md border border-slate-300 bg-slate-50 p-1 sm:grid-cols-6">
                    {SUPPLIER_PAYMENT_MODES.map((m) => (
                      <button
                        key={m}
                        type="button"
                        onClick={() => setMode(m)}
                        className={`h-8 rounded px-1 text-xs font-semibold uppercase transition ${
                          mode === m
                            ? 'bg-white text-slate-950 shadow-xs ring-1 ring-slate-300'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {m}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="sm:col-span-2">
                  <span className={`${MODAL_LABEL} mb-1 block`}>Payment Amount (₹) *</span>
                  <PaymentAmountInput
                    value={amountRupees}
                    onChange={(val) => {
                      setAmountRupees(val)
                      setErrorText('')
                    }}
                    onInputChange={() => setErrorText('')}
                    className={`${MODAL_INPUT} font-mono text-base font-semibold tabular-nums`}
                  />
                  {billDuePaise > 0 && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-2">
                      <span className="text-[11px] text-slate-500">Quick fill:</span>
                      <button
                        type="button"
                        onClick={() => {
                          setAmountRupees(billDuePaise / 100)
                          setErrorText('')
                        }}
                        className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-200"
                      >
                        Full Chitty Due ({formatPaiseInr(billDuePaise)})
                      </button>
                      {billDuePaise >= 200 && (
                        <button
                          type="button"
                          onClick={() => {
                            setAmountRupees(Math.floor(billDuePaise / 2) / 100)
                            setErrorText('')
                          }}
                          className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-200"
                        >
                          50% ({formatPaiseInr(Math.floor(billDuePaise / 2))})
                        </button>
                      )}
                    </div>
                  )}
                  {exceedsBillDue && (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-xs text-rose-800">
                      <span>
                        Exceeds chitty due (<strong className="font-mono">{formatPaiseInr(billDuePaise)}</strong>). Excess cannot stay inside this chitty alone.
                      </span>
                      <button
                        type="button"
                        onClick={() => setAmountRupees(billDuePaise / 100)}
                        className="rounded border border-rose-300 bg-white px-2 py-0.5 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                      >
                        Set {formatPaiseInr(billDuePaise)}
                      </button>
                    </div>
                  )}
                </div>

                <label className="flex flex-col gap-1">
                  <span className={MODAL_LABEL}>{needsReference ? 'Reference / UTR / Cheque No *' : 'Reference (optional)'}</span>
                  <input
                    type="text"
                    className={MODAL_INPUT}
                    placeholder={needsReference ? 'Required for electronic transfer' : 'UTR, cheque no...'}
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                  />
                </label>

                {kind === 'paid_on_behalf' ? (
                  <label className="flex flex-col gap-1">
                    <span className={MODAL_LABEL}>Payee Name *</span>
                    <input
                      type="text"
                      className={MODAL_INPUT}
                      placeholder="Transporter / Labour name..."
                      value={payeeName}
                      onChange={(e) => setPayeeName(e.target.value)}
                    />
                  </label>
                ) : (
                  <label className="flex flex-col gap-1">
                    <span className={MODAL_LABEL}>Private Note (optional)</span>
                    <input
                      type="text"
                      className={MODAL_INPUT}
                      placeholder="Internal remark..."
                      value={privateNote}
                      onChange={(e) => setPrivateNote(e.target.value)}
                    />
                  </label>
                )}

                {kind === 'paid_on_behalf' && (
                  <label className="flex flex-col gap-1 sm:col-span-2">
                    <span className={MODAL_LABEL}>Private Note (optional)</span>
                    <input
                      type="text"
                      className={MODAL_INPUT}
                      placeholder="Internal remark..."
                      value={privateNote}
                      onChange={(e) => setPrivateNote(e.target.value)}
                    />
                  </label>
                )}

                {/* Photos */}
                <div className="sm:col-span-2">
                  <span className={`${MODAL_LABEL} mb-1 block`}>Payment Slip / Photo (optional)</span>
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-slate-300 bg-slate-50/70 px-3 py-2">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50">
                      <Upload size={13} />
                      <span>Add photo</span>
                      <input
                        type="file"
                        multiple
                        accept="image/*,application/pdf"
                        className="hidden"
                        onChange={(e) => {
                          const files = Array.from(e.target.files ?? [])
                          if (files.length > 0) setPhotos((prev) => [...prev, ...files])
                        }}
                      />
                    </label>
                    <span className="text-[11px] text-slate-500">UPI screenshot, NEFT slip, or receipt</span>
                  </div>
                  {photos.length > 0 && (
                    <ul className="mt-1.5 flex flex-wrap gap-1.5">
                      {photos.map((file, idx) => (
                        <li
                          key={`${file.name}-${file.size}-${idx}`}
                          className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 text-[11px] text-slate-700"
                        >
                          <ImageIcon size={11} />
                          <span className="max-w-[160px] truncate">{file.name}</span>
                          <button
                            type="button"
                            aria-label={`Remove ${file.name}`}
                            onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                            className="text-slate-400 hover:text-rose-600"
                          >
                            <X size={11} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            </div>

            {/* RIGHT: Chitty Settlement Impact */}
            <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-4 lg:col-span-5">
              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-700">Chitty Payment Impact</h4>
                <p className="mt-0.5 text-xs text-slate-500">
                  Live preview for chitty <strong className="font-mono text-slate-800">{inNo}</strong>
                </p>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <ChittyImpactMetric
                  icon={<ReceiptText className="h-3.5 w-3.5" />}
                  label="Chitty Due Before"
                  value={formatPaiseInr(billDuePaise)}
                />
                <ChittyImpactMetric
                  icon={<IndianRupee className="h-3.5 w-3.5" />}
                  label={kind === 'settle_off' ? 'Credit Now' : 'Paying Now'}
                  value={formatPaiseInr(amountPaise)}
                />
                <ChittyImpactMetric
                  icon={<ArrowDownRight className="h-3.5 w-3.5" />}
                  label={`Attached to ${inNo}`}
                  value={formatPaiseInr(appliedToBillPaise)}
                  tone="green"
                />
                <ChittyImpactMetric
                  icon={<Landmark className="h-3.5 w-3.5" />}
                  label="Chitty Due After"
                  value={formatPaiseInr(remainingBillDuePaise)}
                  tone={remainingBillDuePaise === 0 ? 'green' : 'slate'}
                />
              </div>

              {/* Settlement Progress */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-slate-700">Chitty Settled</span>
                  <span className="font-mono font-bold tabular-nums text-slate-900">{chittyCoveragePercent}%</span>
                </div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-white ring-1 ring-slate-200">
                  <div
                    className="h-full rounded-full bg-emerald-600 transition-all duration-300"
                    style={{ width: `${chittyCoveragePercent}%` }}
                  />
                </div>
                <p className="mt-2 text-xs text-slate-600">
                  {billDuePaise === 0 ? (
                    <span className="font-semibold text-emerald-700">Already settled (NIL).</span>
                  ) : remainingBillDuePaise === 0 && appliedToBillPaise > 0 ? (
                    <span className="font-semibold text-emerald-700">
                      Chitty {inNo} will become completely settled (NIL).
                    </span>
                  ) : (
                    <>
                      <strong className="font-mono text-rose-700">{formatPaiseInr(remainingBillDuePaise)}</strong> will stay due on {inNo}.
                    </>
                  )}
                </p>
              </div>

              {/* Bill figures & previously applied credits */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 text-xs">
                <div className="flex items-center justify-between py-0.5">
                  <span className="text-slate-500">Chitty Net</span>
                  <span className="font-mono font-semibold text-slate-800">{formatPaiseInr(billNetPaise)}</span>
                </div>
                <div className="flex items-center justify-between py-0.5">
                  <span className="text-slate-500">Already Paid / Credited</span>
                  <span className="font-mono text-slate-700">{formatPaiseInr(billPaidPaise)}</span>
                </div>
                <div className="flex items-center justify-between border-t border-slate-200 pt-1 mt-1">
                  <span className="text-slate-600 font-medium">Supplier {pool.toUpperCase()} Pool Due</span>
                  <span className="font-mono font-semibold text-slate-800">
                    {formatPaiseInr(context?.settlement.pools[pool].outstandingPaise ?? 0)}
                  </span>
                </div>

                {existingCredits.length > 0 && (
                  <div className="mt-2.5 border-t border-slate-200 pt-2">
                    <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                      Existing credits on {inNo}
                    </p>
                    <div className="max-h-24 space-y-1 overflow-y-auto">
                      {existingCredits.map((credit, idx) => (
                        <div key={`${credit.paymentId ?? 'open'}-${idx}`} className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="truncate text-slate-600">
                            {credit.date ? formatFullDate(credit.date) : 'Opening Advance'}
                            {credit.pinned && (
                              <span className="ml-1 rounded bg-slate-200 px-1 py-0.5 text-[11px] font-medium text-slate-700">Pinned</span>
                            )}
                          </span>
                          <span className="font-mono font-semibold text-emerald-700">{formatPaiseInr(credit.amountPaise)}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          <ErrorText error={errorText} />
        </div>
      )}
    </PurchaseDialog>
  )
}

function ChittyImpactMetric({
  icon,
  label,
  value,
  tone = 'slate',
}: {
  icon: ReactNode
  label: string
  value: string
  tone?: 'slate' | 'green'
}) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
      <div className="flex items-center justify-between gap-1.5 text-[11px] text-slate-500">
        <span>{label}</span>
        <span className="text-slate-400">{icon}</span>
      </div>
      <div className={`mt-1 font-mono text-sm font-bold tabular-nums ${tone === 'green' ? 'text-emerald-700' : 'text-slate-900'}`}>
        {value}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Settle to NIL
// ---------------------------------------------------------------------------

export function SettleToNilModal({
  supplierId,
  pool,
  billId,
  inNo,
  onClose,
}: {
  supplierId: string
  pool: 'kacha' | 'gst'
  billId: string
  inNo: string
  duePaise: number
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [errorText, setErrorText] = useState('')

  const supplierQuery = useQuery(supplierContextQueryOptions(supplierId))
  const supplierState = getPurchaseReadState(supplierQuery, supplierQuery.data?.bundle.supplier.id === supplierId ? supplierQuery.data : null)
  const context = supplierState.status === 'ready' ? supplierState.record : null
  const billState = getPurchaseReadState(supplierQuery, context?.settlement.pools[pool].bills.find((bill) => bill.billId === billId && bill.status !== 'cancelled'))
  const bill = billState.status === 'ready' ? billState.record : null
  const duePaise = bill?.duePaise ?? 0
  const needsConfirm = duePaise > 50_000

  const saveMutation = useMutation({
    mutationFn: async () => {
      const currentSupplier = requirePurchaseRecord(supplierState, 'Supplier')
      const currentBill = requirePurchaseRecord(billState, 'Bill')
      if (!reason.trim()) throw new Error('Reason is required.')
      if (currentBill.duePaise <= 0) throw new Error('This bill is already settled.')
      if (needsConfirm && !confirmed) throw new Error('Please confirm this write-off.')
      return createSupplierPayment({
        supplierId: currentSupplier.bundle.supplier.id,
        date: getLocalIsoDate(),
        pool,
        kind: 'settle_off',
        amountPaise: currentBill.duePaise,
        mode: 'other',
        reference: reason.trim(),
        allocations: [{ billId: currentBill.billId, amountPaise: currentBill.duePaise }],
      })
    },
    onSuccess: async (saved) => {
      await invalidateAfterSupplierPurchaseWrite(queryClient, saved.supplierId)
      onClose()
    },
    onError: (err) => setErrorText(toUserMessage(err)),
  })

  return (
    <PurchaseDialog
      title="Settle to NIL"
      onClose={onClose}
      onSubmit={() => saveMutation.mutate()}
      canSubmit={Boolean(bill) && reason.trim().length > 0 && duePaise > 0 && (!needsConfirm || confirmed)}
      submitting={saveMutation.isPending}
      submitLabel="Settle to NIL"
    >
      {supplierState.status !== 'ready' ? <PurchaseReadNotice state={supplierState} subject="Supplier" />
        : !bill ? <PurchaseReadNotice state={billState} subject="Bill" /> : <>
      <p className="text-xs text-slate-600">
        Remaining due on <span className="font-mono font-semibold text-slate-800">{inNo || 'bill'}</span>:{' '}
        <span className="font-mono text-base font-bold text-rose-600">{formatPaiseInr(duePaise)}</span>
      </p>
      <p className="text-xs text-slate-500">
        Creates a settle-off payment of exactly this amount in the {pool} pool, pinned to the bill. The bill becomes NIL and the settle-off stays visible on the chitty and ledger.
      </p>
      {needsConfirm && (
        <label className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-2.5 py-2 text-xs text-amber-800">
          <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
          <span>This due is larger than ₹500 — confirm you want to write it off.</span>
        </label>
      )}
      <label className="flex flex-col gap-1">
        <span className={MODAL_LABEL}>Reason (required)</span>
        <input className={MODAL_INPUT} type="text" placeholder="e.g. rounding off small leftover" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </label>
      <ErrorText error={errorText} />
      </>}
    </PurchaseDialog>
  )
}

// ---------------------------------------------------------------------------
// Cancel bill
// ---------------------------------------------------------------------------

export function CancelBillModal({ billId, inNo, onClose }: { billId: string; inNo: string; onClose: () => void }) {
  const queryClient = useQueryClient()
  const [reason, setReason] = useState('')
  const [errorText, setErrorText] = useState('')
  const [confirmUnpin, setConfirmUnpin] = useState(false)

  const billQuery = useQuery(purchaseBillQueryOptions(billId))
  const billState = getPurchaseReadState(billQuery, billQuery.data?.bill.id === billId ? billQuery.data : null)
  const bill = billState.status === 'ready' ? billState.record : null
  const netPaise = bill ? computeBillNet(bill.lines, bill.adjustments, bill.bardan, bill.bill.taxMode, bill.bill.gstRateBp).netPaise : 0
  const pinnedTotalPaise = bill ? bill.allocations.reduce((sum, a) => sum + a.amountPaise, 0) : 0
  const needsUnpinConfirm = pinnedTotalPaise > 0

  const cancelMutation = useMutation({
    mutationFn: async () => {
      const currentBill = requirePurchaseRecord(billState, 'Bill')
      if (!reason.trim()) throw new Error('Cancellation reason is required.')
      const hasPins = currentBill.allocations.length > 0
      if (hasPins && !confirmUnpin) throw new Error('Confirm releasing pinned payment allocations before voiding.')
      if (hasPins || currentBill.bill.revision !== undefined) {
        return cancelPurchaseBill(currentBill.bill.id, reason.trim(), {
          confirmAllocationAdjustment: hasPins ? confirmUnpin : undefined,
          expectedRevision: currentBill.bill.revision,
        })
      }
      return cancelPurchaseBill(currentBill.bill.id, reason.trim())
    },
    onSuccess: async (saved) => {
      await invalidateAfterSupplierPurchaseWrite(queryClient, saved.supplierId)
      onClose()
    },
    onError: (err) => setErrorText(toUserMessage(err)),
  })

  return (
    <PurchaseDialog
      title={`Void Bill ${inNo || ''}`}
      onClose={onClose}
      onSubmit={() => cancelMutation.mutate()}
      canSubmit={Boolean(bill) && reason.trim().length > 0 && (!needsUnpinConfirm || confirmUnpin)}
      submitting={cancelMutation.isPending}
      submitLabel="Void Bill"
      tone="danger"
    >
      {!bill ? <PurchaseReadNotice state={billState} subject="Bill" /> : <>
        <div className="rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-2 text-xs text-slate-600">
          <p>
            <span className="font-mono font-semibold text-slate-800">{bill.bill.inNo || inNo}</span> · {formatFullDate(bill.bill.date)} ·{' '}
            {netPaise >= 0
              ? `net ${formatPaiseInr(netPaise)}`
              : 'credit bill'}
          </p>
          <p className="mt-1 text-rose-700">
            Cancelling removes it from dues and the ledger money flow, and frees any payments pinned to it.
          </p>
        </div>
      {needsUnpinConfirm && (
        <label className="flex cursor-pointer items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-900">
          <input
            type="checkbox"
            checked={confirmUnpin}
            onChange={(e) => setConfirmUnpin(e.target.checked)}
            className="mt-0.5 h-4 w-4 rounded border-amber-400"
          />
          <span>
            Release <strong className="font-mono">{formatPaiseInr(pinnedTotalPaise)}</strong> in pinned payment allocations back to supplier advance / FIFO.
          </span>
        </label>
      )}
      <p className="text-xs text-slate-600">
        Soft cancellation: the bill stays struck-through in the ledger for the audit trail and loses all money effect.
      </p>
      <label className="flex flex-col gap-1">
        <span className={MODAL_LABEL}>Reason (required)</span>
        <input className={MODAL_INPUT} type="text" placeholder="e.g. duplicate entry" value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </label>
      <ErrorText error={errorText} />
      </>}
    </PurchaseDialog>
  )
}

// ---------------------------------------------------------------------------
// Payment details (view + cancel)
// ---------------------------------------------------------------------------

export function PaymentDetailsModal({ paymentId, onClose, startInVoidMode = false }: { paymentId: string; onClose: () => void; startInVoidMode?: boolean }) {
  const queryClient = useQueryClient()
  const [cancelReason, setCancelReason] = useState('')
  const [showCancel, setShowCancel] = useState(startInVoidMode)
  const [errorText, setErrorText] = useState('')

  const paymentsQuery = useQuery(supplierPaymentsQueryOptions())
  const paymentState = getPurchaseReadState(paymentsQuery, paymentsQuery.data?.find((p) => p.id === paymentId))
  const payment = paymentState.status === 'ready' ? paymentState.record : null

  const cancelMutation = useMutation({
    mutationFn: async () => {
      const currentPayment = requirePurchaseRecord(paymentState, 'Payment')
      if (!cancelReason.trim()) throw new Error('Cancellation reason is required.')
      return cancelSupplierPayment(currentPayment.id, cancelReason.trim())
    },
    onSuccess: async (saved) => {
      await invalidateAfterSupplierPurchaseWrite(queryClient, saved.supplierId)
      onClose()
    },
    onError: (err) => setErrorText(toUserMessage(err)),
  })

  return (
    <PurchaseDialog
      title={showCancel ? 'Void Payment' : 'Payment Details'}
      onClose={onClose}
      onSubmit={() => {}}
      canSubmit={false}
      submitting={false}
      submitLabel=""
      width="max-w-lg"
    >
      {!payment ? (
        <PurchaseReadNotice state={paymentState} subject="Payment" />
      ) : (
        <div className="space-y-2.5 text-xs">
          <div className="grid grid-cols-2 gap-x-4 gap-y-1.5">
            <Detail label="Date" value={payment.date ? formatFullDate(payment.date) : '—'} />
            <Detail label="Supplier" value={payment.supplierName} />
            <Detail label="Pool" value={payment.pool.toUpperCase()} />
            <Detail label="Kind" value={payment.kind.replace(/_/g, ' ')} />
            <Detail label="Mode" value={payment.mode.toUpperCase() || '—'} />
            <Detail label="Reference" value={payment.reference || '—'} />
            {payment.payeeName && <Detail label="Payee" value={payment.payeeName} />}
            <Detail label="Amount" value={formatPaiseInr(payment.amountPaise)} mono />
            <Detail label="Allocated" value={formatPaiseInr(payment.appliedPaise)} mono />
            <Detail label="Advance left" value={formatPaiseInr(payment.advancePaise)} mono />
          </div>

          <div>
            <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">Allocations</p>
            {payment.allocations.length === 0 ? (
              <p className="text-slate-400 italic">None pinned — applied by FIFO across bills.</p>
            ) : (
              <div className="space-y-0.5">
                {payment.allocations.map((alloc, index) => (
                  <p key={index} className="flex justify-between text-slate-600">
                    <span>
                      <span className="font-mono text-slate-800">{alloc.inNo || alloc.billId.slice(0, 8)}</span> · pinned
                    </span>
                    <span className="font-mono tabular-nums">{formatPaiseInr(alloc.amountPaise)}</span>
                  </p>
                ))}
              </div>
            )}
          </div>

          {payment.privateNote && <p className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-600">{payment.privateNote}</p>}

          {payment.cancelled ? (
            <p className="rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-slate-500">
              CANCELLED — {payment.cancelReason || 'no reason recorded'}
            </p>
          ) : showCancel ? (
            <div className="space-y-1.5 rounded-md border border-rose-200 bg-rose-50/60 p-2.5">
              <p className="text-[11px] leading-4 text-rose-800">
                Cancelling frees <strong className="font-mono">{formatPaiseInr(payment.appliedPaise)}</strong> of applied credit back into bills to be paid
                {payment.advancePaise > 0 && (
                  <> and removes <strong className="font-mono">{formatPaiseInr(payment.advancePaise)}</strong> of standing advance</>
                )}
                .
              </p>
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-slate-700">Cancellation reason (required)</span>
                <input className={MODAL_INPUT} type="text" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} autoFocus />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowCancel(false)} className="rounded border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700">
                  Keep Payment
                </button>
                <button
                  type="button"
                  disabled={!cancelReason.trim() || cancelMutation.isPending}
                  onClick={() => cancelMutation.mutate()}
                  className="rounded bg-rose-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
                >
                  {cancelMutation.isPending ? 'Cancelling…' : 'Confirm Void'}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex justify-end">
              <button type="button" onClick={() => setShowCancel(true)} className="rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100">
                Void Payment
              </button>
            </div>
          )}
          <ErrorText error={errorText} />
        </div>
      )}
    </PurchaseDialog>
  )
}

function Detail({ label, value, mono }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex gap-1.5">
      <span className="w-24 shrink-0 text-slate-400">{label}</span>
      <span className={`min-w-0 truncate text-slate-800 ${mono ? 'font-mono tabular-nums' : ''}`}>{value}</span>
    </div>
  )
}
