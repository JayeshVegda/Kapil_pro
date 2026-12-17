import { buildSalesPrintData, buildSalesPrintPreview, salesPrintLayoutProps } from '@/domain/sales-print-data'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { Download, Edit3, Printer, RefreshCw, Search, Share2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { BillPrintLayout, BILL_PRINT_PAGE_WIDTH_CM } from '@/components/billing/bill-print-layout'
import { pb } from '@/data/pocketbase'

import { formatFullDate } from '@/lib/date'
import {
  BILL_PREVIEW_CARD_CLASS,
  BILL_PRINT_DOCUMENT_TITLE,
  downloadBillLayoutAsJpg,
  printBillLayoutFromElement,
  shareBillLayoutImageWithWhatsAppFallback,
} from '@/lib/bill-print-export'
import { formatInrInteger } from '@/lib/inr-format'
import { openTransactionEditor } from '@/components/transactions/transaction-editor-events'
import { SALES_PRINT_QUERY_KEY } from '@/app/query-invalidation'
import { selectPrintBill } from '@/domain/print-bill-selection'
import { buttonClass } from '@/components/ui/form-control-classes'

export const Route = createFileRoute('/print-bill')({
  validateSearch: (search: Record<string, unknown>) => ({
    billId: typeof search.billId === 'string' ? search.billId : '',
    billRef: typeof search.billRef === 'string' ? search.billRef : '',
  }),
  component: PrintBillPage,
})

function PrintBillPage() {
  const routeSearch = Route.useSearch()
  const routeTarget = JSON.stringify([routeSearch.billId, routeSearch.billRef])
  const [searchEdit, setSearchEdit] = useState<{ route: string; value: string }>()
  const [selection, setSelection] = useState<{ route: string; id: string }>()
  const search = searchEdit?.route === routeTarget ? searchEdit.value : routeSearch.billId ? '' : routeSearch.billRef
  const [actionStatus, setActionStatus] = useState('')
  const previewRef = useRef<HTMLDivElement>(null)
  const previousRouteTarget = useRef(routeTarget)

  const printQuery = useQuery({
    queryKey: SALES_PRINT_QUERY_KEY,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
    queryFn: async () => {
      const [billsRaw, billItemsRaw, paymentsRaw, customersRaw, itemsRaw] = await Promise.all([
        pb.collection('bills').getFullList({ sort: '-date,-bill_no' }),
        pb.collection('bill_items').getFullList(),
        pb.collection('payments').getFullList({ sort: 'date' }),
        pb.collection('customers').getFullList({ sort: 'company_name,name' }),
        pb.collection('items').getFullList({ sort: 'name' }),
      ])

      return buildSalesPrintData({ bills: billsRaw, billItems: billItemsRaw, payments: paymentsRaw, customers: customersRaw, items: itemsRaw })
    },
  })
  const refetchPrint = printQuery.refetch
  useEffect(() => {
    if (previousRouteTarget.current === routeTarget) return
    previousRouteTarget.current = routeTarget
    void refetchPrint({ cancelRefetch: false })
  }, [refetchPrint, routeTarget])

  const bills = useMemo(() => printQuery.data?.bills ?? [], [printQuery.data])

  const filteredBills = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return bills
    return bills.filter((bill) => {
      const haystack = `${bill.billRef} ${bill.bookNo}/${bill.billNo} ${bill.date} ${bill.customerName} ${bill.lrNo}`.toLowerCase()
      return haystack.includes(q)
    })
  }, [bills, search])

  const selectedBill = selectPrintBill(bills, routeSearch, selection?.route === routeTarget ? selection.id : undefined)
  useEffect(() => {
    if (!routeSearch.billId && !routeSearch.billRef && selection?.route !== routeTarget && selectedBill) {
      setSelection({ route: routeTarget, id: selectedBill.id })
    }
  }, [routeSearch.billId, routeSearch.billRef, routeTarget, selectedBill, selection?.route])

  const preview = useMemo(() => {
    if (!selectedBill || !printQuery.data) return null
    return buildSalesPrintPreview(printQuery.data, selectedBill)
  }, [printQuery.data, selectedBill])
  const exportBlocked = printQuery.fetchStatus !== 'idle' || printQuery.isError
  const billMissing = !exportBlocked && !selectedBill && Boolean(routeSearch.billId || routeSearch.billRef || selection?.route === routeTarget)

  function printPreview() {
    if (exportBlocked || !previewRef.current) return
    printBillLayoutFromElement(previewRef.current, BILL_PRINT_DOCUMENT_TITLE, setActionStatus)
  }

  async function exportAsJpg() {
    if (exportBlocked || !previewRef.current || !preview) return
    try {
      await downloadBillLayoutAsJpg(
        previewRef.current,
        `bill-${preview.selectedBill.bookNo}-${preview.selectedBill.billNo}.jpg`,
      )
      setActionStatus('')
    } catch {
      setActionStatus('Unable to save JPG in this browser session. Please refresh once and retry.')
    }
  }

  async function shareOnWhatsApp() {
    if (exportBlocked || !preview || !previewRef.current) return
    const message = [
      `Bill ${preview.selectedBill.bookNo}/${preview.selectedBill.billNo}`,
      `Date: ${formatFullDate(preview.selectedBill.date)}`,
      `Party: ${preview.selectedBill.customerName}`,
      ...(preview.currentBillTotal !== 0 ? [`Current Bill: ${formatInrInteger(preview.currentBillTotal)}`] : []),
      ...(preview.previousBalance !== 0
        ? [`Previous Balance: ${formatInrInteger(preview.previousBalance)} (${preview.previousBillDate === 'Opening' ? 'Opening' : formatFullDate(preview.previousBillDate)})`]
        : []),
      ...preview.periodCreditEntries.map((entry) => `Credited on ${formatFullDate(entry.date)}: ${formatInrInteger(entry.amount)}`),
      `Amount Due: ${formatInrInteger(preview.finalTotal)}`,
    ].join('\n')

    await shareBillLayoutImageWithWhatsAppFallback({
      element: previewRef.current,
      imageFilename: `bill-${preview.selectedBill.bookNo}-${preview.selectedBill.billNo}.jpg`,
      message,
      setStatus: setActionStatus,
    })
  }

  return (
    <div className="w-full px-3 pb-10 pt-3 sm:px-4 lg:px-6">
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-12">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm xl:col-span-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Bill List <span className="ml-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-500">{filteredBills.length}</span>
            </h3>
            <div className="flex min-w-0 items-center gap-2">
            <label className="relative w-[280px] max-w-full">
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                className="h-9 w-full rounded-md border border-slate-300 bg-white pl-8 pr-2.5 text-xs text-slate-800 shadow-sm outline-none transition focus:border-slate-500 focus:ring-1 focus:ring-slate-400/30"
                value={search}
                aria-label="Filter bills"
                onChange={(event) => setSearchEdit({ route: routeTarget, value: event.target.value })}
                placeholder="Filter bills..."
              />
            </label>
            <button type="button" className={buttonClass('secondary')} title="Refresh bill data" aria-label="Refresh bill data"
              onClick={() => void refetchPrint({ cancelRefetch: false })} disabled={printQuery.isFetching}>
              <RefreshCw size={14} aria-hidden className={printQuery.isFetching ? 'animate-spin' : undefined} />
            </button>
            </div>
          </div>
          {printQuery.isFetching && <p role="status" className="mb-2 text-xs text-slate-500">{printQuery.isLoading ? 'Loading bills…' : 'Refreshing bills and receipts…'}</p>}
          {printQuery.isPaused && <p role="status" className="mb-2 text-xs text-slate-500">Waiting for a connection to refresh bills.</p>}
          {printQuery.isError && <p role="alert" className="mb-2 text-xs text-rose-700">{printQuery.data ? 'Refresh failed. Showing the last loaded data; refresh before printing or sharing.' : 'Unable to load bill data. Use Refresh to retry.'}</p>}
          {printQuery.data && (
            <div className="max-h-[72vh] overflow-auto rounded-md border border-slate-100 no-scrollbar">
              <table className="w-full min-w-[420px]">
                <thead>
                  <tr className="sticky top-0 bg-slate-50">
                    <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">Bill</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">Date</th>
                    <th className="px-3 py-2 text-left text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">Party</th>
                    <th className="px-3 py-2 text-right text-xs font-semibold uppercase tracking-[0.08em] text-slate-500">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBills.length === 0 && (
                    <tr>
                      <td className="px-3 py-6 text-center text-sm text-slate-500" colSpan={4}>
                        No bills found for current search.
                      </td>
                    </tr>
                  )}
                  {filteredBills.map((bill, index) => {
                    const active = selectedBill?.id === bill.id
                    return (
                      <tr
                        key={bill.id}
                        className={`cursor-pointer border-t border-slate-100 ${active ? 'border-l-4 border-l-blue-600 bg-blue-50' : index % 2 === 0 ? 'bg-white' : 'bg-slate-50/40'}`}
                        onClick={() => { setSelection({ route: routeTarget, id: bill.id }); setActionStatus('') }}
                      >
                        <td className="px-3 py-2 text-sm font-medium tabular-nums text-slate-800">{bill.bookNo}/{bill.billNo}</td>
                        <td className="px-3 py-2 text-sm text-slate-600">{formatFullDate(bill.date)}</td>
                        <td className="max-w-[220px] px-3 py-2">
                          <span className="block truncate text-sm text-slate-800">{bill.customerName}</span>
                          <span className="block truncate text-xs text-slate-500" title={bill.itemSummary}>{bill.itemSummary}</span>
                        </td>
                        <td className="px-3 py-2 text-right font-mono text-sm tabular-nums text-slate-800">{formatInrInteger(bill.total)}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm xl:col-span-7">
          {!preview && (
            <div className="grid min-h-[72vh] place-items-center rounded-lg border border-dashed border-slate-300 bg-slate-50 text-center">
              <div>
                <p className="text-sm font-semibold text-slate-700">{billMissing ? 'That bill is no longer in the list. Select another bill.' : 'Select a bill from the list to preview'}</p>
                <p className="mt-1 text-xs text-slate-500">Then you can print, export JPG, or share on WhatsApp.</p>
              </div>
            </div>
          )}

          {preview && (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Preview Bill {preview.selectedBill.bookNo}/{preview.selectedBill.billNo}
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <button type="button" className={buttonClass('secondary')} onClick={printPreview} disabled={exportBlocked}>
                    <Printer size={14} />
                    Print
                  </button>
                  <button
                    type="button"
                    onClick={() => openTransactionEditor('bill', preview.selectedBill.id)}
                    className="inline-flex items-center gap-1 rounded-md border border-blue-300 bg-blue-50 px-3 py-1.5 text-sm font-medium text-blue-700 hover:bg-blue-100"
                  >
                    <Edit3 size={14} />
                    Edit
                  </button>
                  <button type="button" className={buttonClass('secondary')} onClick={() => void exportAsJpg()} disabled={exportBlocked}>
                    <Download size={14} />
                    JPG
                  </button>
                  <button type="button" className={buttonClass('secondary')} onClick={shareOnWhatsApp} disabled={exportBlocked}>
                    <Share2 size={14} />
                    WhatsApp
                  </button>
                </div>
              </div>
              {actionStatus && <p className="mb-2 text-xs text-slate-500">{actionStatus}</p>}
              <div className="max-h-[70vh] overflow-auto rounded-lg border border-slate-100 p-1">
                <div className="flex justify-center px-1 py-2">
                  <div
                    ref={previewRef}
                    className={BILL_PREVIEW_CARD_CLASS}
                    style={{ width: `${BILL_PRINT_PAGE_WIDTH_CM}cm`, maxWidth: '100%' }}
                  >
                    <BillPrintLayout {...salesPrintLayoutProps(preview)} />
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  )
}
