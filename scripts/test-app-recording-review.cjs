const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
function object(x){if(x==null||typeof x!=='object')return x;if(Array.isArray(x))return x.map(object);const o=Object.fromEntries(Object.entries(x).map(([k,v])=>[k,object(v)]));for(const[n,t]of[['getString','string'],['getNumber','number'],['getBoolean','boolean']])Object.defineProperty(o,n,{value:k=>typeof o[k]===t?o[k]:null});Object.defineProperty(o,'getArray',{value:k=>Array.isArray(o[k])?o[k]:null});return o}
function fixture(status='SUCCEEDED'){const session={revision:1},deleted=[],requests=[];let failed=false;const modules={'./crm.uts':{crmOwner:()=>String(session.revision),crmObject:r=>object(r.data),crmMessage:e=>e.message,crmCall:async p=>{if(p.endsWith('/recordings'))return{data:{clips:[{clipId:'clip',clipIndex:1,clientDurationMs:null,durationMs:10000,durationEstimated:false}]}};if(p.endsWith('/recordings/playback'))return{data:{version:'a'.repeat(64),durationMs:10000,parts:[{clipId:'clip',offsetMs:0,durationMs:10000}]}};if(failed)throw Error('转写服务暂不可用');return{data:{processingEnabled:true,clips:[{clipId:'clip',status,transcript:'实际原文',summary:'摘要',segments:[{startMs:2400,endMs:5600,text:'实际原文',speakerId:null}]}]}}}},'./session.uts':{session},'./auth.uts':{ensureAccessToken:(_renew,done)=>done('private-token')},'./config.uts':{appEnvironment:{gatewayOrigin:'https://api.example.test'}},'./api.uts':{apiErrorMessage:(_,status)=>'HTTP '+status}};const ctx={exports:{},require:n=>modules[n],Promise,Error,uni:{downloadFile:o=>requests.push(o),getFileSystemManager:()=>({unlink:o=>deleted.push(o.filePath)})}};vm.createContext(ctx);vm.runInContext("Object.prototype.getBoolean=function(k){return typeof this[k]==='boolean'?this[k]:null}",ctx);
 function loadService(name) {
  ctx.exports = {}
  const source = fs.readFileSync('app/services/' + name + '.uts','utf8')
  const js = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  vm.runInContext(js,ctx)
  return ctx.exports
 }
 modules['./private-media.uts'] = loadService('private-media')
 const api = loadService('recording-review')
 return{api,session,deleted,requests,fail:()=>failed=true}}
test('transcript keeps provider time offsets and does not invent speaker identity',async()=>{const f=fixture(),r=await f.api.readRecordingReview('visit');assert.equal(r.clips[0].lines[0].startMs,2400);assert.equal(r.clips[0].lines[0].clock,'00:02');assert.equal(r.clips[0].lines[0].speaker,'待辨认')})
test('analysis metadata failure does not remove original recording list',async()=>{const f=fixture();f.fail();const r=await f.api.readRecordingReview('visit');assert.equal(r.clips[0].id,'clip');assert.equal(r.analysisError,'转写服务暂不可用')})
test('late private audio download is deleted after switching accounts',async()=>{const f=fixture(),p=f.api.downloadRecording('visit','clip');assert.equal(f.requests.length,1);f.session.revision=2;f.requests[0].success({statusCode:200,tempFilePath:'/private/audio.tmp'});await assert.rejects(p,/账号已变更/);assert.deepEqual(f.deleted,['/private/audio.tmp'])})
test('one token renewal retries a denied download without putting credentials in URL',async()=>{const f=fixture(),p=f.api.downloadRecording('visit','clip');f.requests[0].success({statusCode:401,tempFilePath:'/private/error.tmp'});assert.equal(f.requests.length,2);assert.equal(f.requests[1].url.includes('token'),false);f.requests[1].success({statusCode:200,tempFilePath:'/private/audio.tmp'});assert.equal(await p,'/private/audio.tmp');assert.deepEqual(f.deleted,['/private/error.tmp'])})

test('whole-visit timeline crosses the five-minute boundary and transcript times never restart',()=>{
 const f=fixture(),clips=[{id:'a',index:1,durationMs:300000,lines:[{startMs:299000,endMs:300000,text:'前段',speaker:'',clock:''}]},{id:'b',index:2,durationMs:120000,lines:[{startMs:500,endMs:2000,text:'后段',speaker:'',clock:''}]}]
 assert.equal(f.api.recordingTranscript(clips)[1].clock,'05:00');assert.equal(f.api.recordingTranscript(clips)[1].startMs,300500)
})
function playerFixture(){
 const api=fixture().api,requests=[],deleted=[],players=[],hooks={};const clips=[{id:'a',index:1,durationMs:300000,summary:'一',transcript:'原文一',lines:[]},{id:'b',index:2,durationMs:120000,summary:'二',transcript:'原文二',lines:[]}];let owner='one'
 const modules={'../../services/recording-review.uts':{...api,readRecordingReview:async()=>({clips,enabled:true,analysisError:'',version:'a'.repeat(64),durationMs:420000}),downloadRecording:(_visit,id)=>new Promise((resolve,reject)=>requests.push({id,resolve,reject})),removePlaybackFile:path=>{if(path)deleted.push(path)}},'../../services/crm.uts':{crmOwner:()=>owner,crmMessage:e=>e.message}}
 const ctx={exports:{},require:n=>modules[n],ref:value=>({value}),computed:f=>({get value(){return f()}}),watch:()=>{},onLoad:f=>hooks.load=f,onShow:f=>hooks.show=f,onHide:f=>hooks.hide=f,onUnload:f=>hooks.unload=f,Promise,Error,uni:{createInnerAudioContext:()=>{const handlers={},p={handlers,seek:v=>p.seekValue=v,play:()=>handlers.Play?.(),pause:()=>handlers.Pause?.(),stop:()=>{},destroy:()=>p.destroyed=true};for(const key of ['Canplay','Play','Pause','Ended','TimeUpdate','Error'])p['on'+key]=cb=>handlers[key]=cb;players.push(p);return p}}}
 const source=fs.readFileSync('app/pages/visit-evidence/visit-evidence.uvue','utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
 vm.runInNewContext(ts.transpileModule(source+'\nexports.api={playAt,togglePlay,position,duration,playing,plain,transcriptEmpty,tab,tabs,error};',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
 return{...ctx.exports,hooks,requests,deleted,players,switchOwner:()=>owner='two'}
}
const playerFlush=()=>new Promise(setImmediate)
test('one complete audio file seeks across five minutes without another download or duration drift',async()=>{
 const f=playerFixture();f.hooks.load({visit:'v'});await playerFlush();assert.equal(f.api.duration.value,420000)
 const p=f.api.playAt(299000);assert.equal(f.requests[0].id,'a'.repeat(64));f.requests[0].resolve('/complete');await p
 const audio=f.players[0];audio.duration=419.7;audio.handlers.Canplay();assert.equal(audio.seekValue,299);assert.equal(f.api.duration.value,420000)
 await f.api.playAt(340000);assert.equal(audio.seekValue,340);assert.equal(f.requests.length,1);assert.equal(f.players.length,1)
 audio.currentTime=340.5;audio.handlers.TimeUpdate();assert.equal(f.api.position.value,340500)
 audio.handlers.Ended();assert.equal(f.api.position.value,420000);assert.equal(f.api.playing.value,false)
 f.api.togglePlay();assert.equal(audio.seekValue,0);f.hooks.hide();assert.deepEqual(f.deleted,['/complete'])
})
test('leaving during the full audio download deletes its late private response',async()=>{
 const f=playerFixture();f.hooks.load({visit:'v'});await playerFlush();const p=f.api.playAt(0)
 f.hooks.hide();f.requests[0].resolve('/late-complete');await p
 assert.deepEqual(f.deleted,['/late-complete']);assert.equal(f.players.length,0);assert.equal(f.api.playing.value,false)
})

test('speech-only page opens original text without an unimplemented summary tab',async()=>{
 const f=playerFixture();f.hooks.load({visit:'v'});await playerFlush();assert.equal(f.api.tab.value,'原文');assert.deepEqual(Array.from(f.api.tabs),['原文','录音']);assert.equal(f.api.plain.value,'原文一\n原文二')
})


test('server speaker IDs keep the same names and guest numbers across clips without client inference',()=>{
 const f=fixture(),speakers=object([{id:0,name:'陈小明',role:'SALESPERSON'},{id:1,name:'客1',role:'UNKNOWN'}]);assert.equal(f.api.recordingSpeaker(0,speakers),'陈小明');assert.equal(f.api.recordingSpeaker(1,speakers),'客1');assert.equal(f.api.recordingSpeaker(26,speakers),'待辨认');assert.equal(f.api.recordingSpeaker(null,speakers),'待辨认')
 const clips=[{durationMs:300000,lines:[{startMs:100,endMs:1000,text:'前段',speaker:f.api.recordingSpeaker(1,speakers)}]},{durationMs:300000,lines:[{startMs:100,endMs:1000,text:'后段',speaker:f.api.recordingSpeaker(1,speakers)}]}]
 const lines=f.api.recordingTranscript(clips);assert.equal(lines[0].speaker,'客1');assert.equal(lines[1].speaker,'客1');assert.equal(lines[1].startMs,300100)
})

test('a cancelled visit recording shows the terminal explanation and keeps the original clip available',async()=>{
 const f=fixture('CANCELLED'), result=await f.api.readRecordingReview('visit')
 assert.equal(result.clips[0].statusLabel,'拜访已取消，无需转写');assert.equal(result.clips[0].id,'clip')
})
