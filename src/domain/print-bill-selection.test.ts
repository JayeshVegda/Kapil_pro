import { expect, it } from 'vitest'
import { selectPrintBill } from './print-bill-selection'

const a = { id: 'a', billRef: '301/312', bookNo: 301, billNo: 312 }
const b = { id: 'b', billRef: '', bookNo: 301, billNo: 313 }
const ordinary = { billId: '', billRef: '' }

it('opens the requested bill by ID or reference, otherwise the newest bill', () => {
  expect(selectPrintBill([b, a], { ...ordinary, billId: 'a' })).toBe(a)
  expect(selectPrintBill([a, b], { ...ordinary, billRef: '301/313' })).toBe(b)
  expect(selectPrintBill([b, a], ordinary)).toBe(b)
})

it('keeps a clicked bill through refreshes, even on a deep link', () => {
  const changed = { ...b, amount: 300000 }
  expect(selectPrintBill([a, changed], { ...ordinary, billId: 'a' }, 'b')).toBe(changed)
})

it('never silently switches to a different bill after the selected one disappears', () => {
  expect(selectPrintBill([a], ordinary, 'b')).toBeNull()
  expect(selectPrintBill([a], { ...ordinary, billRef: '301/313' })).toBeNull()
})
