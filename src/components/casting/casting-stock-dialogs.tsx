import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { buttonClass, inputClass } from '@/components/ui/form-control-classes'
import { castingStockKey, saveCastingLot } from '@/data/casting-stock'
import type { CastingMaterialRecord } from '@/domain/casting-types'
import { sourceRate, type CastingStock, type CastingStockKind, type CastingStockLot, type CastingStockSource } from '@/domain/casting-stock'
import { toUserMessage } from '@/app/errors'
import { formatFullDate } from '@/lib/date'

const kg = (grams: number) => (grams / 1000).toFixed(3)
const rs = (rate: number) => rate.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 3 })
function readScaled(text: string) {
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) return NaN
  const [whole, fraction = ''] = text.split('.')
  return Number(whole) * 1000 + Number(fraction.padEnd(3, '0'))
}

const available = (lot: CastingStockLot) => lot.grams - lot.usedGrams
const lotName = (lot: CastingStockLot) => `${lot.material} · ${lot.label}`
type Picks = Record<string, string>
function getPicks(picks: Picks, lots: CastingStockLot[], previous: CastingStockSource[] = []) {
  return Object.entries(picks).flatMap(([lotId, value]) => {
    if (!value || Number(value) === 0) return []
    const lot = lots.find((row) => row.id === lotId)
    const saved = previous.find((row) => row.lotId === lotId)
    if (!lot) return saved ? [{ ...saved, grams: readScaled(value) }] : []
    return [{ lotId, grams: readScaled(value), label: saved?.label ?? lot.label, rateMilli: saved?.rateMilli ?? lot.rateMilli }]
  })
}

export function CastingSourceDialog({ stock, material, materialId, grams, date, current, keepRate, onSelect, onClose }: {
  stock: CastingStock | undefined
  material: string
  materialId: string | undefined
  grams: number
  date: string
  current: CastingStockSource[]
  keepRate: boolean
  onSelect: (sources: CastingStockSource[], rate?: number) => void
  onClose: () => void
}) {
  const [search, setSearch] = useState('')
  const [picks, setPicks] = useState<Picks>(() => Object.fromEntries(current.map((row) => [row.lotId, kg(current.filter((source) => source.lotId === row.lotId).reduce((sum, source) => sum + source.grams, 0))])))
  const [applyRate, setApplyRate] = useState(!keepRate)
  const lots = (stock?.lots ?? []).filter((lot) => !lot.voided && lot.date <= date && lot.materialItem === materialId).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
  const visible = lots.filter((lot) => lotName(lot).toLowerCase().includes(search.trim().toLowerCase()))
  const selected = getPicks(picks, lots, current)
  const pickedGrams = selected.reduce((sum, row) => sum + row.grams, 0)
  const valid = pickedGrams <= grams && selected.every((row) => row.grams > 0 && lots.some((lot) => lot.id === row.lotId && available(lot) >= row.grams))
  const suggestedMaterial = visible.length > 0 && visible.every((lot) => lot.material.trim().toLowerCase() === visible[0].material.trim().toLowerCase())
  const receipts = [...(stock?.receipts ?? [])].filter((row) => row.materialItem === materialId && row.date <= date &&
    (row.material + ' ' + row.label).toLowerCase().includes(search.trim().toLowerCase())).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10)

  function fillOldestFirst() {
    let remaining = grams
    const next: Picks = {}
    for (const lot of visible) {
      const amount = Math.min(Math.max(0, available(lot)), remaining)
      if (amount > 0) next[lot.id] = kg(amount)
      remaining -= amount
    }
    setPicks(next)
  }

  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
      <DialogTitle>{material} sources</DialogTitle>
      <DialogDescription>Allocate up to {kg(grams)} kg. Stock moves when you save the Casting session.</DialogDescription>
      <div className="flex flex-wrap gap-2">
        <input className={`${inputClass} min-w-0 flex-1`} aria-label="Find stock lots" placeholder="Filter by material, supplier or bill" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className={buttonClass('secondary')} disabled={!suggestedMaterial} onClick={fillOldestFirst}>Use oldest shown</button>
      </div>
      {visible.length === 0 && <p className="text-sm text-muted-foreground">No tracked lots match. Use a purchase rate or leave the material unallocated.</p>}
      <div className="divide-y divide-border">
        {visible.map((lot) => <div key={lot.id} className="flex items-center justify-between gap-3 py-2 text-sm">
          <div className="min-w-0"><strong className="block break-words">{lotName(lot)}</strong><span className="text-xs text-muted-foreground">{formatFullDate(lot.date)} · {kg(available(lot))} kg available · {rs(lot.rateMilli / 1000)}/kg{lot.changedReceipt && ' · Purchase changed'}</span></div>
          <input aria-label={`Use kg from ${lot.label}`} className={`${inputClass} w-24 shrink-0`} inputMode="decimal" placeholder="0.000" value={picks[lot.id] ?? ''} onChange={(e) => setPicks({ ...picks, [lot.id]: e.target.value })} />
        </div>)}
      </div>
      {receipts.length > 0 && <details className="rounded-md border border-border p-2 text-sm">
        <summary>Purchase chitty rates · reference only</summary>
        {receipts.map((row) => <div key={row.id} className="mt-2 flex items-center justify-between gap-2">
          <span>{row.material} · {row.label} <span className="text-xs text-muted-foreground">{formatFullDate(row.date)}</span></span>
          <button type="button" className={buttonClass('secondary')} onClick={() => onSelect(current, row.rateMilli / 1000)}>Use rate {rs(row.rateMilli / 1000)}</button>
        </div>)}
      </details>}
      {selected.length > 0 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={applyRate} onChange={(e) => setApplyRate(e.target.checked)} /> Use the source rate on the chitty {valid ? `(${rs(sourceRate(selected))}/kg)` : ''}</label>}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm text-muted-foreground">{valid ? `${kg(grams - pickedGrams)} kg unallocated` : 'Check the quantities and available stock.'}</p>
        <div className="flex gap-2">
          <button className={buttonClass('secondary')} type="button" onClick={() => onSelect([])}>Leave unallocated</button>
          <button className={buttonClass()} type="button" disabled={!valid} onClick={() => onSelect(selected, applyRate && selected.length && selected.every((source) => source.rateMilli > 0) ? sourceRate(selected) : undefined)}>Apply sources</button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
}

export function CastingStockManager({ stock, materials, date, onClose }: { stock?: CastingStock; materials: CastingMaterialRecord[]; date: string; onClose: () => void }) {
  const client = useQueryClient()
  const [editing, setEditing] = useState<CastingStockLot>()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState<CastingStockKind>('opening')
  const [label, setLabel] = useState('')
  const [material, setMaterial] = useState('')
  const [receiptDate, setReceiptDate] = useState(date)
  const [quantity, setQuantity] = useState('')
  const [rate, setRate] = useState('')
  const [reason, setReason] = useState('')
  const [picks, setPicks] = useState<Picks>({})
  const [showVoided, setShowVoided] = useState(false)
  const lots = stock?.lots ?? []
  const filtered = lots.filter((lot) => lot.voided === showVoided && lotName(lot).toLowerCase().includes(search.toLowerCase()))
  const receipts = (stock?.receipts ?? []).filter((row) => !row.registered && row.materialItem && (row.material + ' ' + row.label).toLowerCase().includes(search.toLowerCase()))
  const transfers = getPicks(picks, lots)
  const selectedReceipt = receipts.find((row) => row.id === label && kind === 'purchase' && !editing)
  const lockedMixed = Boolean(editing && kind === 'mixed')
  const qty = readScaled(quantity)
  const cost = readScaled(rate)
  const valid = Boolean(reason.trim() && receiptDate && (
    selectedReceipt || (material.trim() && label.trim() && (kind === 'mixed' && !editing || Number.isSafeInteger(cost) && cost >= 0) &&
      (lockedMixed || (kind === 'mixed' ? transfers.length > 0 && transfers.every((pick) => pick.grams > 0) : Number.isSafeInteger(qty) && qty >= 0)))
  ))
  const mutation = useMutation({
    mutationFn: ({ changes, id }: { changes: Parameters<typeof saveCastingLot>[0]; id?: string }) => saveCastingLot(changes, id),
    onSuccess: async () => { await client.invalidateQueries({ queryKey: castingStockKey }); reset() },
  })
  function reset(lot?: CastingStockLot) {
    setEditing(lot); setKind(lot?.kind ?? 'opening'); setLabel(lot?.label ?? ''); setMaterial(lot?.materialItem ?? '')
    setReceiptDate(lot?.date ?? date); setQuantity(lot ? kg(lot.grams) : ''); setRate(lot ? kg(lot.rateMilli) : '')
    setReason(''); setPicks({}); mutation.reset()
  }
  function save() {
    if (!valid) return
    const why = reason.trim()
    if (selectedReceipt) {
      const row = selectedReceipt
      mutation.mutate({ changes: { kind, purchase_line: row.id, label: row.label, material: row.material, material_item: row.materialItem, received_on: row.date, grams: row.grams, rate_milli: row.rateMilli, reason: why } })
    } else {
      mutation.mutate({ id: editing?.id, changes: {
        ...(editing ? {} : { kind }), label, material_item: material, material: materials.find((item) => item.id === material)?.name ?? editing?.material ?? '', received_on: receiptDate, rate_milli: Number.isFinite(cost) ? cost : 0,
        ...(kind === 'mixed' ? editing ? {} : { mixed_from: transfers } : { grams: qty }), reason: why,
      } })
    }
  }

  return <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-3xl">
      <DialogTitle>Casting stock</DialogTitle>
      <DialogDescription>Register only purchase receipts that are outside your opening count. Past chitties remain history.</DialogDescription>
      <div className="flex gap-2">
        <input aria-label="Search casting stock" placeholder="Material, supplier or bill" className={`${inputClass} min-w-0 flex-1`} value={search} onChange={(e) => setSearch(e.target.value)} />
        <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={showVoided} onChange={(e) => setShowVoided(e.target.checked)} /> Voided</label>
      </div>
      <div className="max-h-48 divide-y divide-border overflow-y-auto">
        {!filtered.length && <p className="py-2 text-sm text-muted-foreground">No stock lots to show.</p>}
        {filtered.map((lot) => <div key={lot.id} className="flex items-center justify-between gap-2 py-2 text-sm">
          <div><strong>{lotName(lot)}</strong><p className="text-xs text-muted-foreground">{kg(available(lot))} kg on hand · {rs(lot.rateMilli / 1000)}/kg{lot.changedReceipt && ' · Purchase changed, reconcile this lot'}</p></div>
          <button type="button" className={buttonClass('secondary')} onClick={() => reset(lot)}>{lot.voided ? 'Review' : 'Edit'}</button>
        </div>)}
      </div>
      <div className="space-y-3 rounded-md border border-border p-3">
        <div className="flex items-center justify-between"><h3 className="text-sm font-semibold">{editing ? 'Edit lot' : 'Add stock lot'}</h3>{editing && <button className={buttonClass('secondary')} type="button" onClick={() => reset()}>New lot</button>}</div>
        {!editing && <select aria-label="Stock source type" className={inputClass} value={kind} onChange={(e) => { setKind(e.target.value as CastingStockKind); setLabel(''); setMaterial(''); setPicks({}); setRate(''); setQuantity('') }}>
          <option value="opening">Opening count</option><option value="purchase">Register purchase chitty</option><option value="correction">Extra stock correction</option><option value="carryover">Carryover</option><option value="mixed">Combine lots into a mixed pile</option>
        </select>}
        {kind === 'purchase' && !editing ? <select aria-label="Purchase chitty line" className={inputClass} value={label} onChange={(e) => setLabel(e.target.value)}>
          <option value="">Choose a purchase chitty line</option>
          {receipts.map((row) => <option value={row.id} key={row.id}>{row.material} · {row.label} · {kg(row.grams)} kg</option>)}
        </select> : <div className="grid gap-2 sm:grid-cols-2">
          <label className="text-xs">Material<select className={inputClass} value={material} onChange={(e) => setMaterial(e.target.value)}>
            <option value="">Select a shared material</option>
            {materials.filter((item) => item.isActive || item.id === material).map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select></label>
          <label className="text-xs">Lot name<input className={inputClass} value={label} onChange={(e) => setLabel(e.target.value)} /></label>
          <label className="text-xs">Available from<input className={inputClass} type="date" value={receiptDate} onChange={(e) => setReceiptDate(e.target.value)} /></label>
          {kind !== 'mixed' && <label className="text-xs">{editing ? 'Total lot kg, including used weight' : 'Quantity kg'}<input className={inputClass} inputMode="decimal" value={quantity} onChange={(e) => setQuantity(e.target.value)} /></label>}
          {(kind !== 'mixed' || editing) && <label className="text-xs">Rate per kg<input className={inputClass} inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} /></label>}
        </div>}
        {kind === 'mixed' && !editing && <div className="max-h-40 space-y-1 overflow-y-auto">
          {lots.filter((lot) => !lot.voided && lot.kind !== 'mixed' && lot.date <= receiptDate && available(lot) > 0).map((lot) =>
            <label className="flex items-center justify-between gap-2 text-xs" key={lot.id}>{lotName(lot)} · {kg(available(lot))} kg
              <input aria-label={`Transfer kg from ${lot.label}`} className={`${inputClass} w-24`} inputMode="decimal" value={picks[lot.id] ?? ''} onChange={(e) => setPicks({ ...picks, [lot.id]: e.target.value })} />
            </label>)}
        </div>}
        <label className="block text-xs">Reason<input className={inputClass} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
        {mutation.error && <p role="alert" className="text-sm text-destructive">{toUserMessage(mutation.error)}</p>}
        <div className="flex justify-end gap-2">
          {editing && <button className={buttonClass('secondary')} type="button" disabled={!reason.trim() || mutation.isPending} onClick={() => mutation.mutate({ id: editing.id, changes: { voided: !editing.voided, reason } })}>{editing.voided ? 'Restore lot' : 'Void lot'}</button>}
          <button className={buttonClass()} type="button" disabled={!valid || mutation.isPending || editing?.voided} onClick={save}>Save lot</button>
        </div>
      </div>
    </DialogContent>
  </Dialog>
}
