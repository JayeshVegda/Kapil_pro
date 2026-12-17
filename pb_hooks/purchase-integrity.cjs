const MAX_PURCHASE_WEIGHT_G = 100000000
const MAX_PURCHASE_RATE_MILLI = 1000000000
const MAX_PURCHASE_BILL_PAISE = 100000000000

const ADJUSTMENT_TYPES = new Set(['labour', 'transport', 'quality_cut', 'other'])

/**
 * Exact half-up integer arithmetic for (a * b + 5000) / 10000 without BigInt,
 * safe up to 1e8 * 1e9 without exceeding Number.MAX_SAFE_INTEGER.
 */
function roundDiv10000(a, b) {
  const q = Math.floor(a / 10000)
  const rem = a - q * 10000
  return q * b + Math.floor((rem * b + 5000) / 10000)
}

function lineAmountPaiseExact(weightG, rateMilli) {
  return roundDiv10000(weightG, rateMilli)
}

function applyBasisPointsExact(amountPaise, basisPoints) {
  return roundDiv10000(amountPaise, basisPoints)
}

function computeBillNetServer(app, bill) {
  const billId = bill.id
  const lines = app.findRecordsByFilter('purchase_bill_lines', 'bill = {:bill}', '', 0, 0, { bill: billId })
  const adjustments = app.findRecordsByFilter('purchase_bill_adjustments', 'bill = {:bill}', '', 0, 0, { bill: billId })
  const bardan = app.findRecordsByFilter('purchase_bardan', 'bill = {:bill} && cancelled = false', '', 0, 0, { bill: billId })

  let linesTotal = 0
  for (let i = 0; i < lines.length; i++) linesTotal += lines[i].getInt('amount_paise')

  let bardanDeduct = 0
  for (let i = 0; i < bardan.length; i++) {
    if (bardan[i].getString('method') === 'deduct') bardanDeduct += bardan[i].getInt('credit_paise')
  }

  let qualityCut = 0
  let otherAdj = 0
  for (let i = 0; i < adjustments.length; i++) {
    const amt = adjustments[i].getInt('amount_paise')
    if (adjustments[i].getString('type') === 'quality_cut') qualityCut += amt
    else otherAdj += amt
  }

  const taxable = Math.max(0, linesTotal - bardanDeduct - qualityCut)
  const taxMode = bill.getString('tax_mode')
  const gstRateBp = bill.getInt('gst_rate_bp')
  const tax = taxMode === 'gst' ? applyBasisPointsExact(taxable, gstRateBp) : 0
  const beforeRound = taxable + tax + otherAdj
  const rem = beforeRound % 100
  const roundOff = beforeRound < 0 || rem === 0 ? 0 : rem < 50 ? -rem : 100 - rem
  return Math.max(0, beforeRound + roundOff)
}

function writeLotHistory(app, lotId, authId, beforeObj, afterObj) {
  try {
    const col = app.findCollectionByNameOrId('casting_stock_history')
    const change = new Record(col)
    change.set('lot', lotId)
    change.set('actor', authId || '')
    change.set('change', { before: beforeObj, after: afterObj })
    app.save(change)
  } catch {
    // History collection might not exist in minimal unit-test migrations.
  }
}

function syncCastingLotForLine(app, line, options) {
  let lots = []
  try {
    lots = app.findRecordsByFilter('casting_stock_lots', 'purchase_line = {:id} && voided = false', '', 1, 0, { id: line.id })
  } catch {
    return
  }
  if (!lots.length) return
  const lot = lots[0]
  const stock = require(__hooks + '/casting-stock.cjs')
  const totals = stock.balances(app, lot.id)
  const usedGrams = totals.get(lot.id) || 0
  const beforeObj = lot.publicExport()
  const authId = options.authId || ''

  if (options.deleting || options.cancellingBill) {
    if (usedGrams > 0) {
      throw new BadRequestError(
        'Casting has already used ' + (usedGrams / 1000).toFixed(3) + ' kg from this bill item. Reallocate Casting sessions before ' +
        (options.deleting ? 'removing this line.' : 'voiding this bill.'),
      )
    }
    lot.set('voided', true)
    lot.set('reason', options.deleting ? 'Purchase bill line removed' : 'Purchase bill cancelled')
    app.save(lot)
    writeLotHistory(app, lot.id, authId, beforeObj, lot.publicExport())
    return
  }

  const bardanRows = app.findRecordsByFilter(
    'purchase_bardan',
    'rate_line = {:id} && method = "deduct" && cancelled = false',
    '',
    0,
    0,
    { id: line.id },
  )
  let deductG = 0
  for (let i = 0; i < bardanRows.length; i++) deductG += bardanRows[i].getInt('bardan_g')
  const netGrams = Math.max(0, line.getInt('weight_g') - deductG)

  if (netGrams < usedGrams) {
    throw new BadRequestError(
      'Cannot reduce net weight below ' + (usedGrams / 1000).toFixed(3) + ' kg already used in Casting.',
    )
  }

  if (usedGrams > 0 && options.previousItemId && line.getString('item') && line.getString('item') !== options.previousItemId) {
    const resolved = require(__hooks + '/shared-materials.cjs').resolve(app, line.getString('item'), line.getString('item_name'), true)
    if (!resolved || resolved.id !== lot.getString('material_item')) {
      throw new BadRequestError('Cannot change the material on a bill line once Casting has consumed stock from it.')
    }
  }

  const rateMilli = line.getInt('rate_milli')
  let changed = false
  if (lot.getInt('grams') !== netGrams) {
    lot.set('grams', netGrams)
    changed = true
  }
  if (lot.getInt('rate_milli') !== rateMilli) {
    lot.set('rate_milli', rateMilli)
    changed = true
  }
  if (changed) {
    lot.set('reason', 'Synced with purchase bill update')
    app.save(lot)
    writeLotHistory(app, lot.id, authId, beforeObj, lot.publicExport())
  }
}

function validateLine(e, updating) {
  const record = e.record
  const billId = record.getString('bill')
  const bill = e.app.findRecordById('purchase_bills', billId)
  if (bill.getBool('cancelled')) {
    throw new BadRequestError('Cannot modify lines on a cancelled purchase bill.')
  }
  const weightG = record.getInt('weight_g')
  const rateMilli = record.getInt('rate_milli')
  const amountPaise = record.getInt('amount_paise')
  if (weightG <= 0 || weightG > MAX_PURCHASE_WEIGHT_G) {
    throw new BadRequestError('Line weight must be a positive integer within limits.')
  }
  if (rateMilli <= 0 || rateMilli > MAX_PURCHASE_RATE_MILLI) {
    throw new BadRequestError('Line rate must be a positive integer within limits.')
  }
  const expectedAmount = lineAmountPaiseExact(weightG, rateMilli)
  if (amountPaise !== expectedAmount || amountPaise <= 0 || amountPaise > MAX_PURCHASE_BILL_PAISE) {
    throw new BadRequestError('Line amount does not match weight × rate.')
  }

  if (updating) {
    const before = e.app.findRecordById('purchase_bill_lines', record.id)
    if (before.getString('bill') !== billId) {
      throw new BadRequestError('Cannot move a purchase line to another bill.')
    }
    if (!e.app.isTransactional() && before.getInt('rate_milli') !== rateMilli) {
      const linkedBardan = e.app.findRecordsByFilter(
        'purchase_bardan',
        'rate_line = {:id} && cancelled = false && (method = "deduct" || method = "advance")',
        '',
        1,
        0,
        { id: record.id },
      )
      if (linkedBardan.length > 0) {
        throw new BadRequestError('Update the bill in a batch so linked Bardan and advance credits stay in sync.')
      }
    }
    syncCastingLotForLine(e.app, record, {
      authId: e.auth ? e.auth.id : '',
      previousItemId: before.getString('item'),
    })
  }
}

function validateLineDelete(e) {
  const before = e.app.findRecordById('purchase_bill_lines', e.record.id)
  const linkedBardan = e.app.findRecordsByFilter(
    'purchase_bardan',
    'rate_line = {:id} && cancelled = false',
    '',
    1,
    0,
    { id: before.id },
  )
  if (linkedBardan.length > 0) {
    throw new BadRequestError('Void or reassign linked Bardan settlements before removing this bill item.')
  }
  syncCastingLotForLine(e.app, before, {
    deleting: true,
    authId: e.auth ? e.auth.id : '',
  })
}

function validateAdjustment(e) {
  const record = e.record
  const bill = e.app.findRecordById('purchase_bills', record.getString('bill'))
  if (bill.getBool('cancelled')) {
    throw new BadRequestError('Cannot change adjustments on a cancelled purchase bill.')
  }
  const type = record.getString('type')
  const amount = record.getInt('amount_paise')
  if (!ADJUSTMENT_TYPES.has(type)) {
    throw new BadRequestError('Invalid purchase adjustment type.')
  }
  if (amount === 0) {
    throw new BadRequestError('Adjustment amount cannot be zero.')
  }
  if (type === 'quality_cut' && amount < 0) {
    throw new BadRequestError('Quality Cut must be positive (it is subtracted automatically).')
  }
}

function isPhotosOnlyUpdate(record, before, fields) {
  for (let i = 0; i < fields.length; i++) {
    const f = fields[i]
    if (String(record.get(f)) !== String(before.get(f))) return false
  }
  return record.getInt('revision') === before.getInt('revision')
}

function validateBillAllocationsCeiling(app, bill) {
  const allocations = app.findRecordsByFilter('supplier_payment_allocations', 'bill = {:bill}', '', 0, 0, { bill: bill.id })
  if (!allocations.length) return
  if (bill.getBool('cancelled')) {
    throw new BadRequestError('Clear pinned payment allocations before voiding this purchase bill.')
  }
  let allocatedTotal = 0
  for (let i = 0; i < allocations.length; i++) {
    const alloc = allocations[i]
    const payment = app.findRecordById('supplier_payments', alloc.getString('payment'))
    if (!payment.getBool('cancelled') && payment.getString('pool') !== bill.getString('pool')) {
      throw new BadRequestError('Clear pinned payment allocations before moving this bill to another pool.')
    }
    allocatedTotal += alloc.getInt('amount_paise')
  }
  const billNet = computeBillNetServer(app, bill)
  if (allocatedTotal > billNet) {
    throw new BadRequestError('Pinned payment allocations exceed the revised bill net.')
  }
}

function validateBillCreate(e) {
  const record = e.record
  const supplier = e.app.findRecordById('suppliers', record.getString('supplier'))
  if (!supplier.getBool('active')) {
    throw new BadRequestError('Cannot record a bill against an inactive supplier.')
  }
  const pool = record.getString('pool')
  const taxMode = record.getString('tax_mode')
  if (pool === 'kacha' && taxMode !== 'none') throw new BadRequestError('Kacha pool requires tax_mode = none.')
  if (pool === 'gst' && taxMode === 'none') throw new BadRequestError('GST pool requires gst or rcm tax_mode.')
  const gstBp = record.getInt('gst_rate_bp')
  if (gstBp < 0 || gstBp > 2800) throw new BadRequestError('GST rate basis points must be between 0 and 2800.')
}

function validateBillUpdate(e) {
  const record = e.record
  const before = e.app.findRecordById('purchase_bills', record.id)
  const billFields = ['supplier', 'in_no', 'supplier_bill_no', 'date', 'pool', 'tax_mode', 'gst_rate_bp', 'group_id', 'vehicle_no', 'private_note', 'cancelled', 'cancel_reason']
  if (isPhotosOnlyUpdate(record, before, billFields)) return

  if (record.getInt('revision') !== before.getInt('revision') + 1) {
    throw new BadRequestError('This purchase bill was updated elsewhere. Reload the bill and try again.')
  }

  const pool = record.getString('pool')
  const taxMode = record.getString('tax_mode')
  if (pool === 'kacha' && taxMode !== 'none') throw new BadRequestError('Kacha pool requires tax_mode = none.')
  if (pool === 'gst' && taxMode === 'none') throw new BadRequestError('GST pool requires gst or rcm tax_mode.')
  const gstBp = record.getInt('gst_rate_bp')
  if (gstBp < 0 || gstBp > 2800) throw new BadRequestError('GST rate basis points must be between 0 and 2800.')

  const cancelling = record.getBool('cancelled') && !before.getBool('cancelled')
  const uncancelling = !record.getBool('cancelled') && before.getBool('cancelled')

  if (cancelling) {
    if (!record.getString('cancel_reason').trim()) {
      throw new BadRequestError('A cancellation reason is required.')
    }
    const allocations = e.app.findRecordsByFilter('supplier_payment_allocations', 'bill = {:bill}', '', 1, 0, { bill: record.id })
    if (allocations.length > 0) {
      throw new BadRequestError('Clear pinned payment allocations before voiding this bill.')
    }
    const lines = e.app.findRecordsByFilter('purchase_bill_lines', 'bill = {:bill}', '', 0, 0, { bill: record.id })
    for (let i = 0; i < lines.length; i++) {
      syncCastingLotForLine(e.app, lines[i], { cancellingBill: true, authId: e.auth ? e.auth.id : '' })
    }
  } else if (uncancelling) {
    const supplier = e.app.findRecordById('suppliers', record.getString('supplier'))
    if (!supplier.getBool('active')) {
      throw new BadRequestError('Cannot restore a bill whose supplier is inactive.')
    }
    try {
      const pendingOpening = e.app.findRecordsByFilter(
        'muse_purchase_action_drafts',
        'status = "pending_review"',
        '',
        0,
        0,
      )
      for (let i = 0; i < pendingOpening.length; i++) {
        const p = JSON.parse(pendingOpening[i].getString('payload') || '{}')
        if (p.kind === 'opening_balance' && p.supplierId === supplier.id) {
          throw new BadRequestError('Review the pending supplier opening balance in AI Drafts before restoring this bill.')
        }
      }
    } catch (err) {
      if (err instanceof BadRequestError) throw err
    }
    const lines = e.app.findRecordsByFilter('purchase_bill_lines', 'bill = {:bill}', '', 0, 0, { bill: record.id })
    if (!lines.length) {
      throw new BadRequestError('Cannot restore a purchase bill with no item lines.')
    }
    const bardan = e.app.findRecordsByFilter('purchase_bardan', 'bill = {:bill} && cancelled = false', '', 0, 0, { bill: record.id })
    for (let i = 0; i < bardan.length; i++) {
      const b = bardan[i]
      if (b.getString('method') === 'advance') {
        const payId = b.getString('advance_payment')
        if (!payId) throw new BadRequestError('Restore or fix the linked Bardan advance credit before restoring this bill.')
        const pay = e.app.findRecordById('supplier_payments', payId)
        if (pay.getBool('cancelled') || pay.getInt('amount_paise') !== b.getInt('credit_paise')) {
          throw new BadRequestError('A linked Bardan advance payment on this bill is voided or mismatched.')
        }
      }
    }
  } else {
    // Active edit: verify no cross-pool pins or allocations exceeding net when non-transactional or shrinking net without line edits.
    if (record.getString('pool') !== before.getString('pool')) {
      const allocations = e.app.findRecordsByFilter('supplier_payment_allocations', 'bill = {:bill}', '', 1, 0, { bill: record.id })
      if (allocations.length > 0) {
        throw new BadRequestError('Clear pinned payment allocations before switching the bill pool.')
      }
    }
    if (!e.app.isTransactional()) {
      validateBillAllocationsCeiling(e.app, record)
    }
  }
}

function validatePaymentCreate(e) {
  const record = e.record
  const supplier = e.app.findRecordById('suppliers', record.getString('supplier'))
  if (!supplier.getBool('active')) {
    throw new BadRequestError('Cannot record a payment against an inactive supplier.')
  }
  if (record.getInt('amount_paise') <= 0 || record.getInt('amount_paise') > MAX_PURCHASE_BILL_PAISE) {
    throw new BadRequestError('Payment amount must be positive and within limits.')
  }
}

function validatePaymentUpdate(e) {
  const record = e.record
  const before = e.app.findRecordById('supplier_payments', record.id)
  const paymentFields = ['supplier', 'date', 'pool', 'kind', 'amount_paise', 'mode', 'reference', 'payee_name', 'private_note', 'cancelled', 'cancel_reason']
  if (isPhotosOnlyUpdate(record, before, paymentFields)) return

  if (record.getInt('revision') !== before.getInt('revision') + 1) {
    throw new BadRequestError('This supplier payment was updated elsewhere. Reload and try again.')
  }
  if (record.getBool('cancelled') && !before.getBool('cancelled') && !record.getString('cancel_reason').trim()) {
    throw new BadRequestError('A cancellation reason is required.')
  }
  if (record.getInt('amount_paise') <= 0) {
    throw new BadRequestError('Payment amount must be positive.')
  }
  if (!record.getBool('cancelled')) {
    const allocations = e.app.findRecordsByFilter('supplier_payment_allocations', 'payment = {:payment}', '', 0, 0, { payment: record.id })
    let sumAlloc = 0
    for (let i = 0; i < allocations.length; i++) sumAlloc += allocations[i].getInt('amount_paise')
    if (sumAlloc > record.getInt('amount_paise')) {
      throw new BadRequestError('Payment amount cannot be lower than its pinned bill allocations.')
    }
  }
}

function validateAllocation(e, updating) {
  const record = e.record
  const amount = record.getInt('amount_paise')
  if (amount <= 0) throw new BadRequestError('Allocation amount must be positive.')
  const payment = e.app.findRecordById('supplier_payments', record.getString('payment'))
  const bill = e.app.findRecordById('purchase_bills', record.getString('bill'))
  if (payment.getBool('cancelled')) throw new BadRequestError('Cannot pin a cancelled payment.')
  if (bill.getBool('cancelled')) throw new BadRequestError('Cannot pin a payment to a cancelled bill.')
  if (payment.getString('kind') === 'refund_received') throw new BadRequestError('Refunds cannot be pinned to bills.')
  if (payment.getString('supplier') !== bill.getString('supplier')) throw new BadRequestError('Payment and bill must belong to the same supplier.')
  if (payment.getString('pool') !== bill.getString('pool')) throw new BadRequestError('Payment and bill must belong to the same pool.')

  const paymentAllocs = e.app.findRecordsByFilter(
    'supplier_payment_allocations',
    updating ? 'payment = {:payment} && id != {:id}' : 'payment = {:payment}',
    '',
    0,
    0,
    { payment: payment.id, id: record.id },
  )
  let totalForPayment = amount
  for (let i = 0; i < paymentAllocs.length; i++) totalForPayment += paymentAllocs[i].getInt('amount_paise')
  if (totalForPayment > payment.getInt('amount_paise')) {
    throw new BadRequestError('Pinned allocations exceed the payment amount.')
  }

  const billAllocs = e.app.findRecordsByFilter(
    'supplier_payment_allocations',
    updating ? 'bill = {:bill} && id != {:id}' : 'bill = {:bill}',
    '',
    0,
    0,
    { bill: bill.id, id: record.id },
  )
  let totalForBill = amount
  for (let i = 0; i < billAllocs.length; i++) totalForBill += billAllocs[i].getInt('amount_paise')
  const billNet = computeBillNetServer(e.app, bill)
  if (totalForBill > billNet) {
    throw new BadRequestError('Pinned allocations exceed the bill net payable.')
  }
}

function validateAuditCreate(e) {
  if (e.record.getString('collection') === 'purchase_bills') {
    const billId = e.record.getString('record_id')
    try {
      const bill = e.app.findRecordById('purchase_bills', billId)
      if (!bill.getBool('cancelled')) validateBillAllocationsCeiling(e.app, bill)
    } catch (err) {
      if (err instanceof BadRequestError) throw err
    }
  }
  if (e.auth) {
    const email = e.auth.getString('email') || e.auth.id
    if (email) e.record.set('actor', email)
  }
}

function autoWriteAuditIfDirect(e, collectionName, action, beforeExport) {
  if (e.app.isTransactional()) return
  try {
    const auditCol = e.app.findCollectionByNameOrId('purchase_audit_log')
    const row = new Record(auditCol)
    row.set('collection', collectionName)
    row.set('record_id', e.record.id)
    row.set('action', action)
    row.set('before_json', beforeExport ? JSON.stringify(beforeExport) : '')
    row.set('after_json', action === 'delete' ? '' : JSON.stringify(e.record.publicExport()))
    row.set('actor', e.auth ? (e.auth.getString('email') || e.auth.id) : '')
    e.app.save(row)
  } catch {
    // Do not fail in minimal schema tests without purchase_audit_log.
  }
}

module.exports = {
  lineAmountPaiseExact,
  computeBillNetServer,
  syncCastingLotForLine,
  validateLine,
  validateLineDelete,
  validateAdjustment,
  validateBillCreate,
  validateBillUpdate,
  validatePaymentCreate,
  validatePaymentUpdate,
  validateAllocation,
  validateAuditCreate,
  autoWriteAuditIfDirect,
}
