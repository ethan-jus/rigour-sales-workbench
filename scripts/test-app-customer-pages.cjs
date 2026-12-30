const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript')
const test = require('node:test'), assert = require('node:assert/strict')
const { reactive, ref, computed, watch, nextTick } = require('vue')

function fixture(page, nearby = false, deferAreas = false) {
  const session = reactive({ authenticated: true, revision: 1, permissions: ['crm:pool:private-read', 'crm:pool:public-read', 'crm:pool:claim'] })
  const requests = [], hooks = {}, snapshots = new Map(), modals = [], locations = [], nearbyRequests = [], timers = [], areaRequests = [], nearbySnapshots = new Map()
  const request = (...args) => new Promise((resolve, reject) => requests.push({ args, resolve, reject }))
  const owner = () => session.authenticated ? session.revision + ':' + session.permissions.join(',') : ''
  const modules = {
    '../../services/api.uts': { apiErrorMessage: () => '暂无此功能或数据的权限，请联系管理员。' },
    '../../services/voice-profile.uts': {takeEnrolledAction:()=>false},
    '../../services/field-track-queue.uts': {trackSync: {online: true}},
    '../../services/wecom.uts': { wecomStates: async () => [], wecomSummary: async () => ({active: '—'}), wecomStoreCount: async () => '—' },
    '../../services/config.uts': {appEnvironment:{environment:'test'}},
    '../../services/session.uts': { session, hasPermission: p => session.authenticated && session.permissions.includes(p), requireSession: () => session.authenticated },
    '../../services/crm.uts': { crmOwner: owner, crmToday: () => '2026-11-12', crmMessage: e => e.message,
      crmList: request, crmListSnapshot: (kind, term, filters) => snapshots.get(kind + (filters ?? '')) ?? null,
      crmPublicAreas: () => deferAreas ? new Promise(resolve => areaRequests.push(resolve)) : Promise.resolve([]), crmAreaChildren: () => [], crmMutation: request, crmClaimStore: request },
    '../../services/customer-workbench.uts': { customerPublicCount: () => request('public-count'), customerPublicCountSnapshot: () => snapshots.get('public-count') ?? null, customerSummary: request, customerSummarySnapshot: from => snapshots.get(from) ?? null,
      customerCount: (data, field) => data?.[field]?.toString() ?? '—', customerRatio: () => '—', customerPeriodQuery: () => '',
      customerList: request, customerListSnapshot: () => null, customerStoreRow: row => row, customerOpen: () => {} },
    '../../services/customer-nearby.uts': {
      customerNearbySnapshot: kind => nearbySnapshots.get(kind) ?? null,
      customerNearbyOriginSnapshot: () => nearbySnapshots.get('origin') ?? null,
      customerNearbyLocation: () => nearby ? new Promise((resolve, reject) => locations.push({resolve,reject})) : Promise.reject(new Error('定位未授权')),
      customerNearbyList: (...args) => new Promise((resolve, reject) => nearbyRequests.push({args,resolve,reject})),
      nearbyDistance: (a,b,c,d) => Math.hypot(a-c,b-d)*111000,
      nearbyUpdateDistances: (rows,point) => rows.forEach(row=>row.distanceText='distance@'+point.gpsLongitude)
    },
    '../../services/workbench.uts': { workbenchPeriod: period => ({ from: period == 'today' ? '2026-11-12' : '2026-11-01', to: '2026-11-12' }) }
  }
  const state = page == 'customers' ? 'data, publicCount, loading, period, error' : 'rows, total, cursor, loading, kind, showCustomerTabs, province, city, county, error, nearAnchor, nearCurrent, nearChanged, locationError, nearDisplayed'
  const actions = page == 'customers' ? 'reload, selectPeriod' : 'load, switchView, more, claim, refreshLocation'
  const source = fs.readFileSync(path.join(__dirname, '../app/pages/' + page + '/' + page + '.uvue'), 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
  const context = { exports: {}, require: name => modules[name], ref, computed, watch, setTimeout, clearTimeout, setInterval: callback => {timers.push(callback);return timers.length}, clearInterval: () => {},
    onBackPress(){}, onLoad: callback => hooks.load = callback, onShow: callback => hooks.show = callback, onHide: callback => hooks.hide = callback, onUnload: callback => hooks.unload = callback,
    uni: { showModal: value => modals.push(value), navigateTo: () => {}, showToast: () => {} } }
  vm.runInNewContext(ts.transpileModule(source + '\nexports.view = {' + state + '}; exports.actions = {' + actions + '};', { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context)
  return { ...context.exports, session, requests, hooks, snapshots, modals, locations, nearbyRequests, timers, areaRequests, nearbySnapshots }
}
const flush = () => new Promise(setImmediate)

test('overview renders a matching snapshot immediately, deduplicates refresh and replaces it with fresh counts', async () => {
  const f = fixture('customers'); f.snapshots.set('2026-11-12', { mine: 1, publicPool: 2 })
  f.hooks.show(); assert.equal(f.view.data.value.mine, 1); assert.equal(f.view.loading.value, true)
  f.actions.reload(); f.actions.selectPeriod('today'); assert.equal(f.requests.length, 1)
  f.requests[0].resolve({ mine: 3, publicPool: 4 }); await flush()
  assert.equal(f.view.data.value.mine, 3); assert.equal(f.view.publicCount.value, '4'); assert.equal(f.view.loading.value, false)
})
test('period changes and leaving overview ignore stale responses; read errors clear cached counts', async () => {
  const f = fixture('customers'); f.hooks.show(); f.actions.selectPeriod('month')
  f.requests[1].resolve({ mine: 2 }); await flush(); f.requests[0].resolve({ mine: 99 }); await flush()
  assert.equal(f.view.data.value.mine, 2)
  f.snapshots.set('2026-11-01', { mine: 5 }); f.actions.reload(); assert.equal(f.view.data.value.mine, 5)
  f.requests[2].reject(new Error('无权限')); await flush()
  assert.equal(f.view.data.value, null); assert.equal(f.view.publicCount.value, '—'); assert.equal(f.view.error.value, '无权限')
  f.actions.reload(); f.hooks.hide(); f.requests[3].resolve({ mine: 99 }); await flush()
  assert.equal(f.view.data.value.mine, 5); assert.equal(f.view.loading.value, false)
})
test('revoking access while overview is hidden clears the previously rendered customer counts', async () => {
  const f = fixture('customers'); f.hooks.show(); f.requests[0].resolve({ mine: 3 }); await flush(); f.hooks.hide()
  f.session.permissions = []; await nextTick()
  assert.equal(f.view.data.value, null); assert.equal(f.view.publicCount.value, '—')
})
test('customer tabs stay available from visit selection and direct entry while order drilldowns keep their header', async () => {
  const page = fs.readFileSync(path.join(__dirname, '../app/pages/customer-list/customer-list.uvue'), 'utf8')
  const routes = JSON.parse(fs.readFileSync(path.join(__dirname, '../app/pages.json'), 'utf8')).pages
  assert.equal(routes.find(route => route.path === 'pages/customer-list/customer-list').style.navigationStyle, 'custom')
  assert.match(page, /<view v-if="showCustomerTabs" class="customer-tabs">/)
  const f = fixture('customer-list', true)
  f.session.permissions.push('order:read')
  const assertTabs = expected => assert.equal(f.view.showCustomerTabs.value, expected, f.view.kind.value)
  f.hooks.load({ kind: 'MINE' }); f.hooks.show()
  assertTabs(true)
  await f.actions.switchView('COOPERATED')
  assertTabs(true)
  assert.equal(f.requests.at(-1).args[0], 'COOPERATED')
  f.requests.at(-1).resolve({ items: [], total: 0, cursor: '' }); await flush()
  f.locations[0].resolve(center()); await flush()
  assertTabs(true)
  assert.equal(f.nearbyRequests.length, 0)
  f.hooks.hide(); f.hooks.show()
  f.requests.at(-1).reject(new Error('订单查询失败')); await flush()
  assert.equal(f.view.error.value, '订单查询失败'); assertTabs(true)
  for (const kind of ['PUBLIC', 'MINE']) {
    await f.actions.switchView(kind)
    assert.equal(f.view.kind.value, kind); assertTabs(true)
  }
  for (const kind of ['COOPERATED', 'PURCHASING', 'NEW', 'RETURNING', 'DUE_SOON', 'DORMANT', 'CONTACT_PENDING']) {
    f.hooks.load({ kind }); assertTabs(kind === 'COOPERATED')
  }
})
test('pool switching hydrates the exact filtered snapshot and stale responses cannot replace the current pool', async () => {
  const f = fixture('customer-list'); f.hooks.load({ kind: 'MINE' }); f.hooks.show(); await flush()
  f.view.province.value = '510000'; f.view.city.value = '510100'; f.view.county.value = '510107'
  f.snapshots.set('PUBLIC&phase=&protection=&activity=&businessStatus=&province=510000&city=510100&county=510107', { items: [{ id: 'public', blocked: '' }], total: 8, cursor: '' })
  await f.actions.switchView('PUBLIC'); await flush(); assert.equal(f.view.rows.value[0].id, 'public'); assert.equal(f.view.total.value, 8)
  assert.match(f.requests[1].args[3], /county=510107/)
  await f.actions.claim(f.view.rows.value[0]); assert.equal(f.modals.length, 0)
  f.requests[0].resolve({ items: [{ id: 'old' }], total: 1, cursor: '' }); await flush()
  assert.equal(f.view.rows.value[0].id, 'public')
  f.requests[1].resolve({ items: [{ id: 'fresh' }], total: 9, cursor: 'next' }); await flush()
  assert.equal(f.view.rows.value[0].id, 'fresh'); assert.equal(f.view.loading.value, false)
  f.actions.more(); f.actions.more(); assert.equal(f.requests.length, 3); assert.equal(f.requests[2].args[2], 'next')
  f.requests[2].resolve({ items: [{ id: 'page2' }], total: 9, cursor: '' }); await flush()
  assert.deepEqual(Array.from(f.view.rows.value, r => r.id), ['fresh', 'page2'])
})
test('customer-list hides stale rows on a refresh failure and ignores responses after navigation away', async () => {
  const f = fixture('customer-list'); f.hooks.load({ kind: 'MINE' }); f.hooks.show(); await flush()
  f.requests[0].resolve({ items: [{ id: 'one' }], total: 1, cursor: '' }); await flush()
  f.actions.load(false); f.requests[1].reject(new Error('权限已更新')); await flush()
  assert.equal(f.view.rows.value.length, 0); assert.equal(f.view.total.value, null); assert.equal(f.view.error.value, '权限已更新')
  f.actions.load(false); f.hooks.hide(); f.requests[2].resolve({ items: [{ id: 'late' }], total: 1, cursor: '' }); await flush()
  assert.equal(f.view.rows.value.length, 0); assert.equal(f.view.loading.value, false)
})


test('public-only overview uses a date-independent count and no list, private or order request', async () => {
  const f=fixture('customers'); f.session.permissions=['crm:pool:public-read']; await nextTick()
  f.snapshots.set('public-count',{total:2010}); f.hooks.show()
  assert.equal(f.view.publicCount.value,'2010'); assert.deepEqual(f.requests[0].args,['public-count'])
  f.actions.selectPeriod('month'); assert.equal(f.requests.length,1)
  f.requests[0].resolve({total:2011}); await flush()
  f.actions.selectPeriod('today'); assert.equal(f.requests.length,1); assert.equal(f.view.publicCount.value,'2011')
  f.hooks.hide(); f.hooks.show(); assert.equal(f.requests.length,2)
  f.requests[1].reject(new Error('权限已收回')); await flush(); assert.equal(f.view.publicCount.value,'—')
})

const center = (lng=120) => ({gpsLongitude:lng,gpsLatitude:30,gcjLongitude:lng+.005,gcjLatitude:30.002})
test('an open private list rechecks an elapsed protection deadline even when the phone stays still', async () => {
  const f = fixture('customer-list'); f.hooks.load({ kind: 'MINE' }); f.hooks.show()
  f.requests[0].resolve({ items: [{ id: 'expired', poolReviewAt: Date.now() - 1 }], total: 1, cursor: '' })
  await flush(); f.timers[0](); await flush()
  assert.equal(f.requests.length, 2)
  f.requests[1].resolve({ items: [], total: 0, cursor: '' }); await flush()
  assert.equal(f.view.rows.value.length, 0); assert.equal(f.view.total.value, 0)
})
test('an overdue private snapshot stays out of My Customers while CRM decides whether to retain it', async () => {
  const f = fixture('customer-list', true)
  const stale = { id:'due', poolReviewAt:Date.now() - 1 }, protectedRow = { id:'held', poolReviewAt:0 }
  f.nearbySnapshots.set('origin', center())
  f.nearbySnapshots.set('MINE', {items:[stale,protectedRow],total:2,cursor:'old',origin:center()})
  f.hooks.load({kind:'MINE'});f.hooks.show()
  assert.deepEqual(Array.from(f.view.rows.value,r=>r.id),[])
  assert.equal(f.view.total.value,null);assert.equal(f.view.cursor.value,'')
  f.nearbyRequests[0].resolve({items:[{...stale,poolReviewAt:0},protectedRow],total:2,cursor:'',origin:center()});await flush()
  assert.deepEqual(Array.from(f.view.rows.value,r=>r.id),['due','held'])
})
test('a rejected public claim refreshes the visible row without leaving the list', async () => {
  const f = fixture('customer-list'); f.hooks.load({ kind: 'PUBLIC' }); f.hooks.show()
  const row = { id: '100', name: '门店', revision: 7, blocked: '', source: 'PUBLIC' }
  f.requests[0].resolve({ items: [row], total: 1, cursor: '' }); await flush()
  const click = f.actions.claim(f.view.rows.value[0]); f.modals[0].success({ confirm: true }); await flush()
  f.requests[1].reject(new Error('本人认领冷却中')); await flush()
  assert.equal(f.requests.length, 3)
  f.requests[2].resolve({ items: [{ ...row, revision: 8, blocked: '本人认领冷却中' }], total: 1, cursor: '' })
  await click
  assert.equal(f.view.rows.value[0].blocked, '本人认领冷却中')
  assert.equal(f.modals.at(-1).title, '认领提示')
  await f.actions.claim(f.view.rows.value[0]); assert.equal(f.requests.length, 3)
})
test('nearby updates distance without moving rows; pagination retains its original anchor until refresh', async()=>{
 const f=fixture('customer-list',true);f.hooks.load({kind:'PUBLIC'});f.hooks.show();await flush();assert.equal(f.requests.length,1)
 f.locations[0].resolve(center());await flush();assert.equal(f.nearbyRequests.length,1)
 f.nearbyRequests[0].resolve({items:[{id:'a'},{id:'b'}],total:40,cursor:'next',origin:center()});await flush()
 f.timers[0]();f.locations[1].resolve(center(120.01));await flush()
 assert.deepEqual(Array.from(f.view.rows.value,r=>r.id),['a','b']);assert.equal(f.view.rows.value[0].distanceText,'distance@120.01');assert.equal(f.view.nearChanged.value,true)
 assert.equal(f.nearbyRequests.length,1);f.actions.more();assert.equal(f.nearbyRequests[1].args[6].gpsLongitude,120);assert.equal(f.nearbyRequests[1].args[7],'next')
 f.nearbyRequests[1].resolve({items:[{id:'c'}],total:40,cursor:'after',origin:center()});await flush()
 f.actions.refreshLocation(true);f.locations[2].resolve(center(120.02));await flush();assert.equal(f.nearbyRequests[2].args[6].gpsLongitude,120.02);assert.equal(f.nearbyRequests[2].args[7],'');assert.equal(f.view.nearChanged.value,false)
})
test('nearby errors fall back visibly; location results after hide or account change are discarded',async()=>{
 const f=fixture('customer-list',true);f.hooks.load({kind:'MINE'});f.hooks.show();f.locations[0].reject(new Error('定位未授权'));await flush()
 assert.match(f.view.locationError.value,/默认顺序/);assert.equal(f.requests.length,1);assert.equal(f.nearbyRequests.length,0)
 f.actions.refreshLocation(true);f.hooks.hide();f.locations[1].resolve(center());await flush();assert.equal(f.view.nearAnchor.value,null);assert.equal(f.nearbyRequests.length,0)
 f.hooks.show();f.session.revision=2;await nextTick();f.locations[2].resolve(center());await flush();assert.equal(f.view.nearAnchor.value,null);assert.equal(f.nearbyRequests.length,0)
})

test('switching to public discards the former list while area filters are still loading', async () => {
  const f = fixture('customer-list', true, true); f.hooks.load({kind:'MINE'}); f.hooks.show()
  f.locations[0].resolve(center()); await flush()
  const switching = f.actions.switchView('PUBLIC')
  f.nearbyRequests[0].resolve({items:[{id:'private'}],total:1,cursor:'',origin:center()}); await flush()
  assert.equal(f.view.rows.value.length, 0); assert.equal(f.view.total.value, null)
  f.areaRequests[0]([]); await switching; await flush()
  assert.equal(f.nearbyRequests[1].args[0], 'PUBLIC')
})

test('first visit loads customers before GPS resolves and preserves them during nearby replacement', async () => {
 const f=fixture('customer-list',true);f.hooks.load({kind:'MINE'});f.hooks.show()
 assert.equal(f.requests.length,1);assert.equal(f.locations.length,1)
 f.requests[0].resolve({items:[{id:'visible'}],total:1,cursor:''});await flush()
 assert.equal(f.view.rows.value[0].id,'visible')
 f.locations[0].resolve(center());await flush()
 assert.equal(f.nearbyRequests.length,1);assert.equal(f.view.rows.value[0].id,'visible');assert.equal(f.view.nearDisplayed.value,false)
 f.nearbyRequests[0].resolve({items:[{id:'nearest'}],total:1,cursor:'',origin:center()});await flush()
 assert.equal(f.view.rows.value[0].id,'nearest');assert.equal(f.view.nearDisplayed.value,true)
})
test('public nearby snapshots render before network and manual refresh never blanks existing rows', async () => {
 const f=fixture('customer-list',true)
 f.nearbySnapshots.set('PUBLIC',{items:[{id:'cached'}],total:1,cursor:'',origin:center()})
 f.hooks.load({kind:'PUBLIC'});f.hooks.show()
 assert.equal(f.view.rows.value[0].id,'cached');assert.equal(f.requests.length,0);assert.equal(f.nearbyRequests.length,1)
 f.nearbyRequests[0].resolve({items:[{id:'fresh'}],total:1,cursor:'',origin:center()});await flush()
 f.locations[0].resolve(center());await flush();assert.equal(f.nearbyRequests.length,1)
 f.actions.refreshLocation(true);f.locations[1].resolve(center(120.02));await flush()
 assert.equal(f.view.rows.value[0].id,'fresh');assert.equal(f.nearbyRequests.length,2)
 f.nearbyRequests[1].reject(new Error('无法连接公司服务，请检查网络后重试。'));await flush()
 assert.equal(f.view.rows.value[0].id,'fresh');assert.match(f.view.error.value,/显示上次资料/)
 f.actions.load(false,true);f.nearbyRequests[2].reject(new Error('暂无此功能或数据的权限'));await flush()
 assert.equal(f.view.rows.value.length,0)
})

test('cold public list starts while area metadata and GPS are pending', async () => {
 const f=fixture('customer-list',true,true);f.hooks.load({kind:'PUBLIC'});f.hooks.show()
 assert.equal(f.areaRequests.length,1);assert.equal(f.requests.length,1);assert.equal(f.locations.length,1)
 f.requests[0].resolve({items:[{id:'available'}],total:1,cursor:'next'});await flush()
 assert.equal(f.view.rows.value[0].id,'available');assert.equal(f.view.cursor.value,'next')
 f.areaRequests[0]([{code:'110000',name:'北京市',level:'PROVINCE',parent:''}]);await flush()
 assert.equal(f.requests.length,1);assert.equal(f.view.province.value,'');assert.equal(f.view.cursor.value,'next')
})

function visitEntryFixture(microphoneGranted = true, contactReads = {}, canEditStatus = true) {
  const session = reactive({ authenticated: true, revision: 1 })
  const owner = () => 'tenant:user:' + session.revision
  const hooks = {}, modals = [], navigations = [], diagnostics = [], starts = [], checks = [], locationCalls = [], invalidations = []
  const origin = { gpsLongitude: 120, gpsLatitude: 30, gcjLongitude: 120.005, gcjLatitude: 30.002 }
  const policy = { radiusMeters: 200, captureRules: { maximumLocationAccuracyMeters: 100, automaticRecording: false } }
  let prepared = { owner: owner(), requestedAt: Date.now(), receivedAt: Date.now(), location: { getNumber: () => 15 } }
  let policyLoad = () => Promise.resolve(policy), locate = () => Promise.resolve(origin)
  let day = {id:'day',status:'ACTIVE'}
  const returns = [], captureReads = [], claims = []
  let store = {pool:'PRIVATE',ownershipId:'owned',ownerEmployeeId:'employee',name:'Store',holdReason:'',deadline:'',claimBlocked:'',cooldown:''}
  let records = [], captureRead = async () => ({ getString: () => 'CHECKED_IN' })
  let start = () => Promise.resolve({ storeId: '100', visitId: 'visit', captureId: 'capture' })
  const modules = {
    '../../services/work-diagnostics.uts': {recordWorkDiagnostic:(action,stage,details)=>diagnostics.push({action,stage,...details})},
    '../../services/work-diagnostic-reason.uts': {workDiagnosticReason:message=>message==='请到店后再开始拜访'?'OUTSIDE_RADIUS':'UNKNOWN'},
    '../../services/voice-profile.uts': {takeEnrolledAction:()=>false},
    '../../services/field-track-queue.uts': {trackSync: {online: true}},
    '../../services/wecom.uts': { wecomStates: async () => [], wecomSummary: async () => ({active: '—'}), wecomStoreCount: contactReads.wecom ?? (async () => '—') },
    '../../services/api.uts': { apiErrorMessage: code => ({CRM_STORE_VISIT_OUTSIDE_RADIUS:'请到店后再开始拜访', CRM_STORE_OWNERSHIP_CHANGED:'门店归属已变化，请刷新客户状态。', FORBIDDEN:'暂无此功能或数据的权限，请联系管理员。', SALES_VOICE_PROFILE_REQUIRED:'开始拜访前请先登记本人声音'}[code] ?? code) },
    '../../services/customer-cache.uts': { invalidateCustomerCache: () => invalidations.push(true) },
    '../../services/config.uts': { appEnvironment: { environment: 'test' } },
    '../../services/offline-visit.uts': {localVisits:()=>[],forgetKit:()=>{}},
    '../../services/session.uts': { hasPermission: code => code !== 'crm:store:status-write' || canEditStatus },
    '../../services/visit-return.uts': { signInForStore: (...args) => returns.push(args) },
    '../../services/attendance.uts': { attendance: {day:null}, refreshAttendance: async () => { checks.push('attendance'); return day }, checkInAttendance: async () => checks.push('checkin') },
    '../../services/crm.uts': { crmOwner: owner, crmMessage: e => e.message, crmStartVisit: (...args) => { starts.push(args); return start(...args) },
      workFixTimeoutReporter:()=>()=>{}, crmLocationEvidence: async (...args) => { locationCalls.push(args); await locate(...args); return prepared }, crmObject: x=>x, crmCall: async path=>{if(path.startsWith('/sales/me/visits/')) {captureReads.push(path);return captureRead()};return {getString: k=>k==='employeeId'?'employee':'',getNumber:()=>0,getArray:()=>[],getJSON:()=>null}},
      crmDetail: async(_id, view)=>{if ((view==='MINE' && store.pool==='PUBLIC') || (view==='PUBLIC' && store.pool==='PRIVATE')) throw Error('暂无此功能或数据的权限，请联系管理员。');return store},
      crmClaimAvailableAt:cooldown=>cooldown, crmClaimMessage:(reason,cooldown)=>reason.length > 0 ? reason+'|'+cooldown : '', crmPoolReviewAt:()=>0, crmMutation:async(...args)=>claims.push(args), crmClaimStore:async(...args)=>claims.push(args),
      crmContacts: contactReads.people ?? (async()=>[]),crmVisitRecords:async()=>records,crmTime:x=>x,crmStorePhase:()=>'',crmVisitStatus:x=>x,crmVisitReason:x=>x },
    '../../services/customer-workbench.uts': {}, '../../services/workbench.uts': {},
    '../../services/location.uts': { requireWorkBackgroundLocation:async()=>{} },
    '../../services/field-permissions.uts': { confirmFieldPermissions:async()=>{}, reconcileServerPermissions:async()=>false },
    '../../services/visit-policy.uts': { currentVisitEntryPolicy: () => policyLoad(), validateLocationAccuracy: (a,m) => { if(a > m) throw new Error('定位误差超过范围') }, requestVisitMicrophone: async () => {
      checks.push('microphone')
      if (!microphoneGranted) throw new Error('开始拜访需要麦克风权限')
    } },

  }
  const source = fs.readFileSync(path.join(__dirname, '../app/pages/customer-detail/customer-detail.uvue'), 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
  const exports = '\nexports.checkBusiness=checkBusiness; exports.offlineEntry=offlineEntry; exports.view={busy,loading,visitPhase,visitLabel,showVisitBlock,canCheckBusiness,visitBlockHint,visitBlockLabel,needsAttendance,detail,activeVisit,resumeVisit,visits,error,blocked,claimAvailableAt,claimMessage,publicStore}; exports.contactForm={newContact,closeContact,contactSaved,contactOpen,contactSaving,contactFilter,people}; exports.contactState=()=>({contactsLoaded:contactsLoaded.value,contactsError:contactsError.value,wecomError:wecomError.value,wecomCount:wecomCount.value}); exports.claim=claim; exports.reload=reload; exports.visit=visit; exports.prepare=prepareEntry; exports.ready=()=>{visible=true; own.value=true; id.value="100"; detail.value={ownershipId:"owned",ownerEmployeeId:"employee",longitude:120.005,latitude:30.002,coordinateSystem:"GCJ02",businessStatus:"OPEN"};};'
  const ctx = { exports:{}, require:n=>modules[n], origin, policy, ref, computed, watch, Error, setTimeout, clearTimeout, setInterval:()=>1,clearInterval:()=>{},
    onBackPress:f=>hooks.back=f,onLoad:f=>hooks.load=f,onShow:f=>hooks.show=f,onHide:f=>hooks.hide=f,onUnload:f=>hooks.unload=f,
    uni:{getStorageSync:()=>null,setStorageSync:()=>{},showToast:()=>{},getAppAuthorizeSetting:()=>({locationAuthorized:"authorized"}),showModal:o=>modals.push(o),navigateTo:o=>navigations.push(o)} }
  vm.runInNewContext(ts.transpileModule(source+exports,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
  ctx.exports.ready()
  return {...ctx.exports,session,hooks,modals,navigations,diagnostics,starts,checks,locationCalls,origin,policy,returns,claims,invalidations,setStore:s=>store=s,setDay:d=>day=d,
    captureReads,setRecords:r=>records=r,setCaptureRead:f=>captureRead=f,setPrepared:p=>prepared=p,setPolicyLoad:f=>policyLoad=f,setLocate:f=>locate=f,setStart:f=>start=f}
}

test('temporary closure offers status verification only, then reopening enables a fresh visit',async()=>{
  const f=visitEntryFixture()
  f.view.detail.value.businessStatus='TEMP_CLOSED'
  assert.equal(f.view.showVisitBlock.value,true)
  assert.equal(f.view.canCheckBusiness.value,true)
  assert.match(f.view.visitBlockHint.value,/暂停营业.*复业/)
  f.prepare(); await f.visit(); await f.offlineEntry()
  assert.equal(f.navigations.length,0); assert.equal(f.view.error.value,'')
  f.checkBusiness()
  assert.match(f.navigations[0].url,/store=100&editor=business/)
  assert.equal(f.view.detail.value.businessStatus,'TEMP_CLOSED')
  assert.deepEqual([f.starts.length,f.checks.length,f.locationCalls.length],[0,0,0])
  await f.reload()
  assert.equal(f.view.showVisitBlock.value,false); assert.equal(f.view.visitLabel.value,'开始拜访')
  assert.equal(f.starts.length,0)
  const visit=f.visit(); await flush()
  assert.equal(f.starts.length,1); f.navigations[1].success({});await visit
})
test('no edit access or permanent closure explains the block without opening a status editor',async()=>{
  for(const status of ['TEMP_CLOSED','CLOSED']){
    const f=visitEntryFixture(true,{},status==='CLOSED')
    f.view.detail.value.businessStatus=status
    assert.equal(f.view.showVisitBlock.value,true); assert.equal(f.view.canCheckBusiness.value,false)
    assert.match(f.view.visitBlockHint.value,/联系管理员/); assert.match(f.view.visitBlockLabel.value,/暂停营业|已停业/)
    f.checkBusiness();await f.visit()
    assert.deepEqual([f.navigations.length,f.starts.length,f.locationCalls.length],[0,0,0])
  }
})
test('loading shows progress and an ongoing visit can still resume after temporary closure',async()=>{
  const f=visitEntryFixture()
  f.view.detail.value.businessStatus='TEMP_CLOSED';f.view.loading.value=true
  assert.match(f.view.visitLabel.value,/核对/); f.checkBusiness(); await f.visit()
  assert.equal(f.navigations.length,0)
  f.view.loading.value=false;f.view.activeVisit.value=true
  f.view.resumeVisit.value={storeId:'100',visitId:'existing',captureId:'capture',ownershipId:'owned'}
  f.setStore({...f.view.detail.value,pool:'PRIVATE'})
  assert.equal(f.view.showVisitBlock.value,false);assert.equal(f.view.visitLabel.value,'继续拜访')
  const visit=f.visit(); await flush()
  assert.equal(f.starts.length,0);assert.match(f.navigations[0].url,/visit=existing/)
  f.navigations[0].success({});await visit
})
test('closure after opening a store refreshes the explanation before any location or write',async()=>{
  const f=visitEntryFixture()
  f.setStore({...f.view.detail.value,pool:'PRIVATE',businessStatus:'TEMP_CLOSED',name:'Store',holdReason:'',deadline:'',claimBlocked:'',cooldown:''})
  await f.visit()
  assert.equal(f.view.showVisitBlock.value,true);assert.equal(f.view.busy.value,false)
  assert.deepEqual([f.starts.length,f.locationCalls.length,f.navigations.length],[0,0,0])
  assert.equal(f.diagnostics.at(-1).reason,'REJECTED')
})

test('store detail opens the inline contact sheet, cancels in place and shows the saved contact',async()=>{
  const f=visitEntryFixture(), form=f.contactForm
  form.newContact();assert.equal(form.contactOpen.value,true);assert.equal(f.navigations.length,0)
  form.contactSaving.value=true;assert.equal(f.hooks.back(),true);assert.equal(form.contactOpen.value,true)
  form.contactSaving.value=false;f.hooks.back();assert.equal(form.contactOpen.value,false)
  form.newContact();form.contactFilter.value='wecom';form.contactSaved({id:'new',name:'张店长'})
  assert.equal(form.contactOpen.value,false);assert.equal(form.contactFilter.value,'all')
  assert.equal(form.people.value[0].id,'new');assert.equal(f.navigations.length,0)
})

test('visit click immediately locks, shows progress, coalesces clicks and keeps lock until navigation completes',async()=>{
  const f=visitEntryFixture();let finish
  f.setStart(()=>new Promise(resolve=>finish=resolve))
  const first=f.visit();assert.equal(f.view.busy.value,true);assert.equal(f.view.visitPhase.value,'核对门店归属…')
  await f.visit();await flush();assert.equal(f.starts.length,1);assert.equal(f.locationCalls.length,1)
  assert.ok(f.starts[0][2],'newly collected normalized location is forwarded')
  assert.equal(f.starts[0][5],'day','the shared attendance receipt is forwarded for server validation')
  f.starts[0][3]('核对拜访…');assert.equal(f.view.visitPhase.value,'核对拜访…')
  finish({storeId:'100',visitId:'visit',captureId:'capture'});await flush()
  assert.equal(f.navigations.length,1);assert.equal(f.view.busy.value,true)
  await f.visit();assert.equal(f.starts.length,1)
  f.navigations[0].success({});await first;assert.equal(f.view.busy.value,false)
})
test('outdated or missing local store coordinates and radius never prevent authoritative server acceptance',async()=>{
 for(const coordinates of [{longitude:125,latitude:40,coordinateSystem:'GCJ02'},{longitude:null,latitude:null,coordinateSystem:''}]) {
  const f=visitEntryFixture();Object.assign(f.view.detail.value,coordinates);f.policy.radiusMeters=1
  const pending=f.visit();await flush()
  assert.equal(f.locationCalls.length,1);assert.equal(f.starts.length,1);assert.equal(f.modals.length,0);assert.equal(f.navigations.length,1)
  f.navigations[0].success({});await pending
 }
})
test('only a server outside-radius response shows the arrival retry prompt',async()=>{
 const f=visitEntryFixture();f.setStart(async()=>{throw Error('请到店后再开始拜访')})
 const pending=f.visit();await flush()
 assert.equal(f.locationCalls.length,1);assert.equal(f.starts.length,1);assert.equal(f.modals[0].content,'不在门店拜访范围内，请到店后再试。')
 assert.equal(f.modals[0].confirmText,'用高德重试');assert.equal(f.view.busy.value,true)
 await f.visit();assert.equal(f.starts.length,1);f.modals[0].success({cancel:true,confirm:false});await pending;assert.equal(f.locationCalls.length,1)
})
test('地下门店精度不足后可以现场重试，第二次取得新坐标才发起拜访',async()=>{
 const f=visitEntryFixture()
 f.setLocate(async (_accuracy,_timeout,onTimeout)=>{onTimeout({reason:'ACCURACY'});throw Error('本次定位最佳精度约 125 米，要求 50 米以内。')})
 const pending=f.visit();await flush()
 assert.equal(f.starts.length,0);assert.equal(f.modals[0].confirmText,'用高德重试');assert.equal(f.modals[0].content,'定位不够准确，请重新定位。')
 assert.equal(f.modals[0].showCancel,true)
 f.setLocate(async()=>{});f.modals[0].success({confirm:true,cancel:false});await flush()
 assert.equal(f.locationCalls.length,2);assert.equal(f.locationCalls[1][1],30000);assert.equal(f.starts.length,1)
 f.navigations[0].success({});await pending
})
test('no fresh fix explains location failure and never submits a visit',async()=>{
 const f=visitEntryFixture()
 f.setLocate(async (_accuracy,_timeout,onTimeout)=>{onTimeout({reason:'TIMEOUT'});throw Error('定位超时')})
 const pending=f.visit();await flush()
 assert.equal(f.modals[0].content,'无法获取当前位置，请重新定位。')
 assert.equal(f.starts.length,0);f.modals[0].success({cancel:true,confirm:false});await pending
})
test('each arrival tap takes another fresh fix before submitting another server decision request',async()=>{
 const f=visitEntryFixture();f.setStart(async()=>{throw Error('请到店后再开始拜访')})
 const pending=f.visit();await flush();let finish
 f.setLocate(()=>new Promise(resolve=>finish=resolve));f.modals[0].success({confirm:true,cancel:false});await flush()
 assert.equal(f.view.visitPhase.value,'更新位置…');assert.equal(f.starts.length,1);assert.equal(f.locationCalls.length,2)
 await f.visit();assert.equal(f.locationCalls.length,2)
 finish(f.origin);await flush();assert.equal(f.starts.length,2);assert.equal(f.modals.length,2)
 f.modals[1].success({cancel:true,confirm:false});await pending;assert.equal(f.view.busy.value,false)
})
test('arrival retry opens the visit only after a fresh point is accepted by the server',async()=>{
 const f=visitEntryFixture();f.setStart(async()=>{throw Error('请到店后再开始拜访')})
 const pending=f.visit();await flush()
 const fresh={owner:'fresh',requestedAt:Date.now(),observedAt:Date.now(),receivedAt:Date.now(),location:{getNumber:()=>10}}
 f.setPrepared(fresh);f.setStart(async()=>({storeId:'100',visitId:'visit',captureId:'capture'}))
 f.modals[0].success({confirm:true,cancel:false});await flush()
 assert.equal(f.locationCalls.length,2);assert.equal(f.starts.length,2);assert.equal(f.starts[1][2],fresh);assert.equal(f.navigations.length,1)
 f.navigations[0].success({});await pending
 assert.deepEqual(f.diagnostics.map(e=>[e.action,e.stage]),[['VISIT_START','STARTED'],['VISIT_START','FAILED'],['VISIT_ARRIVED','STARTED'],['VISIT_ARRIVED','SUCCEEDED']])
 assert.equal(f.diagnostics[1].reason,'OUTSIDE_RADIUS');assert.equal(f.diagnostics[3].visitId,'capture')
 assert.equal(f.starts[1][7],'VISIT_ARRIVED')
})
test('leaving or failed fresh positioning after arrival never submits a cached point',async()=>{
 for(const mode of ['leave','fail']) {
  const f=visitEntryFixture();f.setStart(async()=>{throw Error('请到店后再开始拜访')})
  const pending=f.visit();await flush();let finish,fail
  f.setLocate(()=>new Promise((resolve,reject)=>{finish=resolve;fail=reject}));f.modals[0].success({confirm:true,cancel:false});await flush()
  if(mode==='leave'){f.hooks.hide();finish(f.origin);await pending;assert.equal(f.modals.length,1)}
  else{fail(new Error('定位权限被拒绝'));await flush();assert.equal(f.modals.length,2);assert.equal(f.modals[1].showCancel,false);f.modals[1].success({confirm:true});await pending}
  assert.equal(f.starts.length,1);assert.equal(f.view.busy.value,false)
 }
})
test('missing recent location has explicit progress; permission failure is visible and permits retry',async()=>{
  const f=visitEntryFixture();f.setPrepared(null);let fail
  f.setLocate(()=>new Promise((resolve,reject)=>fail=reject))
  const pending=f.visit();await flush();assert.equal(f.view.visitPhase.value,'获取位置…');assert.equal(f.view.busy.value,true)
  fail(new Error('定位权限被拒绝'));await flush();assert.equal(f.modals.length,1);assert.match(f.modals[0].content,/权限被拒绝/)
  assert.equal(f.starts.length,0);f.modals[0].success({});await pending;assert.equal(f.view.busy.value,false)
})
test('leaving or switching accounts during visit preparation cannot check in, create or navigate',async()=>{
  for(const leave of ['hide','account']) {
    const f=visitEntryFixture();let finish
    f.setPolicyLoad(()=>new Promise(resolve=>finish=resolve));const pending=f.visit();await flush()
    if(leave==='hide')f.hooks.hide();else {f.session.revision++;await nextTick()}
    finish(f.policy);await pending
    assert.equal(f.checks.filter(c=>c!=='attendance').length,0);assert.equal(f.starts.length,0);assert.equal(f.navigations.length,0);assert.equal(f.modals.length,0)
  }
})
test('existing active visit can resume from outside radius without an unnecessary new GPS fix',async()=>{
  const f=visitEntryFixture();f.view.activeVisit.value=true;f.view.detail.value.longitude=125;f.setPrepared(null)
  f.setPolicyLoad(()=>{throw new Error('new policy must not block resuming the existing capture')})
  const pending=f.visit();await flush();assert.equal(f.starts.length,1);assert.equal(f.locationCalls.length,0);assert.equal(f.checks.filter(c=>c!=='attendance').length,0)
  assert.equal(f.navigations.length,1);f.navigations[0].success({});await pending
})
test('a known active capture opens directly without rerunning creation preflight',async()=>{
  const f=visitEntryFixture();f.view.activeVisit.value=true;f.view.resumeVisit.value={storeId:'100',visitId:'existing',captureId:'capture',ownershipId:'owned'}
  f.view.detail.value.longitude=125;f.setPrepared(null)
  const pending=f.visit();await flush()
  assert.equal(f.starts.length,0);assert.equal(f.locationCalls.length,0);assert.equal(f.checks.filter(c=>c!=='attendance').length,0)
  assert.equal(f.navigations.length,1);assert.match(f.navigations[0].url,/visit=existing&capture=capture$/)
  f.navigations[0].success({});await pending;assert.equal(f.view.busy.value,false)
  assert.deepEqual(f.diagnostics.map(e=>[e.action,e.stage,e.visitId]),[['VISIT_CONTINUE','STARTED','capture'],['VISIT_CONTINUE','SUCCEEDED','capture']])
})
test('server rejection and navigation failure appear in one dismissible visit prompt',async()=>{
  for(const mode of ['server','navigation']) {
    const f=visitEntryFixture();if(mode==='server')f.setStart(()=>Promise.reject(new Error('门店归属已变化')))
    const pending=f.visit();await flush();if(mode==='navigation'){f.navigations[0].fail({});await flush()}
    assert.equal(f.modals.length,1);assert.match(f.modals[0].content,mode==='server'?/归属已变化/:/页面打开失败/)
    f.modals[0].success({});await pending;assert.equal(f.view.busy.value,false)
  }
})


for (const day of [null, {id:'day',status:'ENDED'}]) test('nonworking day routes to existing attendance without GPS, microphone or implicit check-in: '+String(day?.status), async()=>{
 const f=visitEntryFixture(); f.setDay(day); const pending=f.visit(); await pending;
 assert.equal(f.returns.length,1); assert.equal(f.returns[0][0],'100'); assert.equal(f.starts.length,0); assert.equal(f.locationCalls.length,0); assert.deepEqual(f.checks,['attendance']); assert.equal(f.modals.length,0);
});

for (const status of ['CANCELLED','CHECKED_OUT','CHECKED_IN']) test('customer detail verifies Sales state while CRM projection is still in progress: '+status, async()=>{
  const f=visitEntryFixture();f.setRecords([{id:'visit',captureId:'capture',ownershipId:'owned',salespersonId:'employee',status:'IN_PROGRESS',visitedAt:'now',reviewReason:''}]);
  f.setCaptureRead(async()=>({getString:()=>status}));await f.reload();
  assert.deepEqual(f.captureReads,['/sales/me/visits/capture']);
  assert.equal(f.view.activeVisit.value,status==='CHECKED_IN');
  assert.equal(f.view.resumeVisit.value?.captureId??'',status==='CHECKED_IN'?'capture':'');
  const expectedState = status === 'CHECKED_IN' ? 'IN_PROGRESS' : status;
  assert.equal(f.view.visits.value[0].state,expectedState);
  assert.equal(f.view.visits.value[0].label,expectedState); // crmVisitStatus is stubbed to return its input.
});
for (const failure of ['people', 'wecom']) test('a failing optional contact read still resumes the same Sales capture: '+failure, async () => {
  const error = new Error(failure+' 服务不可用')
  const f = visitEntryFixture(true, {
    people: async () => { if (failure === 'people') throw error; return [] },
    wecom: async () => { if (failure === 'wecom') throw error; return '4' }
  })
  f.setRecords([{id:'existing',captureId:'recording',ownershipId:'owned',salespersonId:'employee',status:'IN_PROGRESS'}])
  await f.reload(); await flush()
  assert.equal(f.view.activeVisit.value, true)
  assert.deepEqual(f.captureReads, ['/sales/me/visits/recording'])
  const contact = f.contactState()
  assert.equal(contact.contactsLoaded, failure !== 'people')
  assert.equal(contact.contactsError, failure === 'people' ? error.message : '')
  assert.equal(contact.wecomError, failure === 'wecom' ? error.message : '')
  assert.equal(contact.wecomCount, failure === 'wecom' ? '—' : '4')
  const click = f.visit(); await flush()
  assert.equal(f.starts.length, 0); assert.match(f.navigations[0].url, /visit=existing&capture=recording$/)
  f.navigations[0].success({}); await click
})
test('unresolved contact queries neither delay resume nor apply stale counts from a hidden detail', async () => {
  let resolvePeople, resolveWecom
  const f = visitEntryFixture(true, {
    people: () => new Promise(resolve => { resolvePeople = resolve }),
    wecom: () => new Promise(resolve => { resolveWecom = resolve })
  })
  f.setRecords([{id:'existing',captureId:'recording',ownershipId:'owned',salespersonId:'employee',status:'IN_PROGRESS'}])
  f.reload(); await flush()
  assert.equal(f.view.activeVisit.value, true); assert.equal(f.view.loading.value, false)
  f.hooks.hide(); resolvePeople([]); resolveWecom('99'); await flush()
  assert.equal(f.contactState().contactsLoaded, false); assert.equal(f.contactState().wecomCount, '—')
})
test('late Sales capture state cannot restore a resume action after leaving customer detail',async()=>{
  const f=visitEntryFixture();f.setRecords([{id:'visit',captureId:'capture',ownershipId:'owned',salespersonId:'employee',status:'IN_PROGRESS'}]);
  let resolve;f.setCaptureRead(()=>new Promise(done=>resolve=done));const load=f.reload();await flush();
  f.hooks.hide();resolve({getString:()=> 'CHECKED_IN'});await load;
  assert.equal(f.view.activeVisit.value,false);assert.equal(f.view.resumeVisit.value,null);
});

test('denying the microphone blocks visit entry even when automatic recording is disabled', async () => {
  const f = visitEntryFixture(false)
  const pending = f.visit()
  await flush()
  assert.equal(f.policy.captureRules.automaticRecording, false)
  assert.match(f.modals[0].content, /麦克风/)
  assert.equal(f.starts.length, 0)
  assert.equal(f.navigations.length, 0)
  f.modals[0].success({ confirm: true })
  await pending
})


test('detail refresh updates the visible claim explanation and blocked claims never submit', async () => {
 const f=visitEntryFixture();f.hooks.load({id:'100',source:'PUBLIC'})
 const store={pool:'PUBLIC',ownerEmployeeId:'',name:'Store',holdReason:'',deadline:'',claimBlocked:'本人冷却中',cooldown:'2026-12-04T08:12:50Z'}
 f.setStore(store);await f.reload()
 assert.equal(f.view.publicStore.value,true)
 assert.equal(f.view.blocked.value,'本人冷却中')
 assert.equal(f.view.claimMessage.value,'本人冷却中|2026-12-04T08:12:50Z')
 await f.claim();assert.equal(f.claims.length,0)
 f.setStore({...store,claimBlocked:''});await f.reload()
 assert.equal(f.view.blocked.value,'')
 assert.equal(f.view.claimMessage.value,'')
 f.view.loading.value=true;await f.claim();assert.equal(f.claims.length,0)
})
for (const reason of ['门店归属已变化，请刷新客户状态。', '暂无此功能或数据的权限，请联系管理员。']) {
  test('visit racing with a drop refreshes into public cooldown immediately: ' + reason, async () => {
    const f = visitEntryFixture()
    f.setStart(async () => {
      f.setStore({pool:'PUBLIC',ownerEmployeeId:'',name:'门店',deadline:'',holdReason:'',claimBlocked:'本人冷却中',cooldown:'2026-12-06T08:00:29Z'})
      throw Error(reason)
    })
    const click = f.visit(); await flush()
    assert.equal(f.view.publicStore.value, true)
    assert.equal(f.view.blocked.value, '本人冷却中'); assert.ok(f.invalidations.length > 0)
    assert.equal(f.modals.length, 0)
    await click; await f.claim(); assert.equal(f.claims.length, 0)
  })
}
test('a genuine forbidden operation still shows the permission error for a current owner', async () => {
  const f = visitEntryFixture(), reason = '暂无此功能或数据的权限，请联系管理员。'
  f.setStart(async () => {throw Error(reason)})
  const click = f.visit(); await flush()
  assert.equal(f.modals.length,1); assert.equal(f.modals[0].content,reason)
  f.modals[0].success({confirm:true});await click
})

for (const entry of ['start','attendance','resume']) test('ownership checked before '+entry+' leaves a dropped customer in public cooldown', async()=>{
 const f=visitEntryFixture()
 f.view.needsAttendance.value=entry==='attendance'
 if(entry==='resume'){f.view.activeVisit.value=true;f.view.resumeVisit.value={storeId:'100',visitId:'existing',captureId:'capture',ownershipId:'owned'}}
 f.setStore({pool:'PUBLIC',ownerEmployeeId:'',name:'门店',deadline:'',holdReason:'',claimBlocked:'本人冷却中',cooldown:'2026-12-06T13:18:57Z'})
 const click=f.visit();await flush()
 assert.equal(f.view.publicStore.value,true);assert.equal(f.view.blocked.value,'本人冷却中');assert.match(f.view.claimAvailableAt.value,/13:18:57/)
 assert.deepEqual([f.navigations.length,f.returns.length,f.starts.length,f.locationCalls.length,f.modals.length],[0,0,0,0,0]);await click
})

test('the order section requires order read permission even with the public store orders tab selected', () => {
  const page = fs.readFileSync(path.join(__dirname, '../app/pages/customer-detail/customer-detail.uvue'), 'utf8')
  const orderSection = /<template v-if="([^"]+)"><view class="c-filters">/.exec(page)
  assert.ok(orderSection, 'the order filter and order rows share the same visibility condition')
  const visible = new Function('canOrders', 'tab', 'return (' + orderSection[1] + ')')
  assert.equal(visible(false, 'orders'), false)
  assert.equal(visible(true, 'contacts'), false)
  assert.equal(visible(true, 'orders'), true)
})
