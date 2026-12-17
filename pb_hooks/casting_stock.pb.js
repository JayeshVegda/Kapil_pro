onRecordCreateRequest((e) => {
  require(__hooks + '/shared-materials.cjs').applyCastingInput(e)
  require(__hooks + '/casting-stock.cjs').validateInput(e)
  e.next()
}, 'casting_batch_inputs')

onRecordUpdateRequest((e) => {
  const old = e.app.findRecordById('casting_batch_inputs', e.record.id)
  if (old.getString('stock_sources') || e.record.getString('stock_sources')) {
    if (old.getString('stock_sources') !== e.record.getString('stock_sources') || old.getFloat('qty') !== e.record.getFloat('qty') || old.getString('batch') !== e.record.getString('batch')) {
      throw new BadRequestError('Edit stock allocations from the Casting session.')
    }
  }
  e.next()
}, 'casting_batch_inputs')

onRecordUpdateRequest((e) => {
  require(__hooks + '/casting-stock.cjs').verifySession(e)
  e.next()
}, 'casting_sessions')

onRecordCreateRequest((e) => require(__hooks + '/casting-stock.cjs').validateLot(e, false), 'casting_stock_lots')
onRecordUpdateRequest((e) => require(__hooks + '/casting-stock.cjs').validateLot(e, true), 'casting_stock_lots')
onRecordDeleteRequest(() => { throw new BadRequestError('Void this stock lot to preserve its history.') }, 'casting_stock_lots')

routerAdd('GET', '/api/kapil/casting-stock', (e) => {
  if (!e.auth || e.auth.getString('role') === 'muse') throw new ForbiddenError('Casting stock is for operators.')
  const stock = require(__hooks + '/casting-stock.cjs')
  const totals = stock.balances(e.app)
  const raw = stock.list(e.app, 'casting_stock_lots', 'id != ""')
  const registered = new Set(raw.filter((lot) => !lot.getBool('voided')).map((lot) => lot.getString('purchase_line')).filter(Boolean))
  const receipts = stock.list(e.app, 'purchase_bill_lines', 'bill.cancelled = false').map((row) => stock.receipt(e.app, row))
  const receiptMap = new Map(receipts.map((row) => [row.id, row]))
  const lots = raw.map((lot) => {
    const id = lot.id
    const source = lot.getString('purchase_line')
    const receipt = receiptMap.get(source)
    const materialItem = lot.getString('material_item')
    const material = materialItem ? e.app.findRecordById('purchase_items', materialItem).getString('name') : lot.getString('material')
    return { id, label: lot.getString('label'), material, materialItem, date: lot.getString('received_on'),
      kind: lot.getString('kind'), rateMilli: lot.getInt('rate_milli'), grams: lot.getInt('grams'),
      usedGrams: totals.get(id) || 0, voided: lot.getBool('voided'), reason: lot.getString('reason'),
      changedReceipt: Boolean(source && (!receipt || receipt.grams !== lot.getInt('grams') || receipt.rateMilli !== lot.getInt('rate_milli'))) }
  })
  return e.json(200, { lots, receipts: receipts.map((row) => ({ ...row, registered: registered.has(row.id) })) })
}, $apis.requireAuth('users'))
