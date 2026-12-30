const test = require('node:test'), assert = require('node:assert/strict')
const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript')
const { reactive, ref, computed, watch, nextTick, effectScope } = require('vue')
function object(value) {
  if (value == null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map(object)
  const result = Object.fromEntries(Object.entries(value).map(([key, item]) => [key, object(item)]))
  for (const [name, type] of [['getString', 'string'], ['getNumber', 'number'], ['getBoolean', 'boolean']]) {
    Object.defineProperty(result, name, { value: key => typeof result[key] === type ? result[key] : null })
  }
  return result
}
function fieldworkService(crmCall) {
  const modules = { './crm.uts': {crmCall}, './attendance.uts': { attendanceClock: value => value.substring(11, 16) } }
  class NativeDate extends Date { static parse(value) { if (value.length == 0) throw new Error('Native Date.parse requires a timestamp'); return Date.parse(value) } }
  const context = { exports: {}, require: name => modules[name], Date: NativeDate }
  vm.createContext(context)
  vm.runInContext(ts.transpileModule(fs.readFileSync('app/services/track-motion.uts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context)
  modules['./track-motion.uts'] = context.exports
  context.exports = {}
  vm.runInContext(ts.transpileModule(fs.readFileSync('app/services/fieldwork.uts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context)
  return context.exports
}
function parse(data, renderOnly = false) {
  const service = fieldworkService()
  return renderOnly ? service.visibleFieldLines(data) : service.parseFieldTrack(object(data))
}
test('route gaps remain separate legs and mileage uses server evidence', () => {
  const result = parse({
    legs: [
      { points: [{ latitude: 39, longitude: 116 }, { latitude: 39.01, longitude: 116.01 }] },
      { points: [{ latitude: 40, longitude: 117 }, { latitude: 40.01, longitude: 117.01 }] },
    ],
    gaps: [{ from: '2026-11-13T09:00:00', to: '2026-11-13T09:30:00', reason: 'TIME_GAP' }],
    distanceAvailable: true, totalDistanceMeters: 1250,
  })
  assert.equal(result.lines.length, 2)
  assert.equal(result.lines[0].points.length, 2)
  assert.equal(result.lines[1].points[0].latitude, 40)
  assert.equal(result.gaps, 1)
  assert.equal(result.distance, '1.3')
})
test('map marker IDs address records without inserting gaps into the timeline', () => {
  const result = parse({
    punches: [
      { eventType: 'CHECK_OUT', clientOccurredAt: '2026-11-13T18:00:00', latitude: 39.1, longitude: 116.1 },
      { eventType: 'CHECK_IN', clientOccurredAt: '2026-11-13T08:00:00', latitude: 39, longitude: 116 },
    ],
    visits: [{ visitId: 'visit-1', storeName: '验收门店', checkedInAt: '2026-11-13T10:00:00', latitude: 39.01, longitude: 116.01 }],
    gaps: [{ from: '2026-11-13T09:00:00', to: '2026-11-13T09:30:00' }],
    distanceAvailable: false, totalDistanceMeters: 0,
  })
  assert.equal(result.distance, '')
  assert.deepEqual(Array.from(result.markers, marker => marker.id), [1, 2, 3])
  for (const marker of result.markers) assert.ok(marker.eventIds.every(id => result.events[id - 1] != null))
})

function pageFixture(t, readCases = async () => [], platform = 'android') {
  const session = reactive({ authenticated: true, tenantId: 'tenant', userId: 'sales', permissions: [] })
  const hooks = {}, calls = [], addressCalls = [], navigations = [], scope = effectScope(), timers = new Map()
  let timerId=0, clock=Date.now()
  class ClockDate extends Date { static now() { return clock } }
  const trackResult = { points: [], events: [], distance: '1.3', lines: [], markers: [], segments: [], pointCount: 0, lastPointAt: 0, rejected: 0, dwellMinutes: 0, dwellIncomplete: false, gaps: 0, available: true }
  const cached = { businessDate:'2026-11-13', sampleIntervalSeconds:5, maximumAccuracyMeters:50 }
  const local = reactive({ uploadRevision:0, uploadedDayId:'', pendingPoints:0, message:'', points:[], expired:{} })
  const capture = reactive({waitingForFix:false,message:''})
  t.after(() => { hooks.unload?.(); scope.stop() })
  const owner = () => session.authenticated ? session.userId + ':' + session.permissions.join(',') : ''
  const fieldwork = fieldworkService(() => new Promise((resolve,reject) => {
    addressCalls.push(items => items instanceof Error ? reject(items) : resolve(object({data:items})))
  }))
  const modules = {
    '../../services/session.uts': { session, requireSession: () => session.authenticated, hasPermission: p => session.permissions.includes(p) },
    '../../services/config.uts': { appEnvironment: { environment: 'dev', gatewayOrigin: 'gateway' } },
    '../../services/crm.uts': { crmOwner: owner, crmToday: () => '2026-11-13', crmMessage: e => e.message },
    '../../services/attendance.uts': { attendance:cached,refreshAttendance:async()=>{},readWorkDay: date => new Promise((resolve, reject) => calls.push({ date, resolve, reject })), attendanceClock: value => value, workDurationLabel: () => Math.floor(clock/60000).toString() },
    '../../services/fieldwork-review.uts': { readOwnFieldCases: readCases, fieldCaseStatus: value => value },
    '../../services/fieldwork.uts': { ...fieldwork, readFieldTrack: async () => ({...trackResult,events:trackResult.events.map(e=>({...e}))}) },
    '../../services/field-tracking.uts': { fieldTracking:capture },
    '../../services/field-track-queue.uts': { trackSync:local, localTrackPoints:id=>local.points.filter(p=>p.day===id),
      localTrackCounts:id=>({pending:id==='today'?local.pendingPoints:0,expired:local.expired[id]??0}) },
    '../../services/visit-workbench.uts': {},
  }
  const context = {
    exports: {}, require: name => modules[name], ref, computed, watch, Date:ClockDate,
    setInterval:(fn,delay)=>{const id=++timerId;timers.set(id,{fn,delay});return id},clearInterval:id=>timers.delete(id),
    onLoad: f => hooks.load = f, onShow: f => hooks.show = f, onHide: f => hooks.hide = f, onUnload: f => hooks.unload = f, onBackPress: f => hooks.back = f,
    uni: { reLaunch: value => navigations.push(value.url) },
  }
  const source = fs.readFileSync('app/pages/fieldwork/fieldwork.uvue', 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
    .replace(/\/\/ #(ifdef|ifndef) APP-IOS\n([\s\S]*?)\/\/ #endif/g, (_, guard, body) => ((guard === 'ifdef') === (platform === 'ios')) ? body : '')
  scope.run(() => vm.runInNewContext(ts.transpileModule(source + '\nexports.view = { loading, day, track, cases, error, mapAvailable, mapFullscreen, workDuration, selected, preview, routeNotice, eventAddress, addressError }; exports.live = refreshLive; exports.toggle = toggleMapFullscreen;', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context))
  return { ...context.exports, hooks, calls, addressCalls, trackResult, session, navigations, timers, cached, local, capture, advance:ms=>clock+=ms }
}
const settle = () => new Promise(setImmediate)

const localFix = (seconds, longitude, extra = {}) => ({
  day:'today', session:'one', time:Date.parse('2026-11-13T02:00:00Z') + seconds * 1000,
  longitude, latitude:39, accuracy:4, source:'APP_GPS', ...extra,
})
test('offline view uses cached workday and continues drawing until server confirms the route', async t => {
  const f = pageFixture(t)
  f.session.permissions.push('sales:track:own:read')
  await nextTick()
  f.cached.day = { id:'today', date:'2026-11-13',status:'ACTIVE' }
  f.local.points.push(localFix(0,116),localFix(5,116.00013))
  f.hooks.show()
  await settle()
  f.calls[0].reject(new Error('网络连接失败'))
  await settle()
  assert.equal(f.view.preview.value.lines.length,1)
  f.toggle()
  assert.equal(f.view.mapFullscreen.value,true)
  f.local.uploadedDayId='today';f.local.uploadRevision++
  await settle()
  assert.equal(f.calls.length,2)
  f.trackResult.lastPointAt=f.local.points[1].time
  f.calls[1].resolve(f.cached.day)
  await settle()
  assert.equal(f.view.preview.value.lines.length,0)
  f.local.points.push(localFix(10,116.00026))
  assert.equal(f.view.preview.value.lines[0].points[0].longitude,116.00013)
})

test('local geometry ignores stationary jitter and coarse excursions and breaks across missing fixes', () => {
  const service = fieldworkService()
  const rows = [
    localFix(0,116),localFix(5,116.00003),localFix(10,116.00013),
    localFix(15,116.006,{accuracy:40}),localFix(20,116.00014),localFix(25,116.00026),
    localFix(30,116.01,{source:'APP_NETWORK'}),localFix(60,116.003),localFix(65,116.00313),
  ]
  const preview = service.fieldTrackPreview(rows,0,5,50)
  assert.deepEqual(Array.from(preview.lines,line=>Array.from(line.points,p=>p.longitude)),[[116,116.00013,116.00026],[116.003,116.00313]])
})
test('permission refresh reloads visible fieldwork and rejects the previous in-flight response', async t => {
  const f = pageFixture(t)
  f.hooks.show()
  await settle()
  f.session.permissions.push('sales:track:own:read')
  await nextTick()
  await settle()
  assert.equal(f.calls.length, 2)
  f.calls[0].resolve({ id: 'stale' })
  await settle()
  assert.equal(f.view.day.value, null)
  assert.equal(f.view.loading.value, true)
  f.calls[1].resolve({ id: 'current' })
  await settle()
  assert.equal(f.view.day.value.id, 'current')
  assert.equal(f.view.track.value.distance, '1.3')
  assert.equal(f.view.loading.value, false)
})
test('hidden account changes clear fieldwork without fetching and logout clears loading', async t => {
  const f = pageFixture(t)
  f.hooks.show()
  await settle()
  f.calls[0].resolve({ id: 'old-account' })
  await settle()
  f.hooks.hide()
  f.session.userId = 'another-sales'
  await nextTick()
  assert.equal(f.view.day.value, null)
  assert.equal(f.calls.length, 1)
  f.hooks.show()
  await settle()
  f.session.authenticated = false
  await nextTick()
  f.calls[1].resolve({ id: 'late-response' })
  await settle()
  assert.equal(f.view.day.value, null)
  assert.equal(f.view.loading.value, false)
  assert.deepEqual(f.navigations, ['/pages/login/login'])
})
function routeMapFixture(t, options = {}, platform = 'APP-ANDROID') {
  const enabled = [true]
  const source = fs.readFileSync('app/components/field-route-map/field-route-map.uvue', 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
    .split('\n').filter(line => {
      const directive = line.match(/^\s*\/\/ #ifdef (.+)$/)
      if (directive) {
        enabled.push(enabled.at(-1) && directive[1].split('||').some(value => ['APP', platform].includes(value.trim())))
        return false
      }
      if (/^\s*\/\/ #endif/.test(line)) { enabled.pop(); return false }
      return enabled.at(-1)
    }).join('\n')
  const props = reactive({ owner: 'owner', showCurrent: true, focus: null, markers: [], lines: [], localLines: [], localTail: null, points: [], ...options })
  const actions = []
  let granted = true
  const mounted = []
  const map = {
    includePoints({ points, success }) { actions.push(['fit', JSON.parse(JSON.stringify(points))]); success?.({}) },
    moveToLocation({ latitude, longitude, success }) { actions.push(['move', latitude, longitude]); success?.({}) },
  }
  const coordinates = {}
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/services/field-coordinates.uts','utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText, { exports: coordinates })
  const modules = {
    '../../uni_modules/uni-map-amap': { createAmapContext: () => map },
    '../../services/field-coordinates.uts': coordinates,
    '../../services/fieldwork.uts': { visibleFieldLines: lines => lines },
  }
  const context = {
    exports: {}, ref, computed, watch, require: name => modules[name] ?? {},
    getCurrentInstance: () => ({ proxy: {} }),
    defineProps: () => props, defineEmits: () => name => actions.push([name]),
    uni: {
      createMapContext: () => map, getStorageSync: () => true, getAppAuthorizeSetting: () => ({ locationAuthorized: granted ? 'authorized' : 'denied' }),
      showToast: ({ title }) => actions.push(['toast', title]),
    },
    onMounted: fn => mounted.push(fn),
  }
  const scope = effectScope()
  t.after(() => scope.stop())
  scope.run(() => vm.runInNewContext(ts.transpileModule(source + '\nexports.view = { initialCenter, initialBounds, fitOverview, moveToCurrent, locationAllowed, mapPoint };', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, context))
  mounted.forEach(fn => fn())
  return { props, actions, view: context.exports.view, revoke: () => { granted = false } }
}
const plain = value => JSON.parse(JSON.stringify(value))
test('a single map location retains street-level scale instead of fitting zero-sized bounds', t => {
  const f = routeMapFixture(t, { points: [{ latitude: 39, longitude: 116, time: 1 }, { latitude: 39, longitude: 116, time: 2 }] })
  assert.equal(f.view.initialBounds.value, null)
  assert.deepEqual(plain(f.view.initialCenter.value), { latitude: 39, longitude: 116 })
})
for (const platform of ['APP-ANDROID','APP-IOS','APP-HARMONY']) test(platform + ' converts only raw WGS84 track samples with valid coordinates and time, even for identical timestamps', t => {
  const {mapPoint} = routeMapFixture(t,{},platform).view
  const sample = {longitude:116.397128,latitude:39.916527,time:1,coordinateSystem:'WGS84'}
  const mapped = mapPoint(sample)
  assert.deepEqual(plain(mapped),{longitude:116.403372,latitude:39.917931,time:1,coordinateSystem:'GCJ02'})
  assert.equal(mapPoint(mapped),null)
  assert.deepEqual(plain(mapPoint({...sample,longitude:120,latitude:30})),{longitude:120.00466,latitude:29.997534,time:1,coordinateSystem:'GCJ02'})
  for (const invalid of [{coordinateSystem:undefined},{longitude:190},{longitude:0,latitude:0},{latitude:NaN},{longitude:undefined},{time:0},{time:Infinity}]) {
    assert.equal(mapPoint({...sample,...invalid}),null)
  }
})
test('default and manual overview fit the whole route, including unsynced fixes, without jumping on updates', t => {
  const f = routeMapFixture(t, { points: [{ latitude: 39, longitude: 116, time: 1 }, { latitude: 39.15, longitude: 116.18, time: 2 }],
    localLines: [{ points: [{ latitude: 39.12, longitude: 116.1, time: 3, coordinateSystem: 'WGS84' }, { latitude: 39.21, longitude: 116.13, time: 4, coordinateSystem: 'WGS84' }] }] })
  const firstFit = [{ latitude: 39, longitude: 116 }, { latitude: 39.211179, longitude: 116.18 }]
  assert.deepEqual(plain(f.view.initialBounds.value), firstFit)
  assert.equal(f.actions.length, 0)
  f.props.points.push({ latitude: 39.3, longitude: 116.25, time: 5 })
  assert.deepEqual(plain(f.view.initialBounds.value), firstFit)
  f.view.fitOverview()
  assert.deepEqual(f.actions, [['fit', [firstFit[0], { latitude: 39.3, longitude: 116.25 }]], ['clear-selection']])
})
test('map control views follow the fullscreen, overview and location order', () => {
  const template = fs.readFileSync('app/components/field-route-map/field-route-map.uvue', 'utf8').split('</template>')[0]
  const controls = Array.from(template.matchAll(/<(view|button)\b[^>]*class="route-control"[^>]*@click="([^"]+)"[^>]*>/g), ([, tag, action]) => [tag, action])
  assert.deepEqual(controls, [['view', 'toggleFullscreen'], ['view', 'fitOverview'], ['view', 'moveToCurrent']])
})
test('recenter uses the map’s current location and requests no permission automatically', async t => {
  const f = routeMapFixture(t, { points: [{ latitude: 39, longitude: 116, time: 1 }] })
  assert.equal(f.view.locationAllowed.value, true)
  f.view.moveToCurrent()
  assert.deepEqual(f.actions, [['move', undefined, undefined], ['clear-selection']])
  f.props.focus = { latitude: 40, longitude: 117, time: 0 }
  await nextTick()
  assert.deepEqual(f.actions.at(-1), ['move', 40, 117])
  const afterSelection = f.actions.length
  f.props.focus = { latitude: 40, longitude: 117, time: 0 }
  await nextTick()
  assert.equal(f.actions.length, afterSelection)
  f.revoke()
  f.view.moveToCurrent()
  assert.deepEqual(f.actions.at(-1), ['toast', '请在系统设置中允许定位'])
  f.props.showCurrent = false
  await nextTick()
  assert.equal(f.view.locationAllowed.value, false)
})
test('empty dates show a basemap only with track access and a successful read on native platforms', async t => {
  const f = pageFixture(t)
  assert.equal(f.view.mapAvailable.value, false)
  f.session.permissions.push('sales:track:own:read')
  await nextTick()
  assert.equal(f.view.mapAvailable.value, true)
  f.view.loading.value = true
  assert.equal(f.view.mapAvailable.value, false)
  f.view.loading.value = false
  f.view.error.value = '网络连接失败'
  assert.equal(f.view.mapAvailable.value, false)
})

test('fullscreen reuses loaded data, back collapses first and account changes clear it', async t => {
  const f = pageFixture(t)
  f.toggle()
  assert.equal(f.view.mapFullscreen.value, false)
  f.session.permissions.push('sales:track:own:read')
  await nextTick()
  f.view.track.value = { points: [{ latitude: 39, longitude: 116 }], events: [] }
  const track = f.view.track.value
  f.toggle()
  assert.equal(f.view.mapFullscreen.value, true)
  assert.equal(f.hooks.back(), true)
  assert.equal(f.view.mapFullscreen.value, false)
  assert.equal(f.hooks.back(), false)
  f.toggle(); f.toggle()
  assert.equal(f.view.mapFullscreen.value, false)
  assert.equal(f.view.track.value, track)
  assert.equal(f.calls.length, 0)
  f.toggle()
  f.session.userId = 'another-sales'
  await nextTick()
  assert.equal(f.view.mapFullscreen.value, false)
  assert.equal(f.view.track.value, null)
})

test('visits use chronological ordinals independent of punches, gaps and source sequence', () => {
  const result = parse({ punches: [{ eventType: 'CHECK_IN', clientOccurredAt: '2026-11-17T00:00:00Z', latitude: 30, longitude: 120 }], visits: [
    { visitId: 'second', sequence: 1, checkedInAt: '2026-11-17T09:30:00+08:00', checkedOutAt: '2026-11-17T10:10:00+08:00', dwellMinutes: 40, latitude: 30.2, longitude: 120.2, storeAddress: '地址二' },
    { visitId: 'first', sequence: 2, checkedInAt: '2026-11-17T01:00:00Z', checkedOutAt: '2026-11-17T01:20:00Z', dwellMinutes: 20, latitude: 30.1, longitude: 120.1, storeAddress: '地址一' },
  ], gaps: [{ from: '2026-11-17T01:25:00Z', to: '2026-11-17T01:26:00Z' }] })
  assert.deepEqual(Array.from(result.events.filter(e => e.kind === 'visit'), e => [e.key, e.sequence, e.badge]), [['first', 1, '1'], ['second', 2, '2']])
  assert.equal(result.events.find(e => e.key === 'second').dwell, '停留 40分钟')
  assert.equal(result.events.find(e => e.key === 'first').address, '地址一')
  assert.deepEqual(Array.from(result.markers, m => Array.from(m.sequences)), [[], [1], [2]])
  assert.equal('orderLines' in result, false)
  assert.equal(result.lines.length, 0)
  assert.equal(result.distance, '')
})
test('unknown position retains its ordinal without inventing a route', () => {
  const result = parse({ visits: [
    { visitId: 'a', checkedInAt: '2026-11-17T01:00:00Z', latitude: 30, longitude: 120, dwellMinutes: 0 },
    { visitId: 'b', checkedInAt: '2026-11-17T02:00:00Z' },
    { visitId: 'c', checkedInAt: '2026-11-17T03:00:00Z', latitude: 30.1, longitude: 120.1, dwellMinutes: 90 },
  ] })
  assert.deepEqual(Array.from(result.markers, m => Array.from(m.sequences)), [[1], [3]])
  assert.equal(result.lines.length, 0)
  assert.equal(result.events[0].dwell, '停留不足1分钟')
  assert.equal(result.events[1].dwell, '停留待确认')
  assert.equal(result.events[2].dwell, '停留 1小时30分钟')
  assert.match(result.events[2].timeRange, /未记录$/)
})

test('colocated visits keep every ordinal while punches stay separately identifiable', () => {
  const result = parse({ punches: [{ eventType: 'CHECK_IN', clientOccurredAt: '2026-11-17T00:00:00Z', latitude: 30, longitude: 120 }, { eventType: 'CHECK_OUT', clientOccurredAt: '2026-11-17T04:00:00Z', latitude: 30, longitude: 120 }], visits: [
    { visitId: 'a', checkedInAt: '2026-11-17T01:00:00Z', latitude: 30, longitude: 120 },
    { visitId: 'b', checkedInAt: '2026-11-17T02:00:00Z', latitude: 30, longitude: 120 },
    { visitId: 'c', checkedInAt: '2026-11-17T03:00:00Z', latitude: 30, longitude: 120 },
  ] })
  assert.deepEqual(Array.from(result.markers, m => m.kind), ['start', 'visit', 'end'])
  assert.deepEqual(Array.from(result.markers[1].sequences), [1, 2, 3])
  assert.deepEqual(Array.from(result.markers[1].eventIds), [2, 3, 4])
  assert.equal(result.markers[0].latitude, result.markers[2].latitude)
})

test('address hydration replaces the native track reference and rejects an old account response', async t => {
  const f = pageFixture(t)
  f.trackResult.events = [{ key: 'punch-0', kind: 'start', latitude:30, longitude:120, address: '地址加载中…' }]
  f.session.permissions.push('sales:track:own:read')
  await nextTick()
  f.hooks.show(); await settle(); f.calls[0].resolve({ id: 'day' }); await settle()
  const first = f.view.track.value
  f.addressCalls[0]([{ key: 'punch-0', status:'RESOLVED', address: '真实签到地址' }]); await settle()
  assert.notEqual(f.view.track.value, first)
  assert.equal(f.view.track.value.events[0].address, '真实签到地址')
  f.hooks.show(); await settle(); f.calls[1].resolve({ id: 'day' }); await settle()
  f.session.userId = 'another-account'; await nextTick()
  f.addressCalls[1]([{ key: 'punch-0', status:'RESOLVED', address: '旧账号地址' }]); await settle()
  assert.equal(f.view.track.value, null)
})


test('nearby store labels are display-only and real punch IDs beat shuffled array positions', async t => {
 const f=pageFixture(t)
 f.session.permissions.push('sales:track:own:read');await nextTick()
 const punch={punchId:'first',eventType:'CHECK_IN',latitude:30,longitude:120,
   clientOccurredAt:'2026-11-13T00:00:00Z',serverReceivedAt:'2026-11-13T00:00:01Z'}
 const second={...punch,punchId:'second',eventType:'CHECK_OUT',latitude:31,clientOccurredAt:'2026-11-13T01:00:00Z',serverReceivedAt:'2026-11-13T01:00:01Z'}
 const day={date:'2026-11-13',id:'today',status:'ACTIVE'}
 Object.assign(f.trackResult,parse({punches:[punch,second]}))
 f.hooks.show();await settle();f.calls[0].resolve(day);await settle()
 const label='东城店附近，距门店约 12 米'
 f.addressCalls[0]([
   {key:'punch-0',punchId:'second',address:'历史门牌',source:'HISTORY',status:'RESOLVED'},
   {key:'punch-1',punchId:'first',address:label,source:'STORE_NEARBY',distanceMeters:12,status:'RESOLVED'}
 ]);await settle()
 const [a,b]=f.view.track.value.events
 assert.equal(f.view.eventAddress(a),label+'（仅供定位参考）')
 assert.equal(a.address,label);assert.equal(a.resolvedAddress.distanceMeters,12)
 assert.equal(a.clientOccurredAt,punch.clientOccurredAt);assert.equal(a.sortTime,punch.serverReceivedAt)
 assert.deepEqual([a.latitude,a.longitude,a.kind,a.captureId],[30,120,'start',''])
 assert.equal(f.view.track.value.markers[0].latitude,30)
 assert.equal(f.view.eventAddress(b),'历史门牌')
 f.hooks.hide();Object.assign(f.trackResult,parse({punches:[second,punch]}))
 f.hooks.show();await settle();f.calls[1].resolve(day);await settle()
 assert.equal(f.addressCalls.length,1)
 const reloaded=f.view.track.value.events[0]
 assert.equal(reloaded.key,'punch-1')
 assert.equal(f.view.eventAddress(reloaded),label+'（仅供定位参考）')
})
test('an old punch response cannot replace another event at the same index, even when only the device time changes',async t=>{
 const f=pageFixture(t)
 f.session.permissions.push('sales:track:own:read');await nextTick()
 const day={date:'2026-11-13',id:'today',status:'ACTIVE'}
 const sample={key:'punch-0',punchId:'one',kind:'start',latitude:30,longitude:120,sortTime:'server',clientOccurredAt:'device1',address:'地址加载中…'}
 f.trackResult.events=[sample]
 f.hooks.show();await settle();f.calls[0].resolve(day);await settle()
 async function refresh(change) {
   Object.assign(sample,change)
   const pending=f.live();await settle();f.calls.at(-1).resolve(day);await pending
 }
 await refresh({punchId:'two'})
 f.addressCalls[0]([{key:'punch-0',punchId:'one',status:'RESOLVED',address:'应忽略'}])
 f.addressCalls[1]([{key:'punch-0',punchId:'one',status:'RESOLVED',address:'错误的同下标记录'}])
 await settle()
 assert.equal(f.view.track.value.events[0].address,'地址暂未解析')
 await refresh({clientOccurredAt:'device2'})
 await refresh({clientOccurredAt:'device3'})
 f.addressCalls[3]([{key:'punch-0',punchId:'two',status:'RESOLVED',address:'正确地址',source:'AMAP'}])
 f.addressCalls[2]([{key:'punch-0',punchId:'two',status:'RESOLVED',address:'旧时间的地址',source:'AMAP'}])
 await settle()
 assert.equal(f.view.eventAddress(f.view.track.value.events[0]),'正确地址')
 f.trackResult.events.push({...sample,key:'punch-1',punchId:'three',kind:'end',address:'地址加载中…'})
 await refresh({})
 f.addressCalls[4](new Error('503'));await settle()
 assert.equal(f.view.track.value.events[0].address,'正确地址')
 assert.equal(f.view.track.value.events[1].address,'地址暂未解析')
 assert.equal(f.view.addressError.value,'打卡地址暂未加载')
})
test('legacy punch responses stay usable without accepting empty or unsuccessful addresses', async()=>{
 const data=[{key:'punch-0',status:'RESOLVED',address:'真实门牌'},
   {key:'punch-1',status:'RESOLVED',address:' ',source:'STORE_NEARBY',distanceMeters:0},
   {key:'punch-2',status:'UNAVAILABLE',address:'不可信的地址'},
   {key:'punch-3',status:'NO_LOCATION'}]
 const result=await fieldworkService(async()=>object({data})).readPunchAddresses('2026-11-13')
 assert.deepEqual(Array.from(result,r=>[r.address,r.resolved,r.source,r.punchId,r.distanceMeters]),[
   ['真实门牌',true,'','',null],['地址暂未解析',false,'','',null],
   ['地址暂未解析',false,'','',null],['未记录打卡位置',false,'','',null]])
})
test('cancelled captures never take a number, contribute dwell, or create a marker', () => {
 const result=parse({visits:[
  {visitId:'cancelled',status:'CANCELLED',checkedInAt:'2026-11-17T01:00:00Z',dwellMinutes:500,latitude:30,longitude:120},
  {visitId:'real',status:'CHECKED_OUT',checkedInAt:'2026-11-17T02:00:00Z',dwellMinutes:20,latitude:31,longitude:121}
 ]});assert.deepEqual(Array.from(result.events,e=>[e.key,e.sequence]),[['real',1]]);assert.equal(result.dwellMinutes,20);assert.equal(result.markers.length,1);assert.equal(result.available,false);assert.equal(result.lines.length,0)
})
test('selected segments keep server gaps and never use store coordinates as route evidence', () => {
 const result=parse({visits:[
  {visitId:'a',checkedInAt:'2026-11-17T00:50:00Z',checkedOutAt:'2026-11-17T01:00:00Z',latitude:30,longitude:120},
  {visitId:'b',checkedInAt:'2026-11-17T01:20:00Z',latitude:31,longitude:121}],
  legs:[{points:[{latitude:30,longitude:120,clientOccurredAt:'2026-11-17T00:59:00Z'},{latitude:30.01,longitude:120,clientOccurredAt:'2026-11-17T01:01:00Z'},{latitude:30.02,longitude:120,clientOccurredAt:'2026-11-17T01:02:00Z'}]},
        {points:[{latitude:30.03,longitude:120,clientOccurredAt:'2026-11-17T01:18:00Z'},{latitude:30.04,longitude:120,clientOccurredAt:'2026-11-17T01:19:00Z'}]}],
  segments:[{fromVisitId:'a',toVisitId:'b',distanceSource:'OBSERVED_ESTIMATE',distanceMeters:1234}]});
 assert.equal(result.segments.length,1);assert.equal(result.segments[0].lines.length,2);assert.equal(result.segments[0].points.length,4);assert.equal(result.segments[0].distance,'1.2 km');assert.equal(result.segments[0].points[0].latitude,30.01)
})


test('live track refresh preserves map selection and hydrated addresses while updating the route',async t=>{
 const f=pageFixture(t);f.session.permissions.push('sales:track:own:read');await nextTick()
 f.trackResult.events=[{key:'punch-0',sortTime:'start',kind:'start',latitude:30,longitude:120,address:'地址加载中…'}]
 f.hooks.show();await settle();f.calls[0].resolve({id:'day',status:'ACTIVE'});await settle()
 f.addressCalls[0]([{key:'punch-0',status:'RESOLVED',address:'已解析地址'}]);await settle()
 f.view.mapFullscreen.value=true;f.view.selected.value='punch-0'
 const before=f.view.workDuration.value;f.advance(60000)
 Array.from(f.timers.values()).find(t=>t.delay===15000).fn()
 assert.notEqual(f.view.workDuration.value,before)
 f.trackResult.distance='2.1'
 f.trackResult.events.push({key:'visit-1',kind:'visit',latitude:31,longitude:121,address:'门店'})
 const pending=f.live();await settle();assert.equal(f.calls.length,2)
 f.calls[1].resolve({id:'day',status:'ACTIVE'});await pending
 assert.equal(f.view.track.value.distance,'2.1');assert.equal(f.view.mapFullscreen.value,true)
 assert.equal(f.view.selected.value,'punch-0');assert.equal(f.view.track.value.events[0].address,'已解析地址')
 assert.equal(f.addressCalls.length,1)
 f.trackResult.events[0].longitude=121
 const changed=f.live();await settle();f.calls[2].resolve({id:'day',status:'ACTIVE'});await changed
 assert.equal(f.addressCalls.length,2)
 assert.equal(f.view.track.value.events[0].address,'地址加载中…')
})
test('a track without located punches never asks the server to resolve addresses',async t=>{
 const f=pageFixture(t);f.session.permissions.push('sales:track:own:read');await nextTick()
 f.trackResult.events=[{key:'punch-0',kind:'start',latitude:null,longitude:null,address:'未记录打卡位置'},
   {key:'visit-1',kind:'visit',latitude:31,longitude:121,address:'门店'}]
 f.hooks.show();await settle();f.calls[0].resolve({id:'day',status:'ACTIVE'});await settle()
 assert.equal(f.addressCalls.length,0)
 assert.equal(f.view.track.value.events[0].address,'未记录打卡位置')
})
test('live refresh stops when hidden and never installs a late response',async t=>{
 const f=pageFixture(t);f.session.permissions.push('sales:track:own:read');await nextTick()
 f.hooks.show();await settle();f.calls[0].resolve({id:'day',status:'ACTIVE'});await settle()
 const pending=f.live();await settle();f.hooks.hide();assert.equal(f.timers.size,0)
 f.calls[1].resolve({id:'late',status:'FINISHED'});await pending
 assert.equal(f.view.day.value.id,'day');await f.live();assert.equal(f.calls.length,2)
})
test('finished days do not poll and failed live reads retain the last route',async t=>{
 const f=pageFixture(t);f.hooks.show();await settle();f.calls[0].resolve({id:'day',status:'FINISHED'});await settle()
 await f.live();assert.equal(f.calls.length,1)
 f.view.day.value={id:'day',status:'ACTIVE'};f.view.track.value={points:[],distance:'1.3'}
 const pending=f.live();await settle();f.calls[1].reject(Error('离线'));await pending
 assert.equal(f.view.track.value.distance,'1.3');assert.match(f.view.error.value,/上次记录.*离线/)
})


test('a slow review-case query does not block track rendering and its late failure stays separate', async t => {
  let rejectCases
  const f = pageFixture(t, () => new Promise((_resolve, reject) => { rejectCases = reject }))
  f.session.permissions.push('sales:track:own:read')
  f.hooks.show(); await settle()
  f.calls.at(-1).resolve({ id: 'day', status: 'ACTIVE', periods: [] })
  await settle()
  assert.equal(f.view.loading.value, false)
  assert.equal(f.view.track.value.distance, '1.3')
  rejectCases(new Error('review temporarily unavailable')); await settle()
  assert.equal(f.view.error.value, '')
  assert.equal(f.view.track.value.distance, '1.3')
})

test('repeated forward and reverse edges render once without joining separate legs', () => {
  const a = {latitude:39,longitude:116,time:0}, b = {latitude:39.001,longitude:116,time:60}, c = {latitude:40,longitude:117,time:180}, d = {latitude:40.001,longitude:117,time:240}
  const style = {color:'#c64c1c',width:4,arrow:true}
  const routes = [{...style,points:[a,b,a,b]},{...style,points:[c,d]}]
  const drawn = parse(routes, true)
  assert.equal(drawn.length, 2); assert.deepEqual(Array.from(drawn[0].points), [a,b]); assert.deepEqual(Array.from(drawn[1].points), [c,d])
  assert.equal(routes[0].points.length, 4)
})

test('server reference geometry stays dashed on all platforms and never enters measured mileage or travel segments', () => {
 const a={longitude:116,latitude:40,clientOccurredAt:'2026-12-02T01:00:00Z'}
 const b={longitude:116.01,latitude:40,clientOccurredAt:'2026-12-02T01:05:00Z'}
 const result=parse({ references:[{points:[a,b]}], totalDistanceMeters:123, distanceAvailable:true })
 assert.equal(result.distanceMeters,123); assert.equal(result.referenceCount,1)
 assert.equal(result.lines[0].dotted,true); assert.equal(result.lines[0].arrow,false)
 assert.equal(result.points.length,2); assert.equal(result.segments.length,0)
 const rendered=parse(result.lines,true)
 assert.equal(rendered[0].dotted,true)
})
test('store-to-store straight mileage is displayed even when no GPS route or previous checkout exists', () => {
 const visits=[{visitId:'a',storeName:'第一家',status:'CHECKED_IN',checkedInAt:'2026-12-02T01:00:00Z'},
 {visitId:'b',storeName:'第二家',status:'CHECKED_IN',checkedInAt:'2026-12-02T02:00:00Z'}]
 const result=parse({visits, segments:[{fromSequence:1,toSequence:2,toVisitId:'b',straightDistanceMeters:111}]})
 assert.equal(result.storeDistance,'111 m'); assert.equal(result.available,false)
 assert.equal(result.events[1].storeLeg,'距第1家 · 直线 111 m')
 assert.equal(parse({visits,segments:[]}).storeDistance,'坐标不足')
 assert.equal(parse({visits:[visits[0]]}).storeDistance,'0 m')
})

test('ended or cutoff visits without a checkout time are never displayed as ongoing', () => {
 const result=parse({visits:[{visitId:'cutoff',checkedInAt:'2026-12-02T01:00:00Z',checkedOutAt:null,reviewStatus:'PENDING_REVIEW'},{visitId:'active',checkedInAt:'2026-12-03T01:00:00Z',checkedOutAt:null,reviewStatus:'IN_PROGRESS'}]})
 assert.match(result.events[0].timeRange,/未记录$/);assert.match(result.events[1].timeRange,/进行中$/)
})

test('day overview keeps the first sign-in and final sign-out; grouped visits retain both actual action positions', () => {
  const time = i => new Date(Date.UTC(2026,11,2,1,i)).toISOString()
  const punch = (eventType,i) => ({eventType,clientOccurredAt:time(i),longitude:116,latitude:40})
  const visit = (id,i) => ({visitId:id,storeName:'测试店',checkedInAt:time(i),longitude:116.001,latitude:40,
    actions:[{type:'CHECK_IN',occurredAt:time(i),longitude:116.002,latitude:40,distanceMeters:85},
            {type:'CHECK_OUT',occurredAt:time(i+1),longitude:116.003,latitude:40,distanceMeters:171},
            {type:'CHECK_OUT',occurredAt:time(i+1),longitude:null,latitude:null}]})
  const data={punches:[punch('CHECK_IN',0),punch('CHECK_OUT',2),punch('CHECK_IN',3),punch('CHECK_OUT',9)],
    visits:[visit('first',4),visit('second',6)]}
  const track=parse(data)
  assert.deepEqual(Array.from(track.markers,m=>m.kind),['start','visit','end'])
  assert.deepEqual(Array.from(track.markers[1].sequences),[1,2])
  const event=track.events.find(e=>e.key==='first')
  assert.deepEqual(Array.from(event.actions,a=>[a.kind,a.point.longitude,a.detail]),
    [['arrival',116.002,'01:04 · 距店 85 米'],['departure',116.003,'01:05 · 距店 171 米']])
  assert.equal(track.events.filter(e=>e.kind!=='visit').length,4)
  const path=[{latitude:40,longitude:116},{latitude:40,longitude:116.01},{latitude:40,longitude:116.01},{latitude:40,longitude:116.02}]
  assert.equal(parse([{color:'#d32638',width:8,arrow:true,points:path}],true).length,1)
})

test('fieldwork distinguishes weak location from pending uploads and keeps live status off past days', async t => {
  const f=pageFixture(t)
  f.session.permissions.push('sales:track:own:read');await nextTick()
  f.cached.day={id:'today',date:'2026-11-13',status:'ACTIVE'}
  f.view.day.value=f.cached.day
  f.capture.waitingForFix=true;f.local.pendingPoints=3;f.local.message='轨迹待同步'
  assert.match(f.view.routeNotice.value,/等待精确定位.*3 个点，待同步/)
  f.capture.waitingForFix=false
  assert.equal(f.view.routeNotice.value,'已保存 3 个点，待同步')
  f.local.expired.previous=2
  assert.doesNotMatch(f.view.routeNotice.value,/过补传时限/)
  f.view.day.value={id:'previous',date:'2026-11-12',status:'FINISHED'}
  assert.equal(f.view.routeNotice.value,'2 个轨迹点已过补传时限，原记录已保留在本机')
  assert.doesNotMatch(f.view.routeNotice.value,/待同步|等待精确定位/)
})
