/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const bardan = app.findCollectionByNameOrId('purchase_bardan')
  const payments = app.findCollectionByNameOrId('supplier_payments')
  bardan.fields.add(new NumberField({ name: 'bag_count', onlyInt: true, min: 0 }))
  bardan.fields.add(new NumberField({ name: 'revision', onlyInt: true, min: 0 }))
  bardan.fields.add(new BoolField({ name: 'cancelled' }))
  bardan.fields.add(new TextField({ name: 'cancel_reason' }))
  bardan.fields.add(new RelationField({ name: 'advance_payment', collectionId: payments.id, maxSelect: 1 }))
  bardan.indexes.push("CREATE UNIQUE INDEX idx_bardan_advance_payment ON purchase_bardan (advance_payment) WHERE advance_payment != ''")
  app.save(bardan)
}, (app) => {
  const bardan = app.findCollectionByNameOrId('purchase_bardan')
  bardan.indexes = bardan.indexes.filter((index) => !index.includes('idx_bardan_advance_payment'))
  for (const name of ['bag_count', 'revision', 'cancelled', 'cancel_reason', 'advance_payment']) bardan.fields.removeByName(name)
  app.save(bardan)
})
