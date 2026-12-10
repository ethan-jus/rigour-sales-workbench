const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path'), ts=require('typescript')
const test=require('node:test'), assert=require('node:assert/strict')
function object(v) {
 if(Array.isArray(v))return v.map(object)
 if(!v||typeof v!=='object')return v
 const r=Object.fromEntries(Object.entries(v).map(([k,v])=>[k,object(v)]))
 for(const [n,t] of [['getBoolean','boolean'],['getString','string'],['getNumber','number'],['getJSON','object'],['getArray','object']]) Object.defineProperty(r,n,{value:k=>typeof r[k]===t?r[k]:null})
 return r
}
function fixture(module='store-intake'){
 let owner='tenant:user', handler=()=>({data:{}}), sequence=0, invalidations=0
 const calls=[],navigation=[],gps=[]
 const call=async(...args)=>{calls.push(args);return object(await handler(...args))}
 const modules={
 './field-media-upload.uts':{uploadFieldFile:call},
 './crm.uts':{crmCall:call,crmMutation:call,crmObject:r=>r.data,crmId:()=>String(++sequence),crmOwner:()=>owner},
 './customer-cache.uts':{invalidateCustomerCache:()=>invalidations++},
 './location.uts':{requestDeviceLocation:success=>gps.push(success)},
 './customer-nearby.uts':{nearbyDistanceText:d=>d==null?'':d+'米'},
 'vue':{reactive:v=>v}}
 const ctx={exports:{},require:n=>modules[n],JSON:{stringify:JSON.stringify,parse:s=>object(JSON.parse(s))},uni:{navigateTo:o=>navigation.push(o),switchTab:o=>navigation.push(o)}}
 const source=fs.readFileSync(path.join(__dirname,'../app/services/'+module+'.uts'),'utf8')
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,ctx)
 return {api:ctx.exports,calls,navigation,gps,respond:f=>handler=f,owner:v=>owner=v,invalidations:()=>invalidations}
}
const poi={id:'B001',name:'门店',address:'真实地址',publicPhone:null,typeCode:'080113',areaCode:'330105',longitude:120.1,latitude:30.2}
const lead={id:'22',...poi,coordinateSystem:'GCJ02',storeTypeCode:'POI_080113',status:'PENDING_REVIEW',revision:1}
test('discovery preserves server classification and rejects unknown state, missing store identity and invalid coordinates',()=>{
 const f=fixture()
 for(const state of ['NEW','REVIEW','PUBLIC','MINE','UNAVAILABLE']){
 const row=f.api.parseIntakeCandidate(object({poi,state,storeId:['PUBLIC','MINE'].includes(state)?'123':null,distanceMeters:25}))
 assert.equal(row.state,state);assert.equal(row.poi.phone,'');assert.equal(row.distance,'25米')
 }
 for(const row of [{poi,state:'FUTURE'},{poi,state:'MINE'},{poi:{...poi,longitude:null},state:'NEW'}])assert.throws(()=>f.api.parseIntakeCandidate(object(row)))
})
test('discovery sends GCJ02 coordinates and the selected radius without changing location values',async()=>{
 const f=fixture();f.respond(()=>({data:{items:[{poi,state:'NEW'}],coordinateSystem:'GCJ02'}}))
 await f.api.intakeDiscover(' 测试门店 ','330105',{longitude:120.1,latitude:30.2},1000)
 assert.match(f.calls[0][0],/longitude=120.1&latitude=30.2&coordinateSystem=GCJ02&radiusMeters=1000/)
 f.respond(()=>({data:{items:[],coordinateSystem:'WGS84'}}));await assert.rejects(()=>f.api.intakeDiscover('店','330105',null,1000))
})
test('public area sheet follows authorized parents, including counties directly under a province', async () => {
 const source = fs.readFileSync(path.join(__dirname, '../app/pages/customer-list/customer-list.uvue'), 'utf8')
 const script = source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
 const bj = {code:'110000',name:'北京市',level:'PROVINCE',parent:''}
 const east = {code:'110101',name:'东城区',level:'COUNTY',parent:bj.code}
 const west = {...east,code:'110102',name:'西城区'}
 const province = {code:'330000',name:'浙江省',level:'PROVINCE',parent:''}
 const city = {code:'330100',name:'杭州市',level:'PREFECTURE',parent:province.code}
 const district = {code:'330106',name:'西湖区',level:'COUNTY',parent:city.code}
 const ctx = { bj, east, west, provinceNode:province, cityNode:city, district, applied:[],
   ref:value=>({value}), computed:get=>({get value(){return get()}}), crmToday:()=>'', hasPermission:()=>true,
   crmAreaChildren:(areas,level,parent)=>areas.filter(a=>a.level===level && (!parent || a.parent===parent)),
   crmPublicAreas:async()=>[bj,east,west], onLoad(){},onShow(){},onHide(){},onUnload(){},onBackPress(){},watch(){} }
 vm.createContext(ctx)
 const run = code => vm.runInContext(code,ctx)
 run(ts.transpile(script,{target:ts.ScriptTarget.ES2022}))
 run("kind.value='PUBLIC'; search=()=>applied.push(filters()); openArea()")
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(run('areaLabel.value'),'北京市')
 assert.equal(run('areaOptions.value.map(a=>a.name).join()'),'东城区,西城区')
 assert.equal(ctx.applied.length,0)
 run('selectArea(east)')
 assert.match(ctx.applied.at(-1),/&province=110000&city=&county=110101$/)
 assert.equal(run('sheet.value'),'')
 run("openArea(); areaStep.value=0; sheet.value=''")
 assert.equal(run('areaLabel.value'),'东城区')
 run('openArea(); selectAllArea()')
 assert.match(ctx.applied.at(-1),/&province=110000&city=&county=$/)
 run('areas.value.push(provinceNode,cityNode,district); openArea(); areaStep.value=0; selectArea(provinceNode)')
 assert.equal(run('areaOptions.value.map(a=>a.name).join()'),'杭州市')
 run('selectArea(cityNode); selectArea(district)')
 assert.match(ctx.applied.at(-1),/&province=330000&city=330100&county=330106$/)
 run('openArea(); areaStep.value=0; selectAllArea()')
 assert.match(ctx.applied.at(-1),/&province=&city=&county=$/)
 const overlay = source.indexOf('class="c-area-overlay"')
 assert.ok(overlay > source.indexOf('</list-view>'))
 assert.ok(source.indexOf('v-for="(label, index) in radii"') > overlay)
})
test('public search forwards each radius and hides POIs already shown in the public pool', async () => {
 const source = fs.readFileSync(path.join(__dirname, '../app/pages/customer-list/customer-list.uvue'), 'utf8')
 const script = source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
 const calls = []
 const ctx = { ref: value => ({value}), computed: get => ({get value(){return get()}}),
   crmToday: () => '2026-12-10', crmOwner: () => 'owner', hasPermission: () => true,
   intakeDiscover: async (...args) => { calls.push(args); return [{state:'PUBLIC',storeId:'123',poi:{id:'A'}},{state:'NEW',storeId:'',poi:{id:'B'}}] },
   onLoad(){}, onShow(){}, onHide(){}, onBackPress(){}, onUnload(){}, watch(){},
 }
 vm.createContext(ctx)
 vm.runInContext(ts.transpile(script, {target:ts.ScriptTarget.ES2022}),ctx)
 vm.runInContext("visible = true; kind.value = 'PUBLIC'; keyword.value = '球馆'; nearCurrent.value = { gcjLongitude: 120, gcjLatitude: 30 }; rows.value = [{id:'123'}]; load = async () => {}",ctx)
 for (const [index, km] of [1,3,5,10,15,20].entries()) {
   vm.runInContext('changeRadius('+index+')',ctx)
   await new Promise(resolve=>setImmediate(resolve))
   assert.equal(calls.at(-1)[3],km*1000)
   assert.equal(vm.runInContext('radiusLabel.value',ctx),km+'公里')
   assert.equal(vm.runInContext('visibleMapRows.value.map(row=>row.poi.id).join()',ctx),'B')
 }
 const added = []
 ctx.intakeManual = (_, name) => added.push(name)
 assert.equal(vm.runInContext('canManual.value',ctx),true)
 vm.runInContext('manual()',ctx)
 assert.deepEqual(added,['球馆'])
 for (const condition of ["loading.value=true", "error.value='获取公海失败'", "mapBusy.value=true", "mapError.value='高德不可用'", "keyword.value='新搜索'"]) {
   vm.runInContext("loading.value=false; error.value=''; mapBusy.value=false; mapError.value=''; keyword.value='球馆'; "+condition,ctx)
   assert.equal(vm.runInContext('canManual.value',ctx),false,condition)
 }
 vm.runInContext("keyword.value='球馆'; mapRows.value=[]; rows.value=[]",ctx)
 assert.equal(vm.runInContext('combinedEmpty.value',ctx),true)
 vm.runInContext("rows.value=[{id:'123'}]",ctx)
 assert.equal(vm.runInContext('combinedEmpty.value',ctx),false)
 assert.match(source, /<\/list-view>\s*<view v-if="canManual"[^]*?<button[^>]*@click="manual"[^>]*>手动新增门店<\/button>/)
 vm.runInContext("kind.value='MINE'; search()",ctx)
 assert.equal(calls.length,6)

 const pending = []
 ctx.crmMessage = error => error.message
 ctx.intakeDiscover = () => new Promise((resolve,reject) => pending.push({resolve,reject}))
 vm.runInContext("kind.value='PUBLIC'; keyword.value='旧词'; search(); keyword.value='新词'; search()",ctx)
 pending[1].resolve([{state:'NEW',poi:{id:'new'}}])
 pending[0].resolve([{state:'NEW',poi:{id:'old'}}])
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(vm.runInContext('visibleMapRows.value[0].poi.id',ctx),'new')
 vm.runInContext('search()',ctx)
 pending[2].reject(new Error('地图暂不可用'))
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(vm.runInContext('mapError.value',ctx),'地图暂不可用')
 assert.equal(vm.runInContext('rows.value[0].id',ctx),'123')
 assert.equal(vm.runInContext('mapDone.value',ctx),false)
 ctx.hasPermission = () => false
 vm.runInContext('search()',ctx)
 assert.equal(pending.length,3)
})
test('Amap admission posts only the POI identity to the existing backend intake rule',async()=>{
 const f=fixture();f.respond(()=>({data:{storeId:'123'}}));assert.equal(await f.api.intakeAdmit('B001'),'123')
 assert.deepEqual(JSON.parse(JSON.stringify(f.calls[0])),['/crm/stores/intake/amap','POST',{poiId:'B001'}])
 f.api.openIntakeStore('123','MINE',false);assert.equal(f.navigation[0].url,'/pages/customer-detail/customer-detail?id=123&source=MINE')
})
test('a server-confirmed sign failure can request review of the existing photo and proposal', async () => {
 const f=fixture()
 const rejected=f.api.parseStoreLead(object({...lead,id:'22',status:'REJECTED',storefrontReviewAvailable:true,hasStorefrontPhoto:true}))
 assert.equal(rejected.statusLabel,'待补证')
 assert.equal(f.api.parseStoreLead(object({...lead,status:'REJECTED'})).storefrontReviewAvailable,false)
 f.respond(()=>({data:{...lead,id:'22',hasStorefrontPhoto:true}}))
 const result=await f.api.requestStorefrontReview(rejected.id,rejected.revision)
 assert.deepEqual(JSON.parse(JSON.stringify(f.calls)),[['/crm/stores/leads/22/storefront-review','POST',{revision:1}]])
 assert.equal(result.statusLabel,'待审核')
 assert.equal(result.storefrontReviewAvailable,false)
})
test('correcting a returned lead retains its id and revision and includes the chosen map identity',async()=>{
 const f=fixture(), draft={name:'星光球馆',areaCode:'330105',amapPoiId:'B042'}
 f.respond(()=>({data:{...lead,existingStoreId:'88',existingStoreView:'PUBLIC'}}))
 const result=await f.api.intakeSubmit(draft,'22',4)
 assert.equal(f.calls[0][0],'/crm/stores/leads/22')
 assert.equal(f.calls[0][2].revision,4)
 assert.equal(f.calls[0][2].proposal.amapPoiId,'B042')
 assert.equal(result.existingStoreId,'88')
 assert.equal(result.existingStoreView,'PUBLIC')
 assert.equal(f.api.parseStoreLead(object(lead)).existingStoreId,'')
})
test('manual retry reuses request identity, resubmission preserves revision and a new account gets a new identity',async()=>{
 const f=fixture(),draft={name:'门店',address:'地址',areaCode:'330105',longitude:120.1,latitude:30.2,coordinateSystem:'GCJ02',publicPhone:null,storeTypeCode:'POI_080113'}
 f.respond(()=>{throw new Error('网络中断')});await assert.rejects(()=>f.api.intakeSubmit(draft,'22',3))
 f.respond(()=>({data:lead}));await f.api.intakeSubmit(draft,'22',3)
 assert.equal(f.calls[0][2].proposal.requestId,f.calls[1][2].proposal.requestId);assert.equal(f.calls[1][2].revision,3);assert.equal(f.calls[1][1],'PUT');assert.equal(f.invalidations(),1)
 f.owner('tenant:other');await f.api.intakeSubmit(draft,'',0);assert.notEqual(f.calls[2][2].requestId,f.calls[1][2].proposal.requestId)
})
test('submitting a selected storefront photo is atomic, retryable and scoped to that proposal',async()=>{
 const f=fixture(),draft={name:'新门店',areaCode:'330105'}
 f.respond(()=>{throw new Error('断网')})
 await assert.rejects(f.api.intakeSubmit(draft,'',0,'photo-a.jpg'))
 f.respond(()=>({...lead,hasStorefrontPhoto:true}))
 const result=await f.api.intakeSubmit(draft,'',0,'photo-a.jpg')
 assert.equal(result.hasStorefrontPhoto,true)
 assert.deepEqual(f.calls[1],f.calls[0])
 assert.equal(f.calls[1][0],'/crm/stores/leads/with-photo')
 await f.api.intakeSubmit(draft,'22',3,'photo-b.jpg')
 const [path,file,form]=f.calls[2]
 assert.equal(path,'/crm/stores/leads/22/with-photo');assert.equal(file,'photo-b.jpg')
 assert.equal(JSON.parse(form.command).revision,3)
 assert.equal(f.api.parseStoreLead(object(lead)).hasStorefrontPhoto,false)
})
test('only an explicit removal on a corrected proposal detaches its saved storefront photo', async () => {
 const f = fixture(), draft = {name:'门店',areaCode:'330105'}
 f.respond(() => { throw new Error('断网') })
 await assert.rejects(f.api.intakeSubmit(draft,'22',3))
 await assert.rejects(f.api.intakeSubmit(draft,'22',3,'',true))
 f.respond(() => ({data:lead}))
 await f.api.intakeSubmit(draft,'22',3,'',true)
 assert.equal(f.calls[0][0],'/crm/stores/leads/22')
 assert.equal(f.calls[1][0],'/crm/stores/leads/22/without-photo')
 assert.equal(f.calls[1][1],'PUT')
 assert.notEqual(f.calls[0][2].proposal.requestId,f.calls[1][2].proposal.requestId)
 assert.deepEqual(f.calls[1],f.calls[2])
 f.respond(() => ({...lead,hasStorefrontPhoto:true}))
 await f.api.intakeSubmit(draft,'22',3,'replacement.jpg',true)
 assert.equal(f.calls[3][0],'/crm/stores/leads/22/with-photo')
 f.respond(() => ({data:lead}))
 await f.api.intakeSubmit(draft,'',0,'',true)
 assert.equal(f.calls[4][0],'/crm/stores/leads')
})
test('device fix uses WGS84 conversion and account changes discard a pending fix before any lookup',async()=>{
 const f=fixture();f.respond(()=>({data:{status:'RESOLVED',formattedAddress:'地址',adcode:'330105',amapLongitude:120.105,amapLatitude:30.202}}))
 let pending=f.api.intakeDevicePoint();f.gps[0]({longitude:120.1,latitude:30.2,accuracy:15,requestedAt:Date.now(),observedAt:Date.now()});assert.equal((await pending).longitude,120.105);assert.match(f.calls[0][0],/coordinateSystem=WGS84/)
 pending=f.api.intakeDevicePoint();f.owner('tenant:other');f.gps[1]({longitude:120.1,latitude:30.2,accuracy:15,requestedAt:Date.now(),observedAt:Date.now()});await assert.rejects(pending,/账号已变更/);assert.equal(f.calls.length,1)
})
test('manual seed is consumed once and never crosses accounts',()=>{
 const f=fixture();f.api.intakeManual(poi);assert.equal(f.api.takeIntakeSeed().id,'B001');assert.equal(f.api.takeIntakeSeed(),null)
 f.api.intakeManual(poi);f.owner('other');assert.equal(f.api.takeIntakeSeed(),null)
})
test('attendance return uses the existing detail with plan context, clears only after navigation and rejects a different account',()=>{
 const f=fixture('visit-return');f.api.signInForStore('123','门店','plan-1');assert.match(f.navigation[0].url,/pages\/visits\/visits$/)
 f.api.returnToVisitStore();assert.match(f.navigation[1].url,/customer-detail\?id=123&source=MINE&plan=plan-1$/);assert.equal(f.api.visitReturnReady(),true)
 f.navigation[1].success({});assert.equal(f.api.visitReturnReady(),false)
 f.api.signInForStore('123','门店','');f.owner('other');f.api.returnToVisitStore();assert.equal(f.navigation.length,3);assert.equal(f.api.visitReturn.store,'')
})
