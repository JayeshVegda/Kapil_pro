/**
 * Casting sessions + line items (PocketBase).
 * Run once per environment: `node scripts/ensure-casting-collections.mjs` (admin auth via env vars).
 */
import { pb } from '@/data/pocketbase'
import { listPurchaseItems } from '@/data/suppliers'
import { rethrowCastingBatchError } from '@/data/casting-stock'
import { runDataOperation } from '@/data/reliability'
import { calculateCastingCost, normalizeCastingReadyOverrides, type CastingReadyOverrides, type CastingBatchCostInput, type CastingInputRow } from '@/domain/casting-calculations'
import type { CastingBatchRecord, CastingInputRecord, CastingMaterialRecord, CastingSessionRecord, CastingSessionWithInputs } from '@/domain/casting-types'
import { itemNameKey } from '@/domain/purchase-item-name'
import { AppError } from '@/app/errors'
import { matchCastingMaterial, parseCastingSessionDraft } from '@/domain/casting-session-draft'

type PBRecord = Record<string, unknown> & { id: string }
function generateRecordId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  const bytes = crypto.getRandomValues(new Uint8Array(15))
  return Array.from(bytes, (byte) => chars[byte % chars.length]).join('')
}

const PAGE_SIZE = 200

const num = (value: unknown) => {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

function mapSession(row: PBRecord): CastingSessionRecord {
  const totalWireOut = num(row.total_wire_out) || num(row.wire_out)
  const totalMel = num(row.total_mel) || num(row.wastage)
  const costPerKg = num(row.cost_per_kg)
  const metalCostPerKg = num(row.metal_cost_per_kg) || costPerKg
  const coalCostPerKg = num(row.coal_cost_per_kg)
  const workerCostPerKg = num(row.worker_cost_per_kg)
  return {
    id: row.id,
    voided: row.voided === true,
    voidReason: String(row.void_reason ?? ''),
    voidedAt: String(row.voided_at ?? ''),
    costFormulaVersion: num(row.cost_formula_version) === 2 ? 2 : 1,
    readyCostOverrides: normalizeCastingReadyOverrides(row.ready_cost_overrides),
    date: String(row.date ?? '').slice(0, 10),
    coalKg: num(row.coal_kg),
    coalRate: num(row.coal_rate),
    workerSalary: num(row.worker_salary),
    unit: num(row.unit),
    wireOut: totalWireOut,
    wastage: totalMel,
    cholIn: num(row.chol_in),
    costPerKg,
    metalCostPerKg,
    coalCostPerKg,
    workerCostPerKg,
    finalProductCostPerKg: num(row.final_product_cost_per_kg),
    totalWireOut,
    totalMel,
    totalInputCost: num(row.total_input_cost),
    totalInputKg: num(row.total_input_kg),
    note: String(row.note ?? ''),
    createdAt: String(row.created ?? ''),
    updatedAt: String(row.updated ?? ''),
  }
}

function mapInput(row: PBRecord): CastingInputRecord {
  return {
    id: row.id,
    sessionId: String(row.session ?? ''),
    batchId: row.batch ? String(row.batch) : undefined,
    materialId: row.shared_material ? String(row.shared_material) : row.material ? String(row.material) : undefined,
    catalogName: String((row.expand as { shared_material?: { name?: string } } | undefined)?.shared_material?.name ?? '') || undefined,
    stockSources: Array.isArray(row.stock_sources) ? row.stock_sources : undefined,
    materialName: String(row.material_name ?? ''),
    qty: num(row.qty),
    rate: num(row.rate),
    amount: num(row.amount),
  }
}

function mapBatch(row: PBRecord): CastingBatchRecord {
  return {
    id: row.id,
    sessionId: String(row.session ?? ''),
    batchNumber: num(row.batch_number),
    wireOut: num(row.wire_out),
    mel: num(row.mel),
    inputs: [],
  }
}

function withRecalculatedSessionCosts(session: CastingSessionRecord, batches: CastingBatchRecord[]): CastingSessionRecord {
  if (batches.length === 0) return session
  const cost = calculateCastingCost({
    formulaVersion: session.costFormulaVersion,
    batches: batches.map((batch) => ({
      batchNumber: batch.batchNumber,
      wireOut: batch.wireOut,
      mel: batch.mel,
      inputs: batch.inputs.map((input) => ({
        materialName: input.materialName,
        qty: input.qty,
        rate: input.rate,
      })),
    })),
    coalKg: session.coalKg,
    coalRate: session.coalRate,
    workerSalary: session.workerSalary,
    readyCostOverrides: session.readyCostOverrides,
  })
  return {
    ...session,
    unit: Math.max(session.unit, batches.length),
    wireOut: cost.totalWireOut,
    wastage: cost.totalMel,
    totalWireOut: cost.totalWireOut,
    totalMel: cost.totalMel,
    costPerKg: cost.finalCastingCostPerKg,
    metalCostPerKg: cost.metalCostPerKg,
    coalCostPerKg: cost.coalCostPerKg,
    workerCostPerKg: cost.workerCostPerKg,
    finalProductCostPerKg: session.finalProductCostPerKg || cost.finalProductCostPerKg,
    totalInputCost: cost.totalInputCost,
    totalInputKg: cost.totalInputKg,
  }
}

async function listAllPaged(collection: string, options: { sort?: string; filter?: string; expand?: string } = {}) {
  const out: PBRecord[] = []
  let page = 1
  for (;;) {
    const res = await pb.collection(collection).getList(page, PAGE_SIZE, {
      sort: options.sort,
      filter: options.filter,
      expand: options.expand,
    })
    out.push(...(res.items as PBRecord[]))
    if (page >= res.totalPages) break
    page += 1
  }
  return out
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size))
  return out
}

export async function loadCastingSessions(params?: { from?: string; to?: string; voided?: boolean }): Promise<CastingSessionWithInputs[]> {
  const filters = [params?.voided ? 'voided = true' : 'voided = false']
  if (params?.from) filters.push(`date >= "${params.from}"`)
  if (params?.to) filters.push(`date <= "${params.to}"`)
  const sessionFilter = filters.length > 0 ? filters.join(' && ') : undefined

  const sessionsRaw = await listAllPaged('casting_sessions', { sort: '-date,-id', filter: sessionFilter })
  const sessions = sessionsRaw.map(mapSession)
  if (sessions.length === 0) return []

  const idChunks = chunk(sessions.map((s) => s.id), 30)
  const batchChunkResults = await Promise.all(
    idChunks.map((ids) => {
      const filter = ids.map((id) => `session = "${id}"`).join(' || ')
      return listAllPaged('casting_batches', { filter })
    }),
  )
  const batchesRaw = batchChunkResults.flat()
  const batches = batchesRaw.map(mapBatch)
  const batchChunks = chunk(batches.map((b) => b.id), 30)
  const inputsChunkResults = await Promise.all(
    batchChunks.map((ids) => {
      const filter = ids.map((id) => `batch = "${id}"`).join(' || ')
      return listAllPaged('casting_batch_inputs', { filter, expand: 'shared_material' })
    }),
  )
  const inputsRaw = inputsChunkResults.flat()

  const inputs = inputsRaw.map((row) => {
    const mapped = mapInput(row)
    return {
      ...mapped,
      sessionId: batches.find((batch) => batch.id === mapped.batchId)?.sessionId ?? '',
    }
  })
  const inputsByBatch = new Map<string, CastingInputRecord[]>()
  for (const line of inputs) {
    if (!line.batchId) continue
    const batch = batches.find((b) => b.id === line.batchId)
    const next = { ...line, sessionId: batch?.sessionId ?? '', batchNumber: batch?.batchNumber }
    const list = inputsByBatch.get(line.batchId) ?? []
    list.push(next)
    inputsByBatch.set(line.batchId, list)
  }
  const batchesBySession = new Map<string, CastingBatchRecord[]>()
  for (const batch of batches) {
    const withInputs = { ...batch, inputs: inputsByBatch.get(batch.id) ?? [] }
    const list = batchesBySession.get(batch.sessionId) ?? []
    list.push(withInputs)
    batchesBySession.set(batch.sessionId, list)
  }
  const bySession = new Map<string, CastingInputRecord[]>()
  for (const batch of batches) {
    for (const line of inputsByBatch.get(batch.id) ?? []) {
      const next = { ...line, sessionId: batch.sessionId, batchNumber: batch.batchNumber }
      const list = bySession.get(batch.sessionId) ?? []
      list.push(next)
      bySession.set(batch.sessionId, list)
    }
  }
  const sessionsWithoutBatches = sessions.filter((session) => !batchesBySession.has(session.id))
  if (sessionsWithoutBatches.length) {
    const legacyInputsChunkResults = await Promise.all(
      chunk(sessionsWithoutBatches.map((session) => session.id), 30).map((ids) => {
        const filter = ids.map((id) => `session = "${id}"`).join(' || ')
        return listAllPaged('casting_inputs', { filter, expand: 'shared_material' }).catch(() => [])
      }),
    )
    for (const line of legacyInputsChunkResults.flat().map(mapInput)) {
      if (!line.sessionId) continue
      const list = bySession.get(line.sessionId) ?? []
      list.push(line)
      bySession.set(line.sessionId, list)
    }
  }

  return sessions.map((s) => ({
    ...withRecalculatedSessionCosts(s, (batchesBySession.get(s.id) ?? []).sort((a, b) => a.batchNumber - b.batchNumber)),
    batches: (batchesBySession.get(s.id) ?? []).sort((a, b) => a.batchNumber - b.batchNumber),
    inputs: bySession.get(s.id) ?? [],
  }))
}

export async function loadCastingSession(id: string): Promise<CastingSessionWithInputs | null> {
  try {
    const session = await pb.collection('casting_sessions').getOne(id)
    const batchesRaw = await listAllPaged('casting_batches', { filter: `session = "${id}"` })
    const batches = batchesRaw.map(mapBatch).sort((a, b) => a.batchNumber - b.batchNumber)
    const inputsRaw = batches.length
      ? (
          await Promise.all(
            chunk(batches.map((batch) => batch.id), 30).map((ids) => listAllPaged('casting_batch_inputs', { filter: ids.map((batchId) => `batch = "${batchId}"`).join(' || '), expand: 'shared_material' })),
          )
        ).flat()
      : await listAllPaged('casting_inputs', { filter: `session = "${id}"`, expand: 'shared_material' }).catch(() => [])
    const base = mapSession(session as PBRecord)
    const inputsByBatch = new Map<string, CastingInputRecord[]>()
    for (const row of inputsRaw) {
      const mapped = mapInput(row)
      const batch = batches.find((b) => b.id === mapped.batchId)
      const next = { ...mapped, sessionId: batch?.sessionId ?? base.id, batchNumber: batch?.batchNumber }
      const key = mapped.batchId ?? 'legacy'
      const list = inputsByBatch.get(key) ?? []
      list.push(next)
      inputsByBatch.set(key, list)
    }
    const withInputs = batches.map((batch) => ({ ...batch, inputs: inputsByBatch.get(batch.id) ?? [] }))
    const recalculated = withRecalculatedSessionCosts(base, withInputs)
    return {
      ...recalculated,
      batches: withInputs,
      inputs: batches.length ? withInputs.flatMap((batch) => batch.inputs) : inputsRaw.map(mapInput),
    }
  } catch {
    return null
  }
}

export async function loadCastingMaterials(): Promise<CastingMaterialRecord[]> {
  const items = await listPurchaseItems()
  return items.filter((item) => item.castingEnabled).map((item) => ({
    id: item.id, name: item.name, aliases: item.aliases, legacyIds: item.legacyIds,
    isActive: item.active, code: '', category: '',
  }))
}

export type SaveCastingSessionPayload = {
  draftId?: string
  requestId?: string
  costFormulaVersion?: 1 | 2
  readyCostOverrides?: CastingReadyOverrides
  date: string
  coalKg?: number
  coalRate?: number
  workerSalary?: number
  unit?: number
  wireOut?: number
  wastage?: number
  cholIn?: number
  note: string
  inputs?: CastingInputRow[]
  batches?: CastingBatchCostInput[]
}

function normalizeInputsForSave(rows: CastingInputRow[]): CastingInputRow[] {
  return rows
    .map((r) => ({
      materialId: r.materialId,
      ...(r.stockSources ? { stockSources: r.stockSources } : {}),
      materialName: String(r.materialName ?? '').trim(),
      qty: num(r.qty),
      rate: num(r.rate),
    }))
    .filter((r) => r.materialName.length > 0 && r.qty > 0 && r.rate > 0)
}

export function normalizeBatchesForSave(payload: SaveCastingSessionPayload): CastingBatchCostInput[] {
  if (payload.batches?.length) {
    return payload.batches
      .map((batch, index) => ({
        batchNumber: num(batch.batchNumber) || index + 1,
        wireOut: num(batch.wireOut),
        mel: num(batch.mel),
        inputs: normalizeInputsForSave(batch.inputs),
      }))
      .filter((batch) => batch.inputs.length > 0 || batch.wireOut > 0 || batch.mel > 0)
  }
  const legacyInputs = normalizeInputsForSave(payload.inputs ?? [])
  return [
    {
      batchNumber: 1,
      wireOut: num(payload.wireOut),
      mel: num(payload.wastage),
      inputs: legacyInputs,
    },
  ].filter((batch) => batch.inputs.length > 0 || batch.wireOut > 0 || batch.mel > 0)
}

async function resolveCastingMaterialLinks(inputs: CastingInputRow[], preserveInactive = false) {
  const materials = await loadCastingMaterials()
  return new Map(inputs.map((row) => {
    const saved = preserveInactive && row.materialId ? materials.find((item) => item.id === row.materialId) : undefined
    const material = saved ?? matchCastingMaterial(row.materialName, row.materialId, materials)
    if (!material) throw new Error(`Choose an active shared material for "${row.materialName}" in Items.`)
    return [row, material] as const
  }))
}

export async function saveCastingSession(payload: SaveCastingSessionPayload): Promise<{ id: string }> {
  const batches = normalizeBatchesForSave(payload)
  const inputs = batches.flatMap((batch) => batch.inputs)
  const readyCostOverrides = normalizeCastingReadyOverrides(payload.readyCostOverrides)
  const hasOverrides = Object.keys(readyCostOverrides).length > 0
  const cost = calculateCastingCost({
    formulaVersion: payload.costFormulaVersion ?? 2,
    batches,
    coalKg: payload.coalKg,
    coalRate: payload.coalRate,
    workerSalary: payload.workerSalary,
    readyCostOverrides,
  })

  return await runDataOperation('save-casting-session', async () => {
    if (hasOverrides) {
      try {
        await pb.collection('casting_sessions').getList(1, 1, { filter: 'ready_cost_overrides != null', skipTotal: true, fields: 'id' })
      } catch (error) {
        if ((error as { status?: number })?.status !== 400) throw error
        throw new Error('Apply the Windows database update before saving manual casting rates.', { cause: error })
      }
    }
    if (payload.draftId) {
      const draft = await pb.collection('casting_session_drafts').getOne(payload.draftId)
      if (draft.status === 'approved' && draft.converted_session) throw new AppError({ code: 'CONFLICT', message: 'Draft already converted.', details: { sessionId: String(draft.converted_session) } })
      if (draft.status !== 'pending_review') throw new AppError({ code: 'CONFLICT', message: 'This draft was already processed.' })
      if (parseCastingSessionDraft(draft.schema_version, draft.payload).kind === 'invalid') throw new AppError({ code: 'VALIDATION', message: 'Invalid Casting draft cannot be saved.' })
      const materials = await loadCastingMaterials()
      if (inputs.some((row) => !matchCastingMaterial(row.materialName, row.materialId, materials))) throw new AppError({ code: 'VALIDATION', message: 'Match every draft input to a Casting material before saving.' })
    }
    const sessionId = payload.requestId ?? generateRecordId()
    const batchRequest = pb.createBatch()
    const materialsByInput = await resolveCastingMaterialLinks(inputs)
    batchRequest.collection('casting_sessions').create({
      id: sessionId,
      cost_formula_version: payload.costFormulaVersion ?? 2,
      ...(hasOverrides ? { ready_cost_overrides: readyCostOverrides } : {}),
      date: payload.date.slice(0, 10),
      unit: batches.length,
      coal_kg: num(payload.coalKg),
      coal_rate: num(payload.coalRate),
      worker_salary: num(payload.workerSalary),
      wire_out: cost.totalWireOut,
      wastage: cost.totalMel,
      chol_in: num(payload.cholIn),
      total_wire_out: cost.totalWireOut,
      total_mel: cost.totalMel,
      cost_per_kg: cost.finalCastingCostPerKg,
      metal_cost_per_kg: cost.metalCostPerKg,
      coal_cost_per_kg: cost.coalCostPerKg,
      worker_cost_per_kg: cost.workerCostPerKg,
      final_product_cost_per_kg: cost.finalProductCostPerKg,
      total_input_cost: cost.totalInputCost,
      total_input_kg: cost.totalInputKg,
      note: String(payload.note ?? ''),
    })
    for (const castingBatch of batches) {
      const batchId = generateRecordId()
      batchRequest.collection('casting_batches').create({
        id: batchId, session: sessionId, batch_number: castingBatch.batchNumber,
        wire_out: castingBatch.wireOut, mel: castingBatch.mel,
      })
      for (const row of castingBatch.inputs) {
        batchRequest.collection('casting_batch_inputs').create({
          id: generateRecordId(), batch: batchId,
          shared_material: materialsByInput.get(row)?.id,
          material_name: materialsByInput.get(row)?.name ?? row.materialName, qty: row.qty, rate: row.rate,
          ...(row.stockSources ? { stock_sources: row.stockSources } : {}),
          amount: row.qty * row.rate,
        })
      }
    }
    if (payload.draftId) batchRequest.collection('casting_session_drafts').update(payload.draftId, { status: 'approved', converted_session: sessionId })
    try {
      const results = await batchRequest.send()
      const failed = results.find((result) => result.status < 200 || result.status >= 300)
      if (failed) throw Object.assign(new Error('Casting session batch rejected.'), { status: failed.status, data: failed.body })
      return { id: sessionId }
    } catch (error) {
      if (payload.requestId && !payload.draftId) {
        const saved = await pb.collection('casting_sessions').getOne(payload.requestId).catch(() => null)
        if (saved?.id === payload.requestId) return { id: payload.requestId }
      }
      if (payload.draftId) {
        const draft = await pb.collection('casting_session_drafts').getOne(payload.draftId).catch(() => null)
        if (draft?.status === 'approved' && draft.converted_session) throw new AppError({ code: 'CONFLICT', message: 'Draft already converted.', details: { sessionId: String(draft.converted_session) }, cause: error })
      }
      rethrowCastingBatchError(error)
    }
  })
}

export async function updateCastingSessionHeader(sessionId: string, payload: { date: string; note: string; readyCostOverrides?: CastingReadyOverrides }): Promise<void> {
  await runDataOperation('update-casting-session-header', async () => {
    let estimate = {}
    if (payload.readyCostOverrides !== undefined) {
      const raw = await pb.collection('casting_sessions').getOne(sessionId)
      if (!('ready_cost_overrides' in raw)) throw new Error('Apply the Windows database update before saving manual casting rates.')
      const session = await loadCastingSession(sessionId)
      if (!session) throw new Error('The casting session no longer exists.')
      const readyCostOverrides = normalizeCastingReadyOverrides(payload.readyCostOverrides)
      const cost = calculateCastingCost({
        batches: session.batches.length ? session.batches : [{ batchNumber: 1, wireOut: session.wireOut, mel: session.wastage, inputs: session.inputs }],
        coalKg: session.coalKg, coalRate: session.coalRate, workerSalary: session.workerSalary,
        formulaVersion: session.costFormulaVersion, readyCostOverrides,
      })
      estimate = { ready_cost_overrides: Object.keys(readyCostOverrides).length ? readyCostOverrides : null, final_product_cost_per_kg: cost.finalProductCostPerKg }
    }
    await pb.collection('casting_sessions').update(sessionId, { date: payload.date, note: payload.note, ...estimate })
  })
}

export async function updateCastingSession(sessionId: string, payload: SaveCastingSessionPayload): Promise<void> {
  const batches = normalizeBatchesForSave(payload)
  const inputs = batches.flatMap((batch) => batch.inputs)

  await runDataOperation('update-casting-session', async () => {
    const existing = await pb.collection('casting_sessions').getOne(sessionId)
    if (existing.voided) throw new Error('Restore the Casting session before editing it.')
    const formulaVersion = num(existing.cost_formula_version) === 2 ? 2 : 1
    const coalKg = payload.coalKg ?? num(existing.coal_kg)
    const coalRate = payload.coalRate ?? num(existing.coal_rate)
    const workerSalary = payload.workerSalary ?? num(existing.worker_salary)
    const readyCostOverrides = normalizeCastingReadyOverrides(payload.readyCostOverrides ?? existing.ready_cost_overrides)
    const hasOverrides = Object.keys(readyCostOverrides).length > 0
    if (hasOverrides && !('ready_cost_overrides' in existing)) throw new Error('Apply the Windows database update before saving manual casting rates.')
    const cost = calculateCastingCost({ batches, coalKg, coalRate, workerSalary, formulaVersion, readyCostOverrides })
    const existingBatches = await listAllPaged('casting_batches', { filter: `session = "${sessionId}"` })
    const existingBatchIds = existingBatches.map((row) => row.id)
    const existingInputs = existingBatchIds.length
      ? (
          await Promise.all(
            chunk(existingBatchIds, 30).map((ids) => listAllPaged('casting_batch_inputs', { filter: ids.map((id) => `batch = "${id}"`).join(' || ') })),
          )
        ).flat()
      : []

    const batchRequest = pb.createBatch()
    const materialsByInput = await resolveCastingMaterialLinks(inputs, true)
    for (const oldInput of existingInputs) batchRequest.collection('casting_batch_inputs').delete(oldInput.id)
    for (const oldBatchId of existingBatchIds) batchRequest.collection('casting_batches').delete(oldBatchId)
    batchRequest.collection('casting_sessions').update(sessionId, {
      date: payload.date.slice(0, 10),
      ...('ready_cost_overrides' in existing ? { ready_cost_overrides: hasOverrides ? readyCostOverrides : null } : {}),
      unit: batches.length === existingBatches.length ? Math.max(num(existing.unit), batches.length) : batches.length,
      coal_kg: coalKg,
      coal_rate: coalRate,
      worker_salary: workerSalary,
      wire_out: cost.totalWireOut,
      wastage: cost.totalMel,
      chol_in: payload.cholIn ?? num(existing.chol_in),
      total_wire_out: cost.totalWireOut,
      total_mel: cost.totalMel,
      cost_per_kg: cost.finalCastingCostPerKg,
      metal_cost_per_kg: cost.metalCostPerKg,
      coal_cost_per_kg: cost.coalCostPerKg,
      worker_cost_per_kg: cost.workerCostPerKg,
      final_product_cost_per_kg: cost.finalProductCostPerKg,
      total_input_cost: cost.totalInputCost,
      total_input_kg: cost.totalInputKg,
      note: String(payload.note ?? ''),
    })
    for (const batch of batches) {
      const batchId = generateRecordId()
      batchRequest.collection('casting_batches').create({
        id: batchId, session: sessionId, batch_number: batch.batchNumber,
        wire_out: batch.wireOut, mel: batch.mel,
      })
      for (const row of batch.inputs) {
        batchRequest.collection('casting_batch_inputs').create({
          id: generateRecordId(), batch: batchId, material_name: row.materialName,
          shared_material: materialsByInput.get(row)?.id,
          qty: row.qty, rate: row.rate, amount: row.qty * row.rate,
          ...(row.stockSources ? { stock_sources: row.stockSources } : {}),
        })
      }
    }

    const results = await batchRequest.send().catch(rethrowCastingBatchError)
    const failed = results.find((result) => result.status < 200 || result.status >= 300)
    if (failed) throw Object.assign(new Error('Casting session update was rejected.'), { status: failed.status, data: failed.body })
  })
}

export async function voidCastingSession(sessionId: string, reason: string): Promise<void> {
  const clean = reason.trim()
  if (!clean) throw new Error('Enter a reason to void the Casting session.')
  await runDataOperation('void-casting-session', async () => {
    await pb.collection('casting_sessions').update(sessionId, { voided: true, void_reason: clean })
  })
}

export async function restoreCastingSession(sessionId: string): Promise<void> {
  await runDataOperation('restore-casting-session', async () => {
    const batch = pb.createBatch()
    batch.collection('casting_sessions').update(sessionId, { voided: false, void_reason: '', voided_at: '' })
    await batch.send().catch(rethrowCastingBatchError)
  })
}

export async function loadLatestCastingDefaults(): Promise<{
  coalKg: number; coalRate: number; workerSalary: number; materialRates: Record<string, number>
  coalPerWireKg?: number; workerPerWireKg?: number
}> {
  // Older Windows schemas don't have a created field on casting_sessions.
  const { items: [latest] } = await pb.collection('casting_sessions').getList<PBRecord>(1, 1, { sort: '-date,-id', filter: 'voided = false' })
  if (!latest) return { coalKg: 0, coalRate: 0, workerSalary: 0, materialRates: {} }

  const batches = await listAllPaged('casting_batches', { filter: `session = "${latest.id}"`, sort: 'batch_number,id' })
  const batchOrder = new Map(batches.map((batch, index) => [batch.id, index]))
  const inputs = batches.length
    ? (await Promise.all(chunk(batches.map(({ id }) => id), 30).map((ids) =>
        listAllPaged('casting_batch_inputs', { filter: ids.map((id) => `batch = "${id}"`).join(' || '), sort: 'id', expand: 'shared_material' }),
      ))).flat().sort((a, b) => (batchOrder.get(String(a.batch)) ?? 0) - (batchOrder.get(String(b.batch)) ?? 0))
    : await listAllPaged('casting_inputs', { filter: `session = "${latest.id}"`, sort: 'id', expand: 'shared_material' })

  const materialRates: Record<string, number> = Object.create(null)
  for (const row of inputs) {
    const name = itemNameKey(mapInput(row).catalogName ?? String(row.material_name ?? ''))
    const rate = num(row.rate)
    if (name && rate > 0) materialRates[name] = rate
  }
  const coalKg = num(latest.coal_kg)
  const coalRate = num(latest.coal_rate)
  const workerSalary = num(latest.worker_salary)
  const wire = num(latest.total_wire_out) || num(latest.wire_out)
  const coalPerWireKg = wire > 0 && coalKg * coalRate > 0 ? (coalKg * coalRate) / wire : num(latest.coal_cost_per_kg)
  const workerPerWireKg = wire > 0 && workerSalary > 0 ? workerSalary / wire : num(latest.worker_cost_per_kg)
  return { coalKg, coalRate, workerSalary, materialRates,
    ...(coalPerWireKg > 0 ? { coalPerWireKg } : {}),
    ...(workerPerWireKg > 0 ? { workerPerWireKg } : {}),
  }
}

export async function loadMarketRateForDate(dateIso: string): Promise<{ rate: number; rateDate: string } | null> {
  try {
    const exact = await pb.collection('brass_rates').getFirstListItem(`date = "${dateIso}"`)
    const exactRate = num(exact.vilaity)
    if (exactRate > 0) return { rate: exactRate, rateDate: String(exact.date ?? dateIso) }
  } catch {
    // fallback below
  }
  try {
    const page = await pb.collection('brass_rates').getList(1, 1, {
      filter: `date <= "${dateIso}"`,
      sort: '-date,-updated',
    })
    const row = page.items[0] as PBRecord | undefined
    if (!row) return null
    const rate = num(row.vilaity)
    if (!(rate > 0)) return null
    return { rate, rateDate: String(row.date ?? '') }
  } catch {
    return null
  }
}

export async function loadMonthlyAverageMarketRate(monthPrefix: string): Promise<number | null> {
  try {
    const rows = await listAllPaged('brass_rates', {
      filter: `date ~ "${monthPrefix}"`,
      sort: '-date',
    })
    let sum = 0
    let count = 0
    for (const row of rows) {
      const v = num(row.vilaity)
      if (v > 0) {
        sum += v
        count += 1
      }
    }
    if (count === 0) return null
    return sum / count
  } catch {
    return null
  }
}
