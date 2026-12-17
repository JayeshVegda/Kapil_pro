import { afterAll, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { resolve, join } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const binary = join(root, process.platform === 'win32' ? 'runtime/bin/pocketbase.exe' : 'runtime/bin/pocketbase')
const schemaMigration = join(root, 'pb_migrations/1794640008_created_purchase_bill_drafts.js')
const stagedRules = join(root, 'pb_migrations/1794640009_tighten_sales_and_purchase_draft_rules.js')
const paymentSchemaMigration = join(root, 'pb_migrations/1794640012_created_purchase_payment_drafts.js')
const castingSchemaMigration = join(root, 'pb_migrations/1794640013_created_casting_session_drafts.js')
const paymentReadRules = join(root, 'pb_migrations/1794640016_scope_purchase_payment_draft_reads.js')
const purchaseActionSchema = join(root, 'pb_migrations/1794640017_create_muse_purchase_action_drafts.js')
const salesIdempotencySchema = join(root, 'pb_migrations/1794640018_muse_sales_draft_idempotency.js')
const linkedDraftSchema = join(root, 'pb_migrations/1794640019_link_muse_party_drafts.js')
const reviewSchema = join(root, 'pb_migrations/1794640020_muse_review_and_party_creation.js')
const attachedReceipts = join(root, 'pb_migrations/1794640021_sales_attached_receipt_links.js')
const readyOverridesMigration = join(root, 'pb_migrations/1794640022_casting_ready_cost_overrides.js')
const temp = mkdtempSync(join(root, 'node_modules', '.kapil-muse-rules-'))
const migrationsDir = join(temp, 'migrations')
const dataDir = join(temp, 'data')
mkdirSync(migrationsDir)
mkdirSync(dataDir)

let pocketbase: ChildProcess | undefined

afterAll(async () => {
  if (pocketbase && pocketbase.exitCode === null) {
    pocketbase.kill('SIGTERM')
    await new Promise<void>((done) => pocketbase?.once('exit', () => done()))
  }
  rmSync(temp, { recursive: true, force: true })
})

function minimalCollection(name: string) {
  return `app.save(new Collection({name: '${name}', type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: ''}))`
}

async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No disposable port')
  const port = address.port
  await new Promise<void>((ok) => server.close(() => ok()))
  return port
}

async function startPocketBase(port: number) {
  let output = ''
  pocketbase = spawn(binary, ['serve', '--dir', dataDir, '--http', `127.0.0.1:${port}`, '--migrationsDir', migrationsDir, '--hooksDir', join(root, 'pb_hooks')], { stdio: ['ignore', 'pipe', 'pipe'] })
  pocketbase.stdout?.on('data', (chunk: Buffer) => { output += String(chunk).slice(-1000) })
  pocketbase.stderr?.on('data', (chunk: Buffer) => { output += String(chunk).slice(-1000) })
  const url = `http://127.0.0.1:${port}`
  for (let attempt = 0; attempt < 80; attempt++) {
    if (pocketbase.exitCode !== null) throw new Error(`Disposable PocketBase exited: ${output}`)
    try {
      if ((await fetch(`${url}/api/health`)).ok) return url
    } catch { /* wait for startup */ }
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`Disposable PocketBase did not start: ${output}`)
}

async function stopPocketBase() {
  if (!pocketbase) return
  const process = pocketbase
  process.kill('SIGTERM')
  await new Promise<void>((done) => process.once('exit', () => done()))
  pocketbase = undefined
}

it.skipIf(!existsSync(binary))('accepts anonymous Muse draft before staged rules, rejects it after rules', async () => {
  const baseline = `migrate((app) => {
    const settings = app.settings()
    settings.batch.enabled = true
    app.save(settings)
    const users = app.findCollectionByNameOrId('users')
    users.fields.add(new Field({name: 'role', type: 'select', values: ['operator', 'muse']}))
    app.save(users)
    for (const role of ['operator', 'muse']) {
      const account = new Record(users)
      account.set('email', role + '@disposable.invalid')
      account.set('password', 'disposable-only-12345')
      account.set('role', role)
      app.save(account)
    }
    ${['bills', 'bill_items', 'items', 'brass_rates', 'casting_sessions', 'casting_batches', 'casting_batch_inputs', 'casting_materials'].map(minimalCollection).join('\n    ')}
    const receiptFields = () => [{name: 'customer', type: 'text'}, {name: 'date', type: 'date'}, {name: 'amount', type: 'number'}, {name: 'mode', type: 'text'}, {name: 'note', type: 'text'}]
    app.save(new Collection({name: 'payments', type: 'base', listRule: '', viewRule: '', createRule: '', fields: receiptFields()}))
    app.save(new Collection({name: 'app_settings', type: 'base', fields: [{name: 'purchase_enabled', type: 'bool'}]}))
    app.save(new Collection({name: 'purchase_audit_log', type: 'base', listRule: '', fields:
      ['collection', 'record_id', 'action', 'before_json', 'after_json', 'actor'].map(name => ({name, type: 'text'})),
    }))
    for (const name of ['purchase_bills', 'supplier_payments']) {
      app.save(new Collection({name, type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: '', fields: [{name: 'supplier', type: 'text'}]}))
    }
    for (const name of ['customers', 'suppliers']) {
      app.save(new Collection({ name, type: 'base', listRule: '', viewRule: '', fields: [
        { name: 'company_name', type: 'text', required: true },
        { name: 'name', type: 'text' }, { name: 'aliases', type: 'text' },
        { name: 'active', type: 'bool' }, { name: 'opening_balance', type: 'number' },
        { name: 'opening_kacha_paise', type: 'number' }, { name: 'opening_gst_paise', type: 'number' }, { name: 'opening_balance_date', type: 'text' },
      ] }))
    }
    for (const [name, converted] of [['bill_drafts', 'converted_bill'], ['payment_drafts', 'converted_payment']]) {
      app.save(new Collection({name, type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: '', fields: [
        {name: 'created_by', type: 'relation', collectionId: app.findCollectionByNameOrId('users').id, maxSelect: 1},
        {name: 'status', type: 'select', values: ['pending_review', 'approved', 'rejected'], maxSelect: 1},
        {name: converted, type: 'text'},
        ...(name === 'payment_drafts' ? receiptFields() : []),
      ]}))
    }
    for (const name of ['bill_draft_items', 'bill_draft_payments']) {
      app.save(new Collection({name, type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: '', fields: [
        {name: 'draft', type: 'relation', collectionId: app.findCollectionByNameOrId('bill_drafts').id, maxSelect: 1},
      ]}))
    }
  }, (app) => {})`
  writeFileSync(join(migrationsDir, '1794640000_test_baseline.js'), baseline)
  copyFileSync(schemaMigration, join(migrationsDir, '1794640008_created_purchase_bill_drafts.js'))
  const port = await freePort()
  let url = await startPocketBase(port)
  const stage = (source: string) => fetch(`${url}/api/collections/purchase_bill_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload: { date: '2026-11-15', lines: [{ weight_g: 1000, rate_milli: 450000, amount_paise: 45000 }] }, schema_version: 1, status: 'pending_review', source_message_id: source }),
  })
  const before = await stage('anonymous-before')
  expect(before.status).toBe(200)
  const beforeBody = await before.json() as { created_by?: string }
  expect(beforeBody.created_by ?? '').toBe('')
  expect((await stage('anonymous-before')).status).toBe(400) // unique source ID
  const anonymousApproved = await fetch(`${url}/api/collections/purchase_bill_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ payload: {}, schema_version: 2, status: 'approved', source_message_id: 'anonymous-approved' }),
  })
  expect(anonymousApproved.status).toBe(400)

  await stopPocketBase()
  copyFileSync(stagedRules, join(migrationsDir, '1794640009_tighten_sales_and_purchase_draft_rules.js'))
  copyFileSync(paymentSchemaMigration, join(migrationsDir, '1794640012_created_purchase_payment_drafts.js'))
  copyFileSync(paymentReadRules, join(migrationsDir, '1794640016_scope_purchase_payment_draft_reads.js'))
  copyFileSync(purchaseActionSchema, join(migrationsDir, '1794640017_create_muse_purchase_action_drafts.js'))
  copyFileSync(salesIdempotencySchema, join(migrationsDir, '1794640018_muse_sales_draft_idempotency.js'))
  copyFileSync(linkedDraftSchema, join(migrationsDir, '1794640019_link_muse_party_drafts.js'))
  copyFileSync(reviewSchema, join(migrationsDir, '1794640020_muse_review_and_party_creation.js'))
  copyFileSync(attachedReceipts, join(migrationsDir, '1794640021_sales_attached_receipt_links.js'))
  copyFileSync(readyOverridesMigration, join(migrationsDir, '1794640022_casting_ready_cost_overrides.js'))
  copyFileSync(castingSchemaMigration, join(migrationsDir, '1794640013_created_casting_session_drafts.js'))
  url = await startPocketBase(port)
  const after = await stage('anonymous-after')
  expect(after.status).toBe(400)

  const auth = async (role: string) => {
    const response = await fetch(`${url}/api/collections/users/auth-with-password`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ identity: `${role}@disposable.invalid`, password: 'disposable-only-12345' }),
    })
    expect(response.status).toBe(200)
    return response.json() as Promise<{ token: string; record: { id: string } }>
  }
  const muse = await auth('muse')
  const operator = await auth('operator')
  const createParty = (body: object, token = muse.token) => fetch(url + '/api/kapil/muse/create-party', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify(body),
  })
  for (const module of ['purchase', 'sales']) {
    const proposal = { module, name: 'Demo One', sourceId: 'create-demo-one' }
    expect((await createParty(proposal, operator.token)).status).toBe(403)
    expect((await createParty({ ...proposal, opening_balance: 1234 })).status).toBe(422)
    const created = await createParty(proposal)
    expect(created.status).toBe(201)
    const party = await created.json() as { id: string }
    expect(await (await createParty(proposal)).json()).toMatchObject({ id: party.id, name: 'Demo One', reused: true })
    expect((await createParty({ ...proposal, name: 'Demo Two' })).status).toBe(409)
    const list = await fetch(url + '/api/collections/' + (module === 'sales' ? 'customers' : 'suppliers') + '/records', { headers: { Authorization: operator.token } })
    expect(await list.json()).toMatchObject({ totalItems: 1, items: [{ id: party.id, company_name: 'Demo One', active: true, opening_balance: 0, opening_kacha_paise: 0 }] })
    if (module === 'purchase') {
      const values = { date: '2026-01-01', kachaPaise: 15000050, gstPaise: -2000000 }
      const openingDraft = async (source: string) => {
        const res = await fetch(url + '/api/collections/muse_purchase_action_drafts/records', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
          body: JSON.stringify({ created_by: muse.record.id, source_message_id: source, status: 'pending_review',
            payload: { kind: 'opening_balance', supplierId: party.id, supplierName: 'Demo One', ...values } }),
        })
        expect(res.status).toBe(200)
        return res.json() as Promise<{ id: string }>
      }
      const approve = (draftId: string, token: string, edited = values) => fetch(url + '/api/kapil/muse/approve-opening-balance', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token },
        body: JSON.stringify({ draftId, supplierName: 'Demo One', values: edited }),
      })
      const first = await openingDraft('test-opening-first')
      const other = await openingDraft('test-opening-second')
      const addBill = () => fetch(url + '/api/collections/purchase_bills/records', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
        body: JSON.stringify({ supplier: party.id }),
      })
      expect((await addBill()).status).toBe(400)
      expect((await approve(first.id, muse.token)).status).toBe(403)
      const saved = await approve(first.id, operator.token, { ...values, kachaPaise: values.kachaPaise + 1 })
      expect(await saved.json()).toMatchObject({ status: 'approved', supplierId: party.id })
      expect((await approve(first.id, operator.token)).status).toBe(400)
      expect((await approve(other.id, operator.token)).status).toBe(400)
      const read = (path: string) => fetch(url + '/api/collections/' + path, { headers: { Authorization: operator.token } }).then(r => r.json())
      expect(await read('suppliers/records/' + party.id)).toMatchObject({
        opening_kacha_paise: 15000051, opening_gst_paise: -2000000, opening_balance_date: '2026-01-01',
      })
      expect(await read('muse_purchase_action_drafts/records/' + first.id)).toMatchObject({ status: 'approved', converted_record: party.id })
      expect(await read('muse_purchase_action_drafts/records/' + other.id)).toMatchObject({ status: 'pending_review' })
      expect(await read('purchase_audit_log/records')).toMatchObject({ totalItems: 1, items: [{ record_id: party.id, actor: operator.record.id }] })
      const rejectedOpening = await fetch(url + '/api/collections/muse_purchase_action_drafts/records/' + other.id, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
        body: JSON.stringify({ status: 'rejected', rejection_reason: 'Duplicate proposal' }),
      })
      expect(rejectedOpening.status).toBe(200)
      const bill = await addBill()
      expect(bill.status).toBe(200)
      const savedBill = await bill.json() as { id: string }
      const correct = (token: string, reason: string) => fetch(url + '/api/kapil/purchase/correct-opening-balance', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token },
        body: JSON.stringify({ supplierId: party.id, reason, expected: { ...values, kachaPaise: 15000051 }, values }),
      })
      expect((await correct(muse.token, 'No permission')).status).toBe(403)
      expect((await correct(operator.token, ' ')).status).toBe(400)
      expect((await correct(operator.token, 'Corrected supplier statement')).status).toBe(200)
      expect((await correct(operator.token, 'Stale second edit')).status).toBe(400)
      expect(await read('suppliers/records/' + party.id)).toMatchObject({ opening_kacha_paise: 15000050 })
      expect(await read('purchase_audit_log/records')).toMatchObject({ totalItems: 2, items: expect.arrayContaining([
        expect.objectContaining({ after_json: expect.stringContaining('Corrected supplier statement') }),
      ]) })
      expect((await fetch(url + '/api/collections/purchase_bills/records/' + savedBill.id,
        { method: 'DELETE', headers: { Authorization: operator.token } })).status).toBe(204)
    }
  }
  const salesDraftPath = '/api/collections/bill_drafts/records'
  const receiptPath = '/api/collections/payment_drafts/records'
  const postedPath = '/api/collections/payments/records'
  const postJSON = (path: string, body: object, token = operator.token) => fetch(url + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify(body),
  })
  const castingPath = '/api/collections/casting_sessions/records'
  const castingOverrides = { brass: 800, baravo: 0, coal: 20.5 }
  const castingRecord = await postJSON(castingPath, { ready_cost_overrides: castingOverrides })
  expect(castingRecord.status).toBe(200)
  const castingRow = await castingRecord.json() as { id: string; ready_cost_overrides: unknown }
  expect(castingRow.ready_cost_overrides).toEqual(castingOverrides)
  const castingFilter = new URLSearchParams({ filter: 'ready_cost_overrides != null', fields: 'id', perPage: '1', skipTotal: 'true' })
  const castingFieldCheck = await fetch(url + castingPath + '?' + castingFilter, { headers: { Authorization: operator.token } })
  expect(castingFieldCheck.status).toBe(200)
  expect((await fetch(url + castingPath + '/' + castingRow.id, { method: 'DELETE', headers: { Authorization: operator.token } })).status).toBe(204)
  const datedCredits = [
    ['2026-10-27', 29500], ['2026-10-29', 14500], ['2026-10-29', 11500],
    ['2026-11-03', 68600], ['2026-11-03', 14700], ['2026-11-03', 4800],
  ].map(([date, amount]) => ({ date, amount, mode: 'Cash', customer: 'disposablecus01' }))
  const standaloneResponse = await postJSON(receiptPath, { ...datedCredits[0], status: 'pending_review' }, muse.token)
  expect(standaloneResponse.status).toBe(200)
  const standalone = await standaloneResponse.json() as { id: string }
  const attachedNote = 'Quick payment with bill 301/310'
  expect((await postJSON(postedPath, { ...datedCredits[0], note: attachedNote })).status).toBe(400)
  const testBill = await postJSON(salesDraftPath, { status: 'pending_review' }, muse.token)
  expect(testBill.status).toBe(200)
  const testBillId = (await testBill.json() as { id: string }).id
  expect((await postJSON('/api/collections/bill_draft_payments/records', { draft: testBillId, standalone_draft: standalone.id }, muse.token)).status).toBe(200)
  const secondStandalone = await postJSON(receiptPath, { ...datedCredits[1], status: 'pending_review' }, muse.token)
  expect(secondStandalone.status).toBe(200)
  const second = await secondStandalone.json() as { id: string }
  expect((await postJSON('/api/collections/bill_draft_payments/records', { draft: testBillId, standalone_draft: second.id }, muse.token)).status).toBe(200)
  const lookupLinks = async () => {
    const query = new URLSearchParams({ fields: 'standalone_draft', filter: 'standalone_draft != "" && draft.status = "pending_review"' })
    const response = await fetch(url + '/api/collections/bill_draft_payments/records?' + query, { headers: { Authorization: operator.token } })
    expect(response.status).toBe(200)
    return (await response.json() as { items: { standalone_draft: string }[] }).items.map((row) => row.standalone_draft)
  }
  expect(await lookupLinks()).toEqual(expect.arrayContaining([standalone.id, second.id]))
  expect((await postJSON(postedPath, { ...datedCredits[0], standalone_draft: standalone.id, note: 'Receipt via Muse 2026-10-27' })).status).toBe(400)
  const batch = await postJSON('/api/batch', { requests: [
    { method: 'POST', url: '/api/collections/bills/records', body: { id: 'realdiarybill01' } },
    ...datedCredits.map((credit, index) => ({ method: 'POST', url: postedPath, body: { ...credit, note: attachedNote,
      ...(index === 0 ? { id: 'diaryreceipt001', standalone_draft: standalone.id } :
        index === 1 ? { id: 'diaryreceipt002', standalone_draft: second.id } : {}) } })),
    { method: 'PATCH', url: receiptPath + '/' + standalone.id, body: { status: 'approved', converted_payment: 'diaryreceipt001' } },
    { method: 'PATCH', url: receiptPath + '/' + second.id, body: { status: 'approved', converted_payment: 'diaryreceipt002' } },
    { method: 'PATCH', url: salesDraftPath + '/' + testBillId, body: { status: 'approved', converted_bill: 'realdiarybill01' } },
  ] })
  const savedBatch = await batch.json() as Array<{ body: { date: string; amount: number } }>
  expect(batch.status, JSON.stringify(savedBatch)).toBe(200)
  expect(savedBatch.slice(1, 7).map(({ body }) => [body.date.slice(0, 10), body.amount])).toEqual(datedCredits.map((row) => [row.date, row.amount]))
  for (const [id, paymentId] of [[standalone.id, 'diaryreceipt001'], [second.id, 'diaryreceipt002']]) {
    const response = await fetch(url + receiptPath + '/' + id, { headers: { Authorization: operator.token } })
    expect(await response.json()).toMatchObject({ status: 'approved', converted_payment: paymentId })
  }
  expect(await lookupLinks()).toEqual([])
  expect((await postJSON(postedPath, { ...datedCredits[0], note: 'Receipt via Muse 2026-10-27' })).status).toBe(400)
  const stageSalesDraft = (id: string, source?: string) => fetch(url + '/api/batch', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ requests: [
      { method: 'POST', url: salesDraftPath, body: { id, status: 'pending_review', ...(source ? { muse_source_id: source, muse_request_hash: 'a'.repeat(64) } : {}) } },
      { method: 'POST', url: '/api/collections/bill_draft_items/records', body: { draft: id } },
    ] }),
  })
  expect((await stageSalesDraft('aaaaaaaasales01', 'one-sales-source')).status).toBe(200)
  expect((await stageSalesDraft('aaaaaaaasales02', 'one-sales-source')).status).toBe(400)
  expect((await stageSalesDraft('aaaaaaaasales03')).status).toBe(200)
  expect((await stageSalesDraft('aaaaaaaasales04')).status).toBe(200)
  const withoutReason = await fetch(url + salesDraftPath + '/aaaaaaaasales04', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ status: 'rejected', rejection_reason: '   ' }),
  })
  expect(withoutReason.status).toBe(400)
  const rejectedSale = await fetch(url + salesDraftPath + '/aaaaaaaasales04', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ status: 'rejected', rejection_reason: 'Test draft only' }),
  })
  expect(await rejectedSale.json()).toMatchObject({ status: 'rejected', rejection_reason: 'Test draft only', converted_bill: '' })
  const setMarker = await fetch(url + salesDraftPath + '/aaaaaaaasales01', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ muse_new_customer: true }),
  })
  expect(setMarker.status).toBe(404)
  const museDraft = await fetch(`${url}/api/collections/purchase_bill_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ payload: { date: '2026-11-15', lines: [{ weight_g: 1000, rate_milli: 450000, amount_paise: 45000 }] }, schema_version: 1, status: 'pending_review', source_message_id: 'muse-after', created_by: operator.record.id }),
  })
  expect(museDraft.status).toBe(200)
  const createdDraft = await museDraft.json() as { id: string; created_by: string }
  expect(createdDraft.created_by).toBe(muse.record.id)
  const museCreatedApproved = await fetch(`${url}/api/collections/purchase_bill_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ payload: {}, schema_version: 2, status: 'approved', source_message_id: 'muse-approved' }),
  })
  expect(museCreatedApproved.status).toBe(400)
  const editPending = await fetch(`${url}/api/collections/purchase_bill_drafts/records/${createdDraft.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ notes: 'Muse corrected a pending proposal' }),
  })
  expect(editPending.status).toBe(200)
  const museApprove = await fetch(`${url}/api/collections/purchase_bill_drafts/records/${createdDraft.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ status: 'approved', converted_bill: 'aaaaaaaaaaaaaaa' }),
  })
  expect(museApprove.status).toBe(404) // PocketBase masks rule-denied updates
  const createChild = (authorization?: string) => fetch(`${url}/api/collections/bill_draft_items/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify({ draft: createdDraft.id }),
  })
  // Purchase drafts are JSON-only; legacy Sales child rows must still reject
  // anonymous requests once the staged rules are applied.
  expect((await createChild()).status).toBe(400)
  const forbiddenLiveWrite = await fetch(`${url}/api/collections/bills/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token }, body: '{}',
  })
  expect(forbiddenLiveWrite.status).toBe(400)

  const draftId = createdDraft.id
  const approve = (billId: string) => fetch(`${url}/api/batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ requests: [
      { method: 'POST', url: '/api/collections/purchase_bills/records', body: { id: billId } },
      { method: 'PATCH', url: `/api/collections/purchase_bill_drafts/records/${draftId}`, body: { status: 'approved', converted_bill: billId } },
    ] }),
  })
  expect((await approve('aaaaaaaaaaaaaaa')).status).toBe(200)
  expect((await approve('bbbbbbbbbbbbbbb')).status).toBe(400) // entire stale batch rolls back
  const editApproved = await fetch(`${url}/api/collections/purchase_bill_drafts/records/${createdDraft.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ notes: 'late Muse edit' }),
  })
  expect(editApproved.status).toBe(404)
  const bills = await fetch(`${url}/api/collections/purchase_bills/records`, { headers: { Authorization: operator.token } }).then((response) => response.json()) as { totalItems: number }
  expect(bills.totalItems).toBe(1)
  const rejectedResponse = await fetch(`${url}/api/collections/purchase_bill_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ payload: { date: '2026-11-15' }, schema_version: 2, status: 'pending_review', source_message_id: 'reject-then-save' }),
  })
  expect(rejectedResponse.status).toBe(200)
  const rejected = await rejectedResponse.json() as { id: string }
  expect((await fetch(`${url}/api/collections/purchase_bill_drafts/records/${rejected.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ status: 'rejected', rejection_reason: 'Declined test proposal' }),
  })).status).toBe(200)
  expect((await fetch(`${url}/api/batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ requests: [
      { method: 'POST', url: '/api/collections/purchase_bills/records', body: { id: 'ccccccccccccccc' } },
      { method: 'PATCH', url: `/api/collections/purchase_bill_drafts/records/${rejected.id}`, body: { status: 'approved', converted_bill: 'ccccccccccccccc' } },
    ] }),
  })).status).toBe(400)
  const afterRejected = await fetch(`${url}/api/collections/purchase_bills/records`, { headers: { Authorization: operator.token } }).then((response) => response.json()) as { totalItems: number }
  expect(afterRejected.totalItems).toBe(1)

  const paymentDraftResponse = await fetch(`${url}/api/collections/purchase_payment_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ payload: { supplier_name: 'Test Supplier', date: '2026-11-15', kind: 'payment', amount_rs: '90.50' }, schema_version: 1, status: 'pending_review', direct_save: true, source_message_id: 'payment-once', created_by: operator.record.id }),
  })
  expect(paymentDraftResponse.status).toBe(200)
  const paymentDraft = await paymentDraftResponse.json() as { id: string; created_by: string; status: string; direct_save: boolean }
  expect(paymentDraft.created_by).toBe(muse.record.id)
  expect(paymentDraft).toMatchObject({ status: 'pending_review', direct_save: true })
  const operatorDraftResponse = await fetch(`${url}/api/collections/purchase_payment_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ payload: { supplier_name: 'Other Supplier' }, schema_version: 1, status: 'pending_review', source_message_id: 'operator-only' }),
  })
  expect(operatorDraftResponse.status).toBe(200)
  const operatorDraft = await operatorDraftResponse.json() as { id: string }
  const draftUrl = (id: string) => `${url}/api/collections/purchase_payment_drafts/records/${id}`
  expect((await fetch(draftUrl(operatorDraft.id), { headers: { Authorization: muse.token } })).status).toBe(404)
  expect((await fetch(draftUrl(paymentDraft.id), { headers: { Authorization: muse.token } })).status).toBe(200)
  expect((await fetch(draftUrl(paymentDraft.id), { headers: { Authorization: operator.token } })).status).toBe(200)
  expect((await fetch(`${url}/api/collections/purchase_payment_drafts/records/${paymentDraft.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token }, body: JSON.stringify({ notes: 'Muse correction' }),
  })).status).toBe(200)
  expect((await fetch(`${url}/api/collections/purchase_payment_drafts/records/${paymentDraft.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token }, body: JSON.stringify({ status: 'approved', converted_payment: 'aaaaaaaaaaaaaaa' }),
  })).status).toBe(404)
  const savePayment = (paymentId: string) => fetch(`${url}/api/batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ requests: [
      { method: 'POST', url: '/api/collections/supplier_payments/records', body: { id: paymentId } },
      { method: 'PATCH', url: `/api/collections/purchase_payment_drafts/records/${paymentDraft.id}`, body: { status: 'approved', converted_payment: paymentId } },
    ] }),
  })
  expect((await savePayment('ddddddddddddddd')).status).toBe(200)
  expect((await savePayment('eeeeeeeeeeeeeee')).status).toBe(400)
  const supplierPayments = await fetch(`${url}/api/collections/supplier_payments/records`, { headers: { Authorization: operator.token } }).then((response) => response.json()) as { totalItems: number }
  expect(supplierPayments.totalItems).toBe(1)

  const actionPath = '/api/collections/muse_purchase_action_drafts/records'
  const actionBody = {
    status: 'pending_review', created_by: muse.record.id, source_message_id: 'bardan-proposal',
    payload: { kind: 'bardan', billId: 'aaaaaaaaaaaaaaa', lineId: 'bbbbbbbbbbbbbbb', bagCount: 16, weightG: 3080 },
  }
  const stageAction = (body: object) => fetch(url + actionPath, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token }, body: JSON.stringify(body),
  })
  expect((await stageAction({ ...actionBody, created_by: operator.record.id })).status).toBe(400)
  const actionResponse = await stageAction(actionBody)
  expect(actionResponse.status).toBe(200)
  const action = await actionResponse.json() as { id: string }
  const linkedPaymentResponse = await fetch(url + '/api/collections/purchase_payment_drafts/records', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ schema_version: 1, source_message_id: 'linked-payment', status: 'pending_review', payload: { date: '2026-11-24' }, supplier_draft: action.id }),
  })
  expect(linkedPaymentResponse.status).toBe(200)
  const linkedPayment = await linkedPaymentResponse.json() as { id: string; supplier_draft: string }
  expect(linkedPayment.supplier_draft).toBe(action.id)
  expect((await fetch(url + '/api/collections/purchase_payment_drafts/records/' + linkedPayment.id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ supplier_draft: 'aaaaaaaaaaaaaaa' }),
  })).status).toBe(404)
  expect((await stageAction(actionBody)).status).toBe(400)
  const updateAction = (token: string, body: object) => fetch(url + actionPath + '/' + action.id, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: token }, body: JSON.stringify(body),
  })
  expect((await updateAction(muse.token, { status: 'approved', converted_record: 'aaaaaaaaaaaaaaa' })).status).toBe(404)
  expect((await updateAction(operator.token, { payload: { kind: 'changed' }, status: 'approved', converted_record: 'aaaaaaaaaaaaaaa' })).status).toBe(404)
  expect((await updateAction(operator.token, { status: 'approved', converted_record: 'aaaaaaaaaaaaaaa' })).status).toBe(200)
  expect((await updateAction(operator.token, { status: 'rejected' })).status).toBe(404)

  expect((await fetch(`${url}/api/collections/casting_materials/records`, { headers: { Authorization: muse.token } })).status).toBe(200)
  const castingDraftResponse = await fetch(`${url}/api/collections/casting_session_drafts/records`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: muse.token },
    body: JSON.stringify({ schema_version: 1, status: 'pending_review', direct_save: true, source_message_id: 'casting-once', payload: { date: '2026-11-15', coal_kg: '1', coal_rate_rs: '10', worker_salary_rs: '100', batches: [{ inputs: [{ material_name: 'Brass', qty_kg: '10', rate_rs_per_kg: '400' }], wire_out_kg: '9', mel_kg: '1' }] } }),
  })
  expect(castingDraftResponse.status).toBe(200)
  const castingDraft = await castingDraftResponse.json() as { id: string; created_by: string; status: string; direct_save: boolean }
  expect(castingDraft).toMatchObject({ created_by: muse.record.id, status: 'pending_review', direct_save: true })
  expect((await fetch(`${url}/api/collections/casting_session_drafts/records/${castingDraft.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token }, body: JSON.stringify({ notes: 'Muse correction' }),
  })).status).toBe(200)
  expect((await fetch(`${url}/api/collections/casting_session_drafts/records/${castingDraft.id}`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', Authorization: muse.token }, body: JSON.stringify({ status: 'approved', converted_session: 'fffffffffffffff' }),
  })).status).toBe(404)
  const castingBatch = (sessionId: string, inputId: string) => fetch(`${url}/api/batch`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: operator.token },
    body: JSON.stringify({ requests: [
      { method: 'POST', url: '/api/collections/casting_sessions/records', body: { id: sessionId } },
      { method: 'POST', url: '/api/collections/casting_batches/records', body: { id: 'ggggggggggggggg', session: sessionId } },
      { method: 'POST', url: '/api/collections/casting_batch_inputs/records', body: { id: inputId, batch: 'ggggggggggggggg' } },
      { method: 'PATCH', url: `/api/collections/casting_session_drafts/records/${castingDraft.id}`, body: { status: 'approved', converted_session: sessionId } },
    ] }),
  })
  expect((await castingBatch('fffffffffffffff', 'invalid!')).status).toBe(400)
  const sessionsAfterFailure = await fetch(`${url}/api/collections/casting_sessions/records`, { headers: { Authorization: operator.token } }).then((response) => response.json()) as { totalItems: number }
  expect(sessionsAfterFailure.totalItems).toBe(0)
  expect((await castingBatch('fffffffffffffff', 'hhhhhhhhhhhhhhh')).status).toBe(200)
  expect((await castingBatch('iiiiiiiiiiiiiii', 'jjjjjjjjjjjjjjj')).status).toBe(400)
  const sessionsAfterRetry = await fetch(`${url}/api/collections/casting_sessions/records`, { headers: { Authorization: operator.token } }).then((response) => response.json()) as { totalItems: number }
  expect(sessionsAfterRetry.totalItems).toBe(1)
}, 30_000)
