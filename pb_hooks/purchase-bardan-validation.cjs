function settledCount(record) {
  return record.getInt('bag_count') || Number(record.getString('note').match(/^\[settled_bags_v1:(\d+)\]/)?.[1] || 0)
}

function validate(e) {
  const record = e.record
  if (record.getBool('cancelled')) return
  const billId = record.getString('bill')
  const bill = e.app.findRecordById('purchase_bills', billId)
  if (bill.getBool('cancelled')) throw new BadRequestError('Cannot settle Bardan on a voided bill.')
  if (record.getInt('bardan_g') <= 0) throw new BadRequestError('Bardan weight must be positive.')
  if (record.getString('method') === 'cash_back' && record.getInt('cash_amount_paise') <= 0) {
    throw new BadRequestError('Cash memo amount must be positive.')
  }
  if (record.getString('method') === 'advance') {
    const paymentId = record.getString('advance_payment')
    if (!paymentId) throw new BadRequestError('Bardan advance requires its linked supplier credit.')
    const payment = e.app.findRecordById('supplier_payments', paymentId)
    if (payment.getBool('cancelled') || payment.getString('kind') !== 'bardan_advance' ||
        payment.getString('supplier') !== bill.getString('supplier') || payment.getString('pool') !== bill.getString('pool') ||
        payment.getInt('amount_paise') <= 0 || payment.getInt('amount_paise') !== record.getInt('credit_paise')) {
      throw new BadRequestError('Bardan advance and its supplier credit must agree.')
    }
  }
  const lineId = record.getString('rate_line')
  const count = settledCount(record)
  if (!lineId) {
    if (count) throw new BadRequestError('Choose a bill item for the bag count.')
    return
  }
  const line = e.app.findRecordById('purchase_bill_lines', lineId)
  if (line.getString('bill') !== billId) throw new BadRequestError('The Bardan item must belong to this bill.')

  let receiptMemo = ''
  for (const match of bill.getString('private_note').matchAll(/\[purchase_line_memos_v1:([^\]\r\n]*)\]/g)) {
    try {
      receiptMemo = JSON.parse(decodeURIComponent(match[1]))[lineId] || receiptMemo
    } catch {
      // An unreadable historical memo does not imply a received count.
    }
  }
  const received = Number(String(receiptMemo).match(/^\s*(\d+)(?:\s*bags?)?\s*$/i)?.[1] || 0)
  const others = e.app.findRecordsByFilter('purchase_bardan',
    'bill = {:bill} && rate_line = {:line} && id != {:entry} && cancelled = false', '', 0, 0,
    { bill: billId, line: lineId, entry: record.id })
  const settled = others.reduce((total, other) => total + settledCount(other), 0)
  if (received && (!count || settled + count > received || others.some((other) => !settledCount(other)))) {
    throw new BadRequestError('The settled count must fit the remaining bags for this item.')
  }

  if (record.getString('method') === 'deduct') {
    const deductions = others.filter((other) => other.getString('method') === 'deduct')
    for (const [field, maximum] of [['bardan_g', line.getInt('weight_g')], ['credit_paise', line.getInt('amount_paise')]]) {
      if (deductions.reduce((sum, other) => sum + other.getInt(field), record.getInt(field)) > maximum) {
        throw new BadRequestError('Bardan deductions cannot exceed the item weight or amount.')
      }
    }
  }
}

module.exports = { validate }
