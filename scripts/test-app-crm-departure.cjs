const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript')
const test = require('node:test'), assert = require('node:assert/strict')
const coordinates = {}
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/services/field-coordinates.uts','utf8'),
  {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:coordinates})
test('local conversion agrees with integration reference points and rejects unusable samples',()=>{
 for (const [lng,lat,expectedLng,expectedLat] of [
   [116.397128,39.916527,116.403372,39.917931],
   [113.616995,23.285770,113.622081,23.282969],
   [113.617138,23.286655,113.622225,23.283855],
   [-122.419400,37.774900,-122.419400,37.774900],
   [-32.4956645,31.9182965,-32.495665,31.918297],
   [32.4956645,-31.9182965,32.495665,-31.918297],
   [-32.4956644999,31.9182964999,-32.495664,31.918296]
 ]) {
   const p=coordinates.gpsToMapPoint(lng,lat)
   assert.deepEqual([p.longitude,p.latitude],[expectedLng,expectedLat])
 }
 for (const pair of [[181,0],[0,-91],[Infinity,1],[1,NaN]]) assert.throws(()=>coordinates.gpsToMapPoint(...pair))
})
function object(value) {
  const result = { ...value }
  for (const [name, type] of [['getString','string'],['getNumber','number'],['getBoolean','boolean'],['getJSON','object']])
    Object.defineProperty(result,name,{value:key => typeof result[key] === type ? (type === 'object' ? object(result[key]) : result[key]) : null})
  return result
}
function fixture(storage = new Map(), normalize = coordinates.gpsToMapPoint) {
  let account='tenant:user', revision=1, now=100000, onPoint=null, accountChanged=null, permission='authorized', failCheckout=false, ended=false, remoteStatus=''
  const requests=[], calls=[], intervals=[]
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])) } static now() { return now } }
  const modules={
    './attendance.uts':{attendance:{serverOffset:0}},
    vue:{reactive:x=>x,watch:(_get,cb)=>{accountChanged=cb}},
    './field-coordinates.uts':coordinates,
    './crm.uts':{crmOwner:()=>account+':'+revision,crmId:()=> 'key',crmMessage:e=>e.message,crmObject:r=>object(r.data),
    normalizeFieldFix:async(longitude,latitude,coordinateSystem,accuracyMeters)=>{
      requests.push({url:'/sales/work/location/normalize',body:{longitude,latitude,coordinateSystem,accuracyMeters}})
      return object({...await normalize(longitude,latitude),accuracyMeters,source:'APP_NATIVE'})
    },crmCall:async(url,method,body)=>{
      requests.push({url,method,body})
      if(url.endsWith('/auto-departure-context')) return {data:{enabled:true,status:'CHECKED_IN',radiusMeters:500,maximumLocationAccuracyMeters:100,longitude:120.00466,latitude:29.997534}}
      if(url.endsWith('/auto-check-out')) { calls.push('checkout'); if(failCheckout) throw new Error('offline'); ended=true; return {data:{status:'CHECKED_OUT'}} }
      return {data:{status:remoteStatus || (ended?'CHECKED_OUT':'CHECKED_IN')}}
    }},
    './visit-workbench.uts':{rememberVisitReceipt:()=>calls.push('receipt'),visitRefresh:{revision:0}},
    './crm-media.uts':{crmMediaOwner:()=>account,crmEndingVisit:()=>false,crmFinishRecording:async()=>calls.push('stop'),crmCompleteRecording:()=>calls.push('queue')}
  }
  const uni={ onNetworkStatusChange:()=>{},getStorageSync:k=>storage.get(k)??'',setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k),
    onLocationChange:cb=>{onPoint=cb;return 1},offLocationChange:()=>{onPoint=null},onLocationChangeError:()=>2,offLocationChangeError:()=>{},
    startLocationUpdateBackground:o=>{calls.push('listen');o.success()},stopLocationUpdate:()=>calls.push('unlisten'),getAppAuthorizeSetting:()=>({locationAuthorized:permission}) }
  modules['./background-location.uts']={acquireBackgroundLocation:async(_key,point,error)=>{onPoint=point;calls.push('listen')},releaseBackgroundLocation:()=>{if(onPoint!=null)calls.push('unlisten');onPoint=null}}
  const source=fs.readFileSync('app/services/crm-departure.uts','utf8')
  const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
  const ctx={exports:{},require:n=>modules[n],uni,Date:Clock,Math,Number,Error,JSON:{parse:s=>object(JSON.parse(s)),stringify:JSON.stringify},setInterval:fn=>{intervals.push(fn);return intervals.length}}
  vm.runInNewContext(compiled,ctx)
  return {api:ctx.exports,requests,calls,storage,fail:value=>{failCheckout=value},remoteStatus:value=>{remoteStatus=value},permission:value=>{permission=value},switchAccount:()=>{account='tenant:other';revision++;accountChanged()},
    point:async(longitude,accuracy=20,advance=20000,gps=true)=>{now+=advance;onPoint?.({longitude,latitude:30,accuracy,gps,observedAt:now}); await new Promise(resolve=>setImmediate(resolve))},
    retry:async()=>{for(const fn of intervals)fn();await new Promise(resolve=>setImmediate(resolve))}}
}
test('departure ignores boundary jitter and poor accuracy, then stops before checkout and queues uploads',async()=>{
 const f=fixture();f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit')
 await f.point(120.0053,40); await f.point(120.02,200)
 assert.equal(f.calls.includes('stop'),false)
 await f.point(120.02); assert.equal(f.calls.includes('stop'),false)
 await f.point(120.02);await f.point(120.02);await f.point(120.02)
 assert.deepEqual(f.calls.slice(-4),['stop','checkout','queue','receipt'])
 assert.ok(f.calls.indexOf('stop')<f.calls.indexOf('checkout'))
 assert.equal(f.api.crmDeparture.completedRevision,1)
 assert.equal(f.requests.find(r=>r.url.endsWith('/auto-check-out')).body.location.source,'APP_NATIVE')
})
test('only the final eligible departure sample is verified, using its original WGS84 fix',async()=>{
 const f=fixture();f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit')
 const verification=()=>f.requests.filter(r=>r.url.endsWith('/normalize'))
 for(let i=0;i<8;i++) await f.point(120)
 for(let i=0;i<3;i++) await f.point(120.012)
 assert.equal(verification().length,0)
 await f.point(120.021,17)
 assert.deepEqual(verification().map(r=>r.body),[{longitude:120.021,latitude:30,accuracyMeters:17,coordinateSystem:'WGS84'}])
 const checkout=f.requests.find(r=>r.url.endsWith('/auto-check-out'))
 assert.equal(checkout.body.location.longitude,coordinates.gpsToMapPoint(120.021,30).longitude)
 assert.equal(checkout.body.location.accuracyMeters,17)
})
test('a failed, stale or contradictory server verification does not stop recording',async()=>{
 for (const normalize of [()=>{throw Error('503')},()=>coordinates.gpsToMapPoint(120,30)]) {
  const f=fixture(new Map(),normalize); f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit')
  for(let i=0;i<5;i++)await f.point(120.02)
  assert.ok(f.requests.some(r=>r.url.endsWith('/normalize')))
  assert.ok(!f.calls.includes('stop')&&!f.calls.includes('checkout'))
 }
 let resolve
 const f=fixture(new Map(),()=>new Promise(done=>{resolve=done}))
 f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit')
 for(let i=0;i<4;i++)await f.point(120.012)
 await f.point(120.02,20,31000)
 resolve(coordinates.gpsToMapPoint(120.012,30));await new Promise(done=>setImmediate(done))
 assert.ok(!f.calls.includes('stop')&&!f.calls.includes('checkout'))
})
test('failed automatic checkout survives restart with the same body and owner',async()=>{
 const f=fixture();f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit');f.fail(true)
 for(let i=0;i<5;i++) await f.point(120.02)
 const first=f.requests.find(r=>r.url.endsWith('/auto-check-out')).body
 const next=fixture(f.storage);next.api.startCrmDeparture();await next.api.resumeCrmDeparture()
 assert.equal(JSON.stringify(next.requests.find(r=>r.url.endsWith('/auto-check-out')).body),JSON.stringify(first))
 assert.equal(next.api.crmDeparture.completedRevision,1)
})
test('switching accounts removes active location listeners without completing another user visit',async()=>{
 const f=fixture();f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit');await f.point(120.02);f.switchAccount();await f.point(120.02)
 assert.equal(f.calls.includes('checkout'),false)
 assert.ok(f.calls.includes('unlisten'))
})
test('cold resume does not request location without prior permission',async()=>{
 const f=fixture();await f.api.ensureCrmDeparture('visit')
 const next=fixture(f.storage);next.permission('denied');await next.api.resumeCrmDeparture()
 assert.equal(next.calls.includes('listen'),false)
})

test('active visit reuses its subscription on a server refresh without a workday collector',async()=>{
 const f=fixture();f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit');await f.retry();assert.equal(f.calls.filter(call=>call==='listen').length,1);assert.equal(f.calls.includes('unlisten'),false)
})

test('a pending offline departure stops retrying after the server closes the workday',async()=>{
 const f=fixture();f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit');f.fail(true)
 for(let i=0;i<5;i++) await f.point(120.02)
 const attempts=f.calls.filter(c=>c==='checkout').length
 f.remoteStatus('PENDING_REVIEW');await f.retry();await f.retry()
 assert.equal(f.calls.filter(c=>c==='checkout').length,attempts)
 assert.equal(f.api.crmDeparture.completedRevision,1)
 assert.ok(f.calls.includes('queue'))
 assert.equal(f.storage.size,0)
 assert.equal(f.calls.includes('receipt'),false)
})

test('a brief GPS excursion, a network-only fix or an implausible jump cannot stop recording',async()=>{
 const f=fixture();f.api.startCrmDeparture();await f.api.ensureCrmDeparture('visit')
 await f.point(120);await f.point(120.009);await f.point(120.009,20,23000);await f.point(120,20,5000)
 for(let i=0;i<5;i++) await f.point(120.3)
 for(let i=0;i<5;i++) await f.point(120.01,20,20000,false)
 assert.equal(f.calls.includes('stop'),false)
})
