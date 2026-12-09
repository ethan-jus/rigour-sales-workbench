const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript'),vm=require('node:vm')
function androidSource(source){return source.replace(/\/\/ #ifdef APP-HARMONY[\s\S]*?\/\/ #endif/g,'').replace(/\/\/ #ifdef APP-IOS[\s\S]*?\/\/ #endif/g,'').replace(/\/\/ #ifndef APP-ANDROID[\s\S]*?\/\/ #endif/g,'')}
function fixture(){
 let now=100000,starts=0,stops=0,onPoint=null,idle=false
 const native={startNativeLocation:f=>{starts++;onPoint=f},stopNativeLocation:()=>{onPoint=null;stops++},setNativeFieldMotion:()=>{},setNativeLocationIdle:value=>{idle=value}}
 const ctx={exports:{},Date:{now:()=>now},Promise,Map,Array,Error,require:()=>native}
 const source=androidSource(fs.readFileSync('app/services/background-location.uts','utf8'))
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
 return{api:ctx.exports,raw:(time,lat=40,lon=116)=>onPoint?.(lon,lat,8,time,true,-1),advance:ms=>now+=ms,starts:()=>starts,stops:()=>stops,idle:()=>idle,networkStops:()=>stops,networkPoint:()=>onPoint?.(116,40,40,now,false),start:()=>{},point:()=>onPoint?.(116,40,8,now,true)}
}
test('two consumers share a native subscription; ending a visit does not stop workday tracking',async()=>{const f=fixture();let work=0,visit=0;const a=f.api.acquireBackgroundLocation('work',()=>work++,()=>{}),b=f.api.acquireBackgroundLocation('visit',()=>visit++,()=>{});assert.equal(f.starts(),1);f.start();await Promise.all([a,b]);f.point();assert.equal(work,1);assert.equal(visit,1);f.api.releaseBackgroundLocation('visit');assert.equal(f.stops(),0);f.advance(1000);f.point();assert.equal(work,2);assert.equal(visit,1);f.api.releaseBackgroundLocation('work');assert.equal(f.stops(),1)})
test('sign-out before start completion releases the subscription',async()=>{const f=fixture();const p=f.api.acquireBackgroundLocation('work',()=>{throw Error('late point')},()=>{});f.api.releaseBackgroundLocation('work');f.start();await p;assert.equal(f.stops(),1);f.point()})

test('network fixes reach the same consumers when GPS is silent and stop with the last consumer',async()=>{const f=fixture();let received=0;const p=f.api.acquireBackgroundLocation('work',point=>{assert.equal(point.accuracy,40);received++},()=>{});f.start();await p;f.networkPoint();assert.equal(received,1);f.api.releaseBackgroundLocation('work');assert.equal(f.networkStops(),1);f.networkPoint();assert.equal(received,1)})

test('active departure tracking keeps the shared GPS at normal cadence',async()=>{
 const f=fixture()
 await f.api.acquireBackgroundLocation('fieldwork',()=>{},()=>{})
 f.api.setFieldworkLocationIdle(true)
 assert.equal(f.idle(),true)
 await f.api.acquireBackgroundLocation('departure',()=>{},()=>{})
 assert.equal(f.idle(),false)
 f.api.releaseBackgroundLocation('departure')
 assert.equal(f.idle(),true)
 assert.equal(f.starts(),1)
})

function nativeFixture(){
  let current=null,removed=0,now=120000000000,service=0,deviceMotion=-1
  const intervals=[], timers=new Map(), enabled=new Set(['gps','network'])
  let failProvider=''
  class Handler {
    postDelayed(task,delay){timers.set(task,now/1e6+delay);return true}
    removeCallbacks(task){timers.delete(task)}
  }
  function runDue(){for(const [task,due] of Array.from(timers))if(due<=now/1e6){timers.delete(task);task.run()}}
  const manager={getAllProviders:()=>({contains:key=>enabled.has(key)}),isProviderEnabled:key=>enabled.has(key),requestLocationUpdates:(provider,interval,_distance,listener)=>{intervals.push([provider,interval]);if(provider===failProvider)throw Error(provider);current=listener},removeUpdates:()=>removed++}
  const modules={'android.os.Handler':Handler,'java.lang.Runnable':class{},'android.content.Context':{LOCATION_SERVICE:'location'},'android.location.LocationManager':{NETWORK_PROVIDER:'network',GPS_PROVIDER:'gps',FUSED_PROVIDER:'fused'},'android.location.LocationListener':class{},'android.os.Looper':{getMainLooper:()=>null},'android.os.SystemClock':{elapsedRealtimeNanos:()=>now,elapsedRealtime:()=>now/1e6},'android.os.Build':{VERSION:{SDK_INT:33}}}
  const motion={exports:{}}
  vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/services/track-motion.uts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,motion)
  const context={exports:{},Date:{now:()=>1700000000000+now/1e6},require:n=>n.includes('rigour-location-service')?{startFieldLocationService:()=>service++,stopFieldLocationService:()=>service=0,readFieldMotion:()=>deviceMotion}:n==='./track-motion.uts'?motion.exports:{default:modules[n]},UTSAndroid:{getAppContext:()=>({getSystemService:()=>manager})},Number,Error}
  const source=fs.readFileSync('app/services/native-location.uts','utf8').replaceAll('0.0.toFloat()','0').replaceAll('.toDouble()','').replaceAll('.toLong()','').replace('onLocationChanged(locations: List<Location>)', 'onBatchLocationChanged(locations: List<Location>)')
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context)
  return{api:context.exports,listener:()=>current,removed:()=>removed,requests:()=>intervals.length,runDue,timers,enabled,service:()=>service,refuse:p=>{failProvider=p},intervals,setMotion:value=>{deviceMotion=value},point:(age=0,mock=false,accuracy=40,provider='network',speed=null,error=null)=>{const fix=now-age*1000000;return {getProvider:()=>provider,getTime:()=>1700000000000+fix/1e6,getElapsedRealtimeNanos:()=>fix,hasAccuracy:()=>accuracy>0,isFromMockProvider:()=>mock,getAccuracy:()=>accuracy,getLongitude:()=>116,getLatitude:()=>40,hasSpeed:()=>speed!=null,hasSpeedAccuracy:()=>error!=null,getSpeed:()=>speed,getSpeedAccuracyMetersPerSecond:()=>error}},advance:ms=>now+=ms*1000000}
}
test('network evidence rejects stale, duplicate, mock and accuracy-less fixes',()=>{const f=nativeFixture();let count=0;f.api.startNativeLocation(()=>count++);const listener=f.listener();listener.onLocationChanged(f.point(60001));listener.onLocationChanged(f.point(0,true));listener.onLocationChanged(f.point(0,false,0));assert.equal(count,0);listener.onLocationChanged(f.point());listener.onLocationChanged(f.point());assert.equal(count,1);f.advance(10000);listener.onLocationChanged(f.point());assert.equal(count,2)})
test('queued native callbacks cannot leak into a stopped or restarted subscription',()=>{const f=nativeFixture();let count=0;f.api.startNativeLocation(()=>count++);const old=f.listener();f.api.stopNativeLocation();old.onLocationChanged(f.point());assert.equal(count,0);f.api.startNativeLocation(()=>count++);old.onLocationChanged(f.point());f.listener().onLocationChanged(f.point());assert.equal(count,1);assert.equal(f.removed(),1)})

test('Android batch callback delivers fresh fixes through the same validation',()=>{const f=nativeFixture();let count=0;f.api.startNativeLocation(()=>count++);f.advance(2000);f.listener().onBatchLocationChanged([f.point(70000),f.point(1000),f.point()]);assert.equal(count,2)})

test('fresh precise GPS suppresses coarse network jumps but network resumes when GPS goes silent',async()=>{const f=fixture(),points=[];const p=f.api.acquireBackgroundLocation('work',x=>points.push(x),()=>{});f.start();await p;f.point();f.networkPoint();assert.deepEqual(points.map(x=>x.accuracy),[8]);f.advance(30001);f.networkPoint();assert.deepEqual(points.map(x=>x.accuracy),[8,40])})

test('GPS batch callbacks preserve original observation time and do not get deduplicated by network fixes',()=>{
 const f=nativeFixture(),points=[];f.api.startNativeLocation((...p)=>points.push(p));
 f.listener().onLocationChanged(f.point(0,false,40,'network'));
 f.listener().onBatchLocationChanged([f.point(0,false,8,'gps')]);
 assert.equal(points.length,2);assert.equal(points[1][4],true);assert.equal(points[1][3],f.point().getTime());assert.equal(f.requests(),2);
})

test('cadence changes replace the GPS request while keeping the listener and network request',()=>{
 const f=nativeFixture()
 f.api.startNativeLocation(()=>{})
 const listener=f.listener()
 f.api.setNativeLocationIdle(true)
 f.api.setNativeLocationIdle(true)
 f.api.setNativeLocationIdle(false)
 assert.equal(f.listener(),listener)
 assert.equal(f.removed(),0)
 assert.deepEqual(f.intervals,[['gps',1000],['network',10000],['gps',15000],['gps',1000]])
})

test('fresh accelerometer evidence complements GPS speed; older fixes never borrow current motion',()=>{
 const f=nativeFixture(), motions=[]
 f.api.startNativeLocation((_lng,_lat,_accuracy,_stamp,_gps,motion)=>motions.push(motion))
 f.setMotion(0)
 f.listener().onLocationChanged(f.point(0,false,9,'gps'))
 f.advance(5000)
 f.listener().onLocationChanged(f.point(3000,false,9,'gps'))
 f.advance(5000)
 f.listener().onLocationChanged(f.point(0,false,9,'gps',4,0.2))
 f.advance(5000); f.setMotion(1)
 f.listener().onLocationChanged(f.point(0,false,9,'gps',0.2,0.2))
 assert.deepEqual(motions,[0,-1,1,0])
})

test('delayed GPS batch keeps original work-session fixes and excludes pre-subscription samples',()=>{
 const f=nativeFixture(), times=[];f.api.startNativeLocation((_x,_y,_a,t)=>times.push(t))
 f.advance(180000)
 const fixes=[181000,150000,145000].map(age=>f.point(age,false,5,'gps'))
 f.listener().onBatchLocationChanged(fixes)
 assert.deepEqual(times,fixes.slice(1).map(p=>p.getTime()))
})

test('only subscribed consumers receive valid samples from their own work session', async () => {
 const f=fixture(), times=[]
 await f.api.acquireBackgroundLocation('fieldwork',p=>times.push(p.observedAt),()=>{})
 f.raw(101000); f.raw(100000,91); f.raw(100000); f.advance(65000); f.raw(100000)
 f.raw(110000); f.raw(115000); f.raw(112000)
 f.api.releaseBackgroundLocation('fieldwork'); f.advance(1000)
 await f.api.acquireBackgroundLocation('fieldwork',p=>times.push(p.observedAt),()=>{})
 f.raw(140000); f.point()
 assert.deepEqual(times,[100000,110000,115000,166000])
})

test('network callbacks cannot mask a missing GPS stream; the native timer renews only GPS', () => {
 const f=nativeFixture(), received=[]
 f.api.startNativeLocation((...point)=>received.push(point))
 const original=f.listener()
 for(let i=0;i<6;i++){f.advance(10000); original.onLocationChanged(f.point()); f.runDue()}
 assert.deepEqual(f.intervals,[['gps',1000],['network',10000],['gps',1000]])
 assert.equal(f.service(),1); assert.equal(f.removed(),0); assert.equal(f.listener(),original)
 const batch=[61000,55000,50000].map(age=>f.point(age,false,5,'gps'))
 original.onBatchLocationChanged(batch)
 assert.deepEqual(received.filter(p=>p[4]).map(p=>p[3]),batch.slice(1).map(p=>p.getTime()))
 f.api.stopNativeLocation(); assert.equal(f.timers.size,0); assert.equal(f.service(),0)
})

test('weak or disabled providers back off and the next valid GPS callback restores normal supervision', () => {
 const f=nativeFixture()
 f.api.startNativeLocation(()=>{})
 f.api.setNativeLocationIdle(true,true)
 const base=f.requests()
 f.enabled.delete('network');f.refuse('gps')
 f.advance(60_000); f.runDue(); assert.equal(f.requests(),base+1)
 f.advance(60_000); f.runDue(); assert.equal(f.requests(),base+1)
 f.refuse('');f.advance(60_000);f.runDue();assert.deepEqual(f.intervals.at(-1),['gps',5000])
 assert.equal(f.service(),1); assert.equal(f.removed(),0)
 f.listener().onLocationChanged(f.point(0,false,5,'gps'))
 const resumed=f.requests()
 f.advance(59_999); f.runDue(); assert.equal(f.requests(),resumed)
 f.advance(1);f.runDue();assert.equal(f.requests(),resumed+1)
})

test('stationary, delayed, and replayed GPS callbacks use delivery time only for stream health', () => {
 const f=nativeFixture();f.api.startNativeLocation(()=>{})
 f.advance(55_000); const valid=f.point(50_000,false,5,'gps')
 f.listener().onLocationChanged(valid); f.advance(5_000);f.runDue()
 assert.equal(f.requests(),2)
 f.advance(55_000);f.listener().onLocationChanged(valid);f.runDue()
 assert.deepEqual(f.intervals.slice(2),[['gps',1000],['network',10000]])
})

test('disabled location waits without re-registering or dismantling the session', () => {
 const f=nativeFixture();f.api.startNativeLocation(()=>{})
 f.enabled.clear();f.advance(60_000);f.runDue()
 assert.equal(f.requests(),2);assert.equal(f.service(),1)
 f.enabled.add('gps');f.listener().onProviderEnabled('gps');f.advance(60_000);f.runDue()
 assert.deepEqual(f.intervals.slice(2),[['gps',1000]])
})

test('a late batch reaches the workday but cannot belong to a newly started visit', async () => {
 const f=fixture(), work=[], visit=[]
 await f.api.acquireBackgroundLocation('fieldwork',p=>work.push(p.observedAt),()=>{})
 f.advance(45_000)
 await f.api.acquireBackgroundLocation('departure',p=>visit.push(p.observedAt),()=>{})
 f.raw(110_000); f.point()
 assert.deepEqual(work,[110_000,145_000]);assert.deepEqual(visit,[145_000])
})

test('releasing an iOS subscriber during startup cancels that session and fences its delayed callbacks', async () => {
 const registrations=[], visits=[];let stops=0,now=100_000
 const native={startFieldLocation:(point,ready,error)=>registrations.push({point,ready,error}),stopFieldLocation:()=>stops++}
 const ctx={exports:{},require:n=>n.includes('track-motion')?{motionForSpeed:()=>-1}:native,Date:{now:()=>now},Promise,Map}
 const source=fs.readFileSync('app/services/background-location.uts','utf8')
   .replace(/^[ \t]*\/\/ #(?:ifdef APP-ANDROID|ifdef APP-HARMONY|ifndef APP-ANDROID[^\n]*)\n[\s\S]*?^[ \t]*\/\/ #endif/gm,'')
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
 const first=ctx.exports.acquireBackgroundLocation('fieldwork',()=>{},()=>{})
 ctx.exports.releaseBackgroundLocation('fieldwork');now+=1000
 const second=ctx.exports.acquireBackgroundLocation('departure',p=>visits.push(p.observedAt),()=>{})
 assert.equal(stops,1);assert.equal(registrations.length,2)
 registrations[0].ready();registrations[0].point(116,40,5,now,-1,-1)
 registrations[1].ready();registrations[1].point(116,40,5,now,-1,-1)
 await Promise.all([first,second])
 assert.deepEqual(visits,[now]);ctx.exports.releaseBackgroundLocation('departure');assert.equal(stops,2)
})

test('fresh system fusion survives a fast GNSS wall clock and retains its original monotonic sample age', () => {
  const f = nativeFixture(), points = []
  f.enabled.add('fused')
  f.api.startNativeLocation((...point) => points.push(point))
  assert.deepEqual(f.intervals, [['gps',1000], ['network',10000], ['fused',1000]])
  f.advance(9000)
  const loc = f.point(4000,false,8,'fused')
  const observedAt = loc.getTime()
  loc.getTime = () => observedAt + 120000
  f.listener().onLocationChanged(loc)
  f.listener().onLocationChanged(loc)
  f.listener().onLocationChanged(f.point(12000,false,7,'gps'))
  assert.equal(points.length,1)
  assert.equal(points[0][3],observedAt)
  assert.equal(points[0][4],false)
  assert.equal(points[0][6],true)
  f.api.setNativeLocationIdle(true)
  assert.deepEqual(f.intervals.slice(-2),[['gps',15000],['fused',15000]])
})
