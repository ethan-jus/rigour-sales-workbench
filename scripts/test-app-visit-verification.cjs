const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
const flush=()=>new Promise(setImmediate)
function fixture(page='visit-appeal'){
 const hooks={},requests=[],navigation=[];let owner='tenant:user',value={state:'FAILED',label:'核验未通过',reason:'录音不足',revision:4,canAppeal:true,appeals:[]},readError=null,recordingError=null
 const presentation={exports:{},require:()=>({})}
 vm.runInNewContext(ts.transpileModule(fs.readFileSync('app/services/visit-verification.uts','utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,presentation)
 const modules={'../../services/crm.uts':{crmOwner:()=>owner,crmMessage:e=>e.message},'../../services/visit-verification.uts':{...presentation.exports,readVisitRecordingCheck:async()=>{if(recordingError)throw recordingError;return {duration:'11:35',required:'10:00',detail:'静音 11:35'}},readVisitVerification:async()=>{if(readError)throw readError;return value},appealVisit:(...args)=>new Promise((resolve,reject)=>requests.push({args,resolve,reject}))}}
 const ctx={exports:{},require:n=>modules[n],ref:value=>({value}),computed:f=>({get value(){return f()}}),onLoad:f=>hooks.load=f,onShow:f=>hooks.show=f,onHide:f=>hooks.hide=f,setTimeout:(f)=>{hooks.refresh=f;return 1},clearTimeout:()=>{hooks.refresh=null},onUnload:f=>hooks.unload=f,Promise,Error,encodeURIComponent,uni:{navigateTo:q=>navigation.push(q.url),navigateBack:()=>navigation.push('back'),showToast:()=>{}}}
 const source=fs.readFileSync(`app/pages/${page}/${page}.uvue`,'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
 const exposed=page==='visit-appeal'?'result,reason,reasonError,error,busy,submit,evidence,load':'result,error,recording,recordingError,openAppeal,load,statusIcon,statusClass'
 vm.runInNewContext(ts.transpileModule(source+`\nexports.api={${exposed}}`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,ctx)
 return {api:ctx.exports.api,hooks,requests,navigation,setResult:v=>value=v,setReadError:v=>readError=v,setRecordingError:v=>recordingError=v,switchOwner:()=>owner='tenant:other',async enter(){hooks.load({store:'store',visit:'visit',capture:'capture',name:'示例门店'});hooks.show();await flush()}}
}
test('appeal rejects whitespace and sends the server revision only once during rapid taps',async()=>{
 const f=fixture();await f.enter();f.api.reason.value='  ';await f.api.submit();assert.equal(f.requests.length,0);assert.equal(f.api.reasonError.value,'请填写申诉原因')
 f.api.reason.value='请复核原始录音';const pending=f.api.submit();await f.api.submit();assert.equal(f.requests.length,1);assert.deepEqual(f.requests[0].args,['store','visit',4,'请复核原始录音'])
 f.requests[0].resolve({state:'APPEALED',canAppeal:false,revision:5});await pending;assert.equal(f.api.busy.value,false);assert.equal(f.api.reason.value,'');assert.deepEqual(f.navigation,['back'])
})
test('return from evidence keeps the appeal draft while refreshing permission and revision',async()=>{
 const f=fixture();await f.enter();f.api.reason.value='已写好的说明';f.api.evidence();assert.match(f.navigation[0],/visit-evidence.*capture/)
 f.setResult({state:'FAILED',canAppeal:true,revision:7});f.hooks.show();await flush();assert.equal(f.api.reason.value,'已写好的说明');assert.equal(f.api.result.value.revision,7)
 f.setResult({state:'APPEALED',canAppeal:false,revision:8});f.hooks.show();await flush();await f.api.submit();assert.equal(f.requests.length,0)
})
test('failed appeal preserves text and requires a successful permission refresh before retry',async()=>{
 const f=fixture();await f.enter();f.api.reason.value='保留这段说明';const pending=f.api.submit();f.requests[0].reject(Error('核验状态已更新'));await pending;assert.equal(f.api.reason.value,'保留这段说明');await f.api.submit();assert.equal(f.requests.length,1)
 f.setResult({state:'FAILED',canAppeal:true,revision:9});await f.api.load();const retry=f.api.submit();assert.equal(f.requests[1].args[2],9);f.requests[1].resolve({canAppeal:false});await retry
})
test('account switch prevents a late appeal receipt from navigating or clearing another page',async()=>{
 const f=fixture();await f.enter();f.api.reason.value='旧账号说明';const pending=f.api.submit();f.switchOwner();f.hooks.show();assert.equal(f.api.reason.value,'');assert.equal(f.api.result.value,null);assert.deepEqual(f.navigation,['back']);f.requests[0].resolve({canAppeal:false});await pending;assert.deepEqual(f.navigation,['back'])
})
test('verification entry obeys canAppeal and reloads after returning from the child page',async()=>{
 const f=fixture('visit-verification');await f.enter();f.api.openAppeal();assert.match(f.navigation[0],/visit-appeal.*store=store.*capture=capture/)
 f.setResult({state:'APPEALED',canAppeal:false,revision:5,appeals:[]});f.hooks.show();await flush();f.api.openAppeal();assert.equal(f.navigation.length,1)
 f.setReadError(Error('暂时无法读取'));await f.api.load();assert.equal(f.api.error.value,'暂时无法读取');f.api.openAppeal();assert.equal(f.navigation.length,1)
})

test('the recording summary exposes its own failure while an eligible sales appeal stays available',async()=>{
 const f=fixture('visit-verification');await f.enter()
 assert.equal(f.api.recording.value.duration,'11:35')
 f.setRecordingError(Error('网络超时'));await f.api.load()
 assert.equal(f.api.recording.value,null);assert.match(f.api.recordingError.value,/录音时长/);assert.equal(f.api.error.value,'')
 f.api.openAppeal();assert.match(f.navigation[0],/visit-appeal/)
})

test('system review refreshes to the actual verdict and stops polling on completion or hide',async()=>{
 const f=fixture('visit-verification')
 f.setResult({state:'PROCESSING',canAppeal:false,appeals:[]})
 await f.enter()
 assert.match(f.api.statusIcon.value,/review-clock/)
 assert.equal(typeof f.hooks.refresh,'function')
 f.setResult({state:'PASSED',canAppeal:false,appeals:[]})
 f.hooks.refresh();await flush()
 assert.match(f.api.statusIcon.value,/verified/)
 assert.equal(f.hooks.refresh,null)
 f.setResult({state:'FAILED',canAppeal:true,appeals:[]})
 await f.api.load();assert.match(f.api.statusClass.value,/attention/)
 f.setResult({state:'PROCESSING',canAppeal:false,appeals:[]})
 await f.api.load();f.hooks.hide();assert.equal(f.hooks.refresh,null)
})

test('stale review refreshes cannot read evidence after hide, replacement, or login change',async()=>{
 const f=fixture('visit-verification')
 f.setResult({state:'PROCESSING',canAppeal:false,appeals:[]})
 await f.enter()
 const previous=f.hooks.refresh
 f.setResult({state:'PASSED',canAppeal:false,appeals:[]})
 await f.api.load()
 f.setResult({state:'ERROR',canAppeal:true,appeals:[]})
 previous();await flush()
 assert.equal(f.api.result.value.state,'PASSED')
 f.hooks.hide();await f.api.load()
 assert.equal(f.api.result.value.state,'PASSED')
 f.hooks.show();await flush()
 assert.equal(f.api.result.value.state,'ERROR')
 f.switchOwner(); f.api.openAppeal()
 assert.equal(f.navigation.length,0)
 f.setResult({state:'FAILED',canAppeal:true,appeals:[]})
 await f.api.load()
 assert.equal(f.api.result.value.state,'ERROR')
})
