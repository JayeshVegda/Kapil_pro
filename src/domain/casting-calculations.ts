import type { CastingStockSource } from './casting-stock'

export type CastingInputRow = {
  materialId?: string
  stockSources?: CastingStockSource[]
  materialName: string
  qty: number
  rate: number
}

export type CastingBatchInputRow = CastingInputRow

export type CastingBatchCostInput = {
  batchNumber: number
  wireOut: number
  mel: number
  inputs: CastingBatchInputRow[]
}

export type CastingPerMaterialBreakdown = {
  materialName: string
  qty: number
  rate: number
  amount: number
}

export type CastingCostResult = {
  totalInputKg: number
  totalInputCost: number
  totalWireOut: number
  totalMel: number
  coalTotal: number
  workerSalary: number
  /** totalInputCost / totalInputKg, or 0 when totalInputKg is 0 */
  metalCostPerKg: number
  coalCostPerKg: number
  workerCostPerKg: number
  finalCastingCostPerKg: number
  brassRatePerKg: number
  baravoCostPerKg: number
  overhead1Kg: number
  overhead2Kg: number
  finalProductCostPerKg: number
  /** Backward-compatible alias for finalCastingCostPerKg. */
  costPerKg: number
  perMaterial: CastingPerMaterialBreakdown[]
}

type CastingCostParams = {
  batches: CastingBatchCostInput[]
  formulaVersion?: 1 | 2
  coalKg?: number
  coalRate?: number
  workerSalary?: number
  readyCostOverrides?: CastingReadyOverrides
}

export const castingReadyKeys = ['metal', 'brass', 'baravo', 'coal', 'worker'] as const
export type CastingReadyKey = typeof castingReadyKeys[number]
export type CastingReadyOverrides = Partial<Record<CastingReadyKey, number>>

/** Fallback is a preview hint while today has no wire weight, not a recorded expense. */
export function castingOverheadPreview(currentPerKg: number, wireKg: number, lastPerKg?: number, explicitZero = false) {
  if (explicitZero || wireKg > 0) return { rate: currentPerKg, fromLast: false }
  if (lastPerKg !== undefined && Number.isFinite(lastPerKg) && lastPerKg > 0) return { rate: lastPerKg, fromLast: true }
  return { rate: undefined, fromLast: false }
}

export function normalizeCastingReadyOverrides(value: unknown): CastingReadyOverrides {
  if (!value || typeof value !== 'object') return {}
  const raw = value as Record<string, unknown>
  const values: CastingReadyOverrides = {}
  for (const key of castingReadyKeys) {
    const n = raw[key]
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1_000_000_000) values[key] = n
  }
  return values
}

/** Baravo, coal and worker are displayed and entered as already doubled contributions. */
export function calculateCastingReadyEstimate(
  actual: { metalCostPerKg: number; brassRatePerKg: number; coalCostPerKg: number; workerCostPerKg: number },
  overrides: CastingReadyOverrides = {},
) {
  const metal = overrides.metal ?? actual.metalCostPerKg
  const brass = overrides.brass ?? actual.brassRatePerKg
  const baravo = overrides.baravo ?? brass * 0.07 * 2
  const coal = overrides.coal ?? actual.coalCostPerKg * 2
  const worker = overrides.worker ?? actual.workerCostPerKg * 2
  return { metal, brass, baravo, coal, worker, finalProductCostPerKg: metal + baravo + coal + worker }
}

function safeNumber(value: unknown) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function flattenInputs(input: CastingInputRow[] | CastingCostParams): CastingInputRow[] {
  if (Array.isArray(input)) return input
  return input.batches.flatMap((batch) => batch.inputs)
}

export function calculateCastingReadyCost(metalPerKg: number, brassPerKg: number, coalPerKg: number, workerPerKg: number, formulaVersion: 1 | 2 = 2) {
  const baravoCostPerKg = formulaVersion === 1 ? metalPerKg * 0.075 : brassPerKg * 0.07
  const overhead1Kg = baravoCostPerKg + coalPerKg + workerPerKg
  const overhead2Kg = overhead1Kg * 2
  return { baravoCostPerKg, overhead1Kg, overhead2Kg, finalProductCostPerKg: metalPerKg + overhead2Kg }
}

export function calculateCastingCost(input: CastingInputRow[] | CastingCostParams): CastingCostResult {
  const inputs = flattenInputs(input)
  const totalWireOut = Array.isArray(input) ? 0 : input.batches.reduce((sum, batch) => sum + safeNumber(batch.wireOut), 0)
  const totalMel = Array.isArray(input) ? 0 : input.batches.reduce((sum, batch) => sum + safeNumber(batch.mel), 0)
  const coalKg = Array.isArray(input) ? 0 : safeNumber(input.coalKg)
  const coalRate = Array.isArray(input) ? 0 : safeNumber(input.coalRate)
  const workerSalary = Array.isArray(input) ? 0 : safeNumber(input.workerSalary)

  const perMaterial: CastingPerMaterialBreakdown[] = inputs.map((row) => {
    const qty = safeNumber(row.qty)
    const rate = safeNumber(row.rate)
    const amount = qty * rate
    return {
      materialName: String(row.materialName ?? '').trim(),
      qty,
      rate,
      amount,
    }
  })

  const totalInputKg = perMaterial.reduce((a, r) => a + r.qty, 0)
  const totalInputCost = perMaterial.reduce((a, r) => a + r.amount, 0)
  const metalCostPerKg = totalInputKg > 0 ? totalInputCost / totalInputKg : 0
  const brassInputs = perMaterial.filter((row) => row.materialName.toLowerCase() === 'brass')
  const brassKg = brassInputs.reduce((sum, row) => sum + row.qty, 0)
  const brassRatePerKg = brassKg > 0 ? brassInputs.reduce((sum, row) => sum + row.amount, 0) / brassKg : 0
  const coalTotal = coalKg * coalRate
  const coalCostPerKg = totalWireOut > 0 ? coalTotal / totalWireOut : 0
  const workerCostPerKg = totalWireOut > 0 ? workerSalary / totalWireOut : 0
  const finalCastingCostPerKg = metalCostPerKg + coalCostPerKg + workerCostPerKg
  const formulaVersion = Array.isArray(input) ? 2 : input.formulaVersion ?? 2
  const readyCost = calculateCastingReadyCost(metalCostPerKg, brassRatePerKg, coalCostPerKg, workerCostPerKg, formulaVersion)
  const overrides = Array.isArray(input) ? {} : normalizeCastingReadyOverrides(input.readyCostOverrides)
  const readyFinal = Object.keys(overrides).length
    ? calculateCastingReadyEstimate({ metalCostPerKg, brassRatePerKg, coalCostPerKg, workerCostPerKg }, overrides).finalProductCostPerKg
    : readyCost.finalProductCostPerKg

  return {
    totalInputKg,
    totalInputCost,
    totalWireOut,
    totalMel,
    coalTotal,
    workerSalary,
    metalCostPerKg,
    coalCostPerKg,
    workerCostPerKg,
    finalCastingCostPerKg,
    brassRatePerKg,
    ...readyCost,
    finalProductCostPerKg: readyFinal,
    costPerKg: finalCastingCostPerKg || metalCostPerKg,
    perMaterial,
  }
}

export type CastingSessionSummaryRow = {
  id?: string
  date: string
  unit: number
  totalInputKg: number
  totalInputCost: number
  wireOut: number
  wastage: number
  cholIn: number
  costPerKg: number
  coalKg: number
  coalRate: number
  workerSalary: number
}

export type CastingSessionsSummary = {
  daysRunning: number
  batches: number
  count: number
  kg: number
  wire: number
  wastage: number
  cholIn: number
  totalCost: number
  totalCoalKg: number
  totalCoalCost: number
  totalWorkerSalary: number
  avgCostKg: number
  avgLoadedCostKg: number
}

export function summarizeCastingSessions(sessions: readonly CastingSessionSummaryRow[]): CastingSessionsSummary {
  const runningDays = new Set<string>()
  let batches = 0
  let kg = 0
  let wire = 0
  let wastage = 0
  let cholIn = 0
  let totalCost = 0
  let totalCoalKg = 0
  let totalCoalCost = 0
  let totalWorkerSalary = 0
  let loadedCostSum = 0

  for (const s of sessions) {
    if (s.date) runningDays.add(s.date)
    batches += safeNumber(s.unit)
    kg += safeNumber(s.totalInputKg)
    wire += safeNumber(s.wireOut)
    wastage += safeNumber(s.wastage)
    cholIn += safeNumber(s.cholIn)
    totalCost += safeNumber(s.totalInputCost)
    totalCoalKg += safeNumber(s.coalKg)
    totalCoalCost += safeNumber(s.coalKg) * safeNumber(s.coalRate)
    totalWorkerSalary += safeNumber(s.workerSalary)
    loadedCostSum += safeNumber(s.costPerKg) * safeNumber(s.wireOut)
  }

  const avgCostKg = kg > 0 ? totalCost / kg : 0
  const avgLoadedCostKg = wire > 0 ? loadedCostSum / wire : 0

  return {
    daysRunning: runningDays.size,
    batches,
    count: sessions.length,
    kg,
    wire,
    wastage,
    cholIn,
    totalCost,
    totalCoalKg,
    totalCoalCost,
    totalWorkerSalary,
    avgCostKg,
    avgLoadedCostKg,
  }
}

export function buildMonthlyCastingTrend(
  sessions: readonly CastingSessionSummaryRow[],
  monthsCount = 6,
): Array<{ month: string } & CastingSessionsSummary> {
  const grouped = new Map<string, CastingSessionSummaryRow[]>()
  for (const s of sessions) {
    if (!s.date) continue
    const m = s.date.slice(0, 7)
    const list = grouped.get(m) ?? []
    list.push(s)
    grouped.set(m, list)
  }

  return [...grouped.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .slice(-monthsCount)
    .map(([month, rows]) => ({
      month,
      ...summarizeCastingSessions(rows),
    }))
}

export function findBestWorstCastingSessions<T extends { costPerKg: number }>(
  sessions: readonly T[],
): { best: T | null; worst: T | null } {
  const usable = sessions.filter((s) => s.costPerKg > 0).sort((a, b) => a.costPerKg - b.costPerKg)
  return {
    best: usable[0] ?? null,
    worst: usable[usable.length - 1] ?? null,
  }
}


/** Resolve the exact rate breakdown shown on both current and historical chitties. */
export function castingTicketRates(session: import('./casting-types').CastingSessionWithInputs) {
  const brass = session.inputs.filter((material) => material.materialName.trim().toLowerCase() === 'brass')
  const brassKg = brass.reduce((sum, material) => sum + material.qty, 0)
  const brassRate = brassKg > 0 ? brass.reduce((sum, material) => sum + material.amount, 0) / brassKg : 0
  const overrides = normalizeCastingReadyOverrides(session.readyCostOverrides)
  const hasOverrides = Object.keys(overrides).length > 0
  const legacy = session.costFormulaVersion === 1 && !hasOverrides
  const ready = calculateCastingReadyEstimate({ ...session, brassRatePerKg: brassRate }, overrides)
  const legacyBaravo = session.metalCostPerKg * 0.075 * 2
  const savedCost = session.finalProductCostPerKg
  const savedBaravo = savedCost - ready.metal - ready.coal - ready.worker
  const differsFromLegacy = legacy && savedCost > 0 && Math.abs(savedBaravo - legacyBaravo) >= 0.01
  const matchesBrass = differsFromLegacy && brassKg > 0 && Math.abs(savedBaravo - ready.baravo) < 0.01
  const baravo = legacy ? (differsFromLegacy ? savedBaravo : legacyBaravo) : ready.baravo
  const finalCost = legacy ? savedCost || ready.metal + baravo + ready.coal + ready.worker : ready.finalProductCostPerKg
  const usesBrassFormula = matchesBrass || (!legacy && overrides.baravo === undefined)
  return { brassKg, brassRate, overrides, legacy, ready, differsFromLegacy, matchesBrass, baravo, finalCost, usesBrassFormula }
}
