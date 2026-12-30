const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), ts = require('typescript'), vm = require('node:vm')
function fixture(platform = 'APP', permission = true, enabled = true) {
  let now = 100000, legacyRequests = 0
  const indoor = [], requests = [], stopped = [], accepted = [], failures = [], summaries = []
  const active = [true]
  const source = fs.readFileSync('app/services/location.uts', 'utf8').split('\n').filter(line => {
    const directive = line.match(/^\s*\/\/ #(ifdef|ifndef) (.+)$/)
    if (directive) { const match = directive[2].split('||').some(v => ['APP', platform].includes(v.trim())); active.push(active.at(-1) && (directive[1] === 'ifdef' ? match : !match)); return false }
    if (/^\s*\/\/ #endif/.test(line)) { active.pop(); return false }
    return active.at(-1)
  }).join('\n')
  const native = { recentAccurateGps: () => native.history ?? null, routeDistance: (a,b,x,y) => Math.hypot(a-x,b-y)*111000, systemLocationEnabled: () => enabled, startIndoorLocation:(key,point)=>indoor.push(point), startFreshLocation: (key, point, fail) => requests.push({ key, point, fail }), stopFreshLocation: key => stopped.push(key), recentBackgroundLocation: () => ({ longitude: 113.616995, latitude: 23.285770, accuracy: 30, observedAt: now - 1000 }) }
  const context = { exports: {}, require: () => native, Date: { now: () => now }, setTimeout, clearTimeout, uni: { getLocation: () => legacyRequests++, requestSystemPermission: o => o.success({grantedList: permission ? o.permissions : []}), getSystemSetting: () => ({ locationEnabled: enabled }), getAppAuthorizeSetting: () => ({ locationAuthorized: 'authorized' }) } }
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, context)
  return { native, indoor, requests, stopped, accepted, failures, summaries, advance: ms => now += ms, legacyRequests: () => legacyRequests, request: (maximum = 50, useIndoor = false, preferGps = false) => context.exports.requestDeviceLocation(p => accepted.push(p), m => failures.push(m), 3000, maximum, data => summaries.push(data),0,useIndoor,preferGps), sample: (i, age = 0, accuracy = 30) => requests[i].point(113.617138, 23.286655, accuracy, now - age) }
}
test('an action waits for a new native sample and never accepts the shared or OS cache', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(); f.request()
  assert.equal(f.legacyRequests(), 0); assert.equal(f.accepted.length, 0); assert.equal(f.requests.length, 1)
  f.sample(0, 1000); assert.equal(f.accepted.length, 0)
  f.advance(50); f.sample(0)
  assert.equal(f.accepted[0].observedAt, 100050); assert.equal(f.accepted[0].requestedAt, 100000)
  assert.deepEqual(f.stopped, [f.requests[0].key])
  f.advance(50); f.sample(0); assert.equal(f.accepted.length, 1)
})
test('unknown, inaccurate, future and delayed samples cannot satisfy a fresh request', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  for (const maximum of [50, 100]) {
    const f = fixture(); f.request(maximum)
    f.sample(0, 0, 0); f.sample(0, 0, NaN); f.sample(0, 0, maximum + 1); f.sample(0, -1000)
    f.advance(12000); f.sample(0, 11000)
    assert.equal(f.accepted.length, 0)
    f.sample(0, 0, maximum); assert.equal(f.accepted.length, 1)
  }
})
test('timeout stops only its request and never falls back to an old position', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(); f.request(); context.mock.timers.tick(15000)
  assert.equal(f.accepted.length, 0); assert.match(f.failures[0], /定位超时/)
  assert.deepEqual(f.stopped, [f.requests[0].key])
  f.sample(0); assert.equal(f.accepted.length, 0)
})
test('a timed-out work fix reports one safe reason and candidate count without raw coordinates', context => {
  context.mock.timers.enable({apis:['setTimeout']})
  for (const reason of ['TIMEOUT','STALE_FIX','ACCURACY','LOCATION_UNAVAILABLE']) {
    const f=fixture();f.request(50)
    if(reason==='STALE_FIX') { f.sample(0,6000); f.sample(0,1000) }
    if(reason==='ACCURACY') { f.sample(0,0,111); f.advance(50);f.sample(0,0,70);f.sample(0,1000) }
    if(reason==='LOCATION_UNAVAILABLE') f.sample(0,-1000)
    f.advance(15000);context.mock.timers.tick(15000)
    const [report]=f.summaries
    assert.equal(report.reason,reason);assert.equal(f.summaries.length,1);assert.equal(f.accepted.length,0)
    assert.deepEqual(Object.keys(report).sort(),['accuracyMeters','count','durationMs','reason','requestedAt','sampledAt'])
    assert.equal(report.count,({TIMEOUT:0,STALE_FIX:2,ACCURACY:3,LOCATION_UNAVAILABLE:1})[reason])
    if(reason==='STALE_FIX') assert.equal(report.sampledAt,99000)
    if(reason==='ACCURACY') {assert.match(f.failures[0],/精度约 70 米，要求 50 米以内/);assert.equal(report.accuracyMeters,70);assert.equal(report.sampledAt,100050)}
    f.sample(0);assert.equal(f.summaries.length,1)
  }
  const good=fixture();good.request(50);good.sample(0,1000);good.sample(0);context.mock.timers.tick(15000)
  assert.equal(good.summaries.length,0);assert.equal(good.accepted.length,1)
})
test('simultaneous actions each require their own post-request sample', context => {
  context.mock.timers.enable({ apis: ['setTimeout'] })
  const f = fixture(); f.request(); f.advance(1000); f.request()
  assert.notEqual(f.requests[0].key, f.requests[1].key)
  f.sample(1, 500); assert.equal(f.accepted.length, 0)
  f.sample(0, 500); assert.equal(f.accepted.length, 1)
  assert.deepEqual(f.stopped, [f.requests[0].key])
  f.advance(100); f.sample(1); assert.equal(f.accepted.length, 2)
})


test('denied precise permission cannot reuse a shared fix or start native collection', context => {
 context.mock.timers.enable({apis:['setTimeout']})
 for (const platform of ['APP-ANDROID','APP-HARMONY']) {
  const f=fixture(platform,false);f.request();assert.equal(f.requests.length,0);assert.equal(f.accepted.length,0);assert.match(f.failures[0],/精确|位置/)
 }
})
test('disabled system location and native failures stop without falling back to cache', context => {
 context.mock.timers.enable({apis:['setTimeout']})
 const disabled=fixture('APP',true,false);disabled.request();assert.equal(disabled.requests.length,0);assert.equal(disabled.accepted.length,0);assert.match(disabled.failures[0],/打开/)
 const f=fixture();f.request();f.requests[0].fail('定位权限已撤销');f.sample(0)
 assert.equal(f.accepted.length,0);assert.equal(f.failures.length,1);assert.equal(f.stopped.length,1)
})

test('Android indoor fallback preserves the SDK coordinate system and must pass the same freshness and accuracy checks', context => {
  context.mock.timers.enable({apis:['setTimeout']})
  const f=fixture('APP-ANDROID');f.request(50,true)
  const point=f.indoor[0];point(116,39,10,99999,'GCJ02');point(116,39,101,100000,'GCJ02')
  assert.equal(f.accepted.length,0)
  point(116,39,30,100000,'GCJ02');f.sample(0)
  assert.equal(f.accepted.length,1);assert.equal(f.accepted[0].coordinateSystem,'GCJ02')
  assert.equal(f.stopped.length,1)
})

test('Changsha visit waits for accurate GPS even when the first network result claims 30 m precision', t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const f = fixture('APP-ANDROID'); f.request(200,true,true)
  f.requests[0].point(113,28.00345,30,100000,false)
  f.indoor[0](113,28.00345,18,100000,'GCJ02')
  assert.equal(f.accepted.length,0)
  f.advance(740); f.requests[0].point(113,28.00031,24.18,100740,true)
  t.mock.timers.tick(3000)
  assert.equal(f.accepted.length,1)
  assert.equal(f.accepted[0].latitude,28.00031)
  assert.equal(f.accepted[0].gps,true)
})
test('a fresh conflicting network point is flagged and the old GPS reference is never submitted',t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const f=fixture('APP-ANDROID');f.request(200,false,true)
  f.native.history={latitude:28,longitude:113,observedAt:99000,accuracy:9}
  f.requests[0].point(113,28.00345,30,100000,false)
  t.mock.timers.tick(2200)
  assert.equal(f.accepted.length,1)
  assert.equal(f.accepted[0].latitude,28.00345)
  assert.equal(f.accepted[0].conflict,true)
})

test('AMap GPS keeps its coordinate system and has priority over a nominally more precise network sample', t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const f=fixture('APP-ANDROID');f.request(100,true,true)
  f.requests[0].point(113,28.00345,10,100000,false)
  f.indoor[0](113,28,20,100000,'GCJ02',true)
  assert.equal(f.accepted.length,1); assert.equal(f.accepted[0].coordinateSystem,'GCJ02')
  assert.equal(f.accepted[0].gps,true)
})

test('Android indoor Kotlin bridge enforces monotonic or real fix.time freshness and never fakes callback wall time', () => {
  const kt = fs.readFileSync('app/uni_modules/rigour-location-service/utssdk/app-android/FreshIndoorLocation.kt', 'utf8')
  assert.match(kt, /SystemClock\.elapsedRealtimeNanos\(\)/)
  assert.match(kt, /MAX_SAMPLE_AGE_MS\s*=\s*10_000L/)
  assert.match(kt, /fixTimeMs <= 0L \|\| fixTimeMs > nowWallMs \|\| fixTimeMs < startedWallMs/)
  assert.doesNotMatch(kt, /val observedAt = System\.currentTimeMillis\(\)/)
})
