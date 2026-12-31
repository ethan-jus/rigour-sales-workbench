const fs=require('node:fs'), vm=require('node:vm'), path=require('node:path'), ts=require('typescript')
const test=require('node:test'), assert=require('node:assert/strict')
const coordinates={}
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/services/field-coordinates.uts'),'utf8'),
 {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:coordinates})
function object(v) {
 if(Array.isArray(v))return v.map(object)
 if(!v||typeof v!=='object')return v
 const r=Object.fromEntries(Object.entries(v).map(([k,v])=>[k,object(v)]))
 for(const [n,t] of [['getBoolean','boolean'],['getString','string'],['getNumber','number'],['getJSON','object'],['getArray','object']]) Object.defineProperty(r,n,{value:k=>typeof r[k]===t?r[k]:null})
 return r
}
function loadService(name, modules = {}) {
 const exports = {}
 const source = fs.readFileSync(path.join(__dirname, '../app/services/' + name + '.uts'), 'utf8')
 vm.runInNewContext(ts.transpileModule(source, {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,
  {exports, require: id => modules[id] ?? {}})
 return exports
}
const crm = loadService('crm')
const workbench = loadService('customer-workbench', {'./crm.uts':crm})
function fixture(module='store-intake'){
 let owner='tenant:user', handler=()=>({data:{}}), sequence=0, invalidations=0
 const calls=[],navigation=[],gps=[]
 const call=async(...args)=>{calls.push(args);return object(await handler(...args))}
 const modules={
 './field-coordinates.uts':coordinates,
 './api.uts':{apiErrorMessage:(_,status)=>'服务暂时不可用（'+status+'），请稍后重试。'},
 './field-media-upload.uts':{uploadFieldFile:call},
 './crm.uts':{crmStore:r=>crm.crmStore(object(r)),crmMessage:e=>e.message,crmTime:v=>v?'12-20 14:00':'暂无',crmCall:call,crmMutation:call,crmObject:r=>r.data,crmId:()=>String(++sequence),crmOwner:()=>owner},
 './customer-cache.uts':{invalidateCustomerCache:()=>invalidations++},
 './location.uts':{requestDeviceLocation:success=>gps.push(success)},
 './customer-nearby.uts':{storeDistanceText:d=>d==null?'':d+'m'},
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
 assert.equal(row.state,state);assert.equal(row.poi.phone,'');assert.equal(row.distance,'25m')
 if (state==='NEW') assert.equal(row.label,'')
 if (state==='REVIEW') assert.match(row.label,/重复/)
 }
 for(const row of [{poi,state:'FUTURE'},{poi,state:'MINE'},{poi:{...poi,longitude:null},state:'NEW'}])assert.throws(()=>f.api.parseIntakeCandidate(object(row)))
})
test('held company and map matches explain the same ownership, protection and due date',async()=>{
 const f=fixture()
 for(const [ownership,label] of [
  [{ownerName:'王明',deadlineAt:'2099-12-20T06:00:00Z'},'私海 · 负责人：王明\n预计掉落：12-20 14:00'],
  [{ownerName:'王明',deadlineAt:'2020-12-20T06:00:00Z'},'私海 · 负责人：王明\n保护已于 12-20 14:00 到期，待核验回公海'],
  [{ownerCode:'E12',holdReason:'VISIT_IN_PROGRESS'},'私海 · 负责人：工号 E12\n拜访进行中，暂停掉落'],
  [null,'私海 · 负责人：待核实\n预计掉落：时间待核实']
 ]){
  const candidate=f.api.parseIntakeCandidate(object({poi,state:'HELD',ownership}))
  assert.equal(candidate.label,label);assert.equal(candidate.action,'')
  f.respond(()=>({data:[{...poi,state:'HELD',ownership}]}))
  assert.equal((await f.api.intakeCompanySearch('店','330105',1,true))[0].label,label)
 }
})
test('discovery sends GCJ02 coordinates and the selected radius without changing location values',async()=>{
 const f=fixture();f.respond(()=>({data:{items:[{poi,state:'NEW'}],coordinateSystem:'GCJ02'}}))
 await f.api.intakeDiscover(' 测试门店 ','330105',{longitude:120.1,latitude:30.2},1000)
 assert.match(f.calls[0][0],/allowBackup=true/)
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
   apiErrorMessage: code => code, crmToday: () => '2026-12-10', crmOwner: () => 'owner', hasPermission: () => true,
   recentSearchCenter:()=>null, customerNearbyVisitLocation: () => ({observedAt:Date.now(),location:object({longitude:120,latitude:30,accuracyMeters:30})}),
   intakeCompanySearch: async () => [{state:'PUBLIC',storeId:'123',name:'球馆',area:'110101',address:'街1号',poiId:'A'}],
   intakeDiscover: async (...args) => { calls.push(args); return [{state:'PUBLIC',storeId:'123',poi:{id:'A'}},{state:'NEW',storeId:'',poi:{id:'B'}}] },
   onLoad(){}, onShow(){}, onHide(){}, onBackPress(){}, onUnload(){}, watch(){},
 }
 vm.createContext(ctx)
 vm.runInContext(ts.transpile(script, {target:ts.ScriptTarget.ES2022}),ctx)
 vm.runInContext("visible = true; kind.value = 'PUBLIC'; keyword.value = '球馆'; submittedTerm.value = '球馆'; nearCurrent.value = { gcjLongitude: 120, gcjLatitude: 30 }; rows.value = [{id:'123'}]; load = async () => {}",ctx)
 for (const [index, km] of [1,3,5,10,15,20].entries()) {
   vm.runInContext('changeRadius('+index+')',ctx)
   await new Promise(resolve=>setImmediate(resolve))
   assert.equal(calls.length,index)
   assert.equal(vm.runInContext('canSearchMap.value',ctx),true)
   await vm.runInContext('searchMap()',ctx)
   assert.equal(calls.at(-1)[3],km*1000)
   assert.equal(vm.runInContext('radiusLabel.value',ctx),km+'公里')
   assert.equal(vm.runInContext('visibleMapRows.value.map(row=>row.poi.id).join()',ctx),'B')
 }
 const added = []
 ctx.intakeManual = (_, name) => added.push(name)
 assert.equal(vm.runInContext('canManual.value',ctx),false)
 vm.runInContext("companyRows.value=[]; mapRows.value=[{state:'NEW',storeId:'',poi:{name:'球馆（东城店）'}}]",ctx)
 assert.equal(vm.runInContext('canManual.value',ctx),true)
 assert.equal(vm.runInContext('combinedEmpty.value',ctx),false)
 vm.runInContext("mapRows.value=[{state:'NEW',storeId:'',poi:{name:'球 馆'}}]",ctx)
 assert.equal(vm.runInContext('canManual.value',ctx),false)
 vm.runInContext("companyRows.value=[]; mapRows.value=[]; manual()",ctx)
 assert.deepEqual(added,['球馆'])
 for (const condition of ["companyBusy.value=true", "companyError.value='名录查询失败'", "mapBusy.value=true", "keyword.value='新搜索'"]) {
   vm.runInContext("companyBusy.value=false; companyError.value=''; mapBusy.value=false; mapError.value=''; keyword.value='球馆';"+condition,ctx)
   assert.equal(vm.runInContext('canManual.value',ctx),condition === "mapBusy.value=true",condition)
 }
 vm.runInContext("keyword.value='球馆'; companyRows.value=[{state:'HELD',storeId:'',poiId:'',name:'球馆',area:'',address:''}]",ctx)
 assert.equal(vm.runInContext('combinedEmpty.value',ctx),false)
 vm.runInContext("keyword.value=''; clearMap()",ctx)
 assert.equal(vm.runInContext('canManual.value',ctx),false)
 const afterList = source.slice(source.indexOf('</list-view>'))
 assert.match(afterList,/v-if="combinedEmpty"[^]*?v-if="canManual"[^]*?新增门店/)
 vm.runInContext("kind.value='MINE'; search()",ctx)
 assert.equal(calls.length,6)

 const pending = []
 ctx.crmMessage = error => error.message
 ctx.intakeDiscover = () => new Promise((resolve,reject) => pending.push({resolve,reject}))
 for (const term of ['旧词','新词']) {
   vm.runInContext("kind.value='PUBLIC'; keyword.value='"+term+"'; submitSearch()",ctx)
   await new Promise(resolve=>setImmediate(resolve))
   vm.runInContext("searchMap()",ctx)
 }
 pending[1].resolve([{state:'NEW',poi:{id:'new'}}])
 pending[0].resolve([{state:'NEW',poi:{id:'old'}}])
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(vm.runInContext('visibleMapRows.value[0].poi.id',ctx),'new')
 vm.runInContext('search()',ctx)
 await new Promise(resolve=>setImmediate(resolve))
 vm.runInContext('searchMap()',ctx)
 pending[2].reject(new Error('地图暂不可用'))
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(vm.runInContext('mapError.value',ctx),'地图暂不可用')
 assert.equal(vm.runInContext('rows.value[0].id',ctx),'123')
 assert.equal(vm.runInContext('companyRows.value[0].storeId',ctx),'123')
 assert.equal(vm.runInContext('canManual.value && canSearchMap.value',ctx),true)
 assert.equal(vm.runInContext('mapDone.value',ctx),false)
 ctx.hasPermission = () => false
 vm.runInContext('search()',ctx)
 assert.equal(pending.length,3)
})
test('地图 503 后仅允许公司查重通过的当前店名手工提报，保留地图错误及重试', async () => {
 const source = fs.readFileSync(path.join(__dirname, '../app/pages/customer-list/customer-list.uvue'), 'utf8')
 const script = source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
 const added = [], directory = [], maps = []
 const ctx = { ref: value => ({value}), computed: get => ({get value(){return get()}}),
   apiErrorMessage: code => code, crmToday: () => '2026-12-10', crmOwner: () => 'owner', hasPermission: () => true,
   crmMessage: error => error.message,
   recentSearchCenter:()=>null, customerNearbyVisitLocation: () => ({observedAt:Date.now(),location:object({longitude:120,latitude:30,accuracyMeters:30})}),
   intakeCompanySearch: () => new Promise((resolve, reject) => directory.push({resolve, reject})),
   intakeDiscover: () => new Promise((resolve, reject) => maps.push({resolve, reject})),
   intakeManual: (poi, name) => added.push([poi, name]),
   onLoad(){}, onShow(){}, onHide(){}, onBackPress(){}, onUnload(){}, watch(){},
 }
 vm.createContext(ctx)
 vm.runInContext(ts.transpile(script,{target:ts.ScriptTarget.ES2022}),ctx)
 const run = text => vm.runInContext(text,ctx)
 const tick = () => new Promise(resolve => setImmediate(resolve))
 run("visible=true; kind.value='PUBLIC'; province.value='340000'; keyword.value=' 小铁台球 '; submitSearch(); searchMap(); submitSearch()")
 assert.equal(maps.length,0)
 assert.equal(directory.length,1)
 assert.equal(run('canManual.value'),false)
 directory[0].resolve([])
 await tick()
 assert.equal(run('canManual.value && canSearchMap.value'),true)
 run('manual()')
 assert.deepEqual(added,[[null,'小铁台球']])
 assert.equal(maps.length,0)
 run('searchMap(); manual()')
 assert.equal(added.length,2)
 maps[0].reject(new Error('服务暂时不可用（503）'))
 await tick()
 assert.equal(run('combinedEmpty.value || searchComplete.value'),false)
 assert.equal(run('canSearchMap.value && canManual.value'),true)
 assert.match(run('mapError.value'),/503/)
 run('searchMap()')
 maps[1].resolve([{state:'NEW',poi:{id:'same',name:'小 铁台球'}}])
 await tick()
 assert.equal(run('canManual.value'),false)
 run("keyword.value='49台球'; submitSearch()")
 directory[1].resolve([{state:'HELD',name:'49 台球'}])
 await tick()
 run('searchMap()')
 maps[2].reject(new Error('503'))
 await tick()
 assert.equal(run('canManual.value'),false)
 run("keyword.value='另一家店'; submitSearch()")
 directory[2].reject(new Error('查重失败'))
 await tick()
 run('searchMap()')
 assert.equal(maps.length,3)
 assert.equal(run('canManual.value'),false)
 run('search()')
 directory[3].resolve([{state:'PUBLIC',name:'另一家店（北门店）',storeId:''}])
 await tick()
 run('searchMap()')
 maps[3].reject(new Error('AMAP_DAILY_LIMIT'))
 await tick()
 assert.equal(run('canManual.value && mapDailyLimit.value && !canSearchMap.value'),true)
 run('searchMap()')
 assert.equal(maps.length,4)
 run("keyword.value='换词'")
 assert.equal(run('canManual.value'),false)
 run("keyword.value='另一家店'")
 ctx.hasPermission = perm => perm === 'crm:pool:public-read'
 run('manual()')
 assert.equal(added.length,2)
})
test('company and intake-only users always check the directory first, maps are opt-in', async () => {
 const source = fs.readFileSync(path.join(__dirname, '../app/pages/customer-list/customer-list.uvue'), 'utf8')
 const script = source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
 const directory = [], maps = []
 const ctx = { ref: value => ({value}), computed: get => ({get value(){return get()}}),
   apiErrorMessage: code => code, crmToday: () => '2026-12-10', crmOwner: () => 'owner', hasPermission: () => true,
   crmAreaChildren: () => [{code:'340000'}, {code:'510000'}],
   intakeCompanySearch: async (...args) => { directory.push(args); return [] },
   recentSearchCenter:()=>null, customerNearbyVisitLocation: () => null,
   locateForMapSearch: async (current) => { assert.ok(current()); return {longitude:120,latitude:30,observedAt:Date.now()} },
   intakeDiscover: (...args) => new Promise(resolve => maps.push({args,resolve})),
   onLoad(){}, onShow(){}, onHide(){}, onBackPress(){}, onUnload(){}, watch(){},
 }
 vm.createContext(ctx)
 vm.runInContext(ts.transpile(script,{target:ts.ScriptTarget.ES2022}),ctx)
 const run = source => vm.runInContext(source,ctx)
 const tick = () => new Promise(resolve=>setImmediate(resolve))
 run("visible=true; kind.value='PUBLIC'; areas.value=[{code:'340000'},{code:'510000'}]; keyword.value='新店'; submitSearch()")
 await tick()
 assert.equal(directory.length,1)
 assert.equal(maps.length,0)
 assert.equal(run('canSearchMap.value && canManual.value'),true)
 await run('searchMap()')
 assert.equal(run('sheet.value'),'area')
 assert.equal(maps.length,0,'全国搜索不应隐式使用周边搜索')
 run("sheet.value=''; province.value='340000'; keyword.value='另一家新店'")
 assert.equal(run('canSearchMap.value || canManual.value'),false)
 run('submitSearch()')
 await tick()
 run('searchMap(); searchMap()')
 await tick()
 assert.equal(maps.length,1)
 assert.equal(maps[0].args[0],'另一家新店')
 assert.equal(directory.at(-1)[0],'另一家新店')
 run('toggleRecent(); searchMap()')
 maps[0].resolve([{state:'NEW',poi:{id:'stale'}}])
 await tick()
 assert.equal(run('mapBusy.value || mapRows.value.length>0 || canSearchMap.value || canManual.value'),false)
 ctx.hasPermission = perm => perm === 'crm:pool:public-read'
 run('toggleRecent(); submitSearch(); searchMap()')
 await tick()
 assert.equal(maps.length,1)
 ctx.hasPermission = perm => perm === 'crm:lead:create'
 run('submitSearch(); submitSearch()')
 await tick()
 assert.equal(maps.length,1)
 run('searchMap(); searchMap()')
 await tick()
 assert.equal(directory.at(-1)[3],false)
 assert.equal(maps.length,2)
 maps[1].resolve([{state:'NEW',poi:{id:'available'}}])
 await tick()
 assert.equal(run('visibleMapRows.value[0].poi.id'),'available')
 run('searchDirectory()')
 await tick()
 assert.equal(maps.length,2)
 assert.equal(run('mapRows.value.length'),0)
 ctx.crmAreaChildren = () => [{code:'340000',name:'安徽省'}]
 run("province.value=''; areas.value=[{code:'340000',name:'安徽省'}]; searchMap()")
 await tick()
 assert.deepEqual(maps[2].args.slice(0,3),['另一家新店','340000',null])
 maps[2].resolve([]); await tick()
 run("changeRadius(2)")
 await tick()
 run("searchMap()")
 await tick()
 assert.equal(maps[3].args[1],'')
 assert.equal(maps[3].args[2].longitude,120)
 assert.equal(maps[3].args[3],5000)
 maps[3].resolve([]); await tick()
 run("draftProvince.value='510000'; draftCity.value='510100'; applyArea()")
 await tick()
 run("searchMap()")
 assert.deepEqual(maps[4].args.slice(0,3),['另一家新店','510100',null])
 maps[4].resolve([]); await tick()
})
test('a map result opens for review while the directory is pending and yields to a duplicate', async () => {
 const source = fs.readFileSync(path.join(__dirname, '../app/pages/customer-list/customer-list.uvue'), 'utf8')
 const detail = fs.readFileSync(path.join(__dirname, '../app/components/pool-poi-detail/pool-poi-detail.uvue'), 'utf8')
 const script = source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm, '')
 const poi = {id:'B',name:'金源棋牌台球',address:'花城街道商业街19号',area:'440114'}
 const row = {poi,state:'NEW',action:'加入公海',storeId:''}
 const notices = []
 const ctx = {ref:value=>({value}), computed:get=>({get value(){return get()}}), crmToday:()=>'', crmOwner:()=>'qa',
   hasPermission:()=>true, row, uni:{showToast:({title})=>notices.push(title)},
   intakeCompanySearch:async()=>[{poiId:poi.id,storeId:'',state:'HELD'}],
   onLoad(){},onShow(){},onHide(){},onUnload(){},onBackPress(){},watch(){}}
 vm.createContext(ctx)
 const run = code => vm.runInContext(code,ctx)
 run(ts.transpile(script,{target:ts.ScriptTarget.ES2022}))
 run("kind.value='PUBLIC'; keyword.value='金源'; mapTerm.value='金源'; mapDone.value=true; mapRows.value=[row]; selectPoi(row)")
 assert.equal(run('detailPoi.value.poi.id'),'B')
 assert.equal(run('companyDone.value'),false)
 await run('moreCompany()')
 assert.equal(run('detailPoi.value'),null)
 assert.match(notices.pop(),/全部门店/)
 run("keyword.value='其他门店'; selectPoi(row)")
 assert.match(notices.pop(),/请先点搜索/)
 assert.match(source.split('type="map-poi"')[1].split('<text')[0], /@open="selectPoi\(row\.candidate\)" @action="selectPoi\(row\.candidate\)"/)
 assert.match(detail,/!props\.directoryReady[^\n]*?return/)
})
function searchLocationFixture() {
 const source=fs.readFileSync(path.join(__dirname,'../app/services/store-search-location.uts'),'utf8')
   .replace(/^import .*$/gm,'').replace(/^export /gm,'')
 const now=1800000000000,elapsed=18000000,fixes={},requests=[]
 const number=value=>({toDouble:()=>value})
 const fix=({lng=116.4,lat=39.9,age=1000,accuracy=30,mock=false,present=true}={})=>({
   hasAccuracy:()=>present,isFromMockProvider:()=>mock,getAccuracy:()=>number(accuracy),
   getLongitude:()=>lng,getLatitude:()=>lat,getElapsedRealtimeNanos:()=>number((elapsed-age)*1e6)})
 const manager={isProviderEnabled:()=>true,getLastKnownLocation:p=>fixes[p]??null}
 const android={checkSelfPermission:()=>0,getSystemService:()=>manager}
 const ctx={Date:{now:()=>now},gpsToMapPoint:coordinates.gpsToMapPoint,deviceLocationServiceEnabled:()=>true,
   Build:{VERSION:{SDK_INT:35}},SystemClock:{elapsedRealtimeNanos:()=>number(elapsed*1e6)},
   Context:{LOCATION_SERVICE:'location'},LocationManager:{GPS_PROVIDER:'gps',NETWORK_PROVIDER:'network',FUSED_PROVIDER:'fused'},
   UTSAndroid:{getAppContext:()=>android},requestDeviceLocation:(...args)=>requests.push(args)}
 vm.createContext(ctx)
 vm.runInContext(ts.transpile(source,{target:ts.ScriptTarget.ES2022}),ctx)
 const cached=()=>vm.runInContext('recentSearchCenter()',ctx)
 const locate=(current=()=>true,allowRecent=true,offerIndoor=true)=>{
   Object.assign(ctx,{current,allowRecent,offerIndoor})
   return vm.runInContext('locateForMapSearch(current,allowRecent,offerIndoor)',ctx)
 }
 return {now,fixes,fix,requests,android,manager,ctx,cached,locate}
}
test('Android 找店只接受有权限、未模拟、两分钟内精度达标的位置，按时间再按精度挑选并只转换一次',async()=>{
 const {now,fixes,fix,requests,android,manager,ctx,cached,locate}=searchLocationFixture()
 for(const bad of [{mock:true},{age:120001},{age:-1},{accuracy:201},{accuracy:0},{accuracy:NaN},
   {lng:0,lat:0},{lng:181},{lat:91},{present:false}]) {
  fixes.gps=fix(bad);assert.equal(cached(),null)
 }
 fixes.gps=fix({age:120000,accuracy:200})
 assert.equal(cached().observedAt,now-120000)
 fixes.network=fix({lng:116.41,age:500,accuracy:80})
 fixes.fused=fix({lng:116.42,age:500,accuracy:20})
 const center=await locate()
 const gcj=coordinates.gpsToMapPoint(116.42,39.9)
 assert.equal(center.longitude,gcj.longitude);assert.equal(center.latitude,gcj.latitude)
 assert.equal(center.observedAt,now-500);assert.equal(requests.length,0)
 ctx.Build.VERSION.SDK_INT=30
 assert.equal(cached().longitude,coordinates.gpsToMapPoint(116.41,39.9).longitude)
 android.checkSelfPermission=()=>-1;assert.equal(cached(),null)
 android.checkSelfPermission=()=>0;ctx.deviceLocationServiceEnabled=()=>false;assert.equal(cached(),null)
 ctx.deviceLocationServiceEnabled=()=>true;manager.isProviderEnabled=()=>false;assert.equal(cached(),null)
})
test('主动找店超时且获当次同意才调用室内定位，首选新到的系统样本，GCJ02 不重复转换',async()=>{
 for (const state of ['denied','expired','recent','indoor','declined','dismissed','switched','auto']) {
  const {now,fixes,fix,requests,locate,ctx}=searchLocationFixture()
  let current=true, prompts=0
  ctx.uni={showModal(m){
    prompts++
    assert.match(m.content,/仅本次.*高德/)
    if(state==='switched') current=false
    if(state==='dismissed') m.fail({})
    else m.success({confirm:state!=='declined'})
  }}
  const request=locate(()=>current,true,state!=='auto')
  const [,fail,ms,accuracy,timeout,deadline,indoor]=requests[0]
  assert.deepEqual([ms,accuracy,deadline,indoor],[4500,200,now+4500,false])
  if (state==='expired')current=false
  if (state==='recent')fixes.network=fix({age:500})
  if (state!=='denied')timeout({})
  fail('未能定位')
  if(state==='denied'||state==='expired'||state==='switched') {
   await assert.rejects(request,/未能定位/);assert.equal(requests.length,1);assert.equal(prompts,state==='switched'?1:0);continue
  }
  if(state==='recent') {
   assert.equal((await request).observedAt,now-500);assert.equal(requests.length,1);assert.equal(prompts,0);continue
  }
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(requests.length,2)
  assert.equal(prompts,state==='auto'?0:1)
  const [ok,,secondMs,,,secondDeadline,secondIndoor]=requests[1]
  assert.deepEqual([secondMs,secondDeadline,secondIndoor],[7500,now+7500,state==='indoor'])
  ok({longitude:116.4,latitude:39.9,coordinateSystem:'GCJ02',observedAt:now,requestedAt:now-1000,accuracy:30})
  const point=await request
  assert.equal(point.longitude,116.4);assert.equal(point.latitude,39.9)
 }
})
test('选点手动刷新跳过两分钟缓存，晚到的定位不能覆盖已离开的界面',async()=>{
 const {now,fixes,fix,requests,locate}=searchLocationFixture()
 fixes.network=fix({age:35000})
 let current=true
 const pending=locate(()=>current,false,false)
 assert.equal(requests.length,1)
 current=false
 requests[0][0]({longitude:116.4,latitude:39.9,coordinateSystem:'WGS84',observedAt:now,
   requestedAt:now-1000,accuracy:30})
 await assert.rejects(pending,/已取消/)
})
test('找店主动采样拒绝旧位置、未来时间、精度缺失和未知坐标系',async()=>{
 const {now,requests,locate}=searchLocationFixture()
 for(const invalid of [{observedAt:now-10001,requestedAt:now-15000},{observedAt:now-1200},{observedAt:now+1},{requestedAt:NaN},
   {accuracy:null},{accuracy:201},{coordinateSystem:'OTHER'}]){
  const request=locate()
  requests.at(-1)[0]({longitude:116.4,latitude:39.9,coordinateSystem:'WGS84',observedAt:now,
    requestedAt:now-1000,accuracy:30,...invalid})
  await assert.rejects(request,/重新定位/)
 }
})
function searchResultsFixture() {
 const page=fs.readFileSync(path.join(__dirname,'../app/pages/customer-list/customer-list.uvue'),'utf8')
 const script=page.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm,'')
 const helper=loadService('customer-nearby',{'./field-coordinates.uts':coordinates})
 const origin={gpsLongitude:116.394,gpsLatitude:39.899,gcjLongitude:116.4,gcjLatitude:39.9}
 const maps=[], hits=[], companies=[]
 const { ref, computed }=require('vue')
 const ctx={...helper,customerStoreRow:workbench.customerStoreRow,crmList:async()=>({items:[]}),ref,computed,setTimeout:(cb,ms)=>{assert.ok(ms>=1000);return setImmediate(cb)},crmToday:()=>'',crmOwner:()=>'owner',hasPermission:()=>true,
  apiErrorMessage:code=>code,crmMessage:e=>e.message,crmAreaChildren:()=>[],intakeAction:state=>state,
  customerNearbyLocation:async()=>origin,recentSearchCenter:()=>null,customerNearbyVisitLocation:()=>null,
  locateForMapSearch:async current=>{assert.ok(current());return {longitude:origin.gcjLongitude,latitude:origin.gcjLatitude,observedAt:Date.now()}},
  intakeCompanySearch:async()=>companies.slice(),intakeDiscover:async(...args)=>{maps.push(args);return hits.slice()},
  onLoad(){},onShow(){},onHide(){},onUnload(){},onBackPress(){},watch(){}}
 vm.createContext(ctx)
 const run=code=>vm.runInContext(code,ctx)
 run(ts.transpile(script,{target:ts.ScriptTarget.ES2022}))
 run("visible=true;kind.value='PUBLIC';province.value='110000';areas.value=[{code:'110000',name:'北京市'}];keyword.value='饭店'")
 const lookup=async()=>{run('submitSearch()');await new Promise(resolve=>setImmediate(resolve))}
 const candidate=(i,provider='TIANDITU')=>({state:'NEW',action:'加入公海',storeId:'',distance:'距离未知',
   poi:{id:'id'+i,name:'测试饭店'+i,address:'街道'+i,provider,area:'110101',longitude:116.4,latitude:39.9+i/1000}})
 return {run,lookup,candidate,maps,hits,companies,ctx}
}
test('公海与全部门店共用一行，来源、地址、距离、冷却及认领复用原公海行为',async()=>{
 const page=fs.readFileSync(path.join(__dirname,'../app/pages/customer-list/customer-list.uvue'),'utf8')
 assert.equal((page.match(/@action="claim\(row\)"/g)??[]).length,1)
 assert.equal((page.match(/<store-list-card /g)??[]).length,2)
 const card=fs.readFileSync(path.join(__dirname,'../app/components/store-list-card/store-list-card.uvue'),'utf8')
 assert.match(card,/@click\.stop="act"/)
 assert.equal((card.match(/class="store-distance"/g)??[]).length,1)
 assert.doesNotMatch(page,/公司名录|查看并认领|company-result|displayedCompanyRows/)
 assert.match(page,/全部门店/)
 const f=fixture(), {run,lookup,ctx,companies,maps}=searchResultsFixture()
 const location={areaCode:'110101',longitude:116.4,latitude:39.901,coordinateSystem:'GCJ02'}
 const publicCard={revision:9,businessStatus:'OPEN',provinceName:'北京市',cityName:'北京市',countyName:'东城区'}
 const store={state:'PUBLIC',areaCode:'110101',name:'饭店甲',address:'一街',storeId:'18',creationSource:'TIANDITU',location,publicCard}
 f.respond(()=>({data:[store,{...store,storeId:'19',publicCard:{...publicCard,claimBlockedReason:'本人冷却中',cooldownUntil:'2030-03-01T10:00:00Z'}},
  {...store,state:'HELD'},{...store,state:'PENDING'},{...store,storeId:null},{...store,state:'MINE',storeId:'20'}]}))
 companies.push(...await f.api.intakeCompanySearch('饭店','110000',1,true))
 assert.ok(companies.slice(2).every(m=>m.publicStore===null))
 const claims=[],prompts=[],visits=[],opened=[],extra=[]
 ctx.crmList=async()=>{extra.push('list');return {items:[]}}
 ctx.customerOpen=row=>opened.push(row.source)
 ctx.uni={showModal:o=>prompts.push(o),navigateTo:o=>visits.push(o.url)}
 ctx.crmClaimStore=async(id,revision,current)=>claims.push([id,revision,current()])
 await lookup();await run('refreshLocation(false)')
 const rows=run('browseRows.value')
 const expected=workbench.customerStoreRow(crm.crmStore(object({...store,...publicCard,...location,id:'18',poolType:'PUBLIC'})))
 assert.deepEqual(JSON.parse(JSON.stringify(rows[0])),{...expected,distanceMeters:rows[0].distanceMeters,distanceText:'110m'})
 assert.equal(run('claimAction(browseRows.value[0])'),'认领')
 assert.equal(run('claimAction(browseRows.value[1])'),'冷却中')
 assert.equal(run("browseRows.value.slice(2).every(row=>claimAction(row)=='')"),true)
 assert.equal(rows[1].claimLabel,'冷却中');assert.match(rows[1].blocked,/可再次认领/)
 assert.equal(rows[2].id,'20');assert.equal(rows[2].source,'MINE');assert.equal(rows[2].distanceText,'110m')
 for(const row of rows.slice(3)){assert.equal(row.id,'');assert.equal(row.distanceText,'')}
 for(const i of [1,2,3,4,5])await run('claim(browseRows.value['+i+'])')
 assert.equal(prompts.length,0)
 run('browseRows.value.forEach(open)');assert.deepEqual(opened,['PUBLIC','PUBLIC','MINE'])
 const pending=run('claim(browseRows.value[0])')
 await run('claim(browseRows.value[0])')
 assert.equal(prompts.length,1);assert.equal(prompts[0].confirmText,'认领')
 prompts[0].success({confirm:true});await pending
 assert.deepEqual(claims,[['18',9,true]]);assert.match(visits[0],/id=18&source=MINE$/)
 assert.equal(run('browseRows.value.some(row=>row.id=="18")'),false)
 assert.equal(extra.length+maps.length,0)
})
test('旧服务只按相同公海 ID 补齐，不混入同名店，不按门店数量发请求或刷新地图',async()=>{
 const {run,lookup,ctx,companies,maps}=searchResultsFixture()
 const calls=[]
 ctx.crmList=async(...a)=>{calls.push(a);return {items:['other','s1'].map(id=>crm.crmStore(object({
  name:'饭店',id,poolType:'PUBLIC',revision:3,address:'二街',businessStatus:'OPEN',longitude:116.4,latitude:39.902,coordinateSystem:'GCJ02'})))}}
 companies.push(...Array.from({length:20},(_,i)=>({name:'饭店',storeId:'s'+i,state:'PUBLIC',address:'一街',poiId:'',location:null})))
 await lookup();await run('refreshLocation(false)');run('refreshVisibleList()')
 await new Promise(r=>setImmediate(r))
 assert.deepEqual(calls,[['PUBLIC','饭店','','&province=110000&city=&county=',100]])
 assert.equal(run('browseRows.value.length'),20)
 assert.equal(run('browseRows.value[0].id'),'s1')
 assert.equal(run('browseRows.value[0].distanceText'),'220m')
 assert.equal(run('browseRows.value[0].claimLabel'),'认领')
 assert.equal(run('browseRows.value[0].revision'),3)
 assert.equal(run('browseRows.value[1].id'),'s0')
 assert.equal(run('browseRows.value[1].distanceText'),'')
 assert.equal(maps.length,0)
})
test('店名优先，已加载的同等匹配按实测距离排列，地址命中有提示，近7天释放不重排',async()=>{
 const {run,lookup,companies,maps}=searchResultsFixture()
 const entry=(storeId,name,offset)=>({name,storeId,state:'PUBLIC',address:'饭店路2号',poiId:'',
  location:offset==null?null:{longitude:116.4,latitude:39.9+offset,coordinateSystem:'GCJ02'}})
 companies.push(entry('far','饭店',0.1),entry('close','饭店',0.03),entry('partial','蓝天饭店',0.02),
  entry('unknown','餐馆',null),entry('address','球馆',0.01))
 await lookup()
 const ids=()=>Array.from(run('browseRows.value'),r=>r.id)
 assert.deepEqual(ids(),['far','close','partial','unknown','address'])
 await run('refreshLocation(true)')
 assert.deepEqual(ids(),['close','far','partial','address','unknown'])
 assert.equal(run("resultAddress('球馆','饭店路2号')"),'地址匹配 · 饭店路2号')
 assert.equal(run("resultAddress('蓝天饭店','饭店路2号')"),'饭店路2号')
 assert.match(run('mapSummary.value'),/店名优先/)
 run('recent.value=true')
 assert.deepEqual(ids(),['far','close','partial','unknown','address'])
 assert.equal(maps.length,0)
})
test('定位尚在更新时采用有效手机位置，WGS84 先转为同一坐标系，无效坐标留空',async()=>{
 const {run,lookup,companies,ctx}=searchResultsFixture()
 const point={longitude:116.4,latitude:39.9,coordinateSystem:'WGS84'}
 const origin=coordinates.gpsToMapPoint(point.longitude,point.latitude)
 ctx.recentSearchCenter=()=>({...origin,observedAt:Date.now()})
 companies.push(...[point,{...origin,coordinateSystem:'GCJ02'},{...point,longitude:0,latitude:0},{...point,longitude:200},null]
  .map((location,i)=>({name:'饭店',storeId:'s'+i,state:'PUBLIC',address:'一街',poiId:'',location})))
 await lookup()
 assert.deepEqual(Array.from(run('browseRows.value'),r=>r.distanceText),['<50m','<50m','','',''])
})
test('旧服务慢回复不能覆盖新搜索，缺少版本时先查单店并拦截不可认领的门店',async()=>{
 const {run,lookup,ctx,companies}=searchResultsFixture()
 companies.push({name:'饭店',storeId:'s1',state:'PUBLIC',address:'一街',poiId:'',location:null})
 const modals=[],details=[]
 let finish
 ctx.crmList=()=>new Promise(r=>finish=r)
 ctx.uni={showModal:o=>modals.push(o)}
 ctx.crmDetail=async(id,view)=>{details.push([id,view]);return crm.crmStore(object({id,revision:8,poolType:'PUBLIC',claimBlockedReason:'本人冷却中'}))}
 await lookup()
 ctx.crmList=async()=>{throw new Error('暂不可用')}
 run("keyword.value='台球厅'");await lookup()
 finish({items:[{id:'s1',pool:'PUBLIC'}]});await new Promise(r=>setImmediate(r))
 assert.equal(run('legacyPublic.value.length'),0)
 await run('claim(browseRows.value[0])')
 assert.deepEqual(details,[['s1','PUBLIC']]);assert.equal(modals.length,1)
 assert.equal(modals[0].showCancel,false);assert.match(modals[0].content,/冷却/)
})
test('公海首查无匹配时给出可见选择，明确用过地图后换词沿用范围，仍然先查全部门店',async()=>{
 for (const scope of ['searchNearby','searchMap']){
  const {run,lookup,maps,hits,candidate,companies}=searchResultsFixture()
  hits.push(candidate(3))
  await lookup()
  assert.equal(maps.length,0)
  assert.equal(run('chooseMapSearch.value && !showSearchActions.value && !combinedEmpty.value'),true)
  await run(scope+'()')
  assert.equal(maps.length,1)
  run("keyword.value='南门涮肉'")
  assert.equal(run('editingMapQuery.value'),true)
  assert.equal(maps.length,1)
  await run('submitSearch()')
  assert.equal(maps.length,2)
  assert.equal(maps[1][0],'南门涮肉')
  assert.equal(maps[1][1],'110000')
  assert.equal(maps[1][2]==null,scope==='searchMap')
  assert.equal(maps[1][3],3000)
  assert.equal(run('mapSelected.value && !chooseMapSearch.value'),true)
  companies.push({name:'已有商店',state:'PUBLIC',address:'天坛东里',storeId:'11',poiId:'',location:null})
  run("keyword.value='已有商店'")
  await run('submitSearch()')
  assert.equal(maps.length,2)
  assert.equal(run('browseRows.value.length'),1)
 }
})
test('换词过程中重新编辑、退后台、切账号、换搜索与查名录失败都不触发外查',async()=>{
 for (const change of ["keyword.value='别的词'","visible=false","crmOwner=()=>'another'","clearMap()","failed"]){
  const {run,ctx,maps,lookup,hits,candidate}=searchResultsFixture()
  hits.push(candidate(1))
  await lookup();await run('searchNearby()')
  assert.equal(maps.length,1)
  let resolveCheck,rejectCheck
  ctx.intakeCompanySearch=()=>new Promise((yes,no)=>{resolveCheck=yes;rejectCheck=no})
  run("keyword.value='南门涮肉'")
  const pending=run('submitSearch()')
  if(change==='failed') rejectCheck(new Error('地区权限不足'))
  else {run(change);resolveCheck([])}
  await pending
  assert.equal(maps.length,1,change)
 }
})
test('改范围可主动按当前授权地区查，避免地图周边检索遗漏跨区门店，重复点击不会发两次',async()=>{
 const {run,lookup,hits,maps,candidate}=searchResultsFixture()
 hits.push(candidate(2))
 await lookup();await run('searchNearby()')
 assert.equal(run('canSwitchToArea.value'),true)
 assert.equal(run('regionSearchTitle.value'),'在北京市查地图')
 run("sheet.value='radius';searchByRegion();searchByRegion()")
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(maps.length,2)
 assert.deepEqual(maps[1].slice(0,3),['饭店','110000',null])
 assert.equal(run("mapSelected.value && !mapNearby.value && !canSwitchToArea.value && sheet.value==''"),true)
})
test('北京饭店：地图结果从首条展示，双源切换、刷新距离和查看详情都不重复查地图',async()=>{
 const {run,lookup,candidate,maps,hits,companies}=searchResultsFixture()
 companies.push({name:'饭店甲',state:'PUBLIC',storeId:'1',poiId:'',address:'一街',location:{longitude:116.394,latitude:39.899,coordinateSystem:'WGS84'}},
  ...Array.from({length:4},(_,i)=>({name:'球馆'+i,address:'饭店东50米',state:'PUBLIC',storeId:'s'+i,poiId:'',location:null})))
 for(let i=20;i>0;i--)hits.push(candidate(i,i===1?'AMAP':'TIANDITU'))
 await lookup()
 assert.equal(run('browseRows.value.length'),5)
 assert.match(run('resultAddress(browseRows.value[1].name, browseRows.value[1].address)'),/^地址匹配/)
 assert.equal(maps.length,0)
 const firstKey=run('resultListKey.value')
 await run('searchMap()')
 assert.equal(maps[0][2],null,'按地区查找不上传设备坐标')
 assert.equal(run('mapSelected.value && browseRows.value.length==0 && displayedMapRows.value.length==20'),true)
 assert.notEqual(run('resultListKey.value'),firstKey)
 assert.equal(run('displayedMapRows.value[0].candidate.poi.id'),'id20')
 assert.match(run('searchHint.value'),/最多显示 20/)
 await run('refreshLocation(true)')
 assert.equal(run('displayedMapRows.value[0].candidate.poi.id'),'id1')
 assert.equal(run('displayedMapRows.value[0].distance'),'110m')
 assert.equal(run('displayedMapRows.value[1].distance'),'220m')
 run('selectPoi(displayedMapRows.value[0].candidate)')
 assert.equal(run('detailDistance.value'),'距我 110m')
 run('detailPoi.value=null;preferMap.value=false')
 assert.equal(run('browseRows.value[0].distanceText'),'<50m')
 assert.equal(run('displayedMapRows.value.length'),0)
 run('preferMap.value=true;refreshVisibleList()')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(run('mapSelected.value'),true)
 assert.equal(maps.length,1)
 await lookup()
 assert.equal(run('hasMapMatches.value || mapSelected.value'),false)
})
test('已查重的同一关键词在定时同步归属时保留找店按钮和点击，初查与重查失败仍需先完成查重',async()=>{
 const {run,lookup,hits,candidate,ctx,maps}=searchResultsFixture()
 hits.push(candidate(2))
 let resolveDirectory
 ctx.intakeCompanySearch=()=>new Promise(resolve=>{resolveDirectory=resolve})
 await lookup()
 assert.equal(run('canSearchNearby.value || canSearchMap.value'),false)
 resolveDirectory([]);await new Promise(resolve=>setImmediate(resolve))
 await run('searchMap()')
 run('refreshVisibleList()')
 assert.equal(run('companyBusy.value && canSearchNearby.value && canManual.value'),true)
 await run('searchNearby()')
 assert.equal(maps.length,2)
 assert.equal(run('mapSelected.value && mapNearby.value'),true)
 resolveDirectory([]);await new Promise(resolve=>setImmediate(resolve))
 assert.equal(run('companyBusy.value || refreshingMatches.value'),false)
 ctx.intakeCompanySearch=async()=>{throw new Error('查重失败')}
 run('refreshVisibleList()');await new Promise(resolve=>setImmediate(resolve))
 assert.equal(run('companyChecked.value || canManual.value'),false)
 assert.equal(run('companyError.value'),'查重失败')
})
test('可直接显式搜我附近，附近失败保留地区结果，选点不误标为手机位置',async()=>{
 const {run,lookup,candidate,maps,hits,ctx}=searchResultsFixture()
 hits.push(candidate(1),candidate(9))
 await lookup()
 await run('searchNearby()')
 assert.equal(maps.length,1)
 assert.equal(maps[0][2].longitude,116.4)
 assert.equal(maps[0][3],3000)
 assert.equal(run('displayedMapRows.value[0].distance'),'110m')
 assert.equal(run('canSearchNearby.value'),false)
 run('useRadius.value=false')
 await lookup()
 await run('searchMap()')
 ctx.locateForMapSearch=async()=>{throw new Error('定位未授权')}
 await run('searchNearby()')
 assert.equal(maps.length,2)
 assert.equal(run('mapError.value'),'定位未授权')
 assert.equal(run('retryNearby.value && canSearchNearby.value && mapSelected.value && !mapNearby.value'),true)
 assert.equal(run('displayedMapRows.value.length'),2)
 run("mapPoint.value={longitude:116.4,latitude:39.909};useRadius.value=true")
 await lookup()
 await run('searchMap()')
 assert.equal(run('displayedMapRows.value[0].distance'),'<50m')
 await run('refreshLocation(true)')
 assert.equal(run('displayedMapRows.value[0].distance'),'<50m')
 assert.match(run('mapSummary.value'),/距选点由近到远/)
 run('selectPoi(displayedMapRows.value[0].candidate)')
 assert.equal(run('detailDistance.value'),'距选点 <50m · 距我 1km')
 assert.equal(maps.length,3)
})
test('附近定位被拒后仍可按地区查询，不重复请求定位，不把地区结果误标为附近',async()=>{
 const {run,lookup,hits,candidate,ctx,maps,companies}=searchResultsFixture()
 companies.push({name:'已有饭店',state:'PUBLIC',storeId:'20',poiId:'other',address:'一街',location:null})
 let locationRequests=0
 ctx.locateForMapSearch=async()=>{locationRequests++;throw new Error('定位未授权')}
 hits.push(candidate(30))
 await lookup()
 await run('searchNearby()')
 assert.equal(maps.length,0)
 assert.equal(run('mapSelected.value && browseRows.value.length==0'),true)
 assert.equal(run('canSearchMap.value && showSearchActions.value && canManual.value'),true)
 assert.match(run('searchHint.value'),/按地区/)
 await run('searchMap()')
 assert.equal(locationRequests,1)
 assert.equal(maps.length,1)
 assert.equal(maps[0][2],null)
 assert.equal(run('mapSelected.value && !mapNearby.value && mapError.value.length==0'),true)
 assert.equal(run('displayedMapRows.value[0].distance'),'')
 assert.match(run('mapSummary.value'),/未获取位置/)
})
test('饭店在附近无结果才补查一次餐厅，保留相同区域中心半径和真票据，去掉仅地址匹配与公司已有店',async()=>{
 const {run,lookup,candidate,maps,ctx}=searchResultsFixture()
 const hit=candidate(2)
 hit.poi.name='天坛餐厅';hit.poi.ticket='original-signed-ticket'
 const existing={...candidate(1),state:'PUBLIC',storeId:'123',action:'查看并认领'}
 existing.poi.name='公海餐厅'
 const other=candidate(9);other.poi.name='某某球馆';other.poi.address='餐厅东侧'
 ctx.intakeDiscover=async(...args)=>{maps.push(args);return args[0]==='饭店'?[]:[hit,other,existing]}
 await lookup();await run('searchNearby()')
 assert.deepEqual(maps.map(args=>args[0]),['饭店','餐厅'])
 assert.deepEqual(maps[0].slice(1),maps[1].slice(1))
 assert.equal(run('displayedMapRows.value.length'),1)
 assert.equal(run('displayedMapRows.value[0].candidate.poi.ticket'),'original-signed-ticket')
 assert.equal(run('mapTerm.value'),'饭店')
 assert.match(run('mapSummary.value'),/已补搜“餐厅”/)
 run('refreshVisibleList()');await new Promise(resolve=>setImmediate(resolve))
 assert.equal(maps.length,2)
})
test('附近补查不放宽品牌、不绕过故障和限额，过期搜索回包不能触发补查',async()=>{
 for(const term of ['云杉饭店','小铁台球','饭店']){
  const {run,lookup,maps,ctx}=searchResultsFixture()
  run("keyword.value='"+term+"'")
  ctx.intakeDiscover=async(...args)=>{maps.push(args);if(term==='饭店')throw new Error('AMAP_DAILY_LIMIT');return []}
  await lookup();await run('searchNearby()')
  assert.equal(maps.length,1)
 }
 const {run,lookup,ctx,maps}=searchResultsFixture()
 let done
 ctx.intakeDiscover=(...args)=>{maps.push(args);return new Promise(r=>{done=r})}
 await lookup();const req=run('searchNearby()');await new Promise(r=>setImmediate(r))
 run("keyword.value='新词'");await lookup();done([]);await req
 assert.equal(maps.length,1)
 assert.equal(run('mapDone.value'),false)
})
test('补搜避开连续请求的时间窗口，等待期间离开页面、换账号或改词都不再触发地图请求',async()=>{
 for (const change of ['visible=false',"keyword.value='别的词'","crmOwner=()=>'another'","clearMap()"]) {
  const {run,lookup,ctx,maps}=searchResultsFixture()
  let resume
  ctx.setTimeout=(cb,ms)=>{assert.ok(ms>=1000);resume=cb}
  await lookup()
  const request=run('searchNearby()')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(maps.length,1)
  assert.equal(run('mapBusy.value'),true)
  run(change);resume();await request
  assert.equal(maps.length,1)
 }
})
test('系统近期定位只用于找店，超过30秒注明采样时间，地区找店仍不向地图提供定位',async()=>{
 const {run,lookup,hits,candidate,ctx,maps}=searchResultsFixture()
 hits.push(candidate(2),candidate(1))
 ctx.recentSearchCenter=()=>({longitude:116.4,latitude:39.9,observedAt:Date.now()-65000})
 await lookup();await run('searchMap()')
 assert.equal(maps[0][2],null)
 assert.match(run('mapSummary.value'),/按\d\d:\d\d定位/)
 assert.equal(run('displayedMapRows.value[0].distance'),'110m')
 assert.equal(run('nearCurrent.value'),null)
 await run('refreshLocation(true)')
 assert.equal(run('displayedMapRows.value[0].distance'),'110m')
 assert.equal(maps.length,1)
})
test('重新搜索时刷新已过时的距离，名录定时刷新不发地图或新定位请求',async()=>{
 const {run,lookup,hits,candidate,ctx,maps}=searchResultsFixture()
 let updates=0
 ctx.customerNearbyLocation=async()=>({gpsLongitude:116.394,gpsLatitude:39.899,gcjLongitude:116.4,gcjLatitude:39.9+(updates++)/1000})
 hits.push(candidate(1))
 await lookup()
 await run('refreshLocation(false)')
 await lookup()
 assert.equal(updates,1)
 run('distanceUpdatedAt=Date.now()-60000; refreshVisibleList()')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(maps.length,0)
 assert.equal(updates,1)
 await run('searchMap()')
 assert.equal(maps.length,1)
 assert.equal(updates,2)
 assert.equal(run('displayedMapRows.value[0].distance'),'<50m')
 run('distanceUpdatedAt=Date.now()-60000')
 await lookup()
 assert.equal(updates,3)
 assert.equal(maps.length,1)
})
test('地图只列可新增或待核实的外部门店，未加载到名录首页的远端查重结果也不能显示认领',async()=>{
 const {run,lookup,candidate,maps,hits,companies,ctx}=searchResultsFixture()
 companies.push({name:'另一家饭店',address:'一街',area:'110101',storeId:'1',state:'PUBLIC',poiId:'',location:null})
 const existing=['PUBLIC','MINE','HELD','UNAVAILABLE'].map((state,i)=>({...candidate(i+3),state,storeId:i<2?'s'+i:'',action:'查看并认领'}))
 hits.push(...existing,{...candidate(8),state:'NEW',storeId:'old'},{...candidate(9),state:'REVIEW',action:'核实是否同店'},candidate(2,'AMAP'))
 await lookup()
 await run('refreshLocation(true)')
 let respond
 ctx.intakeDiscover=async(...args)=>{maps.push(args);return new Promise(resolve=>{respond=resolve})}
 const request=run('searchMap()')
 assert.equal(run('mapSelected.value && mapBusy.value && browseRows.value.length==0'),true)
 respond(hits.slice());await request
 assert.equal(run("displayedMapRows.value.map(r=>r.candidate.action).join(',')"),'加入公海,核实是否同店')
 assert.match(run('mapSummary.value'),/由近到远/)
 ctx.known=existing[0]
 run('selectPoi(known)')
 assert.equal(run('detailPoi.value'),null)
 run('preferMap.value=false')
 assert.equal(run('browseRows.value[0].id'),'1')
 assert.equal(run('displayedMapRows.value.length'),0)
 run('preferMap.value=true')
 assert.equal(maps.length,1)
 const retry=run('searchNearby()')
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(run('displayedMapRows.value.length'),0)
 respond(existing);await retry
 assert.equal(run('mapSelected.value && !hasMapMatches.value && browseRows.value.length==0'),true)
 assert.equal(run('showMapResults.value && canManual.value'),true)
 assert.match(run('mapSummary.value'),/不可新增/)
 run('preferMap.value=false')
 assert.equal(run('browseRows.value.length'),1)
 assert.match(run('mapSummary.value'),/店名优先 · 同等匹配按距离/)
 assert.equal(maps.length,2)
})
test('已经在名录、区域为空和定位不可用的查店状态可以区分',async()=>{
 const {run,lookup,hits,companies,candidate,ctx}=searchResultsFixture()
 const item=candidate(1)
 companies.push({...item.poi,state:'PUBLIC',storeId:'1',poiId:''})
 hits.push(item)
 await lookup();await run('searchMap()')
 assert.equal(run('mapSelected.value && !combinedEmpty.value && !hasMapMatches.value'),true)
 assert.equal(run('browseRows.value.length'),0)
 assert.match(run('mapSummary.value'),/已收录/)
 hits.length=0
 await lookup();await run('searchMap()')
 assert.match(run('mapSummary.value'),/未找到匹配门店/)
 companies.length=0
 await lookup();await run('searchMap()')
 assert.equal(run('combinedEmpty.value && canManual.value && canSearchNearby.value'),true)
 hits.push(candidate(2))
 ctx.customerNearbyLocation=async()=>{throw new Error('定位暂不可用')}
 await lookup();await run('refreshLocation(true)');await run('searchMap()')
 assert.equal(run('displayedMapRows.value[0].distance'),'')
 assert.match(run('mapSummary.value'),/未获取位置/)
 assert.equal(run('mapSelected.value && canManual.value'),true)
})
test('全部门店兼容无坐标的旧回复，仅可进详情的档案显示有效同区坐标',async()=>{
 const f=fixture()
 const location={areaCode:poi.areaCode,longitude:120.11,latitude:30.21,coordinateSystem:'WGS84'}
 const row={...poi,state:'PUBLIC',storeId:'123',location}
 f.respond(()=>({data:[row,{...row,state:'MINE',location:{...location,coordinateSystem:'GCJ02'}},
  {...row,location:null},{...row,location:undefined},{...row,location:{...location,areaCode:'110000'}},
  {...row,location:{...location,coordinateSystem:'BD09'}},{...row,location:{...location,longitude:200}},
  {...row,location:{...location,longitude:0,latitude:0}},{...row,storeId:''},{...row,state:'HELD'},{...row,state:'PENDING'}]}))
 const hits=await f.api.intakeCompanySearch('饭店','330000',1,true)
 assert.equal(hits.length,11)
 assert.equal(hits[0].location.coordinateSystem,'WGS84')
 assert.equal(hits[1].location.coordinateSystem,'GCJ02')
 assert.ok(hits.slice(2).every(m=>m.location===null))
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
 let pending=f.api.intakeDevicePoint();f.gps[0]({longitude:120.1,latitude:30.2,coordinateSystem:'WGS84',accuracy:15,requestedAt:Date.now(),observedAt:Date.now()});assert.equal((await pending).longitude,120.105);assert.match(f.calls[0][0],/coordinateSystem=WGS84/)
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

test('a report searches its written name in its selected district only on request, even with an existing map pin', async () => {
 const source = fs.readFileSync(path.join(__dirname,'../app/components/intake-location-picker/intake-location-picker.uvue'),'utf8')
 const script = source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm,'')
 const calls = [], start = []
 const ctx = {defineProps:()=>({storeName:'瑞盖成都分公司',area:'510108',initial:{longitude:116,latitude:39}}),
   defineEmits:()=>()=>{},ref:value=>({value}),crmOwner:()=>'owner',
   intakeDiscover:async(...args)=>{calls.push(args);return []},onMounted:fn=>start.push(fn),onUnmounted(){}}
 vm.createContext(ctx)
 vm.runInContext(ts.transpile(script,{target:ts.ScriptTarget.ES2022}),ctx)
 start[0]()
 await new Promise(resolve=>setImmediate(resolve))
 assert.equal(calls.length,0)
 await vm.runInContext('search()',ctx)
 assert.deepEqual(calls[0].slice(0,3),['瑞盖成都分公司','510108',null])
 const f=fixture()
 f.respond(()=>({data:{items:[],coordinateSystem:'GCJ02'}}))
 await f.api.intakeDiscover(...calls[0])
 assert.doesNotMatch(f.calls[0][0],/longitude|latitude|radiusMeters/)
})

test('nearby search converts a device fix locally without requesting an address', async()=>{
 const f=fixture()
 function request(override={}){
   const pending=f.api.intakeDevicePoint(false)
   const now=Date.now()
   f.gps.at(-1)({longitude:120.1,latitude:30.2,coordinateSystem:'WGS84',accuracy:15,requestedAt:now,observedAt:now,...override})
   return pending
 }
 const origin=await request()
 assert.deepEqual([origin.longitude,origin.latitude,origin.address,origin.area],[120.104803,30.197725,'',''])
 await assert.rejects(request({accuracy:201}),/精度不足/)
 await assert.rejects(request({coordinateSystem:'GCJ02'}),/坐标系无效/)
 await assert.rejects(request({longitude:0,latitude:0}),/坐标无效/)
 await assert.rejects(request({observedAt:Date.now()-35000}),/已过期/)
 assert.equal(f.calls.length,0)
})
test('逆查仅在后端启用待审且返回 503 时保留真实坐标，禁止伪造地址和地区',async()=>{
 const f=fixture()
 for (const enabled of [null,false,'true',true]) {
   f.respond(()=>({data:{areas:[],pendingLocationReviewEnabled:enabled}}))
   assert.equal((await f.api.intakeContext()).pendingLocationReviewEnabled,enabled === true)
 }
 const apiError = status => { throw new Error('服务暂时不可用（'+status+'），请稍后重试。') }
 for (const code of [400,401,403,409,500]) {
   f.respond(()=>apiError(code))
   await assert.rejects(f.api.intakeResolve(120.1,30.2,'GCJ02',true))
 }
 f.respond(()=>apiError(503))
 await assert.rejects(f.api.intakeResolve(120.1,30.2,'GCJ02'))
 await assert.rejects(f.api.intakeResolve(120.1,30.2,'OTHER',true))
 await assert.rejects(f.api.intakeResolve(0,0,'GCJ02',true))
 const pin=await f.api.intakeResolve(120.1,30.2,'GCJ02',true)
 assert.deepEqual({...pin},{longitude:120.1,latitude:30.2,area:'',address:'',locationPending:true})
 const fromGps = (overrides={})=>{
   const promise=f.api.intakeDevicePoint(true,true)
   const now=Date.now()
   f.gps.at(-1)({longitude:120.1,latitude:30.2,coordinateSystem:'WGS84',accuracy:15,requestedAt:now,observedAt:now,...overrides})
   return promise
 }
 assert.deepEqual({...await fromGps()},{longitude:120.104803,latitude:30.197725,area:'',address:'',locationPending:true})
 await assert.rejects(fromGps({accuracy:201}),/精度不足/)
 await assert.rejects(fromGps({observedAt:Date.now()-35000}),/已过期/)
 f.respond(()=>({data:{status:'RESOLVED',amapLongitude:120.1,amapLatitude:30.2,adcode:'330105',formattedAddress:'门牌'}}))
 assert.deepEqual({...await f.api.intakeResolve(120.1,30.2,'GCJ02',true)},{longitude:120.1,latitude:30.2,area:'330105',address:'门牌'})
})
function leadPage(f){
 const source=fs.readFileSync(path.join(__dirname,'../app/pages/store-lead/store-lead.uvue'),'utf8')
 const script=source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm,'')
 const ctx={...f.api,ref:value=>({value}),computed:get=>({get value(){return get()}}),
   crmOwner:()=>'tenant:user',crmMessage:error=>error.message,hasPermission:()=>true,
   uni:{setNavigationBarTitle(){},showToast(){}},onLoad(){},onUnload(){},onBackPress(){},watch(){},removeDownloadedFile(){}}
 vm.createContext(ctx)
 const run=code=>vm.runInContext(code,ctx)
 run(ts.transpile(script,{target:ts.ScriptTarget.ES2022}))
 run("account=crmOwner(); name.value='小铁台球'; type.value='POI_080113'")
 return {run,ctx}
}
test('待审提报必须明确选择授权区县，保留手填地址及照片要求，旧版关闭入口',async()=>{
 const f=fixture()
 const {run,ctx}=leadPage(f)
 const areas=[{code:'330000',name:'浙江省',level:'PROVINCE'},
   {code:'330100',name:'杭州市',parentCode:'330000',level:'PREFECTURE'},
   {code:'330105',name:'拱墅区',parentCode:'330100',level:'COUNTY'},
   {code:'441900',name:'东莞市',level:'PREFECTURE'}]
 let enabled=false
 f.respond(path=>{
   if(path.endsWith('/context'))return {data:{areas,pendingLocationReviewEnabled:enabled}}
   if(path.endsWith('/types'))return {data:[{dictionaryItemCode:'POI_080113',dictionaryItemName:'球馆'}]}
   return {...lead,locationPending:true,hasStorefrontPhoto:true}
 })
 await run('load()')
 run("openChoice('area'); choose({code:'330105'})")
 assert.equal(run('allowPending.value'),false)
 enabled=true
 run("selectedArea.value=''")
 await run('load()')
 assert.equal(run('allowPending.value'),false)
 for (const code of ['330000','330100','000000']) {
   run("area.value=selectedArea.value='"+code+"'")
   assert.equal(run('allowPending.value'),false)
 }
 run("openChoice('area'); choose({code:'441900'})")
 assert.equal(run('allowPending.value'),true)
 run("openChoice('area'); choose({code:'330105'}); picked({longitude:120.1,latitude:30.2,locationPending:true,area:'',address:''})")
 assert.equal(run('area.value'),'330105')
 assert.equal(run('pointLabel.value'),'120.100000, 30.200000')
 await run('submit()')
 assert.match(run('error.value'),/详细地址/)
 await run("address.value='测试路 49 号'; submit()")
 assert.match(run('error.value'),/门头照片/)
 ctx.hasPermission=()=>false
 await run("photoPath.value='photo.jpg'; submit()")
 ctx.hasPermission=()=>true
 await run("areas.value=[]; submit()")
 assert.equal(f.calls.filter(call=>call[0].includes('/leads')).length,0)
 await run('load()')
 await run('submit()')
 assert.equal(run('lead.value.locationPending'),true)
 const [path,file,body]=f.calls.at(-1)
 assert.equal(path,'/crm/stores/leads/with-photo')
 assert.equal(file,'photo.jpg')
 assert.deepEqual(JSON.parse(body.command),{name:'小铁台球',address:'测试路 49 号',areaCode:'330105',longitude:120.1,latitude:30.2,
   coordinateSystem:'GCJ02',amapPoiId:null,locationPending:true,storeTypeCode:'POI_080113',publicPhone:null,requestId:'1'})
})
test('新建和退回提报中的两家地图原始候选都能直入公海，不改动原提报',()=>{
 for(const provider of ['AMAP','TIANDITU']) for(const previous of ['', 'REJECTED','PENDING_REVIEW','APPROVED']){
  const f=fixture(),{run,ctx}=leadPage(f)
  ctx.testLead=previous?{id:'78',status:previous}:null
  ctx.row={poi:{...poi,provider,ticket:'signed'},state:'NEW'}
  run("ready.value=true; picking.value=true; editing.value=true; lead.value=testLead; id.value=testLead?.id??''")
  run("openCandidate({...row,state:'HELD'});openCandidate({...row,poi:{...row.poi,ticket:''}})")
  assert.equal(run('candidate.value'),null)
  run("openCandidate(row)")
  const allowed=previous==''||previous=='REJECTED'
  assert.equal(run("candidate.value?.poi.provider"),allowed?provider:undefined)
  assert.equal(run('picking.value'),!allowed)
  assert.equal(run('lead.value?.status'),previous||undefined)
  assert.equal(f.calls.length,0)
 }
})

test('退回重提保留待审标识，手动表单选点后仍需审核，不携带外部身份',async()=>{
 const f=fixture(),{run}=leadPage(f)
 f.respond(path=>path.endsWith('/with-photo') ? {...lead,hasStorefrontPhoto:true} : {data:{...lead,locationPending:true}})
 run("ready.value=true; pendingLocationReviewEnabled.value=true; areas.value=[{code:'330105',level:'COUNTY'}]; area.value='330105'; address.value='详细门牌'; id.value='22'; lead.value={id:'22',area:'330105',status:'REJECTED',coordinateSystem:'GCJ02',locationPending:true,longitude:120.1,latitude:30.2,revision:4}")
 await run('edit()')
 assert.equal(run('point.value.locationPending'),true)
 await run("photoPath.value='a.jpg'; submit()")
 const resubmit=JSON.parse(f.calls.at(-1)[2].command)
 assert.equal(resubmit.revision,4)
 assert.equal(resubmit.proposal.locationPending,true)
 assert.equal(resubmit.proposal.address,'详细门牌')
 run("lead.value.status='REJECTED'")
 await run('edit()')
 await run("photoPath.value='b.jpg'; picked({longitude:120.11,latitude:30.21,area:'330105',address:'地图门牌'}); submit()")
 const verified=JSON.parse(f.calls.at(-1)[2].command)
 assert.equal(verified.proposal.locationPending,true)
 assert.equal(verified.proposal.amapPoiId,null)
 assert.equal(verified.proposal.longitude,120.11)
 assert.equal(run('lead.value.locationPending'),false)
})
test('nearby-only picker uses GCJ02 pin coordinates without reverse geocoding or accepting a missing fix',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../app/components/intake-location-picker/intake-location-picker.uvue'),'utf8')
 const script=source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm,'')
 const saved=[],flags=[]
 let mount
 const ctx={defineProps:()=>({area:'',initial:null,nearbyOnly:true}),clearTimeout,
   defineEmits:()=>(event,p)=>saved.push([event,p]),ref:value=>({value}),crmOwner:()=>'qa',
   locateForMapSearch:async (current,recent,offerIndoor)=>{
     assert.equal(current(),true)
     flags.push([recent,offerIndoor])
     return {longitude:120,latitude:30,observedAt:Date.now()-(recent?10000:0)}
   },
   onMounted(fn){mount=fn},onUnmounted(){}}
 vm.createContext(ctx)
 const run=code=>vm.runInContext(code,ctx)
 run(ts.transpile(script,{target:ts.ScriptTarget.ES2022}))
 mount();await new Promise(resolve=>setImmediate(resolve))
 assert.deepEqual(flags,[[true,false]])
 assert.equal(run('recentPin.value'),true)
 assert.equal(run('point.value.longitude'),120)
 await run('locatePoint(false)')
 assert.deepEqual(flags,[[true,false],[false,true]])
 assert.equal(run('recentPin.value'),false)
 run('pick(0,0);confirm();pick(NaN,30);confirm()')
 assert.equal(saved.length,0)
 run('pick(116.41,39.91);confirm()')
 assert.deepEqual(JSON.parse(JSON.stringify(saved)),[['selected',{longitude:116.41,latitude:39.91,area:'',address:''}]])
})
test('地图拖动不反查，确认时只查最终点，淘汰旧结果并允许失败重试',async()=>{
 const source=fs.readFileSync(path.join(__dirname,'../app/components/intake-location-picker/intake-location-picker.uvue'),'utf8')
 const script=source.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm,'')
 const saved=[],pending=[]
 let unmount
 const ctx={defineProps:()=>({area:'110101',storeName:'金源',initial:{longitude:116.4,latitude:39.9,address:'原门牌'}}),
   defineEmits:()=>(event,p)=>saved.push([event,p]),ref:value=>({value}),crmOwner:()=>'qa',crmMessage:e=>e.message,
   intakeResolve:(longitude,latitude)=>new Promise((resolve,reject)=>pending.push({done:address=>resolve({longitude,latitude,address,area:'110101'}),reject})),
   onMounted(){},onUnmounted(fn){unmount=fn}}
 vm.createContext(ctx)
 const run=code=>vm.runInContext(code,ctx)
 run(ts.transpile(script,{target:ts.ScriptTarget.ES2022}))
 const tick=()=>new Promise(resolve=>setImmediate(resolve))
 run('setMoving(true); confirm()')
 assert.equal(saved.length,0)
 run('setMoving(false); pick(116.4,39.9); pick(116.41,39.91); pick(116.42,39.91)')
 await tick()
 assert.equal(pending.length,0)
 run('confirm();confirm()')
 assert.equal(pending.length,1)
 run('setMoving(true); pick(116.43,39.92); setMoving(false); confirm()')
 pending[0].done('旧门牌'); pending[1].reject(new Error('服务暂不可用')); await tick()
 assert.equal(saved.length,0)
 assert.equal(run('needsAddress.value'),true)
 run('confirm()')
 pending[2].done('新门牌');await tick()
 assert.deepEqual(saved,[['selected',{longitude:116.43,latitude:39.92,address:'新门牌',area:'110101'}]])
 run('pick(116.44,39.93);confirm()');unmount()
 pending[3].done('关闭后的回调');await tick()
 assert.equal(saved.length,1)
})

test('地图日限额、短时限流与一般 503 明确区分，不回显第三方消息',()=>{
 const source=fs.readFileSync(path.join(__dirname,'../app/services/api.uts'),'utf8')
 const api={}
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports:api,require:()=>({})})
 const error=(reason,field='amap',status=503)=>api.apiResponseErrorMessage('SERVICE_UNAVAILABLE',status,object({message:'sensitive',details:[{field,reason}]}))
 assert.match(error('AMAP_DAILY_LIMIT'),/额度受限/)
 assert.doesNotMatch(error('AMAP_DAILY_LIMIT'),/明日|明天/)
 assert.match(error('AMAP_ACCOUNT_BLOCKED'),/暂停/)
 assert.match(error('AMAP_BUDGET_LIMIT'),/系统预算/)
 const both=api.apiResponseErrorMessage('SERVICE_UNAVAILABLE',503,object({message:'sensitive',details:[
   {field:'amap',reason:'AMAP_DAILY_LIMIT'}, {field:'tianditu',reason:'TIANDITU_LIMIT'}]}))
 assert.match(both,/高德和天地图.*手动新增/)
 assert.doesNotMatch(both,/sensitive|后重试|明日/)
 assert.match(error('AMAP_RATE_LIMIT'),/繁忙/)
 assert.match(error('AMAP_DAILY_LIMIT','other'),/503/)
 assert.doesNotMatch(error('AMAP_DAILY_LIMIT','amap',403),/额度受限/)
 assert.equal(error('OTHER'),api.apiErrorMessage('',503))
})

test('returning from store detail refreshes directory ownership without firing another AMap call, and pool-poi-detail emits close on success', async () => {
 const listSource=fs.readFileSync(path.join(__dirname,'../app/pages/customer-list/customer-list.uvue'),'utf8')
 const listScript=listSource.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm,'')
 let dirState='PUBLIC', dirCalls=0, mapCalls=0, showHook, hideHook
 const ctx={ ref:v=>({value:v}), computed:g=>({get value(){return g()}}),
   apiErrorMessage:c=>c, crmToday:()=>'2026-12-30', crmOwner:()=>'owner', hasPermission:()=>true,
   session:{authenticated:true}, appEnvironment:{environment:'test'},
   crmPublicAreas:async()=>[], crmAreaChildren:()=>[], crmMessage:e=>e.message,
   customerNearbyOriginSnapshot:()=>null, customerNearbySnapshot:()=>null, customerNearbyLocation:async()=>null, recentSearchCenter:()=>null,customerNearbyVisitLocation:()=>null, customerStoreRow:s=>s,
   intakeCompanySearch:async()=>{ dirCalls++; return [{storeId:'100',poiId:'P1',state:dirState,name:'星光台球',area:'110101',address:'一街1号',label:dirState}] },
   intakeDiscover:async()=>{ mapCalls++; return [{state:'NEW',poi:{id:'P2',name:'星光新店',area:'110101',address:'二街2号'},label:'新店',action:'加入公海'}] },
   locateForMapSearch:async()=>({longitude:116.4,latitude:39.9,observedAt:Date.now()}),
   intakeAction:s=>s, intakeManual:()=>{}, openIntakeStore:()=>{},
   crmList:async()=>({items:[],total:0,cursor:''}), crmListSnapshot:()=>null,
   uni:{showToast:()=>{}}, onLoad(){}, onShow(fn){showHook=fn}, onHide(fn){hideHook=fn}, onBackPress(){}, onUnload(){}, watch(){},
   setInterval:()=>1, clearInterval:()=>{}
 }
 vm.createContext(ctx)
 vm.runInContext(ts.transpile(listScript,{target:ts.ScriptTarget.ES2022}),ctx)
 const run=s=>vm.runInContext(s,ctx), tick=()=>new Promise(r=>setImmediate(r))
 run("kind.value='PUBLIC'")
 showHook()
 run("county.value='110101';keyword.value='星光'; submitSearch()")
 await tick()
 await run('searchMap()')
 assert.equal(dirCalls,1); assert.equal(mapCalls,1)
 assert.equal(run('companyRows.value[0].state'),'PUBLIC')
 // 模拟跳转到详情认领后返回：onHide -> 服务端变更为 MINE -> onShow
 hideHook()
 dirState='MINE'
 showHook()
 await tick()
 assert.equal(dirCalls,2); assert.equal(mapCalls,1)
 assert.equal(run('companyRows.value[0].state'),'MINE')
 assert.equal(run('visibleMapRows.value.length'),1)
 // 30s 定时刷新也只更新全部门店，不增加高德调用
 run('refreshVisibleList()')
 await tick()
 assert.equal(dirCalls,3); assert.equal(mapCalls,1)

 // 验证 pool-poi-detail 准入成功后先解除 busy 并发出 changed + close
 const poiSource=fs.readFileSync(path.join(__dirname,'../app/components/pool-poi-detail/pool-poi-detail.uvue'),'utf8')
 const poiScript=poiSource.match(/<script setup lang="uts">([\s\S]*?)<\/script>/)[1].replace(/^import .*$/gm,'')
 const events=[]
 const pCtx={
   defineProps:()=>({item:{state:'NEW',poi:{id:'P2',name:'星光新店',area:'110101',address:'二街2号',type:'',phone:'',longitude:116.4,latitude:39.9},label:'新店',action:'加入公海',distance:''},areas:[],directoryReady:true,directoryError:''}),
   defineEmits:()=>(ev,val)=>events.push(val===undefined?ev:[ev,val]),
   ref:v=>({value:v}), computed:g=>({get value(){return g()}}),
   apiErrorMessage:c=>c, hasPermission:()=>true, crmOwner:()=>'owner', crmMessage:e=>e.message,
   intakeTypes:async()=>[], intakeAdmit:async()=>'200', openIntakeStore:()=>{},
   uni:{showToast:()=>{}}, onMounted(){}, onUnmounted(){}
 }
 vm.createContext(pCtx)
 vm.runInContext(ts.transpile(poiScript,{target:ts.ScriptTarget.ES2022}),pCtx)
 await vm.runInContext('admit()',pCtx)
 assert.ok(events.includes('changed'))
 assert.ok(events.includes('close'))
})

test('跨地图搜到已有档案时保留原建档来源，明确标注这次匹配的地图',()=>{
 const f=fixture()
 const row={poi:{...poi,provider:'TIANDITU'},state:'PUBLIC',storeId:'46'}
 const found=f.api.parseIntakeCandidate(object({...row,creationSource:'MANUAL'}))
 assert.equal(found.creationSource,'MANUAL')
 assert.equal(found.poi.provider,'TIANDITU')
 assert.match(found.label,/天地图匹配/)
 assert.equal(f.api.parseIntakeCandidate(object(row)).creationSource,'UNKNOWN')
 const same=f.api.parseIntakeCandidate(object({...row,creationSource:'TIANDITU'}))
 assert.doesNotMatch(same.label,/地图匹配/)
 const fresh=f.api.parseIntakeCandidate(object({poi:row.poi,state:'NEW'}))
 assert.equal(fresh.creationSource,'')
 assert.equal(fresh.action,'加入公海')
})

test('高德与天地图只提交签发的候选回执，入库不走手动提报或高德详情',async()=>{
 for (const provider of ['AMAP','TIANDITU']) {
   const f=fixture()
   f.respond(path=>path.includes('/discover?')?{data:{coordinateSystem:'GCJ02',items:[{state:'NEW',poi:{...poi,provider,ticket:'ticket-'+provider}}]}}:{data:{storeId:'42'}})
   const hit=(await f.api.intakeDiscover('门店','330105',null,3000))[0]
   assert.equal(hit.poi.provider,provider)
   assert.equal(hit.action,'加入公海')
   assert.equal(await f.api.intakeAdmit(hit.poi.id,hit.poi.ticket,hit.poi.provider),'42')
   assert.equal(f.calls.length,2)
   assert.equal(f.calls[1][0],'/crm/stores/intake/map')
   assert.deepEqual({...f.calls[1][2]},{ticket:'ticket-'+provider})
   await assert.rejects(f.api.intakeAdmit('T01','','TIANDITU'),/重新搜索/)
   assert.equal(f.calls.length,2)
   assert.throws(()=>f.api.parseIntakePoi(object({...poi,provider:'future'})),/来源/)
 }
})
test('全部门店使用建档来源，后补高德标识不能覆盖手动或天地图来源',async()=>{
 const f=fixture()
 f.respond(()=>({data:['MANUAL','TIANDITU','AMAP',null].map(creationSource=>({...poi,poiId:'B1',creationSource,state:'PUBLIC',storeId:'12'}))}))
 const hits=await f.api.intakeCompanySearch('门店','330105',1,true)
 assert.equal(hits.map(r=>r.creationSource).join(','),'MANUAL,TIANDITU,AMAP,UNKNOWN')
})
test('两家地图都不可用时，手动新增仅凭授权地区、现场定位、地址及照片提交人工审核',async()=>{
 const f=fixture()
 const {run}=leadPage(f)
 run("ready.value=true; pendingLocationReviewEnabled.value=true; areas.value=[{code:'330105',level:'COUNTY'}]; area.value=selectedArea.value='330105'; address.value='文一路十号'; photoPath.value='photo.jpg'")
 const fix=run('useDevice()')
 assert.equal(run('locating.value'),true)
 await run('useDevice()')
 assert.equal(f.gps.length,1)
 const now=Date.now()
 f.gps[0]({longitude:120.1,latitude:30.2,accuracy:16,requestedAt:now,observedAt:now,coordinateSystem:'WGS84'})
 await fix
 assert.equal(f.calls.length,0)
 assert.equal(run('point.value.locationPending'),true)
 assert.equal(run('address.value'),'文一路十号')
 f.respond(()=>({...lead,locationPending:true}))
 await run('submit()')
 assert.equal(f.calls.length,1)
 assert.equal(f.calls[0][0],'/crm/stores/leads/with-photo')
 const form=JSON.parse(f.calls[0][2].command)
 assert.equal(form.amapPoiId,null)
 assert.equal(form.locationPending,true)
 assert.equal(form.longitude,coordinates.gpsToMapPoint(120.1,30.2).longitude)
})

function matchingProposal() {
 const f=fixture(), {run,ctx}=leadPage(f)
 let timeout
 ctx.setTimeout=(callback,ms)=>{assert.equal(ms,6500); timeout=callback;return 1}
 ctx.clearTimeout=()=>{timeout=null}
 run("ready.value=similarEnabled.value=pendingLocationReviewEnabled.value=true; areas.value=[{code:'330105',level:'COUNTY'},{code:'330106',level:'COUNTY'}]; area.value=selectedArea.value='330105'; name.value=' 星球台球俱乐部 '; address.value='测试路6号'; point.value={longitude:120.1,latitude:30.2,locationPending:true}; photoPath.value='kept.jpg'")
 return {f,run,ctx,expire:()=>timeout?.()}
}
const settleProposals=()=>new Promise(resolve=>setImmediate(resolve))
const publicProposal={...poi,storeId:'123',name:'星球',state:'PUBLIC',creationSource:'MANUAL'}
const mapProposal={state:'NEW',poi:{...poi,id:'T_5',name:'星球俱乐部',provider:'TIANDITU',ticket:'signed'}}
test('填写完整店名和区县后才查重，公海优先、同一档案只展示一次，选择地图原始门店走确认',async()=>{
 const {f,run}=matchingProposal()
 f.respond(path=>path.includes('/similar-map?')?{data:{coordinateSystem:'GCJ02',items:[
    {state:'PUBLIC',storeId:'123',poi},mapProposal,{state:'NEW',poi:{...poi,areaCode:'330106',ticket:'wrong'}},
    {state:'NEW',poi} ]}}:{data:[publicProposal,{...publicProposal,areaCode:'330106'}, {...publicProposal,state:'MINE'}]})
 run("startName();checkMatches();name.value=' 星球台球俱乐部 '; checkMatches()")
 assert.equal(f.calls.length,0)
 run('finishName();finishName();checkMatches()')
 await settleProposals()
 assert.equal(f.calls.length,2)
 for(const [path] of f.calls)assert.match(decodeURIComponent(path),/similar(-map)?\?name=星球台球俱乐部&areaCode=330105$/)
 assert.equal(run('similarCount.value'),2)
 assert.equal(run('needsMatchDecision.value'),true)
 run('visitSimilar(publicPreview.value[0])')
 assert.match(f.navigation[0].url,/id=123&source=PUBLIC/)
 run('inspectSimilar(mapPreview.value[0])')
 assert.equal(run('candidate.value.poi.ticket'),'signed')
 assert.equal(run('photoPath.value'),'kept.jpg')
 assert.equal(f.calls.length,2)
})
test('相似候选未确认不能提报，点都不是后只按手填原文和门头照送人工审核',async()=>{
 const {f,run}=matchingProposal()
 f.respond(path=>path.includes('/similar-map?')?{data:{coordinateSystem:'GCJ02',items:[mapProposal]}}:
   path.includes('/similar?')?{data:[publicProposal]}:{...lead,locationPending:true,hasStorefrontPhoto:true})
 await run('submit()'); await settleProposals()
 await run('submit()')
 assert.equal(f.calls.length,2)
 run('declineMatches()')
 assert.equal(run('needsMatchDecision.value'),false)
 run("name.value='星球台球（万达店）';checkMatches()")
 await settleProposals()
 assert.equal(run('needsMatchDecision.value'),true)
 run("declineMatches();address.value='测试路7号';checkMatches()")
 assert.equal(f.calls.length,4)
 await run('submit()')
 const [url,file,payload]=f.calls.at(-1)
 assert.equal(url,'/crm/stores/leads/with-photo');assert.equal(file,'kept.jpg')
 const cmd=JSON.parse(payload.command)
 assert.equal(cmd.name,'星球台球（万达店）');assert.equal(cmd.address,'测试路7号')
 assert.equal(cmd.amapPoiId,null);assert.equal(cmd.locationPending,true)
})
test('地图超时不丢公海结果，旧响应不覆盖已确认的提报，切账号后不开放原档案',async()=>{
 const {f,ctx,run,expire}=matchingProposal()
 let reply
 f.respond(path=>path.includes('/similar-map?')?new Promise(r=>{reply=r}):{data:[publicProposal]})
 run('checkMatches()'); await settleProposals()
 assert.equal(run('similarCount.value'),1);assert.equal(run('checkingMatches.value'),true)
 run('declineMatches()');assert.equal(run('similarDeclined.value'),false)
 expire()
 assert.equal(run('checkingMatches.value'),false);assert.match(run('similarMapError.value'),/手动提报/)
 run('declineMatches()')
 reply({data:{coordinateSystem:'GCJ02',items:[mapProposal]}}); await settleProposals()
 assert.equal(run('similarCount.value'),1);assert.equal(run('similarDeclined.value'),true)
 run('similarDeclined.value=false')
 ctx.crmOwner=()=> 'unrelated:user'
 run('visitSimilar(publicPreview.value[0])')
 assert.equal(f.navigation.length,0)
})
test('更换区县丢弃旧结果，公海和地图同时失败仍可提交人工，旧后端不请求新接口',async()=>{
 const {f,run}=matchingProposal()
 let old=[]
 f.respond(path=>{
  if(path.includes('areaCode=330105'))return new Promise(r=>old.push(r))
  if(path.includes('areaCode=330106'))throw new Error('超时')
  return {...lead,locationPending:true,hasStorefrontPhoto:true}
 })
 run("similarEnabled.value=false;checkMatches();similarEnabled.value=true;area.value=selectedArea.value='330100';checkMatches()")
 assert.equal(f.calls.length,0)
 run("area.value=selectedArea.value='330105';checkMatches();area.value=selectedArea.value='330106';checkMatches()")
 await settleProposals()
 assert.equal(run('localUnavailable.value'),true);assert.match(run('similarMapError.value'),/手动提报/)
 old[0]({data:[publicProposal]});old[1]({data:{coordinateSystem:'GCJ02',items:[mapProposal]}})
 await settleProposals()
 assert.equal(run('similarCount.value'),0)
 await run('submit()')
 assert.equal(f.calls.at(-1)[0],'/crm/stores/leads/with-photo')
})
