// Run the actual uni-app x page script and its bound scroll action. Only transport and native UI are controlled here.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript')
const { reactive, ref, computed, watch, nextTick } = require('vue')
const tick = () => new Promise(setImmediate)
const day = '2026-12-31'
const cap = { enabled:true, canSubmit:true, canReview:false, fresh:true }
const page = fs.readFileSync(path.join(__dirname,'../app/pages/wecom/wecom.uvue'),'utf8')
const source = page.split('<script setup lang="uts">')[1].split('</script>')[0]
const compile = src => ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText
const lower = page.match(/@scrolltolower="(\w+)(?:\(\))?"/)?.[1]
const view = ['displayRows','rows','loadingMore','loadMoreError','total','cursor','error','filter','activePanel','linkPerson','detailRow',
  'contactKeyword','appliedKeyword','capability','searchPlaceholder','searchContacts','clearSearch','selectFilter',
  'openDetail','closeDetail','triggerRowLink','closeLinkPanel','openMineRequests','openMineFromRow','openMineForPerson','openReviewRequests','refresh','load','retryMore','isAvatarFailed','onAvatarError']
const js = compile(source + '\nexports.view = { '+view.join(',')+(lower?',lower:'+lower:'')+' }')
const workbenchCode = compile(fs.readFileSync(path.join(__dirname,'../app/services/workbench.uts'),'utf8'))
const wecomService={exports:{},require:()=>({})}
vm.runInNewContext(compile(fs.readFileSync(path.join(__dirname,'../app/services/wecom.uts'),'utf8')),wecomService)
function customer(id, fields={}) {
  return {id:String(id),contactId:'',name:'名称'+id,remark:'备注'+id,avatar:'https://wx.qlogo.cn/test/'+id,
    linked:false, reviewPending:false, storeBrief:'',storeNames:'待关联门店',linkedStores:[],addedOn:'2026-11-30',
    employee:'测试销售',department:'测试部门',addedTime:'2026-11-30 11:02',channel:'扫描二维码',relationStatus:'有效',tags:'',...fields}
}
function result(items,cursor='',total=items.length){return {items,cursor,total}}
function fixture(options={}) {
  const actor=reactive({id:'seller',online:true,permitted:true})
  const requests=[],hooks={},titles=[],messages=[]
  const wb={exports:{},require:()=>({})}
  vm.runInNewContext(workbenchCode,wb)
  const modules={
    'workbench':wb.exports,
    'field-track-queue':{trackSync:actor},
    'crm':{crmOwner:()=>actor.id,crmMessage:e=>e.message,crmToday:()=>day},
    'session':{hasPermission:k=>actor.permitted && k!=='crm:store:wecom-notes',requireSession:()=>!!actor.id},
    'wecom-store-link':{linkCapability:async()=>({...cap,...options.capability})},
    'wecom':{
      wecomAvatar:wecomService.exports.wecomAvatar,
      wecomContacts:(filter,from,to,keyword,cursor)=>new Promise((resolve,reject)=>requests.push({filter,from,to,keyword,cursor,resolve,reject})),
      wecomSummary:async()=>({active:'160',linked:'1',pending:'159',added:'19',status:'已同步本人企微关系',syncedAt:day+'T10:00:00Z'}),
    },
  }
  let clock=Date.now()
  const ctx={Date:class extends Date{static now(){return clock}},exports:{},require:p=>modules[path.basename(p,'.uts')],ref,computed,watch,nextTick,setTimeout,clearTimeout,
    uni:{showToast:o=>messages.push(o.title),setNavigationBarTitle:o=>titles.push(o.title)}}
  for(const name of ['onLoad','onShow','onHide','onUnload','onBackPress','onReady','onMounted','onBeforeUnmount'])
    ctx[name]=handler=>{hooks[name]=handler}
  vm.runInNewContext(js,ctx)
  hooks.onLoad({from:'2026-11-01',to:'2026-11-30',...options.route})
  hooks.onShow()
  return {actor,requests,hooks,titles,messages,v:ctx.exports.view,advance:()=>{clock+=350}}
}
const ids = v => Array.from(v.rows.value,x=>x.id)
async function first(f,items=[customer(1)],cursor='a',total=3) {
  f.requests[0].resolve(result(items,cursor,total))
  await tick()
}
test('按备注、昵称认人，首行无技术编号，头像与详情字段来自同一行',async()=>{
  const f=fixture(),v=f.v
  await first(f,[customer(1), customer(2,{remark:'  '}),customer(3,{name:'备注3'})],'')
  const [a,b,c]=v.displayRows.value
  assert.deepEqual([a.primaryTitle,a.secondaryName,a.avatarUrl],['备注1','名称1','https://wx.qlogo.cn/test/1'])
  assert.deepEqual([b.primaryTitle,b.secondaryName,c.primaryTitle,c.secondaryName],['名称2','','备注3',''])
  assert.equal(v.searchPlaceholder.value,'搜索企微昵称')
  v.openDetail(a.raw)
  assert.equal(v.detailRow.value.raw.id,'1')
  assert.equal(v.detailRow.value.fullAddedTime,'2026-11-30 11:02')
  assert.equal(v.detailRow.value.channel,'扫描二维码')
  v.closeDetail()
  assert.equal(v.detailRow.value,null)
  assert.equal(f.requests.length,1)
})
test('点击关联直接选店，返回后不丢筛选和已加载内容，离线与过期不提交',async()=>{
  const f=fixture({route:{filter:'PENDING'}}),v=f.v
  await first(f)
  v.triggerRowLink(v.rows.value[0])
  assert.deepEqual([v.filter.value,v.activePanel.value,v.linkPerson.value.id],['PENDING','link','1'])
  assert.equal(v.detailRow.value,null)
  v.closeLinkPanel()
  assert.equal(v.activePanel.value,'')
  assert.equal(f.requests.length,1)
  f.actor.online=false
  v.triggerRowLink(v.rows.value[0])
  assert.equal(v.activePanel.value,'')
  f.actor.online=true
  v.capability.value={...cap,fresh:false}
  v.triggerRowLink(v.rows.value[0])
  assert.equal(v.activePanel.value,'')
  v.openReviewRequests()
  assert.equal(v.activePanel.value,'')
})
test('续页期间切换筛选、搜索或刷新，失效响应不能污染当前列表',async()=>{
  for(const action of ['filter','search','refresh']){
    const f=fixture(),v=f.v
    await first(f)
    const stale=v.load(true,false,false)
    if(action==='filter')v.selectFilter('ADDED')
    if(action==='search'){v.contactKeyword.value='  示例  ';v.searchContacts()}
    if(action==='refresh')v.refresh()
    const fresh=f.requests[2]
    assert.deepEqual([fresh.filter,fresh.keyword,fresh.cursor],[action==='filter'?'ADDED':'ALL',action==='search'?'示例':'',''])
    assert.deepEqual([fresh.from,fresh.to],['2026-11-01','2026-11-30'])
    fresh.resolve(result([customer(3)]))
    await tick()
    f.requests[1].resolve(result([customer(2)],'wrong',3))
    await stale
    assert.deepEqual(ids(v),['3'])
    assert.equal(v.cursor.value,'')
    assert.equal(v.loadingMore.value,false)
  }
})
test('离开账号时清空联系人、详情与未完成搜索，旧响应不能跨账号',async()=>{
  const f=fixture(),v=f.v
  await first(f)
  v.openDetail(v.rows.value[0])
  v.contactKeyword.value='私有查询'
  const stale=v.load(true,false,false)
  f.actor.id=''
  await tick()
  f.requests[1].resolve(result([customer(2)]))
  await stale
  assert.equal(v.detailRow.value,null)
  assert.equal(v.contactKeyword.value,'')
  assert.deepEqual(ids(v),[])
  assert.equal(v.capability.value,null)
})
test('非法时间回到本月至今天，计划以外的历史查询不能早于项目上线或指向未来',async()=>{
  for(const [from,to] of [['2025-12-01',day],[day,'2027-01-01'],['2026-02-29','2026-03-01']]){
    const f=fixture({route:{from,to}})
    assert.deepEqual([f.requests[0].from,f.requests[0].to],['2026-12-01',day])
    await first(f)
  }
})

test('首屏和多次触底只发一次请求，八页共 160 位，末页不会再取，页面无加载按钮',async()=>{
  assert.ok(lower)
  assert.doesNotMatch(page,/>[\s]*加载更多[\s]*<|['"]加载更多['"]/)
  const f=fixture(),v=f.v
  v.lower()
  assert.equal(f.requests.length,1)
  for(let i=0;i<8;i++){
    assert.equal(f.requests[i].cursor,i?'p'+i:'')
    f.requests[i].resolve(result(Array.from({length:20},(_,n)=>customer(i*20+n+1)),i===7?'':'p'+(i+1),160))
    await tick()
    assert.equal(v.rows.value.length,20*(i+1))
    f.advance()
    for(let j=0;j<12;j++)v.lower()
    assert.equal(f.requests.length,Math.min(8,i+2))
  }
  assert.equal(new Set(ids(v)).size,160)
  assert.equal(v.cursor.value,'')
  assert.equal(v.total.value,160)
})
test('请求失败不清空已有联系人，不自动发起无限重试，手动重试原游标并去重',async()=>{
  const f=fixture(),v=f.v
  await first(f)
  v.lower()
  f.requests[1].reject(new Error('暂时离线'))
  await tick()
  assert.match(v.loadMoreError.value,/暂时离线/)
  assert.deepEqual(ids(v),['1'])
  for(let i=0;i<4;i++){f.advance();v.lower()}
  assert.equal(f.requests.length,2)
  v.retryMore()
  v.retryMore()
  assert.equal(f.requests.length,3)
  assert.equal(f.requests[2].cursor,'a')
  f.requests[2].resolve(result([customer(1),customer(2),customer(3)]))
  await tick()
  assert.equal(v.loadMoreError.value,'')
  assert.deepEqual(ids(v),['1','2','3'])
})
test('详情不触发底层翻页，原生返回先退详情，保留筛选及列表数据',async()=>{
  const f=fixture({route:{filter:'ADDED'}}),v=f.v
  await first(f)
  v.openDetail(v.rows.value[0])
  await tick()
  v.lower()
  assert.equal(f.requests.length,1)
  assert.equal(f.titles.at(-1),'联系人详情')
  assert.equal(f.hooks.onBackPress(),true)
  await tick()
  assert.equal(v.detailRow.value,null)
  assert.equal(f.titles.at(-1),'我的企微客户')
  assert.equal(v.filter.value,'ADDED')
  assert.deepEqual(ids(v),['1'])
  assert.equal(f.hooks.onBackPress(),false)
})
test('头像失败只影响该人，刷新重试真实图，缺图不使用首字或随机颜色',async()=>{
  assert.doesNotMatch(page,/avatarChar|avatarTone|firstAvatarChar|avatarTextClass/)
  const f=fixture(),v=f.v
  await first(f,[customer(1),customer(2),customer(3,{avatar:''})],'')
  v.onAvatarError('2')
  assert.equal(v.isAvatarFailed('2'),true)
  assert.equal(v.isAvatarFailed('1'),false)
  assert.equal(v.displayRows.value[2].avatarUrl,'')
  v.refresh()
  f.requests[1].resolve(result([customer(2)]))
  await tick()
  assert.equal(v.isAvatarFailed('2'),false)
})

const panel=fs.readFileSync(path.join(__dirname,'../app/components/wecom-store-link/wecom-store-link.uvue'),'utf8')
const panelLower = panel.match(/@scrolltolower="(\w+)(?:\(\))?"/)?.[1]
const fields = ['storeKeyword','stores','storeCursor','storeMoreError','retryMoreStores','reqMoreError','retryMoreRequests',
  'reqItems','reqCursor','submitStoreSearch','pickStore','openAreaSheet','selectAreaOption','currentNavTitle','areaSheetOpen',
  'formName','formRole','formReason','submitError','submitLink','step','preview','cancelRequest','reviewTarget','decisionError',
  'openReviewDetail','submitDecision','decisionReason','reviewPreview','reqLoadingMore','isPanelBusy']
const panelJs = compile(panel.split('<script setup lang="uts">')[1].split('</script>')[0]+'\nexports.view={'+fields.join(',')+',lower:'+panelLower+'}')
const storeRow = (id,county='碑林区') => ({id:String(id),name:'同名门店',address:'陕西省西安市'+county+'一、二层'})
const requestRow = id => ({id:String(id),name:'示例',nickname:'昵称',storeId:'35',storeName:'同名门店',address:'碑林区',mode:'REVIEW',state:'PENDING'})
async function panelFixture(mode='link',personId=mode==='link'?'1':'') {
  const props=reactive({mode,personId,personName:'昵称',personRemark:'备注',fresh:true,canSubmit:mode!=='review',canReview:mode==='review',backToken:0})
  const actor=reactive({id:'seller',online:true})
  const calls={},events=[],modals=[],hooks={}
  const api={}
  for(const k of ['linkStores','linkRequests','linkPreview','linkReview','linkSubmit','linkDecision','linkCancel']){
    calls[k]=[]
    api[k]=(...args)=>new Promise((resolve,reject)=>calls[k].push({args,resolve,reject}))
  }
  const areas=[{code:'61',level:'PROVINCE',parentCode:''},{code:'6101',level:'PREFECTURE',parentCode:'61'},
    {code:'610103',level:'COUNTY',parentCode:'6101'}]
  api.linkAreas=async()=>areas
  const modules={'wecom-store-link':api,'field-track-queue':{trackSync:actor},
    'crm':{crmOwner:()=>actor.id,crmMessage:e=>e.message,crmAreaChildren:(list,level,parent)=>list.filter(a=>a.level===level&&a.parentCode===parent)}}
  let clock=Date.now()
  const ctx={exports:{},require:p=>modules[path.basename(p,'.uts')],ref,computed,watch,nextTick,Date:class extends Date{static now(){return clock}},
    defineProps:()=>props,defineEmits:()=>(...args)=>events.push(args),onMounted:h=>{hooks.mount=h},onUnmounted:h=>{hooks.unmount=h},
    uni:{showModal:o=>modals.push(o),showToast:()=>{}}}
  vm.runInNewContext(panelJs,ctx)
  hooks.mount()
  await tick()
  const v=ctx.exports.view
  const back=async()=>{props.backToken++;await tick()}
  const lower=()=>{clock+=350;v.lower();v.lower()}
  return {calls,v,props,actor,events,areas,modals,hooks,back,lower}
}
test('门店自动翻页去重，省市区逐层选择，过期门店响应不能串入新区域',async()=>{
  const {v,calls,areas,back,events,lower}=await panelFixture()
  const q=calls.linkStores
  q[0].resolve(result([storeRow(1)],'c1',2))
  await tick()
  lower()
  assert.equal(q.length,2)
  q[1].resolve(result([storeRow(1),storeRow(2,'新城区')]))
  await tick()
  assert.deepEqual(Array.from(v.stores.value,r=>r.id),['1','2'])
  v.openAreaSheet(0)
  assert.equal(v.currentNavTitle.value,'选择省份')
  await back()
  assert.equal(v.currentNavTitle.value,'选择门店')
  v.openAreaSheet(0)
  for(const a of areas)v.selectAreaOption(a)
  assert.deepEqual(q.at(-1).args,['','61','6101','610103',''])
  q[4].resolve(result([storeRow(7)]))
  q[3].resolve(result([storeRow(5)]));q[2].resolve(result([storeRow(4)]))
  await tick()
  assert.deepEqual(Array.from(v.stores.value,r=>r.id),['7'])
  v.pickStore(v.stores.value[0])
  await back()
  calls.linkPreview[0].resolve({mode:'REVIEW',storeId:'7',version:'old',contacts:[]})
  await tick()
  assert.equal(v.preview.value,null)
  assert.equal(v.currentNavTitle.value,'选择门店')
  assert.equal(v.stores.value[0].address,'陕西省西安市碑林区一、二层')
  await back()
  assert.ok(events.some(e=>e[0]==='close'))
})
test('选店后手填必填项，确认时显示完整地址，重复点击不会多提交，提交中不退出',async()=>{
  const {v,calls,modals,back,events}=await panelFixture()
  const store=storeRow(7)
  calls.linkStores[0].resolve(result([store]))
  await tick()
  v.pickStore(store)
  calls.linkPreview[0].resolve({mode:'REVIEW',version:'v',nickname:'昵称',storeName:store.name,address:store.address,contacts:[]})
  await tick()
  await v.submitLink()
  assert.match(v.submitError.value,/姓名/)
  v.formName.value='测试店主'
  v.formRole.value='店长'
  v.formReason.value='已核实地址'
  await tick()
  assert.equal(v.submitError.value,'')
  const submit=v.submitLink()
  await v.submitLink()
  assert.equal(modals.length,1)
  assert.ok(modals[0].content.includes(store.address))
  modals[0].success({confirm:true})
  await tick()
  await back()
  assert.equal(v.step.value,'form')
  assert.equal(calls.linkSubmit.length,1)
  calls.linkSubmit[0].resolve({state:'PENDING'})
  await submit
  assert.equal(events.filter(e=>e[0]==='saved').length,1)
})
test('我的申请和待我审核自动续页，失败后保持原页，重试后去重并在末页停止',async()=>{
  for(const mode of ['mine','review']){
    const {v,calls,lower}=await panelFixture(mode)
    const q=calls.linkRequests
    assert.deepEqual(q[0].args,[mode==='review','',''])
    q[0].resolve(result([requestRow(1)],'2',2))
    await tick()
    lower()
    assert.equal(q.length,2)
    q[1].reject(new Error('超时'))
    await tick()
    lower()
    assert.equal(q.length,2)
    assert.equal(v.reqItems.value.length,1)
    v.retryMoreRequests()
    assert.equal(q.length,3)
    assert.equal(q[2].args[1],'2')
    q[2].resolve(result([requestRow(1),requestRow(2)]))
    await tick()
    lower()
    assert.equal(q.length,3)
    assert.deepEqual(Array.from(v.reqItems.value,r=>r.id),['1','2'])
  }
})

test('审核中和详情只查所点客户，详情返回保留，顶部入口始终查全部',async()=>{
  const f=fixture({capability:{canReview:true}}),v=f.v
  await first(f,[customer(1),customer(2,{reviewPending:true})])
  const row=v.rows.value[1]
  v.openMineFromRow(row)
  assert.deepEqual([v.activePanel.value,v.linkPerson.value.id],['mine','2'])
  v.closeLinkPanel()
  assert.equal(v.detailRow.value,null)
  v.openDetail(row)
  v.openMineForPerson(row)
  assert.equal(v.linkPerson.value.id,'2')
  v.closeLinkPanel()
  assert.equal(v.detailRow.value.raw.id,'2')
  v.closeDetail()
  v.openMineRequests()
  assert.deepEqual([v.activePanel.value,v.linkPerson.value],['mine',null])
  v.closeLinkPanel()
  v.openReviewRequests()
  assert.deepEqual([v.activePanel.value,v.linkPerson.value],['review',null])
  assert.equal(f.requests.length,1)
})
test('撤回弹窗点取消不影响续页，切换客户舍弃旧请求，确认时换人禁止撤回',async()=>{
  const {v,calls,props,modals,lower}=await panelFixture('mine','11')
  const q=calls.linkRequests
  assert.deepEqual(q[0].args,[false,'','11'])
  q[0].resolve(result([requestRow(1)],'2',3))
  await tick()
  lower()
  assert.deepEqual(q[1].args,[false,'2','11'])
  const cancel=v.cancelRequest(v.reqItems.value[0])
  modals[0].success({confirm:false})
  await cancel
  q[1].resolve(result([requestRow(2)],'1',3))
  await tick()
  assert.equal(v.reqLoadingMore.value,false)
  assert.equal(v.reqItems.value.length,2)
  lower()
  const late=v.cancelRequest(v.reqItems.value[0])
  props.personId='22'
  await tick()
  modals[1].success({confirm:true})
  await late
  assert.equal(calls.linkCancel.length,0)
  assert.deepEqual(q[3].args,[false,'','22'])
  q[3].resolve(result([requestRow(4)]))
  q[2].resolve(result([requestRow(3)]))
  await tick()
  assert.deepEqual(Array.from(v.reqItems.value,r=>r.id),['4'])
})
test('确认关联前后检查销售权限、会话、网络和新鲜度',async()=>{
  for(const change of [f=>{f.props.canSubmit=false}, f=>{f.actor.online=false}, f=>{f.props.fresh=false}, f=>f.hooks.unmount()]){
    const f=await panelFixture(),{v,calls,modals}=f
    const store=storeRow(7)
    calls.linkStores[0].resolve(result([store]))
    await tick()
    v.pickStore(store)
    calls.linkPreview[0].resolve({mode:'REVIEW',version:'v',nickname:'昵称',storeName:store.name,address:store.address,contacts:[]})
    await tick()
    v.formName.value='测试店主'
    v.formRole.value='经理'
    v.formReason.value='地址已核实'
    await tick()
    const submit=v.submitLink()
    change(f)
    await tick()
    modals[0].success({confirm:true})
    await submit
    assert.equal(calls.linkSubmit.length,0)
  }
})
test('审核防重复，确认时过期必须阻止通过，允许说明理由后驳回',async()=>{
  const {v,calls,props,modals}=await panelFixture('review')
  const row=requestRow(6)
  calls.linkRequests[0].resolve(result([row]))
  await tick()
  v.openReviewDetail(row)
  calls.linkReview[0].resolve({mode:'REVIEW',version:'a',nickname:row.nickname,storeName:row.storeName,address:row.address,contacts:[]})
  await tick()
  v.decisionReason.value='已核实'
  await tick()
  const ok=v.submitDecision(true)
  await v.submitDecision(true)
  assert.equal(modals.length,1)
  props.fresh=false
  modals[0].success({confirm:true})
  await ok
  assert.equal(calls.linkDecision.length,0)
  await v.submitDecision(true)
  assert.match(v.decisionError.value,/过期/)
  v.decisionReason.value='地址存疑'
  await tick()
  const reject=v.submitDecision(false)
  modals[1].success({confirm:true})
  await tick()
  await v.submitDecision(false)
  assert.equal(calls.linkDecision.length,1)
  assert.deepEqual(calls.linkDecision[0].args.slice(2),[false,'地址存疑',null])
  calls.linkDecision[0].resolve({state:'REJECTED'})
  await reject
  assert.equal(calls.linkRequests.length,2)
})
