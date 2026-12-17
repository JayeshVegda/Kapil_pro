migrate((app) => {
  const sessions = app.findCollectionByNameOrId('casting_sessions')
  sessions.fields.add(new BoolField({ name: 'voided' }))
  sessions.fields.add(new TextField({ name: 'void_reason', max: 300 }))
  sessions.fields.add(new DateField({ name: 'voided_at' }))
  app.save(sessions)
}, (app) => {
  const sessions = app.findCollectionByNameOrId('casting_sessions')
  for (const name of ['voided', 'void_reason', 'voided_at']) sessions.fields.removeByName(name)
  app.save(sessions)
})
