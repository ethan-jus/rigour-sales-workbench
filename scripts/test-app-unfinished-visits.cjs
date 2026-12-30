const test = require('node:test')
const assert = require('node:assert/strict')
const vm = require('node:vm')
const fs = require('node:fs')
const ts = require('typescript')
const source = fs.readFileSync('app/services/unfinished-visits.uts','utf8')
const code = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
const server = (captureId, extras={})=>({captureId,storeId:'987654321012345678',visitId:'123456789011122233',storeName:'公园店',
  checkedInAt:'2026-12-30T07:00:00Z',checkedOutAt:'2026-12-30T07:35:00Z',status:'CHECKED_OUT',resultSubmitted:false,...extras})
const draft = (capture, link='', day='current', ended=2000)=>({capture,server:link,visit:'123456789011122233',kit:{day,store:'987654321012345678',name:'公园店'},started:1000,ended})
function fixture(){
 const f={account:'sale',allowed:true,day:{id:'current',status:'ACTIVE'},local:[],remote:[],nav:[],requests:[]}
 const modules={
  './crm.uts':{crmOwner:()=>f.account,crmCall:async path=>{
    f.requests.push(path)
    if(f.onQuery) await f.onQuery()
    return {getArray:key=>key==='data'&&f.remote!=null?f.remote.map(x=>({getString:k=>x[k]??null,getBoolean:k=>x[k]??null})):null}
  }},
  './session.uts':{hasPermission:()=>f.allowed},
  './attendance.uts':{attendance:f},
  './offline-visit.uts':{localVisits:()=>f.local,openLocalVisit:d=>f.nav.push(d.capture)}
 }
 const ctx={exports:{},require:key=>modules[key],uni:{navigateTo:o=>f.nav.push(o.url)}}
 vm.runInNewContext(code,ctx)
 return Object.assign(f,ctx.exports)
}
test('current workday list deduplicates the same capture and keeps separate visits to the same store',async()=>{
 const f=fixture()
 f.remote=[server('in',{status:'CHECKED_IN',checkedOutAt:null}),server('out'),server('out')]
 f.local=[draft('in','in','current',0),draft('offline-x','out'),draft('offline-new'),draft('other','','yesterday'),draft('already','already')]
 const rows=await f.loadUnfinishedVisits('current')
 assert.deepEqual(f.requests,['/sales/work-days/current/unfinished-visits'])
 assert.deepEqual(Array.from(rows,r=>r.captureId),['in','offline-x','offline-new'])
 assert.deepEqual(Array.from(rows,r=>r.status),['CHECKED_IN','PENDING_SYNC','PENDING_SYNC'])
 rows.forEach(r=>f.openUnfinishedVisit(r))
 assert.deepEqual(f.nav,['/pages/crm-visit/crm-visit?store=987654321012345678&visit=123456789011122233&capture=in','offline-x','offline-new'])
})
test('no first-page cap, no coercion of CRM IDs and both legacy and result-saved visits can be resolved',async()=>{
 const f=fixture();f.remote=Array.from({length:51},(_,i)=>server(String(i)))
 f.remote.push(server('legacy',{visitId:null,storeId:null}),server('result',{status:'CHECKED_IN',resultSubmitted:true,checkedOutAt:null}))
 const rows=await f.loadUnfinishedVisits('current')
 assert.equal(rows.length,53)
 f.openUnfinishedVisit(rows[50]);f.openUnfinishedVisit(rows[51]);f.openUnfinishedVisit(rows[52])
 assert.deepEqual(f.nav,['/pages/crm-visit/crm-visit?store=987654321012345678&visit=123456789011122233&capture=50',
  '/pages/unfinished-action/unfinished-action?capture=legacy&day=current','/pages/unfinished-action/unfinished-action?capture=result&day=current'])
})
test('mapped drafts do not block after server acceptance, failed reads preserve a recovery view',async()=>{
 const f=fixture();f.local=[draft('pending','received'),draft('stale','cancelled','current',0)]
 assert.equal((await f.loadUnfinishedVisits('current')).length,0)
 assert.equal(f.localUnfinishedVisits('current').length,2)
 const [row]=f.localUnfinishedVisits('current');f.local=[]
 assert.throws(()=>f.openUnfinishedVisit(row),/状态已变化/)
 f.allowed=false;await assert.rejects(f.loadUnfinishedVisits('current'),/权限/)
 assert.equal(f.requests.length,1)
})
test('null and malformed server data or changed accounts cannot authorize a checkout',async()=>{
 const f=fixture()
 for(const invalid of [null,[server('')],[server('bad',{status:'CANCELLED'})],[server('bad',{resultSubmitted:true})]]){
  f.remote=invalid;await assert.rejects(f.loadUnfinishedVisits('current'),/拜访/)
 }
 f.remote=[];f.onQuery=()=>{f.account='someone-else'}
 await assert.rejects(f.loadUnfinishedVisits('current'),/账号/)
})
