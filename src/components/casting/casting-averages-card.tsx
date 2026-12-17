import { useMemo, useState } from 'react'
import { inputClass } from '@/components/ui/form-control-classes'
import { compareBusinessDateThenCreatedDesc } from '@/domain/records'
import { SectionCard } from '@/components/ui/business-kit'
import { castingTicketRates } from '@/domain/casting-calculations'
import { aggregateCastingMaterials } from '@/domain/casting-dashboard-calculations'
import type { CastingBatchRecord, CastingSessionWithInputs } from '@/domain/casting-types'
import { formatFullDate } from '@/lib/date'
import { formatInrCurrency } from '@/lib/inr-format'

const periods = ['Overall', 'This week', 'Last week', 'This month', 'Last month', 'Last 7 days', 'Last 30 days', 'Last 7 batches', 'Last 15 batches', 'Custom'] as const
type Period = typeof periods[number]
const weight = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 3, maximumFractionDigits: 3 })
const kg = (value: number) => `${weight.format(value)} kg`
const rate = (value: number | null) => value === null ? '—' : `${formatInrCurrency(value)}/kg`

function periodDates(today: string, period: Period, custom: { from: string; to: string }) {
  const date = new Date(`${today}T00:00:00Z`)
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth()
  const day = date.getUTCDate()
  const iso = (value: Date) => value.toISOString().slice(0, 10)
  const at = (m: number, d: number) => new Date(Date.UTC(year, m, d))
  const monday = day - (date.getUTCDay() + 6) % 7
  switch (period) {
    case 'Last 7 days': return { from: iso(at(month, day - 6)), to: today }
    case 'Last 30 days': return { from: iso(at(month, day - 29)), to: today }
    case 'Custom': return custom
    case 'Overall':
    case 'Last 7 batches':
    case 'Last 15 batches': return { from: '', to: today }
    case 'This week': return { from: iso(at(month, monday)), to: today }
    case 'Last week': return { from: iso(at(month, monday - 7)), to: iso(at(month, monday - 1)) }
    case 'This month': return { from: iso(at(month, 1)), to: today }
    case 'Last month': return { from: iso(at(month - 1, 1)), to: iso(at(month, 0)) }
  }
}

type Selection = { session: CastingSessionWithInputs; batches?: CastingBatchRecord[]; count: number }

function selectSessions(sessions: readonly CastingSessionWithInputs[], from: string, to: string, limit: number | null) {
  const selected = sessions.filter((s) => !s.voided && s.date && s.date >= from && s.date <= to)
    .sort(compareBusinessDateThenCreatedDesc)
  const rows: Selection[] = []
  let batchCount = 0
  for (const session of selected) {
    if (limit !== null && batchCount >= limit) break
    const count = Math.max(1, session.unit, session.batches.length)
    const remaining = limit === null ? count : limit - batchCount
    // Some historical tickets combine several runs into one stored row.
    const batches = remaining < count && session.batches.length === count
      ? [...session.batches].sort((a, b) => b.batchNumber - a.batchNumber).slice(0, remaining)
      : undefined
    rows.push({ session, batches, count: batches?.length ?? count })
    batchCount += batches?.length ?? count
  }
  return { rows, batchCount }
}

function averageSessions(rows: Selection[]) {
  let wire = 0
  let mel = 0
  let costWeight = 0
  let ready = 0
  let metal = 0
  let baravo = 0
  let brassBasis = 0
  let allUseBrass = true
  let brassKg = 0
  let brassValue = 0
  const materialSessions: CastingSessionWithInputs[] = []
  for (const { session, batches } of rows) {
    const amounts = castingTicketRates(session)
    const output = batches?.reduce((sum, batch) => sum + batch.wireOut, 0) ?? session.totalWireOut
    const loss = batches?.reduce((sum, batch) => sum + batch.mel, 0) ?? session.totalMel
    const chosen = batches ? { ...session, inputs: batches.flatMap((batch) => batch.inputs) } : session
    materialSessions.push(chosen)
    wire += output
    mel += loss
    for (const line of chosen.inputs) {
      if (line.materialName.trim().toLowerCase() !== 'brass') continue
      brassKg += line.qty
      brassValue += line.amount
    }
    // Keep the original chitty's rates, weighted by the selected wire output.
    if (output <= 0 || amounts.finalCost <= 0) continue
    costWeight += output
    ready += output * amounts.finalCost
    metal += output * amounts.ready.metal
    baravo += output * amounts.baravo
    brassBasis += output * amounts.ready.brass
    allUseBrass &&= amounts.usesBrassFormula
  }
  return {
    wire, mel, ready: costWeight ? ready / costWeight : null, metal: costWeight ? metal / costWeight : null,
    baravo: costWeight ? baravo / costWeight : null,
    brassBasis: costWeight && allUseBrass ? brassBasis / costWeight : null,
    brassRate: brassKg ? brassValue / brassKg : null,
    materials: aggregateCastingMaterials(materialSessions).filter((item) => item.qty > 0),
  }
}

export function CastingAveragesCard({ sessions, today, loading, failed }: {
  sessions: readonly CastingSessionWithInputs[]
  today: string
  loading: boolean
  failed: boolean
}) {
  const [period, setPeriod] = useState<Period>('This month')
  const [custom, setCustom] = useState({ from: today.slice(0, 7) + '-01', to: today })
  const { from, to } = periodDates(today, period, custom)
  const limit = period === 'Last 7 batches' ? 7 : period === 'Last 15 batches' ? 15 : null
  const invalidDates = period === 'Custom' && (!from || !to || from > to || to > today)
  const { rows, batchCount } = useMemo(() => selectSessions(sessions, from, invalidDates ? '' : to, limit), [sessions, from, to, invalidDates, limit])
  const avg = useMemo(() => averageSessions(rows), [rows])
  const per = limit === null ? 'session' : 'batch'
  const count = Math.max(1, limit === null ? rows.length : batchCount)
  const actualFrom = from || rows.at(-1)?.session.date
  const actualTo = limit === null ? to : rows[0]?.session.date
  const dateLabel = !invalidDates && actualFrom && actualTo ? `${formatFullDate(actualFrom)} to ${formatFullDate(actualTo)} · ` : ''
  const subtitle = `${dateLabel}${rows.length} ${rows.length === 1 ? 'session' : 'sessions'}${limit === null ? '' : ` · ${batchCount} of ${limit} requested batches`}`

  const metrics = [
    { label: 'Final ready cost', value: rate(avg.ready), detail: 'Wire-weighted' },
    { label: 'A. Metal/kg', value: rate(avg.metal), detail: 'Wire-weighted' },
    { label: 'B. Baravo', value: rate(avg.baravo), detail: avg.brassBasis === null ? 'From recorded chitties' : `Chitty Brass ${rate(avg.brassBasis)} × 7% × 2` },
    { label: 'Chitty brass rate', value: rate(avg.brassRate), detail: 'Weighted by Brass input' },
    { label: 'Wire out', value: kg(avg.wire / count), detail: `${kg(avg.wire)} total` },
    { label: 'Mel', value: kg(avg.mel / count), detail: `${kg(avg.mel)} total` },
  ]
  return (
    <SectionCard title="Casting averages" subtitle={subtitle}>
      <div role="group" aria-label="Casting averages period" className="flex flex-wrap gap-2">
        {periods.map((option) => (
          <button key={option} type="button" aria-pressed={option === period} onClick={() => setPeriod(option)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${option === period ? 'border-primary bg-primary text-primary-foreground' : 'border-border text-muted-foreground hover:bg-muted'}`}>
            {option}
          </button>
        ))}
      </div>
      {period === 'Custom' && (
        <div className="mt-3 flex flex-wrap gap-3">
          <label className="flex flex-col gap-1 text-xs font-medium">From
            <input type="date" className={inputClass} value={custom.from} max={today} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
          </label>
          <label className="flex flex-col gap-1 text-xs font-medium">To
            <input type="date" className={inputClass} value={custom.to} max={today} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </label>
        </div>
      )}
      {invalidDates ? <p role="status" className="mt-4 text-sm text-muted-foreground">Choose a start and end date in order, through today.</p>
        : failed && !rows.length ? <p role="status" className="mt-4 text-sm text-muted-foreground">Casting averages could not load.</p>
        : loading ? <p role="status" className="mt-4 text-sm text-muted-foreground">Loading casting averages…</p>
        : !rows.length ? <p className="mt-4 text-sm text-muted-foreground">No casting sessions in this period.</p>
        : <>
          {limit !== null && batchCount > limit && <p className="mt-3 text-xs text-muted-foreground">Includes the full historical session because its batches were recorded together.</p>}
          {limit !== null && <p className="mt-2 text-xs text-muted-foreground">Cost rates use the original chitties, weighted by selected wire output.</p>}
          <dl className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-3 xl:grid-cols-6">
            {metrics.map(({ label, value, detail }, index) => (
              <div key={label} className={`min-w-0 rounded-lg px-3 py-2 ${index === 0 ? 'bg-muted' : 'border border-border'}`}>
                <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
                <dd className="mt-1 break-words text-base font-semibold tabular-nums">{value}</dd>
                <dd className="mt-1 text-xs text-muted-foreground">{index >= 4 ? `Avg per ${per} · ` : ''}{detail}</dd>
              </div>
            ))}
          </dl>
          {avg.materials.length > 0 && (
            <table className="mt-4 w-full table-fixed border-collapse text-sm">
              <caption className="pb-2 text-left text-sm font-semibold">Material averages</caption>
              <thead className="border-b border-border text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="py-2 text-left">Material</th>
                  <th scope="col" className="text-right">Avg kg per session</th>
                  {limit !== null && <th scope="col" className="text-right">Avg kg per batch</th>}
                  <th scope="col" className="text-right">Avg rate/kg</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {avg.materials.map((material) => (
                  <tr key={material.name}>
                    <th scope="row" className="break-words py-2 pr-2 text-left font-medium">{material.name}</th>
                    <td className="text-right tabular-nums">{weight.format(material.qty / rows.length)}</td>
                    {limit !== null && <td className="text-right tabular-nums">{weight.format(material.qty / count)}</td>}
                    <td className="text-right tabular-nums">{rate(material.avgRate)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>}
    </SectionCard>
  )
}
