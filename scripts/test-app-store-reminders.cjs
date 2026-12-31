const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript')
const test = require('node:test'), assert = require('node:assert/strict')
function object(value) {
  if (Array.isArray(value)) return value.map(object)
  if (!value || typeof value !== 'object') return value
  const result = Object.fromEntries(Object.entries(value).map(([k,v]) => [k,object(v)]))
  for (const [name,type] of [['getString','string'],['getNumber','number'],['getBoolean','boolean'],['getJSON','object']]) Object.defineProperty(result,name,{value:k=>typeof result[k] === type?result[k]:null})
  return result
}
function fixture() {
  const session = {authenticated:true,tenantId:'tenant',userId:'sales',revision:1,permissions:[]}, requests=[]
  let handler=()=>({data:{}})
  const modules={
    './session.uts':{session}, './customer-cache.uts':{invalidateCustomerCache:()=>{}},
    './api.uts':{requestApi:(url,method,body,ok,fail)=>{requests.push({url,method,body});Promise.resolve().then(()=>handler(url,body)).then(r=>ok(object(r)),e=>fail(e.message))}},
    './sales-profile.uts':{}, './location.uts':{},
  }
  for(const file of ['visits','crm','store-reminders']) {
    const ctx={UTSJSONObject:{keys:Object.keys},exports:{},require:p=>modules[p],Error,Date,JSON:{parse:s=>object(JSON.parse(s)),stringify:JSON.stringify}}
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/services/'+file+'.uts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
    modules['./'+file+'.uts']=ctx.exports
  }
  return {api:modules['./store-reminders.uts'],session,requests,respond:f=>{handler=f}}
}

const scope={firstHours:24,noOrderDays:3,revisitDays:60}
const summary={...scope,firstVisit:3,overdue:2,noOrder:0,revisit:5,expiring:0}
const row={id:'2138577973361209345',storeId:'2138577973361209345',ownershipId:'2138577973361209346',kind:'NO_ORDER',
  name:'示例门店',address:'浙江省杭州市拱墅区 测试路',baseAt:'2026-12-31T10:09:04.685329Z',dueAt:'2027-01-03T10:09:04.685329Z',
  deadlineAt:'2027-01-07T10:09:04.685329Z',overdue:false,canRecord:true}
const page=(kind,items,other={})=>({data:{kind,items,total:items.length,nextCursor:null,...scope,...other}})
const receipt={id:'2138577973361209349',storeId:row.id,channel:'PHONE',recordedAt:'2027-01-03T12:00:30Z'}
test('customer summary and assignment count use independent contracts and fail closed on malformed counts',async()=>{
  const f=fixture()
  f.respond(()=>({data:summary}))
  const result=await f.api.storeReminderSummary()
  assert.deepEqual({...result},summary)
  assert.equal(f.requests[0].url,'/crm/stores/reminders/summary')
  for (const bad of [{overdue:4},{firstVisit:-1},{revisit:0.5},{noOrder:null},{firstHours:0},{noOrderDays:NaN},{expiring:undefined}]){
    f.respond(()=>({data:{...summary,...bad}}))
    await assert.rejects(f.api.storeReminderSummary())
  }
  f.respond(()=>({data:{total:0}}))
  assert.equal(await f.api.assignedFollowupCount(),0)
  assert.equal(f.requests.at(-1).url,'/analytics/me/followups?size=1&page=1&closed=false')
  f.respond(()=>({data:{total:'0'}}))
  await assert.rejects(f.api.assignedFollowupCount())
})
test('UTC dates display in China across years without clamping the future deadline, original microseconds and string IDs survive',async()=>{
  const f=fixture()
  f.respond(()=>page('NO_ORDER',[row]))
  const r=(await f.api.storeReminderPage('NO_ORDER')).items[0]
  assert.equal(r.id,row.id)
  assert.equal(r.ownershipId,row.ownershipId)
  assert.equal(r.baseAt,row.baseAt)
  assert.equal(r.baseText,'2026-12-31 18:09')
  assert.equal(r.dueText,'2027-01-03 18:09')
  assert.equal(r.deadlineText,'2027-01-07 18:09')
  assert.equal(f.requests[0].url,'/crm/stores/reminders?kind=NO_ORDER&size=20')
  f.respond(()=>page('NO_ORDER',[{...row,baseAt:'2025-12-31T16:00:00Z'}]))
  assert.equal((await f.api.storeReminderPage('NO_ORDER')).items[0].baseText,'2026-01-01 00:00')
})
test('unsupported types, bad cursors, misplaced history, missing attributes and duplicate stores cannot appear as pending',async()=>{
  const f=fixture()
  await assert.rejects(f.api.storeReminderPage('ALL'))
  await assert.rejects(f.api.storeReminderPage('FIRST_VISIT','REVISIT-1780000000-0-2'))
  await assert.rejects(f.api.storeReminderPage('FIRST_VISIT','&size=100'))
  assert.equal(f.requests.length,0)
  for (const bad of [{kind:'REVISIT'},{overdue:true},{storeId:1},{name:''},{ownershipId:null},{canRecord:1},
      {baseAt:'2025-12-31T15:59:59.999999Z'},{baseAt:'2026-02-30T10:00:00Z'},{dueAt:'wrong'}]){
    f.respond(()=>page('NO_ORDER',[{...row,...bad}]))
    await assert.rejects(f.api.storeReminderPage('NO_ORDER'))
  }
  for(const response of [page('NO_ORDER',[row,row]),page('NO_ORDER',[],{total:1}),
      page('NO_ORDER',[],{nextCursor:'NO_ORDER-1780000000-0-2'}),page('NO_ORDER',[row],{total:0}),
      page('NO_ORDER',[row],{nextCursor:'NO_ORDER-1780000000-0-2'})]){
    f.respond(()=>response)
    await assert.rejects(f.api.storeReminderPage('NO_ORDER'))
  }
  f.respond(()=>page('FIRST_VISIT',[{...row,kind:'FIRST_VISIT'}]))
  await assert.rejects(f.api.storeReminderPage('FIRST_VISIT'))
})
test('CRM cursor stays opaque through automatic paging and refuses a stalled cursor',async()=>{
  const f=fixture(),cursor='NO_ORDER-1780000000-123456-2138577973361209345'
  f.respond(()=>page('NO_ORDER',[row],{total:2,nextCursor:cursor}))
  assert.equal((await f.api.storeReminderPage('NO_ORDER')).cursor,cursor)
  await assert.rejects(f.api.storeReminderPage('NO_ORDER',cursor))
  assert.equal(f.requests.at(-1).url,'/crm/stores/reminders?kind=NO_ORDER&size=20&cursor='+cursor)
})
test('first visit requires on-site, read-only entries cannot write and recorded contact never initiates external calls',async()=>{
  const f=fixture()
  for(const data of [{...row,kind:'FIRST_VISIT'},{...row,kind:'RECORDED'},{...row,canRecord:false}])
    await assert.rejects(f.api.recordStoreContact(data,'PHONE','已确认'))
  for (const [kind,note] of [['VISIT','到店'],['','已联系'],['PHONE','  '],['WECOM','X'.repeat(501)],['PHONE','abc\ndef']])
    await assert.rejects(f.api.recordStoreContact(row,kind,note))
  assert.equal(f.requests.length,0)
  f.respond(()=>{throw new Error('超时')})
  await assert.rejects(f.api.recordStoreContact(row,'PHONE',' 已确认 '),/超时/)
  f.respond(()=>({data:receipt}))
  await f.api.recordStoreContact(row,'PHONE','已确认')
  const [a,b]=f.requests
  assert.equal(a.url,'/crm/stores/reminders/'+row.storeId+'/contact-records')
  assert.equal(a.method,'POST')
  assert.match(a.body.requestId,/^crm-/)
  assert.equal(a.body.requestId,b.body.requestId)
  assert.equal(a.body.baseAt,row.baseAt)
  assert.equal(a.body.note,'已确认')
  assert.equal(f.requests.length,2)
  f.respond(()=>({data:{...receipt,storeId:'3',channel:'WECOM'}}))
  await assert.rejects(f.api.recordStoreContact(row,'WECOM','已回复'),/确认/)
})
test('recorded history uses event identity, never a new write entry, and a different account drops previous replies',async()=>{
  const f=fixture()
  const historical={...row,...receipt,kind:'RECORDED',canRecord:false,note:'已联系',baseAt:null,dueAt:null,deadlineAt:null}
  f.respond(()=>page('RECORDED',[historical]))
  const item=(await f.api.storeReminderPage('RECORDED')).items[0]
  assert.equal(item.id,receipt.id)
  assert.equal(item.recordedText,'2027-01-03 20:00')
  assert.equal(item.canRecord,false)
  const old=f.api.storeReminderPage('RECORDED')
  f.session.revision++
  await assert.rejects(old,/账号/)
})

// Exercise the page script with a controllable transport. Keep permission changes and native back presses real.
const {reactive, ref, computed, watch, nextTick} = require('vue')
const reminderSource = fs.readFileSync(path.join(__dirname, '../app/pages/store-reminders/store-reminders.uvue'),'utf8')
const reminderScript = reminderSource.split('<script setup lang="uts">')[1].split('</script>')[0]
const validReminderKind = fixture().api.validReminderKind
const pageScript = ts.transpileModule(reminderScript + `
  exports.view={activeKind,invalidRoute,rows,total,cursor,loading,loadingMore,loaded,staleList,error,loadMoreError,
    recordTarget,recordChannel,recordNote,recordError,confirming,submitting,navTitle,ruleHint,totalLabel,hasMore,endLabel,blockedMessage}
  exports.actions={rowTimeText,openStore,openRecorded,openRecord,closeRecord,selectChannel,requestConfirmRecord,
    cancelConfirmRecord,submitRecord,refresh,retryMore,onScrollToLower}
`,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
const settle = () => new Promise(setImmediate)
const list = (items,extra={})=>({...scope,items,total:items.length,cursor:'',...extra})
const sample = (kind='NO_ORDER',index=1)=>({...row,kind,id:String(index),storeId:String(index),canRecord:['NO_ORDER','REVISIT','EXPIRING'].includes(kind)})
function pageFixture(kind='NO_ORDER', options={}, backend={}) {
  const session = reactive({actor:'tenant:sales', read:true, write:true, revision:1,now:Date.UTC(2026,11,31,1), ...options})
  const hooks = {}, reads=[], writes=[], toasts=[], navigations=[], titles=[]
  const deferred = (queue, data)=>new Promise((resolve,reject)=>queue.push({...data,resolve,reject}))
  const modules={
    '../../services/session.uts': {
      hasPermission: key=>!!session.actor && (key==='crm:pool:private-read'?session.read:key==='crm:store:visit-write'&&session.write),
      requireSession: ()=>!!session.actor
    },
    '../../services/home-cache.uts':{homeReadRevision:()=>session.revision},
    '../../services/crm.uts':{crmToday:()=>options.today||'2026-12-31',crmOwner:()=>session.actor?[session.actor,session.read,session.write].join(':'):'',crmMessage:e=>e.message},
    '../../services/store-reminders.uts':{
      validReminderKind,
      storeReminderPage:(kind,cursor)=>deferred(reads,{kind,cursor}),
      recordStoreContact:(store,channel,note)=>deferred(writes,{store,channel,note}),
      ...backend
    }
  }
  const context={
    exports:{}, require:p=>modules[p], ref, computed, watch, Date:{now:()=>session.now},
    onShow:f=>hooks.show=f, onLoad:f=>hooks.load=f, onUnload:f=>hooks.unload=f, onHide:f=>hooks.hide=f, onBackPress:f=>hooks.back=f,
    uni:{setNavigationBarTitle:v=>titles.push(v.title),showToast:v=>toasts.push(v.title),navigateTo:v=>navigations.push(v.url)}
  }
  vm.runInNewContext(pageScript,context)
  hooks.load({kind})
  hooks.show()
  return {...context.exports,session,reads,writes,hooks,toasts,navigations,titles}
}
test('非法入口、未登录或无私海读权限均不可读写，首访不能被电话或企微完成',async()=>{
  for(const f of [pageFixture('DUMMY'),pageFixture(''),pageFixture('FIRST_VISIT',{read:false}),pageFixture('NO_ORDER',{actor:''})]) {
    assert.equal(f.reads.length,0)
    f.actions.openRecord(sample())
    assert.equal(f.view.recordTarget.value,null)
  }
  for(const [kind,write,serverAllowed] of [['FIRST_VISIT',true,true],['NO_ORDER',false,true],['EXPIRING',true,false],['RECORDED',true,false]]) {
    const f=pageFixture(kind,{write})
    const item={...sample(kind),canRecord:serverAllowed}
    f.reads[0].resolve(list([item])); await settle()
    f.actions.openRecord(item)
    assert.equal(f.view.recordTarget.value,null)
    f.actions.openStore({...item,id:'unlisted'})
    assert.equal(f.navigations.length,0)
    f.actions.openStore(item)
    assert.deepEqual(f.navigations,['/pages/customer-detail/customer-detail?id=1&source=MINE'])
    assert.equal(f.writes.length,0)
  }
})
test('沟通前校验渠道、正文与归属，系统返回逐层退出确认和编辑',async()=>{
  const f=pageFixture()
  const item=sample()
  f.reads[0].resolve(list([item]));await settle()
  const a=f.actions, v=f.view
  a.openRecord(item)
  a.selectChannel('INVALID')
  a.requestConfirmRecord()
  assert.match(v.recordError.value,/沟通方式/)
  a.selectChannel('PHONE')
  for(const invalid of ['   ','a\nb','客'.repeat(501)]) {
    v.recordNote.value=invalid
    await nextTick()
    a.requestConfirmRecord()
    assert.ok(v.recordError.value)
    assert.equal(v.confirming.value,false)
  }
  v.recordNote.value='了解补货计划'
  await nextTick()
  a.requestConfirmRecord()
  assert.equal(v.confirming.value,true)
  assert.equal(f.hooks.back(),true)
  assert.equal(v.confirming.value,false)
  assert.equal(v.recordNote.value,'了解补货计划')
  a.requestConfirmRecord()
  v.rows.value=[{...item,ownershipId:'changed'}]
  await a.submitRecord()
  assert.equal(f.writes.length,0)
  assert.match(v.recordError.value,/变化|刷新/)
  assert.equal(f.hooks.back(),true)
  assert.equal(v.recordTarget.value,null)
  assert.equal(f.hooks.back(),false)
})
test('企微、电话和临期回访提交失败保留草稿，防连点，成功后从第一页重新读取',async()=>{
  for(const [kind,channel] of [['NO_ORDER','WECOM'],['REVISIT','PHONE'],['EXPIRING','WECOM']]) {
    const f=pageFixture(kind)
    const item=sample(kind)
    f.reads[0].resolve(list([item]));await settle()
    const a=f.actions,v=f.view
    a.openRecord(item)
    a.selectChannel(channel)
    v.recordNote.value=' 已核对库存 '
    await nextTick()
    await a.submitRecord()
    assert.equal(f.writes.length,0)
    a.requestConfirmRecord()
    const first=a.submitRecord()
    await a.submitRecord()
    assert.equal(f.hooks.back(),true)
    assert.equal(f.writes.length,1)
    assert.equal(f.writes[0].note,'已核对库存')
    assert.equal(f.writes[0].channel,channel)
    f.writes[0].reject(new Error('操作超时'));await first
    assert.match(v.recordError.value,/操作超时/)
    assert.equal(v.recordNote.value.trim(),'已核对库存')
    assert.equal(v.recordChannel.value,channel)
    assert.equal(v.confirming.value,false)
    a.requestConfirmRecord()
    const second=a.submitRecord()
    f.writes[1].resolve(receipt);await second
    assert.equal(f.toasts.length,1)
    assert.equal(v.recordTarget.value,null)
    assert.equal(f.reads.length,2)
    assert.equal(f.reads[1].cursor,'')
    f.reads[1].resolve(list([]));await settle()
    assert.equal(v.total.value,0)
    assert.equal(v.rows.value.length,0)
  }
})
test('从沟通记录返回原类别，不混入已完成记录或前一账号的迟到响应',async()=>{
  const f=pageFixture('REVISIT')
  f.actions.openRecorded()
  assert.equal(f.reads[1].kind,'RECORDED')
  f.reads[1].resolve(list([sample('RECORDED',3)])); await settle()
  f.reads[0].resolve(list([sample('REVISIT')])); await settle()
  assert.equal(f.view.rows.value[0].kind,'RECORDED')
  assert.match(f.view.totalLabel.value,/1 条/)
  assert.equal(f.hooks.back(),true)
  assert.equal(f.reads[2].kind,'REVISIT')
  f.session.actor='tenant:replacement'; await nextTick()
  f.reads[2].resolve(list([sample('REVISIT')])); await settle()
  assert.equal(f.view.rows.value.length,0)
  assert.equal(f.reads.length,4)
  f.reads[3].resolve(list([sample('REVISIT',5)])); await settle()
  f.actions.openRecord(f.view.rows.value[0])
  f.actions.selectChannel('WECOM')
  f.view.recordNote.value='企微沟通'
  f.actions.requestConfirmRecord()
  const write=f.actions.submitRecord()
  f.session.write=false;await nextTick()
  f.writes[0].resolve(receipt);await write
  assert.equal(f.view.recordTarget.value,null)
  assert.equal(f.view.recordNote.value,'')
  assert.equal(f.toasts.length,0)
  f.hooks.unload()
  f.reads.at(-1).resolve(list([sample('REVISIT',7)]));await settle()
  assert.equal(f.view.rows.value.length,0)
})
test('触底并发只续一次，网络错误保留首屏可重试，已离开不续页',async()=>{
  const f=pageFixture()
  f.reads[0].resolve(list([sample()],{total:2,cursor:'next'}));await settle()
  f.actions.onScrollToLower()
  f.actions.onScrollToLower()
  assert.equal(f.reads.length,2)
  assert.equal(f.reads.at(-1).cursor,'next')
  f.reads[1].reject(new Error('连接断开'));await settle()
  assert.equal(f.view.rows.value.length,1)
  assert.match(f.view.loadMoreError.value,/连接断开/)
  f.actions.onScrollToLower()
  assert.equal(f.reads.length,2)
  f.actions.retryMore()
  f.reads[2].resolve(list([sample('NO_ORDER',2)],{total:2}));await settle()
  assert.equal(f.view.rows.value.length,2)
  assert.equal(f.view.hasMore.value,false)
  assert.match(f.view.endLabel.value,/2 家/)
  f.actions.refresh()
  f.reads[3].resolve(list([sample()],{total:2,cursor:'next'}));await settle()
  f.hooks.hide()
  f.actions.onScrollToLower()
  assert.equal(f.reads.length,4)
  assert.match(reminderSource,/@scrolltolower="onScrollToLower"/)
  assert.doesNotMatch(reminderSource,/>加载更多</)
})

test('分页期间总数增减、部分重复或漏店会提示刷新，不能伪报已全部展示',async()=>{
  for(const extra of [
    list([sample('NO_ORDER',3)],{total:3}),
    list([sample('NO_ORDER',2),sample('NO_ORDER',3)],{total:4}),
    list([sample('NO_ORDER',3)],{total:4}),
    list([sample('NO_ORDER',3),sample('NO_ORDER',4)],{total:5,cursor:'next2'}),
    list([sample('NO_ORDER',3),sample('NO_ORDER',4)],{total:4,cursor:'inconsistent'})
  ]) {
    const f=pageFixture()
    f.reads[0].resolve(list([sample(),sample('NO_ORDER',2)],{total:4,cursor:'after-2'}));await settle()
    f.actions.onScrollToLower()
    f.reads[1].resolve(extra); await settle()
    assert.equal(f.view.staleList.value,true)
    assert.match(f.view.totalLabel.value,/变化|刷新/)
    f.actions.openRecord(f.view.rows.value[0])
    assert.equal(f.view.recordTarget.value,null)
    assert.match(f.view.loadMoreError.value,/刷新/)
    assert.equal(f.view.hasMore.value,false)
    f.actions.retryMore()
    assert.equal(f.reads.length,2)
    f.actions.refresh()
    f.reads[2].resolve(list([sample('NO_ORDER',4)]));await settle()
    assert.equal(f.view.staleList.value,false)
    assert.equal(f.view.loadMoreError.value,'')
    assert.equal(f.view.total.value,1)
  }
})

test('首页首访逾期使用独立清单和游标，只能到店，返回仍保持逾期分类',async()=>{
  const s=fixture()
  const due={...row,kind:'OVERDUE',overdue:true,canRecord:false}
  const cursor='OVERDUE-1780000000-0-25'
  s.respond(()=>page('OVERDUE',[due]))
  const details=await s.api.storeReminderPage('OVERDUE',cursor)
  assert.equal(s.requests.at(-1).url,'/crm/stores/reminders?kind=OVERDUE&size=20&cursor='+cursor)
  assert.equal(details.items[0].overdue,true)
  assert.equal(details.items[0].canRecord,false)
  await assert.rejects(s.api.recordStoreContact({...due,canRecord:true},'PHONE','禁止代首访'))
  await assert.rejects(s.api.storeReminderPage('FIRST_VISIT',cursor))
  await assert.rejects(s.api.storeReminderPage('OVERDUE',cursor.replace('OVERDUE','FIRST_VISIT')))
  for(const bad of [{overdue:false},{canRecord:true},{kind:'FIRST_VISIT'}]){
    s.respond(()=>page('OVERDUE',[{...due,...bad}]))
    await assert.rejects(s.api.storeReminderPage('OVERDUE'))
  }
  const f=pageFixture('OVERDUE')
  assert.equal(f.reads[0].kind,'OVERDUE')
  f.reads[0].resolve(details);await settle()
  assert.equal(f.view.navTitle.value,'首访逾期')
  assert.equal(f.view.totalLabel.value,'共 1 家')
  assert.match(f.view.ruleHint.value,/24小时.*本人.*到店/)
  assert.match(f.actions.rowTimeText(details.items[0]),/^首访截止 /)
  f.actions.openRecord({...details.items[0],canRecord:true})
  assert.equal(f.view.recordTarget.value,null)
  f.actions.openStore(details.items[0])
  assert.ok(f.navigations.at(-1).includes('source=MINE'))
  f.actions.openRecorded()
  assert.equal(f.reads.at(-1).kind,'RECORDED')
  assert.equal(f.hooks.back(),true)
  assert.equal(f.reads.at(-1).kind,'OVERDUE')
  assert.equal(f.writes.length,0)
})
test('首访、未下单、成交和保护期只突出各自关键时间，跨年保留年份',async()=>{
  for(const [kind,expected,rule] of [
    ['FIRST_VISIT','首访截止 2027-01-01 12:00','24小时'],
    ['NO_ORDER','上次跟进 12-30 10:09','5天'],
    ['REVISIT','上次下单 12-30 10:09','60天'],
    ['EXPIRING','保护截止 2027-01-03 10:09','不延长保护期']
  ]){
    const f=pageFixture(kind)
    const item={...sample(kind),baseText:'2026-12-30 10:09',dueText:'2027-01-01 12:00',deadlineText:'2027-01-03 10:09'}
    f.reads[0].resolve(list([item],{noOrderDays:5}))
    await settle()
    assert.ok(f.view.ruleHint.value.includes(rule),kind)
    assert.equal(f.actions.rowTimeText(item),expected)
  }
})
test('取消编辑或短时只读门店详情保留两页，写入、超时、切换账号和普通后台返回重新获取',async()=>{
  for(const scenario of ['read','write','timeout','account','background','clock-reset']){
    const f=pageFixture()
    f.reads[0].resolve(list([sample()],{total:2,cursor:'next'})); await settle()
    f.actions.onScrollToLower()
    const item=sample('NO_ORDER',2)
    f.reads[1].resolve(list([item],{total:2})); await settle()
    f.actions.openRecord(item)
    assert.ok(f.hooks.back())
    assert.equal(f.view.rows.value.length,2)
    if(scenario!=='background') f.actions.openStore(item)
    f.hooks.hide()
    if(scenario==='write') f.session.revision++
    if(scenario==='timeout') f.session.now+=61000
    if(scenario==='clock-reset') f.session.now-=1
    if(scenario==='account') f.session.actor='different'
    await nextTick()
    f.hooks.show()
    if(scenario==='read'){
      assert.equal(f.reads.length,2)
      assert.equal(f.view.rows.value[1].storeId,'2')
    }else{
      assert.equal(f.reads.length,3,scenario)
      assert.equal(f.reads[2].cursor,'')
      assert.equal(f.view.rows.value.length,0)
    }
  }
})

test('页面和真实 CRM 服务组合时，响应丢失后原样重试使用同一请求号，保留原始触发时间',async()=>{
  const f=fixture()
  const pending={...row,kind:'REVISIT'}
  let accepted=false
  f.respond((url,body)=>{
    if(!body) return page('REVISIT',accepted?[]:[pending])
    assert.equal(url,'/crm/stores/reminders/'+row.id+'/contact-records')
    if(!accepted){accepted=true;throw new Error('已写入但未收到响应')}
    return {data:receipt}
  })
  const {actions:a,view:v,toasts}=pageFixture('REVISIT',{},f.api)
  await settle()
  assert.equal(v.rows.value.length,1)
  a.openRecord(v.rows.value[0])
  a.selectChannel('PHONE')
  v.recordNote.value='补货日期已确认'
  await nextTick()
  a.requestConfirmRecord();await a.submitRecord()
  assert.ok(v.recordError.value)
  assert.equal(v.recordNote.value,'补货日期已确认')
  assert.equal(toasts.length,0)
  a.requestConfirmRecord();await a.submitRecord();await settle()
  const posts=f.requests.filter(r=>r.method==='POST')
  assert.equal(posts.length,2)
  assert.equal(posts[0].body.baseAt,row.baseAt)
  assert.ok(posts[1].body.requestId)
  assert.equal(posts[1].body.requestId,posts[0].body.requestId)
  assert.equal(v.rows.value.length,0)
  assert.equal(v.recordTarget.value,null)
  assert.equal(toasts.length,1)
})
