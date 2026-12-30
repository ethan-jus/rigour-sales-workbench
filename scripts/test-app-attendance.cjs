const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const { reactive } = require('vue')
function json(value) {
  if (value == null || typeof value !== 'object') return value
  if(Array.isArray(value))return value.map(json)
  const result = Object.fromEntries(Object.entries(value).map(([k,v])=>[k,json(v)]))
  for(const [name, type] of [['getString','string'],['getNumber','number'],['getJSON','object'],['getBoolean','boolean']]) Object.defineProperty(result,name,{value:key=>typeof result[key] === type ? result[key] : null})
  Object.defineProperty(result,'getArray',{value:key=>Array.isArray(result[key])?result[key]:null})
  return result
}
function installation(storage) {
  const source = fs.readFileSync(__dirname+'/../app/services/workbench-installation.uts','utf8')
  const compiled = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText
  const sandbox = {exports:{},uni:{getStorageSync:key=>storage.get(key),setStorageSync:(key,value)=>storage.set(key,value)}}
  vm.runInNewContext(compiled,sandbox)
  return sandbox.exports
}
test('one installation number survives account changes and restarts; unavailable storage leaves work usable',()=>{
  const store=new Map()
  const id=installation(store).installInstanceId()
  assert.match(id,/^app-crm-/)
  assert.equal(installation(store).installInstanceId(),id)
  assert.notEqual(installation(new Map()).installInstanceId(),id)
  assert.equal(installation({get(){throw Error('storage')}}).installInstanceId(),'unavailable')
})
const installationStores = new WeakMap()
let requestSequence=0
const day = status => ({id:'day', status, businessDate:'2026-11-12', checkedInAt:'2026-11-12T01:00:00Z', locationSessionId:'segment',totalWorkMinutes:0,workPeriods:[]})
function fixture(storage = new Map(), photo = {}) {
  const session = {authenticated:true, tenantId:'tenant', userId:'one', revision:1}; let index=0, gps=0, reads=0
  const owner=()=>session.authenticated ? session.tenantId+':'+session.userId+':'+session.revision : ''
  let handler=()=>day('ACTIVE'); const writes=[]; let permission=true; let phoneDate='2026-11-12'
  const captures = [], uploads = [], deleted = []
  const diagnostics = []
  if (!installationStores.has(storage)) installationStores.set(storage,new Map())
  const device = installation(installationStores.get(storage))
  const modules={
    './workbench-installation.uts': device,
    './work-diagnostics.uts':{recordWorkDiagnostic:(...event)=>diagnostics.push(event)},
    './work-diagnostic-reason.uts':{workDiagnosticReason:()=> 'UNKNOWN'},
    './attendance-photo.uts': {
      capturePunchPhoto:async (id,offset,accuracy,onTimeout) => {
        captures.push(id)
        if(photo.gpsTimeout) {onTimeout(photo.gpsTimeout);throw Error('定位超时')}
        if (photo.waitCamera) await photo.waitCamera()
        if(photo.cancel) throw Error('已取消拍照')
        return {fileName:id+'.jpg',capturedAt:'2026-11-12T01:02:00Z',rawFix:json({longitude:photo.longitude ?? 120,latitude:30,accuracyMeters:7,coordinateSystem:'WGS84'})}
      },
      punchPhotoPath:file=>'/private/'+file,discardPunchPhoto:async file=>deleted.push(file)
    },
    './field-media-upload.uts': {uploadFieldFile:async(path,file,form,punch,retry,onError)=>{
      uploads.push({path,file,command:JSON.parse(form.command)})
      if(photo.uploadFailure) throw Error('上传中断')
      if(photo.voiceRequired) { onError?.(409,'SALES_VOICE_PROFILE_REQUIRED'); throw Error('需要登记本人声音') }
      if(photo.accuracyRejected) { onError?.(409,'LOCATION_ACCURACY_INSUFFICIENT'); throw Error('定位精度不足') }
      return json(await handler(path,'POST',JSON.parse(form.command)))
    }},
    vue:{reactive}, './session.uts':{session,hasPermission:()=>permission},
    './visit-policy.uts':{requestVisitMicrophone:async()=>{}}, './location.uts':{requireWorkBackgroundLocation:async()=>{}},
    './field-permissions.uts':{confirmFieldPermissions:async()=>{}},
    './api.uts':{apiErrorMessage:code=>code},
    './crm.uts':{
      workFixTimeoutReporter:(action,identity)=>summary=>diagnostics.push([action,'FIX_REJECTED',{...identity,...summary}]), crmOwner:owner, crmToday:()=>phoneDate, crmId:()=> 'request-'+(++requestSequence), crmMessage:e=>e.message, crmSalesReady:async()=>{},
      normalizeFieldFix:async(longitude,latitude,source,accuracyMeters)=>{
        if(photo.normalizeFailure) throw Error('转换位置时断网')
        return json({longitude,latitude,accuracyMeters,source:'APP_NATIVE'})
      },
      crmLocationEvidence:async (maxAccuracy,timeout,onTimeout)=>{gps++;if(photo.gpsTimeout){onTimeout(photo.gpsTimeout);throw Error('定位超时')}const location=photo.fix?await photo.fix(maxAccuracy):{latitude:30,longitude:120,accuracyMeters:12,source:'APP_NATIVE'};return {requestedAt:1000,observedAt:1100,location:json(location)}}, crmObject:r=>json(r.data),
      crmCall:async(path,method='GET',body=null)=>{if(method==='GET')reads++;else writes.push({path,body:JSON.parse(JSON.stringify(body))});const value=await handler(path,method,body);return {data:path.endsWith('/attendance-context')?{businessDate:value?.businessDate||'2026-11-12',captureUntil:'2026-11-12T20:00:00Z',serverTime:'2026-11-12T01:00:00Z',checkInPhotoRequired:!!photo.in,checkOutPhotoRequired:!!photo.out,allowResume:true,locationEnabled:true,locationSampleIntervalSeconds:5,locationUploadIntervalSeconds:60,minimumLocationAccuracyMeters:100,offlineUploadDeadlineMinutes:120,workDay:value}:value}}
    },
    './field-storage.uts': {fieldStorageScope:()=>session.tenantId+':'+session.userId,fieldStorageDurable:()=>true,
      readFieldValue:async(s,k)=>{const value=json(storage.get(s+'|'+k)??null);if(photo.onRead)await photo.onRead(k);return value},writeFieldValue:async(s,k,v)=>storage.set(s+'|'+k,JSON.parse(JSON.stringify(v))),clearFieldValue:async(s,k)=>storage.delete(s+'|'+k)}
  }
  const source=fs.readFileSync(__dirname+'/../app/services/attendance.uts','utf8')
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const ctx={exports:{},require:n=>modules[n],uni:{getStorageSync:()=>'',setStorageSync:()=>{}},Error,Date,Promise,JSON}
  vm.createContext(ctx)
  vm.runInContext("Object.prototype.getBoolean=function(k){return typeof this[k]==='boolean'?this[k]:null}; Object.prototype.getString=function(k){return typeof this[k]==='string'?this[k]:null}; Object.prototype.getJSON=function(k){return typeof this[k]==='object'?this[k]:null}; Object.prototype.getNumber=function(k){return typeof this[k]==='number'?this[k]:null}",ctx)
  vm.runInContext(code,ctx)
  return {api:ctx.exports,diagnostics,session,storage,writes,captures,uploads,deleted,respond:f=>handler=f,phoneDate:value=>{phoneDate=value},deny:()=>permission=false,gps:()=>gps,reads:()=>reads}
}
test('fresh fix deadline has one diagnostic with the same punch command for camera and direct check-in or check-out', async()=>{
  const gpsTimeout = {reason:'ACCURACY',count:3,requestedAt:1000,sampledAt:1010,accuracyMeters:115}
  for(const camera of [false,true]) for(const checkout of [false,true]) {
    const f=fixture(new Map(),{in:camera,out:camera,gpsTimeout})
    f.respond(()=>checkout?day('ACTIVE'):null)
    await assert.rejects(f.api.punchAttendance(checkout), /定位超时/)
    const reports=f.diagnostics.filter(e=>e[1]==='FIX_REJECTED')
    assert.equal(reports.length,1)
    const [[action,,data]]=reports
    assert.equal(action,checkout?'CHECK_OUT':'CHECK_IN')
    assert.equal(data.operationId,f.diagnostics.find(e=>e[1]==='FAILED')[2].operationId)
    assert.equal(data.workDayId,checkout?'day':'');assert.equal(data.reason,'ACCURACY')
    assert.equal(f.writes.length,0);assert.equal(f.uploads.length,0)
  }
})
test('failed check-in takes a new fix and a new command after server reconciliation',async()=>{
  const store=new Map(), first=fixture(store)
  first.respond((p,m)=>{if(m==='GET')return null;throw Error('network')})
  await assert.rejects(first.api.punchAttendance(false),/network/)
  assert.equal(first.api.attendance.pending,true);assert.equal(store.size,1)
  const restarted=fixture(store);restarted.respond((p,m)=>{if(m==='GET')return null;return day('ACTIVE')})
  await restarted.api.punchAttendance(false)
  assert.equal(first.writes[0].body.clientInstanceId,restarted.writes[0].body.clientInstanceId)
  assert.notEqual(first.writes[0].body.idempotencyKey,restarted.writes[0].body.idempotencyKey);assert.equal(restarted.gps(),1);assert.equal(store.size,0)
})
test('already active sign-in and finished sign-out reconcile without a second write',async()=>{
  const f=fixture();await f.api.punchAttendance(false);assert.equal(f.writes.length,0);assert.equal(f.gps(),0)
  f.respond(()=>day('FINISHED'));await f.api.punchAttendance(true);assert.equal(f.writes.length,0)
})
test('only a known missing day is not-started; denied reads cannot turn into check-in',async()=>{
  const f=fixture();f.respond(()=>{throw Error('permission denied')})
  await assert.rejects(f.api.punchAttendance(false),/permission denied/);assert.equal(f.gps(),0);assert.equal(f.writes.length,0)
  f.respond(()=>null);assert.equal(await f.api.attendanceStatus(),'NOT_STARTED')
})
test('display reads coalesce and expire independently from fresh mutation validation',async()=>{
  const f=fixture();let finish;f.respond(()=>new Promise(r=>finish=r))
  const a=f.api.refreshAttendance(),b=f.api.refreshAttendance();assert.equal(f.reads(),1);finish(day('ACTIVE'));await Promise.all([a,b])
  await f.api.refreshAttendance();assert.equal(f.reads(),1)
  f.respond(()=>day('ACTIVE'));await f.api.punchAttendance(false);assert.equal(f.reads(),2)
})
test('account switch discards a late day and does not acquire location or write',async()=>{
  const f=fixture();let finish;f.respond(()=>new Promise(r=>finish=r))
  const action=f.api.punchAttendance(false);await new Promise(setImmediate);f.session.userId='two';finish(day('ACTIVE'))
  await assert.rejects(action,/账号已变更/);assert.equal(f.api.attendance.day,null);assert.equal(f.gps(),0);assert.equal(f.writes.length,0)
})
test('sign-out conflict preserves the request for retry and permission blocks capture',async()=>{
  const f=fixture();f.respond((p,m)=>{if(m==='POST')throw Error('请先完成当前拜访');return day('ACTIVE')})
  await assert.rejects(f.api.punchAttendance(true),/当前拜访/);assert.equal(f.writes[0].path,'/sales/work-days/day/check-out');assert.equal(f.api.attendance.busy,false)
  f.deny();await assert.rejects(f.api.punchAttendance(true),/无打卡权限/);assert.equal(f.gps(),1)
})

test('business-date and pending command are restored from server context, not phone midnight',async()=>{
  const f=fixture(new Map([['tenant:one|punch:2026-11-11:out',{priorSessionId:'segment',path:'/sales/work-days/day/check-out',command:{idempotencyKey:'retained',clientOccurredAt:'2026-11-11T18:00:00Z',location:{latitude:30,longitude:120}}}]]))
  f.respond((p,m)=>m==='GET'?{...day('ACTIVE'),businessDate:'2026-11-11'}:{...day('FINISHED'),businessDate:'2026-11-11'})
  await f.api.refreshAttendance();assert.equal(f.api.attendance.businessDate,'2026-11-11');assert.equal(f.api.attendance.pending,true)
  await f.api.punchAttendance(true);assert.notEqual(f.writes[0].body.idempotencyKey,'retained');assert.equal(f.gps(),1)
})

test('offline context refresh at phone midnight preserves the work period until its server cutoff',async()=>{
  const f=fixture()
  await f.api.refreshAttendance(true)
  const cutoff=f.api.attendance.captureUntil
  f.phoneDate('2026-11-13')
  f.respond(()=>{throw Error('网络连接失败')})
  await assert.rejects(f.api.refreshAttendance(true),/网络连接失败/)
  assert.equal(f.api.attendance.day.sessionId,'segment')
  assert.equal(f.api.attendance.captureUntil,cutoff)
})

test('finished work cannot be reopened by ordinary checkin; resume requires a reason and dedicated endpoint',async()=>{
  const f=fixture();f.respond((p,m)=>day(m==='GET'?'FINISHED':'ACTIVE'))
  await assert.rejects(f.api.punchAttendance(false),/填写原因/);assert.equal(f.gps(),0)
  await assert.rejects(f.api.resumeAttendance('  '),/恢复作业原因/);assert.equal(f.writes.length,0)
  await f.api.resumeAttendance('  客户追加拜访  ')
  assert.equal(f.writes[0].path,'/sales/work-days/day/resume');assert.equal(f.writes[0].body.reason,'客户追加拜访')
})
test('resume retry preserves its reason but replaces old location evidence after state reconciliation',async()=>{
  const storage=new Map(),f=fixture(storage);f.respond((p,m)=>{if(m==='GET')return day('FINISHED');throw Error('network')})
  await assert.rejects(f.api.resumeAttendance('追加拜访'),/network/)
  const retry=fixture(storage);retry.respond((p,m)=>day(m==='GET'?'FINISHED':'ACTIVE'))
  await retry.api.resumeAttendance('追加拜访');assert.equal(retry.writes[0].body.reason,'追加拜访');assert.notEqual(f.writes[0].body.idempotencyKey,retry.writes[0].body.idempotencyKey);assert.equal(retry.gps(),1)
})

test('a stale context response cannot overwrite a successful checkout receipt',async()=>{
 const f=fixture();let finishWrite,finishRead
 f.respond((p,m)=>m==='POST'?new Promise(r=>finishWrite=r):day('ACTIVE'))
 const action=f.api.punchAttendance(true);await new Promise(setImmediate)
 f.respond(()=>new Promise(r=>finishRead=r))
 const stale=f.api.refreshAttendance(true);const rejected=assert.rejects(stale,/状态已更新/)
 finishWrite(day('FINISHED'));await action
 finishRead(day('ACTIVE'));await rejected
 assert.equal(f.api.attendance.day.status,'FINISHED');assert.equal(f.api.attendance.pending,false)
})

test('photo check-in resumes the original upload after reopening without retaking or starting twice', async () => {
  const storage = new Map(), first = fixture(storage, {in:true,uploadFailure:true})
  first.respond(() => null)
  await assert.rejects(first.api.punchAttendance(false), /上传中断/)
  const retry = fixture(storage, {in:true})
  retry.respond((p,m) => m === 'GET' ? null : day('ACTIVE'))
  await retry.api.refreshAttendance(true)
  assert.equal(retry.api.attendance.pendingPhoto,true)
  await retry.api.punchAttendance(false)
  assert.deepEqual(first.uploads[0], retry.uploads[0])
  assert.equal(retry.captures.length,0)
  assert.equal(retry.deleted.length,1)
  assert.equal(storage.size,0)
})
test('a photo survives an interruption before coordinates have been normalized', async () => {
  const storage = new Map(), first = fixture(storage, {out:true,normalizeFailure:true})
  first.respond(() => day('ACTIVE'))
  await assert.rejects(first.api.punchAttendance(true), /断网/)
  const retry = fixture(storage, {out:true})
  retry.respond((p,m) => day(m === 'GET' ? 'ACTIVE' : 'FINISHED'))
  await retry.api.punchAttendance(true)
  assert.equal(retry.uploads[0].command.idempotencyKey, first.captures[0])
  assert.equal(retry.uploads[0].command.clientOccurredAt,'2026-11-12T01:02:00Z')
  assert.equal(retry.uploads[0].command.location.accuracyMeters,7)
  assert.equal(retry.captures.length,0)
  assert.equal(storage.size,0)
})
test('a cancelled camera sends nothing and a resume obeys the sign-in photo switch with its original reason', async () => {
  const cancelled = fixture(new Map(),{out:true,cancel:true})
  cancelled.respond(() => day('ACTIVE'))
  await assert.rejects(cancelled.api.punchAttendance(true),/已取消/)
  assert.equal(cancelled.storage.size+cancelled.uploads.length+cancelled.writes.length,0)
  const resume = fixture(new Map(),{in:true,out:false})
  resume.respond((p,m) => day(m === 'GET' ? 'FINISHED' : 'ACTIVE'))
  await resume.api.resumeAttendance('继续外勤')
  assert.equal(resume.uploads[0].path,'/sales/work-days/day/resume')
  assert.equal(resume.uploads[0].command.reason,'继续外勤')
})

test('retaking preserves the previous photo on cancel and replaces it only when a new one is saved', async () => {
  const storage = new Map(), first = fixture(storage,{in:true,uploadFailure:true})
  first.respond(() => null)
  await assert.rejects(first.api.punchAttendance(false), /上传中断/)
  const old = first.uploads[0], cancelled = fixture(storage,{in:true,cancel:true})
  cancelled.respond(() => null)
  await assert.rejects(cancelled.api.punchAttendance(false,true), /已取消/)
  assert.equal(cancelled.deleted.length,0)
  const retry = fixture(storage,{in:true})
  retry.respond((p,m) => m === 'GET' ? null : day('ACTIVE'))
  await retry.api.punchAttendance(false,true)
  assert.notEqual(retry.uploads[0].file,old.file)
  assert.equal(retry.deleted.length,2)
  assert.equal(storage.size,0)
})

test('server rejection of a photo fix forces a new capture on the next normal punch, including after restart', async () => {
  const storage = new Map(), first = fixture(storage, {in:true,accuracyRejected:true})
  first.respond(() => null)
  await assert.rejects(first.api.punchAttendance(false), /定位精度/)
  const cancelled = fixture(storage, {in:true,cancel:true})
  cancelled.respond(() => null)
  await assert.rejects(cancelled.api.punchAttendance(false), /已取消/)
  assert.equal(cancelled.uploads.length,0)
  const retry = fixture(storage,{in:true})
  retry.respond((path,method) => method === 'GET' ? null : day('ACTIVE'))
  await retry.api.punchAttendance(false)
  assert.equal(retry.captures.length,1)
  assert.notEqual(retry.uploads[0].file, first.uploads[0].file)
  assert.notEqual(retry.uploads[0].command.idempotencyKey, first.uploads[0].command.idempotencyKey)
  assert.equal(storage.size,0)
})

test('attendance photo captures the new position after the camera returns even on a short shot', async () => {
  let longitude = 120, camera
  const samples = []
  const source = fs.readFileSync(__dirname+'/../app/services/attendance-photo.uts','utf8')
  const code = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const ctx = { exports:{}, require:name => name === './work-photo.uts' ? {prepareWorkPhoto:async path=>({path,format:'jpeg'})} : name === './crm.uts' ? {crmOwner:()=>'owner'} : {
    requestDeviceLocation:resolve=>{samples.push(longitude);resolve({longitude,latitude:30,accuracy:5,coordinateSystem:'WGS84',observedAt:Date.now()})}
  }, uni:{env:{USER_DATA_PATH:'/app'}, chooseImage:args=>{camera=args}, getImageInfo:args=>args.success({width:300,type:'jpeg'}),
    compressImage:args=>args.success({tempFilePath:'compressed.jpg'}),getFileSystemManager:()=>({access:args=>args.success(),copyFile:args=>args.success()})} }
  vm.runInNewContext(code,ctx)
  const capture = ctx.exports.capturePunchPhoto('punch',0,100)
  await new Promise(setImmediate)
  longitude = 121; camera.success({tempFilePaths:['photo.jpg']})
  assert.equal((await capture).rawFix.longitude,121)
  assert.deepEqual(samples,[121])
  const cancelled = ctx.exports.capturePunchPhoto('next',0,100)
  await new Promise(setImmediate)
  camera.fail({errCode:1101001,errMsg:'cancel'})
  await assert.rejects(cancelled,/已取消/)
  assert.deepEqual(samples,[121])
})

test('an on-show read before the photo is durable cannot erase pending status after an upload failure',async()=>{
  const options={in:true,uploadFailure:true};let closeCamera,finishRead
  options.waitCamera=()=>new Promise(r=>closeCamera=r)
  const f=fixture(new Map(),options);f.respond(()=>null)
  const action=f.api.punchAttendance(false);await new Promise(setImmediate)
  options.onRead=key=>key.endsWith(':resume')?new Promise(r=>finishRead=r):Promise.resolve()
  const older=f.api.refreshAttendance(true);await new Promise(setImmediate)
  closeCamera();await assert.rejects(action,/上传中断/)
  finishRead();await older
  assert.equal(f.api.attendance.pending,true);assert.equal(f.api.attendance.pendingPhoto,true)
})

for (const [action,prior,next] of [['check-in',null,'ACTIVE'],['check-out','ACTIVE','FINISHED'],['resume','FINISHED','ACTIVE']]) {
  test(action+' without a photo retries location after a poor fix and submits only the next accurate position',async()=>{
    let accurate=false
    const f=fixture(new Map(),{fix:maxAccuracy=>{
      assert.equal(maxAccuracy,100)
      if(!accurate)throw Error('定位误差超过 100 米')
      return {latitude:34,longitude:109,accuracyMeters:9,source:'APP_NATIVE'}
    }})
    f.respond((path,method)=>method==='GET'?(prior?day(prior):null):day(next))
    const send=()=>action==='resume'?f.api.resumeAttendance('客户追加拜访'):f.api.punchAttendance(action==='check-out')
    await assert.rejects(send(),/定位误差/);assert.equal(f.writes.length,0);assert.equal(f.api.attendance.busy,false)
    accurate=true;const receipt=await send()
    assert.equal(f.gps(),2);assert.equal(f.writes.length,1);assert.equal(receipt.status,next)
    assert.deepEqual(f.diagnostics.map(e=>e[1]),['STARTED','FAILED','STARTED','FIX_ACQUIRED','SUCCEEDED'])
    const fix = f.diagnostics[3][2]
    assert.equal(fix.requestedAt,1000);assert.equal(fix.sampledAt,1100);assert.equal(fix.accuracyMeters,9)
    assert.equal(fix.latitude,undefined);assert.equal(fix.operationId,f.writes[0].body.idempotencyKey)
    assert.deepEqual(f.writes[0].body.location,{latitude:34,longitude:109,accuracyMeters:9,source:'APP_NATIVE'})
  })
}

test('voice enrollment rejection survives reopening and requires a new photo and location before posting', async () => {
  const storage = new Map()
  const first = fixture(storage, {in:true, voiceRequired:true, longitude:120})
  first.respond(() => null)
  await assert.rejects(first.api.punchAttendance(false), /需要登记本人声音/)
  const previous = first.uploads[0]
  const options = {in:true, longitude:121, gpsTimeout:{reason:'TIMEOUT'}}
  const resumed = fixture(storage, options)
  resumed.respond((path, method) => method === 'GET' ? null : day('ACTIVE'))
  await assert.rejects(resumed.api.punchAttendance(false), /定位超时/)
  assert.equal(resumed.uploads.length, 0)
  options.gpsTimeout = null
  await resumed.api.punchAttendance(false)
  const current = resumed.uploads[0]
  assert.notEqual(current.file, previous.file)
  assert.notEqual(current.command.idempotencyKey, previous.command.idempotencyKey)
  assert.equal(previous.command.location.longitude, 120)
  assert.equal(current.command.location.longitude, 121)
})

test('a definitive unfinished-visits refusal clears only the rejected checkout and never reuses an old fix or photo',async()=>{
 for(const camera of [true,false]) {
  const f=fixture(new Map(),{out:camera})
  f.respond((p,m)=>{if(m==='POST')throw Error('UNFINISHED_VISITS');return day('ACTIVE')})
  await assert.rejects(f.api.punchAttendance(true),/UNFINISHED_VISITS/)
  assert.equal(f.api.attendance.pending,false);assert.equal(f.api.attendance.pendingPhoto,false)
  assert.equal(f.storage.size,0);assert.equal(f.deleted.length,camera?1:0)
  f.respond((p,m)=>day(m==='POST'?'FINISHED':'ACTIVE'))
  await f.api.punchAttendance(true)
  const sent=camera?f.uploads.map(x=>x.command):f.writes.map(x=>x.body)
  assert.equal(sent.length,2);assert.notEqual(sent[0].idempotencyKey,sent[1].idempotencyKey)
  assert.equal(camera?f.captures.length:f.gps(),2)
 }
})
