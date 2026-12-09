const assert = require('node:assert/strict')
const fs = require('node:fs')
const test = require('node:test')
const vm = require('node:vm')
const ts = require('typescript')

const page = fs.readFileSync('app/pages/voice-profile/voice-profile.uvue', 'utf8')
const script = page.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1]
const source = ts.transpileModule(script + '\nexport { start, error, profile, progress, editing, cancelEdit, otherRequest, remove, cancelRecording, refresh }',
  {compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}}).outputText
const settle = () => new Promise(resolve => setImmediate(resolve))
const job = (status, requestId = 'sample1', message = '') => ({status,requestId,message,revision:0})
const none = () => job('NONE','','')

function state() {
  return {owner:'tenant:qa',profile:{registered:false, revision:0, employeeName:'测试销售'}, job:none(),
    diagnostics:[], drafts:new Map(), uploads:[], reads:0, disposed:0, resumed:0, back:0, sequence:0}
}
async function open(s, from = 'visit') {
  const events = {}, callbacks = [], timers = new Map()
  let sequence = 0
  const modules = {
    '../../services/work-diagnostics.uts':{recordWorkDiagnostic:(...event)=>s.diagnostics.push(event)},
    '../../services/work-diagnostic-reason.uts':{workDiagnosticReason:()=> 'UNKNOWN'},
    '../../services/crm.uts': {crmOwner:() => s.owner, crmMessage:e => e.message,crmId:()=> 'sample'+(++s.sequence)},
    '../../services/field-storage.uts': {fieldStorageScope:()=>s.owner},
    '../../services/crm-media.uts': {crmRecording:() => false},
    '../../services/voice-profile.uts': {
      deleteVoiceProfile:async revision => {
        assert.equal(revision,s.profile.revision);s.job=job('CANCELLED');s.profile={...s.profile,registered:false,revision:revision+1};return s.profile
      },
      readVoiceProfile:async () => s.profile, readVoiceEnrollment:async()=>{s.reads++;return s.job},
      voiceEnrollmentPending:j=>j!=null&&['QUEUED','PROCESSING','RETRYING'].includes(j.status),
      voiceEnrollmentLabel:j=>j?.status??'', finishWorkVoiceEnrollment:() => { s.resumed++ },
      submitVoiceEnrollment:(draft,owner) => new Promise((resolve,reject) => {s.uploads.push({draft,owner,resolve,reject})}),
      readVoiceDraft:async scope=>s.drafts.get(scope)??null,
      stageVoiceDraft:async (file,revision,requestId,scope)=>{const draft={file,revision,requestId};s.drafts.set(scope,draft);return draft},
      clearVoiceDraft:async (scope,draft)=>{if(s.drafts.get(scope)?.requestId===draft.requestId)s.drafts.delete(scope)}
    },
    '../../services/capture.uts': {createCaptureSession:(update,binding,limit,min,persist) => {
      assert.equal(limit,18000); assert.equal(persist,false); assert.equal(binding.owner,s.owner)
      callbacks.push(update)
      return {start:()=>update({phase:'recording',activeDurationEstimateMs:0}),
        stop:()=>update({phase:'saved',activeDurationEstimateMs:18000,savedPath:'/qa/sample.aac'}),
        snapshot:()=>({phase:'recording',activeDurationEstimateMs:18000}), dispose:()=>{s.disposed++}}
    }}
  }
  const exports = {}
  vm.runInNewContext(source, {exports,require:key=>modules[key],ref:value=>({value}),
    computed:get=>({get value(){return get()}}), watch:()=>{},Error,
    setInterval:(fn,ms)=>{timers.set(++sequence,{fn,ms});return sequence}, clearInterval:id=>timers.delete(id),
    onLoad:fn=>events.load=fn,onShow:fn=>events.show=fn,onHide:fn=>events.hide=fn,onUnload:fn=>events.unload=fn,
    uni:{navigateBack:()=>{s.back++}, showModal:options=>options.success({confirm:true})}})
  events.load({getString:()=>from});events.show();await settle()
  return {api:exports,events,callbacks,timers,record:async()=>{
    const previousUploads = s.uploads.length
    exports.start()
    Array.from(timers.values()).find(t=>t.ms===300).fn()
    assert.equal(s.uploads.length,previousUploads,'elapsed UI time must not finalize the sample')
    callbacks.at(-1)({phase:'saved',activeDurationEstimateMs:18045,savedPath:'/qa/sample.wav'})
    await settle()
  }}
}

test('submission returns a queue receipt; background verification needs one upload and resumes the visit only after success',async()=>{
  const s=state(), f=await open(s)
  await f.record();assert.equal(s.uploads.length,1)
  assert.deepEqual(s.diagnostics.map(e=>e.slice(0,2)), [['VOICE_ENROLLMENT','STARTED'],['VOICE_ENROLLMENT','SAVED']])
  f.callbacks[0]({phase:'saved',activeDurationEstimateMs:18000,savedPath:'/qa/sample.aac'})
  s.job=job('QUEUED');s.uploads[0].resolve(s.job);await settle()
  assert.equal(f.api.progress.value.status,'QUEUED');assert.equal(s.drafts.size,0);assert.equal(s.resumed,0)
  s.job=job('PROCESSING');await f.api.refresh();assert.equal(f.api.progress.value.status,'PROCESSING')
  s.job=job('RETRYING');await f.api.refresh();assert.equal(f.api.progress.value.status,'RETRYING')
  f.events.hide();assert.equal(f.timers.size,0)
  s.job=job('SUCCEEDED');s.profile={registered:true,revision:1,employeeName:'测试销售'}
  f.events.show();await settle()
  assert.equal(s.uploads.length,1);assert.equal(s.resumed,1);assert.equal(s.back,1)
})

test('lost receipt and page recreation recover the accepted task without uploading again',async()=>{
  const s=state(), f=await open(s);await f.record()
  const first=s.uploads[0];assert.equal(first.draft.requestId,'sample1')
  s.job=job('PROCESSING');first.reject(Error('响应中断'));await settle();f.events.unload()
  const reopened=await open(s)
  assert.equal(s.uploads.length,1);assert.equal(s.drafts.size,0);assert.equal(reopened.api.progress.value.status,'PROCESSING')
})

test('a request that never reached the server is submitted automatically with the same request ID after reopening',async()=>{
  const s=state(), f=await open(s);await f.record()
  s.uploads[0].reject(Error('网络中断'));await settle();f.events.unload()
  await open(s);assert.equal(s.uploads.length,2)
  assert.equal(s.uploads[0].draft.requestId,s.uploads[1].draft.requestId);assert.equal(s.uploads[0].draft.file,s.uploads[1].draft.file)
})

test('quality rejection prompts a new recording, preserving the reason and assigning a new request ID',async()=>{
  const s=state(), f=await open(s);await f.record()
  s.job=job('REJECTED','sample1','清晰人声不足 8 秒');s.uploads[0].resolve(s.job);await settle()
  assert.match(f.api.error.value,/清晰人声不足/);assert.equal(s.drafts.size,0)
  await f.record();assert.equal(s.uploads[1].draft.requestId,'sample2');assert.equal(s.resumed,0)
})

test('an interrupted recording, cancel, or stale response after account change cannot register that user',async()=>{
  const s=state(), f=await open(s);f.api.start()
  f.callbacks[0]({phase:'interrupted',activeDurationEstimateMs:5000})
  f.callbacks[0]({phase:'saved',activeDurationEstimateMs:18000,savedPath:'/old'})
  assert.match(f.api.error.value,/中断/);assert.equal(s.uploads.length,0)
  f.api.start();f.api.cancelRecording();await f.record()
  s.owner='other';f.events.show();await settle()
  s.uploads[0].resolve(job('SUCCEEDED'));await settle()
  assert.equal(s.back,0);assert.equal(f.api.profile.value.registered,false);assert.equal(s.drafts.has('other'),false)
})

test('adopt an already processing enrollment from another device and discard the second local sample',async()=>{
  const s=state();s.job=job('PROCESSING','other-request')
  s.drafts.set(s.owner,{requestId:'sample2',file:'/qa/other.aac',revision:0})
  const f=await open(s);assert.equal(s.uploads.length,0);assert.equal(s.drafts.size,0);assert.equal(f.api.otherRequest.value,true)
  s.job=job('REJECTED','other-request','语音过短');await f.api.refresh();assert.equal(s.uploads.length,0)
})

test('pending initial enrollment can be withdrawn without registering or returning to a visit',async()=>{
  const s=state();s.job=job('RETRYING')
  const f=await open(s);f.api.remove();await settle()
  assert.equal(s.job.status,'CANCELLED');assert.equal(f.api.profile.value.registered,false);assert.equal(s.resumed,0)
})

test('a rejected replacement keeps the previous profile, and a legacy deletion updates an open page',async()=>{
  const s=state();s.profile={registered:true,revision:3,employeeName:'测试销售'}
  s.job={...job('REJECTED','another','声音过短'),revision:3}
  const f=await open(s,'');assert.equal(f.api.editing.value,true)
  f.api.cancelEdit();assert.equal(f.api.editing.value,false);assert.equal(f.api.profile.value.registered,true)
  s.profile={...s.profile,registered:false,revision:4};s.job={...none(),revision:4}
  f.events.hide();f.events.show();await settle();assert.equal(f.api.profile.value.registered,false)
})

function voiceService() {
  const original=fs.readFileSync('app/services/voice-profile.uts','utf8').replace(/ *\/\/ #ifndef APP\n[\s\S]*? *\/\/ #endif\n/g,'')
  const bits=ts.transpileModule(original,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const records=new Map(), files=new Set(), api={}, uploads=[]
  const data = raw=>({getString:k=>typeof raw[k]==='string'?raw[k]:null,getNumber:k=>typeof raw[k]==='number'?raw[k]:null,getBoolean:k=>typeof raw[k]==='boolean'?raw[k]:null})
  let latest=none(),latestProfile={registered:false,employeeName:'销售',revision:0},status=200, code='CONFLICT', accepted=job('QUEUED')
  vm.runInNewContext(bits,{exports:api,Error,
    uni:{env:{USER_DATA_PATH:'/private'},getFileSystemManager:()=>({
      copyFile:o=>{files.add(o.destPath);o.success()},access:o=>files.has(o.path)?o.success():o.fail({}),
      unlink:o=>{files.delete(o.filePath);o.success?.()}
    })},
    require:k=>({
      './crm.uts':{crmOwner:()=>'qa',crmCall:async path=>{const value=path.endsWith('/enrollments')?latest:latestProfile;if(value instanceof Error)throw value;return data(value)},crmObject:v=>v},
      './field-media-upload.uts':{uploadFieldFile:async(path,file,form,punch,retry,err)=>{
        uploads.push({path,file,form});if(status!==200){err(status,code);throw Error('请求失败')}return data(accepted)
      }},
      './field-storage.uts':{readFieldValue:async(scope,key)=>records.get(scope+key)??null,
        writeFieldValue:async(scope,key,v)=>records.set(scope+key,data(v)),clearFieldValue:async(scope,key)=>records.delete(scope+key)}
    })[k]
  })
  return {api,records,files,uploads,setLatest:t=>latest=t,setProfile:t=>latestProfile=t,setStatus:(s,c='CONFLICT')=>{status=s;code=c},setAccepted:t=>accepted=t}
}

test('service preserves the ID and private sample until acceptance, protects account boundaries and resolves HTTP 409 by reading current work',async()=>{
  const f=voiceService(), {api}=f
  const a=await api.stageVoiceDraft('/tmp/a',0,'sample1','qa')
  const b=await api.stageVoiceDraft('/tmp/b',1,'sample2','qb')
  assert.equal((await api.readVoiceDraft('qa')).requestId,'sample1')
  assert.equal((await api.readVoiceDraft('qb')).requestId,'sample2')
  f.setStatus(503);await assert.rejects(api.submitVoiceEnrollment(a,'qa',()=>{}),/请求失败/)
  assert.equal(f.records.size,2);assert.equal(f.files.size,2)
  f.setStatus(409);f.setLatest(job('PROCESSING','from-other-device'))
  const result=await api.submitVoiceEnrollment(a,'qa',()=>{})
  assert.equal(result.requestId,'from-other-device');await api.clearVoiceDraft('qa',a);assert.equal(await api.readVoiceDraft('qa'),null)
  assert.equal(f.records.size,1);assert.equal(f.files.size,1)
  assert.deepEqual(f.uploads.map(x=>x.form.requestId),['sample1','sample1'])
  assert.equal(f.uploads[0].path,'/sales/me/voice-profile/enrollments')
  assert.equal((await api.readVoiceDraft('qb')).requestId,b.requestId)
})

test('an invalid or mismatched receipt is never accepted as delivery; a verified receipt permits local cleanup',async()=>{
  const f=voiceService();const d=await f.api.stageVoiceDraft('/tmp/a',0,'sample1','qa')
  f.setAccepted(job('UNKNOWN'));await assert.rejects(f.api.submitVoiceEnrollment(d,'qa',()=>{}),/进度读取失败/)
  f.setAccepted(job('QUEUED','other'));await assert.rejects(f.api.submitVoiceEnrollment(d,'qa',()=>{}),/收件状态待确认/)
  assert.equal(f.files.size,1);f.setAccepted(job('QUEUED'))
  const confirmed=await f.api.submitVoiceEnrollment(d,'qa',()=>{});assert.equal(confirmed.status,'QUEUED')
  await f.api.clearVoiceDraft('qa',d);assert.equal(f.files.size,0);assert.equal(f.records.size,0)
})

test('switching to an account with its own completed profile does not return to the first account visit',async()=>{
  const s=state(), f=await open(s)
  s.owner='second';s.profile={registered:true,revision:2,employeeName:'其他销售'}
  s.job={...job('SUCCEEDED','other-success'),revision:1};f.events.show();await settle()
  assert.equal(f.api.profile.value.employeeName,'其他销售');assert.equal(s.back,0);assert.equal(s.resumed,0)
})

test('the profile tab refreshes a pending registration while visible and stops polling when hidden',async()=>{
  const src=fs.readFileSync('app/pages/profile/profile.uvue','utf8').match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1]
  const code=ts.transpileModule(src+'\nexport { voiceStatus }',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const exports={}, events={},timers=new Map();let latest=job('PROCESSING');let nowRegistered=false
  vm.runInNewContext(code,{exports,ref:v=>({value:v}),computed:get=>({get value(){return get()}}),watch:()=>{},
    setTimeout:fn=>{timers.set(1,fn);return 1},clearTimeout:id=>timers.delete(id),onShow:f=>events.show=f,onHide:f=>events.hide=f,
    require:k=>({
      '../../services/session.uts':{session:{},hasPermission:()=>true},'../../services/crm.uts':{crmOwner:()=>'qa'},
      '../../services/crm-media.uts':{crmUploadState:{}},'../../services/voice-profile.uts':{
        readVoiceEnrollment:async()=>latest,voiceEnrollmentPending:j=>j.status==='PROCESSING',readVoiceProfile:async()=>({registered:nowRegistered})}
    })[k]})
  await events.show();assert.equal(exports.voiceStatus.value,'登记中');assert.equal(timers.size,1)
  events.hide();assert.equal(timers.size,0);await events.show()
  latest=job('SUCCEEDED');nowRegistered=true;timers.get(1)();await settle()
  assert.equal(exports.voiceStatus.value,'已登记');assert.equal(timers.size,0)
})

test('employee binding 409 retains the unaccepted recording and reports the API error',async()=>{
  const f=voiceService(),draft=await f.api.stageVoiceDraft('/tmp/a',0,'sample1','qa')
  let paused=false;f.setStatus(409,'SALES_EMPLOYEE_BINDING_CONFLICT')
  await assert.rejects(f.api.submitVoiceEnrollment(draft,'qa',()=>{paused=true}),/请求失败/)
  assert.equal(paused,true);assert.equal(f.files.size,1);assert.equal((await f.api.readVoiceDraft('qa')).requestId,draft.requestId)
})
test('an inconclusive conflict check retains the file and stable request ID when state is missing, unchanged or unreadable',async()=>{
  const f=voiceService(),draft=await f.api.stageVoiceDraft('/tmp/a',0,'sample1','qa')
  f.setStatus(409)
  for (const state of [none(),job('REJECTED','previous'),Error('读取进度失败')]) {
    f.setLatest(state)
    await assert.rejects(f.api.submitVoiceEnrollment(draft,'qa',()=>{}))
    assert.equal(f.files.size,1);assert.equal((await f.api.readVoiceDraft('qa')).requestId,draft.requestId)
  }
  f.setStatus(200)
  assert.equal((await f.api.submitVoiceEnrollment(draft,'qa',()=>{})).status,'QUEUED')
  assert.deepEqual(f.uploads.map(call=>call.form.requestId),['sample1','sample1','sample1','sample1'])
})

test('a profile revision change confirms a superseded local sample only after the current profile can be read',async()=>{
  const f=voiceService(),draft=await f.api.stageVoiceDraft('/tmp/a',0,'sample1','qa')
  f.setStatus(409);f.setLatest(job('SUCCEEDED','another'))
  f.setProfile(Error('资料读取失败'))
  await assert.rejects(f.api.submitVoiceEnrollment(draft,'qa',()=>{}),/资料读取失败/)
  assert.equal(f.files.size,1)
  f.setProfile({registered:true,employeeName:'销售',revision:1})
  const latest=await f.api.submitVoiceEnrollment(draft,'qa',()=>{})
  assert.equal(latest.requestId,'another');assert.equal(latest.status,'SUCCEEDED')
})

test('explicitly disabled enrollment pauses uploads with its local recording; an ordinary 503 keeps automatic reconciliation',async()=>{
  const f=voiceService(),draft=await f.api.stageVoiceDraft('/tmp/a',0,'sample1','qa')
  let pauses=0
  for(const code of ['SERVICE_UNAVAILABLE','SALES_VOICE_ENROLLMENT_DISABLED']) {
    f.setStatus(503,code)
    await assert.rejects(f.api.submitVoiceEnrollment(draft,'qa',()=>{pauses++}),/请求失败/)
    assert.equal(pauses,code==='SALES_VOICE_ENROLLMENT_DISABLED'?1:0)
    assert.equal((await f.api.readVoiceDraft('qa')).requestId,'sample1')
    assert.equal(f.files.size,1)
  }
})

test('a short finalized file cannot upload even after the countdown reaches zero', async () => {
  const s=state(), f=await open(s)
  f.api.start()
  Array.from(f.timers.values()).find(t=>t.ms===300).fn()
  assert.equal(s.uploads.length, 0)
  f.callbacks[0]({phase:'saved',activeDurationEstimateMs:4200,savedPath:'/qa/short.wav'})
  await settle()
  assert.equal(s.uploads.length, 0)
  assert.match(f.api.error.value, /未取得完整录音/)
  assert.equal(s.diagnostics.at(-1)[2].durationMs, 4200)
})
