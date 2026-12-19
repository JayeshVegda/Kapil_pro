export type PurchasePrintMode = 'single' | 'pair'
export type PurchasePrintCorner = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'
export const purchasePrintCorners: { key: PurchasePrintCorner; label: string }[] = [
  { key: 'top-left', label: 'Top left' }, { key: 'top-right', label: 'Top right' },
  { key: 'bottom-left', label: 'Bottom left' }, { key: 'bottom-right', label: 'Bottom right' },
]

export function purchasePrintSlots(mode: PurchasePrintMode, corner: PurchasePrintCorner, allowLowerHalf = false) {
  const row = corner.startsWith('top') ? 'top' : 'bottom'
  const height = row === 'top' && allowLowerHalf ? 280 : 137
  const slot = (column: 'left' | 'right', copy?: 'ORIGINAL' | 'DUPLICATE') => ({
    column, copy, left: column === 'left' ? 6 : 110, top: row === 'top' ? 6 : 151, width: 94, height,
  })
  return mode === 'pair' ? [slot('left', 'ORIGINAL'), slot('right', 'DUPLICATE')]
    : [slot(corner.endsWith('left') ? 'left' : 'right')]
}
