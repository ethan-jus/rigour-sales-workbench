const test=require('node:test'), assert=require('node:assert/strict'), fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
const {reactive,watch,nextTick}=require('vue')
const drain=async()=>{for(let i=0;i<8;i++)await new Promise(setImmediate)}
function loadService(name, modules={}) {
 const context={exports:{},require:n=>modules[n]}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(__dirname+'/../app/services/'+name+'.uts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context)
 return context.exports
}
const motion = loadService('track-motion')
const fieldwork = loadService('fieldwork', {'./track-motion.uts':motion})
function wrap(x){if(x==null||typeof x!=='object')return x;if(Array.isArray(x))return x.map(wrap);const o=Object.fromEntries(Object.entries(x).map(([k,v])=>[k,wrap(v)]));for(const [n,t]of[['getString','string'],['getNumber','number'],['getBoolean','boolean'],['getJSON','object']])Object.defineProperty(o,n,{value:k=>typeof o[k]===t?o[k]:null});Object.defineProperty(o,'getArray',{value:k=>Array.isArray(o[k])?o[k]:null});return o}
const pending = (store, owner = 'one') => (store.get(owner+'|track:queue')?.batchIds ?? []).map(id => store.get(owner+'|track:batch:'+id))
function platformSource(name, platform) {
 const active=[true], lines=fs.readFileSync(__dirname+'/../app/services/'+name+'.uts','utf8').split('\n')
 return lines.filter(line=>{
   const condition=line.match(/^\s*\/\/ #(ifdef|ifndef) (.+)$/)
   if(condition){const enabled=condition[2].split(' || ').some(x=>x===platform||x==='APP');active.push(active.at(-1) && (condition[1]==='ifdef'?enabled:!enabled));return false}
   if(/^\s*\/\/ #endif/.test(line)){active.pop();return false}
   return active.at(-1)
 }).join('\n')
}
function fixture(storage=new Map(), platform="APP-ANDROID", io={}) {
 let refuseIndex=false
 let now=Date.parse('2026-11-12T02:00:00Z'), listener=null, errorListener=null, tick=null, stops=0, starts=0,id=0,network=true,ack=true,held=null
 const session=reactive({authenticated:true,userId:'one'}),owner=()=>session.authenticated?session.userId:'',scope=()=>session.userId
 const attendance=reactive({day:{id:'day',sessionId:'first',status:'ACTIVE',periods:[],checkedInAt:new Date(now-1000).toISOString()},pending:false,busy:false,serverOffset:0,captureUntil:now+3600000,sampleIntervalSeconds:60,uploadIntervalSeconds:60,offlineDeadline:120,locationEnabled:true})
 class Clock extends Date {static now(){return now}}
 const permissions=new Set(['sales:context:read','sales:location:write','sales:track:own:read'])
 const writes=[], modules={vue:{reactive,watch},'./attendance.uts':{attendance,refreshAttendance:async()=>{if(!network)throw Error('网络连接失败，请重试');return attendance.day}},'./session.uts':{session,hasPermission:p=>permissions.has(p)},'./field-storage.uts':{fieldStorageScope:scope,fieldStorageDurable:()=>true,readFieldValue:async(s,k)=>wrap(storage.get(s+'|'+k)??null),writeFieldValue:async(s,k,v)=>{if(refuseIndex && k==='track:queue'){refuseIndex=false;throw Error('index write failed')}storage.set(s+'|'+k,JSON.parse(JSON.stringify(v)))},clearFieldValue:async(s,k)=>storage.delete(s+'|'+k)},'./crm.uts':{crmOwner:owner,crmId:()=>`id-${++id}`,crmMessage:e=>e.message,crmObject:r=>wrap(r.data),crmCall:async(p,m,b)=>{writes.push({p,b:JSON.parse(JSON.stringify(b)),owner:owner()});if(held)await held;if(!network)throw Error('offline');return{data:{workDayId:b? 'day':'',acceptedCount:ack?b.points.length:0,duplicateCount:0,rejectedCount:ack?0:b.points.length}}}}}
 const diagnostics=[]
 modules['./work-diagnostics.uts']={recordWorkDiagnostic:(action,stage,data)=>diagnostics.push({action,stage,...data,owner:owner()})}
 modules['./work-diagnostic-reason.uts']=loadService('work-diagnostic-reason')
 if(io.storage) Object.assign(modules['./field-storage.uts'],io.storage)
 if(io.call) modules['./crm.uts'].crmCall=io.call
 const uni={getNetworkType:opts=>{if(io.networkProbe)io.networkProbe(opts);else opts.success({networkType:'unknown'})}}
 const idleChanges=[]
 modules['./location.uts']={workLocationIssue:()=>''}
 modules['./field-permissions.uts']={bindPermissionSession:()=>{},observeFieldPermissions:()=>{},flushPermissionReports:async()=>{}}
 modules['./track-motion.uts']=motion
 modules['./background-location.uts']={acquireBackgroundLocation:async(_key,point,error)=>{listener=point;errorListener=error;starts++},releaseBackgroundLocation:()=>{listener=null;errorListener=null;stops++},setFieldworkLocationIdle:idle=>idleChanges.push(idle)}
 let driver=null, nativeTick=null, rows=[], rowId=0, iosLease=null
 modules['./work-diagnostic-transport.uts']={connectWorkDiagnostics:()=>{}}
 modules['./auth.uts']={restoreCompanySession:()=>{},ensureAccessToken:(_,ok)=>ok('fixture')}
 modules['./config.uts']={appEnvironment:{gatewayOrigin:'http://localhost'}}
 modules['./api.uts']=loadService('api')
 modules['com.rigour.workbench.capture.FieldLocationService']={default:{
  installedBuild:()=>235,
   arm:(_,raw,value)=>{driver=value;starts++;driver.start(raw);nativeTick=()=>driver?.tick();errorListener=()=>driver?.stop('LOCATION')},
   disarm:()=>{if(driver){driver.stop('STOPPED');driver=null;stops++;nativeTick=null}}
 }}
 modules['./native-location.uts']={setServiceLocation:cb=>{listener=cb?(p)=>cb(p.longitude,p.latitude,p.accuracy,p.observedAt,p.gps,p.motion,p.fused??false):null},setNativeLocationIdle:x=>idleChanges.push(x)}
 modules['../uni_modules/rigour-location-service']={
   savedWorkday:()=>'', armWorkday:(_raw,point,pulse,ended)=>{iosLease=_raw;starts++;nativeTick=pulse;errorListener=()=>ended('LOCATION')
     listener=(p)=>{const id='apple-'+(++rowId);rows.push({id,lon:p.longitude,lat:p.latitude,accuracy:p.accuracy,at:p.observedAt,speed:p.motion===1?2:p.motion===0?0:-1,uncertainty:p.motion===-1?-1:0});point()}},
   disarmWorkday:()=>{listener=null;nativeTick=null}, beginWorkdayWrite:()=>1,endWorkdayWrite:()=>{},pendingWorkdayLeases:()=>JSON.stringify(iosLease&&rows.length?[iosLease]:[]),workdayRows:()=>JSON.stringify(rows),acknowledgeWorkdayRow:(_s,_d,id)=>{rows=rows.filter(r=>r.id!==id);return true},
   sendWorkdayBatch:async(url,key,token,raw,done)=>{try{const r=await modules['./crm.uts'].crmCall(url.slice(url.indexOf('/sales/')),'POST',JSON.parse(raw));done(200,JSON.stringify({code:'OK',data:r.data}))}catch(error){
     if(error.status)done(error.status,JSON.stringify({code:error.code,message:error.message}))
     else if(error.message==='定位点不在原作业时段内')done(400,JSON.stringify({code:'BAD_REQUEST',message:error.message}))
     else done(0,'')
   }}
 }
 const context={UTSAndroid:{getAppContext:()=>({})},console:{log:()=>{},warn:()=>{}},exports:{},require:n=>modules[n],uni,Date:Clock,Promise,Error,Number,JSON:{...JSON,parse:JSON.parse,stringify:JSON.stringify,parseObject:s=>wrap(JSON.parse(s)),parseArray:s=>wrap(JSON.parse(s))},setInterval:f=>(tick=f,1),encodeURIComponent}
 const queueContext={...context,exports:{}}
 vm.runInNewContext(ts.transpileModule(platformSource('field-track-queue',platform),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,queueContext)
 modules['./field-track-queue.uts']=queueContext.exports
 vm.createContext(context);const source=platformSource('field-tracking',platform);vm.runInContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context)
 return{api:{...context.exports,...queueContext.exports},attendance,session,storage,writes,diagnostics,permissions,idleChanges,failIndex:()=>{refuseIndex=true},
  point:(fields={})=>listener?.({longitude:116.4,latitude:39.9,accuracy:8,observedAt:now,gps:true,motion:-1,...fields}),
  interrupt:message=>errorListener?.(message),tick:()=>{nativeTick?.();tick?.()},advance:ms=>now+=ms,network:v=>network=v,connection:v=>{network=v;context.exports.fieldNetworkChanged(v)},ack:v=>ack=v,hold:p=>held=p,starts:()=>starts,stops:()=>stops}
}
test('five-second fixes are visible locally and sent as one raw batch after sixty seconds', async () => {
 const f=fixture();f.attendance.sampleIntervalSeconds=5;f.api.startFieldTracking();await f.api.resumeFieldTracking()
 for(let index=0;index<12;index++){
   f.point({longitude:116.4+index*.00012});await drain()
   f.advance(4000);f.point({longitude:116.4+index*.00012+.00001});await drain();f.tick()
   f.advance(1000)
 }
 assert.equal(f.writes.length,0)
 assert.equal(f.api.localTrackPoints('day').length,12)
 assert.equal(f.api.localTrackPoints('other-day').length,0)
 f.tick();await drain()
 assert.equal(f.writes.length,1)
 const {p,b}=f.writes[0]
 assert.match(p,/location-points:batch$/)
 assert.equal(b.locationSessionId,'first')
 assert.equal(b.points.length,12)
 assert.equal(b.points[0].rawCoordinateSystem,'WGS84')
 assert.equal(b.points[0].rawLongitude,116.4)
 assert.equal(b.points[0].longitude,null)
 assert.equal(Date.parse(b.points[1].clientOccurredAt)-Date.parse(b.points[0].clientOccurredAt),5000)
 assert.equal(f.api.trackSync.pendingPoints,0)
 assert.equal(f.api.localTrackPoints('day').length,12)
 const events=f.diagnostics.filter(e=>e.action==='TRACK_BATCH')
 assert.deepEqual(events.map(e=>[e.stage,e.count]),[['SAVED',1],['STARTED',12],['SUCCEEDED',12]])
 assert.ok(events.every(e=>e.operationId===b.idempotencyKey && e.workDayId==='day' && !('longitude' in e)))
 assert.equal(events.at(-1).sampledAt,Date.parse(b.points.at(-1).clientOccurredAt))
})
test('offline sealed batch survives restart and preserves identifiers',async()=>{const store=new Map(),a=fixture(store);a.api.startFieldTracking();await a.api.resumeFieldTracking();a.network(false);a.point();await drain();a.advance(60000);a.tick();await drain();assert.equal(a.api.trackSync.pendingPoints,1);a.api.stopFieldTracking();const b=fixture(store);b.attendance.day.status='FINISHED';b.api.startFieldTracking();await b.api.resumeFieldTracking();await drain();assert.equal(b.starts(),0);assert.deepEqual(a.writes[0].b,b.writes[0].b);assert.equal(b.api.trackSync.pendingPoints,0)})
test('sign-out request and cutoff stop callbacks before another sample',async()=>{const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking();assert.equal(f.api.fieldTracking.active,true);f.attendance.busy=true;await nextTick();assert.equal(f.api.fieldTracking.active,false);f.point();await drain();assert.equal(f.writes.length,0);f.attendance.busy=false;await nextTick();await drain();f.advance(3600001);f.tick();assert.equal(f.api.fieldTracking.active,false)})
test('partial receipt retains original evidence for retry',async()=>{const f=fixture();f.ack(false);f.api.startFieldTracking();await f.api.resumeFieldTracking();f.point();await drain();f.advance(60000);f.tick();await drain();assert.equal(f.api.trackSync.pendingPoints,1);assert.match(f.api.trackSync.message,/待同步/);f.ack(true);f.advance(31000);f.tick();await drain();assert.equal(f.writes[0].b.idempotencyKey,f.writes[1].b.idempotencyKey);assert.equal(f.api.trackSync.pendingPoints,0)})
test('account change stops capture and late acknowledgement cannot erase old owner queue',async()=>{const f=fixture();let done;f.hold(new Promise(r=>done=r));f.api.startFieldTracking();await f.api.resumeFieldTracking();f.point();await drain();f.advance(60000);f.tick();await drain();f.session.userId='two';await nextTick();done();await drain();assert.equal(f.api.fieldTracking.active,false);assert.equal(f.api.trackSync.pendingPoints,0);assert.equal(pending(f.storage).length,1);assert.equal(f.storage.has('two|track:queue'),false)})

test('missing permission reports the actual reason without starting or uploading locations',async()=>{const f=fixture();f.permissions.delete('sales:location:write');f.api.startFieldTracking();await f.api.resumeFieldTracking();assert.match(f.api.fieldTracking.message,/没有轨迹记录权限/);assert.equal(f.starts(),0);assert.equal(f.writes.length,0)})
test('disabled rule and absent workday explain why capture is stopped',async()=>{const f=fixture();f.attendance.locationEnabled=false;await f.api.resumeFieldTracking();assert.match(f.api.fieldTracking.message,/规则未开启/);f.attendance.locationEnabled=true;f.attendance.day=null;await f.api.resumeFieldTracking();assert.match(f.api.fieldTracking.message,/签到后/);assert.equal(f.starts(),0)})

test('authorized active workday starts without an extra in-app consent prompt',async()=>{const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking();assert.equal(f.starts(),1);assert.equal(f.api.fieldTracking.active,true)})

test('recovery drains all queued batches without waiting another sampling interval',async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking();f.network(false)
 f.point();await drain();f.advance(61000);f.point();await drain();f.advance(61000);f.point();await drain()
 assert.equal(f.api.trackSync.pendingPoints,3)
 const original=pending(f.storage).map(b=>b.id)
 f.network(true);f.advance(61000);f.tick();await drain();await drain()
 assert.equal(f.api.trackSync.pendingPoints,0)
 assert.deepEqual(f.writes.slice(-original.length).map(w=>w.b.idempotencyKey),original)
})

test('cold-start connection failure retries workday confirmation without another foreground event',async()=>{const f=fixture();f.network(false);f.api.startFieldTracking();await f.api.resumeFieldTracking();assert.equal(f.starts(),0);f.advance(15000);f.tick();await drain();assert.equal(f.starts(),0);f.network(true);f.advance(15000);f.tick();await drain();assert.equal(f.starts(),1);f.point();await drain();f.advance(60000);f.tick();await drain();assert.equal(f.api.trackSync.pendingPoints,0)})

test('known offline fixes persist before any upload, and reconnect drains them at their original times',async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking();f.connection(false)
 f.point();await drain();f.advance(61000);f.point({longitude:116.401});await drain()
 assert.equal(f.writes.length,0)
 assert.equal(f.api.trackSync.pendingPoints,2)
 const saved=pending(f.storage)[0]
 assert.equal(saved.session,'first')
 assert.equal(f.starts(),1)
 f.connection(true);await drain()
 assert.equal(f.writes.length,1)
 assert.equal(f.writes[0].b.idempotencyKey,saved.id)
 assert.deepEqual(f.writes[0].b.points.map(p=>[p.deviceEventId,p.clientOccurredAt]),saved.points.map(p=>[p.id,p.observedAt]))
 assert.equal(f.api.trackSync.pendingPoints,0)
})

function queuedTrack(id,day,session) {
 const point={id:id+'-fix',longitude:116,latitude:40,accuracy:8,observedAt:'2026-11-12T01:59:00.000Z',source:'APP_GPS',routePath:[]}
 return {id,day,session,expiresAt:Date.parse('2026-11-12T03:00:00Z'),sealed:true,serverClock:true,points:[point],normalized:[]}
}
const deadlineResponse=(status=400,code='BAD_REQUEST',message='已超过原定位会话补传期限')=>Object.assign(new Error(message),{status,code})
const ackTrack=()=>({data:{workDayId:'day',acceptedCount:1,duplicateCount:0,rejectedCount:0}})

for(const platform of ['APP-ANDROID','APP-IOS'])test(platform+' 过期批次只发一次，保留本机原件，同轮上传新工作日，切网和重启后不再重试',async()=>{
 const old=queuedTrack('expired','yesterday','previous')
 const current=queuedTrack('current','day','first')
 const storage=new Map([['one|track:queue',{batches:[old,current]}]])
 const sent=[]
 const io={call:async(p,m,body)=>{
   sent.push(body.idempotencyKey)
   if(body.idempotencyKey===old.id)throw deadlineResponse()
   return ackTrack()
 }}
 const a=fixture(storage,platform,io)
 await a.api.openTrackQueue('one');await drain()
 assert.deepEqual(sent,['expired','current'])
 assert.equal(a.api.trackSync.pendingPoints,0)
 assert.equal(a.api.localTrackCounts('yesterday').expired,1)
 assert.equal(a.api.localTrackCounts('day').expired,0)
 assert.equal(a.api.localTrackPoints('yesterday').length,0)
 assert.equal(pending(storage).length,1)
 const saved=pending(storage)[0]
 assert.deepEqual(saved.points,old.points)
 assert.equal(saved.expiresAt,old.expiresAt)
 assert.equal(saved.serverExpired,true)
 assert.equal(a.diagnostics.filter(d=>d.reason==='DEADLINE_EXPIRED').length,1)
 assert.equal(a.diagnostics.some(d=>d.operationId===old.id&&d.stage==='SUCCEEDED'),false)
 a.api.setTrackNetworkAvailable(false);a.api.setTrackNetworkAvailable(true);await drain()
 a.advance(120000);a.api.flushTrackQueue();await drain();a.api.resetTrackQueue()
 const b=fixture(storage,platform,io)
 await b.api.openTrackQueue('one');await drain()
 assert.deepEqual(sent,['expired','current'])
 assert.equal(b.diagnostics.some(d=>d.reason==='DEADLINE_EXPIRED'),false)
 assert.equal(b.api.localTrackCounts('yesterday').expired,1)
 assert.equal(b.api.trackSync.pendingPoints,0)
 b.session.userId='two'
 assert.equal(b.api.localTrackCounts('yesterday').expired,0)
})

test('仅服务端明确的补传过期停止重试，普通 400、503 和网络中断均用原编号重传',async()=>{
 for(const error of [deadlineResponse(400,'SALES_LOCATION_INVALID'),deadlineResponse(400,'BAD_REQUEST','定位批次不能为空'),deadlineResponse(503),new Error('offline')]){
  const batch=queuedTrack('pending','day','first'),storage=new Map([['one|track:queue',{batches:[batch]}]])
  const sent=[]
  const a=fixture(storage,'APP-ANDROID',{call:async(p,m,body)=>{
    sent.push(body.idempotencyKey)
    if(sent.length===1)throw error
    return ackTrack()
  }})
  await a.api.openTrackQueue('one');await drain()
  assert.equal(a.api.trackSync.pendingPoints,1)
  assert.notEqual(pending(storage)[0].serverExpired,true)
  a.advance(31000);a.api.flushTrackQueue();await drain()
  assert.deepEqual(sent,['pending','pending'])
  assert.equal(pending(storage).length,0)
 }
})

test('同一工作日重开后，旧时段过期不影响新时段和可回查的旧回执',async()=>{
 const storage=new Map([['one|track:queue',{batches:[
   queuedTrack('old','day','closed-session'),queuedTrack('lost-receipt','day','closed-session'),queuedTrack('new','day','first')
 ]}]])
 const sent=[]
 const a=fixture(storage,'APP-ANDROID',{call:async(p,m,body)=>{
   sent.push(body.idempotencyKey)
   if(body.idempotencyKey==='old')throw deadlineResponse()
   if(body.idempotencyKey==='lost-receipt')return {data:{workDayId:'day',acceptedCount:0,duplicateCount:1,rejectedCount:0}}
   return ackTrack()
 }})
 await a.api.openTrackQueue('one');await drain()
 assert.deepEqual(sent,['old','lost-receipt','new'])
 assert.deepEqual(pending(storage).map(b=>b.id),['old'])
 assert.equal(a.api.localTrackCounts('day').pending,0)
 assert.equal(a.api.localTrackCounts('day').expired,1)
 assert.equal(a.api.localTrackPoints('day').length,2)
 a.permissions.delete('sales:track:own:read')
 assert.equal(a.api.localTrackCounts('day').expired,0)
})

test('存储故障不删除旧轨迹，过期标记重启时可安全补写',async()=>{
 const old=queuedTrack('old','day','closed-session')
 const storage=new Map([['one|track:queue',{batches:[old,queuedTrack('new','day','first')]}]])
 let fail=true
 const sent=[]
 const io={storage:{writeFieldValue:async(s,k,v)=>{
   if(fail&&v.serverExpired)throw Error('disk full')
   storage.set(s+'|'+k,JSON.parse(JSON.stringify(v)))
 }},call:async(p,m,body)=>{
   sent.push(body.idempotencyKey)
   if(body.idempotencyKey==='old')throw deadlineResponse()
   return ackTrack()
 }}
 const a=fixture(storage,'APP-IOS',io)
 await a.api.openTrackQueue('one');await drain()
 assert.deepEqual(sent,['old','new'])
 assert.deepEqual(pending(storage)[0].points,old.points)
 assert.ok(a.diagnostics.some(d=>d.reason==='STORAGE_FAILED'))
 a.api.setTrackNetworkAvailable(true);await drain();a.api.resetTrackQueue()
 fail=false
 const b=fixture(storage,'APP-IOS',io)
 await b.api.openTrackQueue('one');await drain()
 assert.deepEqual(sent,['old','new','old'])
 assert.equal(pending(storage)[0].serverExpired,true)
})

test('切换账号后收到的过期拒绝不会写回另一账号或改变其状态',async()=>{
 const old=queuedTrack('old','day','first')
 const storage=new Map([['one|track:queue',{batches:[old]}]])
 let reject
 const a=fixture(storage,'APP-ANDROID',{call:()=>new Promise((_,fail)=>{reject=fail})})
 await a.api.openTrackQueue('one');await drain()
 a.session.userId='two';a.api.resetTrackQueue()
 await a.api.openTrackQueue('two');await drain()
 reject(deadlineResponse());await drain()
 assert.equal(pending(storage)[0].serverExpired,false)
 assert.equal(pending(storage,'two').length,0)
 assert.equal(a.api.trackSync.expiredPoints,0)
 assert.equal(a.diagnostics.some(d=>d.reason==='DEADLINE_EXPIRED'),false)
})

test('本机已过期的轨迹留存且不上传，不占当天待传数与本机预估里程',async()=>{
 const old=queuedTrack('old','previous','first')
 old.expiresAt=Date.parse('2026-11-12T01:59:59Z')
 const storage=new Map([['one|track:queue',{batches:[old]}]])
 const a=fixture(storage)
 await a.api.openTrackQueue('one');await drain()
 assert.equal(a.writes.length,0)
 assert.equal(a.api.localTrackCounts('previous').expired,1)
 assert.equal(a.api.localTrackPoints('previous').length,0)
 assert.equal(a.api.trackSync.pendingPoints,0)
 assert.equal(pending(storage).length,1)
})

test('upgrading a sealed queue retries the previously submitted body with the same event IDs',async()=>{
 const observedAt='2026-11-12T01:59:55.000Z'
 const point={id:'old-fix',longitude:116.4,latitude:39.9,accuracy:8,observedAt}
 const normalized={deviceEventId:point.id,longitude:116.41,latitude:39.91,accuracyMeters:8,
   clientOccurredAt:observedAt,source:'APP_LOCATION_CALLBACK',
   rawLongitude:point.longitude,rawLatitude:point.latitude,rawCoordinateSystem:'WGS84'}
 const oldBatch={id:'old-batch',day:'day',session:'first',expiresAt:Date.parse('2026-11-12T03:00:00Z'),
   sealed:true,points:[point],normalized:[normalized]}
 const storage=new Map([['one|track:queue',{batches:[oldBatch]}]])
 const f=fixture(storage);f.api.startFieldTracking();await f.api.resumeFieldTracking();await drain()
 assert.equal(f.writes.length,1)
 assert.equal(f.writes[0].b.idempotencyKey,oldBatch.id)
 assert.deepEqual(f.writes[0].b.points,[normalized])
 assert.equal(f.api.trackSync.pendingPoints,0)
})

test('confirmed stationary GPS skips the intervening sample and retains a confirmation every two minutes',async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.point({gps:true});await drain()
 f.advance(30000);f.point({gps:true});f.point({gps:false});f.advance(30000);f.point({gps:true});f.tick();await drain()
 assert.deepEqual(f.idleChanges,[true])
 assert.equal(f.writes.length,1)
 f.advance(30000);f.point({gps:true});f.advance(30000);f.point({gps:true});await drain()
 assert.equal(f.api.trackSync.pendingPoints,1)
 f.advance(30000);f.point({gps:true})
 f.advance(31000);f.point({gps:true,longitude:116.401});await drain();f.tick();await drain()
 assert.deepEqual(f.idleChanges,[true,false])
 assert.equal(f.writes.length,2)
 assert.deepEqual(f.writes[1].b.points.map(point=>point.source),['APP_GPS_STILL','APP_GPS'])
})

test('a break in GPS fixes ends stationary mode without synthesizing a point',async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.point({gps:true});await drain()
 f.advance(30000);f.point({gps:true});f.advance(30000);f.point({gps:true})
 f.advance(45001);f.tick();await drain()
 assert.deepEqual(f.idleChanges,[true,false])
 assert.equal(f.writes.length,1)
})

test('offline L-shaped return uses sub-12m steps, backfills the start, and uploads one unduplicated path',async()=>{
 const f=fixture()
 f.attendance.day.confirmedTrack=true
 f.attendance.sampleIntervalSeconds=5
 f.api.startFieldTracking(); await f.api.resumeFieldTracking(); f.connection(false)
 const coordinates=[[0,0],[6,0],[12,0],[18,0],[18,5],[18,10],[18,15],[18,10],[18,5],[18,0],[12,0],[6,0],[0,0]]
 for (let i=0;i<coordinates.length;i++) {
   const [east,north]=coordinates[i]
   f.point({longitude:116.4+east/85300,latitude:39.9+north/111195,motion:1})
   await drain()
   if(i===1)assert.equal(fieldwork.fieldTrackPreview(f.api.localTrackPoints('day'),0,5,100).lines.length,0)
   if(i===3)assert.equal(fieldwork.fieldTrackPreview(f.api.localTrackPoints('day'),0,5,100).lines[0].points.length,3)
   f.advance(5000); f.tick()
 }
 f.point({motion:0});await drain();f.tick()
 const evidence=f.api.localTrackPoints('day')
 const local=fieldwork.fieldTrackPreview(evidence,0,5,100)
 assert.equal(local.lines.length,1)
 assert.equal(local.lines[0].points.length,coordinates.length)
 assert.equal(local.lines[0].arrow,true)
 assert.equal(Math.round(local.distanceMeters),66)
 assert.equal(f.writes.length,0)
 const beforeLast=evidence.at(-2).time
 const unsynced=fieldwork.fieldTrackPreview(evidence,beforeLast,5,100)
 assert.equal(Math.round(unsynced.distanceMeters),6,'the last witness confirms an earlier fix')
 f.connection(true);await drain()
 assert.equal(f.writes.length,1)
 assert.equal(f.api.trackSync.pendingPoints,0)
 assert.deepEqual(f.writes[0].b.points.filter(p=>p.routePath).map(p=>p.routePath),
   Array.from(evidence.filter(p=>p.routePath.length>0),p=>Array.from(p.routePath)))
 assert.equal(fieldwork.fieldTrackPreview(f.api.localTrackPoints('day'),evidence.at(-1).time,5,100).lines.length,0)
})

test('stationary sensor ignores accurate-looking indoor drift and lowers recording frequency',async()=>{
 const f=fixture()
 f.attendance.day.confirmedTrack=true
 f.attendance.sampleIntervalSeconds=5
 f.api.startFieldTracking(); await f.api.resumeFieldTracking(); f.connection(false)
 for (let i=0;i<30;i++) {
   f.point({longitude:116.4+(i%7-3)*.0001,accuracy:7,motion:0})
   await drain()
   f.advance(5000); f.tick()
 }
 const evidence=f.api.localTrackPoints('day')
 assert.deepEqual(f.idleChanges,[true])
 assert.ok(evidence.length<=13)
 assert.ok(evidence.every(p=>p.source==='APP_GPS_STILL' && p.routePath.length===0))
 assert.equal(fieldwork.fieldTrackPreview(evidence,0,5,100).distanceMeters,0)
})

test('unknown motion requires corroborating displacements and keeps a genuine short corner',()=>{
 const filter=new motion.TrackMotion()
 const fixes=[[0,0],[6,0],[13,0],[13,7],[13,14],[13,21]]
 const routes=fixes.map(([x,y],i)=>filter.push({id:String(i),time:5000*(i+1),longitude:x/111195,latitude:y/111195,accuracy:6,source:'APP_GPS',motion:-1},5))
 assert.deepEqual(routes.map(r=>Array.from(r)),[[],[],[],['0','1','2','3'],[],['3','4']])
})


test('iPhone system locations confirm movement across batches without counting an inaccurate fix or stationary samples', async () => {
 const f = fixture(new Map(), 'APP-IOS')
 f.attendance.sampleIntervalSeconds = 5
 f.attendance.day.confirmedTrack = true
 f.api.startFieldTracking()
 await f.api.resumeFieldTracking()
 f.connection(false)
 async function sample(east, accuracy = 5) {
   f.point({ longitude:116.4 + east / 85300, accuracy, motion:-1, gps:false })
   await drain()
   f.advance(5000)
 }
 for (const east of [0, 1, 0, 1, 0, 1]) await sample(east)
 await sample(500, 70)
 for (const east of [0, 6, 12, 18, 24, 30]) await sample(east)
 const evidence = f.api.localTrackPoints('day')
 const preview = fieldwork.fieldTrackPreview(evidence, 0, 5, 25)
 assert.equal(preview.lines.length, 1)
 assert.equal(Math.round(preview.distanceMeters), 24)
 assert.ok(evidence.every(point => point.source === 'APP_IOS_LOCATION'))
 assert.ok(evidence.slice(0, 7).every(point => point.routePath.length === 0))
 f.connection(true)
 await drain()
 const uploaded = f.writes.flatMap(w => w.b.points)
 assert.ok(uploaded.some(p => p.routePath?.length >= 4))
 assert.ok(uploaded.every(p => p.source === 'APP_IOS_LOCATION' && p.rawCoordinateSystem === 'WGS84'))
})

test('both platforms keep a proven route across one coarse fix but split on a long lock-screen gap', () => {
  for (const source of ['APP_GPS', 'APP_IOS_LOCATION']) {
    const filter = new motion.TrackMotion()
    const push = (i, time, east, accuracy) => Array.from(filter.push({
      id: String(i), time, longitude: east / 111195, latitude: 0, accuracy, source, motion: -1
    }, 5, 25))
    const paths = []
    for (let i = 0; i <= 12; i++) paths.push(push(i, i * 5000, i === 7 ? 600 : i * 40, i === 7 ? 25.7 : 5))
    assert.ok(paths.some(path => path.join(',') === '6,8'))
    assert.ok(paths.every(path => !path.includes('7')))
    assert.deepEqual(push(13, 415000, 900, 5), [])
  }
})

test('an established precise route continues through a short callback delay and a change of speed', () => {
  const filter = new motion.TrackMotion()
  const samples = [[0,0], [5,25], [10,50], [15,75], [20,100], [26,128], [37,140], [43,204], [48,229], [53,254]]
  const edges = []
  for (const [second, meters] of samples) {
    const path = Array.from(filter.push({ id:String(second), time:second * 1000, latitude:0,
      longitude:meters / 111195, accuracy:5, source:'APP_GPS', motion:-1 }, 5, 25))
    for (let index = 1; index < path.length; index++) edges.push([path[index - 1], path[index]])
  }
  assert.deepEqual(edges, samples.slice(1, -1).map((_, index) => [String(samples[index][0]), String(samples[index + 1][0])]))
})

test('interleaved network fixes cannot erase recent precise movement or bridge a real outage', () => {
  const filter = new motion.TrackMotion()
  const paths = []
  function push(source, t, east) {
    return Array.from(filter.push({id:source+t, time:t*1000, latitude:0, longitude:east/111195,
      accuracy:source==='APP_NETWORK'?90:5, source, motion:1},5,25))
  }
  for(let i=0;i<6;i++){
    paths.push(push('APP_GPS',i*15,i*35))
    assert.deepEqual(push('APP_NETWORK',i*15+10,5000),[])
  }
  assert.ok(paths.some(path=>path.length>=3))
  assert.ok(paths.flat().every(id=>id.startsWith('APP_GPS')))
  assert.deepEqual(push('APP_GPS',160,500),[])
})

test('lock-screen timer suspension records one precise-fix gap and recovery when callbacks resume',async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.point();await drain();f.advance(185000);f.point();await drain();f.tick();f.tick();await drain()
 const gaps=f.diagnostics.filter(e=>e.action==='TRACK_FIX_GAP')
 assert.deepEqual(gaps.map(e=>[e.stage,e.durationMs]),[['DETECTED',185000],['RECOVERED',185000]])
 assert.equal(gaps[1].accuracyMeters,8);assert.equal(f.starts(),1)
})

test('delayed OS delivery exposes the observed silence and the shorter native fix interval on catch-up',async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.point();await drain();const first=Date.parse('2026-11-12T02:00:00Z')
 f.advance(180000);f.tick();await drain()
 for(let offset=5000;offset<=180000;offset+=5000) f.point({observedAt:first+offset})
 await drain()
 const gaps=f.diagnostics.filter(e=>e.action==='TRACK_FIX_GAP')
 assert.deepEqual(gaps.map(e=>[e.stage,e.durationMs]),[['DETECTED',180000],['RECOVERED',5000]])
})
test('partial batch receipt keeps its ID through retries and logs acknowledgement only on success', async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.point();await drain();f.ack(false);f.advance(60000);f.tick();await drain()
 f.advance(30000);f.tick();await drain()
 let reports=f.diagnostics.filter(e=>e.action==='TRACK_BATCH')
 assert.deepEqual(reports.map(e=>e.stage),['SAVED','STARTED','FAILED'])
 assert.equal(reports[2].reason,'RECEIPT_INCOMPLETE')
 f.ack(true);f.advance(30000);f.tick();await drain()
 reports=f.diagnostics.filter(e=>e.action==='TRACK_BATCH')
 assert.deepEqual(reports.map(e=>e.stage),['SAVED','STARTED','FAILED','SUCCEEDED'])
 assert.equal(new Set(reports.map(e=>e.operationId)).size,1)
})

test('a transient subscription error recovers without foregrounding, only during the active session',async()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.interrupt('暂时不可用');assert.equal(f.api.fieldTracking.active,false)
 f.advance(30000);f.tick();await drain()
 assert.equal(f.starts(),2);assert.equal(f.api.fieldTracking.active,true)
 f.interrupt('暂时不可用');f.attendance.day.status='FINISHED'
 f.advance(30000);f.tick();await drain();assert.equal(f.starts(),2)
})

test('weak GPS and offline upload are independent and clear on their own evidence', async () => {
 const f=fixture();f.attendance.sampleIntervalSeconds=5;f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.connection(false);f.point();await drain();const stops=f.stops()
 f.advance(60_000);f.point({gps:false,accuracy:90});f.tick();await drain()
 assert.equal(f.api.fieldTracking.waitingForFix,true);assert.equal(f.api.trackSync.message,'轨迹待同步')
 assert.equal(f.stops(),stops);assert.equal(f.starts(),1)
 f.connection(true);await drain()
 assert.equal(f.api.trackSync.pendingPoints,0);assert.equal(f.api.fieldTracking.waitingForFix,true)
 f.point();await drain();assert.equal(f.api.fieldTracking.waitingForFix,false)
 f.attendance.day.status='FINISHED';await nextTick();f.advance(65_000);f.tick()
 assert.equal(f.starts(),1);assert.equal(f.api.fieldTracking.waitingForFix,false)
 assert.deepEqual(f.diagnostics.filter(e=>e.action==='TRACK_NETWORK').map(e=>[e.stage,e.count]),[['OFFLINE',0],['ONLINE',2]])
 assert.deepEqual(f.diagnostics.filter(e=>e.action==='TRACK_FIX_GAP').map(e=>e.stage),['DETECTED','RECOVERED'])
})

test('a failed acknowledgement index commit retains the same batch in memory and on disk until retry', async () => {
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking()
 f.point();await drain();const id=pending(f.storage)[0].id
 f.failIndex();f.advance(60_000);f.tick();await drain()
 assert.equal(f.api.trackSync.pendingPoints,1);assert.equal(pending(f.storage)[0].id,id)
 f.advance(30_000);f.tick();await drain()
 assert.equal(f.api.trackSync.pendingPoints,0);assert.deepEqual(pending(f.storage),[])
 assert.deepEqual(f.writes.map(call=>call.b.idempotencyKey),[id,id])
})

for (const platform of ['APP-ANDROID','APP-IOS','APP-HARMONY']) test(platform+' stationary jitter never accumulates route and movement wakes collection',async()=>{
 const f=fixture(new Map(),platform);f.attendance.sampleIntervalSeconds=5;f.attendance.day.confirmedTrack=true;f.api.startFieldTracking();await f.api.resumeFieldTracking();f.connection(false)
 for(let i=0;i<73;i++){f.point({gps:platform==='APP-ANDROID',longitude:116.4+(i%2)/85300});await drain();f.advance(5000)}
 const stopped=f.api.localTrackPoints('day');assert.ok(stopped.length<20);assert.ok(stopped.some(p=>p.source==='APP_GPS_STILL'));assert.equal(fieldwork.fieldTrackPreview(stopped,0,5,25).distanceMeters,0)
 for(let i=1;i<=8;i++){f.point({gps:platform==='APP-ANDROID',longitude:116.4+i*8/85300});await drain();f.advance(5000)}
 assert.ok(fieldwork.fieldTrackPreview(f.api.localTrackPoints('day'),0,5,25).distanceMeters>0);assert.deepEqual(f.idleChanges,[true,false])
})

test('permission episodes persist offline, isolate accounts, and recover location only after a fresh fix', async () => {
 const store = new Map(), sent = []
 let unavailable = false, online = false, allowed = 'authorized', mic = 'authorized', scope = 'always', enabled = true, user = 'one', now = 500000, sequence = 0
 const modules = {
   './session.uts':{session:{authenticated:true}},
   './field-storage.uts':{fieldStorageScope:()=>user},
   './location.uts':{deviceLocationServiceEnabled:()=>enabled,workLocationScope:()=>scope},
   './crm.uts':{crmOwner:()=>user,crmId:()=>String(++sequence),crmCall:async(path,method,body)=>{
     if (!online) throw Error('offline')
     sent.push({path, ...body})
   }},
 }
 class Clock extends Date { static now(){return now} }
 const uni = {getStorageSync:key=>store.get(key),setStorageSync:(key,value)=>store.set(key,value),
   getSystemSetting:()=>({locationEnabled:enabled}),getAppAuthorizeSetting:()=>{if(unavailable)throw Error('system temporarily unavailable');return {locationAuthorized:allowed,microphoneAuthorized:mic}}}
 const boot = () => {
   const ctx = {exports:{},require:path=>modules[path],Date:Clock,uni}
   const code = ts.transpileModule(fs.readFileSync(__dirname+'/../app/services/field-permissions.uts','utf8'),
      {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
   vm.runInNewContext(code,ctx)
   return ctx.exports
 }
 let app = boot()
 app.bindPermissionSession('day','segment',now+3600000,0)
 unavailable=true;assert.doesNotThrow(()=>app.observeFieldPermissions());unavailable=false
 app.observeFieldPermissions()
 allowed='denied'; now+=1000; app.observeFieldPermissions(); app.observeFieldPermissions()
 await app.flushPermissionReports()
 app=boot(); online=true
 user='two'; await app.flushPermissionReports(); assert.equal(sent.length,0)
 user='one'; await app.flushPermissionReports();assert.equal(sent.length,1)
 assert.equal(sent[0].interruptionType,'LOCATION_PERMISSION_REVOKED');assert.equal(sent[0].endedAt,null)
 allowed='authorized'; now+=5000; app.observeFieldPermissions(); await app.flushPermissionReports()
 assert.equal(sent.length,1)
 app.observeFieldPermissions(now); await app.flushPermissionReports()
 assert.equal(sent.length,2); assert.equal(sent[1].episodeId,sent[0].episodeId);assert.equal(sent[1].startedAt,sent[0].startedAt)
 assert.equal(sent[1].endedAt,new Date(now).toISOString())
 enabled=false;app.observeFieldPermissions();await app.flushPermissionReports()
 assert.equal(sent[2].interruptionType,'LOCATION_SERVICE_DISABLED')
 mic='denied';app.observeFieldPermissions();await app.flushPermissionReports()
 assert.equal(sent[3].interruptionType,'MICROPHONE_PERMISSION_DENIED')
 enabled=true;scope='foreground';now+=1000;app.observeFieldPermissions(now);await app.flushPermissionReports()
 const limited=sent.find(e=>e.interruptionType==='LOCATION_FOREGROUND_ONLY')
 assert.ok(limited);assert.equal(limited.endedAt,null)
 app.observeFieldPermissions(now);await app.flushPermissionReports()
 assert.equal(sent.filter(e=>e.interruptionType==='LOCATION_FOREGROUND_ONLY').length,1)
 scope='always';now+=2000;app.observeFieldPermissions();await app.flushPermissionReports()
 assert.equal(sent.filter(e=>e.interruptionType==='LOCATION_FOREGROUND_ONLY').length,1)
 app.observeFieldPermissions(now);await app.flushPermissionReports()
 assert.equal(sent.at(-1).episodeId,limited.episodeId);assert.equal(sent.at(-1).endedAt,new Date(now).toISOString())
 // confirmFieldPermissions closes an open location outage immediately using an action fix.
 enabled=false; now+=1000; app.observeFieldPermissions(); await app.flushPermissionReports()
 const outage=sent.at(-1); assert.equal(outage.interruptionType,'LOCATION_SERVICE_DISABLED'); assert.equal(outage.endedAt,null)
 enabled=true; now+=2000; await app.confirmFieldPermissions(now)
 assert.equal(sent.at(-1).episodeId,outage.episodeId); assert.equal(sent.at(-1).endedAt,new Date(now).toISOString())
 // reconcileServerPermissions sends reconcile: recovery markers for all healthy permissions even when local open list is empty.
 mic='authorized'; scope='always'; const beforeReconcile=sent.length
 assert.equal(await app.reconcileServerPermissions(now),true)
 const reconciled=sent.slice(beforeReconcile)
 assert.deepEqual(reconciled.map(e=>e.interruptionType).sort(),[
   'LOCATION_FOREGROUND_ONLY','LOCATION_NOT_AUTHORIZED','LOCATION_PERMISSION_REVOKED','LOCATION_SERVICE_DISABLED','MICROPHONE_PERMISSION_DENIED'])
 assert.ok(reconciled.every(e=>e.episodeId.startsWith('reconcile:') && e.endedAt===new Date(now).toISOString()))
})

test('a late startup connectivity probe cannot override a newer OS connectivity event',async()=>{
 let result
 const f=fixture(new Map(),'APP-ANDROID',{networkProbe:opts=>{result=opts}})
 f.api.startFieldTracking();f.connection(false)
 result.success({networkType:'wifi'});assert.equal(f.api.trackSync.online,false)
})

test('on disk and over HTTP, a lost receipt replays the original offline batch after process restart', async t=>{
 const {mkdtemp,readFile,writeFile,rename,rm}=require('node:fs/promises')
 const {tmpdir}=require('node:os'),path=require('node:path'),http=require('node:http')
 const dir=await mkdtemp(path.join(tmpdir(),'rigour-track-'))
 const filename=(scope,key)=>path.join(dir,encodeURIComponent(scope+'|'+key))
 const storage={
   readFieldValue:async(s,k)=>{try{return wrap(JSON.parse(await readFile(filename(s,k),'utf8')))}catch(e){if(e.code==='ENOENT')return null;throw e}},
   writeFieldValue:async(s,k,v)=>{const f=filename(s,k);await writeFile(f+'.tmp',JSON.stringify(v));await rename(f+'.tmp',f)},
   clearFieldValue:async(s,k)=>rm(filename(s,k),{force:true})
 }
 const requests=[],accepted=new Set()
 const server=http.createServer(async(req,res)=>{
   let raw='';for await(const chunk of req)raw+=chunk
   const body=JSON.parse(raw);requests.push(raw)
   const first=!accepted.has(body.idempotencyKey);accepted.add(body.idempotencyKey)
   if(first){res.destroy();return}
   res.setHeader('Content-Type','application/json')
   res.end(JSON.stringify({workDayId:'day',acceptedCount:0,duplicateCount:body.points.length,rejectedCount:0}))
 })
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await rm(dir,{recursive:true,force:true})})
 const io={storage,call:async(route,method,body)=>{
   const response=await fetch('http://127.0.0.1:'+server.address().port+route,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body)})
   return {data:await response.json()}
 }}
 async function until(check){const end=Date.now()+5000;while(!await check()){if(Date.now()>end)throw Error('timed out');await new Promise(r=>setTimeout(r,10))}}
 const first=fixture(new Map(),'APP-ANDROID',io);first.attendance.sampleIntervalSeconds=5
 first.api.startFieldTracking();await first.api.resumeFieldTracking();first.connection(false)
 for(let i=0;i<3;i++){first.point();await until(()=>first.api.trackSync.pendingPoints===i+1);first.advance(5000)}
 assert.equal(requests.length,0)
 first.connection(true);await until(()=>requests.length===1 && first.api.trackSync.message==='轨迹待同步')
 const original=JSON.parse(requests[0]);const index=await storage.readFieldValue('one','track:queue')
 assert.deepEqual(index.batchIds,[original.idempotencyKey])
 const second=fixture(new Map(),'APP-ANDROID',io)
 second.api.startFieldTracking();await second.api.resumeFieldTracking()
 await until(()=>requests.length===2 && second.api.trackSync.pendingPoints===0)
 assert.equal(requests[1],requests[0]);assert.equal(accepted.size,1)
 assert.deepEqual((await storage.readFieldValue('one','track:queue')).batchIds,[])
 assert.equal(await storage.readFieldValue('one','track:batch:'+original.idempotencyKey),null)
 assert.deepEqual(original.points.slice(1).map((p,i)=>Date.parse(p.clientOccurredAt)-Date.parse(original.points[i].clientOccurredAt)),[5000,5000])
})

test('an old collector cannot append into a new work session before the attendance watcher runs', async ()=>{
 const f=fixture();f.api.startFieldTracking();await f.api.resumeFieldTracking();f.connection(false)
 f.attendance.day={...f.attendance.day,sessionId:'next'}
 f.point();await nextTick();await drain()
 assert.equal(f.api.trackSync.pendingPoints,0)
 f.point();await drain();assert.equal(pending(f.storage)[0].session,'next')
})

test('one native network listener handles offline tracking and reconnects all work services',()=>{
 const dir=__dirname+'/../app/', events=[],listeners=[]
 const modules=new Proxy({}, {get:(_,path)=>path==='vue'?{watch:()=>{}}:new Proxy({}, {get:(_,name)=>(...args)=>events.push([name,...args])})})
 let launch
 const source=fs.readFileSync(dir+'App.uvue','utf8').split('<script setup lang="uts">')[1].split('</script>')[0].replace(/\/\/ #ifdef WEB[\s\S]*?\/\/ #endif/g,'')
 const ctx={exports:{},require:path=>modules[path],onLaunch:f=>launch=f,onShow:()=>{},onHide:()=>{},uni:{onNetworkStatusChange:f=>listeners.push(f)}}
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
 launch();assert.equal(listeners.length,1)
 for(const file of ['field-tracking','crm-departure','crm-media'])assert.doesNotMatch(fs.readFileSync(dir+'services/'+file+'.uts','utf8'),/uni\.onNetworkStatusChange/)
 events.length=0;listeners[0]({isConnected:false});assert.deepEqual(events,[['fieldNetworkChanged',false],['setWorkDiagnosticNetwork',false]])
 events.length=0;listeners[0]({isConnected:true})
 assert.deepEqual(events.map(e=>e[0]).sort(),['checkMobileRelease','crmRunUploadQueue','fieldNetworkChanged','restoreCompanySession','resumeCrmDeparture','setWorkDiagnosticNetwork'])
})

for (const offset of [-100000, 100000]) test('offline samples use capture-time server calibration '+offset+' exactly once',async()=>{
  const f=fixture()
  f.attendance.serverOffset=offset
  f.api.startFieldTracking()
  await f.api.resumeFieldTracking()
  f.connection(false)
  f.point()
  await drain()
  const expected=new Date(Date.parse('2026-11-12T02:00:00Z')+offset).toISOString()
  assert.equal(pending(f.storage)[0].points[0].observedAt,expected)
  f.attendance.serverOffset=0
  f.connection(true)
  await drain()
  assert.equal(f.writes[0].b.points[0].clientOccurredAt,expected)
})

test('a rejected legacy clock batch survives restart, changes only time and retry key, and leaves other batches uploadable',async()=>{
  const observedAt='2026-11-12T02:01:40.000Z'
  const point={id:'legacy-fix',longitude:116,latitude:40,accuracy:8,observedAt,source:'APP_GPS',routePath:[]}
  const old={id:'previous-key',day:'day',session:'first',expiresAt:Date.parse('2026-11-12T03:00:00Z'),sealed:true,points:[point],normalized:[]}
  const other={...old,id:'other-key',points:[{...point,id:'other-fix'}],serverClock:true}
  const storage=new Map([['one|track:queue',{batches:[old,other]}]])
  const sent=[]
  const io={call:async (path,method,body)=>{
    sent.push(JSON.parse(JSON.stringify(body)))
    if(body.idempotencyKey==='previous-key')throw Error('定位点不在原作业时段内')
    return {data:{workDayId:'day',acceptedCount:1,duplicateCount:0,rejectedCount:0}}
  }}
  const a=fixture(storage,'APP-ANDROID',io);a.attendance.serverOffset=-100000
  a.api.startFieldTracking();await a.api.resumeFieldTracking();await drain()
  assert.equal(sent[0].points[0].clientOccurredAt,observedAt)
  assert.equal(sent[1].idempotencyKey,'other-key')
  const migrated=pending(storage)[0]
  assert.notEqual(migrated.retryKey,old.id)
  assert.equal(migrated.points[0].observedAt,'2026-11-12T02:00:00.000Z')
  const b=fixture(storage,'APP-ANDROID',io)
  b.api.startFieldTracking();await b.api.resumeFieldTracking();await drain()
  const retry=sent.at(-1)
  assert.equal(retry.idempotencyKey,migrated.retryKey)
  assert.deepEqual(retry.points[0],{...sent[0].points[0],clientOccurredAt:migrated.points[0].observedAt})
  assert.equal(b.api.trackSync.pendingPoints,0)
})

test('Android retains weak-signal network samples at configured cadence and routes precise fusion with its actual source',async()=>{
  const f=fixture();f.attendance.sampleIntervalSeconds=5;f.attendance.day.confirmedTrack=true
  f.api.startFieldTracking();await f.api.resumeFieldTracking();f.connection(false)
  for(let i=0;i<4;i++){
    f.point({gps:false,accuracy:90,longitude:116.4+i*.001});await drain();f.advance(10000)
  }
  for(let i=0;i<6;i++){
    f.point({gps:false,fused:true,accuracy:5,motion:1,longitude:116.4+i*.00013});await drain();f.advance(5000)
  }
  const points=f.api.localTrackPoints('day')
  assert.equal(points.filter(p=>p.source==='APP_NETWORK').length,4)
  assert.ok(points.filter(p=>p.source==='APP_NETWORK').every(p=>!p.routePath.length))
  assert.ok(points.some(p=>p.source==='APP_ANDROID_FUSED' && p.routePath.length>=3))
})

test('a quiet Android handset travelling beyond its stationary area can confirm continuous movement without counting an isolated jump',async()=>{
  const f=fixture();f.attendance.day.confirmedTrack=true;f.attendance.sampleIntervalSeconds=5
  f.api.startFieldTracking();await f.api.resumeFieldTracking();f.connection(false)
  for(let i=0;i<24;i++){f.point({motion:0,accuracy:5,longitude:116.4+i*.00014});await drain();f.advance(5000)}
  const points=f.api.localTrackPoints('day')
  assert.equal(points[0].source,'APP_GPS_STILL')
  assert.ok(points.some(p=>p.source==='APP_GPS' && p.routePath.length>=4))
})

test('background callbacks flush a due batch while the UI timer is suspended',async()=>{
  const f=fixture();f.attendance.sampleIntervalSeconds=5
  f.api.startFieldTracking();await f.api.resumeFieldTracking()
  for(let i=0;i<=12;i++){f.point({longitude:116.4+i*.00014,motion:1});await drain();f.advance(5000)}
  assert.equal(f.writes.length,1)
  assert.equal(f.writes[0].b.points.length,13)
  assert.equal(f.api.trackSync.pendingPoints,0)
})

test('one precise outlier far from a quiet handset never becomes measured movement',async()=>{
  const f=fixture();f.attendance.day.confirmedTrack=true;f.attendance.sampleIntervalSeconds=5
  f.api.startFieldTracking();await f.api.resumeFieldTracking();f.connection(false)
  for(let i=0;i<20;i++){
    f.point({motion:0,accuracy:5,longitude:116.4+(i===7?.004:(i%2)*.00002)})
    await drain();f.advance(5000)
  }
  assert.ok(f.api.localTrackPoints('day').every(p=>!p.routePath.length && p.source==='APP_GPS_STILL'))
})
