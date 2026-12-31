const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
const flush=()=>new Promise(setImmediate)
const fieldworkModule={exports:{},require:()=>({}),Date}
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/services/visit-fieldwork.uts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,fieldworkModule)
const visitsModule={exports:{},require:()=>({}),Date}
vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/services/visits.uts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,visitsModule)
let commandSequence=0
function fixture(storage=new Map()) {
 let owner='tenant:user';const calls=[],modals=[],events=[],diagnostics=[],hooks={};let finish=async()=>{},photos=async()=>{},takePhoto=async()=>{}
 const modules={
  '../../services/visits.uts':visitsModule.exports,
  '../../services/visit-recording-time.uts':{pendingVisitRecordingTime:(local,_,ms)=>local.reduce((sum,v)=>sum+v.durationMs,ms)},'../../services/work-diagnostics.uts':{recordWorkDiagnostic:(action,stage,details)=>diagnostics.push({action,stage,...details})},
  '../../services/work-diagnostic-reason.uts':{workDiagnosticReason:()=> 'LOCATION'},'../../services/location.uts':{workPermissionIssue:()=>'',workLocationIssue:()=>''},'../../services/voice-profile.uts':{takeEnrolledAction:()=>false},'../../services/attendance.uts':{attendance:{serverOffset:0},attendanceClock:date=>date.slice(11,16)},
  '../../services/crm.uts':{workFixTimeoutReporter:()=>()=>{},crmOwner:()=>owner,crmObject:r=>({getString:k=>r[k]??null,getNumber:k=>r[k]??null,getBoolean:k=>r[k]??null}),crmMessage:e=>e.message,crmId:()=> 'completion-'+(++commandSequence),crmLocation:async()=>{events.push('locate');return {longitude:120.1,latitude:30.2,accuracyMeters:10,source:'APP_NATIVE'}},crmRecentVisitLocation:p=>p?.location??null,crmLocationEvidence:async()=>{events.push('locate');return {observedAt:Date.now(),location:{longitude:120.1,latitude:30.2,accuracyMeters:10,source:'APP_NATIVE'}}},crmCall:(url,method,body)=>url.endsWith('/evidence')?Promise.resolve({storefrontPhotoCount:1,requiredStorefrontPhotoCount:1,storefrontPhotoSatisfied:true}):new Promise((resolve,reject)=>calls.push({url,method,body,resolve,reject}))},
  '../../services/visit-workbench.uts':{visitBoardTime:()=>'',rememberVisitReceipt:()=>{}},
  '../../services/customer-nearby.uts':{nearbyDistance:(lo,la,tl,ta)=>Math.hypot(lo-tl,la-ta)*111000,nearbyDistanceText:m=>Math.round(m)+'米'},
  '../../services/offline-visit.uts':{needsStoreConfirmation:()=>false,pendingLocalVisit:()=>null,localVisit:()=>null,removeLocalVisit:()=>{},visitKits:()=>[]},
  '../../services/crm-media.uts':{crmPhotoPending:p=>!p.uploaded&&!p.rejection&&p.captureSource!=='FILE_IMPORT',crmTakePhoto:()=>{events.push('camera');return takePhoto()},crmMediaOwner:()=>owner,crmFinishRecording:()=>{events.push('stop');return finish()},crmUploadPhotos:()=>{events.push('photos');return photos()},crmUpload:()=>{throw Error('completion must not wait for the audio upload queue')},crmCompleteRecording:()=>events.push('queue'),crmEndingVisit:()=>true,crmClearEndingVisit:()=>events.push('clear-ending'),crmRecorder:{},crmUserPaused:()=>true,crmRecording:()=>false,crmMedia:()=>({photos:[],recordings:[]})},
  '../../services/crm-departure.uts':{crmDeparture:{},stopCrmDeparture:()=>events.push('stop-monitor')},
  '../../services/visit-fieldwork.uts':{...fieldworkModule.exports,visitFieldworkBody:d=>d,validateVisitFieldwork:()=>[],visitServerFieldError:m=>m==='请在门店补拍现场照片'?{field:'photos',message:m}:m==='请选择接待人'?{field:'contacts',message:m}:null},
  '../../services/visit-policy.uts':{emptyCaptureRules:()=>({maximumLocationAccuracyMeters:100})},
  '../../services/session.uts':{session:{authenticated:true},hasPermission:key=>['sales:evidence:own:write','sales:visit:own:write'].includes(key)},'../../services/api.uts':{apiErrorMessage:code=>code},
  '../../services/customer-cache.uts':{invalidateCustomerCache:()=>events.push('invalidate')},'../../services/config.uts':{appEnvironment:{environment:'test'}}}
 const ctx={exports:{},getCurrentPages:()=>[],require:n=>modules[n]??{},ref:value=>({value}),computed:f=>({get value(){return f()}}),watch:()=>{},nextTick:f=>f(),onBackPress:()=>{},onLoad:f=>hooks.load=f,onShow:f=>hooks.show=f,onHide:f=>hooks.hide=f,onUnload:f=>hooks.unload=f,Promise,Error,Map,Date,console,setInterval,clearInterval,uni:{getStorageSync:k=>storage.get(k)??'',setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k),showToast:v=>events.push(v.title),showModal:v=>modals.push(v),navigateBack:()=>events.push('back'),redirectTo:({url})=>events.push(url)}}
 const source=fs.readFileSync('app/pages/crm-visit/crm-visit.uvue','utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
   + '\nexports.audio = { recordingProblem, recordingNotice, recordingInterrupted, rules, openRecordings, sheet, offlineMode, startRecording, retainAndContinue, canRetainMissing, retainOnly, canRetainOnly, rejectedAudioHint, pendingRecordingTotal };'
   + '\nexports.followup = { openFollowupDate, closeSheet, firstFollowupDay, followupPickerDay, followupDateLabel, chooseNextDate, clearFollowup };'
 vm.runInNewContext(ts.transpileModule(source+'\npageVisible = true; owner=crmOwner(); exports.api={confirmCancellation,confirmInterruption,onlineWriteBlocked,supplementPending,pendingError,arrivalMs,refreshFollowupDay,canSupplement,needsSupplement,supplementBlockReason,saveDraft,saveDraftAndLeave,requiredPhotos,offlineName,selectedPeople,reload,retryPending,pendingDraft,confirmPendingCancel,minimumRecordingSeconds,confirmedRecordingTotal,remindPaused,visibleAgain:()=>{pageVisible=true},distanceLabel,refreshVisitDistance,setDistanceTarget:(t)=>{distanceTarget=t},media,visiblePhotoCount,pendingMaterials,takePhoto,photoCaptureActive,completeVisit,cancelVisit,interruptVisit,permissionMessage,interrupted,ready,busy,status,submitted,captureId,fieldwork,photoCount,note,outcome,fieldErrors,error,completionStage};',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
 const mediaModule = modules['../../services/crm-media.uts']
 mediaModule.crmStartRecording = id => events.push('start microphone ' + id)
 mediaModule.crmRefreshRecordingStatus = id => events.push('refresh microphone ' + id)
 const a=ctx.exports.api;a.audio={ ...ctx.exports.audio, recorder: mediaModule.crmRecorder };a.ready.value=true;a.status.value='CHECKED_IN';a.captureId.value='capture';a.photoCount.value=1;a.outcome.value='CONTACTED'
 Object.assign(a.fieldwork.value,{businessStatus:'OPEN',nextAction:'PROPOSAL'})
 return{a,modals,mediaModule,fields:modules['../../services/visit-fieldwork.uts'],runtime:ctx,offline:modules["../../services/offline-visit.uts"],followup:ctx.exports.followup,calls,events,diagnostics,storage,hooks,evidenceWith:f=>modules['../../services/crm.uts'].crmLocationEvidence=f,validityWith:f=>modules['../../services/crm.uts'].crmRecentVisitLocation=f,locationWith:f=>modules['../../services/crm.uts'].crmLocationEvidence=async()=>({observedAt:Date.now(),location:await f()}),mediaWith:f=>modules['../../services/crm-media.uts'].crmMedia=f,revokeGps:()=>{const rules=modules['../../services/location.uts'];rules.workPermissionIssue=rules.workLocationIssue=()=>'定位未授权'},leave:()=>hooks.unload(),delayTakePhoto:f=>takePhoto=f,delayFinish:f=>finish=f,delayPhotos:f=>photos=f,switchOwner:()=>owner='other',invalid:()=>modules['../../services/visit-fieldwork.uts'].validateVisitFieldwork=()=>[{field:'contacts',message:'请选择接待人'}]}
}
test('missing-segment continuation always requests explicit confirmation from the same active visit page',async()=>{
 for(const scenario of ['confirm','cancel','hidden','changedAccount','saving','ended']){
   const {a,modals,mediaModule,events,leave,switchOwner}=fixture()
   Object.assign(a.audio.recorder,{phase:'save-error',captureId:'capture',owner:'tenant:user',mediaRevision:1,missingSegment:true})
   mediaModule.crmUserPaused=()=>false
   const continued=[]
   mediaModule.crmRetainAndContinue=async(id,current)=>{assert.equal(current(),true);continued.push(id)}
   assert.equal(a.audio.canRetainMissing.value,true)
   const pending=a.audio.retainAndContinue()
   assert.equal(modals.length,1)
   assert.match(modals[0].content,/暂不计入录音时长/)
   assert.deepEqual(continued,[])
   if(scenario==='hidden')leave()
   if(scenario==='changedAccount')switchOwner()
   if(scenario==='saving')a.audio.recorder.phase='saving'
   if(scenario==='ended')a.status.value='CHECKED_OUT'
   modals[0].success({confirm:scenario!=='cancel'})
   await pending
   assert.deepEqual(continued,scenario==='confirm'?['capture']:[])
   assert.equal(a.busy.value,false)
   assert.ok(!events.includes('stop')&&!events.includes('queue'))
 }
})
test('a paused or cancelled visit can retain missing evidence only after separate confirmation, without resuming or submitting',async()=>{
  for(const action of ['paused','cancelled','reject','switched','left','saving']){
    const f=fixture(), {a,mediaModule,events,modals}=f
    Object.assign(a.audio.recorder,{phase:'save-error',captureId:'capture',owner:'tenant:user',mediaRevision:1,missingSegment:true})
    if(action==='cancelled'){
      f.delayFinish(async()=>{throw Error('录音保存失败')})
      const cancel=a.cancelVisit();await flush()
      assert.equal(f.calls[0].url,'/sales/me/visits/capture/cancel')
      f.calls[0].resolve({});await cancel
      assert.equal(a.status.value,'CANCELLED');assert.ok(!events.includes('back'))
    }
    assert.equal(a.audio.canRetainMissing.value,false)
    assert.equal(a.audio.canRetainOnly.value,true)
    const retained=[]
    mediaModule.crmRetainWithoutRecording=async(id,current)=>{assert.equal(current(),true);retained.push(id)}
    const pending=a.audio.retainOnly()
    assert.equal(modals.length,1)
    assert.match(modals[0].content,/不会启动麦克风或提交拜访/)
    assert.deepEqual(retained,[])
    if(action==='switched') f.switchOwner()
    if(action==='left') f.leave()
    if(action==='saving') a.audio.recorder.phase='saving'
    modals[0].success({confirm:action!=='reject'})
    await pending
    assert.deepEqual(retained,['paused','cancelled'].includes(action)?['capture']:[])
    assert.ok(!events.includes('queue')&&!events.some(e=>e.startsWith('start microphone')))
    assert.equal(f.calls.length,action==='cancelled'?1:0)
    assert.equal(a.busy.value,false)
  }
})
test('optional follow-up picker opens at tomorrow without setting a date until confirmed',()=>{
 const {a,followup,events}=fixture()
 a.fieldwork.value.nextContactDate=''
 followup.openFollowupDate()
 const first=followup.firstFollowupDay.value
 assert.equal(followup.followupPickerDay.value,first)
 assert.equal(a.fieldwork.value.nextContactDate,'')
 assert.equal(followup.followupDateLabel.value,'请选择（明天起）')
 a.fieldwork.value.nextContactDate='1970-01-01'
 assert.equal(followup.followupPickerDay.value,first)
 assert.match(followup.followupDateLabel.value,/请重新选择/)
 followup.chooseNextDate('1970-01-01')
 assert.match(events.at(-1),/明天/)
 followup.closeSheet()
 followup.chooseNextDate(first)
 assert.equal(a.fieldwork.value.nextContactDate,'1970-01-01')
 followup.openFollowupDate()
 followup.chooseNextDate(first)
 assert.equal(a.fieldwork.value.nextContactDate,first)
 followup.openFollowupDate()
 followup.chooseNextDate('2098-04-10')
 assert.equal(followup.followupPickerDay.value,'2098-04-10')
 followup.clearFollowup()
 assert.equal(a.fieldwork.value.nextContactDate,'')
})
test('offline visit can start a manual recording and complete with zero network or GPS calls',async()=>{
 const {a,offline,calls,events}=fixture()
 const draft={capture:'offline-1',kit:{offset:0},ended:0}
 offline.localVisit=()=>draft
 offline.saveLocalVisit=(owner,row)=>{assert.equal(owner,'tenant:user');assert.equal(row,draft);events.push('save')}
 a.captureId.value=draft.capture
 a.audio.offlineMode.value=true
 a.audio.rules.value.automaticRecording=false
 a.audio.openRecordings()
 assert.equal(a.audio.sheet.value,'recording')
 a.audio.startRecording()
 await a.completeVisit()
 assert.equal(a.error.value,'')
 assert.equal(a.submitted.value,true)
 assert.equal(calls.length,0)
 assert.deepEqual(events.slice(0,5),['refresh microphone offline-1','start microphone offline-1','stop','save','queue'])
 assert.equal(JSON.parse(draft.result).offlineEndedAt,new Date(draft.ended).toISOString())
})
test('visit recording shows the current input state and refreshes both measurements when opened', () => {
  const {a, calls, events} = fixture()
  const audio = a.audio
  audio.rules.value.automaticRecording = true
  audio.recordingProblem.value = '上次启动失败'
  Object.assign(audio.recorder, {captureId: 'capture', owner: 'tenant:user', phase: 'starting', message: '正在连接麦克风'})
  assert.equal(audio.recordingInterrupted.value, false)
  assert.equal(audio.recordingNotice.value, '正在连接麦克风')
  Object.assign(audio.recorder, {phase: 'interrupted', message: '麦克风被系统占用'})
  assert.equal(audio.recordingInterrupted.value, true)
  assert.equal(audio.recordingNotice.value, '麦克风被系统占用')
  Object.assign(audio.recorder, {phase: 'recording', message: ''})
  assert.equal(audio.recordingInterrupted.value, false)
  assert.equal(audio.recordingNotice.value, '')
  audio.openRecordings()
  assert.ok(events.includes('refresh microphone capture'))
  assert.equal(calls.at(-1).url, '/sales/me/visits/capture/recordings')
})
test('complete checks photos and location before stopping recording, then submits once despite rapid taps',async()=>{
 const f=fixture();let finish,photos;f.delayFinish(()=>new Promise(r=>finish=r));f.delayPhotos(()=>new Promise(r=>photos=r))
 const pending=f.a.completeVisit();await f.a.completeVisit();assert.deepEqual(f.events,['photos']);assert.equal(f.calls.length,0)
 photos();await flush();assert.deepEqual(f.events,['photos','locate','stop']);assert.equal(f.calls.length,0);finish();await flush();assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,'/sales/me/visits/capture/complete');assert.equal(f.calls[0].body.checkout.location.longitude,120.1)
 f.calls[0].resolve({});await pending;assert.equal(f.a.status.value,'CHECKED_OUT');assert.equal(f.a.busy.value,false);assert.equal(f.events.filter(v=>v.startsWith('/pages/visit-verification/visit-verification?') && v.endsWith('&submitted=1')).length,1);assert.ok(f.events.includes('queue'))
})
test('uncertain completion reconciles server state then replaces its old checkout fix and mutation identity',async()=>{
 const f=fixture();const pending=f.a.completeVisit();await flush();const old=f.calls[0].body;f.calls[0].reject(Error('网络中断'));await pending
 const retry=fixture(f.storage);retry.a.note.value='用户重进页面';const p=retry.a.completeVisit();await flush()
 assert.deepEqual(retry.events,[]);assert.equal(retry.calls[0].url,'/sales/me/visits/capture');assert.equal(retry.calls[0].method,undefined)
 retry.calls[0].resolve({status:'CHECKED_IN'});await flush()
 assert.deepEqual(retry.events,['locate']);assert.notEqual(retry.calls[1].body.checkout.idempotencyKey,old.checkout.idempotencyKey)
 assert.deepEqual(JSON.parse(JSON.stringify(retry.calls[1].body.result)),JSON.parse(JSON.stringify(old.result)))
 retry.calls[1].resolve({});await p;assert.equal(retry.storage.size,0)
})
test('a confirmed checkout receipt is recovered without another checkout point or event',async()=>{
 const f=fixture();const pending=f.a.completeVisit();await flush();f.calls[0].reject(Error('网络中断'));await pending
 const retry=fixture(f.storage);const p=retry.a.completeVisit();await flush();retry.calls[0].resolve({status:'CHECKED_OUT'});await flush()
 assert.deepEqual(retry.events,[]);assert.equal(retry.calls[1].body.checkout,null)
 retry.calls[1].resolve({});await p;assert.equal(retry.a.submitted.value,true)
})
test('required-field rejection leaves form editable and focuses the exact field',async()=>{
 const f=fixture();f.invalid();await f.a.completeVisit();assert.equal(f.calls.length,0);assert.equal(f.a.fieldErrors.value[0].field,'contacts');assert.deepEqual(f.events,['请选择接待人'])
})
test('cancel ignores form requirements, stops recording, prevents duplicate requests and keeps the local draft',async()=>{
 const f=fixture();f.invalid();f.a.note.value='取消前的本机草稿';let finish;f.delayFinish(()=>new Promise(r=>finish=r));const p=f.a.cancelVisit();await f.a.cancelVisit();assert.deepEqual(f.events,['stop']);assert.equal(f.calls.length,0)
 finish();await flush();assert.equal(f.calls[0].url,'/sales/me/visits/capture/cancel');f.calls[0].reject(Error('网络中断'));await p;assert.equal(f.a.submitted.value,false);assert.ok(!f.events.includes('back'))
 f.delayFinish(async()=>{});const retry=f.a.cancelVisit();await flush();f.calls[1].resolve({});await retry;assert.equal(f.a.status.value,'CANCELLED');assert.ok(f.events.includes('back'))
 assert.equal(f.a.error.value,'')
 assert.equal(JSON.parse(f.storage.get('rigour.crm.result.v1.tenant%3Auser.capture')).note,'取消前的本机草稿')
 assert.equal(f.events.filter(e=>e==='stop-monitor').length,1)
})
test('changing accounts during preparation does not submit old visit or clear the new account',async()=>{
 const f=fixture();let finish;f.delayFinish(()=>new Promise(r=>finish=r));const p=f.a.completeVisit();await flush();f.switchOwner();finish();await p;assert.equal(f.calls.length,0);assert.ok(!f.events.includes('invalidate'))
})

test('a late completion receipt clears the acknowledged command without navigating another page',async()=>{
 const f=fixture();const pending=f.a.completeVisit();await flush();f.leave();f.calls[0].resolve({});await pending
 assert.equal(f.storage.size,0);assert.ok(f.events.includes('queue'));assert.ok(!f.events.includes('back'))
})

function checkedOutWithoutPhoto() {
 const f=fixture(),{a,runtime}=f
 a.status.value='CHECKED_OUT';a.photoCount.value=0;a.arrivalMs.value=Date.parse('2026-12-30T07:35:00Z')
 runtime.Date=class extends Date { static now(){return Date.parse('2026-12-30T08:38:00Z')} }
 a.refreshFollowupDay()
 return f
}
test('checked-out visits with missing photos open the location-required original camera and then offer submission',async()=>{
 const f=checkedOutWithoutPhoto(), {a,mediaModule}=f
 assert.equal(a.needsSupplement.value,true);assert.equal(a.canSupplement.value,true)
 const template=fs.readFileSync('app/pages/crm-visit/crm-visit.uvue','utf8').split('<script setup')[0]
 assert.match(template,/v-if="needsSupplement && canSupplement"[^>]+@click="takePhoto"/)
 assert.match(template,/v-else-if="needsSupplement \|\| onlineWriteBlocked"[^>]+@click="saveDraftAndLeave"/)
 const shots=[]
 mediaModule.crmTakePhoto=async(...args)=>shots.push(args)
 f.mediaWith(()=>({photos:[{id:'at-store',captureSource:'APP_CAMERA',uploaded:false}],recordings:[]}))
 await a.takePhoto()
 assert.deepEqual(shots,[['capture',true,100]])
 assert.equal(a.needsSupplement.value,false);assert.equal(a.status.value,'CHECKED_OUT')
 a.requiredPhotos.value=2;assert.equal(a.needsSupplement.value,true)
 a.photoCount.value=1;assert.equal(a.needsSupplement.value,false)
 assert.equal(f.calls.length,0)
})
test('supplement uses the server-adjusted Beijing day again at tap and permits a draft exit after midnight',async()=>{
 const {a,runtime,storage,calls,events}=checkedOutWithoutPhoto()
 runtime.Date=class extends Date { static now(){return Date.parse('2026-12-30T15:59:59Z')} }
 runtime.require('../../services/attendance.uts').attendance.serverOffset=1000
 await a.takePhoto()
 assert.equal(a.canSupplement.value,false);assert.match(a.supplementBlockReason.value,/签到当天/)
 a.note.value='保留本次拜访内容';a.saveDraftAndLeave()
 assert.equal(JSON.parse([...storage.values()][0]).note,a.note.value)
 assert.equal(a.submitted.value,false);assert.deepEqual(events,['back']);assert.equal(calls.length,0)
})
test('missing permission or time prevents a supplemental photo and a storage failure stays on the draft',async()=>{
 const {a,runtime,events,calls}=checkedOutWithoutPhoto()
 a.arrivalMs.value=NaN;await a.takePhoto();assert.match(a.supplementBlockReason.value,/签到时间/)
 a.arrivalMs.value=runtime.Date.now();runtime.require('../../services/session.uts').hasPermission=()=>false
 await a.takePhoto();assert.match(a.supplementBlockReason.value,/权限/)
 runtime.uni.setStorageSync=()=>{throw Error('storage full')}
 a.saveDraftAndLeave();assert.match(a.error.value,/草稿保存失败/)
 assert.equal(calls.length,0);assert.deepEqual(events,[])
})
test('submitted, cancelled, and switched-owner visits cannot capture, submit, or save over a draft',async()=>{
 for(const state of ['submitted','cancelled','owner']){
  const f=checkedOutWithoutPhoto(), {a,storage,events,calls}=f
  if(state==='submitted') a.submitted.value=true
  if(state==='cancelled') a.status.value='CANCELLED'
  if(state==='owner') f.switchOwner()
  await a.takePhoto();await a.completeVisit();a.saveDraftAndLeave()
  assert.equal(storage.size,0);assert.equal(calls.length,0);assert.deepEqual(events,[])
 }
})
test('a direct voice-enrollment return focuses missing photos without entering the submission flow',async()=>{
 const {a,events,calls,storage}=checkedOutWithoutPhoto()
 await a.completeVisit()
 assert.deepEqual(events,['请回到原门店补拍门头照']);assert.equal(calls.length,0);assert.equal(storage.size,0)
})
async function interruptedSubmission(){
 const f=fixture();const attempt=f.a.completeVisit();await flush()
 f.calls[0].reject(Error('网络中断'));await attempt
 return f.storage
}
test('a saved command that finds a new checkout must wait for photos and recheck evidence before retry',async()=>{
 const saved=await interruptedSubmission(),f=fixture(saved),{a,calls,events,runtime}=f
 a.arrivalMs.value=Date.now();a.refreshFollowupDay();a.photoCount.value=0
 const first=a.completeVisit();await flush()
 calls[0].resolve({status:'CHECKED_OUT'});await first
 assert.equal(calls.length,1);assert.equal(a.needsSupplement.value,true);assert.equal(saved.size,2)
 assert.deepEqual(events,['请回到原门店补拍门头照'])
 a.photoCount.value=1
 const crm=runtime.require('../../services/crm.uts'),original=crm.crmCall
 crm.crmCall=(url,...args)=>url.endsWith('/evidence')?Promise.resolve({storefrontPhotoCount:0,requiredStorefrontPhotoCount:1,storefrontPhotoSatisfied:false}):original(url,...args)
 const again=a.completeVisit();await flush();calls[1].resolve({status:'CHECKED_OUT'});await again
 assert.equal(calls.length,2);assert.equal(a.needsSupplement.value,true);assert.equal(saved.size,2)
 a.media.value={photos:[{captureSource:'APP_CAMERA',uploaded:false}],recordings:[]}
 crm.crmCall=original
 const finish=a.completeVisit();await flush();calls[2].resolve({status:'CHECKED_OUT'});await flush()
 assert.equal(events.at(-1),'photos');assert.equal(calls[3].body.checkout,null)
 calls[3].resolve({});await finish;assert.equal(saved.size,0)
})
test('lost response can be acknowledged after permission loss, but a pending write stays saved',async()=>{
 for(const accepted of [false,true]){
  const saved=await interruptedSubmission(),{a,runtime,calls,events}=fixture(saved)
  runtime.require('../../services/session.uts').hasPermission=()=>false
  a.photoCount.value=0
  const pending=a.completeVisit();await flush()
  calls[0].resolve({status:'CHECKED_OUT',resultSubmittedAt:accepted?'2026-12-30T08:12:00Z':null})
  await pending
  assert.equal(calls.length,1);assert.equal(a.submitted.value,accepted)
  assert.equal(saved.size,accepted?0:2);assert.ok(!events.includes('stop'))
  if(!accepted) assert.match(a.error.value,/无权提交/)
 }
})
test('visit write permission is checked before any online submission, cancellation or interruption',async()=>{
 const {a,runtime,calls,events,modals,storage}=fixture()
 runtime.require('../../services/session.uts').hasPermission=k=>k==='sales:evidence:own:write'
 assert.equal(a.onlineWriteBlocked.value,true)
 a.confirmCancellation();a.confirmInterruption()
 for(const action of [a.completeVisit,a.cancelVisit,a.interruptVisit]){
  a.error.value='';await action();assert.match(a.error.value,/无权提交/)
 }
 assert.equal(calls.length,0);assert.deepEqual(events,[]);assert.equal(modals.length,0)
 a.saveDraftAndLeave();assert.equal(storage.size,1);assert.deepEqual(events,['back'])
})
test('a local visit can still finish or cancel locally without online write grants',async()=>{
 for(const cancel of [true,false]){
  const {a,runtime,offline,mediaModule,events,calls}=fixture()
  runtime.require('../../services/session.uts').hasPermission=()=>false
  a.captureId.value='offline-capture';a.audio.offlineMode.value=true
  const draft={capture:'offline-capture',kit:{offset:0},ended:0};offline.localVisit=()=>draft
  offline.saveLocalVisit=()=>events.push('local-finish')
  mediaModule.cancelLocalCapture=()=>events.push('local-cancel')
  if(cancel) await a.cancelVisit();else await a.completeVisit()
  assert.equal(a.submitted.value,true);assert.equal(calls.length,0)
  assert.ok(events.includes(cancel?'local-cancel':'local-finish'))
 }
})
test('photo button reports pending work, blocks duplicate taps and recovers after cancellation',async()=>{
 const f=fixture();let fail;f.delayTakePhoto(()=>new Promise((resolve,reject)=>fail=reject))
 const pending=f.a.takePhoto();await f.a.takePhoto()
 assert.deepEqual(f.events,['camera']);assert.equal(f.a.photoCaptureActive.value,true);assert.equal(f.a.busy.value,true)
 fail(Error('拍照未完成'));await pending
 assert.equal(f.a.photoCaptureActive.value,false);assert.equal(f.a.busy.value,false)
 assert.equal(f.a.error.value,'拍照未完成')
 f.delayTakePhoto(async()=>{});await f.a.takePhoto();assert.deepEqual(f.events,['camera','camera'])
 assert.equal(f.a.error.value,'');assert.equal(f.a.photoCaptureActive.value,false)
})
test('returning from the camera in either callback order never requests another fix',async()=>{
 for(const returnsFirst of [true,false]){
  const f=fixture();let done
  f.a.distanceLabel.value='当前距门店约50米内 · 21:21'
  f.a.setDistanceTarget({getNumber:()=>120})
  f.delayTakePhoto(()=>new Promise(resolve=>done=resolve))
  const pending=f.a.takePhoto();f.hooks.hide()
  if(returnsFirst) f.hooks.show()
  done();await pending
  if(!returnsFirst) f.hooks.show()
  f.hooks.hide()
  assert.ok(!f.events.includes('locate'));assert.ok(!f.diagnostics.some(d=>d.action==='VISIT_DISTANCE'))
 }
})
test('photo sync failure unlocks the current visit and allows a successful retry',async()=>{
 const f=fixture();f.delayPhotos(async()=>{throw Error('照片上传中断')})
 await f.a.completeVisit()
 assert.equal(f.a.busy.value,false);assert.equal(f.a.error.value,'照片上传中断')
 assert.equal(f.a.status.value,'CHECKED_IN');assert.equal(f.calls.length,0)
 f.delayPhotos(async()=>{})
 const retry=f.a.completeVisit();await flush()
 assert.equal(f.calls.length,1);f.calls[0].resolve({});await retry
 assert.equal(f.a.submitted.value,true)
})

test('permission loss permits exception closure despite pending local audio, preserving the draft and omitting a checkout point',async()=>{
 const f=fixture();f.revokeGps();f.a.permissionMessage.value='定位未授权';f.delayFinish(async()=>{throw Error('录音保存待重试')})
 const closing=f.a.interruptVisit();await f.a.interruptVisit();await flush()
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,'/sales/me/visits/capture/interrupt')
 assert.deepEqual(Object.keys(f.calls[0].body),['reason'])
 f.calls[0].resolve({checkedOutAt:'2026-12-03T03:01:00Z'});await closing
 assert.equal(f.a.interrupted.value,true);assert.equal(f.a.submitted.value,true)
 assert.ok([...f.storage.keys()].some(k=>k.includes('crm.result')));assert.ok(!f.events.includes('queue'))
})

test('an exceptional exit with microphone access lost obtains a new measured location',async()=>{
 const f=fixture(); f.a.permissionMessage.value='麦克风未授权'
 const closing=f.a.interruptVisit();await flush()
 assert.equal(f.calls[0].body.location.longitude,120.1);assert.ok(Date.parse(f.calls[0].body.locationAt))
 f.calls[0].resolve({});await closing
})

test('each resume or manual refresh measures again and a failed or old answer never displays the previous distance',async()=>{
 const f=fixture(),point=(lng)=>({getNumber:k=>k==='longitude'?lng:30})
 f.a.setDistanceTarget(point(120));const fixes=[]
 f.locationWith(()=>new Promise((resolve,reject)=>fixes.push({resolve,reject})))
 const first=f.a.refreshVisitDistance();fixes[0].resolve(point(120+149/111000));await first
 assert.match(f.a.distanceLabel.value,/149米/)
 const slow=f.a.refreshVisitDistance();assert.doesNotMatch(f.a.distanceLabel.value,/149米/)
 f.hooks.hide()
 const offscreen=f.a.refreshVisitDistance();await offscreen;assert.equal(fixes.length,2)
 f.a.setDistanceTarget(point(120));f.a.visibleAgain()
 const next=f.a.refreshVisitDistance();fixes[2].resolve(point(120+3110/111000));await next
 fixes[1].resolve(point(120));await slow;assert.match(f.a.distanceLabel.value,/3110米/)
 const retry=f.a.refreshVisitDistance();fixes[3].reject(Error('定位未取得'));await retry
 assert.doesNotMatch(f.a.distanceLabel.value,/3110米|149米/);assert.match(f.a.distanceLabel.value,/未取得当前位置/)
 f.a.status.value='CHECKED_OUT';await f.a.refreshVisitDistance();assert.equal(fixes.length,4)
 const results=f.diagnostics.filter(e=>e.action==='VISIT_DISTANCE')
 assert.deepEqual(results.map(e=>[e.stage,Math.round(e.distanceMeters??0)]),[['SUCCEEDED',149],['SUCCEEDED',3110],['FAILED',0]])
 assert.ok(results.every(e=>e.visitId==='capture'));assert.equal(results[2].reason,'LOCATION')
})
test('a recovered local camera photo counts as pending until upload is confirmed',async()=>{
 const f=fixture(),photo={id:'outside',uploaded:false,captureSource:'APP_CAMERA',rejection:null}
 f.a.photoCount.value=0;f.a.media.value={photos:[photo],recordings:[]}
 assert.equal(f.a.visiblePhotoCount.value,1);assert.equal(f.a.pendingMaterials.value,1)
 f.mediaWith(()=>({photos:[{...photo,uploaded:true}],recordings:[]}))
 const pending=f.a.completeVisit();await flush()
 assert.equal(f.a.pendingMaterials.value,0);assert.ok(f.events.includes('stop'));assert.equal(f.calls.length,1)
 f.calls[0].resolve({});await pending
})

test('location failure keeps the recorder active and the next completion takes the edited form and a new fix',async()=>{
 const f=fixture();f.locationWith(async()=>{throw Error('定位精度不足')})
 const attempt=f.a.completeVisit();await flush()
 // An incorrect implementation may already have sent the command without waiting for the new point.
 if(f.calls.length) f.calls[0].reject(Error('unexpected checkout'))
 await attempt
 assert.equal(f.calls.length,0);assert.ok(!f.events.includes('stop'));assert.match(f.a.error.value,/定位精度/)
 f.a.note.value='现场补充后的内容';f.locationWith(async()=>({longitude:121,latitude:30,accuracyMeters:5,source:'APP_NATIVE'}))
 const retry=f.a.completeVisit();await flush()
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].method,'POST')
 assert.equal(f.calls[0].body.result.resultNote,'现场补充后的内容');assert.equal(f.calls[0].body.checkout.location.longitude,121)
 f.calls[0].resolve({});await retry
})

test('if saving audio outlasts the checkout fix, completion requests a second one and sends its observation time',async()=>{
 const f=fixture();let count=0
 f.validityWith(point=>point?.location.longitude===121?point.location:null)
 const observedAt=Date.now()-1200
 f.evidenceWith(async()=>({observedAt,location:{longitude:120+count++,latitude:30,accuracyMeters:10,source:'APP_NATIVE'}}))
 const action=f.a.completeVisit();await flush()
 assert.equal(count,2)
 assert.equal(f.calls[0].body.checkout.location.longitude,121)
 assert.equal(f.calls[0].body.checkout.clientOccurredAt,new Date(observedAt).toISOString())
 f.calls[0].resolve({});await action
})
test('cancel after a failed fresh fix closes once without reusing any previous coordinates',async()=>{
 const f=fixture();f.locationWith(async()=>{throw Error('定位暂时不可用')})
 const action=f.a.cancelVisit();await f.a.cancelVisit();await flush()
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].url,'/sales/me/visits/capture/cancel')
 assert.deepEqual(Object.keys(f.calls[0].body),['reason'])
 f.calls[0].resolve({});await action;assert.equal(f.a.status.value,'CANCELLED')
})

test('turning off GPS invalidates the visible distance and a late result cannot restore it',async()=>{
 const f=fixture(),point=longitude=>({getNumber:key=>key==='longitude'?longitude:30})
 f.a.setDistanceTarget(point(120));f.locationWith(async()=>point(120.001))
 await f.a.refreshVisitDistance();assert.match(f.a.distanceLabel.value,/111米/)
 f.revokeGps();await f.a.completeVisit()
 assert.match(f.a.permissionMessage.value,/定位/);assert.doesNotMatch(f.a.distanceLabel.value,/111米/)
 assert.equal(f.calls.length,0);assert.ok(!f.events.includes('stop'))
 let delayed;f.locationWith(()=>new Promise(r=>{delayed=r}))
 const earlier=f.a.refreshVisitDistance();await f.a.completeVisit()
 if(delayed)delayed(point(120.004));await earlier
 assert.doesNotMatch(f.a.distanceLabel.value,/当前距门店/)
})

test('a failed checkout fix clears the previous distance and a successful retry displays the measured distance',async()=>{
 const f=fixture(),point=longitude=>({getNumber:key=>key==='longitude'?longitude:30})
 f.a.setDistanceTarget(point(120));f.locationWith(async()=>point(120.001))
 await f.a.refreshVisitDistance();assert.match(f.a.distanceLabel.value,/111米/)
 f.locationWith(async()=>{throw Error('未取得新位置')})
 const attempt=f.a.completeVisit();await flush()
 if(f.calls.length) f.calls[0].reject(Error('unexpected checkout'))
 await attempt;assert.equal(f.calls.length,0);assert.doesNotMatch(f.a.distanceLabel.value,/111米/)
 f.locationWith(async()=>point(120.02));const retry=f.a.completeVisit();await flush()
 assert.match(f.a.distanceLabel.value,/2220米/);assert.equal(f.calls.length,1)
 f.calls[0].resolve({});await retry
})

test('short recording warning counts current audio and going back does not end a visit',async()=>{
 const f=fixture(),a=f.a
 a.minimumRecordingSeconds.value=600;a.confirmedRecordingTotal.value=480000
 Object.assign(a.audio.recorder,{owner:'tenant:user',captureId:'capture',unindexedDurationMs:40500})
 const p=a.completeVisit();await a.completeVisit()
 assert.equal(f.modals.length,1);assert.match(f.modals[0].content,/08:40.*10:00.*01:20/)
 f.modals[0].success({confirm:false});await p
 assert.deepEqual(f.events,[]);assert.equal(a.busy.value,false)
 const again=a.completeVisit();f.modals[1].success({confirm:true});await flush()
 assert.ok(f.events.includes('stop'));f.calls[0].reject(Error('网络中断'));await again
})
test('offline pause reminders repeat only while paused and short recordings require explicit submission',async()=>{
 const f=fixture(),a=f.a
 a.audio.offlineMode.value=true;a.audio.recorder.mediaRevision=1
 a.remindPaused(1000);a.remindPaused(60000);assert.deepEqual(f.events,[])
 a.remindPaused(61000);a.remindPaused(62000);assert.equal(f.events.length,1);assert.match(f.events[0],/录音已暂停/)
 a.minimumRecordingSeconds.value=600
 const p=a.completeVisit();assert.equal(f.modals.length,1);f.modals[0].fail({});await p
 assert.equal(f.calls.length,0);assert.equal(a.busy.value,false)
})


test('ended capture opens a recovery card and retries the original local ID, cancellation requires confirmation',async()=>{
 const {a,modals,offline,mediaModule,calls}=fixture()
 const pending={kit:{name:'球房',address:'4楼'},started:1000,ended:2000,server:'capture',visit:'visit',capture:'offline-1',message:'录音未通过校验'}
 offline.pendingLocalVisit=id=>id==='capture'?pending:null
 const actions=[]
 mediaModule.crmUploadState={busy:false}
 mediaModule.crmRunUploadQueue=async check=>actions.push(['check',check])
 mediaModule.retryLocalUpload=id=>actions.push(['retry',id])
 mediaModule.cancelPendingVisit=async id=>actions.push(['cancel',id])
 await a.reload()
 assert.equal(a.ready.value,false)
 assert.equal(a.pendingDraft.value.message,pending.message)
 a.retryPending()
 a.confirmPendingCancel()
 modals.pop().success({confirm:false})
 assert.deepEqual(actions,[['check',true],['retry','offline-1']])
 a.confirmPendingCancel()
 modals.pop().success({confirm:true})
 await flush()
 assert.deepEqual(actions.at(-1),['cancel','offline-1'])
 assert.equal(calls.length,0)
})

test('online capture falling offline accepts a typed receptionist but rejects blank names',async()=>{
 const f=fixture(), {a,offline}=f
 const draft={capture:'capture',server:'capture',ended:0,kit:{offset:0}}
 offline.localVisit=()=>draft
 offline.saveLocalVisit=()=>{}
 a.audio.offlineMode.value=true
 f.invalid()
 a.offlineName.value='   '
 await a.completeVisit()
 assert.equal(draft.ended,0)
 a.offlineName.value=' 小李 '
 assert.equal(a.selectedPeople.value,'小李')
 await a.completeVisit()
 assert.equal(JSON.parse(draft.result).result.fieldwork.offlineReceptionName,'小李')
 assert.equal(a.submitted.value,true)
})
test('location timeout offers a retry before saving an offline review',async()=>{
 const f=fixture(),{a,offline,modals}=f
 const draft={capture:'capture',server:'capture',ended:0,kit:{offset:0}}
 offline.localVisit=()=>draft
 offline.saveLocalVisit=()=>{}
 f.evidenceWith(async()=>{throw Error('无法获取定位')})
 for(const confirm of [false,true]){
   const pending=a.completeVisit();await flush()
   assert.equal(draft.ended,0)
   assert.equal(modals.at(-1).confirmText,'离线提交')
   modals.pop().success({confirm})
   await pending
   assert.equal(a.submitted.value,confirm)
 }
 assert.ok(draft.ended>0)
})

test('a stale offline form requires confirmation before using the refreshed store revision',async()=>{
 const {a,modals,mediaModule,fields,runtime,offline}=fixture()
 const draft={kit:{store:'store'},started:1,ended:2,capture:'capture',visit:'visit',server:'capture',result:'original'}
 a.pendingDraft.value=draft
 offline.needsStoreConfirmation=()=>true
 offline.pendingLocalVisit=()=>draft
 fields.loadVisitFieldwork=async()=>({storeRevision:123,businessStatus:'CLOSED',businessTypeCode:'TYPE'})
 fields.visitOptionName=(_dict,_field,code)=>code
 runtime.JSON={parse:()=>({getJSON:()=>({getJSON:()=>({getString:k=>k==='businessStatus'?'OPEN':'TYPE'})})})}
 mediaModule.crmUploadState={busy:false}
 const actions=[]
 offline.saveLocalVisit=(_,row)=>actions.push(row.confirmedRevision)
 mediaModule.retryLocalUpload=id=>actions.push(id)
 for(const confirm of [false,true]){
   const attempt=a.retryPending();await flush()
   assert.deepEqual(actions,[])
   assert.match(modals.at(-1).content,/CLOSED.*\n.*OPEN/)
   modals.pop().success({confirm})
   await attempt
 }
 assert.deepEqual(actions,[123,'capture'])
 assert.equal(draft.result,'original')
})

test('a rejected recording remains retryable but is excluded from local recording time until accepted',()=>{
  const {a}=fixture()
  a.media.value={photos:[],recordings:[
    {clip:{id:'held',fileName:'held.aac',activeDurationEstimateMs:300000},uploaded:false,rejected:true,recordingIssue:'录音文件不是完整有效的AAC音频'},
    {clip:{id:'pending',fileName:'pending.aac',activeDurationEstimateMs:24000},uploaded:false}
  ]}
  assert.equal(a.pendingMaterials.value,2)
  assert.equal(a.audio.pendingRecordingTotal.value,24000)
  assert.match(a.audio.rejectedAudioHint.value,/1 段录音.*暂停自动重传.*暂未计入时长.*手动重试/)
  a.media.value.recordings[0].uploaded=true
  a.media.value.recordings[0].rejected=false
  assert.equal(a.pendingMaterials.value,1)
  assert.equal(a.audio.rejectedAudioHint.value,'')
})

test('editing a form field after a failed completion reconciles server receipt first and submits the latest edit if unsubmitted', async () => {
  const f = fixture()
  const pending = f.a.completeVisit(); await flush()
  f.calls[0].reject(Error('网络中断')); await pending
  assert.equal(f.storage.size, 2)
  const retry = fixture(f.storage)
  retry.a.ready.value = true
  // 修改表单会清除旧提交载荷，但仍保留先回查服务端回执的标记。
  retry.a.note.value = '修改后的最新沟通要点'
  retry.a.saveDraft(true)
  assert.equal(f.storage.size, 2)
  const p = retry.a.completeVisit(); await flush()
  // 先查服务端状态确认上次超时请求是否已落库
  assert.equal(retry.calls[0].url, '/sales/me/visits/capture')
  retry.calls[0].resolve({ status: 'CHECKED_IN' }); await flush()
  // 确认未提交后，带着最新修改的沟通要点重新提交
  assert.equal(retry.calls[1].url, '/sales/me/visits/capture/complete')
  assert.equal(retry.calls[1].body.result.resultNote, '修改后的最新沟通要点')
  retry.calls[1].resolve({}); await p
  assert.equal(retry.a.submitted.value, true)
  assert.equal(f.storage.size, 0)
})
test('mapped offline draft verifies server evidence before supplementing the original local capture',async()=>{
 for (const state of ['missing','complete','cancelled','different-day','submitted','permission','account','changed-draft','interrupted','unconfirmed']) {
   const {a,runtime,offline,mediaModule}=checkedOutWithoutPhoto(), actions=[]
   const draft={kit:{rules:{maximumLocationAccuracyMeters:60}},server:'server-1',capture:'offline-1',result:'original',ended:12345,message:'请拍摄门头照'}
   a.pendingDraft.value=draft
   offline.pendingLocalVisit=id=>id==='offline-1'?draft:null
   const crm=runtime.require('../../services/crm.uts')
   runtime.require('../../services/session.uts').hasPermission=()=>state!=='permission'
   crm.crmCall=async url=>{
     if(url.endsWith('/evidence')){
       if(state==='account')crm.crmOwner=()=> 'changed'
       if(state==='changed-draft')offline.pendingLocalVisit=()=>null
       return {storefrontPhotoCount:state==='complete'?1:0,requiredStorefrontPhotoCount:1,storefrontPhotoSatisfied:state==='unconfirmed'?null:state==='complete'}
     }
     assert.equal(url,'/sales/me/visits/server-1')
     return {status:state==='cancelled'?'CANCELLED':'CHECKED_OUT',resultSubmittedAt:state==='submitted'?'already':null,endReason:state==='interrupted'?'PERMISSION_LOST':'AUTO',checkedInAt:state==='different-day'?'2026-12-29T07:35:00Z':'2026-12-30T07:35:00Z'}
   }
   mediaModule.crmUploadState={busy:false}
   mediaModule.crmTakePhoto=async(...args)=>actions.push(args)
   mediaModule.crmUploadPhotos=async id=>actions.push(['photos',id])
   await a.supplementPending()
   assert.deepEqual(actions,state==='missing'?[['offline-1',true,60,false],['photos','offline-1']]:[],state)
   assert.equal(draft.result,'original');assert.equal(draft.ended,12345)
   assert.equal(a.busy.value,false)
   if(state==='missing')assert.match(a.pendingError.value,/重新同步/)
 }
})

test('a confirmed CRM completion from the checkout list returns there to process remaining visits',async()=>{
 const f=fixture()
 f.runtime.getCurrentPages=()=>[{route:'pages/visits/visits'},{route:'pages/unfinished-visits/unfinished-visits'},{route:'pages/crm-visit/crm-visit'}]
 const pending=f.a.completeVisit();await flush()
 f.calls[0].resolve({status:'CHECKED_OUT',resultSubmittedAt:'2026-12-30T10:00:00Z'});await pending
 assert.equal(f.events.filter(event=>event==='back').length,1)
 assert.equal(f.events.some(event=>event.startsWith('/pages/visit-verification')),false)
 assert.equal(f.calls.length,1)
})
