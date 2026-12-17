import type { EnrichedPurchaseBill } from '@/data/suppliers'
import type { CastingSessionWithInputs } from './casting-types'

type RateBill = Pick<EnrichedPurchaseBill, 'date' | 'created' | 'inNo' | 'supplierName' | 'id' | 'cancelled' | 'lines' | 'bardan'>
type RateSession = Pick<CastingSessionWithInputs, 'id' | 'date' | 'voided' | 'inputs'>

type Receipt = { lineId: string; materialId: string; date: string; inwardNo: string; supplierName: string; grams: number; rateMilli: number }
type ReceiptPick = Receipt & { remainingGrams: number }
export type CastingRateSuggestion = {
  rateMilli?: number
  purchases: ReceiptPick[]
  unmatchedGrams: number
  lastRate?: { date: string; rateMilli: number }
}

const kgToGrams = (kg: number) => Math.max(0, Math.round(kg * 1000))
const compare = (a: string, b: string) => a.localeCompare(b)

// This is a rate estimate from the recorded chitties. Uncovered historical use
// cannot consume a receipt that had not arrived on the session date.
export function buildCastingRateBook(bills: RateBill[], sessions: RateSession[], date: string, editingId?: string) {
  const receipts = bills.filter((bill) => !bill.cancelled && bill.date <= date)
    .sort((a, b) => compare(a.date, b.date) || compare(a.inNo, b.inNo) || compare(a.created, b.created) || compare(a.id, b.id))
    .flatMap((bill) => bill.lines.flatMap((line): Receipt[] => {
      if (!line.itemId || line.rateMilli <= 0) return []
      const less = bill.bardan.reduce((sum, entry) => sum + (
        entry.rateLineId === line.id && entry.method === 'deduct' && !entry.cancelled && (!entry.date || entry.date <= date) ? entry.bardanG : 0
      ), 0)
      const grams = Math.max(0, line.weightG - less)
      return grams > 0 ? [{ lineId: line.id, materialId: line.itemId, date: bill.date, inwardNo: bill.inNo, supplierName: bill.supplierName, grams, rateMilli: line.rateMilli }] : []
    }))
  const remaining = new Map<string, Receipt[]>()
  const previousRates = new Map<string, { date: string; rateMilli: number }>()
  let receiptIndex = 0
  function receiveThrough(asOf: string) {
    while (receiptIndex < receipts.length && receipts[receiptIndex].date <= asOf) {
      const receipt = receipts[receiptIndex++]
      const queue = remaining.get(receipt.materialId) ?? []
      queue.push(receipt)
      remaining.set(receipt.materialId, queue)
    }
  }

  const earlierSessions = sessions.filter((session) => !session.voided && session.id !== editingId &&
    (session.date < date || session.date === date && (!editingId || compare(session.id, editingId) < 0)))
    .sort((a, b) => compare(a.date, b.date) || compare(a.id, b.id))

  for (const session of earlierSessions) {
    receiveThrough(session.date)
    const rates = new Map<string, { grams: number; cost: number }>()
    for (const input of session.inputs) {
      if (!input.materialId) continue
      const grams = kgToGrams(input.qty)
      takeFromReceipts(remaining.get(input.materialId) ?? [], grams)
      if (grams && input.rate > 0) {
        const rate = rates.get(input.materialId) ?? { grams: 0, cost: 0 }
        rate.grams += grams
        rate.cost += grams * Math.round(input.rate * 1000)
        rates.set(input.materialId, rate)
      }
    }
    for (const [id, rate] of rates) {
      previousRates.set(id, { date: session.date, rateMilli: Math.round(rate.cost / rate.grams) })
    }
  }
  receiveThrough(date)
  return { remaining, previousRates }
}

function takeFromReceipts(queue: Receipt[], wanted: number) {
  const picks: ReceiptPick[] = []
  let remaining = wanted
  for (const receipt of queue) {
    if (!remaining) break
    const used = Math.min(remaining, receipt.grams)
    if (!used) continue
    receipt.grams -= used
    picks.push({ ...receipt, grams: used, remainingGrams: receipt.grams })
    remaining -= used
  }
  return { picks, remaining }
}

export function suggestCastingRates(
  book: ReturnType<typeof buildCastingRateBook>,
  rows: ReadonlyArray<{ materialId?: string; quantities: number[] }>,
): Array<CastingRateSuggestion | undefined> {
  const queues = new Map<string, Receipt[]>()
  const suggestions = rows.map(({ materialId, quantities }) => {
    const grams = quantities.reduce((sum, qty) => sum + kgToGrams(qty), 0)
    if (!materialId || !grams) return undefined
    let queue = queues.get(materialId)
    if (!queue) {
      queue = (book.remaining.get(materialId) ?? []).map((receipt) => ({ ...receipt }))
      queues.set(materialId, queue)
    }
    const { picks, remaining } = takeFromReceipts(queue, grams)
    const lastRate = remaining ? book.previousRates.get(materialId) : undefined
    const cost = picks.reduce((sum, receipt) => sum + receipt.grams * receipt.rateMilli, 0)
    return {
      purchases: picks, lastRate, unmatchedGrams: remaining,
      rateMilli: remaining && !lastRate ? undefined : Math.round((cost + remaining * (lastRate?.rateMilli ?? 0)) / grams),
    }
  })
  const remainingByLine = new Map([...queues.values()].flat().map((receipt) => [receipt.lineId, receipt.grams]))
  return suggestions.map((suggestion) => suggestion && ({
    ...suggestion,
    purchases: suggestion.purchases.map((receipt) => ({
      ...receipt, remainingGrams: remainingByLine.get(receipt.lineId) ?? receipt.remainingGrams,
    })),
  }))
}
