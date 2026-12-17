/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  for (const table of ['bill_draft_payments', 'payments']) {
    const c = app.findCollectionByNameOrId(table)
    c.fields.add(new Field({ name: 'standalone_draft', type: 'text', max: 15, pattern: '^[a-z0-9]{15}$' }))
    if (table === 'payments') c.indexes.push("CREATE UNIQUE INDEX idx_sales_receipt_draft_payment ON payments (standalone_draft) WHERE standalone_draft != ''")
    app.save(c)
  }
}, (app) => {
  for (const table of ['payments', 'bill_draft_payments']) {
    const c = app.findCollectionByNameOrId(table)
    c.indexes = c.indexes.filter((sql) => !sql.includes('idx_sales_receipt_draft_payment'))
    c.fields.removeByName('standalone_draft')
    app.save(c)
  }
})
