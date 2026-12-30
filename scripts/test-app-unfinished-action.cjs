const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const ts = require('typescript')
const { reactive, ref, computed, watch, effectScope, nextTick } = require('vue')

const day = 'fcfced75-0087-44f4-91f2-467fd544bf27'
const capture = '89e4778b-9613-4634-8698-d933bd69fd72'
const path = '/sales/me/visits/' + capture
const at = new Date().toISOString()
const out = { status: 'CHECKED_OUT', checkedOutAt: at }
const submitted = { resultSubmittedAt: at }
const crm = { ...submitted, targetType: 'CRM_STORE' }
const flush = () => new Promise(setImmediate)
const page = fs.readFileSync(__dirname + '/../app/pages/unfinished-action/unfinished-action.uvue', 'utf8')
const script = page.split('<script setup lang="uts">')[1].split('</script>')[0]
const code = ts.transpileModule(script + `
  exports.view = { phase, busy, error, contextIssue, storeName, outcome, kpName, kpPhone, intention, note, saveError,
    chooseOutcome, chooseIntention, retryRecording, retainOnly, submit, reload, back }
`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText

function object(values) {
  const out = { ...values }
  Object.defineProperties(out, {
    getString: { value: key => typeof out[key] === 'string' ? out[key] : null },
    getJSON: { value: key => out[key] == null ? null : object(out[key]) }
  })
  return out
}

async function fixture(t, detail = {}, options = {}) {
  const session = reactive({
    tenantId: 'tenant', userId: 'seller', revision: 1, authenticated: true,
    permissions: ['sales:visit:own:read', 'sales:visit:own:write'], ...options.session
  })
  const owner = () => session.authenticated ? [session.tenantId, session.userId, session.revision, ...session.permissions].join(':') : ''
  const attendance = reactive({
    day: { id: day, status: 'ACTIVE' }, serverOffset: 1500, captureUntil: Date.now() + 3600000, ...options.attendance
  })
  const recorder = reactive({ captureId: '', owner: '', phase: 'idle', missingSegment: false })
  const visit = {
    id: capture, workDayId: day, targetType: 'MY_STORE', status: 'CHECKED_IN', checkedInAt: at,
    checkedOutAt: null, resultSubmittedAt: null, endReason: null, targetSnapshot: { storeName: '测试门店' }, ...detail
  }
  const fix = { observedAt: Date.now(), location: { source: 'APP_NATIVE', longitude: 119, latitude: 31, accuracyMeters: 21 } }
  const calls = [], writes = [], locations = [], media = [], navigation = [], prompts = [], hooks = {}
  const control = { local: null, recent: true, confirm: false }
  async function crmCall(url, method = 'GET', body = null) {
    const call = { method, url, body: JSON.parse(JSON.stringify(body)) }
    calls.push(call)
    if (method !== 'GET') writes.push(call)
    if (control.before) await control.before(call)
    if (method === 'PUT') Object.assign(visit, submitted)
    if (method === 'POST') Object.assign(visit, out)
    if (control.after) await control.after(call)
    return { data: object(visit) }
  }
  const services = {
    session: { session, requireSession: () => session.authenticated, hasPermission: p => session.permissions.includes(p) },
    visits: { visitReadKey: owner },
    attendance: { attendance, refreshAttendance: async force => {
      assert.equal(force, true)
      if (control.refresh) await control.refresh()
      return attendance.day
    } },
    crm: {
      crmCall, crmObject: r => r.data, crmMessage: e => e.message, crmId: () => 'event-' + writes.length,
      workFixTimeoutReporter: () => () => {},
      crmLocationEvidence: async maximum => {
        locations.push(maximum)
        if (control.locate) await control.locate()
        return fix
      },
      crmRecentVisitLocation: (point, maximum) => control.recent && point === fix && maximum === 50 ? point.location : null
    },
    'visit-policy': { visitCaptureRules: async id => { assert.equal(id, capture); return { maximumLocationAccuracyMeters: 50 } } },
    'visit-workbench': { visitBoardTime: () => '10:00', rememberVisitReceipt: (...args) => media.push(['receipt', ...args]) },
    'crm-media': {
      crmRecorder: recorder, crmMediaOwner: owner,
      crmFinishRecording: async (...args) => { media.push(['finish', ...args]); if (control.finish) await control.finish() },
      crmCompleteRecording: id => media.push(['queue', id]), crmRetryRecording: () => media.push(['retry']),
      crmRetainWithoutRecording: async (id, current) => {
        assert.ok(current())
        media.push(['retain', id]); recorder.phase = 'idle'; recorder.missingSegment = false
      }
    },
    'crm-departure': { stopCrmDeparture: id => media.push(['stop', id]) },
    'offline-visit': { localVisit: () => control.local, removeLocalVisit: (...args) => media.push(['remove', ...args]) },
    'customer-cache': { invalidateCustomerCache: () => media.push(['invalidate']) }
  }
  const context = {
    exports: {}, require: n => services[n.split('/').pop().replace('.uts', '')], ref, computed, watch,
    onLoad: f => hooks.load = f, onShow: f => hooks.show = f, onHide: f => hooks.hide = f, onUnload: f => hooks.unload = f,
    getCurrentPages: () => options.pages ?? [{ route: 'pages/unfinished-visits/unfinished-visits' }, {}],
    uni: {
      showToast: () => {}, navigateBack: () => navigation.push('back'), redirectTo: v => navigation.push(v.url),
      switchTab: v => navigation.push(v.url), showModal: v => { prompts.push(v.title); v.success({ confirm: control.confirm }) }
    }
  }
  const scope = effectScope()
  scope.run(() => vm.runInNewContext(code, context))
  t.after(() => { hooks.unload(); scope.stop() })
  hooks.load({ day, capture, ...options.params })
  hooks.show()
  await flush()
  return { v: context.exports.view, visit, hooks, owner, session, attendance, recorder, fix,
    calls, writes, locations, media, navigation, prompts, control }
}

test('旧门店单无默认结果，关键人信息必须完整，提交后仍需单独点击定位离店', async t => {
  const { v, calls, writes, locations, navigation, fix, attendance } = await fixture(t)
  assert.deepEqual(calls, [{ method: 'GET', url: path, body: null }])
  assert.equal(v.storeName.value, '测试门店')
  assert.equal(v.phase.value, 'RESULT')
  assert.equal(v.outcome.value, '')
  await v.submit('CHECKOUT')
  await v.submit('RESULT')
  assert.match(v.error.value, /实际拜访/)
  v.chooseOutcome('CONTACTED')
  v.kpName.value = ' 店长 '
  v.kpPhone.value = ' 12345 '
  await v.submit('RESULT')
  assert.match(v.error.value, /合作意向/)
  v.chooseIntention('MEDIUM')
  v.kpPhone.value = ' '
  await v.submit('RESULT')
  v.kpPhone.value = '12345'
  v.kpName.value = 'a'.repeat(129)
  await v.submit('RESULT')
  assert.match(v.error.value, /过长/)
  assert.equal(writes.length, 0)
  v.kpName.value = ' 店长 '
  await Promise.all([v.submit('RESULT'), v.submit('RESULT')])
  assert.deepEqual(writes, [{ method: 'PUT', url: path + '/result', body: {
    contactOutcome: 'CONTACTED', kpName: '店长', kpPhone: '12345', intentionLevel: 'MEDIUM', resultNote: null
  } }])
  assert.equal(v.phase.value, 'CHECKOUT')
  assert.equal(v.kpPhone.value, '')
  assert.deepEqual(locations, [])
  assert.deepEqual(navigation, [])
  await Promise.all([v.submit('CHECKOUT'), v.submit('CHECKOUT')])
  assert.deepEqual(locations, [50])
  assert.equal(writes.length, 2)
  assert.deepEqual(writes[1], { method: 'POST', url: path + '/check-out', body: {
    idempotencyKey: 'event-1', deviceEventId: 'event-1',
    clientOccurredAt: new Date(fix.observedAt + attendance.serverOffset).toISOString(), location: fix.location
  } })
  assert.deepEqual(navigation, ['back'])
})

test('已离店的旧 POI 单只补交实际结果，未接触情况均要求说明，不带入关键人信息', async t => {
  for (const code of ['STORE_CLOSED', 'KP_ABSENT', 'REFUSED', 'OTHER_NO_CONTACT']) {
    const { v, writes, locations, navigation } = await fixture(t, { ...out, targetType: 'POI' })
    v.chooseOutcome('CONTACTED'); v.kpName.value = '旧称呼'; v.kpPhone.value = '12345'; v.chooseIntention('NONE')
    v.chooseOutcome(code)
    v.note.value = '   '
    await v.submit('RESULT')
    assert.match(v.error.value, /现场说明/)
    assert.equal(writes.length, 0)
    v.note.value = ' 现场情况 '
    await v.submit('RESULT')
    assert.deepEqual(writes, [{ method: 'PUT', url: path + '/result', body: {
      contactOutcome: code, kpName: null, kpPhone: null, intentionLevel: null, resultNote: '现场情况'
    } }])
    assert.deepEqual(locations, [])
    assert.deepEqual(navigation, ['back'])
  }
})

test('回执丢失先核实服务端，已保存不再覆盖，离店即时判定成功仍返回列表', async t => {
  const { v, visit, control, writes, navigation } = await fixture(t)
  v.chooseOutcome('REFUSED'); v.note.value = '拒绝接待'
  control.after = ({ method }) => { if (method === 'PUT') throw Error('网络断开') }
  await v.submit('RESULT')
  assert.match(v.error.value, /网络断开/)
  assert.equal(v.note.value, '拒绝接待')
  await v.submit('RESULT')
  assert.equal(writes.length, 1)
  assert.equal(v.phase.value, 'CHECKOUT')
  control.after = ({ method }) => { if (method === 'POST') visit.endReason = 'EFFECTIVE' }
  await v.submit('CHECKOUT')
  assert.deepEqual(navigation, ['back'])
  assert.equal(writes.length, 2)
})

test('CRM 已提交只定位离店，收到有效回执后才处理对应的本机记录和录音', async t => {
  const { v, owner, recorder, media, control, writes, navigation } = await fixture(t, crm)
  Object.assign(recorder, { captureId: capture, owner: owner(), phase: 'recording' })
  control.local = { ended: 0, server: capture, kit: { day } }
  await v.submit('RESULT')
  assert.equal(writes.length, 0)
  control.before = ({ method }) => { if (method === 'POST') assert.deepEqual(media, [['finish', capture, true]]) }
  await v.submit('CHECKOUT')
  assert.deepEqual(writes.map(x => [x.method, x.url]), [['POST', path + '/check-out']])
  assert.deepEqual(media, [['finish', capture, true], ['remove', owner(), capture], ['receipt', capture, 'SUBMITTED', at],
    ['stop', capture], ['queue', capture], ['invalidate']])
  assert.deepEqual(navigation, ['back'])
})

test('CRM 录音保存失败可重试，缺失段须本人确认后保留，不自动离店', async t => {
  const { v, owner, recorder, media, control, writes, locations, prompts } = await fixture(t, crm)
  Object.assign(recorder, { captureId: capture, owner: owner(), phase: 'save-error', missingSegment: true })
  assert.ok(v.saveError.value)
  await v.submit('CHECKOUT')
  v.retryRecording()
  await v.retainOnly()
  assert.deepEqual(media, [['retry']])
  control.confirm = true
  await v.retainOnly()
  assert.equal(prompts.length, 2)
  assert.deepEqual(media, [['retry'], ['retain', capture]])
  assert.equal(v.saveError.value, false)
  assert.deepEqual(writes, [])
  assert.deepEqual(locations, [])
})

test('自动离店或其它设备已处理时不重复提交，不清理离线待上传记录或其它录音', async t => {
  for (const afterLocate of [false, true]) {
    const { v, visit, recorder, control, writes, locations, media, navigation } = await fixture(t, crm)
    Object.assign(recorder, { captureId: capture, owner: 'other', phase: 'recording' })
    control.local = { ended: 100, server: capture, kit: { day } }
    if (afterLocate) control.locate = () => Object.assign(visit, out)
    else Object.assign(visit, out)
    await v.submit('CHECKOUT')
    assert.deepEqual(locations, afterLocate ? [50] : [])
    assert.deepEqual(writes, [])
    assert.ok(!media.some(([operation]) => ['remove', 'finish'].includes(operation)))
    assert.deepEqual(navigation, ['back'])
  }
})

test('定位失效、工作日截止、离店前读取失败均不提交离店，不伪造定位', async t => {
  for (const failure of ['stale', 'expired', 'network', 'gps']) {
    const { v, control, attendance, writes, navigation } = await fixture(t, submitted)
    control.locate = () => {
      if (failure === 'stale') control.recent = false
      if (failure === 'expired') attendance.captureUntil = Date.now()
      if (failure === 'network') control.before = () => { throw Error('网络断开') }
      if (failure === 'gps') throw Error('无法定位')
    }
    await v.submit('CHECKOUT')
    assert.ok(v.error.value.length > 0)
    assert.deepEqual(writes, [])
    assert.deepEqual(navigation, [])
    assert.equal(v.busy.value, false)
  }
})

test('非本工作日、异常结束、未提交 CRM、回执字段缺失和不支持的类型不得进入轻量流程', async t => {
  for (const invalid of [
    { id: day }, { workDayId: capture }, { status: 'CANCELLED' }, { status: 'PENDING_REVIEW' },
    { endReason: 'PERMISSION_LOST' }, { ...out, endReason: 'WORK_DAY_CUTOFF' }, { ...out, endReason: 'TEMPORARY_H5' },
    { ...out, endReason: 'EFFECTIVE' }, { targetType: 'CRM_STORE' }, { targetType: 'unknown' },
    { checkedOutAt: at }, { status: 'CHECKED_OUT' }, { resultSubmittedAt: 'bad' }, { checkedInAt: null }
  ]) {
    const { v, writes, locations } = await fixture(t, invalid)
    assert.equal(v.phase.value, '')
    assert.ok(v.error.value.length > 0)
    await v.submit('RESULT'); await v.submit('CHECKOUT')
    assert.deepEqual(writes, [])
    assert.deepEqual(locations, [])
  }
})

test('入口不接受伪造参数、账号缺失、缺少读写权限和已签退工作日', async t => {
  for (const options of [
    { params: { capture: '../unsafe' } }, { params: { day: capture } }, { session: { tenantId: '' } },
    { session: { authenticated: false } }, { session: { permissions: ['sales:visit:own:read'] } },
    { session: { permissions: ['sales:visit:own:write'] } }, { attendance: { day: { id: day, status: 'FINISHED' } } }
  ]) {
    const { v, calls } = await fixture(t, submitted, options)
    assert.ok(v.contextIssue.value.length > 0)
    await v.submit('CHECKOUT')
    assert.deepEqual(calls, [])
  }
})

test('提交前重新确认身份与单据，账号或目标变化时不能发出写请求', async t => {
  const { v, visit, session, writes } = await fixture(t)
  v.chooseOutcome('STORE_CLOSED'); v.note.value = '暂停营业'
  visit.targetType = 'POI'
  await v.submit('RESULT')
  assert.match(v.error.value, /不一致/)
  session.revision++
  await nextTick()
  assert.equal(v.note.value, '')
  assert.equal(v.storeName.value, '')
  await v.submit('RESULT')
  assert.equal(writes.length, 0)
})

test('定位期间切换账号、工作日、权限、页面或重入不会使用迟到结果', async t => {
  for (const change of ['account', 'day', 'permission', 'reopen', 'unload']) {
    const { v, hooks, control, session, attendance, writes, navigation, media } = await fixture(t, crm)
    control.locate = () => {
      if (change === 'account') session.userId = 'other'
      if (change === 'day') attendance.day = null
      if (change === 'permission') session.permissions.pop()
      if (change === 'reopen') { hooks.hide(); hooks.show() }
      if (change === 'unload') hooks.unload()
    }
    await v.submit('CHECKOUT')
    await flush()
    assert.deepEqual(writes, [])
    assert.deepEqual(navigation, [])
    assert.deepEqual(media, [])
    assert.equal(v.phase.value, change === 'reopen' ? 'CHECKOUT' : '')
  }
})

test('离店响应返回时切换账号或单据不匹配，禁止清理、跳转和报告成功', async t => {
  for (const change of ['account', 'visit']) {
    const { v, visit, control, session, writes, navigation, media } = await fixture(t, crm)
    control.after = ({ method }) => {
      if (method !== 'POST') return
      if (change === 'account') session.tenantId = 'other'
      else visit.id = day
    }
    await v.submit('CHECKOUT')
    assert.equal(writes.length, 1)
    assert.deepEqual(navigation, [])
    assert.deepEqual(media, [])
  }
})

test('仅展示手动提交和定位离店，没有取消、静默补录、自动代签路径', async t => {
  assert.doesNotMatch(page, /取消拜访|\/cancel|\/auto-check-out|\/complete['"]|setInterval\(/)
  assert.match(page, /@click="checkout">获取当前位置并离店/)
  const { v, navigation } = await fixture(t, { ...out, ...submitted }, { pages: [{}] })
  assert.equal(v.phase.value, 'DONE')
  v.back()
  assert.deepEqual(navigation, ['/pages/unfinished-visits/unfinished-visits?day=' + day])
})
