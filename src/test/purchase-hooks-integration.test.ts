import { afterAll, expect, it } from 'vitest'
import { spawn, type ChildProcess } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '../..')
const binary = [
  join(root, process.platform === 'win32' ? 'runtime/bin/pocketbase.exe' : 'runtime/bin/pocketbase'),
  '/home/arch/kapil-production/bin/pocketbase',
].find((p) => existsSync(p))

const temp = mkdtempSync(join(root, 'node_modules', '.kapil-purchase-hooks-'))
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

function minimalCollection(name: string, extraFields = '[]') {
  return `app.save(new Collection({name: '${name}', type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: '', fields: ${extraFields}}))`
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
  pocketbase = spawn(
    binary!,
    ['serve', '--dir', dataDir, '--http', `127.0.0.1:${port}`, '--migrationsDir', migrationsDir, '--hooksDir', join(root, 'pb_hooks')],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  )
  pocketbase.stdout?.on('data', (chunk: Buffer) => { output += String(chunk).slice(-1500) })
  pocketbase.stderr?.on('data', (chunk: Buffer) => { output += String(chunk).slice(-1500) })
  const url = `http://127.0.0.1:${port}`
  for (let attempt = 0; attempt < 100; attempt++) {
    if (pocketbase.exitCode !== null) throw new Error(`Disposable PocketBase exited: ${output}`)
    try {
      if ((await fetch(`${url}/api/health`)).ok) return url
    } catch { /* wait */ }
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`Disposable PocketBase did not start: ${output}`)
}

it.skipIf(!binary)('enforces purchase financial invariants, concurrency revisions, casting stock locks, and audit integrity in PocketBase hooks', async () => {
  const baseline = `migrate((app) => {
    const settings = app.settings()
    settings.batch.enabled = true
    app.save(settings)
    const users = app.findCollectionByNameOrId('users')
    users.fields.add(new Field({name: 'role', type: 'select', values: ['operator', 'muse']}))
    app.save(users)
    const operator = new Record(users)
    operator.set('email', 'operator@disposable.invalid')
    operator.set('password', 'disposable-only-12345')
    operator.set('role', 'operator')
    app.save(operator)

    const castingSessions = new Collection({ name: 'casting_sessions', type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: '', fields: [{ name: 'date', type: 'text' }, { name: 'voided', type: 'bool' }] })
    app.save(castingSessions)
    const castingBatches = new Collection({ name: 'casting_batches', type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: '', fields: [{ name: 'session', type: 'relation', collectionId: app.findCollectionByNameOrId('casting_sessions').id, maxSelect: 1 }] })
    app.save(castingBatches)
    const castingBatchInputs = new Collection({
      name: 'casting_batch_inputs', type: 'base', listRule: '', viewRule: '', createRule: '', updateRule: '', deleteRule: '',
      fields: [
        { name: 'batch', type: 'relation', collectionId: app.findCollectionByNameOrId('casting_batches').id, maxSelect: 1 },
        { name: 'qty', type: 'number' },
        { name: 'material', type: 'text' },
        { name: 'material_name', type: 'text' },
      ],
    })
    app.save(castingBatchInputs)
    ${minimalCollection('casting_inputs', JSON.stringify([{ name: 'material', type: 'text' }, { name: 'material_name', type: 'text' }]))}
    ${minimalCollection('casting_materials', JSON.stringify([{ name: 'name', type: 'text' }]))}
    ${minimalCollection('items', JSON.stringify([{ name: 'name', type: 'text' }]))}
    ${minimalCollection('muse_purchase_action_drafts', JSON.stringify([{ name: 'status', type: 'text' }, { name: 'payload', type: 'json' }]))}
  })`
  writeFileSync(join(migrationsDir, '1700000000_baseline.js'), baseline)

  const copyMigrations = [
    '1794640001_created_supplier_master.js',
    '1794640002_created_purchase_bill_collections.js',
    '1794640003_created_supplier_payment_collections.js',
    '1794640004_setup_supplier_purchase_rules.js',
    '1794640005_bardan_rate_line_no_cascade.js',
    '1794640006_items_active_and_casting_rules.js',
    '1794640011_purchase_master_aliases.js',
    '1794640023_purchase_bardan_corrections.js',
    '1794640025_casting_material_stock.js',
    '1794640026_shared_material_catalogue.js',
    '1794640028_purchase_integrity_guards.js',
  ]
  for (const name of copyMigrations) copyFileSync(join(root, 'pb_migrations', name), join(migrationsDir, name))

  const base = await startPocketBase(await freePort())
  const authRes = await fetch(`${base}/api/collections/users/auth-with-password`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: 'operator@disposable.invalid', password: 'disposable-only-12345' }),
  })
  expect(authRes.status).toBe(200)
  const { token } = (await authRes.json()) as { token: string }
  const headers = { 'content-type': 'application/json', authorization: token }

  const api = async (path: string, method = 'GET', body?: unknown) => {
    const res = await fetch(`${base}/api/${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined })
    const json = await res.json().catch(() => null)
    return { status: res.status, json }
  }

  // Master data
  const supplier = (await api('collections/suppliers/records', 'POST', { company_name: 'Shatish Bhai', active: true })).json
  const item = (await api('collections/purchase_items/records', 'POST', { name: 'Aux Chol', active: true, casting_enabled: true })).json

  // Create valid bill in batch (50kg * ₹700 = ₹35,000)
  const billId = 'bill00000000001'
  const lineId = 'line00000000001'
  const batchRes = await api('batch', 'POST', {
    requests: [
      { method: 'POST', url: '/api/collections/purchase_bills/records', body: { id: billId, supplier: supplier.id, in_no: 'IN-2627-0001', date: '2026-12-10', pool: 'kacha', tax_mode: 'none', client_request_id: 'req-bill-1', revision: 0 } },
      { method: 'POST', url: '/api/collections/purchase_bill_lines/records', body: { id: lineId, bill: billId, item: item.id, item_name: 'Aux Chol', weight_g: 50000, rate_milli: 700000, amount_paise: 3500000 } },
      { method: 'POST', url: '/api/collections/purchase_audit_log/records', body: { collection: 'purchase_bills', record_id: billId, action: 'create', after_json: '{}', actor: 'spoofed' } },
    ],
  })
  expect(batchRes.status).toBe(200)

  // Verify audit actor was stamped by server
  const auditLogs = (await api('collections/purchase_audit_log/records')).json
  expect(auditLogs.items.some((r: { actor: string }) => r.actor === 'operator@disposable.invalid')).toBe(true)

  // 1) Cross-device idempotency index blocks duplicate client_request_id
  const dupReq = await api('collections/purchase_bills/records', 'POST', { supplier: supplier.id, in_no: 'IN-2627-0002', date: '2026-12-10', pool: 'kacha', tax_mode: 'none', client_request_id: 'req-bill-1' })
  expect(dupReq.status).toBe(400)

  // 2) Tampered line amount rejected
  const badLine = await api('collections/purchase_bill_lines/records', 'POST', { bill: billId, item: item.id, item_name: 'Aux Chol', weight_g: 50000, rate_milli: 700000, amount_paise: 9999999 })
  expect(badLine.status).toBe(400)

  // 3) Negative quality_cut adjustment rejected
  const badAdj = await api('collections/purchase_bill_adjustments/records', 'POST', { bill: billId, type: 'quality_cut', amount_paise: -500 })
  expect(badAdj.status).toBe(400)

  // 4) Stale revision rejected, valid revision succeeds
  const staleEdit = await api(`collections/purchase_bills/records/${billId}`, 'PATCH', { vehicle_no: 'GJ-10-1234', revision: 0 })
  expect(staleEdit.status).toBe(400)
  const goodEdit = await api(`collections/purchase_bills/records/${billId}`, 'PATCH', { vehicle_no: 'GJ-10-1234', revision: 1 })
  expect(goodEdit.status).toBe(200)

  // Verify direct non-batched PATCH automatically wrote an audit log row
  const logsAfterDirect = (await api('collections/purchase_audit_log/records')).json
  expect(logsAfterDirect.items.some((r: { collection: string; action: string }) => r.collection === 'purchase_bills' && r.action === 'update')).toBe(true)

  // 5) Casting lot consumption blocks shrinking weight or cancelling bill, allows rate update
  const lotId = 'lot000000000001'
  const session = (await api('collections/casting_sessions/records', 'POST', { date: '2026-12-11', voided: false })).json
  const batchRow = (await api('collections/casting_batches/records', 'POST', { session: session.id })).json
  const lotCreate = await api('batch', 'POST', {
    requests: [
      { method: 'POST', url: '/api/collections/casting_stock_lots/records', body: { id: lotId, label: 'Shatish · IN-2627-0001', material: 'Aux Chol', material_item: item.id, kind: 'purchase', received_on: '2026-12-10', purchase_line: lineId, grams: 50000, rate_milli: 700000, reason: 'Register lot' } },
      { method: 'POST', url: '/api/collections/casting_batch_inputs/records', body: { batch: batchRow.id, qty: 30, material: item.id, material_name: 'Aux Chol', shared_material: item.id, stock_sources: [{ lotId, grams: 30000, rateMilli: 700000, label: 'Shatish · IN-2627-0001' }] } },
    ],
  })
  expect(lotCreate.status).toBe(200)

  // Shrinking below 30,000g fails
  const shrinkFail = await api(`collections/purchase_bill_lines/records/${lineId}`, 'PATCH', { weight_g: 25000, rate_milli: 700000, amount_paise: 1750000 })
  expect(shrinkFail.status).toBe(400)

  // Cancelling bill fails while Casting uses 30kg
  const cancelFail = await api(`collections/purchase_bills/records/${billId}`, 'PATCH', { cancelled: true, cancel_reason: 'Duplicate', revision: 2 })
  expect(cancelFail.status).toBe(400)

  // Updating rate cleanly with weight >= 30kg succeeds and syncs casting_stock_lots
  const rateUpdate = await api(`collections/purchase_bill_lines/records/${lineId}`, 'PATCH', { weight_g: 45000, rate_milli: 720000, amount_paise: 3240000 })
  expect(rateUpdate.status).toBe(200)
  const lotAfter = (await api(`collections/casting_stock_lots/records/${lotId}`)).json
  expect(lotAfter.grams).toBe(45000)
  expect(lotAfter.rate_milli).toBe(720000)

  // 6) Allocations exceeding bill net fail
  const payId = 'pay000000000001'
  await api('collections/supplier_payments/records', 'POST', { id: payId, supplier: supplier.id, date: '2026-12-12', pool: 'kacha', kind: 'payment', amount_paise: 4000000, mode: 'cash', revision: 0 })
  const overAlloc = await api('collections/supplier_payment_allocations/records', 'POST', { payment: payId, bill: billId, amount_paise: 3500000 })
  expect(overAlloc.status).toBe(400)

  // 7) Uncancel rejects when supplier is inactive
  await api('batch', 'POST', {
    requests: [
      { method: 'PATCH', url: `/api/collections/casting_sessions/records/${session.id}`, body: { voided: true } },
      { method: 'PATCH', url: `/api/collections/purchase_bills/records/${billId}`, body: { cancelled: true, cancel_reason: 'Test void', revision: 2 } },
    ],
  })
  await api(`collections/suppliers/records/${supplier.id}`, 'PATCH', { active: false })
  const restoreBlocked = await api(`collections/purchase_bills/records/${billId}`, 'PATCH', { cancelled: false, cancel_reason: '', revision: 3 })
  expect(restoreBlocked.status).toBe(400)
})
