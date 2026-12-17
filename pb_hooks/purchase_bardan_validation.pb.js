// These request hooks use the transactional app provided by PocketBase for /api/batch.
onRecordCreateRequest((e) => {
  require(__hooks + '/purchase-bardan-validation.cjs').validate(e)
  e.next()
}, 'purchase_bardan')

onRecordUpdateRequest((e) => {
  const before = e.app.findRecordById('purchase_bardan', e.record.id)
  if (e.record.getInt('revision') !== before.getInt('revision') + 1) {
    throw new BadRequestError('The Bardan entry changed. Reopen the bill and review it.')
  }
  if (before.getBool('cancelled')) throw new BadRequestError('This Bardan entry is already voided.')
  if (e.record.getBool('cancelled') && !e.record.getString('cancel_reason').trim()) {
    throw new BadRequestError('A Bardan void reason is required.')
  }
  require(__hooks + '/purchase-bardan-validation.cjs').validate(e)
  e.next()
}, 'purchase_bardan')

onRecordDeleteRequest(() => {
  throw new BadRequestError('Void the Bardan entry to preserve its history.')
}, 'purchase_bardan')

onRecordUpdateRequest((e) => {
  const original = e.app.findRecordById('purchase_bills', e.record.id)
  const changesAdvanceScope = e.record.getBool('cancelled') && !original.getBool('cancelled') ||
    e.record.getString('supplier') !== original.getString('supplier') ||
    e.record.getString('pool') !== original.getString('pool')
  if (changesAdvanceScope) {
    const entries = e.app.findRecordsByFilter('purchase_bardan',
      'bill = {:bill} && method = "advance" && cancelled = false', '', 1, 0, { bill: e.record.id })
    if (entries.length) throw new BadRequestError('Void the Bardan advance before voiding the bill or changing its supplier or pool.')
  }
  e.next()
}, 'purchase_bills')

const syncLotOnBardanChange = (e) => {
  const lineId = e.record.getString('rate_line')
  if (lineId) {
    try {
      const line = e.app.findRecordById('purchase_bill_lines', lineId)
      require(__hooks + '/purchase-integrity.cjs').syncCastingLotForLine(e.app, line, {
        authId: e.auth ? e.auth.id : '',
      })
    } catch (err) {
      if (err instanceof BadRequestError) throw err
    }
  }
  e.next()
}

onRecordAfterCreateSuccess(syncLotOnBardanChange, 'purchase_bardan')
onRecordAfterUpdateSuccess(syncLotOnBardanChange, 'purchase_bardan')
