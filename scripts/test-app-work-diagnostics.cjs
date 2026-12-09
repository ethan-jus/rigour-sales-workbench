const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')

const clientSource = fs.readFileSync(__dirname + '/../app/services/work-diagnostics.uts', 'utf8')
const compiled = ts.transpileModule(clientSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText
const idle = () => new Promise(setImmediate)

function json(value) {
  if (value == null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(json)
  const row = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, json(v)]))
  for (const [name, type] of [['getString', 'string'], ['getNumber', 'number']]) {
    Object.defineProperty(row, name, {value: k => typeof row[k] === type ? row[k] : null})
  }
  Object.defineProperty(row, 'getArray', { value: k => Array.isArray(row[k]) ? row[k] : null })
  return row
}

function fixture(disk = new Map()) {
  let now = Date.parse('2026-12-05T02:00:00Z')
  let durable = true
  let nextTimer = 1
  let failWrite = false
  const timers = new Map()
  const calls = []
  const session = { authenticated: true, tenantId: 'A', userId: 'sales', revision: 1 }
  const makeScope = () => session.tenantId + ':' + session.userId
  const storage = {
    fieldStorageScope: makeScope, fieldStorageDurable: () => durable,
    readFieldValue: async (scope, key) => json(JSON.parse(disk.get(scope + '/' + key) ?? 'null')),
    writeFieldValue: async (scope, key, row) => {
      if (failWrite) throw new Error('test disk failure')
      disk.set(scope + '/' + key, JSON.stringify(row))
    },
    clearFieldValue: async (scope, key) => disk.delete(scope + '/' + key)
  }
  class Clock extends Date { static now() { return now } }
  const modules = {'./field-storage.uts': storage, './config.uts': { workbenchPlatform: () => 'android' }, './session.uts': {session}}
  const ctx = { exports: {}, require: key => modules[key], Date: Clock, uni: { getAppBaseInfo: () => ({ appVersionCode: '228' }) },
    setTimeout: (action, delay) => { const id = nextTimer++; timers.set(id, {action, delay}); return id },
    clearTimeout: id => timers.delete(id)
  }
  vm.runInNewContext(compiled, ctx)
  const api = ctx.exports
  let answer = async batch => batch.map(event => event.eventId)
  api.startWorkDiagnostics(async batch => { calls.push(JSON.parse(JSON.stringify(batch))); return answer(batch) })
  return { api, disk, session, calls, timers, setAnswer: callback => { answer = callback },
    failStorage: () => { failWrite = true }, disableStorage: () => { durable = false }, advance: ms => { now += ms },
    rows: (scope = makeScope()) => JSON.parse(disk.get(scope + '/work-diagnostics.v1') ?? '{"events":[]}').events,
    emit: (action = 'CHECK_IN', stage = 'FAILED', details = null) => api.recordWorkDiagnostic(action, stage, json(details)),
    wake: async () => { const [id, timer] = timers.entries().next().value; timers.delete(id); timer.action(); await idle() } }
}

test('a service heartbeat uses the installed package version and sends after persistence without a page timer', async () => {
  const f = fixture()
  const received = []
  f.api.startWorkDiagnostics(async events => {
    received.push(...events)
    return events.map(event => event.eventId)
  }, 235)
  f.emit('TRACK_HEARTBEAT', 'SUCCEEDED', { count: 4 })
  await idle()
  assert.equal(received.length, 1)
  assert.equal(received[0].build, 235)
  assert.equal(received[0].count, 4)
  assert.equal(f.rows().length, 0)
})

test('only structured job metadata is retained offline and uploaded under the captured version', async () => {
  const f = fixture()
  f.api.setWorkDiagnosticNetwork(false)
  f.emit('VISIT_ARRIVED', 'FIX_ACQUIRED', { requestedAt: 1796436000000, sampledAt: 1796436000050, accuracyMeters: 6.7,
    distanceMeters: 12, storeId: '419', operationId: 'crm-m12345-a09b', httpStatus: 200, requestId: 'a'.repeat(32),
    reason: 'address and credential', serviceCode: 'customer phone', longitude: 108, latitude: 33,
    note: 'customer phone', headers: {Authorization:'secret'}, recording: 'private audio', visitId: 'customer phone' })
  f.emit('raw URL', 'FAILED')
  f.emit('CHECK_IN', 'unexpected state')
  await idle()
  assert.equal(f.calls.length, 0)
  assert.equal(f.rows().length, 1)
  const row = f.rows()[0]
  assert.match(row.eventId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(row.build, 228)
  assert.equal(row.platform, 'ANDROID')
  assert.equal(row.accuracyMeters, 7)
  assert.equal(row.sampledAt, new Date(1796436000050).toISOString())
  for (const key of ['longitude','latitude','note','headers','recording','reason','serviceCode','visitId']) assert.equal(key in row,false)
  const restarted = fixture(f.disk)
  await restarted.wake()
  assert.deepEqual(restarted.calls[0], [row])
  assert.equal(restarted.rows().length, 0)
})

test('lost, foreign, duplicate or incomplete receipts retain events; retries reuse original IDs', async () => {
  const f = fixture()
  f.emit(); f.emit('CHECK_OUT')
  await idle()
  const ids = f.rows().map(row => row.eventId)
  for (const reply of [async () => { throw new Error('disconnected') }, async () => [ids[0]],
                        async () => [ids[0], ids[0]], async () => [ids[0], 'another']]) {
    f.setAnswer(reply)
    await f.api.flushWorkDiagnostics()
    assert.deepEqual(f.rows().map(row => row.eventId), ids)
  }
  f.setAnswer(async batch => batch.map(row => row.eventId).reverse())
  await f.api.flushWorkDiagnostics()
  assert.deepEqual(f.calls.map(batch => batch.map(row => row.eventId)), Array(5).fill(ids))
  assert.equal(f.rows().length, 0)
})

test('switching tenant fences late HTTP receipts and never uploads one employee queue as another', async () => {
  const f = fixture()
  f.emit()
  await idle()
  let ack
  f.setAnswer(batch => new Promise(resolve => { ack = () => resolve(batch.map(row => row.eventId)) }))
  const inFlight = f.api.flushWorkDiagnostics()
  await idle()
  f.session.tenantId = 'B'; f.session.revision++
  f.emit('RESUME')
  await idle()
  ack(); await inFlight
  assert.equal(f.rows('A:sales').length,1)
  assert.equal(f.rows('B:sales').length,1)
  f.setAnswer(async batch => batch.map(row => row.eventId))
  await f.api.flushWorkDiagnostics()
  assert.deepEqual(f.calls.map(batch => batch.map(row => row.action)),[['CHECK_IN'],['RESUME']])
  assert.equal(f.rows('A:sales').length,1)
  f.session.authenticated = false
  f.emit(); await f.api.flushWorkDiagnostics()
  assert.equal(f.calls.length,2)
})

test('appending during upload preserves later events and recovers on network restoration', async () => {
  const f = fixture()
  f.api.setWorkDiagnosticNetwork(false)
  f.emit()
  await idle()
  f.api.setWorkDiagnosticNetwork(true)
  let ack
  f.setAnswer(batch => new Promise(resolve => { ack = () => resolve(batch.map(row => row.eventId)) }))
  await f.wake()
  f.emit('RESUME'); await idle()
  assert.equal(f.rows().length, 2)
  ack(); await idle()
  assert.deepEqual(f.rows().map(row => row.action), ['RESUME'])
  f.setAnswer(async batch => batch.map(row => row.eventId))
  await f.wake()
  assert.equal(f.rows().length,0)
})

test('bounds offline age, queue size and upload batch size; old files are cleared on restart', async () => {
  const f = fixture()
  f.api.setWorkDiagnosticNetwork(false)
  f.emit(); await idle()
  const seed = f.rows()[0]
  const rows = Array.from({length:1024}, (_,i) => ({...seed,eventId:'seed-'+i}))
  f.disk.set('A:sales/work-diagnostics.v1',JSON.stringify({events:rows}))
  f.emit('CHECK_OUT'); await idle()
  assert.equal(f.rows().length,1024)
  assert.equal(f.rows()[0].eventId,'seed-1')
  f.api.setWorkDiagnosticNetwork(true)
  await f.api.flushWorkDiagnostics()
  assert.equal(f.calls[0].length,32)
  assert.equal(f.rows().length,992)
  f.advance(8 * 86400000)
  await f.api.flushWorkDiagnostics()
  assert.equal(f.calls.length,1)
  assert.equal(f.disk.size,0)
})

test('storage failures are best effort and unprotected storage is not used', async () => {
  const f = fixture()
  f.failStorage()
  assert.doesNotThrow(() => f.emit())
  await idle()
  assert.equal(f.rows().length,0)
  const disabled = fixture()
  disabled.disableStorage()
  disabled.emit(); await disabled.api.flushWorkDiagnostics(); await idle()
  assert.equal(disabled.disk.size,0)
  assert.equal(disabled.calls.length,0)
})

test('visit entry and native audio clip ids survive the wire filter; invalid optional values cannot poison a batch', async () => {
  const f = fixture()
  f.emit('VISIT_ENTRY', 'HTTP_FAILED', { operationId: '1796436000050-7', reason: 'STORE_COORDINATES_MISSING',
    httpStatus: 409, serviceCode: 'CRM_STORE_OWNERSHIP_CHANGED', durationMs: 691200001, distanceMeters: 20040001,
    accuracyMeters: 20040000, count: 2147483647 })
  f.emit('RECORDING_UPLOAD', 'SAVED', { operationId: '1796436000050-123456' })
  f.emit('RECORDING_UPLOAD', 'FAILED', { operationId: '1796436000050-1234567', httpStatus: 600 })
  f.emit('TRACK_BATCH', 'FAILED', { operationId: 'crm-' + '1'.repeat(14) + '-a' })
  await f.wake()
  const [entry, audio, invalid, batch] = f.calls[0]
  assert.equal(entry.operationId, '1796436000050-7')
  assert.equal(entry.action, 'VISIT_ENTRY')
  assert.equal(entry.reason, 'STORE_COORDINATES_MISSING')
  assert.equal(entry.serviceCode, 'CRM_STORE_OWNERSHIP_CHANGED')
  assert.equal(entry.accuracyMeters, 20040000)
  assert.equal(entry.count, 2147483647)
  assert.equal(audio.operationId, '1796436000050-123456')
  assert.equal(entry.durationMs, undefined)
  assert.equal(entry.distanceMeters, undefined)
  assert.equal(invalid.operationId, undefined)
  assert.equal(invalid.httpStatus, undefined)
  assert.equal(batch.operationId, undefined)
})

const serverFile = __dirname + '/../../rigour-supply-chain-digital-platform/services/rg-scdp-sales/sales-server/src/main/java/com/rigour/sales/application/service/SalesWorkDiagnosticService.java'
test('client and adjacent sales service accept the same diagnostic action, stage, reason and service codes',
  { skip: !fs.existsSync(serverFile) && 'sales service checkout is absent' }, () => {
  const serverSource = fs.readFileSync(serverFile, 'utf8')
  for (const [clientName, serverName] of [['actions','ACTIONS'], ['stages','STAGES'], ['reasons','REASONS'], ['serviceCodes','SERVICE_CODES']]) {
    const client = clientSource.match(new RegExp(`const ${clientName} = \\[([^\\]]+)\\]`))[1]
    const server = serverSource.match(new RegExp(`${serverName} = Set\\.of\\(([^)]+)\\);`))[1]
    const values = expression => [...expression.matchAll(/['"]([A-Z_]+)['"]/g)].map(match => match[1]).sort()
    assert.deepEqual(values(client), values(server), clientName)
  }
})

test('new work during a slow failed upload cannot bypass retry backoff; a new login can drain immediately', async () => {
  const f = fixture()
  const delay = () => f.timers.values().next().value.delay
  f.emit(); await idle()
  let fail
  f.setAnswer(() => new Promise((_, reject) => { fail = reject }))
  await f.wake()
  f.emit('PHOTO_UPLOAD'); await idle()
  assert.equal(delay(), 3000)
  fail(new Error('disconnected')); await idle()
  assert.equal(delay(), 15000)
  f.api.setWorkDiagnosticNetwork(true)
  assert.equal(delay(), 15000)
  f.setAnswer(async () => { throw new Error('disconnected') })
  for (const nextDelay of [30000,60000,120000,240000,300000,300000]) {
    await f.wake(); assert.equal(delay(), nextDelay)
  }
  f.session.revision++; f.session.tenantId = 'B'; f.api.resumeWorkDiagnostics()
  assert.equal(delay(), 1000)
  assert.equal(f.rows('A:sales').length, 2)
})
