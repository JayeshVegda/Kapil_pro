import { expect, it } from 'vitest'
import { calculateCastingCost, calculateCastingReadyEstimate, castingOverheadPreview, normalizeCastingReadyOverrides } from './casting-calculations'

it('uses the chitty Brass rate for new ready cost and keeps the historical formula', () => {
  const input = {
    batches: [{ batchNumber: 1, wireOut: 100, mel: 0, inputs: [
      { materialName: 'Brass', qty: 50, rate: 400 },
      { materialName: 'Brass', qty: 50, rate: 600 },
      { materialName: 'Lead', qty: 100, rate: 200 },
    ] }], coalKg: 10, coalRate: 10, workerSalary: 200,
  }
  const current = calculateCastingCost({ ...input, formulaVersion: 2 })
  expect(current.metalCostPerKg).toBe(350)
  expect(current.brassRatePerKg).toBe(500) // same weighted rate as the chitty's Brass line
  expect(current.baravoCostPerKg).toBe(35)
  expect(current.coalCostPerKg).toBe(1)
  expect(current.workerCostPerKg).toBe(2)
  expect(current.finalProductCostPerKg).toBe(426) // 350 + 2×35 + 2×1 + 2×2

  const historical = calculateCastingCost({ ...input, formulaVersion: 1 })
  expect(historical.baravoCostPerKg).toBe(26.25) // old 7.5% of averaged metal cost
  expect(historical.finalProductCostPerKg).toBe(408.5)
  expect(historical.finalCastingCostPerKg).toBe(current.finalCastingCostPerKg)
  const noBrass = calculateCastingCost({ ...input, formulaVersion: 2, batches: [{ ...input.batches[0], inputs: [{ materialName: 'Lead', qty: 100, rate: 200 }] }] })
  expect(noBrass.brassRatePerKg).toBe(0)
  expect(noBrass.baravoCostPerKg).toBe(0)
})

it('recalculates automatic Baravo from manual brass and never doubles typed contributions again', () => {
  const actual = { metalCostPerKg: 702.92, brassRatePerKg: 770, coalCostPerKg: 12.855, workerCostPerKg: 10.715 }
  const preview = calculateCastingReadyEstimate(actual, { brass: 800 })
  expect(preview.baravo).toBeCloseTo(112)
  expect(preview.finalProductCostPerKg).toBeCloseTo(862.06)
  const manual = calculateCastingReadyEstimate(actual, { metal: 710, brass: 800, baravo: 100, coal: 0, worker: 20 })
  expect(manual.finalProductCostPerKg).toBe(830)
  expect(normalizeCastingReadyOverrides({ metal: -1, brass: '800', coal: 0, baravo: Infinity })).toEqual({ coal: 0 })
})

it('keeps furnace value, weighted rate and wire cost unchanged when ready rates are overridden', () => {
  const input = { batches: [{ batchNumber: 1, wireOut: 15, mel: 0, inputs: [
    { materialName: 'Brass', qty: 10, rate: 770 }, { materialName: 'Lead', qty: 5, rate: 520 },
  ] }] }
  const automatic = calculateCastingCost(input)
  const manual = calculateCastingCost({ ...input, readyCostOverrides: { metal: 710, baravo: 103, coal: 25, worker: 20 } })
  expect(manual).toMatchObject({ totalInputKg: 15, totalInputCost: 10300, finalProductCostPerKg: 858 })
  expect(manual.metalCostPerKg).toBe(10300 / 15)
  expect(manual.finalCastingCostPerKg).toBe(automatic.finalCastingCostPerKg)
})

it('uses last-log rates only until wire-out is known and honours a deliberate zero', () => {
  expect(castingOverheadPreview(0, 0, 12.85)).toEqual({ rate: 12.85, fromLast: true })
  expect(castingOverheadPreview(10, 100, 12.85)).toEqual({ rate: 10, fromLast: false })
  expect(castingOverheadPreview(0, 0, 12.85, true)).toEqual({ rate: 0, fromLast: false })
  expect(castingOverheadPreview(0, 0)).toEqual({ rate: undefined, fromLast: false })
})
