// Real config/parser modules with a mocked uni.request transport. Native builds
// and real DEV authorization/data checks remain separate acceptance steps.
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const test = require('node:test')
const ts = require('typescript')

class Obj {
  constructor(data) { this.data = data }
  getString(key) { return typeof this.data[key] === 'string' ? this.data[key] : null }
  getNumber(key) { return typeof this.data[key] === 'number' ? this.data[key] : null }
  getJSON(key) { return this.data[key] != null && typeof this.data[key] === 'object' && !Array.isArray(this.data[key]) ? new Obj(this.data[key]) : null }
  getArray(key) { return Array.isArray(this.data[key]) ? this.data[key].map(item => item != null && typeof item === 'object' ? new Obj(item) : item) : null }
}
function moduleFixture(name, globals = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../app/services/', name), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  })
  assert.deepEqual(compiled.diagnostics, [])
  const context = { exports: {}, ...globals }
  vm.runInNewContext(compiled.outputText, context)
  return context.exports
}
function devConfigFixture() {
  const config = moduleFixture('config.uts')
  Object.assign(config.appEnvironment, { environment: 'development', gatewayOrigin: 'http://localhost:26880', issuer: 'http://localhost:26881', clientId: 'rigour-sales-app-android-dev', redirectUri: 'uniappx://rigour-sales/auth/callback' })
  return config
}
function apiFixture() {
  const requests = [], errors = [], successes = [], tokenCalls = [], pendingTokens = []
  let holdTokens = false
  let invalidations = 0
  const session = { authenticated: true, accessToken: 'test-access', expiresAt: 200000, revision: 1, tokenVersion: 1 }
  const config = devConfigFixture()
  // Simulate UTSJSONObject's accessors, while executing the actual text parser.
  const json = moduleFixture('json.uts', { JSON: { parse: text => new Obj(JSON.parse(text)) } })
  const invalidateCompanySession = () => { session.authenticated = false; session.accessToken = ''; session.revision++; session.tokenVersion++ }
  const ensureAccessToken = (force, success, fail) => {
    tokenCalls.push(force)
    if (!session.authenticated) { fail('请先登录公司账号。'); return }
    if (force || holdTokens || session.expiresAt <= 130000) pendingTokens.push({ success, fail })
    else success(session.accessToken)
  }
  const device = { enabled: true, authorization: 'authorized', microphone: 'authorized' }
  const location = moduleFixture('location.uts', { require: () => ({recentBackgroundLocation:()=>null}), uni: {
    getSystemSetting: () => ({ locationEnabled: device.enabled }),
    getAppAuthorizeSetting: () => ({ locationAuthorized: device.authorization }),
  } })
  const modules = { './location.uts': location, './home-cache.uts': {invalidateHomeCache: () => invalidations++}, './session.uts': { session }, './auth.uts': { ensureAccessToken, invalidateCompanySession }, './config.uts': config, './json.uts': json }
  const api = moduleFixture('api.uts', {
    require: name => modules[name],
    Date: { now: () => 100000 },
    uni: { request: request => requests.push(request), getAppAuthorizeSetting: () => ({microphoneAuthorized: device.microphone}), getAppBaseInfo: () => ({ appVersionCode: '225' }) },
  })
  return {
    device, invalidations: () => invalidations, api, session, config, requests, errors, successes, tokenCalls, pendingTokens,
    holdTokens: value => { holdTokens = value },
    rotate: (token = 'renewed-access') => {
      session.accessToken = token; session.expiresAt = 300000; session.tokenVersion++
      const queued = pendingTokens.splice(0)
      queued.forEach(item => item.success(token))
    },
    request: (route = '/orders/sales') => api.requestApi(route, 'GET', null, data => successes.push(data), message => errors.push(message)),
  }
}

test('real DEV environment sends bearer-authenticated text requests to the configured gateway', () => {
  const f = apiFixture()
  assert.equal(f.config.environmentReady(), true)
  f.request()
  assert.equal(f.requests[0].url, f.config.appEnvironment.gatewayOrigin + '/api/v1/orders/sales')
  assert.equal(f.requests[0].dataType, 'text')
  assert.equal(f.requests[0].header.Authorization, 'Bearer test-access')
  assert.equal(f.requests[0].timeout, 20000)
})

test('unconfigured or invalid origins cannot make authenticated requests', () => {
  for (const overrides of [
    { clientId: '' },
    { gatewayOrigin: 'http://attacker.invalid' },
    { environment: 'production' },
  ]) {
    const f = apiFixture()
    Object.assign(f.config.appEnvironment, overrides)
    f.request()
    assert.equal(f.requests.length, 0)
    assert.match(f.errors[0], /尚未配置/)
  }
})

test('DEV HTTP origin exception accepts only the two exact loopback authorities', () => {
  const config = devConfigFixture()
  for (const origin of ['http://localhost:26880', 'http://localhost:26881']) {
    assert.equal(config.serviceOrigin(origin), origin)
    assert.equal(config.serviceOrigin(origin + '/oauth2/authorize?state=test'), origin)
  }
  for (const origin of [
    'http://localhost:268800', 'http://localhost:26880.attacker.invalid',
    'http://localhost.attacker.invalid:26880', 'http://localhost:26880@attacker.invalid',
    'http://user@localhost:26880', 'http://localhost:26880\\@attacker.invalid',
    'http://localhost:27680', 'http://localhost:27681',
    'http://127.0.0.1:26880', 'http://[::1]:26880', 'http://192.168.1.10:26880',
    'http://10.0.0.2:26880', 'http://localhost:80', 'http://localhost:26880?other=host',
  ]) assert.equal(config.serviceOrigin(origin), '', origin)
})

test('production never inherits the HTTP loopback exception', () => {
  const config = devConfigFixture()
  Object.assign(config.appEnvironment, { environment: 'production', clientId: 'company-native', redirectUri: 'com.rigour.workbench://auth/callback' })
  for (const origin of ['http://localhost:26880', 'http://localhost:26881', 'http://192.168.1.10:26880']) assert.equal(config.serviceOrigin(origin), '')
  assert.equal(config.environmentReady(), false)
  config.appEnvironment.gatewayOrigin = 'https://gateway.example.test'
  assert.equal(config.environmentReady(), false)
  config.appEnvironment.issuer = 'https://iam.example.test'
  assert.equal(config.environmentReady(), true)
})

test('HTTPS origins reject userinfo and gateways must be bare authorities', () => {
  const config = devConfigFixture()
  assert.equal(config.serviceOrigin('https://iam.example.test/oauth2/token'), 'https://iam.example.test')
  for (const origin of ['https://user@iam.example.test', 'https://iam.example.test@other.invalid', 'https://iam.example.test\\@other.invalid']) assert.equal(config.serviceOrigin(origin), '')
  Object.assign(config.appEnvironment, { environment: 'production', gatewayOrigin: 'https://gateway.example.test/api', issuer: 'https://iam.example.test', clientId: 'company-native', redirectUri: 'com.rigour.workbench://auth/callback' })
  assert.equal(config.environmentReady(), false)
  config.appEnvironment.gatewayOrigin = 'https://gateway.example.test'
  for (const issuer of ['https://iam.example.test?x=1', 'https://iam.example.test/#realm']) {
    config.appEnvironment.issuer = issuer
    assert.equal(config.environmentReady(), false)
  }
})

test('debug callback requires the exact DEV client and role-specific loopback origins', () => {
  for (const overrides of [
    { environment: 'production' }, { environment: 'staging' },
    { clientId: 'different-dev-client' }, { clientId: 'rigour-sales-app-android-dev-extra' },
    { gatewayOrigin: 'http://localhost:26881', issuer: 'http://localhost:26880' },
    { gatewayOrigin: 'https://gateway.example.test', issuer: 'https://iam.example.test' },
    { redirectUri: 'uniappx://rigour-sales/auth/callback/extra' },
    { redirectUri: 'uniappx://rigour-sales/auth/callback?extra=1' },
    { redirectUri: 'uniappx://other/auth/callback' },
  ]) {
    const config = devConfigFixture()
    Object.assign(config.appEnvironment, overrides)
    assert.equal(config.environmentReady(), false, JSON.stringify(overrides))
  }
})

test('production cannot use the Android debug client even with a formal callback', () => {
  const config = devConfigFixture()
  Object.assign(config.appEnvironment, { environment: 'production', gatewayOrigin: 'https://gateway.example.test', issuer: 'https://iam.example.test', redirectUri: 'com.rigour.workbench://auth/callback' })
  assert.equal(config.environmentReady(), false)
})

test('absolute and protocol-relative API paths never send credentials', () => {
  for (const route of ['https://attacker.invalid/orders', '//attacker.invalid/orders', 'orders']) {
    const f = apiFixture(); f.request(route)
    assert.equal(f.requests.length, 0)
    assert.match(f.errors[0], /路径无效/)
  }
})

test('real parser retains unsafe integer ids through the transport boundary', () => {
  const f = apiFixture(); f.request()
  f.requests[0].success({ statusCode: 200, data: '{"code":"OK","data":{"items":[{"id":9223372036854775807,"customerId":9007199254740993,"paidAmount":12.5}],"total":1}}' })
  const data = f.successes[0].getJSON('data')
  const row = data.getArray('items')[0]
  assert.equal(row.getString('id'), '9223372036854775807')
  assert.equal(row.getString('customerId'), '9007199254740993')
  assert.equal(row.getNumber('paidAmount'), 12.5)
  assert.equal(data.getNumber('total'), 1)
  assert.equal(f.errors.length, 0)
})

test('invalid JSON and non-object roots are failures, not empty successful datasets', () => {
  for (const text of ['<html>upstream error</html>', '{"code":"OK",', 'null', '[]', '42', '']) {
    const f = apiFixture(); f.request()
    f.requests[0].success({ statusCode: 200, data: text })
    assert.equal(f.successes.length, 0)
    assert.match(f.errors[0], /有效数据/)
  }
})

test('bare authenticated profile objects remain supported', () => {
  const f = apiFixture(); f.request('/me')
  f.requests[0].success({ statusCode: 200, data: '{"id":"u1","permissions":["order:read"]}' })
  assert.equal(f.successes[0].getString('id'), 'u1')
  assert.equal(f.errors.length, 0)
})

test('API 401 refreshes then retries once; a second current-token 401 invalidates the session', () => {
  const f = apiFixture(); f.request()
  f.requests[0].success({ statusCode: 401, data: '<html>unauthorized</html>' })
  assert.equal(f.session.authenticated, true)
  assert.equal(f.pendingTokens.length, 1)
  assert.equal(f.requests.length, 1)
  f.rotate()
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[1].header.Authorization, 'Bearer renewed-access')
  f.requests[1].success({ statusCode: 401, data: '{}' })
  assert.equal(f.session.authenticated, false)
  assert.equal(f.successes.length, 0)
  assert.equal(f.errors.length, 1)
  assert.equal(f.requests.length, 2)
})

test('a successful 401 retry returns data once and preserves the account revision', () => {
  const f = apiFixture(); f.request()
  f.requests[0].success({ statusCode: 401, data: '{}' })
  f.rotate()
  f.requests[1].success({ statusCode: 200, data: '{"code":"OK","data":{"total":4}}' })
  assert.equal(f.successes.length, 1)
  assert.equal(f.successes[0].getJSON('data').getNumber('total'), 4)
  assert.equal(f.session.revision, 1)
  assert.equal(f.errors.length, 0)
})

test('expired access token waits for renewal and never sends the old token', () => {
  const f = apiFixture(); f.session.expiresAt = 99999; f.request()
  assert.equal(f.requests.length, 0)
  assert.equal(f.session.authenticated, true)
  f.rotate()
  assert.equal(f.requests[0].header.Authorization, 'Bearer renewed-access')
})

test('a late old-token 401 reuses an already renewed token without another forced refresh', () => {
  const f = apiFixture(); f.request(); f.rotate()
  f.requests[0].success({ statusCode: 401, data: '{}' })
  assert.deepEqual(f.tokenCalls, [false, false])
  assert.equal(f.pendingTokens.length, 0)
  assert.equal(f.requests[1].header.Authorization, 'Bearer renewed-access')
})

test('even a retry 401 cannot invalidate a subsequently renewed token', () => {
  const f = apiFixture(); f.request()
  f.requests[0].success({ statusCode: 401, data: '{}' })
  f.rotate('access-two')
  f.rotate('access-three')
  f.requests[1].success({ statusCode: 401, data: '{}' })
  assert.equal(f.session.authenticated, true)
  assert.equal(f.session.accessToken, 'access-three')
  assert.equal(f.requests.length, 2)
  assert.equal(f.errors.length, 1)
})

test('a request waiting for renewal cannot be sent under a switched account', () => {
  const f = apiFixture(); f.holdTokens(true); f.request()
  f.session.revision++
  f.rotate('another-account-access')
  assert.equal(f.requests.length, 0)
  assert.match(f.errors[0], /账号已变更/)
})

test('API 403 preserves session and explicitly reports permission denial', () => {
  const f = apiFixture(); f.request()
  f.requests[0].success({ statusCode: 403, data: '{}' })
  assert.equal(f.session.authenticated, true)
  assert.equal(f.successes.length, 0)
  assert.match(f.errors[0], /权限/)
})

test('public business-code allowlist provides Chinese actionable errors', () => {
  for (const [status, code, expected] of [
    [403, 'SALES_IDENTITY_UNBOUND', /公司员工信息/],
    [403, 'SALES_PROFILE_INACTIVE', /身份尚未生效/],
    [403, 'FORBIDDEN', /权限/],
    [409, 'SALES_POLICY_NOT_FOUND', /外勤规则/],
    [409, 'SALES_VISIT_POLICY_NOT_FOUND', /拜访规则/],
    [404, 'SALES_VISIT_NOT_FOUND', /拜访记录不存在/],
  ]) {
    const f = apiFixture(); f.request()
    f.requests[0].success({ statusCode: status, data: JSON.stringify({ code, message: 'raw-java-stack-with-secret' }) })
    assert.match(f.errors[0], expected)
    assert.doesNotMatch(f.errors[0], /raw-java|secret/)
    assert.equal(f.successes.length, 0)
    assert.equal(f.session.authenticated, true)
  }
})

test('unknown or mismatched business codes never expose server messages or traces', () => {
  for (const [status, code] of [[200, 'DATABASE_STACK'], [409, 'UNKNOWN'], [500, 'SALES_IDENTITY_UNBOUND'], [200, 'SALES_IDENTITY_UNBOUND']]) {
    const f = apiFixture(); f.request()
    f.requests[0].success({ statusCode: status, data: JSON.stringify({ code, message: 'sql credentials stacktrace', trace: 'secret' }) })
    assert.equal(f.successes.length, 0)
    assert.doesNotMatch(f.errors[0], /sql|credentials|stacktrace|secret|绑定销售身份/)
  }
})

test('API response from previous account cannot populate a new account', () => {
  const f = apiFixture(); f.request(); f.session.revision++
  f.requests[0].success({ statusCode: 200, data: '{"code":"OK","data":{"items":[{"id":"old-account-order"}]}}' })
  assert.equal(f.successes.length, 0)
  assert.match(f.errors[0], /账号/)
})

test('API late 401 cannot log out a newer account', () => {
  const f = apiFixture(); f.request(); f.session.revision++
  f.requests[0].success({ statusCode: 401, data: '{}' })
  assert.equal(f.session.authenticated, true)
  assert.equal(f.session.revision, 2)
  assert.equal(f.successes.length, 0)
})

test('API delayed network failure is identified as an old-session response', () => {
  const f = apiFixture(); f.request(); f.session.revision++
  f.requests[0].fail({ errMsg: 'request:fail timeout' })
  assert.equal(f.session.authenticated, true)
  assert.match(f.errors[0], /账号/)
})

test('API network timeout is a failure, not an empty successful list', () => {
  const f = apiFixture(); f.request()
  f.requests[0].fail({ errMsg: 'request:fail timeout private trace' })
  assert.equal(f.successes.length, 0)
  assert.equal(f.errors.length, 1)
  assert.doesNotMatch(f.errors[0], /private trace/)
})

test('API HTTP 503 retains the status even when an upstream returns HTML', () => {
  const f = apiFixture(); f.request()
  f.requests[0].success({ statusCode: 503, data: '<html>stack trace</html>' })
  assert.equal(f.successes.length, 0)
  assert.match(f.errors[0], /503/)
  assert.doesNotMatch(f.errors[0], /stack trace/)
})

test('failed renewal never sends a business request with an expired token', () => {
  const f = apiFixture(); f.session.expiresAt = 99999; f.request()
  f.pendingTokens[0].fail('登录续期失败，请重新登录。')
  assert.equal(f.requests.length, 0)
  assert.equal(f.errors.length, 1)
  assert.match(f.errors[0], /续期失败/)
})

test('CRM distance rejection gives a safe actionable message', () => {
  const f = apiFixture(); f.request('/sales/work/store-visits')
  f.requests[0].success({ statusCode: 409, data: '{"code":"CRM_STORE_VISIT_OUTSIDE_RADIUS","message":"private diagnostic"}' })
  assert.equal(f.errors[0], '请到店后再开始拜访')
  assert.doesNotMatch(f.errors[0], /private/)
})


test('only successful business mutations invalidate homepage snapshots and pending read generations', () => {
  const f = apiFixture()
  const send = (method, statusCode, data) => {
    f.api.requestApi('/sales/me/visit-plans', method, null, () => {}, () => {})
    f.requests.at(-1).success({statusCode, data: JSON.stringify(data)})
  }
  send('GET', 200, {code:'OK',data:{}}); assert.equal(f.invalidations(),0)
  send('POST', 403, {code:'FORBIDDEN'}); assert.equal(f.invalidations(),0)
  send('PUT', 200, {code:'CONFLICT'}); assert.equal(f.invalidations(),0)
  for (const method of ['POST','PUT','PATCH','DELETE']) send(method,200,{code:'OK',data:{}})
  assert.equal(f.invalidations(),4)
})

test('intentional validation and conflict messages reach form fields, while mismatched responses stay generic', () => {
  for (const [status, code, message] of [[400,'VALIDATION_FAILED','请选择接待人'],[422,'VALIDATION_FAILED','请选择经营类型'],[409,'CONFLICT','门店资料已更新，请刷新后确认']]) {
    const f=apiFixture();f.request();f.requests[0].success({statusCode:status,data:JSON.stringify({code,message})});assert.equal(f.errors[0],message)
  }
  for (const [status,code,message] of [[500,'VALIDATION_FAILED','private details'],[400,'CONFLICT','private details'],[409,'CONFLICT','bad\ntrace'],[400,'BAD_REQUEST','private details']]) {
    const f=apiFixture();f.request();f.requests[0].success({statusCode:status,data:JSON.stringify({code,message})});assert.notEqual(f.errors[0],message)
  }
})

test('release prompts use the installed native build, require the minimum, and open only for the same account', async () => {
  const prompts = [], opened = [], toasts = []
  let owner = 'employee-A', minimum = 224, installed = '225'
  const url = 'https://example.org/workbench'
  const modules = {
    './crm.uts': { crmOwner: () => owner, crmObject: value => value, crmMessage: err => err.message,
      crmCall: async path => { assert.equal(path, '/sales/me/mobile-release/ios'); return new Obj({ latestBuild: 226, minimumBuild: minimum, installUrl: url }) } },
    './config.uts': { workbenchPlatform: () => 'ios' },
    '../uni_modules/uts-openSchema': { openSchema: value => opened.push(value) },
  }
  const api = moduleFixture('mobile-release.uts', { require: name => modules[name], uni: {
    getAppBaseInfo: () => ({ appVersionCode: installed }), showModal: modal => prompts.push(modal), showToast: toast => toasts.push(toast.title),
  } })
  await api.checkMobileRelease()
  assert.equal(prompts[0].title, '更新销售工作台')
  await api.checkMobileRelease()
  assert.equal(prompts.length, 1)
  minimum = 226
  await api.checkMobileRelease(true)
  assert.equal(prompts[1].title, '需要更新销售工作台')
  prompts[1].success({ confirm: true })
  owner = 'employee-B'
  prompts[0].success({ confirm: true })
  assert.deepEqual(opened, [url])
  installed = '226'
  await api.checkMobileRelease(true)
  assert.deepEqual(toasts, ['当前版本可继续使用'])
})

test('work starts recheck location even with saved coordinates and after a token refresh', () => {
  for (const platform of ['android', 'ios', 'harmony']) {
    const f = apiFixture()
    f.config.workbenchPlatform = () => platform
    const submit = path => f.api.requestApi(path, 'POST', new Obj({location: {latitude: 30, longitude: 120}}), () => {}, error => f.errors.push(error))
    f.device.authorization = 'denied'
    for (const path of ['/sales/work-days/check-in', '/sales/work-days/day/resume', '/sales/work/store-visits', '/sales/me/visits']) submit(path)
    assert.equal(f.errors.length, 4)
    assert.match(f.errors[0], /允许销售工作台使用位置/)
    assert.equal(f.requests.length, 0)
    f.device.authorization = 'authorized'
    f.device.enabled = false
    submit('/sales/work-days/check-in')
    assert.match(f.errors.at(-1), /打开手机的定位服务/)
    f.device.enabled = true
    f.device.microphone = 'denied'
    submit('/sales/me/visits')
    submit('/sales/work/store-visits')
    assert.equal(f.requests.length, 0)
    assert.match(f.errors.at(-1), /麦克风/)
    submit('/sales/work-days/check-in')
    assert.equal(f.requests.pop().header['X-Workbench-Build'], '225')
    f.device.microphone = 'authorized'
    submit('/sales/work/store-visits')
    assert.equal(f.requests[0].header['X-Workbench-Platform'], platform)
    assert.equal(f.requests[0].header['X-Workbench-Build'], '225')
    f.requests[0].success({statusCode: 401, data: '{}'})
    f.device.authorization = 'denied'
    f.rotate()
    assert.equal(f.requests.length, 1)
    submit('/sales/me/visits/visit/complete')
    assert.equal(f.requests.length, 2)
  }
})
