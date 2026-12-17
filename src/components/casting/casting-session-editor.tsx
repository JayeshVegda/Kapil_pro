import { inputClass as baseInputClass } from '@/components/ui/form-control-classes'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Plus, Trash2 } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toUserMessage } from '@/app/errors'
import { AppError } from '@/app/errors'
import { generatePurchaseRecordId } from '@/data/confirmed-write'
import { loadCastingMaterials, loadCastingSessions, loadLatestCastingDefaults, loadMarketRateForDate, normalizeBatchesForSave, saveCastingSession, updateCastingSession, updateCastingSessionHeader, type SaveCastingSessionPayload } from '@/data/casting'
import { purchaseBillsQueryOptions } from '@/data/purchase-queries'
import { buildCastingRateBook, suggestCastingRates, type CastingRateSuggestion } from '@/domain/casting-purchase-rates'
import { CastingSourceDialog } from '@/components/casting/casting-stock-dialogs'
import { castingStockKey, loadCastingStock } from '@/data/casting-stock'
import { splitCastingSources, type CastingStockSource } from '@/domain/casting-stock'
import { CastingTicket } from '@/components/casting/casting-ticket'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import type { CastingSessionWithInputs } from '@/domain/casting-types'
import { loadCastingSessionDraft } from '@/data/casting-session-drafts'
import { matchCastingMaterial } from '@/domain/casting-session-draft'
import { itemNameKey } from '@/domain/purchase-item-name'
import { Panel } from '@/components/ui/panel'
import { buttonClass } from '@/components/ui/form-control-classes'
import { calculateCastingCost, calculateCastingReadyEstimate, castingOverheadPreview, castingReadyKeys, normalizeCastingReadyOverrides, type CastingBatchCostInput, type CastingReadyKey, type CastingReadyOverrides } from '@/domain/casting-calculations'
import { formatFullDate, getLocalIsoDate } from '@/lib/date'
import { formatInrInteger } from '@/lib/inr-format'
import { CASTING_WORKING_DRAFT_KEY, parseCastingWorkingDraft, type CastingWorkingDraft } from '@/domain/casting-working-draft'

const DEFAULT_MATERIALS = ['Brass', 'Pata', 'Aux Chol', 'Zinc', 'Lead']
const DEFAULT_BATCH_COUNT = 4
const readyLabels: Record<CastingReadyKey, string> = {
  metal: 'Base Metal Cost / kg', brass: 'Chitty Brass rate / kg', baravo: 'Baravo · 7% × 2',
  coal: 'Coal / wire kg × 2', worker: 'Worker / wire kg × 2',
}

type MaterialRow = {
  id: string
  materialId?: string
  ownerBatch?: number
  name: string
  rate?: number
  qtyByBatch: number[]
  stockSources?: CastingStockSource[]
}

function emptyRows(): MaterialRow[] {
  return DEFAULT_MATERIALS.map((name) => ({
    id: name.toLowerCase().replace(/\s+/g, '-'),
    name,
    qtyByBatch: Array(DEFAULT_BATCH_COUNT).fill(0),
  }))
}

function evaluateArithmetic(expr: string): number {
  let pos = 0
  const parseExpr = (): number => {
    let val = parseTerm()
    while (pos < expr.length && (expr[pos] === '+' || expr[pos] === '-')) {
      const op = expr[pos++]
      const rhs = parseTerm()
      val = op === '+' ? val + rhs : val - rhs
    }
    return val
  }
  const parseTerm = (): number => {
    let val = parseFactor()
    while (pos < expr.length && (expr[pos] === '*' || expr[pos] === '/')) {
      const op = expr[pos++]
      const rhs = parseFactor()
      val = op === '*' ? val * rhs : val / rhs
    }
    return val
  }
  const parseFactor = (): number => {
    if (expr[pos] === '+') { pos++; return parseFactor() }
    if (expr[pos] === '-') { pos++; return -parseFactor() }
    if (expr[pos] === '(') {
      pos++
      const val = parseExpr()
      if (expr[pos] !== ')') return Number.NaN
      pos++
      return val
    }
    const start = pos
    while (pos < expr.length && ((expr[pos] >= '0' && expr[pos] <= '9') || expr[pos] === '.')) pos++
    if (pos === start) return Number.NaN
    return Number(expr.slice(start, pos))
  }
  const result = parseExpr()
  return pos === expr.length ? result : Number.NaN
}

// Utility to parse arithmetic expressions like "20+20"
function parseExpression(val: string | number): number | undefined {
  if (typeof val === 'number') return val
  const clean = String(val ?? '').replace(/\s+/g, '')
  if (!clean) return 0
  if (/^[0-9.+\-*/()]+$/.test(clean)) {
    const result = evaluateArithmetic(clean)
    if (Number.isFinite(result) && result >= 0) return result
  }
  const parsed = Number(clean)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined
}

const WorkingMathContext = createContext<{ values: Record<string, string>; change: (key: string, text?: string) => void } | null>(null)

type MathInputProps = {
  value: number
  onChange: (val: number) => void
  className?: string
  placeholder?: string
  draftKey?: string
}

function MathInput({ value, onChange, className, placeholder, draftKey }: MathInputProps) {
  const working = useContext(WorkingMathContext)
  const [tempValue, setTempValue] = useState<string>()
  const cached = draftKey && working ? working.values[draftKey] : tempValue

  const handleBlur = () => {
    if (cached !== undefined) {
      const parsed = parseExpression(cached)
      if (parsed === undefined && draftKey && working) return
      onChange(parsed ?? 0)
    }
    if (draftKey && working) working.change(draftKey)
    else setTempValue(undefined)
  }

  return (
    <input
      type="text"
      className={className}
      value={cached ?? (value ? String(value) : '')}
      onChange={(e) => {
        const next = e.target.value
        if (!draftKey || !working) { setTempValue(next); return }
        working.change(draftKey, next)
        const parsed = parseExpression(next)
        if (parsed !== undefined) onChange(parsed)
      }}
      onBlur={handleBlur}
      placeholder={placeholder}
    />
  )
}

function storedBatches(session?: CastingSessionWithInputs): CastingBatchCostInput[] {
  if (!session) return []
  return session.batches.length ? session.batches : [{
    batchNumber: 1, wireOut: session.wireOut, mel: session.wastage, inputs: session.inputs,
  }]
}

export function CastingSessionEditor({ draftId, initialSession, onSaved }: {
  draftId?: string
  initialSession?: CastingSessionWithInputs
  onSaved?: () => void
}) {
  const queryClient = useQueryClient()
  const initialBatches = useMemo(() => storedBatches(initialSession), [initialSession])
  const storedShape = useMemo(() => normalizeBatchesForSave({ date: '', note: '', batches: initialBatches }), [initialBatches])
  const editing = Boolean(initialSession)
  const combinedRuns = initialBatches.length === 1 && (initialSession?.unit ?? 0) > 1 ? initialSession?.unit : undefined
  const keepWorkingDraft = !editing && !draftId
  const [restored] = useState(() => {
    if (!keepWorkingDraft) return null
    try { return parseCastingWorkingDraft(window.localStorage.getItem(CASTING_WORKING_DRAFT_KEY)) } catch { return null }
  })
  const [sourceRowId, setSourceRowId] = useState('')
  const stockQuery = useQuery({ queryKey: castingStockKey, queryFn: loadCastingStock, enabled: Boolean(sourceRowId) })
  const [preview, setPreview] = useState<{ ticket: CastingSessionWithInputs; payload: SaveCastingSessionPayload } | null>(null)
  const [batchNumbers, setBatchNumbers] = useState(() => restored?.batchNumbers ?? (initialBatches.length ? initialBatches.map((batch) => batch.batchNumber) : Array.from({ length: DEFAULT_BATCH_COUNT }, (_, i) => i + 1)))
  const today = useMemo(() => getLocalIsoDate(), [])
  const [date, setDate] = useState(restored?.date ?? initialSession?.date ?? today)
  const purchaseHistory = useQuery(purchaseBillsQueryOptions())
  const castingHistory = useQuery({ queryKey: ['casting-sessions'], queryFn: () => loadCastingSessions() })
  const rateBook = useMemo(() => purchaseHistory.data && castingHistory.data
    ? buildCastingRateBook(purchaseHistory.data, castingHistory.data, date, initialSession?.id)
    : undefined, [castingHistory.data, date, initialSession?.id, purchaseHistory.data])
  const [coalKgOverride, setCoalKg] = useState(restored?.coalKg ?? initialSession?.coalKg)
  const [coalRateOverride, setCoalRate] = useState(restored?.coalRate ?? initialSession?.coalRate)
  const [workerSalaryOverride, setWorkerSalary] = useState(restored?.workerSalary ?? initialSession?.workerSalary)
  const [note, setNote] = useState(restored?.note ?? initialSession?.note ?? '')
  const [readyEdits, setReadyEdits] = useState<Partial<Record<CastingReadyKey, string>>>(() =>
    restored?.readyEdits ?? Object.fromEntries(Object.entries(normalizeCastingReadyOverrides(initialSession?.readyCostOverrides)).map(([key, value]) => [key, String(value)])))
  const [baseRows, setRows] = useState<MaterialRow[]>(() => restored?.rows ?? (editing ? initialBatches.flatMap((batch, i) =>
    batch.inputs.map((input) => ({
      id: crypto.randomUUID(), name: input.materialName, materialId: input.materialId, rate: input.rate, stockSources: input.stockSources, ownerBatch: batch.batchNumber,
      qtyByBatch: initialBatches.map((_, j) => i === j ? input.qty : 0),
    })),
  ) : emptyRows()))
  const [wireOutByBatch, setWireOutByBatch] = useState(() => restored?.wireOut ?? (editing ? initialBatches.map((b) => b.wireOut) : Array<number>(DEFAULT_BATCH_COUNT).fill(0)))
  const [melByBatch, setMelByBatch] = useState(() => restored?.mel ?? (editing ? initialBatches.map((b) => b.mel) : Array<number>(DEFAULT_BATCH_COUNT).fill(0)))
  const [mathText, setMathText] = useState<Record<string, string>>(() => restored?.mathText ?? {})
  const [storageFailed, setStorageFailed] = useState(false)
  const [showRestored, setShowRestored] = useState(Boolean(restored))
  const hasWorkingSnapshot = useRef(Boolean(restored))
  const [statusText, setStatusText] = useState('')
  const [draftSaved, setDraftSaved] = useState(false)
  const [convertedSessionId, setConvertedSessionId] = useState('')
  const draftAppliedRef = useRef('')

  useEffect(() => {
    if (!keepWorkingDraft) return
    const dirty = date !== getLocalIsoDate() || Boolean(note) || coalKgOverride !== undefined || coalRateOverride !== undefined ||
      workerSalaryOverride !== undefined || batchNumbers.length !== DEFAULT_BATCH_COUNT ||
      batchNumbers.some((number, index) => number !== index + 1) ||
      baseRows.some((row) => row.rate !== undefined || row.qtyByBatch.some(Boolean) || row.stockSources !== undefined) ||
      wireOutByBatch.some(Boolean) || melByBatch.some(Boolean) || Object.keys(readyEdits).length > 0 || Object.keys(mathText).length > 0
    if (!dirty) {
      if (hasWorkingSnapshot.current) {
        try {
          window.localStorage.removeItem(CASTING_WORKING_DRAFT_KEY)
          hasWorkingSnapshot.current = false
          setStorageFailed(false)
        } catch { setStorageFailed(true) }
      }
      return
    }
    const working: CastingWorkingDraft = {
      date, note, coalKg: coalKgOverride, coalRate: coalRateOverride, workerSalary: workerSalaryOverride,
      batchNumbers, rows: baseRows, wireOut: wireOutByBatch, mel: melByBatch, readyEdits, mathText,
    }
    try {
      window.localStorage.setItem(CASTING_WORKING_DRAFT_KEY, JSON.stringify(working))
      hasWorkingSnapshot.current = true
      setStorageFailed(false)
    }
    catch { setStorageFailed(true) }
  }, [keepWorkingDraft, date, note, coalKgOverride, coalRateOverride, workerSalaryOverride, batchNumbers, baseRows, wireOutByBatch, melByBatch, readyEdits, mathText])

  function changeWorkingMath(key: string, text?: string) {
    setMathText((prev) => {
      if (text !== undefined) return { ...prev, [key]: text }
      if (!(key in prev)) return prev
      const next = { ...prev }; delete next[key]; return next
    })
  }

  const draftQuery = useQuery({ queryKey: ['casting-session-draft', draftId], queryFn: () => loadCastingSessionDraft(draftId!), enabled: Boolean(draftId), refetchOnWindowFocus: true })
  const materialsQuery = useQuery({ queryKey: ['casting-materials'], queryFn: loadCastingMaterials })

  useEffect(() => {
    if (!draftId || !draftQuery.data || !materialsQuery.data || draftAppliedRef.current === draftId) return
    const draft = draftQuery.data
    if (draft.status !== 'pending_review' || draft.parsed.kind !== 'valid') return
    const p = draft.parsed
    const count = p.batches.length
    const mappedRows: MaterialRow[] = p.batches.flatMap((batch, batchIndex) => batch.inputs.map((input) => {
      const material = matchCastingMaterial(input.materialName, input.materialId, materialsQuery.data)
      const quantities = Array(count).fill(0) as number[]
      quantities[batchIndex] = input.qty
      return { id: crypto.randomUUID(), materialId: material?.id ?? '', name: material?.name ?? input.materialName, rate: input.rate, qtyByBatch: quantities }
    }))
    setDate(p.value.date)
    setCoalKg(p.coalKg)
    setCoalRate(p.coalRate)
    setWorkerSalary(p.workerSalary)
    setNote(p.value.note ?? '')
    setRows(mappedRows)
    setBatchNumbers(p.batches.map((_, i) => i + 1))
    setWireOutByBatch(p.batches.map((batch) => batch.wireOut))
    setMelByBatch(p.batches.map((batch) => batch.mel))
    draftAppliedRef.current = draftId
  }, [draftId, draftQuery.data, materialsQuery.data])

  const defaultsQuery = useQuery({
    queryKey: ['latest-casting-defaults'],
    queryFn: loadLatestCastingDefaults,
    enabled: !draftId && !editing,
    staleTime: 0,
  })

  const marketRateQuery = useQuery({
    queryKey: ['casting-market-rate', date],
    queryFn: () => loadMarketRateForDate(date),
    staleTime: 60_000,
  })

  // Keep defaults separate from inputs so loading or refreshing can't overwrite edits.
  const defaults = draftId || editing ? undefined : defaultsQuery.data
  const coalKg = coalKgOverride ?? defaults?.coalKg ?? 0
  const coalRate = coalRateOverride ?? defaults?.coalRate ?? 0
  const workerSalary = workerSalaryOverride ?? defaults?.workerSalary ?? 0
  const rows = useMemo(() => {
    const visible = baseRows.flatMap((row) => {
      const material = editing ? null : matchCastingMaterial(row.name, row.materialId, materialsQuery.data ?? [])
      const defaultPlaceholder = DEFAULT_MATERIALS.some((name) => itemNameKey(name) === row.id) || row.id === 'merobal'
      if (!editing && materialsQuery.data && !material && defaultPlaceholder && !row.qtyByBatch.some(Boolean)) return []
      return [{ ...row, name: material?.name ?? row.name, materialId: material?.id ?? row.materialId }]
    })
    const suggestions = rateBook && suggestCastingRates(rateBook, visible.map((row) => ({ materialId: row.materialId, quantities: row.qtyByBatch })))
    return visible.map((row, index) => ({
      ...row,
      rate: row.rate ?? (suggestions?.[index]?.rateMilli ?? 0) / 1000,
      rateSuggestion: suggestions?.[index],
    }))
  }, [baseRows, editing, materialsQuery.data, rateBook])

  const batchCount = wireOutByBatch.length
  const batches = useMemo<CastingBatchCostInput[]>(() => {
    const rowSources = rows.map((row) => row.stockSources ? splitCastingSources(row.stockSources, row.qtyByBatch) : undefined)
    return Array.from({ length: batchCount }, (_, batchIndex) => ({
      batchNumber: batchNumbers[batchIndex] ?? batchIndex + 1,
      wireOut: wireOutByBatch[batchIndex] ?? 0,
      mel: melByBatch[batchIndex] ?? 0,
      inputs: rows
        .map((row, rowIndex) => ({
          stockSources: rowSources[rowIndex]?.[batchIndex],
          materialId: row.materialId,
          materialName: row.name.trim(),
          qty: row.qtyByBatch[batchIndex] ?? 0,
          rate: row.rate,
        }))
        .filter((row) => row.materialName && row.qty > 0 && row.rate > 0),
    }))
  }, [batchCount, batchNumbers, melByBatch, rows, wireOutByBatch])

  const cost = useMemo(
    () =>
      calculateCastingCost({
        batches,
        coalKg,
        coalRate,
        workerSalary,
      }),
    [batches, coalKg, coalRate, workerSalary],
  )
  const readyOverrides = useMemo(() => {
    const values: CastingReadyOverrides = {}
    for (const key of castingReadyKeys) {
      const value = readyEdits[key]
      if (value !== undefined && value !== '' && value !== '.') values[key] = Number(value)
    }
    return normalizeCastingReadyOverrides(values)
  }, [readyEdits])
  const coalPreview = castingOverheadPreview(cost.coalCostPerKg, cost.totalWireOut, defaults?.coalPerWireKg, coalKgOverride === 0 || coalRateOverride === 0)
  const workerPreview = castingOverheadPreview(cost.workerCostPerKg, cost.totalWireOut, defaults?.workerPerWireKg, workerSalaryOverride === 0)
  const ready = calculateCastingReadyEstimate({
    ...cost, coalCostPerKg: coalPreview.rate ?? 0, workerCostPerKg: workerPreview.rate ?? 0,
  }, readyOverrides)
  const hasReadyEdits = Object.keys(readyEdits).length > 0

  function editReadyRate(key: CastingReadyKey, value: string) {
    if (!/^\d{0,9}(?:\.\d{0,2})?$/.test(value)) return
    setReadyEdits((previous) => ({ ...previous, [key]: value }))
  }

  function resetReadyRate(key: CastingReadyKey) {
    setReadyEdits((previous) => {
      const next = { ...previous }
      delete next[key]
      return next
    })
  }

  function validatedPayload() {
    for (const row of rows) {
      const allocated = row.stockSources?.reduce((sum, source) => sum + source.grams, 0) ?? 0
      const charge = row.qtyByBatch.reduce((sum, qty) => sum + Math.round(qty * 1000), 0)
      if (allocated > charge) throw new Error(`Review the source quantities for ${row.name}. Allocated weight exceeds the charge.`)
    }
    if (!date) throw new Error('Date is required.')
    if (batches.some((batch) => batch.wireOut < 0 || batch.mel < 0)) throw new Error('Wire out and Mel cannot be negative.')
    if (keepWorkingDraft && Object.values(mathText).some((text) => parseExpression(text) === undefined)) {
      throw new Error('Finish or correct the calculation in each furnace input before previewing.')
    }
    if (rows.some((row) => row.qtyByBatch.some((qty) => qty > 0) && (!row.name.trim() || row.rate <= 0))) {
      throw new Error('Every material with a quantity needs a name and a positive rate.')
    }
    if (!batches.some((batch) => batch.inputs.length > 0)) throw new Error('Enter at least one material quantity and rate.')
    if (!(cost.totalWireOut > 0)) throw new Error('Enter wire out for at least one batch.')
    if (draftId && (draftSaved || draftQuery.data?.status !== 'pending_review' || draftQuery.data.parsed.kind !== 'valid')) throw new Error('This draft is invalid or was already processed.')
    if (draftId && batches.some((batch) => batch.inputs.some((input) => !input.materialId))) throw new Error('Match every draft input to a Casting material.')
    return { draftId, requestId: !initialSession && !draftId ? generatePurchaseRecordId() : undefined, date, coalKg, coalRate, workerSalary, note, batches, readyCostOverrides: readyOverrides }
  }

  function openPreview() {
    try {
      const payload = validatedPayload()
      const normalized = normalizeBatchesForSave(payload)
      const formula = initialSession?.costFormulaVersion ?? 2
      const calculated = calculateCastingCost({ ...payload, batches: normalized, formulaVersion: formula })
      const previewBatches = normalized.map((batch) => ({
        ...batch, id: String(batch.batchNumber), sessionId: 'preview',
        inputs: batch.inputs.map((row, i) => ({
          ...row, id: `${batch.batchNumber}-${i}`, sessionId: 'preview', amount: row.qty * row.rate,
        })),
      }))
      setStatusText('')
      setPreview({ payload, ticket: {
        id: 'preview', date, note, coalKg, coalRate, workerSalary, costFormulaVersion: formula, readyCostOverrides: readyOverrides,
        createdAt: '', updatedAt: '', cholIn: initialSession?.cholIn ?? 0, unit: combinedRuns ?? normalized.length,
        totalWireOut: calculated.totalWireOut, wireOut: calculated.totalWireOut,
        wastage: calculated.totalMel, totalMel: calculated.totalMel, costPerKg: calculated.finalCastingCostPerKg,
        metalCostPerKg: calculated.metalCostPerKg, coalCostPerKg: calculated.coalCostPerKg,
        workerCostPerKg: calculated.workerCostPerKg, finalProductCostPerKg: calculated.finalProductCostPerKg,
        totalInputCost: calculated.totalInputCost, totalInputKg: calculated.totalInputKg,
        batches: previewBatches, inputs: previewBatches.flatMap((batch) => batch.inputs),
      } })
    } catch (error) {
      setStatusText(toUserMessage(error))
    }
  }

  const saveMutation = useMutation({
    mutationFn: async (payload: SaveCastingSessionPayload) => {
      if (draftId && (draftSaved || draftQuery.data?.status !== 'pending_review')) throw new Error('This draft was already processed.')
      if (!initialSession) return saveCastingSession(payload)
      const headerOnly = payload.coalKg === initialSession.coalKg && payload.coalRate === initialSession.coalRate && payload.workerSalary === initialSession.workerSalary &&
        JSON.stringify(normalizeBatchesForSave(payload)) === JSON.stringify(storedShape)
      const readyChanged = JSON.stringify(normalizeCastingReadyOverrides(payload.readyCostOverrides)) !== JSON.stringify(normalizeCastingReadyOverrides(initialSession.readyCostOverrides))
      if (headerOnly) await updateCastingSessionHeader(initialSession.id, { date: payload.date, note: payload.note, readyCostOverrides: readyChanged ? payload.readyCostOverrides : undefined })
      else await updateCastingSession(initialSession.id, payload)
    },
    onSuccess: async () => {
      setPreview(null)
      setStatusText(editing ? 'Casting session updated.' : 'Casting session saved.')
      if (draftId) {
        setDraftSaved(true)
        void queryClient.invalidateQueries({ queryKey: ['casting-session-draft', draftId] })
        void queryClient.invalidateQueries({ queryKey: ['casting-session-drafts'] })
        void queryClient.invalidateQueries({ queryKey: ['casting-session-drafts-count'] })
      }
      if (!editing) resetForm()
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['casting-sessions'] }),
        queryClient.invalidateQueries({ queryKey: ['casting-log'] }),
        ...['casting-sessions-all', 'casting-report', 'calendar-casting', 'company-report-casting-data', 'casting-session-link']
          .map((key) => queryClient.invalidateQueries({ queryKey: [key] })),
        queryClient.invalidateQueries({ queryKey: ['latest-casting-defaults'] }),
        queryClient.invalidateQueries({ queryKey: castingStockKey }),
      ])
      onSaved?.()
    },
    onError: (err) => {
      if (err instanceof AppError && err.code === 'CONFLICT' && err.details && typeof err.details === 'object' && 'sessionId' in err.details) setConvertedSessionId(String(err.details.sessionId))
      setStatusText(toUserMessage(err))
    },
  })

  function resetForm() {
    if (keepWorkingDraft) {
      try {
        window.localStorage.removeItem(CASTING_WORKING_DRAFT_KEY)
        hasWorkingSnapshot.current = false
        setStorageFailed(false)
      }
      catch { setStorageFailed(true) }
    }
    setShowRestored(false)
    setMathText({})
    setReadyEdits({})
    setDate(getLocalIsoDate())
    setCoalKg(undefined)
    setCoalRate(undefined)
    setWorkerSalary(undefined)
    setNote('')
    setRows(emptyRows())
    setBatchNumbers(Array.from({ length: DEFAULT_BATCH_COUNT }, (_, i) => i + 1))
    setWireOutByBatch(Array(DEFAULT_BATCH_COUNT).fill(0))
    setMelByBatch(Array(DEFAULT_BATCH_COUNT).fill(0))
  }

  function addBatch() {
    setBatchNumbers((prev) => [...prev, Math.max(0, ...prev) + 1])
    setRows((prev) => prev.map((row) => ({ ...row, qtyByBatch: [...row.qtyByBatch, 0] })))
    setWireOutByBatch((prev) => [...prev, 0])
    setMelByBatch((prev) => [...prev, 0])
  }

  function removeBatch(batchIndex: number) {
    if (batchCount <= 1) return
    const number = batchNumbers[batchIndex]
    setMathText((prev) => Object.fromEntries(Object.entries(prev).filter(([key]) => !key.endsWith(`|batch-${number}`))))
    setBatchNumbers((prev) => prev.filter((_, i) => i !== batchIndex))
    setRows((prev) => prev.filter((row) => row.ownerBatch !== batchNumbers[batchIndex]).map((row) => ({ ...row, qtyByBatch: row.qtyByBatch.filter((_, idx) => idx !== batchIndex) })))
    setWireOutByBatch((prev) => prev.filter((_, idx) => idx !== batchIndex))
    setMelByBatch((prev) => prev.filter((_, idx) => idx !== batchIndex))
  }

  function setMaterial(rowId: string, materialId: string) {
    const material = materialsQuery.data?.find((entry) => entry.id === materialId)
    setRows((previous) => previous.map((row) => row.id === rowId ? {
      ...row, materialId: material?.id, name: material?.name ?? '', stockSources: undefined,
    } : row))
  }

  function updateQty(rowId: string, batchIndex: number, value: number) {
    setRows((prev) =>
      prev.map((row) => {
        if (row.id !== rowId) return row
        const qtyByBatch = [...row.qtyByBatch]
        qtyByBatch[batchIndex] = value
        return { ...row, qtyByBatch }
      }),
    )
  }

  function updateRate(rowId: string, value: number) {
    setRows((prev) => prev.map((row) => (row.id === rowId ? { ...row, rate: value } : row)))
  }

  const selectedSourceRow = rows.find((row) => row.id === sourceRowId)
  const ownRecordedSources = initialSession?.inputs.flatMap((row) => row.stockSources ?? []) ?? []
  const otherDraftSources = rows.filter((row) => row.id !== sourceRowId).flatMap((row) => row.stockSources ?? [])
  const stockForRow = stockQuery.data && {
    ...stockQuery.data,
    lots: stockQuery.data.lots.map((lot) => ({
      ...lot,
      usedGrams: lot.usedGrams
        - ownRecordedSources.filter((source) => source.lotId === lot.id).reduce((sum, source) => sum + source.grams, 0)
        + otherDraftSources.filter((source) => source.lotId === lot.id).reduce((sum, source) => sum + source.grams, 0),
    })),
  }

  function rateHint(row: MaterialRow & { rateSuggestion?: CastingRateSuggestion }) {
    const suggestion = row.rateSuggestion
    if (!suggestion) return null
    const rate = suggestion.rateMilli
    const first = suggestion.purchases[0]
    const count = new Set(suggestion.purchases.map((receipt) => receipt.inwardNo)).size
    const billCount = `${count} ${count === 1 ? 'bill' : 'bills'}`
    const basis = !first ? 'Last casting' : suggestion.lastRate ? `${billCount} + log`
      : count === 1 ? formatRateDate(first.date) : billCount
    return <div className="pb-1 text-left text-xs leading-snug text-muted-foreground">
      {rate !== undefined ? <details>
        <summary className="cursor-pointer whitespace-nowrap font-medium tabular-nums text-primary">
          {(rate / 1000).toFixed(2)} | {basis}
        </summary>
        <ul className="min-w-36 space-y-2 rounded border border-border bg-card p-2">
          {suggestion.purchases.map((receipt) => <li key={receipt.lineId} className="tabular-nums" title={receipt.inwardNo}>
            <span className="block font-medium text-foreground">Bill {shortInwardNumber(receipt.inwardNo)}{receipt.supplierName && ` (${receipt.supplierName})`}</span>
            <span className="block">{compactKg(receipt.remainingGrams)} left</span>
            {count > 1 && <span className="block">{compactKg(receipt.grams)} used at {(receipt.rateMilli / 1000).toFixed(2)}</span>}
          </li>)}
          {suggestion.lastRate && <li>{compactKg(suggestion.unmatchedGrams)} at last casting rate · {formatRateDate(suggestion.lastRate.date)}</li>}
        </ul>
      </details> : <span>Enter a rate</span>}
      {suggestion.unmatchedGrams > 0 && <span className="block">{compactKg(suggestion.unmatchedGrams)} unmatched</span>}
      {rate !== undefined && row.rate !== rate / 1000 && <button type="button" className="text-primary underline"
        onClick={() => setRows((current) => current.map((item) => item.id === row.id ? { ...item, rate: undefined } : item))}>Use { (rate / 1000).toFixed(2) }</button>}
    </div>
  }

  function sourceButton(row: MaterialRow) {
    if (!row.stockSources?.length) return null
    const total = row.qtyByBatch.reduce((sum, qty) => sum + qty, 0)
    const allocated = (row.stockSources ?? []).reduce((sum, source) => sum + source.grams, 0) / 1000
    return <button type="button" className="mt-1 block text-left text-xs text-primary underline" onClick={() => setSourceRowId(row.id)}
      disabled={!row.name || !(total > 0)}>
      {allocated > 0 ? `Sources · ${allocated.toFixed(3)} kg` : row.stockSources ? 'Source · Unallocated' : 'Choose source'}
    </button>
  }

  function updateVector(setter: (fn: (prev: number[]) => number[]) => void, index: number, value: number) {
    setter((prev) => {
      const next = [...prev]
      next[index] = value
      return next
    })
  }

  const helperStatus = statusText || (saveMutation.isPending ? 'Saving...' : '')

  return (<WorkingMathContext.Provider value={keepWorkingDraft ? { values: mathText, change: changeWorkingMath } : null}>
    <div className="w-full space-y-5 px-3 pb-8 pt-3 sm:px-4 lg:px-6">
      {draftId && <Panel className="border-blue-200 bg-blue-50 text-sm text-slate-900">{draftQuery.isLoading ? 'Loading Casting draft…' : draftQuery.data?.parsed.kind === 'invalid' ? `Invalid draft — editor unavailable: ${draftQuery.data.parsed.issues.join('; ')}` : draftQuery.data?.status !== 'pending_review' || draftSaved ? 'This draft has already been processed.' : 'Muse Casting draft · Review materials, weights and costs before saving.'}{convertedSessionId && <a className="ml-2 font-semibold underline" href="/casting/log">View saved session in Casting Logs</a>}</Panel>}
      {keepWorkingDraft && (storageFailed || showRestored) && <p role={storageFailed ? 'alert' : 'status'} className="rounded-lg border bg-slate-50 px-3 py-2 text-xs text-slate-700">
        {storageFailed ? 'Browser storage is unavailable. Keep this page open until you finish.' : 'Unfinished casting session restored from this browser.'}
      </p>}
      {helperStatus ? (
        <div className="rounded-lg bg-blue-50 border border-blue-200 px-4 py-2.5 text-xs font-semibold text-blue-700" role="status" aria-live="polite">
          {helperStatus}
        </div>
      ) : null}
      {!editing && !draftId && defaultsQuery.isError && !defaults && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900" role="status">
          Couldn’t load values from the last casting log. You can enter them manually.
        </p>
      )}

      {/* Section 1: Session Parameters */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3.5">Session Parameters</h3>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <Field label="Date">
            <input className={inputClass} type="date" value={date} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Coal Consumed (kg)">
            <MathInput draftKey="coal-weight" className={inputClass} placeholder="0.00" value={coalKg} onChange={setCoalKg} />
          </Field>
          <Field label="Coal Rate (₹/kg)">
            <MathInput draftKey="coal-rate" className={inputClass} placeholder="0.00" value={coalRate} onChange={setCoalRate} />
          </Field>
          <Field label="Worker Wages (₹)">
            <MathInput draftKey="worker-salary" className={inputClass} placeholder="0" value={workerSalary} onChange={setWorkerSalary} />
          </Field>
          <Field label="Remarks / Note">
            <input className={inputClass} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional notes" />
          </Field>
        </div>
      </section>

      {(purchaseHistory.isError || castingHistory.isError) && <p role="status" className="text-xs text-muted-foreground">Purchase-based suggestions could not load. You can still enter your own rates.</p>}

      {materialsQuery.isError && <div className="flex items-center gap-2 text-sm text-destructive" role="alert">
        Materials could not load.
        <button type="button" className={buttonClass('secondary')} onClick={() => void materialsQuery.refetch()}>Retry</button>
      </div>}

      {/* Section 2: Batch Intake Table */}
      <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Batch Intake Grid</h3>
          </div>
          <div className="flex items-center gap-2">
            {!editing && <button type="button" className={buttonClass('secondary')} onClick={() => setRows((current) => [...current, { id: crypto.randomUUID(), materialId: '', name: '', qtyByBatch: Array(batchCount).fill(0) }])}><Plus size={14} /> Add material</button>}
            {!combinedRuns && <button type="button" className={buttonClass('secondary')} onClick={addBatch}><Plus size={14} /> Add Batch run</button>}
          </div>
        </div>
        {editing ? (
          <div className="space-y-3">
            {batchNumbers.map((batchNo, i) => (
              <section key={batchNo} aria-label={`Batch ${batchNo}`} className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/50 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-semibold text-slate-900">{combinedRuns ? `Combined details · ${combinedRuns} runs` : `Batch ${batchNo}`}</h4>
                  <div className="flex gap-2">
                    <button type="button" className={buttonClass('secondary')} onClick={() => setRows((current) => [...current, {
                      id: crypto.randomUUID(), name: '', ownerBatch: batchNo, qtyByBatch: Array<number>(batchCount).fill(0),
                    }])}><Plus size={14} /> Add material</button>
                    <button type="button" className={buttonClass('secondary')} disabled={batchCount <= 1} onClick={() => removeBatch(i)} aria-label={`Remove batch ${batchNo}`}><Trash2 size={14} /></button>
                  </div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <Field label="Wire out (kg)"><MathInput className={inputClass} value={wireOutByBatch[i]} onChange={(value) => updateVector(setWireOutByBatch, i, value)} /></Field>
                  <Field label="Wastage / Mel (kg)"><MathInput className={inputClass} value={melByBatch[i]} onChange={(value) => updateVector(setMelByBatch, i, value)} /></Field>
                </div>
                {rows.filter((row) => row.ownerBatch === batchNo).map((row) => (
                  <div key={row.id} className="grid items-end gap-2 rounded-lg border border-slate-200 bg-white p-2.5 sm:grid-cols-[2fr_1fr_1fr_1fr_auto]">
                    <Field label="Material"><select className={inputClass} value={row.materialId ?? ''} onChange={(e) => setMaterial(row.id, e.target.value)}>
                      {!materialsQuery.data?.some((entry) => entry.id === row.materialId) && <option value={row.materialId ?? ''}>{row.name || 'Select material'}</option>}
                      {(materialsQuery.data ?? []).filter((entry) => entry.isActive || entry.id === row.materialId).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                    </select></Field>
                    <Field label="Quantity (kg)"><MathInput className={inputClass} value={row.qtyByBatch[i] ?? 0} onChange={(value) => updateQty(row.id, i, value)} /></Field>
                    <Field label="Rate (₹/kg)"><MathInput className={inputClass} value={row.rate} onChange={(value) => updateRate(row.id, value)} />{rateHint(row)}{sourceButton(row)}</Field>
                    <div className="pb-2 text-xs tabular-nums"><span className="block text-slate-500">Amount</span><strong>{formatInrInteger((row.qtyByBatch[i] ?? 0) * row.rate)}</strong></div>
                    <button type="button" className={buttonClass('secondary')} aria-label={`Remove ${row.name || 'material'}`} onClick={() => setRows((current) => current.filter((entry) => entry.id !== row.id))}><Trash2 size={14} /></button>
                  </div>
                ))}
              </section>
            ))}
          </div>
        ) : <div className="overflow-x-auto rounded-lg">
          <table className="w-full min-w-[750px] text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500 text-xs font-bold uppercase tracking-wider text-left bg-slate-50/50">
                <th className="sticky left-0 bg-white px-3 py-2.5 text-left font-bold text-slate-600 w-36">Raw Material</th>
                {Array.from({ length: batchCount }, (_, idx) => (
                  <th key={idx} className="w-16 px-0.5 py-2.5 text-center font-bold text-slate-600">
                    <span className="inline-flex items-center justify-center gap-1">
                      <span className="text-[11px] tracking-tight bg-slate-100 px-1 py-0.5 rounded text-slate-500 uppercase font-semibold">B{idx + 1}</span>
                      <button type="button" className="rounded text-rose-500 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-30 transition" onClick={() => removeBatch(idx)} disabled={batchCount <= 1} aria-label={`Remove batch ${idx + 1}`}>
                        <Trash2 size={11} />
                      </button>
                    </span>
                  </th>
                ))}
                <th className="px-3 py-2.5 text-right font-bold text-slate-700 w-28">Total Weight</th>
                <th className="px-3 py-2.5 text-right font-bold text-slate-700 w-28">Rate / kg</th>
                <th className="px-3 py-2.5 text-right font-bold text-slate-900 w-32">Total Value</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((row) => {
                const totalKg = row.qtyByBatch.reduce((sum, qty) => sum + qty, 0)
                return (
                  <tr key={row.id} className="hover:bg-slate-50/30 transition text-slate-800">
                    <td className="sticky left-0 bg-white px-3 py-2.5 font-semibold text-slate-800 w-36"><div className="flex items-center gap-1"><select aria-label={`Material for ${row.name || 'new row'}`} className="max-w-36 rounded-md border border-slate-300 bg-white px-1 py-1 text-xs" value={row.materialId ?? ''} onChange={(event) => { const material = materialsQuery.data?.find((entry) => entry.id === event.target.value); setRows((current) => current.map((entry) => entry.id === row.id ? { ...entry, materialId: material?.id ?? '', name: material?.name ?? entry.name, stockSources: material?.name === entry.name ? entry.stockSources : undefined } : entry)) }}><option value="">{row.name || 'Select material'}</option>{(materialsQuery.data ?? []).filter((entry) => entry.isActive || entry.id === row.materialId).map((entry) => <option key={entry.id} value={entry.id}>{entry.name}</option>)}</select><button type="button" aria-label={`Remove ${row.name || 'material row'}`} onClick={() => setRows((current) => current.filter((entry) => entry.id !== row.id))} className="rounded p-1 text-rose-700"><Trash2 size={13} /></button></div></td>
                    {row.qtyByBatch.map((qty, idx) => (
                      <td key={`${row.id}-${idx}`} className="p-0 text-center w-16">
                        <MathInput draftKey={`qty|${row.id}|batch-${batchNumbers[idx]}`} className="w-full h-9 bg-transparent text-center font-mono px-1 outline-none transition focus:bg-slate-50/80" value={qty} onChange={(val) => updateQty(row.id, idx, val)} placeholder="—" />
                      </td>
                    ))}
                    <td className="px-3 py-2 text-right font-mono font-bold tabular-nums text-slate-900 bg-slate-50/30 w-28">{totalKg > 0 ? formatKg(totalKg) : '—'}</td>
                    <td className="p-0 text-right w-28">
                      <MathInput draftKey={`rate|${row.id}`} className="w-full h-9 bg-transparent text-right font-mono font-bold px-2 outline-none transition focus:bg-slate-50/80" value={row.rate} onChange={(val) => updateRate(row.id, val)} placeholder="—" />
                      <div className="px-2 pb-1">{rateHint(row)}{sourceButton(row)}</div>
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-extrabold tabular-nums text-slate-950 bg-slate-50/50 w-32">{totalKg * row.rate > 0 ? formatInrInteger(totalKg * row.rate) : '—'}</td>
                  </tr>
                )
              })}
              {/* Mel / Wastage Row */}
              <tr className="bg-amber-50/20 text-amber-900 border-t border-slate-200">
                <td className="sticky left-0 bg-amber-50/30 px-3 py-2.5 font-bold w-36">Furnace Wastage (Mel)</td>
                {melByBatch.map((qty, idx) => (
                  <td key={`mel-${idx}`} className="p-0 text-center w-16">
                    <MathInput draftKey={`mel|batch-${batchNumbers[idx]}`} className="w-full h-9 bg-transparent text-center font-mono px-1 outline-none transition focus:bg-amber-100/30" value={qty} onChange={(val) => updateVector(setMelByBatch, idx, val)} placeholder="—" />
                  </td>
                ))}
                <td className="px-3 py-2 text-right font-mono font-bold text-amber-900 bg-amber-50/40 w-28">{cost.totalMel > 0 ? formatKg(cost.totalMel) : '—'}</td>
                <td className="bg-slate-50/10 w-28" />
                <td className="bg-slate-50/10 w-32" />
              </tr>
              {/* Wire Out Row */}
              <tr className="bg-blue-50/20 text-blue-900">
                <td className="sticky left-0 bg-blue-50/30 px-3 py-2.5 font-bold w-36">Total Wire Out (Rod)</td>
                {wireOutByBatch.map((qty, idx) => (
                  <td key={`wire-${idx}`} className="p-0 text-center w-16">
                    <MathInput draftKey={`wire|batch-${batchNumbers[idx]}`} className="w-full h-9 bg-transparent text-center font-mono px-1 outline-none transition focus:bg-blue-100/30" value={qty} onChange={(val) => updateVector(setWireOutByBatch, idx, val)} placeholder="—" />
                  </td>
                ))}
                <td className="px-3 py-2 text-right font-mono font-bold text-blue-900 bg-blue-50/40 w-28">{cost.totalWireOut > 0 ? formatKg(cost.totalWireOut) : '—'}</td>
                <td className="bg-slate-50/10 w-28" />
                <td className="bg-slate-50/10 w-32" />
              </tr>
            </tbody>
            <tfoot className="border-t border-slate-200 bg-slate-50 text-right text-xs font-bold text-slate-900">
              <tr>
                <th scope="row" className="sticky left-0 bg-slate-50 px-3 py-2 text-left">Furnace totals</th>
                <td colSpan={batchCount} />
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatKg(cost.totalInputKg)}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums"><span className="block font-normal text-slate-500">Avg rate / kg</span>{cost.totalInputKg ? `₹${cost.metalCostPerKg.toFixed(2)}` : '—'}</td>
                <td className="whitespace-nowrap px-3 py-2 tabular-nums">{formatInrInteger(cost.totalInputCost)}</td>
              </tr>
            </tfoot>
          </table>
        </div>}
      </section>

      {selectedSourceRow && <CastingSourceDialog key={selectedSourceRow.id} stock={stockForRow} material={selectedSourceRow.name} materialId={matchCastingMaterial(selectedSourceRow.name, selectedSourceRow.materialId, materialsQuery.data ?? [])?.id ?? selectedSourceRow.materialId}
        grams={selectedSourceRow.qtyByBatch.reduce((sum, qty) => sum + Math.round(qty * 1000), 0)} date={date}
        current={selectedSourceRow.stockSources ?? []} keepRate={baseRows.find((row) => row.id === selectedSourceRow.id)?.rate !== undefined}
        onSelect={(stockSources, rate) => {
          setRows((current) => current.map((row) => row.id === selectedSourceRow.id ? {
            ...row, stockSources, ...(rate !== undefined ? { rate } : {}),
          } : row))
          setSourceRowId('')
        }} onClose={() => setSourceRowId('')} />}
      {stockQuery.isError && <p role="status" className="text-sm text-destructive">Casting stock could not load. Refresh before allocating lots.</p>}

      {/* Section 3: Cost Chain Calculations & Estimates */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left Card: Furnace day calculations (7 cols) */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-7 flex flex-col justify-between">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-3.5">Furnace Day Costs</h4>
            <div className="space-y-3 text-sm">
              <div className="flex justify-between items-center py-0.5 border-b border-dashed border-slate-100">
                <span className="text-slate-500">Total Metal Intake Weight</span>
                <span className="font-mono font-bold text-slate-900">{formatKg(cost.totalInputKg)}</span>
              </div>
              <div className="flex justify-between items-center py-0.5 border-b border-dashed border-slate-100">
                <span className="text-slate-500">Total Wire Out Weight</span>
                <span className="font-mono font-bold text-slate-900">{formatKg(cost.totalWireOut)}</span>
              </div>
              <div className="flex justify-between items-center py-0.5 border-b border-dashed border-slate-100">
                <span className="text-slate-500">Mel / Loss Weight</span>
                <span className="font-mono font-bold text-amber-700">{formatKg(cost.totalMel)}</span>
              </div>
              <div className="flex justify-between items-center py-0.5 border-b border-dashed border-slate-100">
                <span className="text-slate-500">Metal Raw Cost Value</span>
                <span className="font-mono font-bold text-slate-900">{formatInrInteger(cost.totalInputCost)}</span>
              </div>
              <div className="grid grid-cols-3 gap-2 pt-2 text-xs">
                <div className="rounded-lg bg-slate-50 border border-slate-150 p-2">
                  <span className="block text-[11px] uppercase font-bold text-slate-400">Metal / kg</span>
                  <span className="font-mono font-bold text-slate-800">{cost.metalCostPerKg > 0 ? `₹${cost.metalCostPerKg.toFixed(2)}` : '—'}</span>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-150 p-2">
                  <span className="block text-[11px] uppercase font-bold text-slate-400">Coal / kg</span>
                  <span className="font-mono font-bold text-slate-800">{coalPreview.rate === undefined ? '—' : `₹${coalPreview.rate.toFixed(2)}`}</span>
                  {coalPreview.fromLast && <span className="block text-[10px] text-slate-500">Last casting log</span>}
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-150 p-2">
                  <span className="block text-[11px] uppercase font-bold text-slate-400">Worker / kg</span>
                  <span className="font-mono font-bold text-slate-800">{workerPreview.rate === undefined ? '—' : `₹${workerPreview.rate.toFixed(2)}`}</span>
                  {workerPreview.fromLast && <span className="block text-[10px] text-slate-500">Last casting log</span>}
                </div>
              </div>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 flex items-center justify-between">
            <div>
              <span className="block text-[11px] uppercase font-bold text-slate-400">Final Casting Rod Cost</span>
              <span className="text-xs text-slate-500">Loaded cost per kg of wire</span>
            </div>
            <span className="font-mono text-xl font-extrabold text-amber-800">{cost.finalCastingCostPerKg > 0 ? `₹${cost.finalCastingCostPerKg.toFixed(2)}/kg` : '—'}</span>
          </div>
        </div>

        {/* Right Card: Ready cost estimation (5 cols) */}
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm lg:col-span-5 flex flex-col justify-between">
          <div>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500">Ready Material Estimate</h4>
              {hasReadyEdits && <button type="button" className="text-xs text-slate-600 underline" onClick={() => setReadyEdits({})}>Reset all to auto</button>}
            </div>
            <p className="mb-2 text-xs text-slate-500">Edit any rate to override the estimate. Clear it to use the calculated value. Furnace totals stay unchanged.</p>
            {cost.totalInputKg > 0 && cost.brassRatePerKg === 0 && readyOverrides.brass === undefined && readyOverrides.baravo === undefined && (
              <p className="mb-2 text-xs text-amber-800">No Brass line was found. Enter the chitty Brass rate if Baravo applies.</p>
            )}
            <div className="space-y-1.5 text-sm">
              {castingReadyKeys.map((key) => <label key={key} className="flex items-center justify-between gap-2 border-b border-dashed border-slate-100 py-0.5">
                <span className="text-slate-600">{readyLabels[key]}{readyOverrides[key] !== undefined && <span className="ml-1 text-[10px] text-amber-800">Manual</span>}</span>
                <span className="relative w-28 shrink-0">
                  <span aria-hidden className="pointer-events-none absolute left-2 top-1.5 text-xs text-slate-500">₹</span>
                  <input aria-label={readyLabels[key]} inputMode="decimal" className={`${inputClass} h-8 pl-5 text-right font-mono`}
                    value={readyEdits[key] ?? ready[key].toFixed(2)} onFocus={(event) => event.currentTarget.select()}
                    onChange={(event) => editReadyRate(key, event.target.value)}
                    onBlur={() => { if (readyEdits[key] === '' || readyEdits[key] === '.') resetReadyRate(key) }} />
                </span>
              </label>)}
            </div>
          </div>
          <div className="mt-4 pt-3.5 border-t-2 border-double border-slate-200 flex items-center justify-between">
            <div>
              <span className="block text-[11px] uppercase font-bold text-slate-400">Final Ready Cost</span>
              <span className="text-xs text-slate-500">Metal + double Baravo, coal and worker</span>
            </div>
            <span className="font-mono text-2xl font-black text-slate-900">{ready.finalProductCostPerKg > 0 || hasReadyEdits ? `₹${ready.finalProductCostPerKg.toFixed(2)}/kg` : '—'}</span>
          </div>
        </div>
      </section>

      {/* Section 4: Market Delta and Actions */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex items-center gap-6">
          <div className="text-xs">
            <span className="block font-bold text-slate-400 uppercase tracking-wider text-[11px]">Vilaity Market Rate</span>
            <span className="font-mono text-sm font-semibold text-slate-900 mt-0.5 block">
              {marketRateQuery.data?.rate ? `₹${marketRateQuery.data.rate.toFixed(2)}` : '—'}
              {marketRateQuery.data?.rateDate && <span className="text-slate-400 font-normal"> ({formatFullDate(marketRateQuery.data.rateDate)})</span>}
            </span>
          </div>
          <div className="text-xs">
            <span className="block font-bold text-slate-400 uppercase tracking-wider text-[11px]">Casting cost vs Market</span>
            <span className="font-mono text-sm font-semibold text-slate-900 mt-0.5 block">
              {marketRateQuery.data?.rate && cost.finalCastingCostPerKg > 0 ? (
                <span className={cost.finalCastingCostPerKg >= marketRateQuery.data.rate ? 'text-rose-600' : 'text-emerald-600'}>
                  {cost.finalCastingCostPerKg >= marketRateQuery.data.rate ? '+' : ''}
                  {(cost.finalCastingCostPerKg - marketRateQuery.data.rate).toFixed(2)}
                </span>
              ) : '—'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {!editing && <button type="button" className={buttonClass('secondary')} onClick={resetForm}>Clear Form</button>}
          <button type="button" className={buttonClass('primary')} onClick={openPreview} disabled={saveMutation.isPending || (Boolean(draftId) && (draftSaved || draftQuery.data?.status !== 'pending_review' || draftQuery.data.parsed.kind !== 'valid'))}>
            Preview Chithi
          </button>
        </div>
      </section>
      {preview && <Dialog open onOpenChange={(open) => { if (!open && !saveMutation.isPending) setPreview(null) }}>
        <DialogContent showCloseButton={false} className="max-h-[92vh] gap-0 overflow-auto p-0 sm:max-w-4xl">
          <header className="sticky top-0 z-10 border-b bg-white px-5 py-3">
            <DialogTitle>Review Casting Chithi</DialogTitle>
            <DialogDescription>Nothing is recorded until you confirm.</DialogDescription>
          </header>
          <div className="p-4"><CastingTicket session={preview.ticket} /></div>
          <footer className="sticky bottom-0 space-y-2 border-t bg-white px-5 py-3">
            {statusText && <p className="text-sm text-rose-700" role="alert">{statusText}</p>}
            <div className="flex justify-end gap-2">
              <button type="button" className={buttonClass('secondary')} onClick={() => setPreview(null)} disabled={saveMutation.isPending}>Back to Edit</button>
              <button type="button" className={buttonClass('primary')} onClick={() => { setStatusText(''); saveMutation.mutate(preview.payload) }} disabled={saveMutation.isPending}>{saveMutation.isPending ? 'Saving…' : 'Confirm & Save'}</button>
            </div>
          </footer>
        </DialogContent>
      </Dialog>}
    </div></WorkingMathContext.Provider>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-semibold text-slate-500 tracking-wide">{label}</span>
      {children}
    </label>
  )
}

const rateMonths = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const compactWeight = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 3 })

function formatRateDate(date: string) {
  const [, month, day] = date.split('-')
  return day && rateMonths[Number(month) - 1] ? `${day}-${rateMonths[Number(month) - 1]}` : formatFullDate(date)
}

function shortInwardNumber(inwardNo: string) {
  const suffix = /(?:^|[-/])(\d+)$/.exec(inwardNo)?.[1]
  return suffix ? suffix.replace(/^0+(?=\d)/, '').padStart(2, '0') : inwardNo
}

function compactKg(grams: number) {
  return `${compactWeight.format(grams / 1000)} kg`
}

function formatKg(value: number) {
  return `${(Number.isFinite(value) ? value : 0).toFixed(3)} kg`
}

const inputClass = `${baseInputClass} h-10`
