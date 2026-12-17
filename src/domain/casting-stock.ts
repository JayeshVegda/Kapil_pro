export type CastingStockSource = { lotId: string; grams: number; rateMilli: number; label: string }
export type CastingStockReceipt = { id: string; materialItem?: string; material: string; label: string; date: string; registered?: boolean; grams: number; rateMilli: number }
export type CastingStockKind = 'purchase' | 'opening' | 'correction' | 'carryover' | 'mixed'
export type CastingStockLot = CastingStockReceipt & { kind: CastingStockKind; usedGrams: number; voided: boolean; reason: string; changedReceipt: boolean }
export type CastingStock = { lots: CastingStockLot[]; receipts: CastingStockReceipt[] }

export function sourceRate(sources: CastingStockSource[]) {
  const grams = sources.reduce((sum, source) => sum + source.grams, 0)
  return grams ? Math.round(sources.reduce((sum, source) => sum + source.grams * source.rateMilli, 0) / grams) / 1000 : 0
}

// The grid prices a material row once even when its charge spans several runs.
// Distribute the selected source quantities into those runs in their shown order.
export function splitCastingSources(sources: CastingStockSource[], quantities: number[]): CastingStockSource[][] {
  let index = 0
  let remaining = sources[0]?.grams ?? 0
  return quantities.map((kg) => {
    let wanted = Math.max(0, Math.round(kg * 1000))
    const allocations: CastingStockSource[] = []
    while (wanted && index < sources.length) {
      const grams = Math.min(wanted, remaining)
      if (grams) allocations.push({ ...sources[index], grams })
      wanted -= grams
      remaining -= grams
      if (!remaining) remaining = sources[++index]?.grams ?? 0
    }
    return allocations
  })
}
