// Execute the actual homepage script with controlled transport, native actions and account state.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const test = require('node:test')
const assert = require('node:assert/strict')
const ts = require('typescript')
const { reactive, ref, computed, watch, nextTick } = require('vue')
const {cacheFixture, jsonGetters} = require('./helpers/home-cache.cjs')
const permissions = ['sales:context:read', 'sales:work-day:write', 'sales:visit:own:read', 'sales:visit:own:write', 'sales:visit-target:read', 'sales:visit-plan:own:read', 'crm:pool:private-read', 'crm:store:visit-write', 'erp:product:read']
function fixture(options = {}, cacheOptions = {}) {
  const session = reactive({ authenticated: true, userId: 'one', tenantId: 'tenant', revision: 1, permissions: [...permissions], ...options })
  const cache = cacheFixture(session, cacheOptions)
  const commerce = reactive({ drafts: [], draftOwner: 'tenant:one', selectedCustomerId: '' })
  const local = reactive({ count: 0, recording: false })
  const requests = [], planRequests = [], finances = [], days = [], checkins = [], navigations = [], toasts = [], hooks = {}
  const wecom = [], boards = [], cashReads = []
  const reminders = [], assigned = []
  const key = () => session.authenticated ? session.tenantId + ':' + session.userId + ':' + session.revision + ':' + session.permissions.join(',') : ''
  const deferred = queue => new Promise((resolve, reject) => queue.push({ resolve, reject }))
  const source = fs.readFileSync(path.join(__dirname, '../app/pages/home/home.uvue'), 'utf8').split('<script setup lang="uts">')[1].split('</script>')[0]
  const code = ts.transpileModule(source + '\nexports.view = { snapshotHint, completedAmount, salesTargetAmount, targetAmount, performanceRange, progressLabel, progressStyle, errorText, visitsTotal, effectiveTotal, summaryError, firstTotal, range, period, tradeAmount, pendingAmount, planCount, financeError, workDayStatus, workDayError, workDayLoading, attendanceLabel, attendanceImage, attendanceLabelClass, canStartVisit, canReadPlan, canReadProducts, canReadWorkDay, draftCount, draftName }; exports.actions = { retry, loadHome, loadSummary, loadWorkDay, startVisit, openPlan, products, openDraft, selectPeriod, loadFinance, openMetric, openPendingPlans, loadPlanCount, chooseMonth };', { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const modules = {
    '../../services/store-reminders.uts': { storeReminderSummary: () => deferred(reminders), assignedFollowupCount: () => deferred(assigned) },
    '../../services/wecom.uts': { wecomSummary: (from,to) => new Promise((resolve,reject)=>wecom.push({from,to,resolve,reject})) },
    '../../services/visit-workbench.uts': { visitRefresh:reactive({revision:0}), showVisitPlans: date => navigations.push('/pages/visits/visits?tab=plans&date='+date), showVisitRecords: (from,to,kind)=>navigations.push('/pages/visits/visits?kind='+kind), loadHomeVisitSummary: (from, to) => new Promise((resolve, reject) => boards.push({from, to, resolve, reject})) },
    '../../services/home-cache.uts': cache,
    '../../services/mobile-release.uts': { checkMobileRelease: () => {} },
    '../../services/config.uts': {appEnvironment: {environment: 'test'}},
    '../../services/session.uts': { session, hasPermission: value => session.authenticated && session.permissions.includes(value), requireSession: () => { if (session.authenticated) return true; navigations.push('/pages/login/login'); return false } },
    '../../services/sales-profile.uts': { requestSalesApi: (url, success, fail) => (url.includes('visit-plans') ? planRequests : requests).push({ url, success, fail }) },
    '../../services/crm.uts': { crmMessage: error => error.message },
    '../../services/crm-media.uts': {crmRecording:()=>local.recording,crmUploadState:reactive({pending:0})},
    '../../services/attendance.uts': { attendance: reactive({phase: '', pending:false, day:null}), attendanceStatus: () => deferred(days), checkInAttendance: () => deferred(checkins), resetAttendance: () => {}, attendanceClock: () => '09:00' },
    '../../services/commerce.uts': { commerce, loadDrafts: () => {}, preloadCommerceLists: () => {} },
    '../../services/visits.uts': { visitToday: () => options.businessDate ?? '2026-11-11', visitReadKey: key,  },
  }
  const wb = { exports: {}, require: name => name === './visits.uts' ? {apiVisitTime: value => value} : modules['../../services/' + name.slice(2)] ?? {} }
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../app/services/workbench.uts'), 'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, wb)
  modules['../../services/workbench.uts'] = {...wb.exports, requestWorkbench: (endpoint, from, to, suffix, success, fail) => (endpoint === 'details' ? cashReads : finances).push({endpoint, from, to, suffix, success, fail})};
  const context = { exports: {}, require: name => modules[name], ref, computed, watch, onShow: callback => { hooks.show = callback }, onHide: callback => { hooks.hide = callback }, onUnload: callback => { hooks.unload = callback }, uni: { navigateTo: value => navigations.push(value.url), switchTab: value => navigations.push(value.url), showToast: value => toasts.push(value.title) } }
  vm.createContext(context); vm.runInContext(jsonGetters, context)
  vm.runInContext(code + '\nObject.assign(exports.view, {receivedAmount, receivedCount, receivedError, receivedLoading, planCompactSub, planError, wecomCount, wecomLinked, wecomPending, wecomAdded, hasStatsSection, openWecom, wecomError, wecomLoading, wecomSubLabel, canReadWecom});', context)
  const respond = (index, total, effective, first = 1) => requests[index].success({ getJSON: () => ({ getNumber: field => field === 'totalVisitCount' ? total : field === 'effectiveVisitCount' ? effective : first }) })
  vm.runInContext(`Object.assign(exports.view, { reminderFirstVisit, reminderOverdue, reminderNoOrder, reminderRevisit,
    reminderExpiring, reminderLoading, reminderError, followupCount, followupError, showFollowupChip, todoHasError,
    reminderExpiringPositive, reminderOverduePositive, reminderDisplay, planDisplay, canReadReminders, hasTodoSection });
    Object.assign(exports.actions, {openReminder, openFollowups, loadReminders, loadFollowupCount, retryTodos});`,context)
  return { cache, session, commerce, local, requests, planRequests, finances, cashReads, days, checkins, navigations, toasts, hooks, wecom, boards, reminders, assigned, visitRefresh: modules['../../services/visit-workbench.uts'].visitRefresh, attendance: modules['../../services/attendance.uts'].attendance, ...context.exports, respond }
}

test('homepage reads today without creating a check-in or requesting device permissions', async () => {
  const f = fixture(); f.hooks.show()
  assert.equal(f.requests[0].url, '/sales/me/activity-summary?from=2026-11-11&to=2026-11-11')
  assert.equal(f.days.length, 1); assert.equal(f.checkins.length, 0)
  assert.equal(f.view.visitsTotal.value, '—')
  f.respond(0, 4, 3); f.days[0].resolve('ACTIVE'); await new Promise(setImmediate)
  assert.equal(f.view.visitsTotal.value, '4'); assert.equal(f.view.effectiveTotal.value, '3')
  assert.equal(f.view.workDayStatus.value, 'ACTIVE')
  assert.equal(f.view.attendanceLabel.value, '工作中'); assert.equal(f.checkins.length, 0)
})

test('summary failures and missing fields never masquerade as zero visits', () => {
  const f = fixture(); f.actions.loadSummary(); f.requests[0].fail('网络连接失败')
  assert.equal(f.view.visitsTotal.value, '—'); assert.equal(f.view.summaryError.value, '网络连接失败')
  f.actions.loadSummary(); f.respond(1, 5, null)
  assert.equal(f.view.effectiveTotal.value, '—'); assert.match(f.view.summaryError.value, /暂不可用/)
  f.actions.loadSummary(); f.respond(2, 0, 0, 0)
  assert.equal(f.view.visitsTotal.value, '0'); assert.equal(f.view.effectiveTotal.value, '0'); assert.equal(f.view.summaryError.value, '')
})

test('permissions hide unavailable actions and prevent their requests and navigation', () => {
  const f = fixture({ permissions: [] }); f.hooks.show()
  assert.equal(f.requests.length, 0); assert.equal(f.days.length, 0)
  for (const name of ['canStartVisit', 'canReadPlan', 'canReadProducts', 'canReadWorkDay']) assert.equal(f.view[name].value, false)
  f.actions.startVisit(); f.actions.openPlan(); f.actions.products()
  assert.deepEqual(f.navigations, [])
})

test('visit action resumes the shared visit board and only enters authorized CRM stores', async () => {
  const f = fixture(); f.local.recording = true; f.actions.startVisit()
  f.local.recording = false; f.actions.startVisit()
  f.session.permissions = ['sales:visit-target:read', 'sales:visit:own:write']; await nextTick(); f.actions.startVisit()
  assert.deepEqual(f.navigations, ['/pages/visits/visits', '/pages/customer-list/customer-list?kind=MINE'])
})

test('newer refresh, account changes and revoked permissions discard obsolete responses', async () => {
  const f = fixture(); f.hooks.show(); f.actions.selectPeriod('month')
  f.respond(1, 2, 1); f.respond(0, 99, 99); assert.equal(f.view.visitsTotal.value, '2')
  f.session.userId = 'two'; f.session.revision++; await nextTick()
  f.days[0].resolve('ACTIVE'); f.respond(1, 88, 88); await nextTick()
  assert.equal(f.view.workDayStatus.value, ''); assert.equal(f.view.visitsTotal.value, '—')
  const latest = f.requests.length - 1
  f.session.permissions = []; await nextTick(); f.respond(latest, 77, 77)
  assert.equal(f.view.visitsTotal.value, '—'); assert.equal(f.view.canReadProducts.value, false)
})

test('home status follows the server and uses the matching designed asset and working color', async () => {
  const f = fixture()
  for (const [status,label,asset] of [['NOT_STARTED','未上班','ready'],['ACTIVE','工作中','working'],['FINISHED','已下班','finished']]) {
    const task=f.actions.loadWorkDay();f.days.at(-1).resolve(status);await task
    assert.equal(f.view.attendanceLabel.value,label)
    assert.equal(f.view.attendanceImage.value,'/static/home/status-'+asset+'.png')
  }
  f.view.workDayStatus.value='ACTIVE'
  assert.match(f.view.attendanceLabelClass.value,/home-attendance-working/)
  assert.equal(f.checkins.length,0)
})

test('the home attendance indicator displays the status artwork without opening the punch flow', () => {
  const source=fs.readFileSync(path.join(__dirname,'../app/pages/home/home.uvue'),'utf8')
  const markup=source.split('<script setup')[0]
  const header=markup.slice(markup.indexOf('class="sw-between home-header"'),markup.indexOf('v-if="hasQuickActions"'))
  assert.match(header,/:src="attendanceImage"/)
  assert.doesNotMatch(header,/@(?:click|tap)=/)
  assert.match(source,/\.home-attendance-working\s*\{[^}]*color:\s*(?:var\(--sw-accent\)|#c64c1c)/)
})

test('failed or pending status is not presented as a confirmed work state', async () => {
  const f=fixture();const task=f.actions.loadWorkDay();f.days[0].reject(new Error('状态无法确认'));await task
  assert.equal(f.view.attendanceLabel.value,'状态待确认');assert.equal(f.view.attendanceImage.value,'')
  const retry=f.actions.loadWorkDay();f.days[1].resolve('ACTIVE');await retry
  f.attendance.pending=true
  assert.equal(f.view.attendanceLabel.value,'待同步');assert.equal(f.view.attendanceImage.value,'')
})

test('drafts stay owner scoped and multiple carts open their list instead of an arbitrary cart', async () => {
  const f = fixture(); f.commerce.drafts = [{ customerId: 'one', customerName: '客户一', lines: [{}] }, { customerId: 'empty', customerName: '空草稿', lines: [] }]
  assert.equal(f.view.draftCount.value, 1); f.actions.openDraft()
  assert.equal(f.commerce.selectedCustomerId, 'one')
  f.commerce.drafts.push({ customerId: 'two', customerName: '客户二', lines: [{}] }); f.actions.openDraft()
  assert.deepEqual(f.navigations, ['/pages/commerce/commerce?view=cart', '/pages/customers/customers'])
  f.session.userId = 'other'; await nextTick()
  assert.equal(f.view.draftCount.value, 0); assert.equal(f.view.draftName.value, '')
})

test('direct unauthenticated entry returns to login and makes no business requests', () => {
  const f = fixture({ authenticated: false }); f.hooks.show()
  assert.deepEqual(f.navigations, ['/pages/login/login']); assert.equal(f.requests.length, 0); assert.equal(f.days.length, 0)
})
test('a home page already leaving for login cannot send duplicate requests when the account restores', async () => {
  const f=fixture({authenticated:false,permissions:[...permissions,'order:read','order:payment:read','crm:store:history-read']});
  f.hooks.show(); f.session.authenticated=true; f.session.revision++; await nextTick();
  assert.equal(f.boards.length+f.finances.length+f.cashReads.length+f.planRequests.length+f.wecom.length,0);
  f.hooks.show();
  assert.equal(f.boards.length,1);assert.equal(f.finances.length,2);assert.equal(f.cashReads.length,1);assert.equal(f.planRequests.length,1);assert.equal(f.wecom.length,1);
});


test('identical read failures share one message and retry both failed reads', async () => {
  const f = fixture(); f.actions.loadSummary(); const day = f.actions.loadWorkDay()
  f.requests[0].fail('服务暂时不可用'); f.days[0].reject(new Error('服务暂时不可用')); await day
  assert.equal(f.view.errorText.value, '服务暂时不可用')
  f.actions.retry(); assert.equal(f.requests.length, 2); assert.equal(f.days.length, 2)
  assert.equal(f.checkins.length, 0)
})


test('period changes use one interval for visits and money but preserve today plans', () => {
  const f = fixture({permissions: [...permissions, 'order:read', 'order:payment:read']}); f.hooks.show();
  f.actions.selectPeriod('lastMonth');
  assert.match(f.requests.at(-1).url, /from=2026-10-01&to=2026-10-31/);
  assert.equal(f.finances.at(-1).from, '2026-10-01'); assert.equal(f.finances.at(-1).to, '2026-10-31');
  assert.equal(f.planRequests.length, 1); assert.match(f.planRequests[0].url, /date=2026-11-11/);
  f.actions.selectPeriod('year'); assert.equal(f.view.range.value.from, '2026-01-01');
});
test('cash uses selected days and payment rights, with independent retry, revision guards and no persisted rows',async()=>{
  const f=fixture({permissions:['order:payment:read']})
  f.hooks.show();f.hooks.show()
  assert.equal(f.finances.length,1);assert.equal(f.finances[0].endpoint,'performance')
  assert.equal(f.cashReads.length,1)
  const first=f.cashReads[0]
  assert.equal(first.from,'2026-11-11');assert.equal(first.to,'2026-11-11')
  assert.equal(first.suffix,'&kind=receipts&begin=0&step=1&summaryOnly=true')
  f.finances[0].success(performanceData(1000,20000))
  first.fail('到账暂不可用')
  assert.equal(f.view.receivedAmount.value,'—');assert.equal(f.view.progressLabel.value,'5%')
  f.actions.retry()
  assert.equal(f.cashReads.length,2);assert.equal(f.finances.length,1)
  f.cashReads[1].success(f.cache.data({amount:123.45,total:3,items:[{customerName:'forbidden-cash-row'}]}))
  assert.equal(f.view.receivedAmount.value,'123.45');assert.equal(f.view.receivedCount.value,'3')
  assert.equal(f.view.receivedError.value,'');assert.equal(f.view.receivedLoading.value,false)
  assert.doesNotMatch(JSON.stringify([...f.cache.storage.values()]),/forbidden-cash-row/)
  f.actions.openMetric('receipts');f.actions.openMetric('performance')
  assert.match(f.navigations[0],/kind=receipts.*from=2026-11-11.*to=2026-11-11/)
  assert.match(f.navigations[1],/kind=performance.*from=2026-11-01.*to=2026-11-11/)
  f.actions.selectPeriod('lastMonth')
  f.cashReads[1].success(f.cache.data({amount:999,total:12}))
  assert.equal(f.view.receivedAmount.value,'—')
  const last=f.cashReads.at(-1)
  assert.equal(last.from,'2026-10-01');assert.equal(last.to,'2026-10-31')
  last.success(f.cache.data({amount:0,total:0}))
  assert.equal(f.view.receivedAmount.value,'0');assert.equal(f.view.receivedCount.value,'0')
  f.session.permissions=['order:read'];await nextTick()
  last.success(f.cache.data({amount:61,total:9}))
  assert.equal(f.view.receivedAmount.value,'—');assert.equal(f.view.receivedCount.value,'—')
  f.actions.openMetric('receipts');assert.equal(f.navigations.length,2)
})
test('invalid cash responses cannot leave a stale or made-up zero after account changes',async()=>{
  const f=fixture({permissions:['order:payment:read']})
  for (const value of [{},{total:-1,amount:0},{total:1.5,amount:1},{total:0,amount:null}]) {
    f.hooks.show();f.cashReads.at(-1).success(f.cache.data(value))
    assert.equal(f.view.receivedAmount.value,'—');assert.match(f.view.receivedError.value,/到账/)
  }
  f.hooks.show();const prior=f.cashReads.at(-1)
  f.session.userId='another'; await nextTick()
  prior.success(f.cache.data({amount:14241.99,total:9}))
  assert.equal(f.view.receivedAmount.value,'—');assert.equal(f.view.receivedCount.value,'—')
})
test('late finance results cannot replace selected period or another account', async () => {
  const f = fixture({permissions: [...permissions, 'order:read']}); f.actions.loadFinance();
  f.actions.selectPeriod('month');
  const data = {getNumber: field => field.endsWith('Count') ? 2 : 50, getJSON: () => null};
  f.finances[0].success(data); assert.equal(f.view.tradeAmount.value, '—');
  f.finances[1].success(data); assert.equal(f.view.tradeAmount.value, '50');
  f.session.userId = 'other'; await nextTick(); f.finances[1].success(data);
  assert.equal(f.view.pendingAmount.value, '—');
});
test('metric drills carry the selected range and WeCom opens the authorized customer page', () => {
  const f = fixture({permissions: [...permissions, 'order:read']}); f.actions.selectPeriod('month');
  f.actions.openMetric('effective'); f.actions.openMetric('unpaid'); f.actions.openMetric('wecom');
  assert.match(f.navigations[0], /kind=effective&from=2026-11-01&to=2026-11-11/);
  assert.match(f.navigations[1], /kind=unpaid/); assert.equal(f.navigations[2], '/pages/wecom/wecom');
});


test('negative adjustments and refunds keep the sign outside the thousands groups', () => {
  const context = {exports:{}, require:()=>({})};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../app/services/workbench.uts'),'utf8'), {compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, context);
  const money = context.exports.workbenchMoney;
  assert.equal(money(-999), '-999');
  assert.equal(money(-123456.78), '-123,456.78');
  assert.equal(money(123456.78), '123,456.78');
  assert.equal(money(0), '0');
  assert.equal(money(null), '—');
});
test('history starts on 2026-01-01 and covers completed months, year changes and leap February', () => {
  const context = {exports:{},require:()=>({})};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../app/services/workbench.uts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText, context);
  const period = context.exports.workbenchPeriod;
  assert.equal(period('lastMonth','2026-01-02').from,'2026-01-01');
  assert.equal(period('lastMonth','2026-01-02').to,'2026-01-02');
  assert.equal(period('lastMonth','2027-01-02').from,'2026-12-01');
  assert.equal(period('lastMonth','2027-01-02').to,'2026-12-31');
  assert.equal(period('lastMonth','2028-03-01').to,'2028-02-29');
  assert.equal(period('custom','2026-11-11','2026-11').to,'2026-11-11');
  assert.equal(period('custom','2026-11-11','2025-12').from,'2026-11-01');
  assert.equal(period('custom','2026-11-11','2026-01-01').to,'2026-01-31');
  const {workbenchHistoryStart,workbenchHistoryMonth,workbenchHistoryDay,workbenchHasPreviousMonth}=context.exports;
  assert.equal(workbenchHistoryStart,'2026-01-01');
  assert.equal(workbenchHasPreviousMonth('2026-01-31'),false);
  assert.equal(workbenchHasPreviousMonth('2026-02-01'),true);
  assert.equal(workbenchHistoryDay('2026-01-01','2026-01-01'),true);
  assert.equal(workbenchHistoryDay('2026-01-02','2026-01-01'),false);
  assert.equal(workbenchHistoryMonth('2028-02-29','2028-02-29'),'2028-02');
  assert.equal(workbenchHistoryMonth('2026-01','2026-01-01'),'2026-01');
  for (const s of ['','2026-00','2026-13','2026-1','2026-01-00','2026-02-29','2026-04-31','2026-11-12','2025-12-31','2025-12','2026-12','2027-01','2026-01-01x']) {
    assert.equal(workbenchHistoryMonth(s,'2026-11-11'),'',s);
  }
});
test('workbench deep links fail early before profile or network requests', () => {
  const errors=[], calls=[];
  const context={exports:{},require:name=>name==='./visits.uts'?{visitToday:()=> '2026-11-11'}:
    name==='./sales-profile.uts'?{withSalesProfile:()=>calls.push('profile')}:{requestApi:()=>calls.push('api')}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/services/workbench.uts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
  const send=(from,to)=>context.exports.requestWorkbench('details',from,to,'',()=>{},e=>errors.push(e));
  send('2025-12-31','2026-01-01');send('2026-11-10','2026-11-12');send('2026-01-02','2026-01-01');
  assert.equal(errors.length,3); assert.deepEqual(calls,[]);
  send('2026-01-01','2026-11-11'); assert.deepEqual(calls,['profile']);
});
test('home picker and shortcuts cannot query pre-launch, impossible or future dates', () => {
  const f=fixture({businessDate:'2026-01-15'});
  f.actions.selectPeriod('lastMonth');
  for(const value of ['2025-12','2027-01','2026-02-31',null]) f.actions.chooseMonth({detail:{value}});
  assert.equal(f.requests.length+f.boards.length+f.finances.length,0); assert.equal(f.view.period.value,'today');
  assert.equal(f.toasts.at(-1),'请选择2026年1月至本月');
  const markup = fs.readFileSync(path.join(__dirname,'../app/pages/home/home.uvue'),'utf8');
  const picker = markup.match(/<picker\b[^>]*fields="month"[^>]*>/)[0];
  for(const prop of [':start="workbenchHistoryStart"',':end="today"',':value="monthPickerValue"']) assert.ok(picker.includes(prop),prop);
  assert.doesNotMatch(markup,/1970-01/);
});
test('native full dates and month strings select the same period without a second reload', () => {
  const f=fixture({permissions:[...permissions,'order:read','crm:store:history-read']});
  f.actions.chooseMonth({detail:{value:'2026-01-01'}});
  f.actions.chooseMonth({detail:{value:'2026-01'}});
  assert.equal(f.finances.length,1); assert.equal(f.boards.length,1);
  assert.equal(f.finances[0].from,'2026-01-01'); assert.equal(f.finances[0].to,'2026-01-31');
  f.actions.openMetric('orders');
  assert.match(f.navigations.at(-1),/from=2026-01-01&to=2026-01-31$/);
});
const todoTemplate = fs.readFileSync(path.join(__dirname, '../app/pages/home/home.uvue'),'utf8')
  .split('<script setup')[0].split('class="home-card home-todo-card"')[1]
test('legacy plans count pending visits and other actions separately, excluding completed or cancelled plans', () => {
  const f=fixture(); f.actions.loadPlanCount();
  const items=[{status:'PLANNED',actionCode:'VISIT'}, {status:'IN_PROGRESS',actionCode:'PROPOSAL'},
    {status:'PLANNED',actionCode:null}, {status:'COMPLETED'}, {status:'CANCELLED'}]
  f.planRequests[0].success(f.cache.data({data:{date:'2026-11-11',items}}))
  assert.equal(f.view.planCount.value,'3')
  assert.equal(f.view.planCompactSub.value,'到店 2 · 其他 1')
});
test('today uses a summary and persists just the two counts, ignoring old cached plans', () => {
  const f=fixture()
  f.cache.writeHomeSnapshot('plans:2026-11-11', f.cache.data({count: 99}))
  f.actions.loadPlanCount()
  assert.equal(f.view.planCount.value,'—')
  assert.equal(f.planRequests[0].url,'/sales/me/visit-plans?date=2026-11-11&summaryOnly=true')
  f.planRequests[0].success(f.cache.data({data:{date:'2026-11-11',pendingCount:4,pendingVisitCount:1,customerName:'private'}}))
  assert.match(todoTemplate, /@click="openPendingPlans"[\s\S]*?>今日计划<[^]*?{{ planCompactSub }}[^]*?{{ planDisplay }}/)
  assert.equal(f.view.planDisplay.value,'4')
  assert.equal(f.view.planCompactSub.value,'到店 1 · 其他 3')
  assert.deepEqual(JSON.parse(JSON.stringify(f.cache.readHomeSnapshot('plans:v2:2026-11-11').data)),{pendingCount:4,pendingVisitCount:1})
  const restored=fixture({}, {storage:f.cache.storage}); restored.hooks.show()
  assert.equal(restored.view.planCompactSub.value,f.view.planCompactSub.value)
  restored.planRequests[0].fail('请求超时')
  assert.equal(restored.view.planCount.value,'—')
  assert.equal(restored.cache.readHomeSnapshot('plans:v2:2026-11-11'),null)
  restored.actions.retry()
  restored.planRequests[1].success(restored.cache.data({data:{date:'2026-11-11',pendingCount:0,pendingVisitCount:0}}))
  assert.equal(restored.view.planDisplay.value,'0')
  assert.equal(restored.view.planCompactSub.value,'')
});
test('plans never turn a mismatched day, a partial summary or invalid rows into a zero', () => {
  const f=fixture()
  for (const bad of [{date:'2026-11-10',items:[]}, {pendingCount:3}, {pendingCount:2,pendingVisitCount:3},
    {pendingCount:1.25,pendingVisitCount:1}, {pendingCount:1,pendingVisitCount:-1}, {items:[{status:'UNKNOWN'}]}, {items:[null]}, {}]) {
    f.actions.loadPlanCount()
    f.planRequests.at(-1).success(f.cache.data({data:{date:'2026-11-11',...bad}}))
    assert.equal(f.view.planCount.value,'—')
    assert.match(f.view.planError.value,/今日计划暂不可用/)
  }
});
test('WeCom is available without visit access and retries independently across tab returns', async () => {
  const f=fixture({permissions:['crm:pool:private-read']})
  f.hooks.show(); f.hooks.hide(); f.hooks.show()
  assert.equal(f.wecom.length,1); assert.equal(f.requests.length+f.boards.length,0)
  f.wecom[0].reject(new Error('企微不可用')); await new Promise(setImmediate)
  assert.equal(f.view.wecomCount.value,'—'); assert.equal(f.view.wecomLoading.value,false)
  assert.equal(f.view.wecomError.value,'企微不可用')
  f.actions.retry()
  f.wecom[1].resolve({active:'8',linked:'2',pending:'6'}); await new Promise(setImmediate)
  assert.equal(f.view.wecomCount.value,'8'); assert.equal(f.view.wecomError.value,'')
  assert.equal(f.view.hasStatsSection.value,true);assert.equal(f.view.wecomLinked.value,'2');assert.equal(f.view.wecomPending.value,'6')
  f.session.permissions=['sales:visit:own:read']; await nextTick()
  assert.equal(f.view.canReadWecom.value,false); assert.equal(f.view.wecomCount.value,'—')
  assert.equal(f.view.wecomAdded.value,'—');assert.equal(f.view.wecomLinked.value,'—');assert.equal(f.view.wecomPending.value,'—')
  f.view.openWecom('PENDING');f.actions.openMetric('wecom'); assert.deepEqual(f.navigations,[])
  assert.equal(f.wecom.length,2)
});
test('the WeCom card distinguishes a stale, partial or unavailable sync from a verified zero', async () => {
  const f=fixture({permissions:['crm:pool:private-read']})
  for (const [active,status] of [['—','企业已同步，暂无本人企微同步记录'],['6','超过24小时未同步，以下为最近结果'],['4','当前为已同步范围'],['0','已同步本人企微关系']]) {
    f.hooks.show(); f.wecom.at(-1).resolve({active,status}); await new Promise(setImmediate)
    assert.equal(f.view.wecomCount.value,active)
    assert.equal(f.view.wecomSubLabel.value,active==='0'?'':status)
  }
  f.session.permissions=[]; await nextTick()
  assert.equal(f.view.wecomCount.value,'—'); assert.equal(f.view.wecomSubLabel.value,'')
})
test('a fresh revision or account change cannot inherit a pending WeCom or plan response', async () => {
  const f=fixture(); f.hooks.show(); f.cache.invalidateHomeCache(); await nextTick()
  assert.equal(f.wecom.length,2)
  f.wecom[0].resolve({active:'90'}); f.wecom[1].resolve({active:'6'})
  await new Promise(setImmediate)
  assert.equal(f.view.wecomCount.value,'6'); assert.equal(f.view.wecomLoading.value,false)
  f.hooks.show(); f.session.userId='two'; await nextTick()
  f.wecom[2].resolve({active:'99'})
  f.planRequests[1].success(f.cache.data({data:{date:'2026-11-11',pendingCount:4,pendingVisitCount:1}}))
  await new Promise(setImmediate)
  assert.equal(f.view.wecomCount.value,'—'); assert.equal(f.view.planCount.value,'—')
  assert.equal(f.cache.readHomeSnapshot('plans:v2:2026-11-11'),null)
});
test('CRM visit summary respects the selected period and permission errors never trigger a sales fallback', async () => {
  const f=fixture({permissions:['sales:visit:own:read','crm:store:history-read']})
  f.hooks.show(); f.actions.selectPeriod('lastMonth')
  assert.equal(f.wecom.length,0); assert.equal(f.requests.length,0)
  assert.deepEqual(f.boards.map(b=>[b.from,b.to]),[['2026-11-11','2026-11-11'],['2026-10-01','2026-10-31']])
  const summary={totalVisitCount:5,effectiveVisitCount:2,firstVisitCount:1,privateExtra:'must-not-store'}
  f.boards[1].resolve(f.cache.data({summary}))
  f.boards[0].resolve(f.cache.data({summary:{...summary,totalVisitCount:99}}))
  await new Promise(setImmediate)
  assert.equal(f.view.visitsTotal.value,'5'); assert.equal(f.view.effectiveTotal.value,'2')
  assert.doesNotMatch([...f.cache.storage.values()].join(''),/must-not-store/)
  f.visitRefresh.revision++; await nextTick()
  f.boards[2].reject(new Error('权限不足')); await new Promise(setImmediate)
  assert.equal(f.view.visitsTotal.value,'—'); assert.equal(f.view.summaryError.value,'权限不足')
  assert.equal(f.requests.length,0); assert.equal(f.cache.readHomeSnapshot('crm-visits:2026-10-01:2026-10-31'),null)
});
test('impossible visit subtotals and fractional counts are errors and never enter the home snapshot', () => {
  const f=fixture()
  for (const counts of [[1,2,0],[3,0,4],[0,0.2,0],[1.3,0,0],[1,0,-1]]) {
    f.actions.loadSummary(); f.respond(f.requests.length-1,...counts)
    assert.equal(f.view.visitsTotal.value,'—')
    assert.match(f.view.summaryError.value,/暂不可用/)
    assert.equal(f.cache.readHomeSnapshot('visits:2026-11-11:2026-11-11'),null)
  }
})

const detailWbSource=ts.transpileModule(fs.readFileSync(path.join(__dirname,'../app/services/workbench.uts'),'utf8'),
  {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
function detailFixture(options = {}) {
  const session=reactive({owner:'one',permissions:options.permissions??['sales:visit:own:read','order:payment:read','order:read']})
  const hooks={}, requests=[], navigations=[], titles=[], messages=[]
  const source=fs.readFileSync(path.join(__dirname,'../app/pages/workbench-details/workbench-details.uvue'),'utf8').split('<script setup lang="uts">')[1].split('</script>')[0];
  const modules={
    '../../services/session.uts':{requireSession:()=>!!session.owner,hasPermission:permission=>session.permissions.includes(permission),session},
    '../../services/sales-profile.uts':{requestSalesApi:(url,success,fail)=>requests.push({url,success,fail})},
    '../../services/visits.uts':{visitToday:()=>options.today??'2026-11-11',visitReadKey:()=>session.owner?session.owner+':'+session.permissions.join(','):'',apiVisitTime:v=>v.slice(0,16).replace('T',' ')},
    '../../services/commerce.uts':{commerce:{selectedOrderId:''}}
  };
  const wb={exports:{},require:name=>modules['../../services/'+name.slice(2)]??{}};
  vm.runInNewContext(detailWbSource,wb)
  modules['../../services/workbench.uts']={...wb.exports,
    requestWorkbench:(endpoint,from,to,suffix,success,fail)=>requests.push({endpoint,from,to,suffix,success,fail})}
  const context={exports:{},require:n=>modules[n],ref,computed,watch,nextTick,setTimeout,clearTimeout,
    onLoad:f=>hooks.load=f,onShow:f=>hooks.show=f,onHide:f=>hooks.hide=f,onUnload:f=>hooks.unload=f,
    uni:{setNavigationBarTitle:o=>titles.push(o.title),navigateTo:o=>navigations.push(o.url),showToast:o=>messages.push(o.title)}};
  vm.createContext(context);vm.runInContext(jsonGetters,context)
  const asJson=obj=>vm.runInContext('JSON.parse('+JSON.stringify(JSON.stringify(obj))+')',context)
  vm.runInContext(ts.transpileModule(source+'\nexports.view={rows,total,amount,error,displayAmount,showCurrencySymbol,hasMore,loadMoreError,loadingMore,canOpenOrder,isVisitMode,totalLabel,periodLabel,stalePage};exports.actions={load,more,open,retryMore,onScrollToLower,refresh};',{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText,context);
  const order=i=>({id:String(i),orderId:'order-'+i,customerName:'门店',occurredAt:'2026-11-11T09:40:00Z',number:'SO'+i,amount:10,status:'UNPAID'})
  const reply=(index,data)=>requests[index].success(asJson(data))
  const respond=(index,start,count,total=21)=>reply(index,{items:Array.from({length:count},(_,i)=>order(start+i)),total,amount:total*10})
  const visit=i=>({id:'v-'+i,targetSnapshot:{storeName:'门店'+i,storeAddress:'门牌'+i,customerName:'旧名称'},
    checkedInAt:'2026-11-11T09:40:00Z',reviewStatus:'EFFECTIVE',visitType:'FIRST_VISIT'})
  const respondVisits=(index,items,page=1,total=items.length)=>reply(index,{data:{items,total,page,pageSize:20}})
  return {session,hooks,requests,navigations,titles,messages,respond,respondVisits,order,visit,reply,asJson,wb:wb.exports,...context.exports};
}
test('drilldown pagination keeps server total and navigates with the exact order id', () => {
  const f=detailFixture(); f.hooks.load({kind:'unpaid',from:'2026-10-01',to:'2026-10-31'}); f.hooks.show(); f.respond(0,0,20);
  f.actions.more(); f.actions.more(); assert.equal(f.requests.length,2); assert.match(f.requests[1].suffix,/begin=20/);
  f.respond(1,20,1); assert.equal(f.view.rows.value.length,21); assert.equal(f.view.total.value,21);
  f.actions.more(); assert.equal(f.requests.length,2); f.actions.open(f.view.rows.value[20]); assert.match(f.navigations[0],/id=order-20$/);
});
test('account change clears detail amounts and rejects a late old-account page', async () => {
  const f=detailFixture(); f.hooks.load({kind:'receipts'}); f.hooks.show(); f.respond(0,0,20); f.actions.more();
  f.session.owner='two'; await nextTick(); f.respond(1,20,1);
  assert.equal(f.view.rows.value.length,0); assert.equal(f.view.amount.value,'');
  assert.equal(f.requests.length,3);
});
test('failed detail response is an explicit retry state, not an empty business list', () => {
  const f=detailFixture(); f.hooks.load({kind:'unpaid'}); f.hooks.show(); f.requests[0].fail('服务暂不可用');
  assert.equal(f.view.error.value,'服务暂不可用'); assert.equal(f.view.rows.value.length,0);
  f.actions.load(false); f.respond(1,0,0,0); assert.equal(f.view.error.value,''); assert.equal(f.view.total.value,0);
});

const performanceData = (completedAmount, targetAmount, orderCount = 2) => ({getNumber: key => ({completedAmount, targetAmount, orderCount})[key] ?? null});
test('default Today keeps monthly achievement and drills into fully paid monthly orders', () => {
  const f = fixture({permissions: ['order:payment:read']}); f.hooks.show();
  assert.equal(f.view.period.value, 'today');
  assert.equal(f.finances[0].endpoint, 'performance');
  assert.equal(f.finances[0].from, '2026-11-01'); assert.equal(f.finances[0].to, '2026-11-11');
  f.finances[0].success(performanceData(18000, 30000));
  assert.equal(f.view.progressLabel.value, '60%'); assert.equal(f.view.progressStyle.value.width, '60%');
  f.actions.openMetric('performance'); assert.match(f.navigations[0], /kind=performance&from=2026-11-01&to=2026-11-11$/);
  f.actions.selectPeriod('lastMonth'); assert.equal(f.finances.at(-1).from, '2026-10-01'); assert.equal(f.finances.at(-1).to, '2026-10-31');
  f.actions.chooseMonth({detail:{value:'2026-03'}}); assert.equal(f.finances.at(-1).from, '2026-03-01'); assert.equal(f.finances.at(-1).to, '2026-03-31');
  f.actions.selectPeriod('year'); assert.equal(f.finances.at(-1).from, '2026-01-01'); assert.equal(f.finances.at(-1).to, '2026-11-11');
});
test('achievement caps only bar width, preserves overachievement and handles zero targets and review states', () => {
  const f = fixture({permissions:['order:payment:read']}); f.actions.loadFinance();
  f.finances[0].success(performanceData(35000, 30000));
  assert.equal(f.view.progressLabel.value,'116.7%'); assert.equal(f.view.progressStyle.value.width,'100%');
  f.finances[0].success(performanceData(0, 30000)); assert.equal(f.view.progressLabel.value,'0%');
  f.finances[0].success(performanceData(35000, 0)); assert.equal(f.view.progressLabel.value,'—'); assert.equal(f.view.progressStyle.value.width,'0%');
  f.finances[0].success(performanceData(null, 30000)); assert.equal(f.view.progressLabel.value,'待核定');
  f.actions.loadFinance(); f.finances[1].fail('HR服务暂不可用');
  assert.equal(f.view.progressLabel.value,'—'); assert.equal(f.view.targetAmount.value,null); assert.equal(f.view.errorText.value,'HR服务暂不可用');
});
test('late performance response cannot replace a selected month or another employees target', async () => {
  const f = fixture({permissions:['order:payment:read']}); f.actions.loadFinance(); f.actions.selectPeriod('lastMonth');
  f.finances[0].success(performanceData(100, 100)); assert.equal(f.view.completedAmount.value,null);
  f.finances[1].success(performanceData(10, 100)); assert.equal(f.view.progressLabel.value,'10%');
  f.session.userId='two'; await nextTick(); f.finances[1].success(performanceData(99,100));
  assert.equal(f.view.targetAmount.value,null); assert.equal(f.view.completedAmount.value,null);
});
test('fully paid drilldown retains selected performance range and review status', () => {
  const f=detailFixture(); f.hooks.load({kind:'performance',from:'2026-10-01',to:'2026-10-31'}); f.hooks.show();
  assert.match(f.requests[0].suffix,/kind=performance/); assert.equal(f.requests[0].from,'2026-10-01');
  f.requests[0].success({getArray:()=>[],getNumber:key=>key==='total'?0:null});
  assert.equal(f.view.amount.value,'—');
});

test('todo entries open their own lists and todays plans remain today while viewing last month', () => {
  const f=fixture({permissions:[...permissions,'order:read']}); f.actions.selectPeriod('lastMonth');
  f.actions.openMetric('unpaid'); f.actions.openMetric('outbound'); f.actions.openPendingPlans();
  assert.match(f.navigations[0],/workbench-details\?kind=unpaid/);
  assert.match(f.navigations[1],/workbench-details\?kind=outbound/);
  assert.match(f.navigations[2],/visits\?tab=plans&date=2026-11-11$/);
});
test('returning home displays the prior summary synchronously while refreshing it', () => {
  const f = fixture(); f.hooks.show(); f.respond(0, 4, 3)
  f.hooks.hide(); f.hooks.show()
  assert.equal(f.view.visitsTotal.value, '4'); assert.match(f.view.snapshotHint.value, /上次数据.*正在更新/)
  assert.equal(f.requests.length, 2); assert.equal(f.days.length, 1) // Work-day read is still pending.
  f.respond(1, 5, 4); assert.equal(f.view.visitsTotal.value, '5'); assert.equal(f.view.snapshotHint.value, '')
})
test('a cold homepage restores the verified account snapshot before any response arrives', () => {
  const previous = fixture(); previous.hooks.show(); previous.respond(0, 4, 3)
  const f = fixture({}, {storage: previous.cache.storage}); f.hooks.show()
  assert.equal(f.view.visitsTotal.value, '4'); assert.equal(f.view.workDayStatus.value, '')
  assert.equal(f.requests.length, 1); assert.equal(f.days.length, 1)
})
test('in-flight identical homepage requests coalesce while a different date reads separately', () => {
  const f = fixture({permissions: [...permissions, 'order:read', 'order:payment:read']}); f.hooks.show(); f.hooks.show()
  assert.equal(f.requests.length, 1); assert.equal(f.planRequests.length, 1); assert.equal(f.finances.length, 2); assert.equal(f.cashReads.length, 1); assert.equal(f.days.length, 1)
  f.respond(0, 4, 3); f.actions.selectPeriod('lastMonth')
  assert.equal(f.view.visitsTotal.value, '—'); assert.equal(f.requests.length, 2)
  f.respond(1, 7, 6); f.actions.selectPeriod('today')
  assert.equal(f.view.visitsTotal.value, '4'); assert.equal(f.requests.length, 3)
})
test('failed fresh reads clear cached figures and show the actual failure', () => {
  const f = fixture(); f.hooks.show(); f.respond(0, 4, 3); f.hooks.show()
  f.requests[1].fail('暂无此功能或数据的权限，请联系管理员。')
  assert.equal(f.view.visitsTotal.value, '—'); assert.match(f.view.errorText.value, /权限/)
  assert.equal(f.view.snapshotHint.value, '')
  assert.equal(f.cache.readHomeSnapshot('visits:2026-11-11:2026-11-11'), null)
})
test('order/performance/plan aggregates restore together without persisting raw rows', () => {
  const options = {permissions: [...permissions, 'order:read', 'order:payment:read']}
  const previous = fixture(options); previous.hooks.show()
  previous.finances[0].success(previous.cache.data({tradeAmount: 120, salesTargetAmount: 40000, orderCount: 2, pendingAmount: 30, pendingCount: 1, outboundCount: 3, privateCustomerName: 'must-not-store'}))
  previous.finances[1].success(previous.cache.data({completedAmount: null, targetAmount: 500, orderCount: 0}))
  previous.planRequests[0].success(previous.cache.data({data: {date:'2026-11-11',items: [{status: 'PLANNED', customerName: 'must-not-store'}]}}))
  const f = fixture(options, {storage: previous.cache.storage}); f.hooks.show()
  assert.equal(f.view.tradeAmount.value, '120'); assert.equal(f.view.pendingAmount.value, '30'); assert.equal(f.view.planCount.value, '1')
  assert.equal(f.view.completedAmount.value, null); assert.equal(f.view.targetAmount.value, 500); assert.equal(f.view.progressLabel.value, '待核定')
  assert.doesNotMatch([...previous.cache.storage.values()][0], /must-not-store/)
})


test('three rapid tab returns reuse the pending reads including actual receipts when no business data changed', () => {
  const f = fixture({permissions: [...permissions, 'order:read', 'order:payment:read']}); f.hooks.show()
  for (let i=0;i<3;i++) { f.hooks.hide(); f.hooks.show() }
  assert.equal(f.requests.length,1); assert.equal(f.days.length,1)
  assert.equal(f.planRequests.length,1); assert.equal(f.finances.length,2); assert.equal(f.cashReads.length,1)
  f.respond(0,5,4); assert.equal(f.view.visitsTotal.value,'5')
})

test('a successful write while hidden invalidates snapshots and pre-navigation reads', async () => {
  const f = fixture(); f.cache.writeHomeSnapshot('visits:2026-11-11:2026-11-11',f.cache.data({totalVisitCount:1,effectiveVisitCount:1,firstVisitCount:1}))
  f.hooks.show(); f.hooks.hide(); f.cache.invalidateHomeCache(); await nextTick()
  assert.equal(f.cache.readHomeSnapshot('visits:2026-11-11:2026-11-11'),null)
  f.hooks.show(); assert.equal(f.requests.length,2)
  f.respond(0,99,99); assert.equal(f.view.visitsTotal.value,'—')
  f.respond(1,5,4); assert.equal(f.view.visitsTotal.value,'5')
})

test('a successful write while home is visible replaces obsolete reads without leaving a spinner', async () => {
  const f = fixture(); f.hooks.show(); f.cache.invalidateHomeCache(); await nextTick()
  assert.equal(f.requests.length,2); f.respond(0,99,99); f.respond(1,6,5)
  assert.equal(f.view.visitsTotal.value,'6')
})


test('sales and receipts targets remain independent and old salary snapshots are not restored', async () => {
  const options = {permissions: ['order:read', 'order:payment:read']}
  const f = fixture(options)
  f.cache.writeHomeSnapshot('performance:2026-11-01:2026-11-11', f.cache.data({completedAmount: 1000, targetAmount: 7000, orderCount: 2}))
  f.cache.writeHomeSnapshot('orders:2026-11-11:2026-11-11', f.cache.data({tradeAmount: 120, orderCount: 2, pendingAmount: 30, pendingCount: 1, outboundCount: 3}))
  f.hooks.show()
  assert.equal(f.view.targetAmount.value, null); assert.equal(f.view.salesTargetAmount.value, null)
  f.finances[0].success(f.cache.data({tradeAmount: 120, salesTargetAmount: 40000, orderCount: 2, pendingAmount: 30, pendingCount: 1, outboundCount: 3}))
  f.finances[1].success(performanceData(1000, 20000))
  assert.equal(f.view.salesTargetAmount.value, 40000); assert.equal(f.view.targetAmount.value, 20000)
  assert.equal(f.view.progressLabel.value, '5%')
  const cold = fixture(options, {storage: f.cache.storage}); cold.hooks.show()
  assert.equal(cold.view.salesTargetAmount.value, 40000); assert.equal(cold.view.targetAmount.value, 20000)
  f.actions.selectPeriod('lastMonth')
  assert.equal(f.view.salesTargetAmount.value, null); assert.equal(f.view.targetAmount.value, null)
  f.finances[0].success(f.cache.data({tradeAmount: 999, salesTargetAmount: 99999, orderCount: 0, pendingAmount: 0, pendingCount: 0, outboundCount: 0}))
  assert.equal(f.view.salesTargetAmount.value, null)
  f.finances[2].success(f.cache.data({tradeAmount: 0, salesTargetAmount: 0, orderCount: 0, pendingAmount: 0, pendingCount: 0, outboundCount: 0}))
  assert.equal(f.view.salesTargetAmount.value, 0)
  f.session.permissions = []; await nextTick()
  assert.equal(f.view.salesTargetAmount.value, null); assert.equal(f.view.targetAmount.value, null)
})
test('missing or invalid sales targets are explicit failures instead of fabricated defaults', () => {
  const f = fixture({permissions: ['order:read']})
  for (const target of [null, -1, NaN]) {
    f.actions.loadFinance()
    f.finances.at(-1).success(f.cache.data({tradeAmount: 120, salesTargetAmount: target, orderCount: 2, pendingAmount: 30, pendingCount: 1, outboundCount: 3}))
    assert.equal(f.view.salesTargetAmount.value, null); assert.equal(f.view.tradeAmount.value, '—')
    assert.match(f.view.financeError.value, /经营数据暂不可用/)
  }
})
test('WeCom card drills into the same period, counts additions independently and ignores old responses',async()=>{
  const f=fixture({permissions:['crm:pool:private-read']})
  f.hooks.show()
  assert.equal(f.view.hasStatsSection.value,true)
  f.actions.selectPeriod('month')
  assert.deepEqual(f.wecom.map(x=>[x.from,x.to]),[['2026-11-11','2026-11-11'],['2026-11-01','2026-11-11']])
  f.wecom[1].resolve({active:'8',added:'4',newly:'1',linked:'2',pending:'6'})
  f.wecom[0].resolve({active:'8',added:'0',newly:'0',linked:'2',pending:'6'})
  await new Promise(setImmediate)
  assert.equal(f.view.wecomAdded.value,'4')
  for(const key of ['ALL','PENDING','LINKED','ADDED']) {
    f.view.openWecom(key)
    assert.equal(f.navigations.at(-1),'/pages/wecom/wecom?filter='+key+'&from=2026-11-01&to=2026-11-11')
  }
  f.actions.selectPeriod('lastMonth')
  assert.equal(f.view.wecomAdded.value,'—')
  assert.equal(f.wecom[2].to,'2026-10-31')
  f.wecom[2].resolve({active:'8',added:'0',newly:'1',linked:'2',pending:'6'})
  await new Promise(setImmediate)
  assert.equal(f.view.wecomAdded.value,'0')
})

test('本人拜访权限走访销服务，三种筛选不查订单、不显示金额或跳转订单',()=>{
  for(const kind of ['all','first','effective']){
    const f=detailFixture({permissions:['sales:visit:own:read']})
    f.hooks.load({kind,from:'2026-01-01',to:'2026-11-11'}); f.hooks.show()
    assert.equal(f.requests.length,1)
    assert.match(f.requests[0].url,new RegExp('^/sales/me/activity-visits[?]from=2026-01-01&to=2026-11-11&kind='+kind+'&page=1&pageSize=20$'))
    const items=Array.from({length:20},(_,i)=>f.visit(i+1))
    f.respondVisits(0,items,1,21)
    assert.equal(f.view.rows.value[0].name,'门店1')
    assert.equal(f.view.rows.value[0].address,'门牌1')
    assert.equal(f.view.rows.value[0].status,'有效')
    assert.equal(f.view.showCurrencySymbol.value,false)
    assert.equal(f.view.amount.value,'')
    assert.equal(f.view.canOpenOrder.value,false)
    f.actions.open(f.view.rows.value[0]);assert.equal(f.navigations.length,0)
    f.actions.onScrollToLower();f.actions.onScrollToLower()
    assert.equal(f.requests.length,2)
    assert.match(f.requests[1].url,/page=2&pageSize=20$/)
    f.respondVisits(1,[f.visit(21)],2,21)
    assert.equal(f.view.rows.value.length,21)
    assert.equal(f.view.hasMore.value,false)
    assert.match(f.view.totalLabel.value,/21\s*次/)
    f.actions.more();assert.equal(f.requests.length,2)
  }
})
test('拜访快照优先门店，异常结束有标识，缺页或错误筛选不当空数据展示',()=>{
  const f=detailFixture()
  f.hooks.load({kind:'all'});f.hooks.show()
  f.respondVisits(0,[
    {...f.visit(1),targetSnapshot:{storeName:' ',customerName:'历史名称'},reviewStatus:'PENDING_REVIEW',endReason:'PERMISSION_LOST'},
    {...f.visit(2),targetSnapshot:null,reviewStatus:'PENDING_REVIEW',endReason:'WORK_DAY_CUTOFF'},
    {...f.visit(3),reviewStatus:'PENDING_REVIEW'}])
  assert.deepEqual(Array.from(f.view.rows.value,v=>v.status),['异常结束','异常结束','待核查'])
  assert.equal(f.view.rows.value[0].name,'历史名称')
  assert.equal(f.view.rows.value[1].name,'未提供门店名称')
  for(const [kind,items,page,total] of [
    ['all',[f.visit(1),f.visit(1)],1,2],['first',[{...f.visit(2),visitType:'REVISIT'}],1,1],
    ['effective',[{...f.visit(2),reviewStatus:'INEFFECTIVE'}],1,1],['all',[f.visit(1)],2,1],['all',[],1,50]
  ]){
    const g=detailFixture()
    g.hooks.load({kind});g.hooks.show();g.respondVisits(0,items,page,total)
    assert.equal(g.view.rows.value.length,0)
    assert.match(g.view.error.value,/变化|异常|刷新/)
  }
})
test('实际到账流水按记录去重，分次到账保留原订单，仅回款权限不跳转订单',()=>{
  for(const permissions of [['order:payment:read'],['order:payment:read','order:read']]){
    const f=detailFixture({permissions})
    f.hooks.load({kind:'receipts'});f.hooks.show()
    const one={...f.order(1),id:'2138600542514458625',status:'CHECKED',orderId:'2138600542514458623'}
    const two={...one,id:'2138600542514458626',number:'two'}
    f.reply(0,{total:2,amount:20,items:[one,two]})
    assert.deepEqual(Array.from(f.view.rows.value,row=>row.id),[one.id,two.id])
    assert.equal(f.view.canOpenOrder.value,permissions.includes('order:read'))
    f.actions.open(f.view.rows.value[1])
    if(permissions.length===1)assert.equal(f.navigations.length,0)
    else assert.match(f.navigations[0],/id=2138600542514458623$/)
  }
})
test('业绩待核定仍展示行，无金额与确认为零有区别',()=>{
  const f=detailFixture({permissions:['order:payment:read']})
  f.hooks.load({kind:'performance'});f.hooks.show()
  f.reply(0,{total:1,amount:null,items:[{...f.order(1),status:'PENDING_REVIEW'}]})
  assert.equal(f.view.displayAmount.value,'待核定')
  assert.equal(f.view.showCurrencySymbol.value,false)
  assert.equal(f.view.rows.value[0].status,'待核定')
  f.actions.load(false);f.respond(1,0,0,0)
  assert.equal(f.view.displayAmount.value,'0')
  assert.equal(f.view.showCurrencySymbol.value,true)
})
test('明细自动翻页失败仍保留前页，显式重试后末页停止，下钻返回同账号不重载',()=>{
  const f=detailFixture()
  f.hooks.load({kind:'orders'});f.hooks.show();f.respond(0,1,20)
  f.actions.onScrollToLower();f.actions.onScrollToLower()
  assert.equal(f.requests.length,2)
  f.requests[1].fail('断网')
  f.actions.more()
  assert.equal(f.requests.length,2)
  assert.equal(f.view.rows.value.length,20)
  assert.equal(f.view.amount.value,'210')
  assert.equal(f.view.loadMoreError.value,'断网')
  f.actions.retryMore();f.actions.retryMore()
  assert.equal(f.requests.length,3)
  assert.equal(f.requests[1].suffix,f.requests[2].suffix)
  f.respond(2,21,1)
  f.actions.more()
  f.actions.open(f.view.rows.value[20])
  f.hooks.hide();f.hooks.show()
  assert.equal(f.requests.length,3)
  assert.equal(f.view.rows.value.length,21)
  assert.equal(f.view.loadMoreError.value,'')
})
test('明细禁止无权限、非法日期和未知类型，离开页面和撤销权限后过期响应失效',async()=>{
  for(const [route,permissions] of [
    [{kind:'orders'},['order:payment:read']],[{kind:'performance'},['order:read']],[{kind:'all'},['order:read']],
    [{kind:'sideways'},undefined],[{kind:'orders',from:'2025-12-31'},undefined],
    [{kind:'first',to:'2026-11-12'},undefined],[{kind:'unpaid',from:'2026-02-29'},undefined]
  ]){
    const f=detailFixture({permissions});f.hooks.load(route);f.hooks.show()
    assert.equal(f.requests.length,0);assert.ok(f.view.error.value)
  }
  const f=detailFixture();f.hooks.load({kind:'unpaid'});f.hooks.show();f.hooks.hide()
  f.respond(0,1,20)
  assert.equal(f.view.rows.value.length,0)
  f.hooks.show();f.respond(1,1,20);f.actions.more()
  f.session.permissions=[];await nextTick()
  f.respond(2,21,1)
  assert.equal(f.view.rows.value.length,0);assert.equal(f.view.amount.value,'')
  assert.equal(f.requests.length,3)
})

test('订单页校验行数、汇总和流水标识，留空业绩合计只能用于待核定',()=>{
  const f=detailFixture(),one=f.order(1),two=f.order(2)
  const good={items:[one,two],total:2,amount:20}
  const validate=(payload,begin=0,pending=false)=>f.wb.workbenchOrderPageError(f.asJson(payload),begin,pending)
  assert.equal(validate(good),'')
  assert.equal(validate({...good,total:22},20),'')
  assert.equal(validate({items:[],total:0,amount:0}),'')
  assert.equal(validate({...good,amount:null},0,true),'')
  assert.equal(validate({...good,items:[one,{...two,orderId:one.orderId}]}),'')
  for(const payload of [{...good,total:1.5},{...good,total:-1},{...good,total:3},{...good,items:[one,one]},
    {...good,items:[one,{...two,id:''}]},{...good,items:[one,null]},{...good,items:[one,{...two,amount:null}]},
    {...good,amount:null},{...good,amount:'0'},{total:2,amount:0,items:[]}]){
    assert.match(validate(payload),/刷新/)
  }
  assert.match(validate({...good,amount:'待核定'},0,true),/刷新/)
  assert.match(validate(good,3),/刷新/)
})
test('首页拜访服务不放行越界时间和异常分页偏移',()=>{
  const f=detailFixture(),failures=[]
  const load=(kind,from,to,begin)=>f.wb.requestWorkbenchVisits(kind,from,to,begin,()=>assert.fail(),v=>failures.push(v))
  const today='2026-11-11'
  for(const begin of [-1,0.1,1,19,21,NaN,Infinity])load('all',today,today,begin)
  load('orders',today,today,0);load('first','2025-12-31',today,0);load('effective',today,'2026-11-12',0)
  assert.equal(f.requests.length,0);assert.equal(failures.length,10)
})

test('订单与拜访续页发现重复行、数量或金额变化，保留首屏并提示从头刷新',()=>{
  for(const drift of ['duplicate','count','amount','visit']){
    const f=detailFixture();f.hooks.load({kind:drift==='visit'?'first':'orders'});f.hooks.show()
    if(drift==='visit')f.respondVisits(0,Array.from({length:20},(_,i)=>f.visit(i)),1,21)
    else f.respond(0,1,20)
    f.actions.more()
    if(drift==='visit')f.respondVisits(1,[f.visit(1)],2,21)
    else if(drift==='duplicate')f.respond(1,19,1)
    else if(drift==='count')f.respond(1,21,2,22)
    else f.reply(1,{total:21,amount:220,items:[f.order(21)]})
    assert.equal(f.view.rows.value.length,20)
    assert.equal(f.view.stalePage.value,true)
    assert.match(f.view.loadMoreError.value,/刷新/)
    f.actions.more();f.actions.retryMore();assert.equal(f.requests.length,2)
    f.actions.refresh();assert.equal(f.requests.length,3)
    assert.equal(f.view.stalePage.value,false)
    assert.equal(f.view.rows.value.length,0)
  }
})
test('客户订单只接受业务编号，隐藏时不再续页',()=>{
  const f=detailFixture();f.hooks.load({customerKey:'C2138600542514458625',name:'客户'});f.hooks.show()
  assert.equal(f.requests[0].endpoint,'customer-orders')
  assert.match(f.requests[0].suffix,/customerKey=C2138600542514458625/)
  f.respond(0,1,20);f.hooks.hide();f.actions.more();assert.equal(f.requests.length,1)
  for(const customerKey of ['C001','bad','S1&size=10']){
    const g=detailFixture();g.hooks.load({customerKey});g.hooks.show();assert.equal(g.requests.length,0)
  }
})

const reminderValues = { firstVisit: 15, overdue: 2, noOrder: 3, revisit: 51, expiring: 4, firstHours:24, noOrderDays:3, revisitDays:60 }
const reminderRights = ['crm:pool:private-read', 'sales:followup:self:read']
test('six home actions prioritize collection and differentiate assigned work and customer counts', async () => {
  const f=fixture({permissions: [...reminderRights, 'order:read','sales:visit-plan:own:read']})
  f.hooks.show()
  f.hooks.show()
  assert.equal(f.reminders.length,1)
  assert.equal(f.assigned.length,1)
  assert.equal(f.view.reminderFirstVisit.value,null)
  f.reminders[0].resolve(reminderValues)
  f.assigned[0].resolve(6)
  await new Promise(setImmediate)
  const tiles = [
    ["openMetric('unpaid')",'待回款','unpaidDisplay'],
    ['openPendingPlans','今日计划','planDisplay'],
    ["openMetric('outbound')",'待出库','outboundDisplay'],
    ["openReminder('FIRST_VISIT')",'认领待首访','reminderDisplay(reminderFirstVisit)'],
    ["openReminder('NO_ORDER')",'拜访未下单','reminderDisplay(reminderNoOrder)'],
    ["openReminder('REVISIT')",'成交待回访','reminderDisplay(reminderRevisit)']
  ]
  let previous = -1
  for (const [action,label,binding] of tiles) {
    const start = todoTemplate.indexOf('@click="'+action+'"')
    const end = todoTemplate.indexOf('@click=', start+1)
    assert.ok(start>previous, label)
    const tile = todoTemplate.slice(start,end<0?undefined:end)
    assert.ok(tile.includes('>'+label+'<') && tile.includes('{{ '+binding+' }}'),label)
    previous = start
  }
  assert.equal(f.view.reminderFirstVisit.value,15)
  assert.equal(f.view.reminderOverdue.value,2)
  assert.equal(f.view.reminderNoOrder.value,3)
  assert.equal(f.view.reminderRevisit.value,51)
  assert.equal(f.view.reminderExpiring.value,4)
  assert.equal(f.view.reminderExpiringPositive.value,true)
  assert.equal(f.view.showFollowupChip.value,true)
  f.actions.selectPeriod('month')
  assert.equal(f.reminders.length,1)
  assert.equal(f.assigned.length,1)
  const overdueChip = todoTemplate.split('@click="openReminder(\'OVERDUE\')"')[1]?.split('@click=')[0]
  assert.ok(overdueChip?.includes('首访逾期 {{ reminderOverdueText }}家'))
  assert.equal(todoTemplate.split("openReminder('FIRST_VISIT')").length-1,1)
  for(const k of ['FIRST_VISIT','OVERDUE','NO_ORDER','REVISIT','EXPIRING']){
    f.actions.openReminder(k)
    assert.equal(f.navigations.at(-1),'/pages/store-reminders/store-reminders?kind='+k)
  }
  f.actions.openFollowups()
  assert.equal(f.navigations.at(-1),'/pages/my-followups/my-followups')
  f.hooks.hide();f.hooks.show()
  assert.equal(f.reminders.length,2)
  f.reminders[1].resolve({...reminderValues, firstVisit:0,overdue:0,expiring:0})
  f.assigned[1].resolve(0)
  await new Promise(setImmediate)
  assert.equal(f.view.reminderFirstVisit.value,0)
  assert.equal(f.view.reminderOverduePositive.value,false)
  assert.equal(f.view.reminderExpiringPositive.value,false)
  assert.equal(f.view.showFollowupChip.value,false)
})
test('pending customer work is uncached and discarded on account or permission changes', async () => {
  const f=fixture({permissions:[...reminderRights]})
  f.hooks.show()
  f.session.userId='two'
  await nextTick()
  assert.equal(f.reminders.length,2)
  f.reminders[1].resolve({...reminderValues, firstVisit:38})
  f.assigned[1].resolve(4)
  await new Promise(setImmediate)
  f.reminders[0].resolve(reminderValues)
  f.assigned[0].resolve(43)
  await new Promise(setImmediate)
  assert.equal(f.view.reminderFirstVisit.value,38)
  assert.equal(f.view.followupCount.value,4)
  f.session.permissions=[]
  await nextTick()
  assert.equal(f.view.reminderFirstVisit.value,null)
  assert.equal(f.view.followupCount.value,null)
  assert.equal(f.view.hasTodoSection.value,false)
  f.actions.openReminder('REVISIT'); f.actions.openFollowups()
  assert.deepEqual(f.navigations,[])
  assert.equal(f.reminders.length,2)
  assert.equal(f.assigned.length,2)
})
test('an inconsistent overdue subset and a failed assignment use one local retry and never look like zero', async () => {
  const f=fixture({permissions:[...reminderRights]})
  f.hooks.show()
  f.reminders[0].resolve({...reminderValues,firstVisit:0})
  f.assigned[0].reject(new Error('指派同步中'))
  await new Promise(setImmediate)
  assert.equal(f.view.reminderFirstVisit.value,null)
  assert.equal(f.view.reminderDisplay(null),'—')
  assert.equal(f.view.todoHasError.value,true)
  assert.equal(f.view.errorText.value,'')
  assert.equal(f.view.showFollowupChip.value,true)
  f.actions.retryTodos();f.actions.retryTodos()
  assert.equal(f.reminders.length,2)
  assert.equal(f.assigned.length,2)
  f.reminders[1].resolve(reminderValues)
  f.assigned[1].resolve(0)
  await new Promise(setImmediate)
  assert.equal(f.view.showFollowupChip.value,false)
  assert.equal(f.view.todoHasError.value,false)
})
