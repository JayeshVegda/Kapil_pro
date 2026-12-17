import { pb } from '@/data/pocketbase'
import type { CastingStock, CastingStockSource, CastingStockKind } from '@/domain/casting-stock'

export const castingStockKey = ['casting-stock'] as const
export function loadCastingStock() {
  return pb.send<CastingStock>('/api/kapil/casting-stock', {})
}

export function rethrowCastingBatchError(error: unknown): never {
  const response = (error as { data?: { data?: { requests?: Record<string, { response?: { message?: string; data?: Record<string, { message?: string }> } }> } } })?.data?.data
  const failed = Object.values(response?.requests ?? {})[0]?.response
  const reason = Object.values(failed?.data ?? {}).find((field) => field.message)?.message
  if (reason) throw new Error(reason, { cause: error })
  if (failed?.message && !failed.message.startsWith('Something went wrong')) throw new Error(failed.message, { cause: error })
  throw error
}

type StockLotChanges = {
  label?: string
  material?: string
  material_item?: string
  kind?: CastingStockKind
  received_on?: string
  purchase_line?: string
  grams?: number
  rate_milli?: number
  voided?: boolean
  mixed_from?: CastingStockSource[]
  reason: string
}

export async function saveCastingLot(changes: StockLotChanges, id?: string) {
  const batch = pb.createBatch()
  if (id) batch.collection('casting_stock_lots').update(id, changes)
  else batch.collection('casting_stock_lots').create(changes)
  const [result] = await batch.send().catch(rethrowCastingBatchError)
  if (!result || result.status >= 400) throw new Error('Stock change could not be saved.')
}
