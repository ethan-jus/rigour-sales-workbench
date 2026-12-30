const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript')
const {reactive,ref,computed,watch,nextTick,effectScope}=require('vue')
function object(value){
 if(value==null||typeof value!=='object')return value
 if(Array.isArray(value))return value.map(object)
 const out=Object.fromEntries(Object.entries(value).map(([k,v])=>[k,object(v)]))
 Object.defineProperties(out,{getString:{value:k=>typeof out[k]==='string'?out[k]:null},getNumber:{value:k=>typeof out[k]==='number'?out[k]:null},getJSON:{value:k=>out[k]??null},getArray:{value:k=>out[k]??null}})
 return out
}
const flush=()=>new Promise(setImmediate)
const day=status=>({id:'day',status,date:'2026-11-13',checkedInAt:'2026-11-13T01:02:00Z',checkedOutAt:status==='FINISHED'?'2026-11-13T10:12:00Z':'',workMinutes:450})
function fixture(t,enrolledIntent=''){
 const session=reactive({authenticated:true,revision:1,permissions:['sales:context:read','sales:work-day:write','sales:visit:own:read','crm:store:history-read','sales:visit-plan:own:read','crm:store:visit-write','sales:visit:own:write']})
 const attendance=reactive({day:null,businessDate:'2026-11-13',busy:false,pending:false,phase:'',pendingResumeReason:'',serverOffset:0,captureUntil:0})
 const local=reactive({recording:false});const reads=[],boards=[],plans=[],writes=[],navigation=[],toasts=[],modals=[],hooks={}
 const owner=()=>session.revision+':'+session.authenticated+':'+session.permissions.join(',')
 const deferred=queue=>new Promise((resolve,reject)=>queue.push({resolve,reject}))
 async function writePunch(request){
  attendance.busy=true;const identity=owner()
  try{
   const value=await new Promise((resolve,reject)=>writes.push({...request,resolve,reject}))
   if(identity!==owner())throw Error('账号已变更')
   attendance.day=value;return value
  }finally{attendance.busy=false}
 }
 const check={rows:[],local:[],calls:[],read:null}
 const returnIntent=reactive({owner:'',store:'',name:'',plan:''})
 const modules={
  '../../services/unfinished-visits.uts':{loadUnfinishedVisits:async id=>{check.calls.push(id);return check.read?check.read():check.rows}},
  '../../services/api.uts':{apiErrorMessage:code=>code,isTransientReadError:message=>message==='超时'},
  '../../services/voice-profile.uts':{takeEnrolledAction:intent=>{if(intent!==enrolledIntent)return false;enrolledIntent='';return true}},
 '../../services/visit-return.uts':{visitReturn:returnIntent,visitReturnReady:()=>returnIntent.owner===owner()&&returnIntent.store.length>0,clearVisitReturn:()=>{returnIntent.owner='';returnIntent.store=''},returnToVisitStore:()=>{navigation.push('/pages/customer-detail/customer-detail?id='+returnIntent.store+'&source=MINE');returnIntent.store=''}},
 '../../services/session.uts':{hasPermission:p=>session.authenticated&&session.permissions.includes(p),requireSession:()=>session.authenticated},
 '../../services/crm.uts':{crmOwner:owner,crmMessage:e=>e.message,crmObject:r=>r,crmCall:url=>new Promise((resolve,reject)=>plans.push({url,resolve,reject}))},
 '../../services/offline-visit.uts':{pendingLocalVisit:()=>null,localVisits:()=>check.local,openLocalVisit:v=>navigation.push('/local/'+v.capture)},
 '../../services/crm-media.uts':{crmRecording:()=>local.recording,crmUploadState:{pending:0},crmRunUploadQueue:async()=>{}},
 '../../services/visits.uts':{visitToday:()=> '2026-11-13',visitReadKey:owner,loadLocalVisits:()=>{},visitDraftCount:()=>0,hasActiveVisitRecording:()=>local.recording,resumeVisitPath:()=>'/active'},
 '../../services/attendance.uts':{workDurationLabel:day=>Math.floor(day.workMinutes/60)+'小时'+day.workMinutes%60+'分',attendance,attendanceClock:s=>s?new Date(Date.parse(s)+8*3600000).toISOString().substring(11,16):'—',refreshAttendance:async()=>{const identity=owner();const value=await deferred(reads);if(identity!==owner())throw Error('账号已变更');attendance.day=value;return value},punchAttendance:(checkOut,retake=false)=>writePunch({checkOut,retake}),resumeAttendance:(reason,retake=false)=>writePunch({reason,retake})},
 '../../services/visit-workbench.uts':{visitRefresh:reactive({revision:0}),visitNavigation:reactive({revision:0,tab:'plans',date:''}),parseVisitBoardRow:r=>r,loadVisitBoard:()=>deferred(boards),openVisitBoardRow:r=>navigation.push('/visit/'+r.id),showVisitRecords:(...args)=>navigation.push(args)}
 }
 const source=fs.readFileSync(__dirname+'/../app/pages/visits/visits.uvue','utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
 const code=ts.transpileModule(source+'\nexports.view={ready,working,finished,workDuration,workStateLabel,punchLabel,clockLabel,showPunch,canPunch,visitDisabled,attendanceError,visitConflict,active,plans,visiblePlans,plansLoaded,planError,planDate};exports.actions={refreshStatus,punch,retakePhoto,resumeWork,start,history,loadAttendance,loadPlans,choosePlanDay,openPlan,actOnPlan,completePlan};',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 const clock={now:Date.now()},timers=new Map();let timerId=0
 class ClockDate extends Date {static now(){return clock.now}}
 const context={exports:{},require:n=>modules[n],ref,computed,watch,Date:ClockDate,setTimeout:(fn,ms)=>{timers.set(++timerId,{fn,ms});return timerId},clearTimeout:id=>timers.delete(id),onShow:f=>hooks.show=f,onHide:f=>hooks.hide=f,onUnload:f=>hooks.unload=f,uni:{showModal:v=>modals.push(v),showToast:v=>toasts.push(v.title),navigateTo:v=>navigation.push(v.url),showActionSheet:()=>{}}}
 const scope=effectScope();scope.run(()=>vm.runInNewContext(code,context));t.after(()=>scope.stop())
 return {...context.exports,check,returnIntent,owner,attendance,session,local,reads,boards,plans,writes,navigation,toasts,modals,hooks,clock,timers}
}
test('opening visits only reads; unknown and failed attendance cannot create a punch',async(t)=>{
 const f=fixture(t);f.hooks.show();f.actions.punch()
 assert.equal(f.reads.length,1);assert.equal(f.writes.length,0);assert.equal(f.view.canPunch.value,false)
 f.reads[0].reject(Error('无法确认状态'));await flush();f.actions.punch()
 assert.equal(f.view.workStateLabel.value,'状态待确认');assert.equal(f.writes.length,0)
 const retry=f.actions.loadAttendance();f.reads[1].resolve(null);await retry
 assert.equal(f.view.workStateLabel.value,'未签到');assert.equal(f.view.canPunch.value,true)
})
test('sign-in changes to working only after success and rapid taps cannot duplicate it',async(t)=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(null);await flush()
 f.actions.punch();f.actions.punch();assert.equal(f.writes.length,1);assert.equal(f.writes[0].checkOut,false)
 assert.equal(f.view.working.value,false);f.writes[0].reject(Error('定位失败'));await flush()
 assert.equal(f.view.workStateLabel.value,'未签到');assert.equal(f.view.attendanceError.value,'定位失败')
 f.actions.punch();f.writes[1].resolve(day('ACTIVE'));await flush()
 assert.equal(f.view.workStateLabel.value,'作业中');assert.equal(f.view.visitDisabled.value,false)
 assert.deepEqual(f.toasts,[])
})
test('checkout submits once without a modal and uses accumulated server minutes',async(t)=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
 f.actions.punch();f.actions.punch();await flush();assert.equal(f.modals.length,0);assert.equal(f.writes.length,1);assert.deepEqual(f.check.calls,["day"])
 assert.equal(f.writes[0].checkOut,true);f.writes[0].resolve(day('FINISHED'));await flush()
 assert.equal(f.view.workDuration.value,'7小时30分');assert.equal(f.view.workStateLabel.value,'已签退')
 f.actions.punch();assert.equal(f.writes.length,1);assert.equal(f.view.canPunch.value,false)
})
test('ongoing visit or recording prevents checkout and resumes the same work',async(t)=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));f.boards[0].resolve(object({active:{id:'existing'}}));await flush()
 f.check.rows=[{captureId:'existing'}]
 f.actions.punch();await flush();assert.match(f.navigation.shift(),/unfinished-visits\?day=day/);assert.equal(f.view.visitConflict.value,true);assert.equal(f.modals.length,0);assert.equal(f.writes.length,0)
 f.actions.start();assert.equal(f.navigation[0],'/visit/existing')
 f.view.active.value=null;f.local.recording=true;f.actions.punch();assert.match(f.navigation.pop(),/unfinished-visits/);const resumed=f.actions.start();f.boards[1].resolve(object({active:{id:'recording'}}));await resumed
 assert.equal(f.modals.length,0);assert.equal(f.navigation[1],'/visit/recording')
})
test('account change discards pending writes and stale reads',async(t)=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush();f.actions.punch();await flush()
 f.hooks.hide();f.session.revision++;await nextTick();f.writes[0].resolve(day('FINISHED'))
 f.plans[0].resolve(object({items:[{planId:'old'}]}));await flush()
 assert.equal(f.attendance.day?.status,'ACTIVE');assert.equal(f.view.ready.value,false);assert.equal(f.view.plans.value.length,0)
})
test('plans preserve the selected date, reject malformed responses and retain actual completion status',async(t)=>{
 const f=fixture(t);f.hooks.show();f.plans[0].resolve(object({date:'2026-11-13'}));await flush()
 assert.equal(f.view.plansLoaded.value,false);assert.match(f.view.planError.value,/格式异常/)
 f.actions.choosePlanDay({detail:{value:'2026-11-14'}});assert.match(f.plans[1].url,/date=2026-11-14$/)
 f.plans[1].resolve(object({items:[{planId:'pending',status:'PLANNED'},{planId:'done',status:'COMPLETED'},{planId:'cancelled',status:'CANCELLED'}]}));await flush()
 assert.deepEqual(Array.from(f.view.visiblePlans.value,p=>p.id),['pending','done'])
 f.attendance.day=day('FINISHED');assert.equal(f.view.visiblePlans.value[0].status,'PLANNED')
})
test('permissions prevent attendance writes and history navigation',async(t)=>{
 const f=fixture(t);f.session.permissions=[];await nextTick();f.hooks.show();f.actions.punch();f.actions.history();f.actions.start()
 assert.equal(f.reads.length,0);assert.equal(f.writes.length,0);assert.equal(f.navigation.length,0)
})

test('completed plans without a linked visit never initiate a new visit',async(t)=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
 f.actions.openPlan({id:'completed',status:'COMPLETED',visitId:'',name:'门店',storeId:'100',actionCode:'VISIT'})
 assert.deepEqual(f.navigation,['/pages/customer-detail/customer-detail?id=100&source=MINE&plan='])
})

test('follow-up plans open the exact CRM store and only physical visits pass a plan link',async(t)=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
 f.actions.openPlan({id:'p1',storeId:'170001',status:'PLANNED',actionCode:'VISIT'})
 f.actions.openPlan({id:'p2',storeId:'170002',status:'PLANNED',actionCode:'PROPOSAL'})
 assert.deepEqual(f.navigation,['/pages/customer-detail/customer-detail?id=170001&source=MINE&plan=p1','/pages/customer-detail/customer-detail?id=170002&source=MINE&plan='])
})
test('non-visit follow-up completion requires confirmation and prevents duplicate submissions',async(t)=>{
 const f=fixture(t);f.hooks.show();const plan={id:'p',storeId:'100',status:'PLANNED',actionCode:'PROPOSAL',name:'门店',objective:'发送方案'}
 f.actions.actOnPlan(plan);assert.equal(f.plans.length,1);assert.equal(f.modals.length,1)
 f.modals[0].success({confirm:true});await f.actions.completePlan(plan);assert.equal(f.plans.length,2);assert.match(f.plans[1].url,/\/p\/complete$/)
 f.plans[1].resolve({});await flush();assert.equal(plan.status,'COMPLETED')
})

test('successful sign-in returns to the selected existing store without starting a visit',async(t)=>{
 const f=fixture(t);f.returnIntent.owner=f.owner();f.returnIntent.store='existing-store';f.hooks.show();f.reads[0].resolve(null);await flush();
 f.actions.punch();assert.equal(f.navigation.length,0);f.writes[0].resolve(day('ACTIVE'));await flush();
 assert.deepEqual(f.navigation,['/pages/customer-detail/customer-detail?id=existing-store&source=MINE']);assert.equal(f.returnIntent.store,'');assert.equal(f.modals.length,0);
})

test('attendance imports the native visit layout before any page-specific CSS',()=>{
 const page=fs.readFileSync(__dirname+'/../app/pages/visits/visits.uvue','utf8')
 const css=page.split('<style>')[1]
 assert.match(css,/^\s*@import\s+"\.\.\/\.\.\/styles\/workbench-ui\.css";\s*@import\s+"\.\.\/\.\.\/styles\/visits\.css";/)
})

test('pending punches identify the exact action while an unknown or closed day has no punch button',async(t)=>{
 const f=fixture(t);f.hooks.show()
 assert.equal(f.view.showPunch.value,false)
 f.reads[0].resolve(null);await flush();f.attendance.pending=true
 assert.equal(f.view.workStateLabel.value,'签到待确认');assert.equal(f.view.punchLabel.value,'重试签到')
 f.actions.punch();assert.equal(f.writes[0].checkOut,false);f.writes[0].reject(Error('网络中断'));await flush()
 f.attendance.day=day('ACTIVE')
 assert.equal(f.view.workStateLabel.value,'签退待确认');assert.equal(f.view.punchLabel.value,'重试签退')
 f.actions.punch();await flush();assert.equal(f.writes[1].checkOut,true);f.writes[1].reject(Error('网络中断'));await flush()
 f.attendance.day=day('FINISHED')
 assert.equal(f.view.workStateLabel.value,'恢复作业待确认');assert.equal(f.view.showPunch.value,false)
 f.attendance.pending=false;f.attendance.day=day('MISSING_CHECK_OUT')
 assert.equal(f.view.workStateLabel.value,'缺签退');assert.equal(f.view.showPunch.value,false)
})

test('the visible clock rolls over at the server minute and stops when the tab is hidden',async(t)=>{
 const f=fixture(t);f.clock.now=Date.parse('2026-11-13T01:01:55.900Z');f.hooks.show()
 f.attendance.serverOffset=4000;f.reads[0].resolve(null);await flush()
 assert.equal(f.view.clockLabel.value,'09:01');assert.equal(f.timers.size,1)
 const tick=[...f.timers.values()][0];assert.equal(tick.ms,100)
 f.clock.now+=100;tick.fn();assert.equal(f.view.clockLabel.value,'09:02')
 f.hooks.hide();assert.equal(f.timers.size,0)
})

test('only an explicit retake replaces a pending photo and a resumed punch keeps its original reason',async(t)=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(null);await flush()
 f.actions.retakePhoto();assert.equal(f.writes.length,0)
 f.attendance.pending=true;f.attendance.pendingPhoto=true
 f.actions.punch();assert.equal(f.writes[0].retake,false);f.writes[0].reject(Error('网络中断'));await flush()
 f.actions.retakePhoto();assert.equal(f.writes[1].retake,true);f.writes[1].reject(Error('取消拍照'));await flush()
 f.attendance.pendingResumeReason='客户临时追加拜访';f.attendance.allowResume=true
 const read=f.actions.loadAttendance();f.reads[1].resolve(day('FINISHED'));await read
 f.actions.retakePhoto();assert.equal(f.writes[2].retake,true);assert.equal(f.writes[2].reason,'客户临时追加拜访')
 f.writes[2].reject(Error('取消拍照'));await flush()
 const retry=f.actions.resumeWork();assert.equal(f.writes[3].retake,false);assert.equal(f.writes[3].reason,'客户临时追加拜访')
 f.writes[3].resolve(day('ACTIVE'));await retry;assert.equal(f.view.working.value,true)
})

test('attendance keeps photo and background tracking instructions off the home screen',()=>{
 const page=fs.readFileSync(__dirname+'/../app/pages/visits/visits.uvue','utf8').split('<script setup')[0]
 assert.doesNotMatch(page,/需拍一张现场照|签到需要定位|签退后停止/)
 assert.match(page,/@click="retakePhoto"/)
 assert.match(page,/\{\{ attendanceError \}\}/)
})

test('return from voice enrollment requests a fresh capture even for an older pending check-in',async(t)=>{
 const f=fixture(t,'work-in')
 f.attendance.pending=true
 f.hooks.show();f.reads[0].resolve(null);await flush()
 assert.equal(f.writes.length,1)
 assert.equal(f.writes[0].retake,true)
 f.writes[0].resolve(day('ACTIVE'));await flush()
 f.hooks.hide();f.hooks.show();f.reads[1].resolve(day('ACTIVE'));await flush()
 assert.equal(f.writes.length,1)
})

test('temporary visit failures retry once without replaying operations or interrupting recording',async t=>{
 const f=fixture(t);f.local.recording=true;f.hooks.show()
 f.reads[0].reject(Error('超时'));f.boards[0].reject(Error('超时'));f.plans[0].reject(Error('超时'));await flush()
 const tick=()=>{for(const [id,timer] of [...f.timers]){f.timers.delete(id);timer.fn()}}
 tick();assert.deepEqual([f.reads.length,f.boards.length,f.plans.length],[2,2,2])
 f.reads[1].resolve(day('ACTIVE'));f.boards[1].resolve(object({active:{id:'same'}}));f.plans[1].reject(Error('超时'));await flush()
 tick();assert.equal(f.plans.length,2);assert.equal(f.view.planError.value,'超时');assert.equal(f.view.plansLoaded.value,false)
 assert.equal(f.view.working.value,true);assert.equal(f.view.active.value.id,'same');assert.equal(f.local.recording,true)
 assert.deepEqual(f.navigation,[]);assert.equal(f.writes.length,0)
})
test('manual refresh recovers failed reads once and skips pending reads',async t=>{
 const f=fixture(t);f.hooks.show()
 f.reads[0].reject(Error('超时'));f.plans[0].reject(Error('超时'));await flush()
 f.actions.refreshStatus();f.actions.refreshStatus()
 for(const timer of [...f.timers.values()])timer.fn()
 assert.deepEqual([f.reads.length,f.boards.length,f.plans.length],[2,1,2])
 f.hooks.hide();assert.equal(f.timers.size,0)
})
test('business errors and hidden or replaced sessions never replay old reads',async t=>{
 const f=fixture(t);f.hooks.show()
 f.reads[0].reject(Error('无权限'));f.boards[0].reject(Error('无权限'));await flush()
 assert.equal(f.timers.size,1)
 f.plans[0].reject(Error('超时'));await flush();f.session.revision++;await nextTick()
 assert.equal(f.timers.size,1);f.reads[1].reject(Error('超时'));await flush()
 f.hooks.hide();f.plans[1].reject(Error('超时'));await flush();assert.equal(f.timers.size,0)
})

test('checkout goes directly to missing results even on retry and photo retake, then rechecks after return',async t=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
 f.check.rows=[{status:'CHECKED_OUT',captureId:'auto'}]
 f.attendance.pending=true; f.attendance.pendingPhoto=true
 f.actions.retakePhoto();f.actions.punch();await flush()
 assert.deepEqual(f.navigation,['/pages/unfinished-visits/unfinished-visits?day=day'])
 assert.deepEqual(f.writes,[]);assert.deepEqual(f.modals,[])
 f.hooks.hide();f.check.rows=[];f.hooks.show();f.reads[1].resolve(day('ACTIVE'));await flush()
 assert.equal(f.writes.length,0);f.actions.punch();await flush()
 assert.equal(f.writes.length,1);f.writes[0].resolve(day('FINISHED'));await flush()
})
test('an unsent offline result routes before asking Sales, an older draft or a media-only queue does not block',async t=>{
 const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
 f.check.local=[{kit:{day:'day'},capture:'offline-a',server:'',ended:55}]
 f.actions.punch();await flush()
 assert.equal(f.check.calls.length,0);assert.equal(f.navigation.length,1);assert.equal(f.writes.length,0)
 f.hooks.hide();f.check.local[0].kit.day='old';f.hooks.show();f.reads[1].resolve(day('ACTIVE'));await flush()
 f.actions.punch();await flush();assert.equal(f.writes.length,1);f.writes[0].resolve(day('FINISHED'));await flush()
})
test('signout stays blocked on a failed read, a changed user, a hidden page or a changed workday',async t=>{
 for(const step of ['network','user','hide','day']){
   const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
   let resolve,reject; f.check.read=()=>new Promise((res,rej)=>{resolve=res;reject=rej})
   f.actions.punch()
   if(step==='network')reject(Error('断网'))
   if(step==='user')f.session.revision++
   if(step==='hide')f.hooks.hide()
   if(step==='day')f.attendance.day={...day('ACTIVE'),id:'next'}
   resolve([]);await flush()
   assert.equal(f.writes.length,0);assert.deepEqual(f.navigation,[])
   if(step==='network')assert.match(f.view.attendanceError.value,/断网/)
 }
})
test('server rejection after preflight always opens the unfinished list and unrelated conflicts stay on the page',async t=>{
 for(const message of ['UNFINISHED_VISITS','记录状态已变化，请刷新后重试。']){
  const f=fixture(t);f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
  f.actions.punch();await flush();f.writes[0].reject(Error(message));await flush()
  assert.equal(f.navigation.length,message==='UNFINISHED_VISITS'?1:0)
 }
})
test('attendance-only permission still uses the server checkout guard without reading visit details',async t=>{
 const f=fixture(t); f.session.permissions=['sales:context:read','sales:work-day:write'];await nextTick()
 f.hooks.show();f.reads[0].resolve(day('ACTIVE'));await flush()
 f.actions.punch();await flush()
 assert.equal(f.check.calls.length,0);assert.equal(f.writes.length,1)
 f.writes[0].reject(Error('UNFINISHED_VISITS'));await flush();assert.equal(f.navigation.length,1)
})
