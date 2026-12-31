// Executes the native CRM orchestration with deterministic transport and device adapters.
const fs = require('node:fs')
const vm = require('node:vm')
const path = require('node:path')
const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
function object(value) {
  if (Array.isArray(value)) return value.map(object)
  if (!value || typeof value !== 'object') return value
  const result = Object.fromEntries(Object.entries(value).map(([key, val]) => [key, object(val)]))
  for (const [name, type] of [['getString', 'string'], ['getNumber', 'number'], ['getBoolean', 'boolean'], ['getJSON', 'object']]) Object.defineProperty(result, name, { value: key => typeof result[key] === type ? result[key] : null })
  Object.defineProperty(result,'getArray',{value:k=>Array.isArray(result[k])?result[k]:null})
  return result
}
const plain = value => JSON.parse(JSON.stringify(value))
function fixture(storage = new Map(), date = Date, fixes = []) {
  const requests = [], locations = [], diagnostics = [], session = { authenticated: true, tenantId: 'tenant', userId: 'user', revision: 1, permissions: [] }
  let handler = () => ({ code: 'OK', data: {} })
  const apiErrorMessage = code => code === 'SALES_VISIT_NOT_FOUND' ? '拜访记录不存在' : code === 'SALES_WORK_DAY_NOT_FOUND' ? '当天尚未上班签到' : code
  const modules = {
    './work-diagnostics.uts': {recordWorkDiagnostic: (action,stage,details) => diagnostics.push({action,stage,...details})},
    './customer-cache.uts': { refreshCustomerSnapshot: (_path, load) => load(), invalidateCustomerCache: () => {}, readCustomerSnapshot: () => null },
    './session.uts': { session }, './customer-cache.uts': { readCustomerSnapshot: () => null, refreshCustomerSnapshot: (_path, load) => load(), invalidateCustomerCache: () => {} }, './api.uts': { apiErrorMessage, requestApi: (url, method, body, success, fail) => {
      requests.push({ url, method, body: plain(body) })
      Promise.resolve().then(() => handler(url, method, body)).then(result => success(object(result)), e => fail(e.message))
    } },
    './sales-profile.uts': { requestSalesApi: (_url, success) => success(object({ data: {} })) },
    './track-motion.uts': { routeDistance: (lat, lng, slat, slng) => Math.hypot(lat-slat, lng-slng)*111000 },
    './location.uts': { requestDeviceLocation: (success, fail) => {
      locations.push(true)
      const point = fixes.shift()
      if (point instanceof Error) return fail(point.message)
      success({ longitude: 120, latitude: 30, accuracy: 12, coordinateSystem: 'WGS84',
        requestedAt: Date.now(), observedAt: Date.now(), receivedAt: Date.now(), ...point })
    } },
  }
  const source = fs.readFileSync(path.join(__dirname, '../app/services/crm.uts'), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const ctx = { exports: {}, require: name => modules[name], JSON: { parse: text => object(JSON.parse(text)), stringify: JSON.stringify }, uni: { getStorageSync: key => storage.get(key) ?? '', setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key) }, Error }
  ctx.Date = date
  // Native UTSJSONObject literals expose typed getters even when built inside the module.
  vm.runInNewContext("Object.defineProperty(Object.prototype,'getNumber',{value(key){return typeof this[key]==='number'?this[key]:null}})", ctx)
  vm.runInNewContext(compiled, ctx)
  return { crm: ctx.exports, requests, locations, diagnostics, session, storage, respond: next => { handler = next }, apiErrorMessage }
}
test('edge or noisy fixes get one fresh sample; the most precise fix wins even if it is farther from the store', async () => {
  const stamp = Date.now() - 300
  const point = (accuracy, lat, offset) => ({accuracy, latitude:lat, requestedAt:stamp, observedAt:stamp+offset})
  const store = {longitude:120, latitude:30, coordinateSystem:'GCJ02'}
  for (const [fixes, accuracy, attempts] of [
    [[point(12,30,100)],12,1],
    [[point(40,30,100),point(9,30.005,200)],9,2],
    [[point(12,30.0009,100),point(18,30,200)],12,2],
    [[point(40,30,100),new Error('取点超时')],40,2],
  ]) {
    const f = fixture(new Map(), Date, fixes)
    f.respond((_url,_method,body)=>({data:{longitude:body.longitude,latitude:body.latitude,coordinateSystem:'GCJ02'}}))
    const location = await f.crm.crmLocationEvidence(100,12000,null,store,100)
    assert.equal(location.location.accuracyMeters,accuracy)
    assert.equal(f.locations.length,attempts)
    if (accuracy === 9) assert.equal(location.location.latitude,30.005)
  }
})
test('empty or invalid deadlines do not crash native rendering when switching pools', () => {
  class AndroidDate extends Date {
    static parse(value) { if (!value || value === 'invalid') throw new Error('native date parse'); return Date.parse(value) }
  }
  const f = fixture(new Map(), AndroidDate)
  assert.equal(f.crm.crmTime(''), '暂无')
  assert.equal(f.crm.crmTime('invalid'), '暂无')
  assert.equal(f.crm.crmTime('2026-11-11T06:32:30.123456Z'), '11-11 14:32')
})
test('claim rechecks the public record and never submits an old revision or a cooling store', async () => {
  const f = fixture()
  const eligible = { id: '100', poolType: 'PUBLIC', revision: 8 }
  let store = { ...eligible, claimBlockedReason: '本人冷却中', cooldownUntil: '2026-12-06T08:00:29.760Z' }
  f.respond((_url, method) => ({ data: method === 'GET' ? store : {} }))
  await assert.rejects(f.crm.crmClaimStore('100', 7, () => true), /本人认领冷却中[\s\S]*16:00:30/)
  store = eligible
  await assert.rejects(f.crm.crmClaimStore('100', 7, () => true), /状态已变化/)
  await assert.rejects(f.crm.crmClaimStore('100', 8, () => false), /已取消/)
  assert.equal(f.requests.filter(r => r.method === 'POST').length, 0)
  await f.crm.crmClaimStore('100', 8, () => true)
  assert.equal(f.requests.at(-2).url, '/crm/stores/100?view=PUBLIC')
  assert.equal(f.requests.at(-1).url, '/crm/stores/100/claim')
  assert.equal(f.requests.at(-1).body.revision, 8)
})
test('CRM pending review stays distinct from effective and explains server reasons', async () => {
  const f = fixture()
  f.respond(() => ({ data: [{ id: '300', captureRef: 'capture', ownershipId: '200', salespersonId: '20', status: 'SUBMITTED', reviewReason: 'RECORDING_TOO_SHORT,AI_PENDING' }] }))
  const [record] = await f.crm.crmVisitRecords('100')
  assert.equal(f.requests[0].url, '/crm/stores/100/visits?view=MINE')
  assert.equal(record.captureId, 'capture')
  assert.equal(f.crm.crmVisitStatus(record.status), '自动核验中')
  assert.equal(f.crm.crmVisitReason(record.reviewReason), '录音时长不足；内容核验中')
  assert.equal(f.crm.crmVisitStatus('EFFECTIVE'), '有效拜访')
  assert.equal(f.crm.crmVisitStatus('CANCELLED'), '已取消')
  assert.equal(f.crm.crmVisitStatus('CHECKED_OUT'), '已结束')
  assert.equal(f.crm.crmVisitStatus('PENDING_REVIEW'), '异常结束 · 待核查')
  assert.equal(f.crm.crmVisitStatus('PENDING_SUBMIT'), '已离店 · 待补充')
  assert.equal(f.crm.crmVisitReason('PERMISSION_LOST'), '作业权限中断，拜访已异常结束')
  assert.equal(f.crm.crmVisitReason('WORK_DAY_CUTOFF'), '作业日已截止，拜访未正常结束')
  assert.equal(f.crm.crmVisitStatus('future-status'), '核验状态待刷新')
})
function visitHandler(url) {
  const data = url.includes('/context') ? { employeeId: '20' }
    : url === '/crm/stores/100' ? { id: '100', poolType: 'PRIVATE', currentOwnershipId: '200', ownerEmployeeId: '20' }
      : url.endsWith('/visits?view=MINE') ? []
        : url.includes('/work-days/') ? { id: 'day', status: 'ACTIVE' }
          : url.endsWith('/location/normalize') ? { longitude: 120.004, latitude: 30.002, coordinateSystem: 'GCJ02' }
            : { visitId: '300', captureId: 'capture' }
  // The store detail route carries the scope as a query string.
  if (url === '/crm/stores/100?view=MINE') return { data: { id: '100', poolType: 'PRIVATE', currentOwnershipId: '200', ownerEmployeeId: '20' } }
  return { data }
}
test('contact retries keep request id; successful later edits get a new id', async () => {
  const f = fixture(); let attempt = 0
  f.respond(() => { if (++attempt === 1) throw new Error('network'); return { data: { id: 'contact' } } })
  const body = object({ name: '前台', phone: '13800000001' })
  await assert.rejects(f.crm.crmMutation('/crm/stores/100/contacts', 'POST', body), /network/)
  await f.crm.crmMutation('/crm/stores/100/contacts', 'POST', body)
  await f.crm.crmMutation('/crm/stores/100/contacts', 'POST', body)
  assert.equal(f.requests[0].body.requestId, f.requests[1].body.requestId)
  assert.notEqual(f.requests[1].body.requestId, f.requests[2].body.requestId)
  assert.equal(body.requestId, undefined)
})
test('fix rejection metadata is scoped to the initiating operator and excludes arbitrary context fields',()=>{
  const f=fixture(), context=object({storeId:'100',operationId:'crm-ab-cd',extra:'private'})
  const report=f.crm.workFixTimeoutReporter('VISIT_ARRIVED',context)
  report(object({reason:'ACCURACY',count:2,requestedAt:100,sampledAt:110,accuracyMeters:90}))
  f.session.revision++;report(object({reason:'TIMEOUT',count:0}))
  assert.equal(f.diagnostics.length,1)
  assert.deepEqual(f.diagnostics[0],{action:'VISIT_ARRIVED',stage:'FIX_REJECTED',reason:'ACCURACY',count:2,requestedAt:100,sampledAt:110,accuracyMeters:90,storeId:'100',operationId:'crm-ab-cd'})
})
test('account change rejects delayed contact data', async () => {
  const f = fixture(); let finish
  f.respond(() => new Promise(resolve => { finish = resolve }))
  const pending = f.crm.crmContacts('100'); await Promise.resolve(); f.session.revision++
  finish({ data: [{ id: 'private-person' }] })
  await assert.rejects(pending, /账号已变更/)
})
test('native GPS must be normalized before being sent as visit evidence', async () => {
  const f = fixture(); f.respond(visitHandler)
  const result = await f.crm.crmLocation()
  assert.deepEqual(f.requests[0].body, { longitude: 120, latitude: 30, coordinateSystem: 'WGS84' })
  assert.deepEqual(plain(result), { longitude: 120.004, latitude: 30.002, accuracyMeters: 12, source: 'APP_NATIVE' })
  f.respond(() => ({ data: { longitude: 120, latitude: 30, coordinateSystem: 'WGS84' } }))
  await assert.rejects(f.crm.crmLocation(), /坐标转换/)
})
test('partially created CRM visit preserves identity but acquires a fresh fix after restart', async () => {
  const storage = new Map(), first = fixture(storage)
  first.respond(url => { if (url === '/sales/work/store-visits') throw new Error('network'); return visitHandler(url) })
  await assert.rejects(first.crm.crmStartVisit('100'), /network/)
  const second = fixture(storage)
  second.respond(url => {
    if (url.endsWith('/visits?view=MINE')) return { data: [{ id: '300', ownershipId: '200', captureRef: 'capture' }] }
    if (url === '/sales/me/visits/capture') throw new Error(second.apiErrorMessage('SALES_VISIT_NOT_FOUND'))
    return visitHandler(url)
  })
  const result = await second.crm.crmStartVisit('100')
  assert.equal(result.captureId, 'capture')
  assert.deepEqual(first.requests.find(r => r.url === '/sales/work/store-visits').body, second.requests.find(r => r.url === '/sales/work/store-visits').body)
  assert.equal(second.locations.length, 1)
  for (const f of [first,second]) {
    const [fix] = f.diagnostics
    assert.equal(fix.stage,'FIX_ACQUIRED');assert.equal(fix.action,'VISIT_START');assert.ok(fix.sampledAt >= fix.requestedAt)
    assert.equal(fix.operationId,f.requests.find(r=>r.url==='/sales/work/store-visits').body.requestId)
    assert.equal(fix.accuracyMeters,12);assert.equal(fix.storeId,'100');assert.equal('longitude' in fix,false)
  }
  assert.equal(storage.size, 0)
})
test('active capture resumes without collecting location or creating another visit', async () => {
  const f = fixture(); f.respond(url => {
    if (url.endsWith('/visits?view=MINE')) return { data: [{ id: '300', ownershipId: '200', captureRef: 'capture' }] }
    if (url === '/sales/me/visits/capture') return { data: { status: 'CHECKED_IN', resultSubmittedAt: '2026-11-11' } }
    return visitHandler(url)
  })
  assert.equal((await f.crm.crmStartVisit('100')).captureId, 'capture')
  assert.equal(f.locations.length, 0)
  assert.equal(f.requests.some(r => r.method === 'POST'), false)
})
test('resuming a capture after a lost response retires the old request before the next visit', async () => {
  const f = fixture(); f.respond(url => { if (url === '/sales/work/store-visits') throw new Error('network'); return visitHandler(url) })
  await assert.rejects(f.crm.crmStartVisit('100'), /network/)
  f.respond(url => {
    if (url.endsWith('/visits?view=MINE')) return { data: [{ id: '300', ownershipId: '200', captureRef: 'capture' }] }
    if (url === '/sales/me/visits/capture') return { data: { status: 'CHECKED_IN', workDayId: 'day' } }
    return visitHandler(url)
  })
  await f.crm.crmStartVisit('100'); assert.equal(f.storage.size, 0)
  f.respond(visitHandler); await f.crm.crmStartVisit('100')
  const writes = f.requests.filter(r => r.url === '/sales/work/store-visits')
  assert.notEqual(writes[0].body.requestId, writes[1].body.requestId)
})
test('missing original request for an orphan capture stops instead of creating a duplicate CRM visit', async () => {
  const f = fixture(); f.respond(url => {
    if (url.endsWith('/visits?view=MINE')) return { data: [{ id: '300', ownershipId: '200', captureRef: 'capture' }] }
    if (url === '/sales/me/visits/capture') throw new Error(f.apiErrorMessage('SALES_VISIT_NOT_FOUND'))
    return visitHandler(url)
  })
  await assert.rejects(f.crm.crmStartVisit('100'), /原设备重试/)
  assert.equal(f.requests.some(r => r.method === 'POST'), false)
})
test('lost ownership or denied history never creates a new capture', async () => {
  for (const denial of ['owner', 'history']) {
    const f = fixture(); f.respond(url => {
      if (denial === 'owner' && url === '/crm/stores/100?view=MINE') return { data: { poolType: 'PRIVATE', currentOwnershipId: '200', ownerEmployeeId: 'other' } }
      if (denial === 'history' && url.endsWith('/visits?view=MINE')) throw new Error('无权限')
      return visitHandler(url)
    })
    await assert.rejects(f.crm.crmStartVisit('100'), /不属于本人|无权限/)
    assert.equal(f.locations.length, 0)
    assert.equal(f.requests.some(r => r.method === 'POST'), false)
  }
})


function mediaFixture(storage = new Map(), visit = {}) {
  const images = new Map(), compressions = []
  const diagnostics = []
  const uploads = [], commands = [], copies = [], session = { authenticated: true, tenantId: 'tenant', userId: 'one', revision: 1, permissions: [] }
  let onChange, loadClips, uploadFails = false, locationFails = false, cameras = 0, cameraRequest = null, ruleCalls = 0, locationCalls = 0
  const failingUploadFiles = new Set(), responses = new Map()
  const intervals = new Map(), delayed = [], starts = [], protection = []; let nextTimer = 0
  let recentPoint = null
  const startErrors = []
  let recovery=async()=>{}
  let retain=async()=>true, permissionIssue=''
  const validator = fixture(); validator.session.userId = 'one'
  const clip = { id: 'clip-one', fileName: 'clip-one.aac', createdAt: 1000, savedAt: 62000, activeDurationEstimateMs: 61000, interrupted: false }
  let state = { phase: 'idle', message: '', activeDurationEstimateMs: 0, temporaryPath: '', savedPath: '' }
  const crm = {
    crmOwner: () => session.tenantId + ':' + session.userId + ':' + session.revision,
    crmId: () => 'photo-one',
    crmObject: response => response.getJSON('data'),
    crmRecentVisitLocation: validator.crm.crmRecentVisitLocation,
    crmCall: async (url, method, body) => { commands.push({ url, method, body }); return object({ code: 'OK', data: visit }) },
    crmLocation: async () => { locationCalls++; if (locationFails) throw new Error('坐标转换失败'); return object({ longitude: 120, latitude: 30, accuracyMeters: 10 }) },
  }
  const modules = {
    './work-diagnostics.uts': {recordWorkDiagnostic: (...event) => diagnostics.push(event)},
    './work-diagnostic-reason.uts': {workDiagnosticReason:()=> 'UNKNOWN'},
    './work-request-diagnostics.uts': {reportWorkRequest:()=>{}},
    vue: { reactive: v => v, watch: () => {} }, './customer-cache.uts': { refreshCustomerSnapshot: (_path, load) => load(), invalidateCustomerCache: () => {}, readCustomerSnapshot: () => null },
    './offline-visit.uts': {localOwner:()=>session.authenticated ? session.tenantId+':'+session.userId : '',localVisit:()=>null,localVisits:()=>[],remoteCapture:id=>id},
    './session.uts': { session,hasPermission:p=>session.authenticated&&session.permissions.includes(p) }, './crm.uts': crm, './attendance.uts': { attendance: { serverOffset: -120000, businessDate: '2026-12-05' }, refreshAttendance: async () => {} },
    './location.uts': {workPermissionIssue:()=>permissionIssue},
    './customer-nearby.uts': { customerNearbyVisitLocation: () => recentPoint },
    './recording-background.uts': { retainVisitRecording: () => protection.push('retain'), releaseVisitRecording: () => protection.push('release') },
    './auth.uts': { ensureAccessToken: (_retry, success) => success('test-token') },
    './api.uts': { apiResponseErrorMessage: (_code, status) => '服务暂时不可用（' + status + '），请稍后重试。' },
    './config.uts': { appEnvironment: { gatewayOrigin: 'https://dev.invalid' } },
    './json.uts': { parseApiJson: s => object(JSON.parse(s)) },
    './visit-policy.uts': { visitCaptureRules: async () => { ruleCalls++; return { maximumLocationAccuracyMeters: 100, allowPhotoImport: false, allowRecordingImport: false } } },
    './capture.uts': {
      savedClipPath: c => '/files/' + c.fileName,
      loadSavedClips: success => { loadClips = success },
      recoverPendingVisitClips: (...args) => recovery(...args),
      createVisitCaptureSession: (callback, binding, maximumDuration) => { onChange = callback; starts.push({ binding, maximumDuration }); return {
        start: () => {
          const code = startErrors.shift() ?? 0
          state = { phase: code ? 'error' : 'recording', message: code ? '录音启动失败' : '', activeDurationEstimateMs: 0, savedPath: '', startErrorCode: code }
          callback(state)
        },
        snapshot: () => state, stop: () => {}, retrySave: () => {protection.push('retrySave')}, dispose: () => {},
        retainMissing:()=>retain(),
      } },
    },
  }
  const source = fs.readFileSync(path.join(__dirname, '../app/services/crm-media.uts'), 'utf8')
    .replace(/\/\/ #ifndef APP[\s\S]*?\/\/ #endif/g, '')
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const ctx = { exports: {}, require: name => modules[name], Error, setInterval: (fn, delay) => { const id = ++nextTimer; intervals.set(id, { fn, delay }); return id }, clearInterval: id => intervals.delete(id), setTimeout: fn => delayed.push(fn), uni: {
    env: { USER_DATA_PATH: '/files' }, getStorageSync: key => storage.get(key) ?? '', getStorageInfoSync: () => ({ keys: [...storage.keys()] }), setStorageSync: (key, value) => storage.set(key, value), removeStorageSync: key => storage.delete(key),
    chooseImage: request => { cameras++; cameraRequest = request; assert.deepEqual(plain(request.sourceType), ['camera']) },
    getImageInfo: request => request.success(images.get(request.src) ?? {type:'jpeg',width:1024,height:768}),
    compressImage: request => {
      compressions.push(request)
      const path = 'prepared-' + compressions.length + '.jpg'
      images.set(path,{type:'jpeg',width:request.compressedWidth,height:request.compressedHeight,size:750000})
      request.success({tempFilePath:path})
    },
    getFileSystemManager: () => ({ statSync:path=>[{stats:{size:images.get(path)?.size??120000}}], unlink:()=>{}, access: request => request.success(), copyFile: request => { copies.push(request); request.success() } }),
    uploadFile: request => { uploads.push(request); const response = responses.get(path.basename(request.filePath)); if(typeof response==='function') response(request); else if(response) request.success(response); else if (uploadFails || failingUploadFiles.has(path.basename(request.filePath))) request.fail({}); else request.success({ statusCode: 200, data: JSON.stringify({code:'OK',data:{durationMs:59800,durationEstimated:false,uploadStatus:'STORED'}}) }) },
  } }
  const uploader = { ...ctx, exports: {} }
  const uploadSource = fs.readFileSync(path.join(__dirname, '../app/services/field-media-upload.uts'), 'utf8')
  vm.runInNewContext(ts.transpileModule(uploadSource, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText, uploader)
  const photoModule = { ...ctx, exports: {} }
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/services/work-photo.uts'),'utf8'), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText, photoModule)
  modules['./work-photo.uts'] = photoModule.exports
  modules['./field-media-upload.uts'] = uploader.exports
  vm.runInNewContext(compiled, ctx)
  return { offline: modules["./offline-visit.uts"], crm, images, compressions, diagnostics, media: ctx.exports, storage, uploads, commands, copies, session, clip, starts, startErrors, delayed, protection, failingUploadFiles, responses, tick: () => { for (const { fn, delay } of [...intervals.values()]) if (delay === 100) fn() },
    recentLocation: value => { recentPoint = value == null ? null : object(value) },
    failedUpload: value => { uploadFails = value }, failedLocation: () => { locationFails = true }, cameras: () => cameras, ruleCalls: () => ruleCalls, locationCalls: () => locationCalls, camera: () => cameraRequest,
    saveRecording: (clipToSave = clip) => { state = { ...state, phase: 'saved', savedPath: '/files/' + clipToSave.fileName }; onChange(state) },
    recordingEvent: (phase, savedClip = null, duration = 0, missingSegment=false) => { state = { ...state, phase, savedClip, activeDurationEstimateMs:duration, missingSegment }; onChange(state) },
    retainMissing:fn=>{retain=fn}, permissionIssue:value=>{permissionIssue=value},
    finishIndex: clips => loadClips(clips),
    restoreClips: fn => {recovery=fn},
  }
}
test('recording completed after an account switch stays with its original owner', () => {
  const f = mediaFixture(); f.media.crmStartRecording('capture'); f.media.crmStopRecording(); f.media.crmRecorder.phase = 'saved'; f.saveRecording()
  f.session.userId = 'two'; f.session.revision++; f.finishIndex([f.clip])
  assert.equal(f.media.crmMedia('capture').recordings.length, 0)
  f.session.userId = 'one'; assert.equal(f.media.crmMedia('capture').recordings[0].clip.id, 'clip-one')
  assert.equal(f.media.crmRecorder.mediaRevision, 1)
})
test('a deliberate pause saves its clip, survives reopening and isolates the next visit and account', async () => {
  const f = mediaFixture()
  f.failedUpload(true)
  f.media.crmStartRecording('visit', true)
  f.media.crmPauseVisitRecording('visit')
  assert.equal(f.media.crmUserPaused('visit'), true)
  f.saveRecording()
  f.finishIndex([f.clip])
  f.media.crmEnsureAutomaticRecording('visit')
  assert.equal(f.starts.length, 1)
  const reopened = mediaFixture(f.storage)
  reopened.media.crmEnsureAutomaticRecording('visit')
  assert.equal(reopened.starts.length, 0)
  assert.equal(reopened.media.crmMedia('visit').recordings.length, 1)
  assert.equal(reopened.media.crmUserPaused('other-visit'), false)
  reopened.session.userId = 'other'
  assert.equal(reopened.media.crmUserPaused('visit'), false)
  reopened.session.userId = 'one'
  reopened.media.crmContinueVisitRecording('visit')
  reopened.media.crmContinueVisitRecording('visit')
  assert.equal(reopened.starts.length, 1)
  assert.equal(reopened.media.crmUserPaused('visit'), false)
  const paused = mediaFixture(f.storage)
  paused.media.crmStartRecording('second', true)
  paused.media.crmPauseVisitRecording('second')
  paused.saveRecording()
  paused.finishIndex([paused.clip])
  await paused.media.crmFinishRecording('second')
  paused.media.crmContinueVisitRecording('second')
  assert.equal(paused.starts.length, 1)
  paused.media.crmCompleteRecording('second')
  assert.equal(paused.media.crmUserPaused('second'), false)
})
test('failed recording association blocks new recordings and preserves the saved file for retry', () => {
  const f = mediaFixture(); f.media.crmStartRecording('capture'); f.saveRecording(); f.finishIndex([])
  assert.throws(() => f.media.crmStartRecording('next-capture'), /上一段录音尚未关联/)
  f.media.crmRetryRecording(); f.finishIndex([f.clip]); assert.equal(f.media.crmMedia('capture').recordings.length, 1)
})
test('audio upload retry keeps the clip id and local original; short native tails upload their complete original', async () => {
  const f = mediaFixture(); f.failedUpload(true); f.media.crmStartRecording('capture'); f.saveRecording(); f.finishIndex([f.clip])
  await assert.rejects(f.media.crmUpload('capture', 30), /本机文件已保留/)
  assert.equal(f.media.crmMedia('capture').recordings[0].uploaded, false)
  f.failedUpload(false); await f.media.crmUpload('capture', 30)
  assert.equal(f.uploads[0].formData.clientClipId, f.uploads[1].formData.clientClipId)
  assert.equal(f.media.crmMedia('capture').recordings[0].clip.fileName, 'clip-one.aac')
  assert.equal(f.media.crmMedia('capture').recordings[0].verifiedDurationMs,59800)
  const short = mediaFixture(); short.media.crmStartRecording('capture'); short.saveRecording(); short.finishIndex([{ ...short.clip, activeDurationEstimateMs: 5000 }]); await short.media.crmUpload('capture', 30)
  assert.equal(short.uploads.length, 1); assert.equal(short.commands.length, 0)
  assert.equal(short.media.crmMedia('capture').recordings.length, 1)
})
test('a failed photo and recording do not block the next original recording', async () => {
  const f = mediaFixture()
  f.storage.set('rigour.crm.media.v1.tenant%3Aone.capture', JSON.stringify({
    photos: [{ id: 'photo', fileName: 'photo.jpg', capturedAt: '', longitude: 120, latitude: 30, accuracyMeters: 10, uploaded: false }],
    recordings: [
      { clip: f.clip, uploaded: false },
      { clip: { ...f.clip, id: 'clip-two', fileName: 'clip-two.m4a' }, uploaded: false },
    ],
  }))
  f.failingUploadFiles.add('photo.jpg')
  f.failingUploadFiles.add(f.clip.fileName)
  await assert.rejects(f.media.crmUpload('capture'), /本机文件已保留/)
  const partial = f.media.crmMedia('capture')
  assert.equal(partial.photos[0].uploaded, false)
  assert.equal(partial.recordings[0].uploaded, false)
  assert.equal(partial.recordings[0].clip.fileName, f.clip.fileName)
  assert.equal(partial.recordings[1].uploaded, true)
  assert.deepEqual(f.uploads.map(request => path.basename(request.filePath)), [f.clip.fileName, 'clip-two.m4a', 'photo.jpg'])
  f.failingUploadFiles.clear()
  await f.media.crmUpload('capture')
  assert.equal(f.uploads.filter(request => request.formData.clientClipId === 'clip-two').length, 1)
  assert.equal(f.media.crmMedia('capture').recordings[0].uploaded, true)
  assert.equal(f.media.crmMedia('capture').photos[0].uploaded, true)
})
test('camera opens and saves even when a new location fix is unavailable', async () => {
  const f = mediaFixture(); f.failedLocation()
  const pending = f.media.crmTakePhoto('capture')
  assert.equal(f.cameras(), 1)
  assert.equal(f.ruleCalls(), 0); assert.equal(f.locationCalls(), 0)
  f.camera().success({ tempFilePaths: ['/temporary/photo.jpg'] })
  await pending
  assert.equal(f.ruleCalls(), 0); assert.equal(f.locationCalls(), 0)
  assert.equal(f.media.crmMedia('capture').photos.length, 1)
})

test('definite outside-radius rejection takes fresh GPS on retry while unknown failures retain the command', async () => {
  const f = fixture(); let failed = true
  f.respond(url => { if (url === '/sales/work/store-visits' && failed) throw new Error(f.apiErrorMessage('CRM_STORE_VISIT_OUTSIDE_RADIUS')); return visitHandler(url) })
  await assert.rejects(f.crm.crmStartVisit('100'), /CRM_STORE_VISIT_OUTSIDE_RADIUS/)
  assert.equal(f.storage.size, 0)
  failed = false
  await f.crm.crmStartVisit('100')
  assert.equal(f.locations.length, 2)
  const writes = f.requests.filter(r => r.url === '/sales/work/store-visits')
  assert.notEqual(writes[0].body.requestId, writes[1].body.requestId)
})


function accountPageFixture() {
  let oldRecording = false, crmRecording = false, logoutCount = 0
  const toasts = []
  const source = fs.readFileSync(path.join(__dirname, '../app/pages/work/work.uvue'), 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
  const code = ts.transpileModule(source + '\nexports.logout = logout;', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const modules = {
    '../../services/session.uts': { session: { authenticated: true } },
    '../../services/auth.uts': { logoutCompany: () => logoutCount++ },
    '../../services/visits.uts': { hasActiveVisitRecording: () => oldRecording, loadLocalVisits: () => {} },
    '../../services/crm-media.uts': { crmRecording: () => crmRecording },
    '../../services/commerce.uts': { loadDrafts: () => {} },
    '../../services/sales-profile.uts': {},
  }
  const ctx = { exports: {}, require: name => modules[name], ref: value => ({ value }), computed: getter => ({ get value() { return getter() } }), onLoad: () => {}, onShow: () => {}, uni: { showToast: value => toasts.push(value.title) } }
  vm.runInNewContext(code, ctx)
  return { page: ctx.exports, toasts, logoutCount: () => logoutCount, recording: (old, crm) => { oldRecording = old; crmRecording = crm } }
}
test('account logout preserves the current CRM visit recording', () => {
  const f = accountPageFixture()
  for (const recording of [[false, true]]) {
    f.recording(...recording); f.page.logout(); assert.equal(f.logoutCount(), 0)
  }
  assert.equal(f.toasts.length, 1)
  f.recording(false, false); f.page.logout(); assert.equal(f.logoutCount(), 1)
})
test('photo capture opens only the camera and cancellation leaves no evidence', async () => {
  const f = mediaFixture()
  const pending = f.media.crmTakePhoto('capture')
  assert.equal(f.cameras(), 1); f.camera().fail({})
  await assert.rejects(pending, /拍照未完成/)
  assert.equal(f.ruleCalls(), 0); assert.equal(f.locationCalls(), 0)
  assert.equal(f.cameras(), 1); assert.equal(f.uploads.length, 0)
  assert.equal(f.media.crmMedia('capture').photos.length, 0)
})
test('saving a recording starts automatic upload with explicit native source', async () => {
  const f = mediaFixture(); f.media.crmStartRecording('capture'); f.saveRecording(); f.finishIndex([f.clip])
  await f.media.crmUpload('capture')
  assert.equal(f.uploads.length, 1); assert.equal(f.uploads[0].formData.captureSource, 'APP_RECORDER')
  assert.equal(f.uploads[0].formData.durationMs, undefined)
  assert.equal(f.uploads[0].formData.recordedFrom, new Date(f.clip.createdAt).toISOString())
  assert.equal(f.uploads[0].formData.recordedTo, new Date(f.clip.savedAt).toISOString())
  assert.equal(f.media.crmMedia('capture').recordings[0].uploaded, true)
  assert.equal(f.media.crmMedia('capture').recordings[0].clip.fileName, f.clip.fileName)
})

test('persistent upload queue survives a process restart and stays isolated to its owner', async () => {
  const first = mediaFixture(); first.failedUpload(true); first.media.crmStartRecording('capture'); first.saveRecording(); first.finishIndex([first.clip])
  await first.media.crmUpload('capture').catch(() => {}); await new Promise(setImmediate)
  const second = mediaFixture(first.storage); second.session.userId = 'two'; await second.media.crmRunUploadQueue()
  assert.equal(second.uploads.length, 0)
  second.session.userId = 'one'; await second.media.crmRunUploadQueue()
  assert.equal(second.uploads.length, 1); assert.equal(second.uploads[0].formData.clientClipId, first.clip.id)
  assert.equal(second.media.crmMedia('capture').recordings[0].uploaded, true)
})
test('Android storage type metadata never prevents recovery of later pending visit materials', async () => {
  const prefix = 'rigour.crm.media.v1.tenant%3Aone.'
  const storage = new Map([
    [prefix + 'old', JSON.stringify({ photos: [], recordings: [] })],
    [prefix + 'old__TYPE', 'string'],
    [prefix + 'pending', JSON.stringify({ photos: [{ id: 'photo', fileName: 'photo.jpg', capturedAt: '', longitude: 120, latitude: 30, accuracyMeters: 10, uploaded: false }], recordings: [] })],
    [prefix + 'pending__TYPE', 'string'],
  ])
  const f = mediaFixture(storage); f.media.resumeCrmUploadQueue(); f.finishIndex([])
  await new Promise(setImmediate)
  assert.equal(f.uploads.length, 1)
  assert.equal(f.uploads[0].formData.clientEvidenceId, 'photo')
  assert.equal(f.media.crmMedia('pending').photos[0].uploaded, true)
  assert.equal(storage.get(prefix + 'pending__TYPE'), 'string')
  assert.equal(storage.has(prefix + 'old'), true)
})
test('automatic recorder uses bounded segments and completion waits for durable association', async () => {
  const f = mediaFixture(); f.media.crmStartRecording('capture', true)
  assert.equal(f.starts[0].maximumDuration, 300000)
  assert.deepEqual(plain(f.starts[0].binding), { owner: 'tenant:one', captureId: 'capture', clockOffsetMs: -120000 })
  let completed = false; const finishing = f.media.crmFinishRecording('capture').then(() => { completed = true })
  f.saveRecording(); f.tick(); await Promise.resolve(); assert.equal(completed, false)
  f.finishIndex([f.clip]); f.tick(); await finishing
  assert.equal(completed, true); assert.equal(f.delayed.length, 0)
  assert.equal(f.media.crmEndingVisit('capture'), true)
  assert.equal(f.media.crmMedia('capture').recordings.length, 1)
})
test('a failed segment is not counted or replaced on re-entry and only a confirmed save resumes recording',async()=>{
  const f=mediaFixture()
  f.media.crmStartRecording('capture',true)
  f.recordingEvent('recording',null,300000)
  assert.equal(f.media.crmRecorder.unindexedDurationMs,300000)
  f.recordingEvent('save-error',null,300000)
  f.media.crmEnsureAutomaticRecording('capture')
  assert.equal(f.protection.at(-1),'retrySave')
  assert.equal(f.media.crmRecorder.unindexedDurationMs,0)
  assert.equal(f.starts.length,1);assert.equal(f.delayed.length,0)
  const clip={...f.clip,activeDurationEstimateMs:300000}
  f.saveRecording(clip);f.finishIndex([clip])
  assert.equal(f.media.crmMedia('capture').recordings.length,1)
  assert.equal(f.media.crmRecorder.unindexedDurationMs,0)
  f.delayed.shift()();assert.equal(f.starts.length,2)
})
test('saved segment recovery reconciles the visit timer once and reports missing evidence separately',async()=>{
  const f=mediaFixture()
  f.failedUpload(true)
  f.restoreClips(async(owner,saved,warn)=>{
    warn('未找到文件','missing')
    const clip={...f.clip,owner,captureId:'valid'}
    saved(clip);saved(clip)
    saved({...clip,owner:'other',captureId:'wrong'})
  })
  f.media.startCrmUploadQueue()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(plain(f.media.crmRecorder.unresolvedCaptures),['missing'])
  assert.equal(f.media.crmMedia('valid').recordings.length,1)
  assert.ok(f.media.crmRecorder.mediaRevision>0)
  assert.equal(f.media.crmMedia('missing').recordings.length,0)
  assert.equal(f.media.crmMedia('wrong').recordings.length,0)
})
function missingSegmentFixture(detail={status:'CHECKED_IN'}) {
  const f=mediaFixture(new Map(),detail)
  f.session.permissions.push('crm:store:visit-write','sales:visit:own:write')
  f.media.crmStartRecording('capture',true)
  f.recordingEvent('save-error',null,300000,true)
  return f
}
test('retaining a missing segment starts a distinct segment while keeping old time uncounted and the visit open',async()=>{
  const f=missingSegmentFixture()
  await f.media.crmRetainAndContinue('capture',()=>true)
  assert.equal(f.starts.length,2)
  assert.equal(f.starts.at(-1).binding.captureId,'capture')
  assert.equal(f.media.crmRecorder.unindexedDurationMs,0)
  assert.deepEqual(plain(f.media.crmRecorder.unresolvedCaptures),['capture'])
  assert.equal(f.media.crmMedia('capture').recordings.length,0)
  assert.equal(f.media.crmEndingVisit('capture'),false)
  assert.deepEqual(f.commands.map(c=>c.url),['/sales/me/visits/capture'])
})
test('retaining without a microphone starts no new clip, keeps a deliberate pause, and never submits or counts missing time',async()=>{
  for(const mode of ['open','paused','ending']) {
    const f=missingSegmentFixture()
    if(mode==='paused') {
      f.recordingEvent('recording')
      f.media.crmPauseVisitRecording('capture')
      f.recordingEvent('save-error',null,300000,true)
      assert.equal(f.media.crmUserPaused('capture'),true)
    }
    if(mode==='ending') f.storage.set('rigour.crm.ending.v1.tenant%3Aone.capture','1')
    f.permissionIssue('麦克风权限不足')
    await f.media.crmRetainWithoutRecording('capture',()=>true)
    assert.equal(f.media.crmRecording(),false)
    assert.equal(f.media.crmRecorder.missingSegment,false)
    assert.equal(f.media.crmRecorder.unindexedDurationMs,0)
    assert.deepEqual(plain(f.media.crmRecorder.unresolvedCaptures),['capture'])
    assert.equal(f.media.crmMedia('capture').recordings.length,0)
    assert.equal(f.media.crmEndingVisit('capture'),mode==='ending')
    assert.equal(f.media.crmUserPaused('capture'),mode!=='ending')
    f.media.crmEnsureAutomaticRecording('capture')
    assert.equal(f.starts.length,1)
    assert.equal(f.commands.length,0)
    await f.media.crmFinishRecording('capture',true)
    assert.equal(f.starts.length,1)
  }
})
test('the missing file must remain confirmed and retained on the same account and page before releasing the recorder',async()=>{
  for(const change of [
    f=>f.retainMissing(async()=>false),
    f=>f.retainMissing(async()=>{f.session.userId='other';return true}),
    f=>f.retainMissing(async()=>{f.recordingEvent('saving');f.recordingEvent('save-error',null,300000,true);return true}),
    f=>f.retainMissing(async()=>{f.storage.set=()=>{};return true}),
    f=>f.recordingEvent('save-error'),f=>f.session.authenticated=false
  ]) {
    const f=missingSegmentFixture();change(f)
    await assert.rejects(f.media.crmRetainWithoutRecording('capture',()=>true))
    assert.equal(f.media.crmRecording(),true)
    assert.equal(f.starts.length,1)
    assert.equal(f.commands.length,0)
  }
  const f=missingSegmentFixture()
  await assert.rejects(f.media.crmRetainWithoutRecording('other',()=>true))
  await assert.rejects(f.media.crmRetainWithoutRecording('capture',()=>false))
  assert.equal(f.media.crmRecording(),true)
})
test('recovering a different segment for the same visit does not erase a missing-file warning',async()=>{
  const f=mediaFixture()
  f.failedUpload(true)
  f.restoreClips(async(owner,saved,warn)=>{
    warn('未找到文件','capture')
    saved({...f.clip,owner,captureId:'capture'})
  })
  f.media.startCrmUploadQueue()
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(plain(f.media.crmRecorder.unresolvedCaptures),['capture'])
  assert.equal(f.media.crmMedia('capture').recordings.length,1)
})
test('a failed manual finish stays blocked but permits explicit recovery, and a concurrent automatic finish stays fenced',async()=>{
  const f=missingSegmentFixture()
  await assert.rejects(f.media.crmFinishRecording('capture',true),/录音文件缺失/)
  assert.equal(f.media.crmEndingVisit('capture'),false)
  f.recordingEvent('recording')
  const finishing=f.media.crmFinishRecording('capture',true)
  f.recordingEvent('save-error',null,300000,true);f.tick()
  await assert.rejects(finishing,/尚未确认保存/)
  assert.equal(f.media.crmEndingVisit('capture'),false)
  assert.equal(f.starts.length,1)
  f.recordingEvent('recording')
  const manual=f.media.crmFinishRecording('capture',true)
  const automatic=f.media.crmFinishRecording('capture')
  f.recordingEvent('save-error',null,300000,true);f.tick()
  await Promise.all([assert.rejects(manual),assert.rejects(automatic)])
  assert.equal(f.media.crmEndingVisit('capture'),true)
  await assert.rejects(f.media.crmRetainAndContinue('capture',()=>true))
  assert.equal(f.starts.length,1)
})
test('no continuation on failed retention, changed owner or permission, retry races, hidden page and terminal visits',async()=>{
  for(const change of [
    f=>f.retainMissing(async()=>false),
    f=>f.retainMissing(async()=>{f.session.userId='other';return true}),
    f=>f.retainMissing(async()=>{f.session.permissions=[];return true}),
    f=>f.retainMissing(async()=>{f.permissionIssue('麦克风权限不足');return true}),
    f=>f.retainMissing(async()=>{f.recordingEvent('saving');f.recordingEvent('save-error',null,300000,true);return true}),
    f=>f.recordingEvent('saving'),f=>f.recordingEvent('save-error'),f=>f.session.authenticated=false,
    f=>f.storage.set('rigour.crm.ending.v1.tenant%3Aone.capture','1'),
  ]) {
    const f=missingSegmentFixture();change(f)
    await assert.rejects(f.media.crmRetainAndContinue('capture',()=>true))
    assert.equal(f.starts.length,1)
  }
  for(const detail of [{status:'CHECKED_OUT'},{status:'CANCELLED'},{status:'PENDING_REVIEW'},
      {status:'CHECKED_IN',resultSubmittedAt:'now'},{status:'CHECKED_IN',endReason:'PERMISSION_LOST'},
      {status:'CHECKED_IN',endReason:'WORK_DAY_CUTOFF'},{status:'CHECKED_IN',checkedOutAt:'now'}]) {
    const f=missingSegmentFixture(detail)
    await assert.rejects(f.media.crmRetainAndContinue('capture',()=>true))
    assert.equal(f.starts.length,1)
  }
  const f=missingSegmentFixture()
  await assert.rejects(f.media.crmRetainAndContinue('capture',()=>false))
  await assert.rejects(f.media.crmRetainAndContinue('other',()=>true))
  assert.equal(f.starts.length,1)
})
test('continuous iOS audio queues each native file once while the same microphone carries on and waits for the final close', async () => {
  const f = mediaFixture()
  f.failedUpload(true)
  f.media.crmStartRecording('capture', true)
  const first = { ...f.clip, id: 'first', fileName: 'first.m4a', owner: 'tenant:one', captureId: 'capture' }
  const last = { ...first, id: 'last', fileName: 'last.m4a' }
  f.recordingEvent('segment', first)
  f.recordingEvent('segment', first)
  f.recordingEvent('recording')
  assert.equal(f.protection.filter(action => action === 'retain').length, 1)
  let finished = false
  const finish = f.media.crmFinishRecording('capture').then(() => { finished = true })
  f.recordingEvent('segment', last)
  f.tick()
  await Promise.resolve()
  assert.equal(finished, false)
  f.recordingEvent('closed')
  f.tick()
  await finish
  assert.equal(f.starts.length, 1)
  assert.equal(f.delayed.length, 0)
  assert.deepEqual(plain(f.media.crmMedia('capture').recordings.map(item => item.clip.id)), ['first', 'last'])
  assert.deepEqual(JSON.parse(f.storage.get('rigour.crm.upload.v1.tenant%3Aone')), ['capture'])
})
test('customer addresses preserve province city county without duplicate prefixes', () => {
 const {crm} = fixture()
 assert.equal(crm.crmDisplayAddress(object({provinceName:'四川省',cityName:'成都市',countyName:'武侯区',address:'人民南路12号'})), '四川省 · 成都市 · 武侯区 · 人民南路12号')
 assert.equal(crm.crmDisplayAddress(object({provinceName:'四川省',cityName:'成都市',countyName:'武侯区',address:'四川省成都市武侯区人民南路12号'})), '四川省 · 成都市 · 武侯区 · 人民南路12号')
 assert.equal(crm.crmDisplayAddress(object({provinceName:'北京市',cityName:'北京市',countyName:'朝阳区',address:'测试路1号'})), '北京市 · 朝阳区 · 测试路1号')
 assert.equal(crm.crmDisplayAddress(object({address:'待核实地址'})), '待核实地址')
})
test('public region options come only from the authorized context and preserve hierarchy', async () => {
 const f=fixture();f.respond(() => ({data:{areas:[{code:'510000',name:'四川省',level:'PROVINCE',parentCode:null},{code:'510100',name:'成都市',level:'PREFECTURE',parentCode:'510000'},{code:'510107',name:'武侯区',level:'COUNTY',parentCode:'510100'}]}}))
 const areas=await f.crm.crmPublicAreas();assert.equal(f.requests[0].url,'/crm/stores/context?view=PUBLIC')
 assert.deepEqual(plain(f.crm.crmAreaChildren(areas,'COUNTY','510100')).map(a=>a.code),['510107'])
 assert.equal(f.crm.crmAreaChildren(areas,'COUNTY','330100').length,0)
})
test('public pagination and count use the same server-side region filters', async () => {
 const f=fixture();f.respond(() => ({data:{total:42,items:[],nextCursor:'81'}}))
 const result=await f.crm.crmList('PUBLIC','&keyword','95','&province=510000&city=510100&county=510107')
 const url=new URL('https://test'+f.requests[0].url)
 assert.equal(url.searchParams.get('view'),'PUBLIC');assert.equal(url.searchParams.get('city'),'510100');assert.equal(url.searchParams.get('county'),'510107');assert.equal(url.searchParams.get('cursor'),'95');assert.equal(url.searchParams.get('keyword'),'&keyword');assert.equal(result.total,42)
})

test('recent same-account normalized location avoids a second GPS request but server still receives visit command',async()=>{
 const f=fixture();f.respond(visitHandler)
 const point={owner:f.crm.crmOwner(),requestedAt:Date.now()-5000,observedAt:Date.now()-3000,receivedAt:Date.now()-2000,location:object({longitude:120.004,latitude:30.002,accuracyMeters:12,source:'APP_NATIVE'})}
 const stages=[];await f.crm.crmStartVisit('100',100,point,s=>stages.push(s))
 assert.equal(f.locations.length,0);assert.equal(f.requests.some(r=>r.url.endsWith('/location/normalize')),false)
 assert.deepEqual(f.requests.find(r=>r.url==='/sales/work/store-visits').body.location,plain(point.location))
 assert.ok(stages.includes('核对拜访…'));assert.ok(stages.includes('正在进入…'))
})
test('a work-day receipt avoids duplicate day reads while creation still reaches the authoritative endpoint',async()=>{
 const f=fixture();f.respond(visitHandler)
 const point={owner:f.crm.crmOwner(),requestedAt:Date.now()-5000,observedAt:Date.now()-3000,receivedAt:Date.now()-2000,location:object({longitude:120.004,latitude:30.002,accuracyMeters:12,source:'APP_NATIVE'})}
 await f.crm.crmStartVisit('100',100,point,null,null,'read-day')
 assert.equal(f.requests.some(r=>r.url.includes('/work-days/')),false)
 const command=f.requests.find(r=>r.url==='/sales/work/store-visits')
 assert.equal(command.body.workDayId,'read-day');assert.equal(f.locations.length,0)
 f.respond(url=>{if(url==='/sales/work/store-visits')throw new Error('工作日已结束');return visitHandler(url)})
 await assert.rejects(f.crm.crmStartVisit('100',100,point,null,null,'read-day'),/工作日已结束/)
})
test('stale, clock-invalid, inaccurate or foreign-account prepared locations cannot be reused',async()=>{
 const f=fixture();const now=Date.now(),base={owner:f.crm.crmOwner(),requestedAt:now-5000,observedAt:now-3000,receivedAt:now-2000,location:object({longitude:120.004,latitude:30.002,accuracyMeters:12,source:'APP_NATIVE'})}
 for(const bad of [{...base,owner:'other'},{...base,requestedAt:now-32000,observedAt:now-31000},{...base,receivedAt:now+60000},{...base,requestedAt:NaN},{...base,location:object({longitude:120,latitude:30,accuracyMeters:200,source:'APP_NATIVE'})}]) assert.equal(f.crm.crmRecentVisitLocation(bad,100),null)
 f.respond(visitHandler);await f.crm.crmStartVisit('100',100,{...base,requestedAt:now-32000,observedAt:now-31000});assert.equal(f.locations.length,1)
})
test('visit preparation fetches independent context in parallel and stops before any write after cancellation',async()=>{
 const f=fixture();let current=true;const finish=[]
 f.respond(url=>new Promise(resolve=>finish.push(()=>resolve(visitHandler(url)))))
 const pending=f.crm.crmStartVisit('100',100,null,null,()=>current);await new Promise(setImmediate)
 assert.equal(finish.length,3);current=false;finish.forEach(resolve=>resolve())
 await assert.rejects(pending,/作业已取消/);assert.equal(f.locations.length,0);assert.equal(f.requests.some(r=>r.method==='POST'),false)
})

test('successful photo keeps camera source and capture time, saves locally and uploads without coordinates', async () => {
  const f = mediaFixture()
  const pending = f.media.crmTakePhoto('capture')
  f.camera().success({ tempFilePaths: ['/temporary/photo.jpg'] })
  await pending
  const photo = f.media.crmMedia('capture').photos[0]
  assert.equal(photo.captureSource, 'APP_CAMERA')
  assert.equal(photo.longitude, undefined); assert.equal(photo.latitude, undefined); assert.equal(photo.accuracyMeters, undefined)
  assert.equal(f.copies[0].srcPath, '/temporary/photo.jpg')
  assert.ok(Math.abs(Date.parse(photo.capturedAt) - (Date.now() - 120000)) < 5000)
  await f.media.crmUploadPhotos('capture')
  assert.equal(f.uploads[0].formData.captureSource, 'APP_CAMERA')
  assert.deepEqual(Object.keys(f.uploads[0].formData).sort(), ['captureSource', 'capturedAt', 'clientEvidenceId'])
  assert.equal(f.media.crmMedia('capture').photos[0].uploaded, true)
})
test('switching account while the camera is open cannot save or locate for the new owner', async () => {
  const f = mediaFixture(); const pending = f.media.crmTakePhoto('capture')
  f.session.userId = 'two'; f.session.revision++
  f.camera().success({ tempFilePaths: ['/temporary/photo.jpg'] })
  await assert.rejects(pending, /账号已变更/)
  assert.equal(f.locationCalls(), 0); assert.equal(f.copies.length, 0); assert.equal(f.storage.size, 0)
})


test('microphone foreground service stays active between automatic segments and stops after explicit finish', async () => {
  const f = mediaFixture(); f.media.crmStartRecording('capture', true)
  assert.ok(f.protection.includes('retain'))
  f.saveRecording(); f.finishIndex([f.clip])
  assert.equal(f.protection.includes('release'), false)
  assert.equal(f.delayed.length, 1)
  await f.media.crmFinishRecording('capture')
  assert.equal(f.protection.at(-1), 'release')
  f.delayed.shift()(); assert.equal(f.starts.length, 1)
})

test('two consecutive segment boundaries recover a temporary native start failure without a page visit', () => {
  const f = mediaFixture()
  f.media.crmStartRecording('capture', true)
  for (let index = 1; index <= 2; index++) {
    const clip = { ...f.clip, id: 'clip-' + index, fileName: index + '.aac', activeDurationEstimateMs: 300000 }
    f.startErrors.push(1107604)
    f.saveRecording(clip)
    f.finishIndex([clip])
    f.delayed.shift()()
    assert.equal(f.media.crmRecorder.phase, 'restarting')
    f.media.crmEnsureAutomaticRecording('capture')
    assert.equal(f.delayed.length, 1)
    f.delayed.shift()()
    assert.equal(f.media.crmRecorder.phase, 'recording')
  }
  assert.equal(f.media.crmMedia('capture').recordings.length, 2)
  assert.equal(f.starts.length, 5)
})

test('permission denial has one recovery action and never starts a retry loop', () => {
  const f = mediaFixture()
  f.media.crmStartRecording('capture', true)
  f.startErrors.push(1107601)
  f.saveRecording(); f.finishIndex([f.clip]); f.delayed.shift()()
  assert.equal(f.media.crmRecorder.phase, 'error')
  assert.doesNotThrow(() => f.media.crmEnsureAutomaticRecording('capture'))
  assert.equal(f.delayed.length, 0)
  assert.equal(f.starts.length, 2)
})

test('a persistent microphone start failure stops after three retries and an account change cancels a queued retry', () => {
  const f = mediaFixture()
  f.media.crmStartRecording('capture', true)
  f.startErrors.push(1107604, 1107604, 1107604, 1107604)
  f.saveRecording(); f.finishIndex([f.clip])
  for (let attempt = 0; attempt < 4; attempt++) f.delayed.shift()()
  assert.equal(f.starts.length, 5)
  assert.equal(f.delayed.length, 0)
  assert.equal(f.media.crmRecorder.phase, 'error')
  f.media.resumeCrmUploadQueue()
  assert.equal(f.delayed.length, 1)
  f.session.userId = 'another'
  f.delayed.shift()()
  assert.equal(f.starts.length, 5)
})

test('ending a visit during native start recovery preserves the sealed clip and cancels the next attempt', async () => {
  const f = mediaFixture()
  f.media.crmStartRecording('capture', true)
  f.startErrors.push(1107604)
  f.saveRecording(); f.finishIndex([f.clip]); f.delayed.shift()()
  assert.equal(f.media.crmRecorder.phase, 'restarting')
  await f.media.crmFinishRecording('capture')
  for (const run of f.delayed) run()
  assert.equal(f.starts.length, 2)
  assert.equal(f.media.crmMedia('capture').recordings.length, 1)
})

test('camera files rejected only for distance or accuracy by an old version recover without retaking', async () => {
  const f = mediaFixture(), key = 'rigour.crm.media.v1.tenant%3Aone.capture'
  const first = { id:'first', fileName:'first.jpg', capturedAt:'2026-12-04T13:02:00Z', longitude:120.01, latitude:30.02, accuracyMeters:114, uploaded:false, rejection:'拍照位置距离门店 114 米，超过规则允许的 100 米' }
  const second = { ...first, id:'second', fileName:'second.jpg', rejection:'定位精度不足' }
  f.storage.set(key, JSON.stringify({photos:[first, second], recordings:[]}))
  await f.media.crmUploadPhotos('capture')
  assert.equal(f.uploads.length, 0, 'background sync must leave completed historical visits alone')
  f.media.crmRecoverVisitPhotos('capture')
  assert.ok(f.media.crmMedia('capture').photos.every(p => f.media.crmPhotoPending(p) || p.uploaded))
  await f.media.crmUploadPhotos('capture')
  assert.deepEqual(f.uploads.map(u => u.formData.clientEvidenceId), ['first', 'second'])
  assert.equal(f.uploads[0].formData.longitude, '120.01')
  assert.equal(f.uploads[0].formData.capturedAt, first.capturedAt)
  assert.ok(JSON.parse(f.storage.get(key)).photos.every(p => p.uploaded))
  const restored = mediaFixture(f.storage)
  await restored.media.crmUploadPhotos('capture')
  assert.equal(restored.uploads.length, 0); assert.equal(f.locationCalls(), 0)
})

test('joining photo upload includes a new photo saved while the previous batch was in flight', async()=>{
 const f=mediaFixture(), key='rigour.crm.media.v1.tenant%3Aone.capture'
 const first={id:'one',fileName:'one.jpg',capturedAt:'',longitude:120,latitude:30,accuracyMeters:5,uploaded:false}
 const second={...first,id:'two',fileName:'two.jpg'}
 f.storage.set(key,JSON.stringify({photos:[first],recordings:[]}))
 let release
 f.responses.set('one.jpg',req=>{release=()=>req.success({statusCode:200,data:JSON.stringify({code:'OK',data:{}})})})
 const uploading=f.media.crmUploadPhotos('capture')
 f.storage.set(key,JSON.stringify({photos:[first,second],recordings:[]}))
 const joined=f.media.crmUploadPhotos('capture')
 await new Promise(setImmediate)
 release();await Promise.all([uploading,joined])
 assert.deepEqual(f.uploads.map(u=>u.formData.clientEvidenceId),['one','two'])
 assert.ok(JSON.parse(f.storage.get(key)).photos.every(p=>p.uploaded))
})
test('multiple waiting visit uploads cannot start twice or release another live upload',async()=>{
 const f=mediaFixture()
 const mediaKey='rigour.crm.media.v1.tenant%3Aone.'
 for(const id of ['first','second']) {
   const clip={...f.clip,id,fileName:id+'.aac'}
   f.storage.set(mediaKey+id,JSON.stringify({photos:[],recordings:[{clip,uploaded:false,captureSource:'APP_RECORDER'}]}))
 }
 const receipts=[]
 for(const id of ['first','second']) f.responses.set(id+'.aac',request=>receipts.push(()=>request.success({statusCode:200,data:JSON.stringify({code:'OK',data:{durationMs:60000,durationEstimated:false,uploadStatus:'STORED'}})})))
 const first=f.media.crmUpload('first'), second=f.media.crmUpload('second'), duplicate=f.media.crmUpload('second')
 assert.equal(f.uploads.length,1);receipts[0]();await first;await new Promise(setImmediate)
 assert.deepEqual(f.uploads.map(u=>u.formData.clientClipId),['first','second'])
 receipts[1]();await Promise.all([second,duplicate])
})

test('submitting a different checked-out visit preserves automatic recording of the active visit',async()=>{
 const f=mediaFixture();f.media.crmStartRecording('active',true)
 await f.media.crmFinishRecording('previous')
 f.saveRecording();f.finishIndex([f.clip])
 assert.equal(f.delayed.length,1);f.delayed.shift()()
 assert.equal(f.starts.length,2)
})

function editorFixture() {
 const code=fs.readFileSync(path.join(__dirname,'../app/pages/crm/crm.uvue'),'utf8').match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1]
 const compiled=ts.transpileModule(code+'\npageVisible=true; owner=crmOwner(); editorOnly.value=true; storeId.value="test-store"; store.value={id:"test-store",name:"门店",businessStatus:"OPEN",revision:2}; exports.api={store,mode,reason,businessStatus,save,searchSource,sourceKeyword,sourceStores};',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 let owner='original';const hooks={},writes=[],modals=[],navigation=[],searches=[]
 const crm={crmOwner:()=>owner,crmMessage:e=>e.message,crmMutation:(path,method,body)=>new Promise(r=>writes.push({path,method,body,resolve:r})),crmList:()=>new Promise(r=>searches.push(r))}
 const ctx={exports:{},require:k=>k.includes('session')?{session:{authenticated:true}}:crm,ref:value=>({value}),computed:get=>({get value(){return get()}}),watch:()=>{},onLoad:fn=>hooks.load=fn,onShow:fn=>hooks.show=fn,onHide:fn=>hooks.hide=fn,onUnload:fn=>hooks.unload=fn,nextTick:fn=>fn(),uni:{showModal:modal=>modals.push(modal),showToast:()=>navigation.push('toast'),navigateBack:()=>navigation.push('back')}}
 vm.runInNewContext(compiled,ctx)
 return {api:ctx.exports.api,change:()=>owner='another',hooks,writes,modals,navigation,searches}
}

for(const mode of ['release','business']) test('pending '+mode+' confirmation cannot mutate the store after an account switch',async()=>{
 const f=editorFixture();f.api.mode.value=mode;f.api.reason.value='门店调整';f.api.businessStatus.value='CLOSED'
 const action=f.api.save();assert.equal(f.modals.length,1)
 f.change();f.modals[0].success({confirm:true});await new Promise(setImmediate)
 if(f.writes.length)f.writes[0].resolve({})
 await action;assert.equal(f.writes.length,0);assert.deepEqual(f.navigation,[])
})
test('a saved customer release received after leaving cannot navigate back from a different page',async()=>{
 const f=editorFixture();f.api.mode.value='release';f.api.reason.value='移交门店'
 const action=f.api.save();f.modals[0].success({confirm:true});await new Promise(setImmediate)
 assert.equal(f.writes.length,1);f.hooks.hide();f.writes[0].resolve({});await action
 assert.deepEqual(f.navigation,[])
})
test('a slower source-customer search cannot overwrite the results of a newer search or an exited editor',async()=>{
 const f=editorFixture();f.api.mode.value='link';f.api.sourceKeyword.value='旧';const old=f.api.searchSource()
 f.api.sourceKeyword.value='新';const latest=f.api.searchSource()
 f.searches[1]({items:[{id:'new'}]});await latest;f.searches[0]({items:[{id:'stale'}]});await old
 assert.equal(f.api.sourceStores.value[0].id,'new')
 const hidden=f.api.searchSource();f.hooks.hide();f.searches[2]({items:[{id:'late'}]});await hidden
 assert.equal(f.api.sourceStores.value[0].id,'new')
})

test('visit recorder emits one start despite repeated snapshots and associates a saved clip only with its owner', () => {
  const f = mediaFixture()
  f.media.crmStartRecording('capture'); f.saveRecording(); f.finishIndex([f.clip])
  assert.deepEqual(f.diagnostics.map(event => event.slice(0,2)), [['RECORDING','STARTED'],['RECORDING','SAVED']])
  assert.equal(f.diagnostics[1][2].operationId,f.clip.id)
  assert.equal(f.diagnostics[1][2].fileName,undefined)
  const switched = mediaFixture()
  switched.media.crmStartRecording('capture'); switched.saveRecording()
  switched.session.userId='other'; switched.finishIndex([switched.clip])
  assert.equal(switched.diagnostics.length,1)
})

test('legacy range rejection repairs original clip once; a restart after losing the receipt replays identical evidence',async()=>{
  const from=Date.parse('2026-12-05T05:49:54Z')
  const visit={checkedInAt:new Date(from).toISOString(),checkedOutAt:new Date(from+20000).toISOString()}
  const f=mediaFixture(new Map(),visit)
  const clip={...f.clip,createdAt:from+122000,savedAt:from+136000}
  const key='rigour.crm.media.v1.tenant%3Aone.capture'
  f.storage.set(key,JSON.stringify({photos:[],recordings:[{clip,uploaded:false}]}))
  f.responses.set(clip.fileName,request=>{
    if(f.uploads.length===1)request.success({statusCode:400,data:JSON.stringify({code:'SALES_RECORDING_INVALID',message:'录音结束时间超出本次拜访范围'})})
    else request.fail({})
  })
  await assert.rejects(f.media.crmUpload('capture'),/上传中断/)
  assert.equal(f.uploads.length,2)
  const original=f.uploads[0],retry=f.uploads[1]
  assert.equal(original.filePath,retry.filePath)
  assert.equal(retry.formData.clientClipId,clip.id)
  assert.equal(retry.formData.recordedFrom,new Date(from+2000).toISOString())
  assert.equal(retry.formData.recordedTo,new Date(from+16000).toISOString())
  assert.equal(f.media.crmMedia('capture').recordings[0].uploaded,false)
  const b=mediaFixture(f.storage,visit)
  await b.media.crmUpload('capture')
  assert.deepEqual(plain(b.uploads[0].formData),plain(retry.formData))
  assert.equal(b.media.crmMedia('capture').recordings[0].uploaded,true)
})

test('a measured silent upload counts its decoded duration and retains the recording with a microphone warning', async () => {
  const f=mediaFixture()
  f.responses.set(f.clip.fileName, {statusCode:200,data:JSON.stringify({code:'OK',data:{clientClipId:f.clip.id,verifyStatus:'VERIFIED',uploadStatus:'RECEIVED',durationMs:60544,durationEstimated:false,verifiedDurationMs:60544,silentDurationMs:60544}})})
  f.media.crmStartRecording('capture'); f.saveRecording(); f.finishIndex([f.clip])
  await f.media.crmUpload('capture')
  const saved=f.media.crmMedia('capture').recordings[0]
  assert.equal(saved.verifiedDurationMs,60544); assert.equal(saved.recordingDurationMs,60544)
  assert.equal(saved.recordingIssue,'NO_AUDIO_SIGNAL'); assert.equal(saved.uploaded,true); assert.equal(saved.clip.fileName,f.clip.fileName)
})
test('duplicate acknowledgements from current and older servers keep the local original and count zero', async () => {
  for (const data of [{uploadStatus:'DUPLICATE_NOT_COUNTED',clientClipId:'clip-one',verifiedDurationMs:0}, {uploadStatus:'RECEIVED',clientClipId:'other',verifiedDurationMs:61000}]) {
    const f=mediaFixture()
    f.responses.set(f.clip.fileName,{statusCode:200,data:JSON.stringify({code:'OK',data})})
    f.media.crmStartRecording('capture'); f.saveRecording(); f.finishIndex([f.clip]); await f.media.crmUpload('capture')
    const saved=f.media.crmMedia('capture').recordings[0]
    assert.equal(saved.verifiedDurationMs,0); assert.equal(saved.recordingDurationMs,0); assert.equal(saved.recordingIssue,'DUPLICATE'); assert.equal(saved.uploaded,true); assert.equal(saved.clip.id,f.clip.id)
  }
})

test('a 50 MP portrait is resized proportionally before being saved, and withdrawal waits for an in-flight upload', async () => {
  const f = mediaFixture()
  f.images.set('portrait.jpg', {type:'jpeg',width:6144,height:8192,size:3500000})
  const capture = f.media.crmTakePhoto('capture')
  f.camera().success({tempFilePaths:['portrait.jpg']}); await capture
  assert.equal(f.compressions[0].compressedWidth,1440)
  assert.equal(f.compressions[0].compressedHeight,1920)
  assert.equal(f.copies[0].srcPath,'prepared-1.jpg')
  await f.media.crmRemovePhoto('capture','photo-one')
  assert.equal(f.media.crmMedia('capture').photos.length,0)
  assert.equal(f.commands.at(-1).method,'DELETE')
})
test('oversize queued files reuse the old ID and never replace an already accepted server image', async () => {
  for (const received of [false,true]) {
    const f = mediaFixture(new Map(), {photos: received ? [{clientEvidenceId:'old'}] : []})
    const key='rigour.crm.media.v1.tenant%3Aone.capture'
    f.storage.set(key,JSON.stringify({photos:[{id:'old',fileName:'old.png',capturedAt:'2026-12-09T00:00:00Z',uploaded:false}],recordings:[]}))
    f.images.set('/files/rigour-crm-evidence/old.png',{type:'png',width:1600,height:1600,size:5200000})
    await f.media.crmUploadPhotos('capture')
    assert.equal(f.media.crmMedia('capture').photos[0].uploaded,true)
    assert.equal(f.uploads.length,received?0:1)
    if (!received) assert.equal(f.uploads[0].formData.clientEvidenceId,'old')
    await f.media.crmRemovePhoto('capture','old')
    assert.equal(f.commands.at(-1).method,'DELETE')
    assert.equal(f.media.crmMedia('capture').photos.length,0)
  }
})

function offlineFixture(storage, session, requests, send, confirm=true, routes=[]) {
  const modules = {
    './session.uts': {session},
    './crm.uts': {
      crmId: () => 'crm-fixture-abc-12345', crmRecentVisitLocation: () => null,
      crmOwner: () => session.authenticated ? session.userId : '',
      crmObject: row => row, crmCall: async (url, method, body) => {
        requests.push({url,method,body})
        return object(await send(url, body))
      },
    },
    './customer-nearby.uts': {customerNearbyVisitLocation: () => null},
    './location.uts': {requireWorkBackgroundLocation:async()=>{}},
    './attendance.uts': {attendance: {day: {id:'day',status:'ACTIVE'},captureUntil:Date.now()+3600000,serverOffset:0}},
    './visit-policy.uts': {requestVisitMicrophone:async()=>{}},
    './visit-fieldwork.uts': {parseVisitForm:data=>data},
  }
  const source=fs.readFileSync(path.join(__dirname,'../app/services/offline-visit.uts'),'utf8')
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2020,module:ts.ModuleKind.CommonJS}}).outputText
  const ctx={exports:{},require:n=>modules[n],Error,JSON:{stringify:JSON.stringify,parse:s=>object(JSON.parse(s))},
    uni:{setStorageSync:(k,v)=>storage.set(k,v),getStorageSync:k=>storage.get(k)??'',showModal:o=>o.success({confirm}),navigateTo:o=>routes.push(o.url)}}
  vm.runInNewContext(js,ctx)
  return ctx.exports
}

test('basement capture survives loss of session connectivity and restart, isolates accounts and replays the same server capture',async()=>{
  const storage=new Map(), requests=[], session={authenticated:true,tenantId:'T',userId:'A'}
  let attempts=0
  const server=async(url)=>{
    if (url.endsWith('store-visits')) return {captureId:'real',visitId:'100'}
    if (++attempts===1) throw new Error('网络超时')
    return {resultSubmittedAt:'2026-12-15T03:02:01Z'}
  }
  const fixture=()=>offlineFixture(storage,session,requests,server)
  const f=fixture()
  f.cacheVisitKit({id:'12',revision:5,ownershipId:'77',pool:'PRIVATE',name:'球房',businessStatus:'OPEN'},object({}),[],{automaticRecording:true})
  session.authenticated=false; session.offlineOwner='T:A'; session.recoveryPending=true
  await fixture().startLocalVisit('12')
  const v=fixture().localVisits()[0]
  assert.equal(v.kit.rules.automaticRecording,true)
  assert.equal(requests.length,0)
  await fixture().startLocalVisit('12')
  assert.equal(fixture().localVisits().length,1)
  session.offlineOwner='T:B'
  assert.equal(fixture().localVisits().length,0)
  assert.equal(fixture().visitKits().length,0)
  session.authenticated=true
  v.ended=v.started+660000
  v.result=JSON.stringify({result:{fieldwork:{storeRevision:5}},offlineEndedAt:new Date(v.ended).toISOString()})
  f.saveLocalVisit('T:A',v)
  const uploads=[]
  const upload=async id=>uploads.push(fixture().remoteCapture(id))
  await assert.rejects(fixture().syncLocalVisit(v.capture,upload),/网络超时/)
  assert.equal(fixture().localVisit(v.capture).server,'real')
  assert.equal(fixture().pendingLocalVisit('real').capture,v.capture)
  assert.equal(fixture().pendingLocalVisit(v.capture).server,'real')
  assert.equal(fixture().pendingLocalVisit(''),null)
  const confirmed=fixture().localVisit(v.capture)
  confirmed.lastError='门店资料已更新，请刷新后确认'
  assert.equal(fixture().needsStoreConfirmation(confirmed),true)
  confirmed.confirmedRevision=12
  f.saveLocalVisit('T:A',confirmed)
  await fixture().syncLocalVisit(v.capture,upload)
  assert.equal(fixture().localVisits().length,0)
  assert.equal(fixture().pendingLocalVisit('real'),null)
  assert.deepEqual(uploads,['real','real'])
  assert.equal(requests[0].body.location,null)
  assert.equal(requests[0].body.requestId,v.capture)
  assert.equal(requests[1].body.result.fieldwork.storeRevision,6)
  assert.equal(requests[2].body.result.fieldwork.storeRevision,12)
  assert.equal(requests.length,3)
  assert.equal(requests[2].url,'/sales/me/visits/real/complete')
})

test('permanent upload rejection is held locally and background sync does not submit it every 30 seconds',async()=>{
  const f=mediaFixture()
  const clip={...f.clip,clockOffsetMs:0}
  const key='rigour.crm.media.v1.tenant%3Aone.capture'
  f.storage.set(key,JSON.stringify({photos:[],recordings:[{clip,uploaded:false}]}))
  f.storage.set('rigour.crm.upload.v1.tenant%3Aone',JSON.stringify(['capture']))
  f.responses.set(clip.fileName,{statusCode:400,data:JSON.stringify({code:'SALES_RECORDING_INVALID',message:'录音时间无效'})})
  await f.media.crmRunUploadQueue()
  await f.media.crmRunUploadQueue()
  assert.equal(f.uploads.length,1)
  assert.equal(f.media.crmMedia('capture').recordings[0].rejected,true)
  assert.equal(f.media.crmMedia('capture').recordings[0].uploaded,false)
  await assert.rejects(f.media.crmUpload('capture'),/录音时间无效/)
  assert.equal(f.uploads.length,2)
})

test('a recording rejected after legacy clock correction cannot enter a background submission loop',async()=>{
  const from=Date.parse('2026-12-05T05:49:54Z')
  const visit={checkedInAt:new Date(from).toISOString(),checkedOutAt:new Date(from+20000).toISOString()}
  const f=mediaFixture(new Map(),visit)
  const clip={...f.clip,createdAt:from+122000,savedAt:from+136000}
  const key='rigour.crm.media.v1.tenant%3Aone.capture'
  f.storage.set(key,JSON.stringify({photos:[],recordings:[{clip,uploaded:false}]}))
  f.storage.set('rigour.crm.upload.v1.tenant%3Aone',JSON.stringify(['capture']))
  f.responses.set(clip.fileName,request=>request.success({statusCode:400,data:JSON.stringify({
    code:'SALES_RECORDING_INVALID',message:f.uploads.length===1?'录音结束时间超出本次拜访范围':'录音文件不是完整有效的AAC音频'})}))
  await f.media.crmRunUploadQueue()
  assert.equal(f.uploads.length,2)
  const held=f.media.crmMedia('capture').recordings[0]
  assert.equal(held.clip.clockOffsetMs,-120000)
  assert.equal(held.rejected,true)
  assert.equal(held.uploaded,false)
  assert.equal(held.clip.fileName,clip.fileName)
  const reopen=mediaFixture(f.storage,visit)
  for(let i=0;i<47;i++) await reopen.media.crmRunUploadQueue()
  assert.equal(reopen.commands.length,0)
  await reopen.media.crmRunUploadQueue(true)
  assert.equal(reopen.uploads.length,0)
  assert.match(reopen.media.crmUploadState.message,/暂停自动重传.*音频校验/)
  await reopen.media.crmRunUploadQueue(true,true)
  assert.equal(reopen.uploads.length,1)
  assert.deepEqual(plain(reopen.uploads[0].formData),plain(f.uploads[1].formData))
  assert.equal(reopen.media.crmMedia('capture').recordings[0].recordingIssue,'')
  assert.equal(reopen.media.crmUploadState.pending,0)
})
test('manual resync reconciles a cancelled visit before touching held local audio',async()=>{
  const f=mediaFixture(new Map(),{status:'CANCELLED'})
  f.storage.set('rigour.crm.media.v1.tenant%3Aone.capture',JSON.stringify({photos:[],recordings:[{clip:f.clip,uploaded:false,rejected:true}]}))
  f.storage.set('rigour.crm.upload.v1.tenant%3Aone',JSON.stringify(['capture']))
  f.offline.removeLocalVisit=()=>{}
  await f.media.crmRunUploadQueue(true,true)
  assert.equal(f.uploads.length,0)
  assert.equal(f.media.crmUploadState.pending,0)
  assert.equal(f.media.crmMedia('capture').recordings[0].clip.fileName,f.clip.fileName)
})
test('a temporary network or upstream failure after manual retry can sync in the background again',async()=>{
  for(const code of [0,429,503]) {
    const f=mediaFixture(new Map(),{status:'CHECKED_OUT'})
    f.storage.set('rigour.crm.media.v1.tenant%3Aone.capture',JSON.stringify({photos:[],recordings:[{clip:f.clip,uploaded:false,rejected:true}]}))
    f.storage.set('rigour.crm.upload.v1.tenant%3Aone',JSON.stringify(['capture']))
    f.responses.set(f.clip.fileName,r=>code?r.success({statusCode:code,data:'{}'}):r.fail({errMsg:'timeout'}))
    await f.media.crmRunUploadQueue(true,true)
    assert.equal(f.media.crmMedia('capture').recordings[0].rejected,false)
    f.responses.clear()
    await f.media.crmRunUploadQueue()
    assert.equal(f.uploads.length,2)
    assert.equal(f.media.crmMedia('capture').recordings[0].uploaded,true)
    assert.equal(f.media.crmUploadState.pending,0)
  }
})
test('a rejected offline segment cannot stall a healthy photo, visit completion, or a second clip that initially times out',async()=>{
  const f=pendingMedia()
  const key='rigour.crm.media.v1.tenant%3Aone.offline-one'
  const other={...f.clip,id:'second',fileName:'second.aac'}
  f.storage.set(key,JSON.stringify({photos:[{id:'item',fileName:'good.jpg',prepared:true,capturedAt:'',uploaded:false}],recordings:[{clip:f.clip,uploaded:false},{clip:other,uploaded:false}]}))
  f.responses.set(f.clip.fileName,{statusCode:400,data:JSON.stringify({code:'SALES_RECORDING_INVALID',message:'录音时间无效'})})
  f.failingUploadFiles.add(other.fileName)
  await f.media.crmRunUploadQueue()
  assert.equal(f.uploads.length,3)
  assert.equal(f.media.crmMedia(f.draft.capture).photos[0].uploaded,true)
  // 必需照片上传完成后拜访结果即可解耦提交，解除下班签退阻塞；坏录音与待补传录音保留在队列中。
  assert.equal(f.offline.localVisits().length,0)
  assert.equal(f.media.crmUploadState.pending,1)
  f.failingUploadFiles.clear()
  await f.media.crmRunUploadQueue()
  assert.equal(f.uploads.length,4)
  assert.equal(f.uploads[3].formData.clientClipId,other.id)
  assert.equal(f.media.crmMedia(f.draft.capture).recordings[1].uploaded,true)
  assert.match(f.media.crmUploadState.message,/暂停自动重传/)
  await f.media.crmRunUploadQueue()
  assert.equal(f.uploads.length,4)
  f.responses.clear()
  f.media.retryLocalUpload(f.draft.capture)
  await new Promise(setImmediate)
  assert.equal(f.uploads.length,5)
  assert.equal(f.uploads[4].formData.clientClipId,f.clip.id)
  assert.equal(f.media.crmUploadState.pending,0)
})

test('visit resamples a precise outlier, prefers reliable GPS, and rejects unresolved conflicts', async () => {
  const stamp = Date.now() - 2000
  const store = {longitude:120, latitude:30, coordinateSystem:'GCJ02'}
  const network = {accuracy:15, latitude:30.00345, requestedAt:stamp, observedAt:stamp, gps:false}
  const gps = {accuracy:32, latitude:30.00031, requestedAt:stamp, observedAt:stamp+740, gps:true}
  const locate = (first,second) => {
    const f = fixture(new Map(), Date, [first,second])
    f.respond((_url,_method,body)=>({data:{longitude:body.longitude,latitude:body.latitude,coordinateSystem:'GCJ02'}}))
    return f.crm.crmLocationEvidence(100,12000,null,store,200)
  }
  assert.equal((await locate(network,gps)).location.latitude,gps.latitude)
  assert.equal((await locate({...network,gps:true},{...gps,gps:false,accuracy:8})).location.latitude,network.latitude)
  await assert.rejects(locate(network,{...gps,gps:false}),/定位不稳定/)
  await assert.rejects(locate({...network,conflict:true},new Error('超时')),/定位不稳定/)
})


function pendingMedia() {
  const f = mediaFixture()
  const draft = {capture:'offline-one',server:'remote',ended:123,message:''}
  const mediaKey = 'rigour.crm.media.v1.tenant%3Aone.offline-one'
  const queueKey = 'rigour.crm.upload.v1.tenant%3Aone'
  f.storage.set(mediaKey, JSON.stringify({photos:[],recordings:[{clip:f.clip,uploaded:false}]}))
  f.storage.set(queueKey, JSON.stringify([draft.capture]))
  let saved = draft
  Object.assign(f.offline, {
    localVisits:()=>saved ? [saved] : [], localVisit:id=>saved?.capture===id ? saved : null,
    saveLocalVisit:(owner,v)=>{assert.equal(owner,'tenant:one');saved=v},
    removeLocalVisit:(owner,id)=>{assert.equal(owner,'tenant:one');assert.equal(id,draft.capture);saved=null},
    syncLocalVisit:async(id,upload)=>{await upload(id);saved=null},remoteCapture:()=>draft.server
  })
  return {...f,draft,queueKey}
}

test('a rejected offline recording still lets the visit complete and keeps local audio for explicit retry',async()=>{
  const f=pendingMedia()
  f.responses.set(f.clip.fileName,{statusCode:400,data:JSON.stringify({code:'SALES_RECORDING_INVALID',message:'录音文件不是完整有效的AAC音频'})})
  await f.media.crmRunUploadQueue()
  // 拜访结果已解耦提交（草稿清零可正常下班签退），同时录音原文件与拒收提示保留在同步队列中。
  assert.equal(f.offline.localVisits().length,0)
  assert.equal(f.media.crmUploadState.pending,1)
  assert.match(f.media.crmUploadState.message,/录音/)
  assert.equal(f.media.crmMedia(f.draft.capture).recordings[0].rejected,true)
  assert.equal(f.media.crmMedia(f.draft.capture).recordings[0].uploaded,false)
  await f.media.crmRunUploadQueue()
  assert.equal(f.uploads.length,1)
  f.responses.clear()
  f.media.retryLocalUpload(f.draft.capture)
  await new Promise(setImmediate)
  assert.equal(f.uploads.length,2)
  assert.equal(f.media.crmUploadState.pending,0)
})

test('offline visit persists local-to-server link across restart, isolates accounts, and allows post-submit audio retry or permanent failure without blocking checkout',async()=>{
  const storage=new Map(), requests=[], session={authenticated:true,tenantId:'T',userId:'A'}
  const server=async(url,method)=>{
    if (url.endsWith('store-visits')) return {captureId:'srv-99',visitId:'v-99'}
    if (url.endsWith('/complete')) return {resultSubmittedAt:'2026-12-30T10:00:00Z'}
    return {status:'CHECKED_OUT',resultSubmittedAt:'2026-12-30T10:00:00Z'}
  }
  const off=offlineFixture(storage,session,requests,server)
  off.cacheVisitKit({id:'12',revision:5,ownershipId:'77',pool:'PRIVATE',name:'球房',businessStatus:'OPEN'},object({}),[],{automaticRecording:true})
  await off.startLocalVisit('12')
  const v=off.localVisits()[0]
  v.ended=v.started+120000
  v.result=JSON.stringify({result:{fieldwork:{storeRevision:5}},offlineEndedAt:new Date(v.ended).toISOString()})
  off.saveLocalVisit('T:A',v)
  // 模拟照片已成功上传且服务端完成拜访后移除了 localVisit
  await off.syncLocalVisit(v.capture,async()=>{})
  assert.equal(off.localVisits().length,0)
  // 重启后新实例依然能通过持久化 links 解析出原服务端编号 srv-99，且不会重复提交 /complete
  const restarted=offlineFixture(storage,{authenticated:true,tenantId:'T',userId:'A'},requests,server)
  assert.equal(restarted.remoteCapture(v.capture),'srv-99')
  assert.equal(requests.filter(r=>r.url.endsWith('/complete')).length,1)
  // 切换到其他账号后严格隔离，无法解析原账号的持久化映射
  const otherAccount=offlineFixture(storage,{authenticated:true,tenantId:'T',userId:'B'},requests,server)
  assert.throws(()=>otherAccount.remoteCapture(v.capture),/离线材料/)
})

function legacyOfflineDraft(storage, requests, submit, visit = { status: 'CHECKED_OUT' }) {
  const f = mediaFixture(storage, visit)
  const session = { authenticated: true, tenantId: 'tenant', userId: 'one' }
  const off = offlineFixture(storage, session, requests, submit)
  Object.assign(f.offline, off)
  const draft = {capture:'offline-legacy', server:'remote', visit:'35', ended:1000, message:'旧版录音上传被拒',
    kit:{form:{storeRevision:4}}, result:JSON.stringify({result:{fieldwork:{storeRevision:4}}})}
  storage.set('rigour.crm.offline.v1.tenant%3Aone.visits', JSON.stringify([draft]))
  storage.set('rigour.crm.media.v1.tenant%3Aone.' + draft.capture, JSON.stringify({
    photos: [{fileName:'front.jpg',id:'front',uploaded:true}],
    recordings: [{clip:f.clip,uploaded:false,rejected:true,recordingIssue:'音频校验失败',captureSource:'APP_RECORDER'}]
  }))
  storage.set('rigour.crm.upload.v1.tenant%3Aone',JSON.stringify([draft.capture]))
  return { f, off, session, draft }
}

test('旧版录音拒收单从正常提交或回查成功恢复，重启和队列超过200笔后只向原单补传一次', async()=>{
 for (const submitted of [false,true]) {
  const storage=new Map(), requests=[]
  const result={resultSubmittedAt:'2026-12-30T04:00:00Z'}
  const {f,off,session,draft}=legacyOfflineDraft(storage,requests,async()=>result, submitted?result:undefined)
  await f.media.crmRunUploadQueue()
  assert.equal(off.localVisits().length,0)
  assert.equal(requests.filter(r=>r.url.endsWith('/complete')).length,submitted?0:1)
  assert.equal(f.uploads.length,0)
  for(let i=0;i<205;i++){
    const other={...draft,capture:'offline-new-'+i,server:'other-'+i}
    off.saveLocalVisit('tenant:one',other)
    off.removeLocalVisit('tenant:one',other.capture)
  }
  const restarted=mediaFixture(storage,result)
  const persisted=offlineFixture(storage,session,requests,async()=>assert.fail('不应重发完成请求'))
  Object.assign(restarted.offline,persisted)
  assert.equal(persisted.remoteCapture(draft.capture),'remote')
  const other=offlineFixture(storage,{...session,tenantId:'another'},requests,null)
  assert.throws(()=>other.remoteCapture(draft.capture),/离线材料/)
  await Promise.all([restarted.media.crmRunUploadQueue(true,true),restarted.media.crmRunUploadQueue(true,true)])
  assert.equal(restarted.uploads.length,1)
  assert.match(restarted.uploads[0].url,/visits\/remote\/recordings\/clips$/)
  assert.equal(restarted.media.crmUploadState.pending,0)
 }
})

test('离线录音已拒收时优先显示归属或权限冲突，回前台只查回执不再自动提交', async()=>{
 for (const reason of ['门店归属已变化，请重新核对','暂无此功能或数据的权限，请联系管理员。','请检查必填项和电话格式。']) {
  const storage=new Map(), requests=[]
  const {f,off,draft}=legacyOfflineDraft(storage,requests,async()=>{throw Error(reason)})
  await f.media.crmRunUploadQueue()
  const failed=off.localVisit(draft.capture)
  assert.equal(failed.resultBlocked,true)
  assert.equal(failed.lastError,reason)
  assert.equal(f.media.crmUploadState.message,reason)
  await f.media.crmRunUploadQueue()
  await f.media.crmRunUploadQueue(true)
  assert.equal(requests.filter(r=>r.url.endsWith('/complete')).length,1)
  assert.equal(f.media.crmMedia(draft.capture).recordings[0].rejected,true)
  assert.equal(f.uploads.length,0)
 }
})

test('关联写入静默失败不得丢弃旧版草稿，修复存储后只回查已完成状态', async()=>{
 const storage=new Map(), requests=[]
 const put=storage.set.bind(storage)
 const {f,off,draft}=legacyOfflineDraft(storage,requests,async()=>({resultSubmittedAt:'saved'}))
 storage.set=(key,value)=>key.endsWith('.links')?storage:put(key,value)
 await f.media.crmRunUploadQueue()
 assert.equal(off.localVisit(draft.capture).server,'remote')
 assert.match(off.localVisit(draft.capture).lastError,/关联未保存/)
 storage.set=put
 f.crm.crmCall=async()=>object({data:{status:'CHECKED_OUT',resultSubmittedAt:'saved'}})
 await f.media.crmRunUploadQueue(true)
 assert.equal(off.localVisits().length,0)
 assert.equal(off.remoteCapture(draft.capture),'remote')
 assert.equal(requests.filter(r=>r.url.endsWith('/complete')).length,1)
})

test('claim retry after timeout reconciles private ownership when public detail returns 403',async()=>{
  const f=fixture(new Map())
  f.session.permissions.push('crm:pool:private-read')
  const calls=[]
  f.respond((url)=>{
    calls.push(url)
    if (url.includes('view=PUBLIC')) throw new Error('FORBIDDEN')
    if (url.includes('/crm/stores/context?view=MINE')) return {data:{employeeId:'emp-1'}}
    if (url.includes('view=MINE')) return {data:{id:'100',name:'测试球馆',poolType:'PRIVATE',ownerEmployeeId:'emp-1',revision:2}}
    return {data:{}}
  })
  await f.crm.crmClaimStore('100',1,()=>true)
  assert.deepEqual(calls,['/crm/stores/100?view=PUBLIC','/crm/stores/100?view=MINE','/crm/stores/context?view=MINE'])
})

test('pending cancellation needs a confirmed server receipt, keeps files and uses the mapped capture',async()=>{
  const f=pendingMedia()
  await assert.rejects(f.media.cancelPendingVisit(f.draft.capture),/未确认/)
  assert.equal(f.offline.localVisits().length,1)
  f.crm.crmCall=async(url,method)=>{assert.equal(url,'/sales/me/visits/remote/cancel');assert.equal(method,'POST');return object({data:{status:'CANCELLED'}})}
  await f.media.cancelPendingVisit(f.draft.capture)
  assert.equal(f.uploads.length,0)
  assert.equal(f.offline.localVisits().length,0)
  assert.equal(f.media.crmMedia(f.draft.capture).recordings[0].uploaded,false)
  assert.deepEqual(JSON.parse(f.storage.get(f.queueKey)),[])
  f.media.crmQueueUpload(f.draft.capture)
  assert.deepEqual(JSON.parse(f.storage.get(f.queueKey)),[])
})

test('remote cancellation retires even a blocked draft without resubmitting, isolated across accounts',async()=>{
  const f=pendingMedia()
  f.draft.message='录音未通过核验'
  f.crm.crmCall=async()=>object({data:{status:'CANCELLED'}})
  await f.media.crmRunUploadQueue(true)
  assert.equal(f.offline.localVisits().length,0)
  assert.equal(f.uploads.length,0)
  const switched=pendingMedia()
  switched.crm.crmCall=async()=>{switched.session.userId='two';return object({data:{status:'CANCELLED'}})}
  await switched.media.cancelPendingVisit(switched.draft.capture)
  assert.equal(switched.offline.localVisits().length,1)
})

test('an already submitted visit is never submitted again on retry',async()=>{
  const f=pendingMedia()
  f.crm.crmCall=async()=>object({data:{status:'CHECKED_OUT',resultSubmittedAt:'2026-12-16T10:11:00Z'}})
  f.offline.syncLocalVisit=async()=>assert.fail('duplicate completion')
  await f.media.crmRunUploadQueue()
  assert.equal(f.offline.localVisits().length,0)
  assert.equal(f.uploads.length,1)
})

test('supplemental photos keep original shutter time and location on retry and fail closed without a fix', async()=>{
 const f=mediaFixture()
 const pending=f.media.crmTakePhoto('capture',true,100)
 f.camera().success({tempFilePaths:['photo.jpg']})
 await pending
 const photo=f.media.crmMedia('capture').photos[0]
 assert.deepEqual([photo.longitude,photo.latitude,photo.accuracyMeters],[120,30,10])
 assert.ok(Date.parse(photo.capturedAt)>0)
 await f.media.crmUploadPhotos('capture')
 const body=f.uploads[0].formData
 assert.deepEqual([body.longitude,body.latitude,body.accuracyMeters,body.capturedAt],['120','30','10',photo.capturedAt])
 assert.equal(f.locationCalls(),1)
 f.failedLocation()
 const failed=f.media.crmTakePhoto('capture',true,100)
 f.camera().success({tempFilePaths:['second.jpg']})
 await assert.rejects(failed,/坐标转换失败/)
 assert.equal(f.media.crmMedia('capture').photos.length,1)
})
test('uploaded visits wait for automatic verification without exposing obsolete offline tickets',()=>{
 const source=fs.readFileSync('app/services/visit-verification.uts','utf8')
 const ctx={exports:{},require:()=>({crmVisitReason:v=>v,crmTime:v=>v})}
 vm.runInNewContext(ts.transpileModule(source+'\nexports.normalize=normalize',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
 const result=(state,reason,appeals=[])=>ctx.exports.normalize(object({state,reason,revision:1,canAppeal:false,appeals}))
 const old={originalReason:'OFFLINE_LOCATION_REVIEW',reason:'离线拜访，请核对现场照片、录音和到离店时间，另有 VOICE_ANALYSIS_PENDING',status:'PENDING'}
 for (const state of ['PROCESSING','APPEALED']) {
   const view=result(state,'OFFLINE_LOCATION_REVIEW',[old])
   assert.equal(view.label,'离线拜访已提交，等待审核')
   assert.equal(view.state,'PROCESSING')
   assert.equal(view.appeals.length,0)
   assert.equal(view.reason,'')
 }
 const pending=result('PROCESSING','OFFLINE_LOCATION_REVIEW',[old,{reason:'请核实我的现场材料',status:'PENDING'}])
 assert.equal(pending.label,'申诉处理中')
 assert.equal(pending.appeals[0].reason,'请核实我的现场材料')
 assert.equal(result('PASSED','AUTO_EVIDENCE_COMPLETE',[{...old,status:'SUPERSEDED'}]).appeals.length,0)
 assert.equal(result('CANCELLED','CANCELLED').label,'拜访已取消')
 assert.equal(result('UNKNOWN','').label,'核验状态待刷新')
 assert.equal(result('PROCESSING','VOICE_ANALYSIS_PENDING').label,'材料已上传，等待系统审核')
 for (const code of ['RECORDING_PENDING','STOREFRONT_PHOTO_MISSING,VOICE_ANALYSIS_PENDING','RESULT_MISSING',''])
   assert.doesNotMatch(result('PROCESSING',code).label,/已上传/)
 const user=result('APPEALED','NO_SPEECH_LIMIT_EXCEEDED',[{...old,status:'RESOLVED',decision:'INVALID'},{reason:'请核对录音',status:'PENDING'}])
 assert.equal(user.label,'申诉处理中')
 assert.equal(user.appeals[1].reason,'请核对录音')
 assert.doesNotMatch(JSON.stringify(user.appeals),/VOICE_ANALYSIS_PENDING/)
})

test('manual synchronization stops an orphaned cancelled queue entry without altering the file', async()=>{
 const f=mediaFixture()
 const key='rigour.crm.media.v1.tenant%3Aone.capture'
 const queue='rigour.crm.upload.v1.tenant%3Aone'
 f.storage.set(key,JSON.stringify({photos:[],recordings:[{clip:f.clip,uploaded:false}]}))
 f.storage.set(queue,JSON.stringify(['capture']))
 f.crm.crmCall=async url=>{assert.equal(url,'/sales/me/visits/capture');return object({data:{status:'CANCELLED'}})}
 f.offline.removeLocalVisit=()=>{}
 await f.media.crmRunUploadQueue(true)
 assert.deepEqual(JSON.parse(f.storage.get(queue)),[])
 assert.equal(f.uploads.length,0)
 assert.equal(JSON.parse(f.storage.get(key)).recordings[0].uploaded,false)
})
test('a completion conflict is suspended until explicit retry or a terminal server receipt',async()=>{
 const f=pendingMedia()
 let attempts=0
 f.offline.syncLocalVisit=async()=>{attempts++;throw Error('记录状态已变化，请刷新后重试。')}
 await f.media.crmRunUploadQueue()
 await f.media.crmRunUploadQueue()
 assert.equal(attempts,1)
 assert.match(f.draft.message,/状态已变化/)
 f.crm.crmCall=async()=>object({data:{status:'CANCELLED'}})
 await f.media.crmRunUploadQueue(true)
 assert.equal(f.offline.localVisits().length,0)
 assert.equal(attempts,1)
})

test('only confirmed new offline visits request automatic recording, reopening a draft does not',async()=>{
 const storage=new Map(), routes=[], session={authenticated:true,tenantId:'T',userId:'A'}
 const make=confirm=>offlineFixture(storage,session,[],null,confirm,routes)
 const f=make(false)
 f.cacheVisitKit({id:'12',revision:5,ownershipId:'77',pool:'PRIVATE',name:'球房',businessStatus:'OPEN'},object({}),[],{automaticRecording:true})
 await f.startLocalVisit('12')
 assert.equal(f.localVisits().length,0)
 await make(true).startLocalVisit('12')
 await make(true).startLocalVisit('12')
 assert.equal(f.localVisits().length,1)
 assert.match(routes[0],/startedHere=1/)
 assert.doesNotMatch(routes[1],/startedHere=1/)
})
test('a local cancellation never retires a mapped, ended, or different owner visit and keeps captured media',()=>{
 const f=pendingMedia()
 Object.assign(f.draft,{visit:'',result:'',ended:0})
 const cancel=()=>f.media.cancelLocalCapture('tenant:one',f.draft.capture)
 assert.throws(cancel,/状态/)
 f.draft.server='';f.draft.ended=100
 assert.throws(cancel,/状态/)
 f.draft.ended=0
 assert.throws(()=>f.media.cancelLocalCapture('other',f.draft.capture),/账号/)
 assert.equal(f.offline.localVisits().length,1)
 cancel()
 assert.equal(f.offline.localVisits().length,0)
 assert.equal(f.media.crmMedia(f.draft.capture).recordings.length,1)
 f.media.crmQueueUpload(f.draft.capture)
 assert.deepEqual(JSON.parse(f.storage.get(f.queueKey)),[])
 assert.equal(f.uploads.length,0)
})
