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
    './sales-profile.uts':{}, './location.uts':{}, './visits.uts':{},
  }
  for(const file of ['crm','workbench','wecom','review-cases','wecom-store-link']) {
    const ctx={UTSJSONObject:{keys:Object.keys},exports:{},require:p=>modules[p],Error,Date,JSON:{parse:s=>object(JSON.parse(s)),stringify:JSON.stringify}}
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/services/'+file+'.uts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
    modules['./'+file+'.uts']=ctx.exports
  }
  return {links:modules['./wecom-store-link.uts'],review:modules['./review-cases.uts'],crm:modules['./crm.uts'],api:modules['./wecom.uts'],session,requests,respond:f=>{handler=f}}
}
const stats={dataStatus:'READY',activeContacts:0,linkedContacts:0,pendingContacts:0,newContacts:0,syncedAt:'2026-11-17T08:00:00Z'}
test('WeCom distinguishes an unsynced unknown from a confirmed zero and rejects missing counts',async()=>{
  const f=fixture(); f.respond(()=>({data:{...stats,dataStatus:'NOT_CONNECTED',activeContacts:null}}))
  const absent=await f.api.wecomSummary()
  assert.equal(absent.active,'—')
  assert.equal(absent.status,'暂无本人企微同步记录')
  assert.equal(absent.linked,'—');assert.equal(absent.pending,'—');assert.equal(absent.newly,'—');assert.equal(absent.syncedAt,'')
  for(const hasTenantSnapshot of [true,false]){
    f.respond(()=>({data:{...stats,dataStatus:'NOT_CONNECTED',hasTenantSnapshot}}))
    assert.equal((await f.api.wecomSummary()).status,hasTenantSnapshot?'企业已同步，暂无本人企微同步记录':'暂无企微同步记录')
  }
  f.respond(()=>({data:stats}));assert.equal((await f.api.wecomSummary()).active,'0')
  f.respond(()=>({data:{...stats,activeContacts:-1}}));await assert.rejects(f.api.wecomSummary(),/数量/)
  const missing={...stats};delete missing.activeContacts;f.respond(()=>({data:missing}));await assert.rejects(f.api.wecomSummary(),/字段缺失/)
})
test('a personal summary keeps historical acquisitions separate and rejects inconsistent totals or missing times',async()=>{
  const f=fixture()
  for(const delta of [{activeContacts:3,linkedContacts:2},{pendingContacts:null},{syncedAt:''},{syncedAt:'x'},{hasTenantSnapshot:false}]){
    f.respond(()=>({data:{...stats,...delta}}));await assert.rejects(f.api.wecomSummary(),/不一致/)
  }
  f.respond(()=>({data:{...stats,activeContacts:3,linkedContacts:2,pendingContacts:1,newContacts:5}}))
  assert.equal((await f.api.wecomSummary()).newly,'5')
})
test('incomplete, duplicated and inconsistent people pages cannot become pending links',async()=>{
  const f=fixture(),row={id:'3',linked:false,stores:[]}
  for(const payload of [{items:[{id:'3',stores:[]}]},{items:[row,row]},{items:[{...row,linked:true}]},{items:[{...row,stores:[{name:'乙'}]}]},{items:[row],nextCursor:'9'},{items:[],nextCursor:'8'}]){
    f.respond(()=>({data:{total:4,...payload}}));await assert.rejects(f.api.wecomPeople(true,'9'),/企微/)
  }
  f.respond(()=>({data:{total:1,items:[{...row,linked:true}]}}))
  assert.equal((await f.api.wecomPeople(false,'1&pending=true')).items[0].storeNames,'已关联（当前无查看权限）')
  assert.match(f.requests.at(-1).url,/cursor=1%26pending%3Dtrue/)
})
test('personal relationships show every real store name and preserve server total during pagination',async()=>{
  const f=fixture();f.respond(()=>({data:{total:32,nextCursor:'9',items:[{id:'10',contactId:'20',name:'王老板',linked:true,stores:[{id:'1',name:'一号店'},{id:'2',name:'二号店'}],relations:[{employeeName:'张三',addedAt:'2026-11-17T08:00:00Z'}]}]}}))
  const page=await f.api.wecomPeople(false,'11');assert.equal(page.total,32);assert.equal(page.items.length,1);assert.equal(page.items[0].storeNames,'一号店、二号店');assert.match(f.requests[0].url,/cursor=11/)
})
test('confirmed without phone retains request key across a lost receipt, no offline retry',async()=>{
  const f=fixture();let calls=0
  const candidate={identity:'10',selection:'uuid',nickname:'王老板',source:'SCANS',version:'a'.repeat(64),linked:false}
  f.respond(()=>({data:{items:[candidate],serverTime:1,until:20001}}))
  const row=(await f.api.personCandidates('1','VISITS','','')).items[0]
  f.respond(()=>{if(++calls===1)throw Error('network');return {data:{contactId:'20',status:'CONFIRMED'}}})
  const save=()=>f.api.confirmPerson('1',row,null,'王老板','老板','现场确认','same-request')
  await assert.rejects(save(),/network/)
  await save()
  assert.equal(f.requests[1].body.requestId,f.requests[2].body.requestId)
  assert.equal(f.requests[1].body.contactId,null)
  assert.equal(f.requests[1].body.selection,'uuid')
  assert.equal('phone' in f.requests[1].body,false)
  row.until=0
  await assert.rejects(save(),/失效/)
  assert.equal(f.requests.length,3)
})
test('direct friend reuses both contact revisions and refuses another identity',async()=>{
  const f=fixture()
  const candidate={identity:'10',nickname:'店长',source:'FRIENDS',version:'b'.repeat(64),linked:false}
  f.respond(()=>({data:{items:[candidate],serverTime:1,until:20001}}))
  await assert.rejects(f.api.personCandidates('1','FRIENDS','','11'),/候选/)
  const row=(await f.api.personCandidates('1','FRIENDS','','10')).items[0]
  f.respond(()=>({data:{contactId:'20',status:'CONFIRMED'}}))
  await f.api.confirmPerson('1',row,{id:'20',personRevision:2,revision:4},'','经理','当面核实','unique')
  const body=f.requests.at(-1).body
  assert.equal(body.personRevision,2);assert.equal(body.relationRevision,4);assert.equal(body.selection,null)
})
test('manual WeChat hints do not create an official WeCom badge; phone and WeCom can coexist',()=>{
  const f=fixture();const raw={id:'1',name:'王老板',status:'ACTIVE',methods:[{id:'2',type:'WECHAT_HINT',value:'昵称',status:'PENDING'}],wecomRelations:[]}
  assert.equal(f.crm.crmContact(object(raw)).wecom,false);assert.equal(f.crm.crmContact(object(raw)).hasPhone,false)
  raw.methods.push({id:'3',type:'PHONE',value:'13800000000',status:'PENDING'});raw.wecomRelations.push({employeeId:'2',employeeName:'张三',status:'ACTIVE',addedAt:'2026-11-17'})
  const person=f.crm.crmContact(object(raw));assert.equal(person.wecom,true);assert.equal(person.hasPhone,true)
  assert.doesNotMatch(JSON.stringify(person),/张三|employeeId/)
})
test('account changes discard a delayed WeCom response instead of displaying another user data',async()=>{
  const f=fixture();let resolve;f.respond(()=>new Promise(r=>{resolve=r}));const request=f.api.wecomSummary();await Promise.resolve();f.session.userId='other';resolve({data:stats});await assert.rejects(request,/账号已变更/)
})

test('old snapshots keep the entire text and new roles stay scoped to the displayed store',async()=>{
  const f=fixture()
  const roles=[{code:'D_OWNER',name:'老板'},{code:'D_MANAGER',name:'店长'}]
  const legacy=f.crm.crmContact(object({role:'老板、采购'}))
  assert.equal(legacy.roleText,'老板、采购')
  assert.equal(legacy.roles.length,1)
  assert.equal(f.crm.crmContact(object({role:'老板',roles})).roleText,'老板 · 店长')
  f.respond(()=>({data:{total:1,items:[{id:'1',linked:true,stores:[{name:'甲',role:'老板',roles},{name:'乙',role:'前台'}]}]}}))
  assert.equal((await f.api.wecomPeople(false)).items[0].storeNames,'甲（老板 · 店长）、乙（前台）')
  let attempts=0
  f.respond(()=>{if(attempts++===0)throw Error('offline');return {data:{}}})
  const send=items=>f.crm.crmMutation('/crm/stores/1/contacts','POST',{role:items[0].name,roles:items})
  await assert.rejects(send(roles),/offline/)
  await send(roles)
  assert.equal(f.requests[1].body.requestId,f.requests[2].body.requestId)
  assert.deepEqual(JSON.parse(JSON.stringify(f.requests[2].body.roles)),roles)
})
test('read only status is leased, split into 50, and excludes any supplied profile', async()=>{
  const f=fixture()
  f.respond((url,body)=>({data:{serverTime:1000,expiresAt:30000,items:body.contacts.map(key=>({key,status:'COLLEAGUE',profile:{externalUserId:'private'}}))}}))
  const result=await f.api.wecomStates('123',Array.from({length:51},(_,i)=>String(i+1)))
  assert.equal(f.requests.length,2)
  assert.equal(f.requests[0].body.statusOnly,true)
  assert.equal(result.rows[50].text,'同事已添加')
  assert.doesNotMatch(JSON.stringify(result),/private|externalUserId/)
  assert.equal(f.api.wecomStateText('UNKNOWN'),'状态待更新')
  f.respond(()=>({data:{serverTime:1000,expiresAt:999,items:[]}}))
  await assert.rejects(f.api.wecomStates('', ['12']),/到期/)
})

test('visit scene authorization is short and measured from request start',()=>{
  const {api}=fixture()
  const now=Date.now()
  assert.equal(api.sceneLease(object({until:26000,serverTime:1000}),now),now+25000)
  assert.throws(()=>api.sceneLease(object({until:26001,serverTime:1000}),now))
  assert.throws(()=>api.sceneLease(object({until:2000,serverTime:1000}),now-2000))
  assert.match(api.sceneRequestId(),/^[0-9a-f-]{36}$/)
  assert.match(api.sceneHint('UNKNOWN'),/勿重复/)
})
test('visit scene pending identity cannot be chosen and personal data is not projected',()=>{
  const {api}=fixture()
  const rows=api.sceneRows(object({rows:[{candidate:'evt',externalUserId:'private',phone:'private',time:123},
    {identity:'1',nickname:'甲',avatar:'private',version:'v'}]}))
  assert.equal(rows[0].identity,'')
  assert.equal(rows[0].version,'')
  assert.equal(rows[1].nickname,'甲')
  assert.doesNotMatch(JSON.stringify(rows),/private/)
})

test('native person confirmation keeps existing roles read only and reopens role entry for a new person',()=>{
  const view=fs.readFileSync(path.join(__dirname,'../app/components/person-link/person-link.uvue'),'utf8')
  const code=view.split('<script setup lang="uts">')[1].split('</script>')[0]
  const ctx={exports:{},require:()=>({}),defineProps:()=>({}),defineEmits:()=>()=>{},
    ref:value=>({value}),computed:get=>({get value(){return get()}}),watch:()=>{},onUnmounted:()=>{}}
  vm.runInNewContext(ts.transpileModule(code+'\nexport { pick, existing, create, contacts, role, keepRole, confirmed }',
    {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
  const ui=ctx.exports
  const p={id:'22',role:'经理'}
  ui.contacts.value=[p]
  ui.pick({currentContact:'22',linked:true})
  assert.equal(ui.keepRole.value,true)
  ui.pick({currentContact:'',linked:false})
  ui.confirmed.value=true
  ui.existing(p)
  assert.equal(ui.keepRole.value,true)
  assert.equal(ui.role.value,'经理')
  assert.equal(ui.confirmed.value,false)
  assert.match(view,/v-if="keepRole"[^>]*>保留本店现有角色[^<]*<\/text>\s*<input v-else v-model="role"/)
  ui.create()
  assert.equal(ui.keepRole.value,false)
  assert.equal(ui.role.value,'')
})

const reviewRow={id:'12345678-1234-1234-1234-123456789012',version:'a'.repeat(64),storeId:'8',state:'OPEN',reason:'VISIT',linked:false,fromMs:1000,orders:0}
test('核实卡只读本人本店，错店、过期及缺版本不展示',async()=>{
  const f=fixture()
  for (const [store,until,version] of [['9',20001,reviewRow.version],['8',1,reviewRow.version],['8',20001,'']]) {
    f.respond(()=>({data:{items:[{...reviewRow,version}],serverTime:1,until,total:1}}))
    await assert.rejects(f.review.reviewCases(store,1),/刷新/)
  }
  assert.match(f.requests[0].url,/view=MINE.*storeId=9/)
})
test('核实卡复用双版本，拒绝串卡回执，排除不传联系人，过期不发送',async()=>{
  const f=fixture()
  f.respond(()=>({data:{items:[reviewRow],serverTime:1,until:20001,total:1}}))
  const row=(await f.review.reviewCases('8',1)).rows[0]
  const save=action=>f.review.decideReview(row,action,'核实依据',[],{id:'20',role:'店长',personRevision:1,revision:2},'','','request')
  f.respond(()=>({data:[{id:'other',state:'CONFIRMED'}]}))
  await assert.rejects(save('CONFIRM'),/回执/)
  assert.equal(f.requests[1].body.items[0].personRevision,1)
  assert.equal(f.requests[1].body.items[0].relationRevision,2)
  f.respond(()=>({data:[{id:row.id,state:'EXCLUDED'}]}))
  await save('NOT_PERSON')
  assert.equal('contactId' in f.requests[2].body.items[0],false)
  row.until=0
  await assert.rejects(save('CONFIRM'),/到期/)
  assert.equal(f.requests.length,3)
})
test('official add date is independent of acquisition, and old servers cannot masquerade as zero',async()=>{
  const f=fixture(), from='2026-01-01',to='2026-01-31'
  const result={...stats,activeContacts:5,linkedContacts:1,pendingContacts:4,addedContacts:3,newContacts:0,from,to}
  f.respond(()=>({data:result}))
  const summary=await f.api.wecomSummary(from,to)
  assert.equal(summary.added,'3');assert.equal(summary.newly,'0')
  assert.equal(f.requests.at(-1).url,'/crm/wecom/summary?from='+from+'&to='+to)
  for(const change of [{from:to},{addedContacts:-1},{addedContacts:6}]) {
    f.respond(()=>({data:{...result,...change}}));await assert.rejects(f.api.wecomSummary(from,to))
  }
  f.respond(()=>({data:stats}));assert.equal((await f.api.wecomSummary(from,to)).added,'—')
  const n=f.requests.length
  for(const d of ['2025-12-31','2026-02-30','2099-01-01','']) await assert.rejects(f.api.wecomSummary(d,to))
  assert.equal(n,f.requests.length)
})
test('personal contact search is body-only and mismatched date or link filters fail closed',async()=>{
  const f=fixture(),from='2026-01-01',to='2026-01-31'
  const row={id:'1',name:'测试客户',linked:false,stores:[],addedOn:from}
  f.respond(()=>({data:{total:1,items:[row]}}))
  const query=(k)=>f.api.wecomContacts(k,from,to,' 测试 % & ', '8')
  assert.equal((await query('ADDED')).items[0].addedOn,from)
  const r=f.requests.at(-1)
  assert.equal(r.url,'/crm/wecom/contacts/query');assert.equal(r.method,'POST')
  assert.equal(r.body.keyword,'测试 % &');assert.equal(r.body.cursor,'8')
  await assert.rejects(query('LINKED'));await assert.rejects(query('UNKNOWN'))
  f.respond(()=>({data:{total:1,items:[{...row,addedOn:'2026-02-01'}]}}));await assert.rejects(query('ADDED'))
  assert.equal((await query('PENDING')).total,1)
})

const linkShop={id:'2138577973361209345',name:'示例门店',address:'陕西省西安市新城区一路12号',provinceName:'陕西省',cityName:'西安市',countyName:'新城区',poolType:'PRIVATE',recordStatus:'ACTIVE'}
const secondShop={...linkShop,id:'2138577973361209346',address:'二路88号',countyName:'碑林区',poolType:'PUBLIC'}
const linkOpt={id:'99',name:'甲',role:'店长',personRevision:11,relationRevision:7}
const linkInfo={identityId:'31',nickname:'企微昵称',storeId:linkShop.id,storeName:linkShop.name,address:'陕西省 · 西安市 · 新城区 · 一路12号',mode:'DIRECT',knownPerson:false,version:'c'.repeat(64),contacts:[linkOpt]}
const pendingItem={id:'201',identityId:'31',nickname:linkInfo.nickname,storeId:secondShop.id,storeName:secondShop.name,address:'陕西省 · 西安市 · 碑林区 · 二路88号',state:'PENDING',mode:'REVIEW',name:'甲',role:'店长',reason:'当面核实',submittedAt:'2026-12-31T08:00:00Z'}
const reviewerInfo={...linkInfo,storeId:pendingItem.storeId,address:pendingItem.address,mode:'REVIEW'}
test('企微本人授权字段以同步昵称、备注、添加时间和渠道为准，已关联也保留官方身份与完整门店地址',async()=>{
  const f=fixture()
  const profile={employeeName:'跟进甲',department:'甲部',addedAt:'2026-01-01T16:02:00Z',addWay:2,remark:'官方备注',tags:['标签甲','乙'],state:'ACTIVE'}
  const row={id:'31',name:'昵称',contactId:'99',linked:true,stores:[{id:linkShop.id,name:linkShop.name,address:linkInfo.address,role:''}],addedOn:'2026-01-02',official:profile}
  f.respond(()=>({data:{items:[row],total:1}}))
  const run=()=>f.api.wecomContacts('LINKED','2026-01-01','2026-01-02','官方备注')
  const [shown]=(await run()).items
  assert.deepEqual([shown.name,shown.remark,shown.employee,shown.department,shown.channel,shown.addedTime,shown.tags,shown.relationStatus],
    ['昵称','官方备注','跟进甲','甲部','搜索手机号','2026-01-02 00:02','标签甲 · 乙','有效'])
  assert.equal(shown.storeNames,'示例门店\n'+linkInfo.address)
  assert.equal(shown.storeBrief,'示例门店')
  assert.equal(shown.avatar,'')
  profile.avatarUrl='https://wx.qlogo.cn/avatar/a?size=64'
  assert.equal((await run()).items[0].avatar,profile.avatarUrl)
  for(const bad of ['javascript:foo','https://user@wx.qlogo.cn/0','http://wx.qlogo.cn/a','https://wx.qlogo.cn.other/a','https://wx.qlogo.cn:443/a','https://other.io/a','https://wx.qpic.cn/a#b']){
    assert.equal(f.api.wecomAvatar(bad),'')
  }
  row.stores.push({id:'123',name:'第二家',address:pendingItem.address})
  assert.equal((await run()).items[0].storeBrief,'示例门店 等2家')
  row.stores[1].name='二、三分店'
  row.stores[1].address='示例街 1 号 2、3 层'
  const selected=(await run()).items[0]
  assert.deepEqual(Array.from(selected.linkedStores,s=>[s.title,s.address]),[['示例门店',linkInfo.address],['二、三分店','示例街 1 号 2、3 层']])
  assert.equal(selected.reviewPending,false)
  assert.ok(!f.requests[0].url.includes('备注'))
  row.official={...profile,state:'LOST'}
  await assert.rejects(run)
  row.official={...profile,addedAt:'2026-01-03T00:02:00Z'}
  await assert.rejects(run)
  assert.deepEqual([1,2,3,4].map(f.api.wecomChannel),['扫描二维码','搜索手机号','分享名片','群聊'])
  assert.equal(f.api.wecomChannel(null),'')
})
test('审核中仍属待关联，兼容旧接口并拒绝同一人的矛盾状态',async()=>{
  const f=fixture(), row={id:'37',name:'昵称',linked:false,stores:[],reviewPending:true}
  f.respond(()=>({data:{items:[row],total:1}}))
  const run=()=>f.api.wecomContacts('ALL','2026-01-01','2026-01-02','')
  const [item]=(await run()).items
  assert.equal(item.reviewPending,true)
  assert.equal(item.linked,false)
  assert.equal(item.storeBrief,'')
  assert.equal(item.linkedStores.length,0)
  row.linked=true
  await assert.rejects(run,/审核状态/)
  delete row.reviewPending
  assert.equal((await run()).items[0].reviewPending,false)
})
test('企微关联读取最新授权区域，全部门店检索保留行政区、中文特殊字符和长整数，防止重复翻页',async()=>{
  const f=fixture(),svc=f.links,flags={enabled:true,canSubmit:true,canReview:false,fresh:true}
  f.respond(()=>({data:flags}));assert.equal((await svc.linkCapability()).canSubmit,true)
  for(const data of [{...flags,fresh:null},{...flags,enabled:false},{enabled:true}]){
    f.respond(()=>({data}));await assert.rejects(svc.linkCapability())
  }
  const areas=[{code:'610000',name:'陕西省',level:'PROVINCE'},{code:'610100',name:'西安市',level:'PREFECTURE',parentCode:'610000'},{code:'610102',name:'新城区',level:'COUNTY',parentCode:'610100'}]
  f.respond(()=>({data:{areas}}))
  assert.equal(f.crm.crmAreaChildren(await svc.linkAreas(),'COUNTY','610100')[0].name,'新城区')
  assert.equal(f.requests.at(-1).url,'/crm/stores/context?view=ALL')
  const query=(cursor='')=>svc.linkStores(' 示例 & #','610000','610100','610102',cursor)
  f.respond(()=>({data:{items:[linkShop],total:2,nextCursor:linkShop.id}}))
  const first=await query()
  const u=new URL(f.requests.at(-1).url,'https://dev.test')
  assert.equal(u.searchParams.get('keyword'),'示例 & #')
  assert.equal(u.searchParams.get('view'),'ALL')
  assert.equal(u.searchParams.get('county'),'610102')
  assert.equal(first.cursor,linkShop.id);assert.equal(first.items[0].displayAddress,linkInfo.address)
  await assert.rejects(query(first.cursor))
  const before=f.requests.length
  await assert.rejects(svc.linkStores('','','610100','',''))
  await assert.rejects(svc.linkStores('','610000','610100','1&county=',''))
  await assert.rejects(query('../'))
  assert.equal(f.requests.length,before)
  f.respond(()=>({data:{items:[linkShop,secondShop],total:2}}))
  const both=await svc.linkStores('示例','','','','')
  assert.equal(both.items[0].name,both.items[1].name)
  assert.equal(both.items[1].displayAddress,pendingItem.address)
  f.respond(()=>({data:{items:[linkShop,linkShop],total:2}}))
  await assert.rejects(query())
})
test('预览严格比对人、店和地址，待审及已关联不允许写入，不按昵称选择已有联系人',async()=>{
  const f=fixture(),svc=f.links,store=f.crm.crmStore(object(linkShop))
  const preview=()=>svc.linkPreview('31',store)
  for(const diff of [{identityId:'32'},{storeId:secondShop.id},{storeName:'同名店改名'},{address:pendingItem.address},{knownPerson:true},{mode:'REVIEW'},{version:''},{contacts:[{...linkOpt,relationRevision:0}]}]){
    f.respond(()=>({data:{...linkInfo,...diff}}));await assert.rejects(preview)
  }
  for(const mode of ['LINKED','PENDING']){
    f.respond(()=>({data:{...linkInfo,mode,contacts:[]}}));const p=await preview(),n=f.requests.length
    await assert.rejects(svc.linkSubmit(p,'甲','负责人','核实',null));assert.equal(f.requests.length,n)
  }
  const n=f.requests.length
  await assert.rejects(svc.linkPreview('31',{...store,address:''}));assert.equal(f.requests.length,n)
})
test('直连仅复用显式选定的双版本联系人，回执丢失复用幂等键，身份变化后拒绝旧结果',async()=>{
  const f=fixture(),svc=f.links
  f.respond(()=>({data:linkInfo}))
  const p=await svc.linkPreview('31',f.crm.crmStore(object(linkShop)))
  const op=()=>svc.linkSubmit(p,'甲','店长','核实',p.contacts[0])
  await assert.rejects(svc.linkSubmit(p,'甲','店长','核实',{...linkOpt,personRevision:10}))
  await assert.rejects(svc.linkSubmit(p,'乙','店长','核实',linkOpt))
  await assert.rejects(svc.linkSubmit(p,'甲','店长','  ',null))
  assert.equal(f.requests.length,1)
  f.respond(()=>{throw Error('网络中断')});await assert.rejects(op)
  const key=f.requests.at(-1).body.requestId
  f.respond(()=>({data:{id:'101',state:'CONFIRMED'}}));assert.equal((await op()).state,'CONFIRMED')
  const sent=f.requests.at(-1)
  assert.match(key,/^[a-z0-9_-]{16,64}$/);assert.equal(sent.body.requestId,key)
  assert.equal(sent.body.storeId,linkShop.id);assert.equal(sent.method,'POST')
  assert.deepEqual(JSON.parse(JSON.stringify(sent.body.contact)),{id:'99',personRevision:11,relationRevision:7})
  f.respond(()=>{f.session.userId='changed';return {data:linkInfo}})
  await assert.rejects(svc.linkPreview('31',f.crm.crmStore(object(linkShop))),/账号/)
})
test('从联系人打开只取本人的该客户申请，翻页保留筛选并拒绝旧服务混入其他人',async()=>{
  const f=fixture(),svc=f.links
  f.respond(()=>({data:{items:[pendingItem],nextCursor:null}}))
  const cursor='2138600542514458625'
  assert.equal((await svc.linkRequests(false,cursor,'31')).items[0].identityId,'31')
  assert.equal(f.requests.at(-1).url,'/crm/wecom/store-links?review=false&size=20&cursor='+cursor+'&identityId=31')
  const n=f.requests.length
  await assert.rejects(svc.linkRequests(true,'','31'))
  await assert.rejects(svc.linkRequests(false,'','31&review=true'))
  assert.equal(f.requests.length,n)
  f.respond(()=>({data:{items:[pendingItem,{...pendingItem,id:'202',identityId:'32'}]}}))
  await assert.rejects(svc.linkRequests(false,'','31'))
  assert.equal((await svc.linkRequests(false)).items.length,2)
  assert.equal(f.requests.at(-1).url,'/crm/wecom/store-links?review=false&size=20')
})
test('其他可见店只提交申请，校验回执、申请归属和审核对象，拒绝错单及无预览通过',async()=>{
  const f=fixture(),svc=f.links
  f.respond(()=>({data:{...reviewerInfo,contacts:[]}}))
  const p=await svc.linkPreview('31',f.crm.crmStore(object(secondShop)))
  const send=()=>svc.linkSubmit(p,'甲','店长','已核对',null)
  f.respond(()=>({data:{id:'201',state:'CONFIRMED'}}));await assert.rejects(send)
  f.respond(()=>({data:{id:'201',state:'PENDING'}}));assert.equal((await send()).state,'PENDING')
  assert.equal(f.requests.at(-1).body.contact,null)
  f.respond(()=>({data:{items:[pendingItem],nextCursor:null}}))
  const item=(await svc.linkRequests(true)).items[0]
  assert.equal(item.address,pendingItem.address)
  f.respond(()=>({data:reviewerInfo}))
  const snapshot=await svc.linkReview(item)
  const n=f.requests.length
  await assert.rejects(svc.linkDecision('201',null,true,'同意',null))
  await assert.rejects(svc.linkDecision('201',p,true,'同意',null))
  await assert.rejects(svc.linkDecision('202',snapshot,true,'同意',null))
  await assert.rejects(svc.linkSubmit(snapshot,'甲','店长','核实',null))
  await assert.rejects(svc.linkDecision('201',snapshot,false,'理由',linkOpt))
  assert.equal(f.requests.length,n)
  f.respond(()=>({data:{id:'201',state:'CONFIRMED'}}))
  assert.equal((await svc.linkDecision('201',snapshot,true,'同意',linkOpt)).state,'CONFIRMED')
  assert.equal(f.requests.at(-1).body.approve,true)
  f.respond(()=>({data:{id:'203',state:'REJECTED'}}))
  assert.equal((await svc.linkDecision('203',null,false,'地址存疑',null)).state,'REJECTED')
  f.respond(()=>({data:{id:'204',state:'CANCELLED'}}))
  await assert.rejects(svc.linkCancel('205'))
  assert.equal((await svc.linkCancel('204')).state,'CANCELLED')
  f.respond(()=>({data:{items:[{...pendingItem,state:'CANCELLED'}]}}))
  await assert.rejects(svc.linkRequests(true))
  assert.equal((await svc.linkRequests(false)).items[0].state,'CANCELLED')
})
