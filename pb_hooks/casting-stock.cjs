function json(row, field) {
  return JSON.parse(row.getString(field) || 'null')
}

function list(app, name, filter, params = {}) {
  return app.findRecordsByFilter(name, filter, '', 0, 0, params)
}

function sources(row) {
  return json(row, 'stock_sources') || []
}

function balances(app, omitLot = '') {
  const totals = new Map()
  const add = ({ lotId, grams }) => totals.set(lotId, (totals.get(lotId) || 0) + grams)
  const allocated = list(app, 'casting_batch_inputs', 'stock_sources != null && batch.session.voided = false')
  for (const input of allocated) for (const source of sources(input)) add(source)
  const transfers = list(app, 'casting_stock_lots', 'kind = "mixed" && voided = false && id != {:id}', { id: omitLot })
  for (const lot of transfers) for (const source of json(lot, 'mixed_from') || []) add(source)
  return totals
}

function snapshot(app, picks, totals, date, prior = [], keepSnapshot = false) {
  if (!Array.isArray(picks) || picks.length > 50) throw new BadRequestError('Choose up to 50 stock lots per material.')
  return picks.map((pick) => {
    if (!pick || !/^[a-z0-9]{15}$/.test(pick.lotId) || !Number.isSafeInteger(pick.grams) || pick.grams <= 0) {
      throw new BadRequestError('Enter a valid lot and a positive weight.')
    }
    const lot = app.findRecordById('casting_stock_lots', pick.lotId)
    if (lot.getBool('voided') || lot.getString('received_on') > date) throw new BadRequestError('A selected stock lot is unavailable on this date.')
    const used = (totals.get(lot.id) || 0) + pick.grams
    if (used > lot.getInt('grams')) throw new BadRequestError('A selected lot does not have enough stock. Refresh and choose its remaining weight.')
    totals.set(lot.id, used)
    const existing = prior.find((source) => source.lotId === lot.id && source.grams === pick.grams &&
      source.rateMilli === pick.rateMilli && source.label === pick.label)
    const saved = keepSnapshot && Number.isSafeInteger(pick.rateMilli) && pick.rateMilli >= 0 && pick.rateMilli <= 1000000000 &&
      typeof pick.label === 'string' && pick.label.length > 0 && pick.label.length <= 120 ? pick : null
    return { lotId: lot.id, grams: pick.grams, rateMilli: saved?.rateMilli ?? existing?.rateMilli ?? lot.getInt('rate_milli'),
      label: saved?.label ?? existing?.label ?? lot.getString('label') }
  })
}

function requireBatch(e) {
  if (!e.app.isTransactional()) throw new BadRequestError('Save stock changes as a single transaction.')
}

function validateInput(e) {
  const data = json(e.record, 'stock_sources')
  if (data === null) return
  requireBatch(e)
  const batch = e.app.findRecordById('casting_batches', e.record.getString('batch'))
  const session = e.app.findRecordById('casting_sessions', batch.getString('session'))
  if (session.getBool('voided')) throw new BadRequestError('Restore the Casting session before allocating stock.')
  if (Array.isArray(data) && data.some((source) => {
    const lot = e.app.findRecordById('casting_stock_lots', source.lotId)
    return lot.getString('material_item') !== e.record.getString('shared_material')
  })) throw new BadRequestError('The selected stock must use the same shared material as the Casting row.')
  const verified = snapshot(e.app, data, balances(e.app), session.getString('date').slice(0, 10), [], true)
  if (verified.reduce((sum, item) => sum + item.grams, 0) > Math.round(e.record.getFloat('qty') * 1000)) {
    throw new BadRequestError('Allocated stock cannot exceed the material loaded.')
  }
  e.record.set('stock_sources', verified)
}

function verifySession(e) {
  const before = e.app.findRecordById('casting_sessions', e.record.id)
  if (e.record.getBool('voided')) return
  const inputs = list(e.app, 'casting_batch_inputs', 'batch.session = {:id} && stock_sources != null', { id: e.record.id })
  if (!inputs.length) return
  const date = e.record.getString('date').slice(0, 10)
  if (before.getBool('voided')) {
    requireBatch(e)
    const totals = balances(e.app)
    for (const input of inputs) snapshot(e.app, sources(input), totals, date)
  } else if (before.getString('date').slice(0, 10) !== date) {
    for (const input of inputs) for (const source of sources(input)) {
      const lot = e.app.findRecordById('casting_stock_lots', source.lotId)
      if (lot.getString('received_on') > date) throw new BadRequestError('The session date is before its selected stock lot.')
    }
  }
}

function receipt(app, row) {
  const bill = app.findRecordById('purchase_bills', row.getString('bill'))
  const adjustments = list(app, 'purchase_bardan', 'rate_line = {:id} && method = "deduct" && cancelled = false', { id: row.id })
  const less = adjustments.reduce((sum, adjustment) => sum + adjustment.getInt('bardan_g'), 0)
  const supplier = app.findRecordById('suppliers', bill.getString('supplier')).getString('company_name')
  const material = require(__hooks + '/shared-materials.cjs').resolve(app, row.getString('item'), row.getString('item_name'), true)
  return { id: row.id, material: material?.getString('name') || row.getString('item_name'), materialItem: material?.id || '', grams: Math.max(0, row.getInt('weight_g') - less), rateMilli: row.getInt('rate_milli'),
    date: bill.getString('date').slice(0, 10), label: supplier + ' · ' + bill.getString('in_no'), voided: bill.getBool('cancelled') }
}

function validateLot(e, updating) {
  requireBatch(e)
  const lot = e.record
  const previous = updating ? e.app.findRecordById('casting_stock_lots', lot.id) : null
  const previousSource = previous?.getString('purchase_line') || ''
  const purchaseLine = lot.getString('purchase_line')
  const kind = lot.getString('kind')
  if (previous && (purchaseLine !== previousSource || kind !== previous.getString('kind'))) {
    throw new BadRequestError('The lot type and purchase reference stay with the original lot.')
  }
  if (kind === 'purchase' && !previous) {
    const source = receipt(e.app, e.app.findRecordById('purchase_bill_lines', purchaseLine))
    if (source.voided || !source.grams || !source.materialItem) throw new BadRequestError('This purchase line is unavailable for stock.')
    lot.set('received_on', source.date)
    lot.set('label', source.label)
    lot.set('material', source.material)
    lot.set('material_item', source.materialItem)
    lot.set('grams', source.grams)
    lot.set('rate_milli', source.rateMilli)
  }
  const material = require(__hooks + '/shared-materials.cjs').resolve(e.app, lot.getString('material_item'), '', true)
  if (!material && !lot.getBool('voided')) throw new BadRequestError('Choose a shared Casting material for this lot.')
  if (material) {
    lot.set('material_item', material.id)
    lot.set('material', material.getString('name'))
  }
  const totals = balances(e.app, lot.id)
  const used = totals.get(lot.id) || 0
  if (!lot.getString('reason').trim()) throw new BadRequestError('Enter a reason for the stock change.')
  if (previous && used && previous.getString('material_item') !== lot.getString('material_item')) throw new BadRequestError('A used lot must keep its shared material.')
  if (previous && used && lot.getString('received_on') !== previous.getString('received_on')) throw new BadRequestError('A used lot must keep its receipt date.')
  if (kind === 'mixed') {
    const picks = json(lot, 'mixed_from') || []
    if (!picks.length || picks.some((pick) => pick.lotId === lot.id)) throw new BadRequestError('Select source lots for the mixed pile.')
    if (picks.some((pick) => e.app.findRecordById('casting_stock_lots', pick.lotId).getString('kind') === 'mixed')) {
      throw new BadRequestError('Choose original lots to build a mixed pile.')
    }
    if (previous && JSON.stringify(picks) !== JSON.stringify(json(previous, 'mixed_from'))) throw new BadRequestError('Void and recreate a mixed pile to change its source quantities.')
    if (!lot.getBool('voided')) {
      const blend = snapshot(e.app, picks, totals, lot.getString('received_on'), json(previous || lot, 'mixed_from') || [])
      const grams = blend.reduce((sum, source) => sum + source.grams, 0)
      lot.set('mixed_from', blend)
      lot.set('grams', grams)
      if (!previous) lot.set('rate_milli', Math.round(blend.reduce((sum, source) => sum + source.grams * source.rateMilli, 0) / grams))
    }
  } else if (json(lot, 'mixed_from')?.length) throw new BadRequestError('Source transfers are only available for mixed piles.')
  if ((lot.getBool('voided') ? 0 : lot.getInt('grams')) < used) throw new BadRequestError('This lot is already in use. Reallocate the sessions or mixed pile before reducing its stock.')
  e.next()
  const change = new Record(e.app.findCollectionByNameOrId('casting_stock_history'))
  change.set('lot', lot.id)
  change.set('actor', e.auth?.id || '')
  change.set('change', { before: previous?.publicExport() || null, after: lot.publicExport() })
  e.app.save(change)
}

module.exports = { list, balances, validateInput, verifySession, validateLot, receipt }
