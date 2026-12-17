/// <reference path="../pb_data/types.d.ts" />
onRecordCreateRequest((e) => {
  if (!e.record.collection().fields.getByName('standalone_draft')) return e.next()
  const note = e.record.getString('note')
  const billRef = /^quick payment with bill\s+(\d+\/\d+)/i.exec(note)?.[1] || ''
  const attached = Boolean(billRef)
  const linked = e.record.getString('standalone_draft')
  const saleDraftReceipt = Boolean(linked) || /^receipt via muse\b/i.test(note)
  if (!attached && !saleDraftReceipt) return e.next()
  const customer = e.record.getString('customer')
  const date = e.record.getString('date').slice(0, 10)
  const amount = e.record.getFloat('amount')
  if (!customer || !date || !(amount > 0)) return e.next()
  if (attached && linked) {
    const draft = e.app.findRecordById('payment_drafts', linked)
    if (draft.getString('status') !== 'pending_review' || draft.getString('converted_payment') ||
        draft.getString('customer') !== customer || draft.getString('date').slice(0, 10) !== date ||
        draft.getFloat('amount') !== amount || draft.getString('mode') !== e.record.getString('mode')) {
      throw new BadRequestError('Linked receipt changed or was processed. Reopen the Sales draft and review it again.')
    }
  }
  if (!attached && linked) {
    const billDrafts = new DynamicModel({ count: 0 })
    e.app.db().newQuery(`SELECT COUNT(*) AS count FROM bill_draft_payments p
      JOIN bill_drafts b ON b.id=p.draft WHERE p.standalone_draft={:linked} AND b.status='pending_review'`)
      .bind({ linked }).one(billDrafts)
    if (billDrafts.count) throw new BadRequestError('This receipt is linked to a pending bill. Confirm that bill instead, or reject it first if the link is wrong.')
  }
  const posted = new DynamicModel({ count: 0 })
  e.app.db().newQuery(`SELECT COUNT(*) AS count FROM payments WHERE customer={:customer}
    AND substr(date,1,10)={:date} AND amount={:amount} AND (
      ({:isAttached}=1 AND lower(trim(note)) != {:ownNote} AND lower(trim(note)) NOT LIKE {:ownPrefix})
      OR ({:isAttached}=0 AND lower(trim(note)) LIKE '%quick payment with bill %'))`)
    .bind({ customer, date, amount, isAttached: attached ? 1 : 0,
      ownNote: 'quick payment with bill ' + billRef, ownPrefix: 'quick payment with bill ' + billRef + ' - %' }).one(posted)
  if (posted.count) throw new BadRequestError('A receipt with the same customer, date and amount is already posted. Review the existing payment before trying again.')
  if (attached) {
    const pending = new DynamicModel({ count: 0 })
    e.app.db().newQuery(`SELECT COUNT(*) AS count FROM payment_drafts WHERE customer={:customer}
      AND substr(date,1,10)={:date} AND amount={:amount} AND status='pending_review' AND id!={:linked}`)
      .bind({ customer, date, amount, linked }).one(pending)
    if (pending.count) throw new BadRequestError('A matching standalone receipt draft needs review. Link it to this bill or reject the confirmed duplicate before posting.')
  }
  e.next()
}, 'payments')
