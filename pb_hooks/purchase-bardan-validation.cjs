function lineAmountPaiseExact(weightG, rateMilli) {
  const q = Math.floor(weightG / 10000)
  const rem = weightG - q * 10000
  return q * rateMilli + Math.floor((rem * rateMilli + 5000) / 10000)
}

function settledCount(record) {
  return record.getInt('bag_count') || Number(record.getString('note').match(/^\[settled_bags_v1:(\d+)\]/)?.[1] || 0)
}

function validate(e) {
  const record = e.record
  if (record.getBool('cancelled')) return
  const billId = record.getString('bill')
  const bill = e.app.findRecordById('purchase_bills', billId)
  if (bill.getBool('cancelled')) throw new BadRequestError('Cannot settle Bardan on a voided bill.')
  const bardanG = record.getInt('bardan_g')
  if (bardanG <= 0) throw new BadRequestError('Bardan weight must be positive.')
  const method = record.getString('method')
  if (method === 'cash_back' && record.getInt('cash_amount_paise') <= 0) {
    throw new BadRequestError('Cash memo amount must be positive.')
  }
  const lineId = record.getString('rate_line')
  const line = lineId ? e.app.findRecordById('purchase_bill_lines', lineId) : null
  if (line && line.getString('bill') !== billId) throw new BadRequestError('The Bardan item must belong to this bill.')
  if (method === 'deduct' || method === 'advance') {
    const rateMilli = record.getInt('rate_milli')
    if (line && rateMilli !== line.getInt('rate_milli')) {
      throw new BadRequestError('Bardan rate must match its bill item rate.')
    }
    if (rateMilli <= 0 || record.getInt('credit_paise') !== lineAmountPaiseExact(bardanG, rateMilli)) {
      throw new BadRequestError('Bardan credit must equal weight × rate.')
    }
  }
  if (method === 'advance') {
    const paymentId = record.getString('advance_payment')
    if (!paymentId) throw new BadRequestError('Bardan advance requires its linked supplier credit.')
    const payment = e.app.findRecordById('supplier_payments', paymentId)
    if (payment.getBool('cancelled') || payment.getString('kind') !== 'bardan_advance' ||
        payment.getString('supplier') !== bill.getString('supplier') || payment.getString('pool') !== bill.getString('pool') ||
        payment.getInt('amount_paise') <= 0 || payment.getInt('amount_paise') !== record.getInt('credit_paise')) {
      throw new BadRequestError('Bardan advance and its supplier credit must agree.')
    }
  }
  const count = settledCount(record)
  if (!line) {
    if (count) throw new BadRequestError('Choose a bill item for the bag count.')
    return
  }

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

  if (method === 'deduct') {
    const deductions = others.filter((other) => other.getString('method') === 'deduct')
    for (const [field, maximum] of [['bardan_g', line.getInt('weight_g')], ['credit_paise', line.getInt('amount_paise')]]) {
      if (deductions.reduce((sum, other) => sum + other.getInt(field), record.getInt(field)) > maximum) {
        throw new BadRequestError('Bardan deductions cannot exceed the item weight or amount.')
      }
    }
  }
}

module.exports = { validate }
