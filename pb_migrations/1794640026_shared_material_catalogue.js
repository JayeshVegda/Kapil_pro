migrate((app) => {
  const master = app.findCollectionByNameOrId('purchase_items')
  const legacy = app.findCollectionByNameOrId('casting_materials')
  master.fields.add(new TextField({ name: 'legacy_ids', max: 10000 }))
  master.fields.add(new BoolField({ name: 'casting_enabled' }))
  master.fields.add(new RelationField({ name: 'merged_into', collectionId: master.id, maxSelect: 1 }))
  app.save(master)
  legacy.fields.add(new RelationField({ name: 'shared_material', collectionId: master.id, maxSelect: 1 }))
  legacy.createRule = null
  legacy.updateRule = null
  legacy.deleteRule = null
  app.save(legacy)

  const confirmed = [
    { name: 'Pata', aliases: [] },
    { name: 'Brass', aliases: ['Brass Scrap'] },
    { name: 'Aux Chol', aliases: ['Chol'] },
    { name: 'Lead', aliases: ['Sisu'] },
    { name: 'Zinc', aliases: ['Merobal', 'Marobol'] },
  ]
  const names = new Map()
  for (const { name, aliases } of confirmed) {
    let item
    try { item = app.findFirstRecordByData(master, 'name', name) }
    catch { item = new Record(master); item.set('name', name); item.set('active', true) }
    const updated = new Map((item.getString('aliases').split(/[\n,]/).map((alias) => alias.trim()).filter(Boolean)).map((alias) => [alias.toLowerCase(), alias]))
    for (const alias of aliases) updated.set(alias.toLowerCase(), alias)
    item.set('aliases', [...updated.values()].join('\n'))
    item.set('casting_enabled', true)
    app.save(item)
    for (const label of [name, ...aliases]) names.set(label.toLowerCase(), item.id)
  }

  const purchaseRemaps = new Map()
  for (const item of app.findRecordsByFilter(master, 'id != ""', '', 0, 0)) {
    const key = item.getString('name').trim().toLowerCase()
    const target = names.get(key)
    if (target && target !== item.id) {
      item.set('active', false)
      item.set('casting_enabled', false)
      item.set('merged_into', target)
      app.save(item)
      purchaseRemaps.set(item.id, target)
    }
  }
  const castingRemaps = new Map()
  for (const item of app.findRecordsByFilter(legacy, 'id != ""', '', 0, 0)) {
    const key = item.getString('name').trim().toLowerCase()
    let target = names.get(key)
    const counts = new DynamicModel({ total: 0 })
    app.db().newQuery(`SELECT
      (SELECT count(*) FROM casting_batch_inputs WHERE material = {:id} OR lower(trim(material_name)) = {:name}) +
      (SELECT count(*) FROM casting_inputs WHERE material = {:id} OR lower(trim(material_name)) = {:name}) total`)
      .bind({ id: item.id, name: key }).one(counts)
    if (!target && Number(counts.total) > 0) {
      let saved
      try { saved = app.findFirstRecordByData(master, 'name', item.getString('name')) }
      catch {
        saved = new Record(master)
        saved.set('name', item.getString('name'))
        saved.set('active', item.getBool('is_active'))
        saved.set('aliases', item.getString('aliases'))
      }
      saved.set('casting_enabled', true)
      app.save(saved)
      target = saved.id
      names.set(key, target)
    }
    if (target) {
      castingRemaps.set(item.id, target)
      item.set('shared_material', target)
    }
    item.set('is_active', false)
    app.save(item)
  }

  for (const id of new Set([...purchaseRemaps.values(), ...castingRemaps.values()])) {
    const related = [...purchaseRemaps, ...castingRemaps].filter((pair) => pair[1] === id).map((pair) => pair[0])
    const item = app.findRecordById(master, id)
    item.set('legacy_ids', related.join(','))
    app.save(item)
  }

  for (const table of ['casting_inputs', 'casting_batch_inputs']) {
    const collection = app.findCollectionByNameOrId(table)
    collection.fields.add(new RelationField({ name: 'shared_material', collectionId: master.id, maxSelect: 1 }))
    app.save(collection)
    for (const [name, id] of names) {
      app.db().newQuery(`UPDATE ${table} SET shared_material={:id} WHERE lower(trim(material_name))={:name}`).bind({ id, name }).execute()
    }
    for (const [old, id] of castingRemaps) {
      app.db().newQuery(`UPDATE ${table} SET shared_material={:id} WHERE material={:old}`).bind({ id, old }).execute()
    }
  }
  for (const [old, id] of purchaseRemaps) {
    app.db().newQuery('UPDATE purchase_bill_lines SET item={:id} WHERE item={:old}').bind({ id, old }).execute()
  }
  for (const [name, id] of names) {
    app.db().newQuery("UPDATE purchase_bill_lines SET item={:id} WHERE item='' AND lower(trim(item_name))={:name}").bind({ id, name }).execute()
  }

  const lots = app.findCollectionByNameOrId('casting_stock_lots')
  lots.fields.add(new RelationField({ name: 'material_item', collectionId: master.id, maxSelect: 1 }))
  app.save(lots)
  app.db().newQuery(`UPDATE casting_stock_lots
    SET material_item = coalesce((SELECT item FROM purchase_bill_lines WHERE id = casting_stock_lots.purchase_line), '')
    WHERE purchase_line != ''`).execute()
  for (const [name, id] of names) {
    app.db().newQuery("UPDATE casting_stock_lots SET material_item={:id} WHERE material_item='' AND lower(trim(material))={:name}").bind({ id, name }).execute()
  }
})
