import { describe, expect, it } from 'vitest'
import { buildCastingRateBook, suggestCastingRates } from './casting-purchase-rates'

type Bill = Parameters<typeof buildCastingRateBook>[0][number]
type Session = Parameters<typeof buildCastingRateBook>[1][number]
const materialId = 'pata'
const date = (day: number) => `2026-11-${String(day).padStart(2, '0')}`
function receipt(day: number, kg: number, rate: number): Bill {
  const id = `receipt-${day}`
  return { id, date: date(day), inNo: id, supplierName: 'Vasharam', created: '', cancelled: false, bardan: [],
    lines: [{ id, billId: id, itemId: materialId, itemName: 'Pata', weightG: kg * 1000, rateMilli: rate * 1000, amountPaise: kg * rate * 100, created: '' }] }
}
function casting(day: number, qty: number, rate = 0): Session {
  const id = `casting-${day}`
  return { id, date: date(day), inputs: [{ id, sessionId: id, materialId, materialName: 'Pata', qty, rate, amount: qty * rate }] }
}
function quote(bills: Bill[], sessions: Session[], onDay: number, kg: number, editingId?: string) {
  return suggestCastingRates(buildCastingRateBook(bills, sessions, date(onDay), editingId), [{ materialId, quantities: [kg] }])[0]
}
describe('Casting rate suggestions from Purchase and Casting chitties', () => {
  it('moves to the next receipt after 300 kg is charged, regardless of the entered chitty rate', () => {
    const bills = [receipt(15, 300, 870), receipt(17, 500, 820)]
    expect(quote(bills, [casting(17, 150, 910), casting(19, 150, 910)], 21, 100)?.rateMilli).toBe(820_000)
  })

  it('replays the Pata history and weights the next purchase split', () => {
    const bills = [receipt(14, 1106.8, 875), receipt(16, 1089.3, 845), receipt(29, 1070.3, 765)]
    const sessions = [16, 18, 19, 22, 24, 26].map((day) => casting(day, 280))
    expect(quote(bills, sessions, 29, 280)?.rateMilli).toBe(845_000)
    const next = quote(bills, [...sessions, casting(29, 280, 845)], 30, 280)
    expect(next?.rateMilli).toBe(832_457)
    expect(next?.purchases.map((row) => [row.grams, row.remainingGrams])).toEqual([[236_100, 0], [43_900, 1_026_400]])
    expect(next?.purchases[0].supplierName).toBe('Vasharam')
  })

  it('does not charge an earlier uncovered session against later receipts and labels partial fallback', () => {
    const next = quote([receipt(17, 100, 820)], [casting(16, 500, 870)], 19, 200)
    expect(next).toMatchObject({ rateMilli: 845_000, unmatchedGrams: 100_000, lastRate: { rateMilli: 870_000 } })
    expect(quote([receipt(20, 100, 820)], [], 19, 200)).toMatchObject({ unmatchedGrams: 200_000, rateMilli: undefined })
  })

  it('ignores voided sessions and excludes the session being edited', () => {
    const bills = [receipt(14, 100, 875), receipt(16, 500, 845)]
    const edited = casting(17, 100, 875)
    expect(quote(bills, [edited], 17, 50, edited.id)?.rateMilli).toBe(875_000)
    expect(quote(bills, [{ ...edited, voided: true }], 19, 50)?.rateMilli).toBe(875_000)
  })

  it('shares the estimate queue across multiple rows of the same material', () => {
    const book = buildCastingRateBook([receipt(14, 100, 875), receipt(16, 500, 845)], [], date(20))
    const rows = suggestCastingRates(book, [{ materialId, quantities: [80] }, { materialId, quantities: [40] }])
    expect(rows.map((row) => row?.rateMilli)).toEqual([875_000, 860_000])
    expect(rows[0]?.purchases[0].remainingGrams).toBe(0)
  })
})
