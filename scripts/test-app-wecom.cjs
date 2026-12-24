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
  for(const file of ['crm','wecom']) {
    const ctx={UTSJSONObject:{keys:Object.keys},exports:{},require:p=>modules[p],Error,Date,JSON:{parse:s=>object(JSON.parse(s)),stringify:JSON.stringify}}
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/services/'+file+'.uts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
    modules['./'+file+'.uts']=ctx.exports
  }
  return {crm:modules['./crm.uts'],api:modules['./wecom.uts'],session,requests,respond:f=>{handler=f}}
}
const stats={dataStatus:'READY',activeContacts:0,linkedContacts:0,pendingContacts:0,newContacts:0,syncedAt:'2026-11-17T08:00:00Z'}
test('WeCom distinguishes an unsynced unknown from a confirmed zero and rejects missing counts',async()=>{
  const f=fixture(); f.respond(()=>({data:{...stats,dataStatus:'NOT_CONNECTED',activeContacts:null}}))
  assert.equal((await f.api.wecomSummary()).active,'—')
  f.respond(()=>({data:stats}));assert.equal((await f.api.wecomSummary()).active,'0')
  f.respond(()=>({data:{...stats,activeContacts:-1}}));await assert.rejects(f.api.wecomSummary(),/数量/)
  const missing={...stats};delete missing.activeContacts;f.respond(()=>({data:missing}));await assert.rejects(f.api.wecomSummary(),/字段缺失/)
})
test('personal relationships show every real store name and preserve server total during pagination',async()=>{
  const f=fixture();f.respond(()=>({data:{total:32,nextCursor:'9',items:[{id:'10',contactId:'20',name:'王老板',linked:true,stores:[{id:'1',name:'一号店'},{id:'2',name:'二号店'}],relations:[{employeeName:'张三',addedAt:'2026-11-17T08:00:00Z'}]}]}}))
  const page=await f.api.wecomPeople(false,'11');assert.equal(page.total,32);assert.equal(page.items.length,1);assert.equal(page.items[0].storeNames,'一号店、二号店');assert.match(f.requests[0].url,/cursor=11/)
})
test('binding without a telephone keeps the idempotency key across a network retry',async()=>{
  const f=fixture();let calls=0;f.respond(()=>{if(++calls===1)throw Error('network');return {data:{id:'20'}}})
  await assert.rejects(f.api.wecomBind('10','1','','王老板','老板','现场确认'),/network/)
  await f.api.wecomBind('10','1','','王老板','老板','现场确认')
  assert.equal(f.requests[0].body.requestId,f.requests[1].body.requestId);assert.equal(f.requests[0].body.contactId,null);assert.equal('phone' in f.requests[0].body,false)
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
  f.respond(()=>({data:{total:1,items:[{id:'1',stores:[{name:'甲',role:'老板',roles},{name:'乙',role:'前台'}]}]}}))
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
