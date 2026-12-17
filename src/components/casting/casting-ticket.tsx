import type { CastingSessionWithInputs } from '@/domain/casting-types'
import { castingTicketRates } from '@/domain/casting-calculations'
import { formatFullDate } from '@/lib/date'
import { formatInrInteger } from '@/lib/inr-format'

/**
 * CastingTicket, the shared on-screen and printed furnace chitty.
 *
 * Shared by Casting Log View, Casting Bill and print.
 */

export type CastingMaterialSummaryRow = {
  name: string
  qty: number
  amount: number
  avgRate: number
}

/** Aggregate the session's inputs by material name for display. */
export function summarizeMaterials(session: CastingSessionWithInputs | null): CastingMaterialSummaryRow[] {
  if (!session) return []
  const map = new Map<string, { name: string; qty: number; amount: number; avgRate: number }>()
  for (const input of session.inputs) {
    const name = input.materialName.trim() || 'Unknown'
    const row = map.get(name) ?? { name, qty: 0, amount: 0, avgRate: 0 }
    row.qty += input.qty
    row.amount += input.amount
    map.set(name, row)
  }
  return [...map.values()]
    .map((row) => ({ ...row, avgRate: row.qty > 0 ? row.amount / row.qty : 0 }))
    .sort((a, b) => b.amount - a.amount)
}

export function formatKg(value: number) {
  return `${(Number.isFinite(value) ? value : 0).toFixed(3)} kg`
}

const moneyPerKg = (value: number) => `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function formatCastingWeekday(date: string) {
  const day = new Date(`${date.slice(0, 10)}T12:00:00`)
  return Number.isNaN(day.getTime()) ? '' : day.toLocaleDateString('en-IN', { weekday: 'long' })
}

function CastingSourceSummary({ session }: { session: CastingSessionWithInputs }) {
  const tracked = session.inputs.filter((row) => row.stockSources !== undefined)
  if (!tracked.length) return null
  const entries = new Map<string, { material: string; label: string; rate: number; grams: number }>()
  const unallocated = new Map<string, number>()
  for (const row of tracked) {
    let allocated = 0
    for (const source of row.stockSources ?? []) {
      const key = JSON.stringify([row.materialName, source.lotId, source.rateMilli, source.label])
      const saved = entries.get(key) ?? { material: row.materialName, label: source.label, rate: source.rateMilli / 1000, grams: 0 }
      saved.grams += source.grams
      entries.set(key, saved)
      allocated += source.grams
    }
    const missing = Math.max(0, Math.round(row.qty * 1000) - allocated)
    if (missing) unallocated.set(row.materialName, (unallocated.get(row.materialName) ?? 0) + missing)
  }
  return <section className="rounded-lg border border-border px-3 py-2 text-xs">
    <h3 className="mb-1 text-sm font-semibold">Material sources</h3>
    {[...entries].map(([key, row]) => <div className="flex flex-wrap justify-between gap-x-3 py-0.5" key={key}>
      <span>{row.material} · {row.label}</span><span className="tabular-nums">{formatKg(row.grams / 1000)} · {moneyPerKg(row.rate)}/kg source rate</span>
    </div>)}
    {[...unallocated].map(([material, grams]) => <p className="py-0.5 font-medium text-amber-800" key={material}>{material} · {formatKg(grams / 1000)} needs allocation</p>)}
  </section>
}

export function CastingTicket({ session, printable = false }: { session: CastingSessionWithInputs; printable?: boolean }) {
  const materials = summarizeMaterials(session)
  const { brassKg, brassRate, overrides, legacy, ready, differsFromLegacy, matchesBrass, baravo, finalCost } = castingTicketRates(session)

  return (
    <article aria-label="Casting chitti" className={`${printable ? 'print-chitty' : ''} mx-auto w-full min-w-0 max-w-2xl space-y-3 rounded-xl border border-border bg-white p-4 text-slate-900 shadow-sm sm:p-5 print:space-y-2 print:border-0 print:p-0 print:shadow-none`}>
      <header className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 print:bg-white">
        <div>
          <p className="text-xs font-semibold text-slate-600">Kapil Products</p>
          <h2 className="mt-0.5 text-xl font-semibold text-slate-950">Casting Chitty</h2>
        </div>
        <div className="sm:text-right">
          <p className="text-sm font-semibold tabular-nums">{formatFullDate(session.date)}</p>
          <p className="text-xs text-slate-600">{formatCastingWeekday(session.date)}</p>
        </div>
      </header>

      {session.voided && <p className="text-xs font-semibold text-destructive">Voided · {session.voidReason}</p>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 print:grid-cols-4">
        <ChittyFact label="Batches" value={String(session.unit)} />
        <ChittyFact label="Recorded metal in" value={formatKg(session.totalInputKg)} />
        <ChittyFact label="Wire out" value={formatKg(session.totalWireOut)} />
        <ChittyFact label="Mel" value={formatKg(session.totalMel)} />
        {session.cholIn > 0 && <ChittyFact label="Chol in" value={formatKg(session.cholIn)} />}
      </div>

      <section className="rounded-lg border border-slate-200">
        <h3 className="border-b border-slate-200 px-3 py-2.5 text-sm font-semibold">Materials</h3>
        <table className="hidden w-full table-fixed border-collapse text-xs sm:table print:table">
          <thead>
            <tr className="bg-slate-50 text-left text-slate-600">
              <th scope="col" className="w-[34%] px-3 py-2">Material</th>
              <th scope="col" className="w-[20%] px-2 py-2 text-right">Weight</th>
              <th scope="col" className="w-[24%] px-2 py-2 text-right">Avg rate/kg</th>
              <th scope="col" className="w-[22%] px-3 py-2 text-right">Amount</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {materials.map((row) => (
              <tr key={row.name}>
                <th scope="row" className="break-words px-3 py-2.5 text-left font-medium">{row.name}</th>
                <td className="px-2 py-2.5 text-right tabular-nums">{formatKg(row.qty)}</td>
                <td className="px-2 py-2.5 text-right tabular-nums">{moneyPerKg(row.avgRate)}</td>
                <td className="px-3 py-2.5 text-right font-semibold tabular-nums">{formatInrInteger(row.amount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <ul className="divide-y divide-slate-100 sm:hidden print:hidden">
          {materials.map((row) => (
            <li key={row.name} className="px-3 py-2.5 text-xs">
              <div className="flex justify-between gap-2 font-semibold"><span className="break-words">{row.name}</span><span>{formatInrInteger(row.amount)}</span></div>
              <p className="mt-0.5 tabular-nums text-slate-600">{formatKg(row.qty)} · {moneyPerKg(row.avgRate)}/kg</p>
            </li>
          ))}
        </ul>
        {materials.length === 0 && <p className="px-3 py-2 text-xs text-slate-500">No materials recorded.</p>}
        <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 bg-slate-50 px-3 py-2.5 text-xs font-semibold">
          <span>Total material cost</span>
          <span className="text-slate-600">{`Avg rate ${session.totalInputKg > 0 ? moneyPerKg(session.totalInputCost / session.totalInputKg) + '/kg' : '—'}`}</span>
          <span className="tabular-nums">{formatInrInteger(session.totalInputCost)}</span>
        </div>
      </section>

      <CastingSourceSummary session={session} />

      <section className="rounded-lg border border-slate-200 px-3 py-2.5">
        <h3 className="mb-1 text-sm font-semibold">Cost per kg</h3>
        <dl className="divide-y divide-slate-100 text-xs">
          <ChittyLine label={overrides.metal === undefined ? 'A. Metal/kg' : 'A. Metal/kg · Manual'} value={moneyPerKg(ready.metal)} />
          <ChittyLine label={matchesBrass ? `B. Baravo · Chitty Brass ${moneyPerKg(brassRate)}/kg × 7% × 2` : differsFromLegacy ? 'B. Difference to saved ready cost' : legacy ? 'B. Baravo · Metal × 7.5% × 2' : overrides.baravo !== undefined ? 'B. Baravo · Manual'
            : overrides.brass !== undefined ? `B. Baravo · Manual brass ${moneyPerKg(ready.brass)}/kg × 7% × 2`
              : brassKg > 0 ? `B. Baravo · Chitty Brass ${moneyPerKg(brassRate)}/kg × 7% × 2` : 'B. Baravo · No Brass line'} value={moneyPerKg(baravo)} />
          {overrides.baravo !== undefined && overrides.brass !== undefined && <ChittyLine label="Brass/kg · Manual reference" value={moneyPerKg(ready.brass)} />}
          <ChittyLine label={overrides.coal === undefined ? `Coal ${moneyPerKg(session.coalCostPerKg)}/kg × 2` : 'Coal · Manual contribution'} value={moneyPerKg(ready.coal)} />
          <ChittyLine label={overrides.worker === undefined ? `Labour ${moneyPerKg(session.workerCostPerKg)}/kg × 2` : 'Labour · Manual contribution'} value={moneyPerKg(ready.worker)} />
        </dl>
      </section>

      {session.note.trim() && <section className="rounded-lg border border-slate-200 px-3 py-2.5">
        <h3 className="text-xs font-semibold">Remarks</h3>
        <p className="mt-1 whitespace-pre-wrap break-words text-xs text-slate-700">{session.note.trim()}</p>
      </section>}

      <section className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 print:bg-white">
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          <h3 className="text-sm font-semibold text-emerald-950">Final ready cost</h3>
          <strong className="text-xl tabular-nums text-emerald-950">{moneyPerKg(finalCost)}<span className="text-xs font-medium"> / kg</span></strong>
        </div>
        {legacy && (
          <p className="mt-1 text-xs text-slate-600">{matchesBrass ? 'Saved ready cost uses the chitty brass rate.' : differsFromLegacy ? 'Saved ready cost retained.' : 'Saved under the original Casting formula.'}</p>
        )}
      </section>
    </article>
  )
}

function ChittyFact({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0 rounded-lg border border-slate-200 bg-white px-3 py-2.5"><p className="text-xs text-slate-600">{label}</p><p className="mt-0.5 break-words text-base font-semibold tabular-nums">{value}</p></div>
}

function ChittyLine({ label, value }: { label: string; value: string }) {
  return <div className="flex items-baseline justify-between gap-3 py-2"><dt className="text-slate-600">{label}</dt><dd className="shrink-0 font-semibold tabular-nums">{value}</dd></div>
}
