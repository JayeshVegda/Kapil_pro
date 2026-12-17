// Purchase integrity & financial invariant hooks (server boundary).

onRecordCreateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateBillCreate(e)
  e.next()
}, 'purchase_bills')

onRecordUpdateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateBillUpdate(e)
  e.next()
}, 'purchase_bills')

onRecordDeleteRequest(() => {
  throw new BadRequestError('Void purchase bills instead of deleting them.')
}, 'purchase_bills')

onRecordCreateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateLine(e, false)
  e.next()
}, 'purchase_bill_lines')

onRecordUpdateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateLine(e, true)
  e.next()
}, 'purchase_bill_lines')

onRecordDeleteRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateLineDelete(e)
  e.next()
}, 'purchase_bill_lines')

onRecordCreateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateAdjustment(e)
  e.next()
}, 'purchase_bill_adjustments')

onRecordUpdateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateAdjustment(e)
  e.next()
}, 'purchase_bill_adjustments')

onRecordCreateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validatePaymentCreate(e)
  e.next()
}, 'supplier_payments')

onRecordUpdateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validatePaymentUpdate(e)
  e.next()
}, 'supplier_payments')

onRecordDeleteRequest(() => {
  throw new BadRequestError('Void supplier payments instead of deleting them.')
}, 'supplier_payments')

onRecordCreateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateAllocation(e, false)
  e.next()
}, 'supplier_payment_allocations')

onRecordUpdateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateAllocation(e, true)
  e.next()
}, 'supplier_payment_allocations')

onRecordCreateRequest((e) => {
  require(__hooks + '/purchase-integrity.cjs').validateAuditCreate(e)
  e.next()
}, 'purchase_audit_log')

// Fallback audit rows for any non-batched direct API mutations on financial tables.
const auditedCollections = [
  'purchase_bills',
  'purchase_bill_lines',
  'purchase_bill_adjustments',
  'purchase_bardan',
  'supplier_payments',
  'supplier_payment_allocations',
]

onRecordAfterCreateSuccess((e) => {
  require(__hooks + '/purchase-integrity.cjs').autoWriteAuditIfDirect(e, e.record.collection().name, 'create', null)
  e.next()
}, ...auditedCollections)

onRecordAfterUpdateSuccess((e) => {
  require(__hooks + '/purchase-integrity.cjs').autoWriteAuditIfDirect(e, e.record.collection().name, 'update', null)
  e.next()
}, ...auditedCollections)

onRecordAfterDeleteSuccess((e) => {
  require(__hooks + '/purchase-integrity.cjs').autoWriteAuditIfDirect(e, e.record.collection().name, 'delete', e.record.publicExport())
  e.next()
}, ...auditedCollections)
