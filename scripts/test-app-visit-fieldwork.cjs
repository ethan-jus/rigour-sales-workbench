const fs = require('node:fs'), vm = require('node:vm'), ts = require('typescript'), test = require('node:test'), assert = require('node:assert/strict')
const plain = value => JSON.parse(JSON.stringify(value))
function object(value) {
  if (Array.isArray(value)) return value.map(object)
  if (!value || typeof value !== 'object') return value
  const result = Object.fromEntries(Object.entries(value).map(([k,v]) => [k, object(v)]))
  for (const [name,check] of Object.entries({getString:v=>typeof v==='string',getNumber:v=>typeof v==='number',getBoolean:v=>typeof v==='boolean',getJSON:v=>v&&typeof v==='object'&&!Array.isArray(v),getArray:Array.isArray})) Object.defineProperty(result,name,{value:k=>check(result[k])?result[k]:null})
  return result
}
function load(file, modules={}) { const ctx={exports:{},require:n=>modules[n]??{}, Map, Error}; vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,ctx);return ctx.exports }
const form = load('app/services/visit-fieldwork.uts'), recording = load('app/services/visit-recording-time.uts')
function mountDateComponent(name, props, api) {
 const path = 'app/components/' + name + '/' + name + '.uvue'
 const page = fs.readFileSync(path, 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
 const emitted = [], ctx = { exports: {}, defineProps: () => props, defineEmits: () => (...event) => emitted.push(event),
   ref: value => ({value}), computed: read => ({get value() { return read() }}), watch: () => {}, nextTick: f => f() }
 vm.runInNewContext(ts.transpileModule(page + '\nexports.api = {' + api + '}', {compilerOptions: {target: ts.ScriptTarget.ES2022}}).outputText, ctx)
 return { view: ctx.exports.api, emitted }
}
test('three follow-up date columns retain the real month and clamp leap days and the earliest date', () => {
 const {view, emitted} = mountDateComponent('visit-followup-date-wheel',
   {firstDay:'2026-12-09', selectedDay:'2028-02-29'}, 'years,months,days,chooseYear,chooseMonth,chooseDay,confirm')
 view.chooseYear(2027); view.confirm(); assert.deepEqual(emitted.pop(), ['confirm','2027-02-28'])
 view.chooseMonth(1); view.chooseDay(12); view.confirm(); assert.deepEqual(emitted.pop(), ['confirm','2027-01-12'])
 view.chooseDay(1); view.chooseYear(2026); view.confirm(); assert.deepEqual(emitted.pop(), ['confirm','2026-12-09'])
 assert.deepEqual(plain(view.months.value),[12]); assert.equal(view.days.value[0],9)
})
test('a date column can be swiped or tapped and ignores scroll events from relayout', () => {
 const {view, emitted} = mountDateComponent('visit-date-column',
   {values:[2026,2027,2028],selected:2026,unit:'年',label:'年份'}, 'begin,scroll,settle,pick,targetTop')
 const at = y => ({ detail: {scrollTop:y} })
 view.scroll(at(44)); assert.equal(emitted.length,0)
 view.begin(); view.scroll(at(47)); assert.deepEqual(emitted.pop(),['pick',2027])
 view.settle(at(47)); assert.equal(view.targetTop.value,44)
 view.pick(2028); assert.deepEqual(emitted.pop(),['pick',2028]); assert.equal(view.targetTop.value,88)
})
const dictionaries = Object.entries({CRM_STORE_BUSINESS_STATUS:['OPEN','TEMP_CLOSED','CLOSED','UNKNOWN'],STORE_BUSINESS_TYPE:['TYPE'],VISIT_CONTACT_OUTCOME:['CONTACTED','OTHER_NO_CONTACT'],VISIT_NO_CONTACT_REASON:['BUSY','OTHER'],BUSINESS_LINE:['LINE','SECOND'],CUSTOMER_INTENTION_LEVEL:['HIGH','MEDIUM','LOW','NONE'],CUSTOMER_COOP_STATUS:['COOPERATED'],VISIT_NEXT_ACTION:['CONTACT']}).map(([code,values])=>({code,options:values.map(code=>({code,name:code}))}))
const valid = () => ({...form.emptyVisitFieldwork(),storeRevision:3,businessStatus:'OPEN',businessTypeCode:'TYPE',contactOutcome:'CONTACTED',contactIds:['person'],noIntention:true})
test('missing fields identify the first field and every required omission',()=>{
  const errors=plain(form.validateVisitFieldwork(form.emptyVisitFieldwork(),dictionaries,0,2,'店长想看报价'))
  assert.deepEqual(errors.map(e=>e.field),['status','type','outcome','photos']);assert.equal(errors[3].message,'请拍摄至少2张门头照')
})
test('conditional requirements match contacted, closed, and no-contact scenarios',()=>{
  let d=valid();assert.deepEqual(plain(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价')),[])
  d.businessStatus='CLOSED';assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价')[0].message,'请填写停业依据')
  d={...valid(),contactOutcome:'OTHER_NO_CONTACT',contactIds:[],noIntention:false,noContactReason:'BUSY'};assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价').length,0)
  d.noContactReason='OTHER';assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价')[0].field,'reason-detail')
  d.noContactDetail='没有接待';assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价').length,0)
})
test('each business needs progress and cooperation remains separate from intention',()=>{
 const d={...valid(),noIntention:false,businesses:[{businessLineCode:'LINE',intentionLevel:'',cooperationStatus:''}]}
 assert.match(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价')[0].message,/LINE.*合作进展/)
 d.businesses[0].cooperationStatus='COOPERATED';assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价').length,0)
 assert.equal(form.visitFieldworkBody(d).businesses[0].intentionLevel,'')
 d.businesses[0].businessLineCode='DISABLED';assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价')[0].message,'请重新选择有效业务')
})
test('switching contact outcome excludes hidden selections and follow-up fields are paired',()=>{
 const d={...valid(),contactOutcome:'OTHER_NO_CONTACT',noContactReason:'BUSY',businesses:[{businessLineCode:'LINE',intentionLevel:'HIGH',cooperationStatus:''}],nextAction:'CONTACT'}
 const body=plain(form.visitFieldworkBody(d));assert.deepEqual(body.contactIds,[]);assert.deepEqual(body.businesses,[]);assert.equal(body.noIntention,false);assert.equal(body.nextContactDate,null)
 assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'店长想看报价').at(-1).message,'请选择下次跟进日期')
})
test('follow-up dates start tomorrow in Shanghai and survive year, month and leap-year boundaries',()=>{
 const first=form.visitFollowupTomorrow
 assert.equal(first(Date.parse('2026-12-31T15:59:59Z')),'2027-01-01')
 assert.equal(first(Date.parse('2026-12-31T16:00:00Z')),'2027-01-02')
 assert.equal(first(Date.parse('2028-02-28T03:00:00Z')),'2028-02-29')
 assert.equal(first(Date.parse('2028-02-29T03:00:00Z')),'2028-03-01')
 const draft={...valid(),nextAction:'CONTACT'}
 for(const [day,ok] of [['1970-01-01',false],['2026-12-08',false],['2026-12-09',true],['2028-02-29',true],['2027-02-29',false],['not-a-date',false]]){
   draft.nextContactDate=day
   assert.equal(form.validateVisitFieldwork(draft,dictionaries,1,1,'约访门店','2026-12-09').length===0,ok,day)
 }
})
test('recording clock continues through five-minute rollover, upload, resume and restart',()=>{
 const clip={id:'first',durationMs:300000}
 assert.equal(recording.pendingVisitRecordingTime([],[],299000),299000)
 assert.equal(recording.pendingVisitRecordingTime([clip],[],0),300000)
 assert.equal(recording.pendingVisitRecordingTime([clip],[clip],17000),17000)
 assert.equal(recording.pendingVisitRecordingTime([clip,clip],[clip],17000),17000)
 assert.equal(recording.pendingVisitRecordingTime([],[clip],0),0)
 assert.equal(recording.pendingVisitRecordingTime([clip,{id:'short-tail',durationMs:12000}],[],0),312000)
 assert.equal(recording.pendingVisitRecordingTime([{id:'a',durationMs:602000}],[{id:'a',durationMs:598000}],0),0)
 // Interruptions contribute no wall-clock time; only recorded samples are accumulated.
 assert.equal(recording.pendingVisitRecordingTime([clip],[],17000),317000)
})
test('inline receptionist creation stays in place, preserves draft, selects result and prevents duplicate requests',async()=>{
 const storage=new Map(), requests=[];let finish
 const crm={crmOwner:()=> 'tenant:user',crmMessage:e=>e.message,crmObject:r=>r.getJSON('data'),crmContact:r=>({id:r.getString('id'),name:r.getString('name'),role:r.getString('role'),status:'ACTIVE'}),crmMutation:(...args)=>{requests.push(args);return new Promise(resolve=>finish=resolve)}}
 const modules={'../../services/crm.uts':crm,'../../services/visit-fieldwork.uts':form,'../../services/visit-recording-time.uts':recording,'../../services/visit-policy.uts':{emptyCaptureRules:()=>({})},'../../services/session.uts':{session:{authenticated:true}},'../../services/crm-media.uts':{crmMediaOwner:()=> 'tenant:user'},'../../services/crm-departure.uts':{crmDeparture:{}}}
 const page=fs.readFileSync('app/pages/crm-visit/crm-visit.uvue','utf8')
 const source=page.split('<script setup lang="uts">')[1].split('</script>')[0]
 const component=fs.readFileSync('app/components/store-contact-sheet/store-contact-sheet.uvue','utf8')
 const renderRoles=require('vue').compile(component.match(/<view class="cv-role-options">[\s\S]*?<\/view>/)[0],{isCustomElement:tag=>tag==='view'})
 const ctx={exports:{},require:n=>modules[n]??{},ref:value=>({value}),computed:f=>({get value(){return f()}}),watch:()=>{},onBackPress:()=>{},onLoad:()=>{},onShow:()=>{},onHide:()=>{},onUnload:()=>{},nextTick:f=>f(),setTimeout:f=>f(),uni:{getElementById:()=>null,getStorageSync:k=>storage.get(k)??'',setStorageSync:(k,v)=>storage.set(k,v),navigateTo:()=>{throw Error('must stay on visit page')}},Promise,Error,Map}
 function run(source, api, context) {
   vm.runInNewContext(ts.transpileModule(source+'\nexports.api={'+api+'};',{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,context)
   return context.exports.api
 }
 const a=run(source,'ready,note,outcome,fieldwork,dictionaries,selected,storeId,captureId,sheet,contactRoles,contactBusy,manageContacts,openPeople,closeSheet,contactSaved',ctx)
 const roles=[{code:'OWNER',name:'老板'},{code:'MANAGER',name:'店长'},{code:'STAFF',name:'店员'},{code:'OTHER',name:'其他'}]
 a.ready.value=true;a.storeId.value='store';a.captureId.value='visit';a.note.value='已写好的沟通内容';a.outcome.value='CONTACTED';a.fieldwork.value=valid();a.dictionaries.value=[...dictionaries,{code:'STORE_CONTACT_ROLE',options:roles}]
 const props={inVisit:true,roles:a.contactRoles.value,storeId:'store',get open(){return a.sheet.value==='contact'}}
 const c=run(component.split('<script setup lang="uts">')[1].split('</script>')[0],
   'contactName,contactRole,selectedRoles,contactError,contactBusy,chooseRole,addContact,close',
   {...ctx,exports:{},onMounted:()=>{},onUnmounted:()=>{},defineProps:()=>props,defineEmits:()=> (event,value)=>{
     if(event==='cancel') a.closeSheet()
     if(event==='saving') a.contactBusy.value=value
     if(event==='saved') a.contactSaved(value)
   }})
 a.openPeople();assert.equal(a.sheet.value,'people');a.manageContacts();assert.equal(a.sheet.value,'contact')
 await c.addContact();assert.match(c.contactError.value,/姓名/);c.contactName.value='未保存称呼'
 await c.addContact();assert.match(c.contactError.value,/角色/);c.close();assert.equal(a.sheet.value,'people');a.manageContacts();assert.equal(c.contactName.value,'未保存称呼')
 const buttons=()=>renderRoles({rolesToShow:roles,inVisit:true,selectedRoles:c.selectedRoles.value,contactBusy:c.contactBusy.value,chooseRole:c.chooseRole},[]).children[0].children
 for (const [index,role] of roles.entries()) {
   if (index > 0) { a.openPeople(); a.manageContacts() }
   c.contactName.value='接待人'+index
   buttons()[(index+1)%roles.length].props.onClick()
   buttons()[index].props.onClick()
   assert.equal(c.selectedRoles.value.length,2)
   buttons()[(index+1)%roles.length].props.onClick()
   assert.deepEqual(buttons().map(b=>b.children),roles.map(r=>(r.code===role.code?'✓ ':'')+r.name))
   buttons()[(index+1)%roles.length].props.onClick()
   const pending=c.addContact();await c.addContact();c.close()
   assert.equal(requests.length,index+1);assert.equal(a.contactBusy.value,true);assert.equal(a.sheet.value,'contact')
   assert.equal(requests[index][2].role,role.name)
   assert.deepEqual(plain(requests[index][2].roles),[role,roles[(index+1)%roles.length]].map(r=>({code:'D_'+r.code,name:r.name})))
   finish(object({data:{id:'person-'+index,name:c.contactName.value,role:role.name}}));await pending
   assert.equal(a.selected.value.at(-1),'person-'+index);assert.equal(a.sheet.value,'');assert.equal(a.contactBusy.value,false)
 }
 assert.equal(a.note.value,'已写好的沟通内容');assert.equal(a.fieldwork.value.businessTypeCode,'TYPE')
 assert.match([...storage.values()].at(-1),/已写好的沟通内容/)
})

test('detail contact sheet keeps typed values on a rejected save and submits optional contact fields on retry',async()=>{
 const page=fs.readFileSync('app/components/store-contact-sheet/store-contact-sheet.uvue','utf8')
 const source=page.split('<script setup lang="uts">')[1].split('</script>')[0]
 let mounted, attempt=0
 const events=[],writes=[]
 const crm={crmEmailError:load('app/services/crm.uts').crmEmailError,crmOwner:()=> 'test-owner',crmMessage:e=>e.message,crmObject:r=>r.getJSON('data'),
   crmCall:async path=>{assert.match(path,/dictionaryCode=STORE_CONTACT_ROLE$/);return object({data:{items:[{dictionaryItemCode:'MANAGER',dictionaryItemName:'店长'}]}})},
   crmContact:row=>({id:row.getString('id')}),
   crmMutation:async(...args)=>{writes.push(args);if(++attempt===1)throw new Error('保存失败');return object({data:{id:'new-contact'}})}}
 const ctx={exports:{},require:()=>crm,defineProps:()=>({inVisit:false,storeId:'s1',open:true}),defineEmits:()=> (...args)=>events.push(args),
   onMounted:f=>mounted=f,onUnmounted:()=>{},watch:()=>{},ref:value=>({value}),computed:f=>({get value(){return f()}})}
 const compiled=ts.transpileModule(source+'\nexports.api={rolesToShow,contactName,contactRole,contactPhone,contactWechat,contactEmail,primary,contactError,addContact};',
   {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
 vm.runInNewContext(compiled,ctx);mounted();await new Promise(setImmediate)
 const a=ctx.exports.api;assert.equal(a.rolesToShow.value[0].name,'店长')
 a.contactName.value=' 小张 ';a.contactRole.value='区域经理';a.contactPhone.value=' 010-12345678 ';a.contactWechat.value=' 张经理 ';a.primary.value=true
 a.contactEmail.value='bad@example.com;other@example.com'
 await a.addContact();assert.match(a.contactError.value,/邮箱/);assert.equal(writes.length,0)
 a.contactEmail.value=' Test+1@example.com '
 await a.addContact();assert.equal(a.contactError.value,'保存失败');assert.equal(a.contactName.value,' 小张 ')
 assert.equal(events.filter(([event])=>event==='saved').length,0)
 await a.addContact()
 assert.deepEqual(plain(writes[1]),['/crm/stores/s1/contacts','POST',{name:'小张',role:'区域经理',roles:[{code:null,name:'区域经理'}],primary:true,phone:'010-12345678',wechatHint:'张经理',email:'Test+1@example.com'}])
 assert.deepEqual(plain(writes[0]),plain(writes[1]));assert.equal(a.contactEmail.value,'')
 assert.equal(events.filter(([event])=>event==='saved').length,1)
})

test('server rejections focus the precise field without hiding non-field failures',()=>{
 assert.deepEqual(plain(form.visitServerFieldError('接待人已变更，请重新选择')),{field:'contacts',message:'接待人已变更，请重新选择'})
 assert.equal(form.visitServerFieldError('请选择下次跟进日期').field,'followup')
 assert.equal(form.visitServerFieldError('请补充未接触原因').field,'reason-detail')
 assert.equal(form.visitServerFieldError('门店资料已更新，请刷新后确认'),null)
 assert.equal(form.visitServerFieldError('网络不可用'),null)
})

test('communicated visits require a written outcome regardless of audio; no-contact visits use the reason',()=>{
 const d=valid()
 assert.equal(form.validateVisitFieldwork(d,dictionaries,1,1,'  ')[0].field,'communication-note')
 assert.equal(form.visitServerFieldError('请填写本次沟通要点').field,'communication-note')
 d.contactOutcome='OTHER_NO_CONTACT';d.noContactReason='BUSY'
 assert.deepEqual(plain(form.validateVisitFieldwork(d,dictionaries,1,1,'')),[])
})

test('email capability is scoped to store contacts and binding, never counts as phone or wecom',()=>{
 const crm=load('app/services/crm.uts')
 for (const path of ['/crm/stores/1/contacts','/crm/stores/1/visits/2/contacts','/crm/stores/1/contacts/3/methods/4/verification','/crm/wecom/contacts/5/bind'])
   assert.equal(crm.crmContactPath(path),path+'?includeEmail=true')
 assert.equal(crm.crmContactPath('/crm/stores/1'),'/crm/stores/1')
 const person=crm.crmContact(object({methods:[{type:'EMAIL',value:'A@example.com'},{type:'OTHER'}]}))
 assert.equal(person.methods[0].type,'EMAIL');assert.equal(person.methods[1].type,'UNKNOWN')
 assert.equal(person.hasPhone,false);assert.equal(person.wecom,false)
})
