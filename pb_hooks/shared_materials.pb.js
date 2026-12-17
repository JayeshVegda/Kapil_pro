onRecordCreateRequest((e) => {
  const shared = require(__hooks + '/shared-materials.cjs')
  shared.applyPurchaseInput(e)
  e.next()
}, 'purchase_bill_lines')

onRecordUpdateRequest((e) => {
  const shared = require(__hooks + '/shared-materials.cjs')
  shared.applyPurchaseInput(e)
  e.next()
}, 'purchase_bill_lines')

onRecordCreateRequest((e) => {
  require(__hooks + '/shared-materials.cjs').enforceCatalogue(e)
  e.next()
}, 'purchase_items')

onRecordUpdateRequest((e) => {
  require(__hooks + '/shared-materials.cjs').enforceCatalogue(e)
  e.next()
}, 'purchase_items')

onRecordDeleteRequest((e) => {
  require(__hooks + '/shared-materials.cjs').guardDelete(e)
  e.next()
}, 'purchase_items')
