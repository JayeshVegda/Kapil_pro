import { describe, expect, it } from 'vitest'
import { sourceRate, splitCastingSources } from './casting-stock'

describe('Casting material sources', () => {
  const lots = [
    { lotId: 'lot-a', grams: 40_000, rateMilli: 780_000, label: 'Supplier A' },
    { lotId: 'lot-b', grams: 30_000, rateMilli: 800_000, label: 'Supplier B' },
  ]

  it('calculates a weighted rate and preserves the chosen supplier weights across batches', () => {
    expect(sourceRate(lots)).toBe(788.571)
    expect(splitCastingSources(lots, [0, 20, 50])).toEqual([
      [],
      [{ ...lots[0], grams: 20_000 }],
      [{ ...lots[0], grams: 20_000 }, lots[1]],
    ])
  })

  it('leaves the rest of a batch unallocated when selected sources run out', () => {
    expect(splitCastingSources(lots.slice(0, 1), [35, 20])).toEqual([
      [{ ...lots[0], grams: 35_000 }],
      [{ ...lots[0], grams: 5_000 }],
    ])
  })
})
