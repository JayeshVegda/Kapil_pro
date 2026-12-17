/// <reference path="../pb_data/types.d.ts" />
// Purchase integrity guards:
// - optimistic concurrency revision fields on purchase_bills & supplier_payments
// - cross-device client_request_id with partial unique indexes
migrate((app) => {
  const bills = app.findCollectionByNameOrId('purchase_bills')
  bills.fields.add(new NumberField({ name: 'revision', onlyInt: true, min: 0 }))
  bills.fields.add(new TextField({ name: 'client_request_id', max: 64 }))
  bills.indexes.push("CREATE UNIQUE INDEX idx_purchase_bills_client_request ON purchase_bills (client_request_id) WHERE client_request_id != ''")
  app.save(bills)

  const payments = app.findCollectionByNameOrId('supplier_payments')
  payments.fields.add(new NumberField({ name: 'revision', onlyInt: true, min: 0 }))
  payments.fields.add(new TextField({ name: 'client_request_id', max: 64 }))
  payments.indexes.push("CREATE UNIQUE INDEX idx_supplier_payments_client_request ON supplier_payments (client_request_id) WHERE client_request_id != ''")
  app.save(payments)
}, (app) => {
  const bills = app.findCollectionByNameOrId('purchase_bills')
  bills.indexes = bills.indexes.filter((index) => !index.includes('idx_purchase_bills_client_request'))
  for (const name of ['revision', 'client_request_id']) bills.fields.removeByName(name)
  app.save(bills)

  const payments = app.findCollectionByNameOrId('supplier_payments')
  payments.indexes = payments.indexes.filter((index) => !index.includes('idx_supplier_payments_client_request'))
  for (const name of ['revision', 'client_request_id']) payments.fields.removeByName(name)
  app.save(payments)
})
