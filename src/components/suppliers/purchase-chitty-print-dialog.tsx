import { useEffect, useRef, useState } from 'react'
import { Printer } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { buttonClass } from '@/components/ui/form-control-classes'
import { BillChitty, type BillChittyData } from './bill-chitty'
import { purchasePrintCorners, purchasePrintSlots, type PurchasePrintCorner, type PurchasePrintMode } from '@/domain/purchase-print-layout'
import { fitsPurchasePrintSheet, printPurchaseSheet, PURCHASE_SHEET_STYLES, sizePurchaseCutGuide } from '@/lib/purchase-print-sheet'

export function PurchaseChittyPrintDialog({ data, onClose }: { data: BillChittyData; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null)
  const [mode, setMode] = useState<PurchasePrintMode>('single')
  const [corner, setCorner] = useState<PurchasePrintCorner>('top-left')
  const [allowLowerHalf, setAllowLowerHalf] = useState(false)
  const [zoomed, setZoomed] = useState(false)
  const [fits, setFits] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [error, setError] = useState('')
  const topRow = corner.startsWith('top')
  const slots = purchasePrintSlots(mode, corner, allowLowerHalf)
  const cannotPrint = printing || !fits || !data.supplierName.trim()

  useEffect(() => {
    const node = sheet.current
    if (!node) return
    const measure = () => {
      setFits(fitsPurchasePrintSheet(node))
      sizePurchaseCutGuide(node)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    node.querySelectorAll('.purchase-print-slot, .purchase-compact-chitty').forEach((part) => observer.observe(part))
    return () => observer.disconnect()
  }, [mode, corner, allowLowerHalf, data])

  async function print() {
    if (!sheet.current || cannotPrint) return
    if (!fitsPurchasePrintSheet(sheet.current)) { setFits(false); return }
    setError('')
    setPrinting(true)
    try { await printPurchaseSheet(sheet.current, `Purchase chitty ${data.inNo}`) }
    catch (err) { setError(err instanceof Error ? err.message : 'Could not print the chitty.') }
    finally { setPrinting(false) }
  }

  return <Dialog open onOpenChange={(open) => { if (!open && !printing) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-auto p-0 sm:max-w-2xl" showCloseButton={!printing}>
      <style>{PURCHASE_SHEET_STYLES}</style>
      <header className="border-b px-4 py-3 sm:px-5">
        <DialogTitle>Print purchase chitty · {data.inNo}</DialogTitle>
        <DialogDescription>A4 portrait · 84 mm compact slip</DialogDescription>
      </header>
      <div className="grid min-w-0 gap-2 bg-slate-50 p-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <aside className="space-y-3 self-start rounded-lg border bg-white p-2.5 text-xs">
          <fieldset className="space-y-1" disabled={printing}>
            <legend className="mb-1 font-semibold">Copies</legend>
            <label className="flex gap-2"><input type="radio" name="purchase-print-mode" checked={mode === 'single'} onChange={() => { setMode('single'); setError('') }} /> Single compact copy</label>
            <label className="flex gap-2"><input type="radio" name="purchase-print-mode" checked={mode === 'pair'} onChange={() => { setMode('pair'); setError('') }} /> Original + Duplicate</label>
          </fieldset>
          <fieldset disabled={printing}>
            <legend className="mb-1 font-semibold">Paper position</legend>
            <div className="grid grid-cols-2 gap-1 rounded border border-slate-300 p-1.5">
              {mode === 'single' ? purchasePrintCorners.map(({ key, label }) => (
                <label key={key} className="flex cursor-pointer items-center gap-1 rounded border p-1.5 has-[:checked]:border-blue-300 has-[:checked]:bg-blue-50">
                  <input type="radio" name="purchase-print-position" checked={corner === key} onChange={() => { setCorner(key); setError('') }} /> {label}
                </label>
              )) : (['top', 'bottom'] as const).map((row) => (
                <label key={row} className="col-span-2 flex cursor-pointer items-center justify-center gap-2 rounded border p-1.5 capitalize has-[:checked]:border-blue-300 has-[:checked]:bg-blue-50">
                  <input type="radio" name="purchase-print-position" checked={row === 'top' ? topRow : !topRow} onChange={() => { setCorner(row === 'top' ? 'top-left' : 'bottom-left'); setError('') }} /> {row} row
                </label>
              ))}
            </div>
          </fieldset>
          {topRow && (!fits || allowLowerHalf) && <label className="flex items-start gap-2 text-slate-600">
            <input type="checkbox" checked={allowLowerHalf} disabled={printing} onChange={(event) => { setAllowLowerHalf(event.target.checked); setError('') }} />
            <span>Use blank space below this slip.</span>
          </label>}
          <p className="text-slate-500">Print at 100% scale, without browser headers and footers.</p>
        </aside>
        <div className="min-w-0">
          <div className="mb-1 flex items-center justify-between gap-2 text-xs text-slate-500">
            <span>Sheet preview</span>
            <button type="button" aria-pressed={zoomed} className="rounded border bg-white px-2 py-1 font-medium text-slate-700" onClick={() => setZoomed(!zoomed)}>{zoomed ? 'Fit sheet' : 'Zoom in'}</button>
          </div>
          <div className="max-h-[56dvh] overflow-auto rounded-lg border bg-slate-200 p-2">
          <div className={`mx-auto w-fit shadow-sm ${zoomed ? '[zoom:.6] sm:[zoom:.85]' : '[zoom:.32] sm:[zoom:.41]'}`}>
            <div ref={sheet} aria-label="A4 sheet preview" className="purchase-a4-sheet">
              {mode === 'pair' && <div className="purchase-print-guide" aria-hidden style={{ top: `${slots[0].top}mm` }} />}
              {slots.map((slot) => <div key={slot.column} className="purchase-print-slot" style={{ left: `${slot.left}mm`, top: `${slot.top}mm`, width: `${slot.width}mm`, height: `${slot.height}mm` }}>
                {slot.copy && <p className="purchase-print-copy">{slot.copy}</p>}
                <BillChitty data={data} density="compact-print" />
              </div>)}
            </div>
          </div>
          </div>
        </div>
      </div>
      <footer className="sticky bottom-0 flex flex-wrap items-center justify-between gap-2 border-t bg-white px-4 py-3">
        <div className="text-xs text-rose-700" role="status">
          {error || (!data.supplierName.trim() ? 'Select a supplier before printing.' : !fits
            ? topRow && allowLowerHalf ? 'This chitty is too large to print safely in a compact slot.'
              : 'This chitty does not fit here. Try the top row with extra space. Nothing will be cut off.'
            : '')}
        </div>
        <div className="ml-auto flex gap-2">
          <button type="button" className={buttonClass('secondary')} disabled={printing} onClick={onClose}>Close</button>
          <button type="button" className={buttonClass('primary')} disabled={cannotPrint} onClick={() => void print()}><Printer size={14} /> {printing ? 'Preparing…' : mode === 'pair' ? 'Print original + duplicate' : 'Print compact copy'}</button>
        </div>
      </footer>
    </DialogContent>
  </Dialog>
}
