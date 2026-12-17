onRecordDeleteRequest(() => {
  throw new BadRequestError('Void the Casting session to preserve its history.')
}, 'casting_sessions')

onRecordUpdateRequest((e) => {
  const previous = e.app.findRecordById('casting_sessions', e.record.id)
  const wasVoided = previous.getBool('voided')
  const isVoided = e.record.getBool('voided')
  if (wasVoided && isVoided) throw new BadRequestError('Restore the session before editing it.')
  if (isVoided) {
    const reason = e.record.getString('void_reason').trim()
    if (!reason) throw new BadRequestError('A void reason is required.')
    e.record.set('void_reason', reason)
    e.record.set('voided_at', new Date().toISOString())
  } else {
    e.record.set('void_reason', '')
    e.record.set('voided_at', '')
  }
  e.next()
}, 'casting_sessions')

onRecordDeleteRequest((e) => {
  if (!e.app.isTransactional()) throw new BadRequestError('Casting details may only be replaced in a session edit batch.')
  const sessionId = e.record.collection().name === 'casting_batch_inputs'
    ? e.app.findRecordById('casting_batches', e.record.getString('batch')).getString('session')
    : e.record.getString('session')
  if (e.app.findRecordById('casting_sessions', sessionId).getBool('voided')) {
    throw new BadRequestError('Restore the session before editing its details.')
  }
  e.next()
}, 'casting_batches', 'casting_batch_inputs', 'casting_inputs')
