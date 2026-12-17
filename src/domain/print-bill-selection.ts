type PrintTarget = { billId: string; billRef: string }
type PrintOption = { id: string; billRef: string; bookNo: number; billNo: number }

/** A link initializes the view but never traps the operator on that bill. */
export function selectPrintBill<T extends PrintOption>(bills: T[], target: PrintTarget, operatorSelection?: string): T | null {
  if (operatorSelection) return bills.find((bill) => bill.id === operatorSelection) ?? null
  if (target.billId) return bills.find((bill) => bill.id === target.billId) ?? null
  if (target.billRef) return bills.find((bill) => bill.billRef === target.billRef || `${bill.bookNo}/${bill.billNo}` === target.billRef) ?? null
  return bills[0] ?? null
}
