const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript')
const test=require('node:test'),assert=require('node:assert/strict')
const {reactive,ref,computed,watch,nextTick}=require('vue')
const root=path.resolve(__dirname,'../app')
const compile=source=>ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
function object(value) {
  if(value==null||typeof value!=='object')return value
  if(Array.isArray(value))return value.map(object)
  const out=Object.fromEntries(Object.entries(value).map(([k,v])=>[k,object(v)]))
  Object.defineProperties(out,{getString:{value:k=>typeof out[k]==='string'?out[k]:null},getNumber:{value:k=>typeof out[k]==='number'?out[k]:null},getBoolean:{value:k=>typeof out[k]==='boolean'?out[k]:null},getJSON:{value:k=>out[k]??null},getArray:{value:k=>out[k]??null}})
  return out
}
function fixture(day='2026-11-12') {
  const session=reactive({authenticated:true,revision:1,permissions:['sales:visit:own:read','crm:store:history-read','sales:visit-plan:own:read']})
  const calls=[],hooks={},navigation=[],diagnostics=[],owner=()=>session.revision+':'+session.permissions.join(',')
  const wb={exports:{},require:()=>({})};vm.runInNewContext(compile(fs.readFileSync(root+'/services/workbench.uts','utf8')),wb)
  const serviceCalls=[], timers=[]
  const service={exports:{},setTimeout:fn=>timers.push(fn),clearTimeout:()=>{},
    uni:{switchTab:v=>navigation.push(v.url),navigateTo:v=>{navigation.push(v.url);v.success?.({})}},
    require:n=>n==='vue'?{reactive}:n==='./workbench.uts'?wb.exports:n==='./crm.uts'?{
      crmOwner:owner,crmObject:r=>r,crmCall:url=>new Promise((resolve,reject)=>serviceCalls.push({url,resolve,reject}))
    }:n==='./work-diagnostics.uts'?{recordWorkDiagnostic:(action,stage,data)=>diagnostics.push({action,stage,...data})}
    :n==='./visits.uts'?{visitToday:()=>day,apiVisitTime:s=>new Date(Date.parse(s)+8*3600000).toISOString().replace('T',' ').substring(0,16)}:{}}
  vm.runInNewContext(compile(fs.readFileSync(root+'/services/visit-workbench.uts','utf8')),service)
  const modules={
    '../../services/session.uts':{session,hasPermission:p=>session.authenticated&&session.permissions.includes(p),requireSession:()=>session.authenticated},
    '../../services/crm.uts':{crmOwner:owner,crmMessage:e=>e.message,crmObject:r=>r,crmCall:url=>new Promise((resolve,reject)=>calls.push({url,resolve,reject}))},
    '../../services/crm-media.uts':{crmUploadState:{pending:0},crmRunUploadQueue:async()=>{}},
    '../../services/visits.uts':{visitToday:()=>day,visitReadKey:owner,loadLocalVisits:()=>{},visitDraftCount:()=>0,hasActiveVisitRecording:()=>false},
    '../../services/workbench.uts':wb.exports,
    '../../services/visit-workbench.uts':{...service.exports,loadVisitBoard:(...args)=>new Promise((resolve,reject)=>calls.push({args,resolve,reject}))}
  }
  const source=fs.readFileSync(root+'/pages/visit-history/visit-history.uvue','utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
  const ctx={exports:{},require:n=>modules[n],ref,computed,watch,setTimeout,clearTimeout,
    onLoad:f=>hooks.load=f,onShow:f=>hooks.show=f,onHide:f=>hooks.hide=f,onUnload:f=>hooks.unload=f,uni:{showActionSheet:()=>{},navigateTo:v=>navigation.push(v.url)}}
  vm.runInNewContext(compile(source+`
    exports.view={rows,total,loaded,loading,visits,effective,first,error,period,kind,state,invalidRoute,hasPreviousMonth,keyword,loadingMore,staleList,loadMoreError,filterCodes,summaryLine,endLabel}
    exports.actions={reload,selectPeriod,metric,chooseDay,chooseMonth,resetToDefault,selectFilter,onScrollToLower,retryMore,openRecord,displayRowTime,displayRowReason,shortDwellWarning,search,searchChanged,clearKeyword}
  `),ctx)
  return {...ctx.exports,session,calls,hooks,service:service.exports,navigation,diagnostics,serviceCalls,timers,changeDay:d=>{day=d}}
}
const flush=()=>new Promise(setImmediate)
const response=(id='one',status='SUBMITTED')=>object({items:[{id,storeId:'100',captureId:'capture',name:'门店',address:'四川省成都市武侯区',status,visitedAt:'2026-11-12T01:00:00Z',checkedOutAt:'2026-11-12T01:20:00Z'}],total:1,summary:{totalVisitCount:1,effectiveVisitCount:0,firstVisitCount:1},active:null})
test('opening the active visit on the workbench records the capture ID while historical views are excluded',()=>{
 const f=fixture()
 for(const status of ['SUBMITTED','IN_PROGRESS']){
   const row=f.service.parseVisitBoardRow(response('one',status).getArray('items')[0])
   f.service.openVisitBoardRow(row)
 }
 assert.equal(f.navigation.length,2)
 assert.deepEqual(f.diagnostics.map(e=>[e.action,e.stage,e.visitId]),[['VISIT_CONTINUE','STARTED','capture'],['VISIT_CONTINUE','SUCCEEDED','capture']])
})
test('history uses the current period and ignores superseded responses and hidden account changes',async()=>{
 const f=fixture();f.hooks.show();f.actions.selectPeriod('month')
 assert.equal(f.calls[1].args[0],'2026-11-01')
 f.calls[1].resolve(response('new'));await flush();f.calls[0].resolve(response('old'));await flush()
 assert.equal(f.view.rows.value[0].id,'new');assert.equal(f.view.effective.value,'0')
 f.hooks.hide();f.session.revision++;await nextTick()
 assert.equal(f.view.rows.value.length,0);assert.equal(f.view.total.value,0);assert.equal(f.view.loaded.value,false)
 assert.equal(f.calls.length,2)
})
test('failure or missing statistics never renders a successful zero count',async()=>{
 const f=fixture();f.hooks.show();f.calls[0].reject(new Error('无法读取'));await flush()
 assert.equal(f.view.visits.value,'—');assert.equal(f.view.error.value,'无法读取')
 f.actions.reload();f.calls[1].resolve(object({items:[],total:0,summary:{},active:null}));await flush()
 assert.equal(f.view.visits.value,'—');assert.match(f.view.error.value,/格式异常/);assert.equal(f.view.loaded.value,false)
})
test('effective and newly visited drilldowns retain dates and use server filters',()=>{
 const f=fixture();f.hooks.show();f.actions.metric('first')
 assert.deepEqual(Array.from(f.calls[1].args).slice(0,4),['2026-11-12','2026-11-12','first','ALL'])
 assert.match(f.service.visitBoardQuery('2026-11-01','2026-11-12','all','SUBMITTED',' 台球 & 店 ',2),/^\/sales\/me\/visit-workbench\?/)
 assert.match(f.service.visitBoardQuery('2026-11-01','2026-11-12','all','SUBMITTED',' 台球 & 店 ',2),/keyword=%E5%8F%B0%E7%90%83%20%26%20%E5%BA%97&page=2/)
 assert.equal(f.service.parseVisitBoardRow(response().getArray('items')[0]).label,'核验中')
})
test('home drilldowns open history directly and retain the supplied period and category',async()=>{
 const f=fixture();f.service.showVisitRecords('2026-10-01','2026-10-31','effective')
 assert.equal(f.navigation[0],'/pages/visit-history/visit-history?from=2026-10-01&to=2026-10-31&kind=effective')
 f.hooks.load({from:'2026-10-01',to:'2026-10-31',kind:'effective'});f.hooks.show()
 assert.deepEqual(Array.from(f.calls[0].args).slice(0,4),['2026-10-01','2026-10-31','effective','ALL'])
})
test('history blocks invalid routes until explicitly reset and honours both picker formats and the first month',()=>{
 for (const q of [{from:'2025-12-31',to:'2026-01-01'}, {from:'2026-11-12',to:'2026-11-13'}, {from:'2026-02-29',to:'2026-03-01'},
   {from:'2026-11-11'}, {from:'2026-11-11',to:'2026-11-10'}, {kind:'new'}, {status:'other'}]){
   const f=fixture()
   f.hooks.load(q);f.hooks.show()
   assert.equal(f.view.invalidRoute.value,true);assert.equal(f.calls.length,0)
   f.actions.resetToDefault()
   assert.deepEqual(f.calls[0].args.slice(0,4),['2026-11-12','2026-11-12','all','ALL'])
   f.hooks.unload()
 }
 const f=fixture('2026-01-20')
 f.hooks.show()
 assert.equal(f.view.hasPreviousMonth.value,false)
 f.actions.selectPeriod('lastMonth')
 for (const value of ['2025-12','2026-02']) f.actions.chooseMonth({detail:{value}})
 f.actions.chooseDay({detail:{value:'2026-01-21'}})
 assert.equal(f.calls.length,1)
 f.actions.chooseDay({detail:{value:'2026-01-01'}})
 assert.deepEqual(f.calls.at(-1).args.slice(0,2),['2026-01-01','2026-01-01'])
 for (const value of ['2026-01','2026-01-15']) {
   f.actions.chooseMonth({detail:{value}})
   assert.deepEqual(f.calls.at(-1).args.slice(0,2),['2026-01-01','2026-01-20'])
 }
 f.hooks.unload()
})
test('pending review is acknowledged, labelled and navigated as a closed visit without starting work',async()=>{
 const f=fixture(), query=['2026-11-01','2026-11-12','all','PENDING_REVIEW','',1]
 const data=response('one','PENDING_REVIEW')
 data.items[0].reviewReason='PERMISSION_LOST'
 data.items[0].checkedOutAt=data.items[0].visitedAt
 f.service.rememberVisitReceipt('capture','PENDING_SUBMIT','2026-11-12T01:00:00Z')
 const board=f.service.loadVisitBoard(...query)
 assert.match(f.serviceCalls[0].url,/status=PENDING_REVIEW/)
 f.serviceCalls[0].resolve(data)
 assert.equal((await board).items[0].status,'PENDING_REVIEW')
 assert.equal(f.timers.length,0)
 const summary=f.service.loadHomeVisitSummary(query[0],query[1])
 assert.match(f.serviceCalls[1].url,/summaryOnly=true/)
 f.serviceCalls[1].resolve(data);await summary
 for(const args of [['2025-12-31',...query.slice(1)], [query[0],'2026-11-13',...query.slice(2)], [...query.slice(0,2),'all&size=200',...query.slice(3)],
   [...query.slice(0,3),'UNKNOWN','',1], [...query.slice(0,4),'x'.repeat(101),1], [...query.slice(0,5),1.2]]) {
   await assert.rejects(f.service.loadVisitBoard(...args),/查询条件无效|有效日期/)
 }
 assert.equal(f.serviceCalls.length,2)
 f.hooks.load({from:query[0],to:query[1],kind:'all',status:'PENDING_REVIEW'});f.hooks.show()
 assert.deepEqual(f.calls[0].args,query)
 f.calls[0].resolve(data);await flush()
 const row=f.view.rows.value[0]
 assert.equal(row.label,'异常结束 · 待核查')
 assert.match(f.actions.displayRowReason(row),/权限/)
 assert.doesNotMatch(f.actions.displayRowTime(row),/0分钟|09:00–09:00/)
 assert.equal(f.actions.shortDwellWarning(row),false)
 f.actions.openRecord(row)
 assert.equal(f.diagnostics.length,0)
 assert.match(f.navigation[0],/crm-visit\?store=100&visit=one&capture=capture$/)
 f.hooks.hide();f.hooks.show()
 assert.equal(f.calls.length,2)
 f.calls[1].resolve(response('one','EFFECTIVE'));await flush()
 f.hooks.hide();f.changeDay('2026-11-13');f.hooks.show()
 assert.equal(f.calls.at(-1).args[1],'2026-11-13')
 f.hooks.unload()
})
function visitPage(start,size,total) {
 const r=response('one','EFFECTIVE')
 r.items=Array.from({length:size},(_,i)=>response(String(start+i),'EFFECTIVE').items[0])
 r.total=total;r.summary.totalVisitCount=total;r.summary.effectiveVisitCount=total
 return r
}
test('history appends the last page once, retries a failed request and preserves a short read-only return',async()=>{
 const f=fixture()
 f.hooks.show();f.calls[0].resolve(visitPage(1,20,21));await flush()
 f.actions.onScrollToLower();f.actions.onScrollToLower()
 assert.equal(f.calls.length,2);assert.equal(f.calls[1].args[5],2)
 f.calls[1].reject(new Error('网络超时'));await flush()
 assert.equal(f.view.rows.value.length,20);assert.match(f.view.loadMoreError.value,/网络超时/)
 f.actions.retryMore();assert.equal(f.calls[2].args[5],2)
 f.calls[2].resolve(visitPage(21,1,21));await flush()
 assert.equal(f.view.rows.value.length,21);assert.equal(f.view.loadMoreError.value,'')
 f.actions.onScrollToLower();f.actions.openRecord(f.view.rows.value.at(-1));f.hooks.hide();f.hooks.show()
 assert.equal(f.calls.length,3);assert.equal(f.view.rows.value.at(-1).id,'21')
 f.actions.selectFilter(f.view.filterCodes.indexOf('PENDING_REVIEW'))
 assert.equal(f.calls.at(-1).args[3],'PENDING_REVIEW')
 f.hooks.hide();f.calls.at(-1).resolve(response('stale'));await flush()
 assert.equal(f.view.rows.value.length,0)
 f.hooks.unload()
})
test('history distinguishes archived records from counted visits and never infers totals under a filter',async()=>{
 const f=fixture()
 f.hooks.show()
 const r=visitPage(1,2,2)
 r.items[1].status='CANCELLED'
 r.summary.totalVisitCount=1;r.summary.effectiveVisitCount=1
 f.calls[0].resolve(r);await flush()
 assert.equal(f.view.visits.value,'1')
 assert.match(f.view.summaryLine.value,/2\s*条/)
 assert.match(f.view.summaryLine.value,/取消/)
 assert.match(f.view.endLabel.value,/2\s*条/)
 f.view.keyword.value='测试';f.actions.search()
 f.calls.at(-1).resolve(r);await flush()
 assert.doesNotMatch(f.view.summaryLine.value,/含.*取消/)
 f.actions.selectFilter(f.view.filterCodes.indexOf('CANCELLED'))
 f.calls.at(-1).resolve(response('one','CANCELLED'));await flush()
 assert.match(f.view.summaryLine.value,/已取消/)
 assert.doesNotMatch(f.view.summaryLine.value,/含.*取消/)
 f.hooks.unload()
})
test('pending searches are superseded on a metric change and cannot be replayed under another account',async()=>{
 const f=fixture()
 f.hooks.show()
 f.view.keyword.value='客户甲';f.actions.searchChanged()
 f.actions.metric('effective')
 await new Promise(resolve=>setTimeout(resolve,425))
 assert.equal(f.calls.length,2)
 f.view.keyword.value='客户乙';f.actions.searchChanged()
 f.session.revision++;await nextTick()
 assert.equal(f.view.keyword.value,'')
 assert.equal(f.calls.at(-1).args[4],'')
 const count=f.calls.length
 await new Promise(resolve=>setTimeout(resolve,425))
 assert.equal(f.calls.length,count)
 f.view.keyword.value='门店乙';f.actions.searchChanged()
 f.session.permissions=[];await nextTick()
 assert.equal(f.view.keyword.value,'');assert.equal(f.calls.length,count)
 f.hooks.unload()
})
test('a changing list never duplicates a row or silently truncates a page',async()=>{
 for (const late of [visitPage(20,1,21),visitPage(21,1,22),visitPage(21,0,21)]) {
   const f=fixture();f.hooks.show()
   f.calls[0].resolve(visitPage(1,20,21));await flush()
   f.actions.onScrollToLower();f.calls[1].resolve(late);await flush()
   assert.equal(f.view.rows.value.length,20);assert.equal(f.view.staleList.value,true)
   f.actions.reload();f.calls[2].resolve(visitPage(1,1,1));await flush()
   assert.equal(f.view.staleList.value,false);assert.equal(f.view.rows.value.length,1)
   f.hooks.unload()
 }
})
test('historical capture summary survives a denied CRM customer-material request',async()=>{
 const source=fs.readFileSync(root+'/pages/crm-visit/crm-visit.uvue','utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
 const ast=ts.createSourceFile('visit.ts',source,ts.ScriptTarget.Latest,true)
 const node=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name.text==='reload')
 const fields=['loading','error','recordingProblem','ready','baseLoaded','interrupted','captureId','storeId','storeAddress','arrivalMs','timeText','storeName','status','submitted','hasStructuredResult','historicalLabels','verificationState','resultLabel','legacyIntention','note','rules','ending']
 const state=Object.fromEntries(fields.map(k=>[k,{value:''}]))
 state.captureId.value='capture';state.storeId.value='old-store'
 let materialRequests=0,title=''
 const ctx={...state,exports:{},generation:0,pendingDraft:{value:null},pendingLocalVisit:()=>null,localVisit:()=>null,visitKits:()=>[],checkRecordingEntry:()=>{},offlineMode:{value:false},distanceTarget:null,clearVisitDistance:()=>{},refreshVisitDistance:()=>{},Error,crmOwner:()=> 'owner',emptyCaptureRules:()=>({}),appEnvironment:{environment:'test'},visitId:{value:'visit'},
   visitCaptureRules:async()=>({automaticRecording:false,automaticCheckout:false}),
   crmCall:async()=>object({targetSnapshot:{storeName:'历史门店',storeAddress:'北京市朝阳区'},checkedInAt:'start',checkedOutAt:'end',status:'CHECKED_OUT',resultSubmittedAt:'submitted',resultNote:'真实历史摘要'}),
   crmObject:r=>r,visitBoardTime:()=> '10:00–10:20 · 20分钟',crmEndingVisit:()=>false,
   loadVisitFieldwork:async()=>{materialRequests++;throw new Error('forbidden')},
   crmContacts:async()=>{throw new Error('must not request current contacts for submitted history')},
   crmReception:async()=>[],crmVisitRecords:async()=>[],
   crmMessage:e=>e.message,apiErrorMessage:()=> 'forbidden',uni:{setNavigationBarTitle:v=>title=v.title}}
 const timing=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name.text==='applyRecordingTime')
 vm.runInNewContext(compile(timing.getText(ast)+'\n'+node.getText(ast)+'\nexports.reload=reload;'),ctx)
 await ctx.exports.reload()
 assert.equal(materialRequests,1);assert.equal(title,'拜访详情')
 assert.equal(state.storeName.value,'历史门店');assert.equal(state.note.value,'真实历史摘要')
 assert.equal(state.baseLoaded.value,true);assert.equal(state.ready.value,false);assert.equal(state.loading.value,false)
 assert.match(state.error.value,/无权查看/)
})

function capturePageFixture(startOnEntry=true){
 const source=fs.readFileSync(root+'/pages/crm-visit/crm-visit.uvue','utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
 const ast=ts.createSourceFile('visit.ts',source,ts.ScriptTarget.Latest,true)
 const node=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name.text==='reload')
 const fields=['loading','error','recordingProblem','ready','baseLoaded','interrupted','captureId','storeId','visitId','storeAddress','arrivalMs','timeText','storeName','status','submitted','hasStructuredResult','historicalLabels','verificationState','resultLabel','legacyIntention','note','rules','ending','reviewStatus','reviewReason','contacts','selected','receptionText','outcome','intention','minimumClipSeconds','recordingText','draftSaved','fieldwork','dictionaries','syncStatus','remoteRecordingTimes','minimumRecordingSeconds','confirmedRecordingTotal','recordingEstimated']
 const state=Object.fromEntries(fields.map(k=>[k,{value:''}]))
 state.captureId.value='capture';state.storeId.value='store';state.visitId.value='visit'
 const calls=[],recordings=[],photoRecoveries=[];let owner='owner'
 const load=key=>new Promise((resolve,reject)=>calls.push({key,resolve,reject,done:false}))
 const stored = new Map()
 const ctx={...state,exports:{},startOnEntry,pageVisible:true,userPaused:{value:false},recordingHere:{value:false},recordingActive:{value:false},
  readVisitVerification:async()=>({state:'PROCESSING',label:'材料已上传，等待系统审核',reason:'系统正在分析录音中的人声'}),visitFieldworkDraft:v=>v,crmContact:v=>v,
  generation:0,pendingDraft:{value:null},pendingLocalVisit:()=>null,localVisit:()=>null,visitKits:()=>[],offlineMode:{value:false},offlineName:{value:''},editedNoteKey:'',owner,validationAttempted:{value:false},distanceTarget:null,clearVisitDistance:()=>{},refreshVisitDistance:()=>{},Error,crmOwner:()=>owner,emptyCaptureRules:()=>({}),appEnvironment:{environment:'test'},
  emptyVisitFieldwork:()=>({storeRevision:0}),loadVisitFieldwork:()=>load('fieldwork'),visitCaptureRules:()=>load('rules'),crmCall:load,crmObject:r=>r,visitBoardTime:()=> '10:00',crmEndingVisit:()=>false,
  crmRecoverVisitPhotos:id=>photoRecoveries.push(id),crmEnsureAutomaticRecording:id=>recordings.push(id),ensureCrmDeparture:()=>load('departure'),
  crmContacts:()=>load('contacts'),crmReception:()=>load('reception'),crmVisitRecords:()=>load('visits'),
  crmVisitStatus:s=>s,crmVisitReason:s=>s,applyPhotoStatus:()=>{},refreshMedia:()=>{},draftKey:()=> 'draft',
  crmMessage:e=>e.message,apiErrorMessage:()=> 'forbidden',uni:{setNavigationBarTitle:()=>{},getStorageSync:k=>stored.get(k)??'',setStorageSync:(k,v)=>stored.set(k,v)},
  JSON:{stringify:JSON.stringify,parse:s=>object(JSON.parse(s))}}
 const timing=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name.text==='applyRecordingTime')
 const edits=ast.statements.filter(n=>ts.isFunctionDeclaration(n)&&['editNote','saveDraft','checkRecordingEntry'].includes(n.name.text))
 vm.runInNewContext(compile([timing,node,...edits].map(n=>n.getText(ast)).join('\n')+'\nexports.reload=reload;exports.editNote=editNote;'),ctx)
 return {state,calls,recordings,photoRecoveries,stored,editNote:ctx.exports.editNote,reload:ctx.exports.reload,switchOwner:()=>{owner='other'},invalidate:()=>{ctx.generation++},
  resolve:(key,value)=>{const call=calls.find(c=>c.key===key&&!c.done);assert.ok(call,key);call.done=true;call.resolve(object(value))}}
}
test('visit page loads base and materials in parallel and does not hold the form behind departure setup',async()=>{
 const f=capturePageFixture(),pending=f.reload()
 assert.deepEqual(f.calls.map(c=>c.key),['rules','/sales/me/visits/capture'])
 f.resolve('rules',{automaticRecording:true,automaticCheckout:true})
 f.resolve('/sales/me/visits/capture',{status:'CHECKED_IN',targetSnapshot:{storeName:'当前门店'},resultNote:''});await flush()
 assert.equal(f.state.baseLoaded.value,true);assert.equal(f.state.storeName.value,'当前门店');assert.deepEqual(f.recordings,['capture']);assert.deepEqual(f.photoRecoveries,['capture'])
 assert.deepEqual(f.calls.slice(2).map(c=>c.key),['departure','fieldwork','/sales/me/visits/capture/fieldwork','contacts','reception','/sales/me/visits/capture/evidence','/sales/me/visits/capture/recordings','visits'])
 f.resolve('fieldwork',{storeRevision:1,businessStatus:'OPEN',businessTypeCode:'CONFIRMED_TYPE',businesses:[],dictionaries:[],syncStatus:'NONE',visitStatus:'IN_PROGRESS'});f.resolve('/sales/me/visits/capture/fieldwork',{})
 f.resolve('contacts',[{id:'person',name:'接待人',role:'店长',status:'ACTIVE'}]);f.resolve('reception',[{id:'person',name:'接待人',role:'店长'}])
 f.resolve('/sales/me/visits/capture/evidence',{storefrontPhotoCount:0});f.resolve('/sales/me/visits/capture/recordings',{recordingEnabled:true,minimumClipSeconds:30,minimumRecordingSeconds:0,verifiedTotalDurationMs:598000,recordingDurationMs:602000,clips:[{clientClipId:'native',durationMs:301000,durationEstimated:false},{clientClipId:'second',durationMs:301000,durationEstimated:false}]})
 await flush();assert.equal(f.state.ready.value,false)
 f.resolve('visits',[{id:'visit',status:'IN_PROGRESS',reviewReason:''}]);await pending
 assert.equal(f.state.confirmedRecordingTotal.value,602000);assert.equal(f.state.remoteRecordingTimes.value[0].durationMs,301000);assert.equal(f.state.ready.value,true);assert.equal(f.state.loading.value,false);assert.deepEqual(Array.from(f.state.selected.value),['person'])
 assert.equal(f.calls.find(c=>c.key==='departure').done,false)
 f.resolve('departure',null);await flush()
})
test('editing writes the latest visit note to its draft and a refresh cannot replace it with older text', async () => {
 for (const text of ['OK了呀，周五联系', '']) {
  const f=capturePageFixture()
  f.state.ready.value=true;f.state.note.value='上一段文字';f.state.fieldwork.value={}
  f.editNote(text)
  assert.equal(JSON.parse(f.stored.get('draft')).note,text)
  f.stored.set('draft',JSON.stringify({note:'过期的草稿',outcome:'CONTACTED',selected:[]}))
  const loading=f.reload()
  f.resolve('rules',{});f.resolve('/sales/me/visits/capture',{status:'CHECKED_IN',resultNote:'服务器旧备注'});await flush()
  assert.equal(f.state.note.value,text)
  f.resolve('fieldwork',{storeRevision:1,dictionaries:[],businesses:[]})
  f.resolve('/sales/me/visits/capture/fieldwork',{})
  f.resolve('contacts',[]);f.resolve('reception',[]);f.resolve('visits',[])
  f.resolve('/sales/me/visits/capture/evidence',{});f.resolve('/sales/me/visits/capture/recordings',{})
  await loading
  assert.equal(f.state.ready.value,true)
  assert.equal(f.state.note.value,text)
  f.switchOwner();f.editNote('另一个账号')
  assert.equal(f.state.note.value,text)
 }
})
test('the visit editor seeds native text once and passes the input and blur payloads through unchanged', () => {
 const component=fs.readFileSync(root+'/components/visit-note-input/visit-note-input.uvue','utf8')
 const template=component.split('<template>')[1].split('</template>')[0]
 // The iOS v-model directive writes the old value on every parent render, including during marked text.
 assert.doesNotMatch(template,/v-model|:value\s*=/)
 const events=[],writes=[],props={initialValue:'本地草稿'}
 let mounted
 const editor={setAttribute:(name,value)=>writes.push([name,value])}
 const ctx={exports:{},defineProps:()=>props,defineEmits:()=> (...args)=>events.push(args),onMounted:fn=>{mounted=fn},ref:()=>({value:editor})}
 const source=component.split('<script setup lang="uts">')[1].split('</script>')[0]
 vm.runInNewContext(compile(source+'\nexports.edit={onInput,onBlur}'),ctx)
 mounted()
 for(const [event,value] of [['input','OK了呀'],['input','OK了呀，周五联系'],['blur','']]){
  const fn=template.match(new RegExp('@'+event+'="(\\w+)"'))[1]
  ctx.exports.edit[fn]({detail:{value}})
  props.initialValue=value
 }
 assert.deepEqual(writes,[['value','本地草稿']])
 assert.deepEqual(events,[['edit','OK了呀'],['edit','OK了呀，周五联系'],['edit','']])
})
test('a changed account or unloaded page cannot apply delayed base data or start capture services',async()=>{
 for(const action of ['switchOwner','invalidate']){
  const f=capturePageFixture(),pending=f.reload();f[action]()
  f.resolve('rules',{automaticRecording:true,automaticCheckout:true});f.resolve('/sales/me/visits/capture',{status:'CHECKED_IN',targetSnapshot:{storeName:'旧门店'}})
  await pending;assert.equal(f.state.baseLoaded.value,false);assert.equal(f.state.ready.value,false);assert.equal(f.calls.length,2);assert.equal(f.recordings.length,0)
 }
})

test('history entry highlights matching quick periods without changing the query dates',()=>{
 for(const [from,to,expected] of [['2026-11-12','2026-11-12','today'],['2026-11-01','2026-11-12','month'],['2026-10-01','2026-10-31','lastMonth'],['2026-10-05','2026-10-09','range']]){
   const f=fixture();f.hooks.load({from,to});assert.equal(f.view.period.value,expected);f.hooks.show()
   assert.deepEqual(Array.from(f.calls[0].args).slice(0,2),[from,to])
 }
})

function receiptFixture() {
 let owner='tenant:one',payload;const timers=[],paths=[]
 const wb={exports:{},require:()=>({})};vm.runInNewContext(compile(fs.readFileSync(root+'/services/workbench.uts','utf8')),wb)
 const ctx={exports:{},uni:{},setTimeout:fn=>{timers.push(fn);return timers.length},clearTimeout:()=>{},require:n=>n==='vue'?{reactive}:n==='./crm.uts'?{crmOwner:()=>owner,crmCall:async url=>{paths.push(url);return payload},crmObject:v=>v}:n==='./visits.uts'?{apiVisitTime:s=>s,visitToday:()=> '2026-11-16'}:n==='./workbench.uts'?wb.exports:{}}
 vm.runInNewContext(compile(fs.readFileSync(root+'/services/visit-workbench.uts','utf8')),ctx)
 return {api:ctx.exports,timers,paths,set:v=>payload=object(v),switchOwner:()=>owner='tenant:two',read:status=>ctx.exports.loadVisitBoard('2026-11-16','2026-11-16','all',status??'ALL','',1)}
}
const delayedBoard=status=>({items:[{id:'visit',captureId:'capture',status}],active:{id:'visit',captureId:'capture',status:'IN_PROGRESS'},total:1,summary:{totalVisitCount:1,firstVisitCount:1}})
test('visit summary and list reject invalid deep links before calling the backend',async()=>{
 const f=receiptFixture()
 for(const [from,to] of [['2025-12-31','2026-01-02'],['2026-11-16','2026-11-17'],['2026-11-16','2026-11-15'],['2026-02-29','2026-03-01']]){
   await assert.rejects(f.api.loadHomeVisitSummary(from,to),/2026年1月1日/)
   await assert.rejects(f.api.loadVisitBoard(from,to,'all','ALL','',1),/2026年1月1日/)
 }
 assert.deepEqual(f.paths,[])
})
test('homepage requests summary only, except while reconciling the current account’s visit receipt',async()=>{
 const f=receiptFixture(),home=()=>f.api.loadHomeVisitSummary('2026-11-01','2026-11-16')
 f.set(delayedBoard('IN_PROGRESS'));assert.equal((await home()).summary.totalVisitCount,1)
 assert.equal(f.paths[0],'/sales/me/visit-workbench?from=2026-11-01&to=2026-11-16&summaryOnly=true')
 await f.read();assert.match(f.paths[1],/page=1&size=20$/)
 f.api.rememberVisitReceipt('capture','CANCELLED','2026-11-16T09:00:00Z')
 await home();assert.match(f.paths[2],/page=1&size=20$/);assert.equal(f.timers.length,1)
 f.timers[0]();f.set({...delayedBoard('CANCELLED'),summary:{totalVisitCount:0}})
 assert.equal((await home()).summary.totalVisitCount,0)
 await home();assert.equal(f.paths.at(-1),f.paths[0])
 f.api.rememberVisitReceipt('capture','SUBMITTED','2026-11-16T09:00:00Z')
 f.switchOwner();await home();assert.equal(f.paths.at(-1),f.paths[0])
})
test('confirmed cancellation cannot be overwritten by a delayed projection and shared refresh settles on CRM acknowledgment',async()=>{
 const f=receiptFixture();f.api.rememberVisitReceipt('capture','CANCELLED','2026-11-16T09:00:00Z');f.set(delayedBoard('IN_PROGRESS'))
 const r=await f.read();assert.equal(r.items[0].status,'CANCELLED');assert.equal(r.active,null);assert.equal(r.summary.totalVisitCount,1)
 assert.equal(f.timers.length,1);f.timers[0]();assert.equal(f.api.visitRefresh.revision,1)
 f.set({...delayedBoard('CANCELLED'),active:null,summary:{totalVisitCount:0,firstVisitCount:0}});assert.equal((await f.read()).summary.totalVisitCount,0);assert.equal(f.timers.length,1)
})
test('completed visits leave the active slot immediately without masking later effective judgments',async()=>{
 const f=receiptFixture();f.api.rememberVisitReceipt('capture','SUBMITTED','2026-11-16T09:00:00Z');f.set(delayedBoard('PENDING_SUBMIT'));assert.equal((await f.read()).items[0].status,'SUBMITTED')
 f.set({...delayedBoard('EFFECTIVE'),active:null});assert.equal((await f.read()).items[0].status,'EFFECTIVE')
})
test('receipt refresh is bounded and cannot contaminate another account or a filtered active list',async()=>{
 const f=receiptFixture();f.api.rememberVisitReceipt('capture','CANCELLED','2026-11-16T09:00:00Z')
 for(let i=0;i<8;i++){f.set(delayedBoard('IN_PROGRESS'));const r=await f.read('IN_PROGRESS');assert.equal(r.items.length,0);assert.equal(r.total,0);if(i<f.timers.length)f.timers[i]()}
 assert.equal(f.timers.length,6);f.switchOwner();f.set(delayedBoard('IN_PROGRESS'));assert.equal((await f.read()).items[0].status,'IN_PROGRESS')
})

test('history exposes each visit state and its label independently of verification detail',()=>{
 const f=fixture()
 for(const [status,label] of [['VISITED','拜访'],['COMMUNICATED','沟通'],['EFFECTIVE','有效'],['CANCELLED','已取消']]){
  const row=response('short-visit',status).getArray('items')[0];row.reviewReason='RECORDING_TOO_SHORT'
  const parsed=f.service.parseVisitBoardRow(row)
  assert.equal(parsed.state,status);assert.equal(parsed.label,label);assert.equal(parsed.reason,'RECORDING_TOO_SHORT')
 }
})

test('reading an existing active visit does not turn on the microphone',async()=>{
 const f=capturePageFixture(false),pending=f.reload()
 f.resolve('rules',{automaticRecording:true})
 f.resolve('/sales/me/visits/capture',{status:'CHECKED_IN'});await flush()
 assert.deepEqual(f.recordings,[])
 assert.match(f.state.recordingProblem.value,/本机未在录音/)
 f.resolve('fieldwork',{});f.resolve('/sales/me/visits/capture/fieldwork',{})
 f.resolve('contacts',[]);f.resolve('reception',[]);f.resolve('visits',[])
 f.resolve('/sales/me/visits/capture/evidence',{});f.resolve('/sales/me/visits/capture/recordings',{})
 await pending
 assert.equal(f.state.ready.value,true)
})
test('offline reception appears in history without duplicating the generated note or replacing a linked contact',async()=>{
 for(const linked of [false,true]){
  const f=capturePageFixture(),pending=f.reload()
  f.resolve('rules',{automaticRecording:true})
  const resultNote='现场接待人：小李\n测试记录'
  f.resolve('/sales/me/visits/capture',{status:'CHECKED_OUT',resultSubmittedAt:'done',resultNote});await flush()
  f.resolve('fieldwork',{});f.resolve('/sales/me/visits/capture/fieldwork',{data:{draft:{offlineReceptionName:'小李',contactOutcome:'CONTACTED',contactIds:[]},contacts:linked?[{name:'小王',role:'店长'}]:[]}})
  f.resolve('/sales/me/visits/capture/evidence',{});f.resolve('/sales/me/visits/capture/recordings',{})
  await pending
  assert.equal(f.state.ready.value,true,f.state.error.value)
  assert.deepEqual(f.recordings,[])
  assert.equal(f.state.resultLabel.value,'材料已上传，等待系统审核')
  assert.equal(f.state.receptionText.value,linked?'小王 · 店长':'小李')
  assert.equal(f.state.note.value,linked?resultNote:'测试记录')
 }
})
