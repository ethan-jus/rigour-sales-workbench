const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const { reactive, ref, computed, watch, effectScope, nextTick } = require('vue')
const route = 'pages/unfinished-visits/unfinished-visits'
const page = fs.readFileSync(__dirname + '/../app/' + route + '.uvue', 'utf8')
const source = page.split('<script setup lang="uts">')[1].split('</script>')[0]
const compiled = ts.transpileModule(source + '\nexports.api={rows,loading,error,cleared,contextIssue,statusLabel,actionLabel,reload,openRecord,backToVisits};', {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  reportDiagnostics: true
})
const flush = () => new Promise(setImmediate)
const row = (id, status = 'CHECKED_IN') => ({
  captureId: id, storeName: '示例门店', storeId: 'store', visitId: 'visit-' + id, status,
  checkedInAt: '2026-12-30T07:35:00Z', checkedOutAt: '', resultSubmitted: false, local: false
})
const pending = { ...row('offline-1', 'PENDING_SYNC'), visitId: '', local: true }
function fixture(t) {
  const hooks = {}, requests = [], opened = [], tabs = [], toasts = []
  const session = reactive({ key: 'tenant:user:1', granted: true })
  const attendance = reactive({ day: { id: 'day-1', status: 'ACTIVE' } })
  const upload = reactive({ busy: false }), refresh = reactive({ revision: 0 })
  const local = { rows: [], failure: null }
  const services = {
    '../../services/session.uts': { requireSession: () => !!session.key, hasPermission: code => code === 'sales:visit:own:read' && session.granted },
    '../../services/visits.uts': { visitReadKey: () => session.key },
    '../../services/attendance.uts': { attendance, refreshAttendance: async () => attendance.day },
    '../../services/crm.uts': { crmMessage: e => e.message },
    '../../services/visit-workbench.uts': { visitRefresh: refresh },
    '../../services/crm-media.uts': { crmUploadState: upload },
    '../../services/unfinished-visits.uts': {
      loadUnfinishedVisits: day => new Promise((resolve, reject) => requests.push({day, resolve, reject})),
      localUnfinishedVisits: day => {
        assert.equal(day, 'day-1')
        if (local.failure) throw local.failure
        return local.rows
      },
      openUnfinishedVisit: item => opened.push(item.captureId)
    }
  }
  const ctx = {
    exports: {}, require: name => services[name], ref, computed, watch, Error,
    onLoad: cb => hooks.load = cb, onShow: cb => hooks.show = cb, onHide: cb => hooks.hide = cb, onUnload: cb => hooks.unload = cb,
    uni: { switchTab: args => tabs.push(args.url), showToast: args => toasts.push(args.title) }
  }
  const scope = effectScope()
  scope.run(() => vm.runInNewContext(compiled.outputText, ctx))
  t.after(() => scope.stop())
  const enter = async (day = 'day-1') => { hooks.load({day}); hooks.show(); await flush() }
  return { a: ctx.exports.api, enter, hooks, requests, opened, tabs, toasts, attendance, session, local, upload, refresh, services }
}

test('unfinished list is registered and can only return to the visits tab for a manual punch', () => {
  const routes = JSON.parse(fs.readFileSync(__dirname + '/../app/pages.json', 'utf8'))
  assert.deepEqual(compiled.diagnostics, [])
  assert.equal(routes.pages.filter(page => page.path === route).length, 1)
  assert.ok(routes.tabBar.list.some(page => page.pagePath === 'pages/visits/visits'))
  assert.match(page, /v-if="cleared"/)
  assert.match(page, /点击「下班签退」/)
  assert.doesNotMatch(page, /punchAttendance|resumeAttendance|\/check-out|取消拜访/)
})

test('the selected visit opens once, returning refreshes it and only an acknowledged empty list offers manual checkout', async t => {
  const {a, enter, hooks, requests, opened, tabs} = fixture(t)
  await enter()
  assert.equal(requests[0].day, 'day-1')
  assert.equal(a.loading.value, true)
  a.backToVisits()
  requests[0].resolve([row('original', 'CHECKED_OUT')]); await flush()
  assert.equal(a.cleared.value, false)
  const item = a.rows.value[0]
  a.openRecord(item); a.openRecord(item)
  assert.deepEqual(opened, ['original'])
  hooks.hide(); hooks.show(); await flush()
  a.openRecord(item); a.backToVisits()
  assert.deepEqual(tabs, [])
  requests[1].resolve([]); await flush()
  assert.equal(a.cleared.value, true)
  assert.deepEqual(tabs, [])
  a.openRecord(item); a.backToVisits()
  assert.deepEqual(opened, ['original'])
  assert.deepEqual(tabs, ['/pages/visits/visits'])
})

test('unsubmitted, legacy, submitted but not checked out, and offline visits name their actual action', t => {
  const {a} = fixture(t)
  const legacy = {...row('legacy'), visitId: ''}
  assert.equal(a.actionLabel(row('open')), '继续拜访')
  assert.equal(a.actionLabel(legacy), '处理拜访')
  assert.equal(a.actionLabel({...legacy, status: 'CHECKED_OUT'}), '补交结果')
  assert.equal(a.actionLabel({...legacy, resultSubmitted: true}), '办理离店')
  assert.equal(a.statusLabel({...row('submitted'), resultSubmitted: true}), '待离店')
  assert.equal(a.actionLabel(pending), '处理同步')
  assert.equal(a.statusLabel(pending), '待同步')
})

test('failed remote read keeps local work actionable without claiming checkout is clear even with zero local rows', async t => {
  const {a, enter, requests, local, opened, tabs} = fixture(t)
  local.rows = [pending]
  await enter()
  requests[0].reject(Error('网络中断')); await flush()
  assert.match(a.error.value, /网络中断/)
  a.openRecord(a.rows.value[0]); assert.deepEqual(opened, ['offline-1'])
  local.rows = []
  const retry = a.reload(); await flush()
  requests[1].reject(Error('超时')); await retry
  assert.equal(a.rows.value.length, 0); assert.equal(a.cleared.value, false)
  a.backToVisits(); assert.deepEqual(tabs, [])
  const success = a.reload(); await flush(); requests[2].resolve([]); await success
  assert.equal(a.error.value, ''); assert.equal(a.cleared.value, true)
})

test('permission and attendance failures explicitly distinguish a local fallback from a confirmed empty day', async t => {
  const {a, enter, local, session, services, requests} = fixture(t)
  session.granted = false; local.rows = [pending]
  await enter()
  assert.equal(requests.length, 0)
  assert.match(a.error.value, /权限/); assert.equal(a.rows.value.length, 1)
  session.granted = true
  services['../../services/attendance.uts'].refreshAttendance = async () => { throw Error('无法确认考勤') }
  local.failure = Error('本机数据无法读取')
  await a.reload()
  assert.match(a.error.value, /无法确认考勤/); assert.match(a.error.value, /本机记录/)
  assert.equal(a.cleared.value, false)
})

test('late responses never expose another account, a closed work day, or a page that has already gone away', async t => {
  for (const change of ['account','newDay','closed','unload']) {
    const {a, enter, session, hooks, requests, attendance, opened} = fixture(t)
    await enter()
    if (change === 'account') session.key = 'another:user:2'
    if (change === 'newDay') attendance.day.id = 'day-2'
    if (change === 'closed') attendance.day.status = 'FINISHED'
    if (change === 'unload') hooks.unload()
    requests[0].resolve([row('private')]); await flush()
    if (change !== 'unload') assert.ok(a.contextIssue.value.length > 0)
    assert.equal(a.rows.value.length, 0); assert.equal(a.cleared.value, false)
    a.openRecord(row('private')); assert.deepEqual(opened, [])
  }
  const missing = fixture(t)
  await missing.enter('')
  assert.equal(missing.requests.length, 0); assert.ok(missing.a.contextIssue.value.length > 0)
})

test('the list refreshes on a local receipt but ignores unrelated uploads and hidden-page notifications', async t => {
  const {a, enter, requests, local, upload, hooks, refresh} = fixture(t)
  local.rows = [pending]
  await enter(); requests[0].resolve([pending]); await flush()
  upload.busy = true; await nextTick(); upload.busy = false; await flush()
  assert.equal(requests.length, 1)
  local.rows = []
  upload.busy = true; await nextTick(); upload.busy = false; await flush()
  assert.equal(requests.length, 2)
  requests[1].resolve([]); await flush(); assert.equal(a.cleared.value, true)
  hooks.hide()
  refresh.revision++; await flush()
  assert.equal(requests.length, 2)
})

test('work-day changes invalidate the visible list until the original active day is restored', async t => {
  const {a, enter, requests, attendance, opened} = fixture(t)
  attendance.day.id = 'day:one'
  await enter('day%3Aone')
  assert.equal(requests[0].day, 'day:one')
  const current = row('original')
  requests[0].resolve([current]); await flush()
  attendance.day = null; await flush()
  a.openRecord(current)
  assert.deepEqual(opened, []); assert.equal(a.rows.value.length, 0)
  attendance.day = {id: 'day:one', status: 'ACTIVE'}; await flush()
  assert.equal(requests.length, 2)
  requests[1].resolve([]); await flush()
  assert.equal(a.cleared.value, true)
})
