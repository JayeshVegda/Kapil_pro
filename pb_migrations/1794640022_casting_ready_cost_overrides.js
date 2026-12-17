/// <reference path="../pb_data/types.d.ts" />
migrate((app) => {
  const collection = app.findCollectionByNameOrId('casting_sessions')
  collection.fields.add(new Field({ name: 'ready_cost_overrides', type: 'json', maxSize: 1024 }))
  app.save(collection)
}, (app) => {
  const collection = app.findCollectionByNameOrId('casting_sessions')
  collection.fields.removeByName('ready_cost_overrides')
  app.save(collection)
})
