import { expect, it } from 'vitest'
import { purchasePrintSlots, type PurchasePrintCorner } from './purchase-print-layout'
import { fitsPurchasePrintSheet, sizePurchaseCutGuide } from '@/lib/purchase-print-sheet'

it.each([
  ['top-left', 6, 6], ['top-right', 110, 6], ['bottom-left', 6, 151], ['bottom-right', 110, 151],
] as const)('places one compact slip in the %s quadrant', (corner, left, top) => {
  expect(purchasePrintSlots('single', corner)).toEqual([{ column: corner.endsWith('left') ? 'left' : 'right', left, top, width: 94, height: 137, copy: undefined }])
})

it('keeps Original on the left and Duplicate on the right, on the selected row', () => {
  expect(purchasePrintSlots('pair', 'bottom-right')).toMatchObject([
    { column: 'left', copy: 'ORIGINAL', top: 151 }, { column: 'right', copy: 'DUPLICATE', top: 151 },
  ])
  for (const corner of ['top-left', 'top-right'] as PurchasePrintCorner[]) {
    expect(purchasePrintSlots('pair', corner, true).map((slot) => slot.height)).toEqual([280, 280])
  }
  expect(purchasePrintSlots('single', 'bottom-left', true)[0].height).toBe(137)
})

it('blocks any copy that is taller or wider than its slot', () => {
  const fit = { clientHeight: 520, scrollHeight: 510, clientWidth: 355, scrollWidth: 354 }
  const sheet = (...slots: object[]) => ({ querySelectorAll: () => slots }) as unknown as HTMLElement
  expect(fitsPurchasePrintSheet(sheet(fit, fit))).toBe(true)
  expect(fitsPurchasePrintSheet(sheet(fit, { ...fit, scrollHeight: 530 }))).toBe(false)
  expect(fitsPurchasePrintSheet(sheet({ ...fit, scrollWidth: 360 }))).toBe(false)
})

it('ends the cut guide at the taller slip, not at the bottom of the slot', () => {
  const guide: { style: { height?: string } } = { style: {} }
  const sheet = { querySelector: () => guide, querySelectorAll: () => [
    { offsetTop: 15, offsetHeight: 195 }, { offsetTop: 15, offsetHeight: 200 },
  ] } as unknown as HTMLElement
  sizePurchaseCutGuide(sheet)
  expect(guide.style.height).toBe('215px')
})
