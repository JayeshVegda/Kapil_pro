import { z } from 'zod'

export const CASTING_WORKING_DRAFT_KEY = 'kapil-casting-working-session-v1'

const amount = z.number().finite().nonnegative()
const source = z.object({ lotId: z.string(), grams: amount.int(), rateMilli: amount.int(), label: z.string() })
const row = z.object({
  stockSources: z.array(source).optional(),
  id: z.string().min(1), name: z.string(), materialId: z.string().optional(),
  ownerBatch: z.number().int().positive().optional(), rate: amount.optional(), qtyByBatch: z.array(amount),
})

export const castingWorkingDraft = z.object({
  date: z.string(),
  coalKg: amount.optional(), coalRate: amount.optional(), workerSalary: amount.optional(),
  note: z.string(), rows: z.array(row),
  batchNumbers: z.array(z.number().int().positive()).min(1),
  wireOut: z.array(amount), mel: z.array(amount),
  readyEdits: z.partialRecord(z.enum(['metal', 'brass', 'baravo', 'coal', 'worker']), z.string()),
  mathText: z.record(z.string(), z.string()),
}).refine((draft) => {
  const count = draft.batchNumbers.length
  return draft.wireOut.length === count && draft.mel.length === count &&
    draft.rows.every((row) => row.qtyByBatch.length === count)
})

export type CastingWorkingDraft = z.infer<typeof castingWorkingDraft>
export function parseCastingWorkingDraft(raw: string | null) {
  if (!raw) return null
  try {
    const draft = castingWorkingDraft.safeParse(JSON.parse(raw)).data
    if (!draft) return null
    delete draft.mathText['chol-input']
    return draft
  } catch {
    return null
  }
}
