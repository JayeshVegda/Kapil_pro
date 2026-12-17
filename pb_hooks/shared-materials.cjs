function keys(item) {
  return [item.getString('name'), ...item.getString('aliases').split(/[\n,]/)]
    .map((name) => name.trim().toLowerCase()).filter(Boolean)
}

function resolve(app, id, name, casting) {
  if (id) {
    try {
      let item = app.findRecordById('purchase_items', id)
      const target = item.getString('merged_into')
      if (target) item = app.findRecordById('purchase_items', target)
      return !casting || item.getBool('casting_enabled') ? item : null
    } catch {
      // Earlier clients and pending drafts may still supply the retired Casting ID.
    }
  }
  const label = name.trim().toLowerCase()
  const matched = app.findRecordsByFilter('purchase_items', 'active = true && merged_into = ""', '', 0, 0)
    .filter((item) => (!casting || item.getBool('casting_enabled')) &&
      (id ? item.getString('legacy_ids').split(',').includes(id) : keys(item).includes(label)))
  return matched.length === 1 ? matched[0] : null
}

function applyCastingInput(e) {
  const item = resolve(e.app, e.record.getString('shared_material') || e.record.getString('material'), e.record.getString('material_name'), true)
  if (!item) throw new BadRequestError('Choose a material enabled for Casting in the Materials catalogue.')
  e.record.set('shared_material', item.id)
}

function applyPurchaseInput(e) {
  const id = e.record.getString('item')
  if (!id) return
  const item = resolve(e.app, id, e.record.getString('item_name'), false)
  if (!item) throw new BadRequestError('Choose a material from the Materials catalogue.')
  e.record.set('item', item.id)
}

function enforceCatalogue(e) {
  const record = e.record
  if (record.getString('merged_into')) throw new BadRequestError('This material was merged. Edit its replacement in Materials.')
  const existing = e.app.findRecordsByFilter('purchase_items', 'merged_into = "" && id != {:id}', '', 0, 0, { id: record.id })
  const names = new Set(keys(record))
  if (existing.some((item) => keys(item).some((key) => names.has(key)))) {
    throw new BadRequestError('This name or alias is already assigned to another material.')
  }
}

function guardDelete(e) {
  const id = e.record.id
  for (const [name, field] of [['purchase_bill_lines','item'],['casting_batch_inputs','shared_material'],['casting_inputs','shared_material'],['casting_stock_lots','material_item'],['purchase_items','merged_into'],['casting_materials','shared_material']]) {
    if (e.app.findRecordsByFilter(name, field + ' = {:id}', '', 1, 0, { id }).length) {
      throw new BadRequestError('This material is linked to saved records. Deactivate it instead.')
    }
  }
}

module.exports = { resolve, applyCastingInput, applyPurchaseInput, enforceCatalogue, guardDelete }
