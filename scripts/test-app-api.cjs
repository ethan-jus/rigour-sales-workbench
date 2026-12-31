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
  const device = { enabled: true, authorization: 'authorized', microphone: 'authorized', scope:'always' }
  const location = moduleFixture('location.uts', { require: () => ({recentBackgroundLocation:()=>null,systemLocationEnabled:()=>device.enabled,fieldLocationScope:()=>device.scope}), uni: {
    getSystemSetting: () => ({ locationEnabled: device.enabled }),
    getAppAuthorizeSetting: () => ({ locationAuthorized: device.authorization, microphoneAuthorized: device.microphone }),
  } })
  const diagnostics = []
  const report = moduleFixture('work-request-diagnostics.uts', {require: () => ({recordWorkDiagnostic: (...event) => diagnostics.push(event)}), Date:{now:()=>100000}})
  const modules = { './work-request-diagnostics.uts': report, './location.uts': location, './home-cache.uts': {invalidateHomeCache: () => invalidations++}, './session.uts': { session }, './auth.uts': { ensureAccessToken, invalidateCompanySession }, './config.uts': config, './json.uts': json }
  const api = moduleFixture('api.uts', {
    require: name => modules[name],
    Date: { now: () => 100000 },
    uni: { request: request => requests.push(request), getAppAuthorizeSetting: () => ({microphoneAuthorized: device.microphone}), getAppBaseInfo: () => ({ appVersionCode: '225' }) },
  })
  return {
    diagnostics, device, invalidations: () => invalidations, api, session, config, requests, errors, successes, tokenCalls, pendingTokens,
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

test('API 401 refreshes then retries once; a second 401 fails only the business request', () => {
  const f = apiFixture(); f.request()
  f.requests[0].success({ statusCode: 401, data: '<html>unauthorized</html>' })
  assert.equal(f.session.authenticated, true)
  assert.equal(f.pendingTokens.length, 1)
  assert.equal(f.requests.length, 1)
  f.rotate()
  assert.equal(f.requests.length, 2)
  assert.equal(f.requests[1].header.Authorization, 'Bearer renewed-access')
  f.requests[1].success({ statusCode: 401, data: '{}' })
  assert.equal(f.session.authenticated, true)
  assert.match(f.errors[0], /服务未接受/)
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
  f.api.requestApi('/sales/me/work-diagnostics','POST',{events:[]},()=>{},()=>{})
  f.requests.at(-1).success({statusCode:200,data:JSON.stringify({code:'OK',data:{acceptedEventIds:[]}})})
  assert.equal(f.invalidations(),0)
  send('POST', 403, {code:'FORBIDDEN'}); assert.equal(f.invalidations(),0)
  send('PUT', 200, {code:'CONFLICT'}); assert.equal(f.invalidations(),0)
  for (const method of ['POST','PUT','PATCH','DELETE']) send(method,200,{code:'OK',data:{}})
  assert.equal(f.invalidations(),4)
})

test('read-only WeCom POSTs preserve list position but real changes still invalidate cached workbench reads', () => {
  const f = apiFixture()
  const complete = (path, method='POST') => {
    f.api.requestApi(path,method,{},()=>{},()=>{})
    f.requests.at(-1).success({statusCode:200,data:JSON.stringify({code:'OK',data:{}})})
  }
  for (const path of ['/crm/wecom/contacts/query','/crm/wecom/contact-status','/crm/wecom/contact-status']) complete(path)
  assert.equal(f.invalidations(),0)
  for (const path of ['/crm/stores/reminders/123/contact-records','/crm/wecom/contacts/123/link','/crm/wecom/contact-status/update']) complete(path)
  complete('/crm/wecom/contacts/query','DELETE')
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

function releaseFixture(storage = new Map()) {
  const state = { installed: 225, page:'pages/login/login', minimum:224, latest:226, mode:'RECOMMENDED', offline:false }
  const previous=[], opened=[], notices=[], requests=[]
  const installUrl='https://example.org/workbench'
  class ReleaseJson extends Obj {
    getJSON(key) { return this.data[key] == null ? null : new ReleaseJson(this.data[key]) }
    toJSON() { return this.data }
  }
  const mods={
    vue:{ reactive:value=>value },
    './session.uts':{session:{authenticated:false,restoring:false}},
    './crm.uts':{ crmOwner:()=>'' },
    './config.uts':{workbenchPlatform:()=>'ios',appEnvironment:{gatewayOrigin:'https://service.example.org'}},
    './json.uts':{rawJsonDataType:()=>'text',parseApiJson:value=>new ReleaseJson(JSON.parse(value))},
    '../uni_modules/uts-openSchema':{openSchema:value=>opened.push(value)}
  }
  const api=moduleFixture('mobile-release.uts',{require:name=>mods[name],getCurrentPages:()=>[...previous,state.page].map(route=>({route})),uni:{
    getAppBaseInfo:()=>({appVersionCode:String(state.installed)}),
    getStorageSync:key=>storage.get(key)||'',setStorageSync:(key,value)=>storage.set(key,value),
    reLaunch:opts=>{previous.length=0;state.page=opts.url.slice(1);opts.complete?.({})},
    navigateTo:opts=>{previous.push(state.page);state.page=opts.url.slice(1);opts.complete?.({})},
    navigateBack:opts=>{state.page=previous.pop();opts.complete?.({})},showToast:m=>notices.push(m.title),
    request:opts=>{
      requests.push(opts.url)
      if(state.offline){opts.fail({});return}
      opts.success({statusCode:200,data:JSON.stringify({code:'OK',data:{minimumBuild:state.minimum,latestBuild:state.latest,
        installUrl,notes:'',optionalUpdateMode:state.mode}})})
    }
  }})
  return {api,state,storage,previous,opened,notices,requests,installUrl}
}

test('required release gates a logged-out launch, return from installer, cold offline launch and server rollback',async()=>{
  const f=releaseFixture();f.state.minimum=226
  await f.api.checkMobileRelease()
  assert.equal(f.state.page,'pages/mobile-update/mobile-update');assert.equal(f.previous.length,0)
  assert.deepEqual(f.requests,['https://service.example.org/api/v1/sales/mobile-release/ios'])
  f.api.cancelOptionalUpdate();assert.equal(f.state.page,'pages/mobile-update/mobile-update')
  f.api.installUpdate();assert.deepEqual(f.opened,[f.installUrl])
  await f.api.checkMobileRelease();assert.equal(f.state.page,'pages/mobile-update/mobile-update')
  const next=releaseFixture(f.storage);next.state.offline=true;await next.api.checkMobileRelease()
  assert.equal(next.state.page,'pages/mobile-update/mobile-update')
  next.state.offline=false;next.state.minimum=225;next.state.mode='SILENT';await next.api.checkMobileRelease()
  assert.equal(next.state.page,'pages/login/login');assert.equal(next.previous.length,0)
  const installed=releaseFixture(f.storage);installed.state.installed=226;await installed.api.checkMobileRelease()
  assert.equal(installed.state.page,'pages/login/login')
  const page=fs.readFileSync(path.join(__dirname,'../app/pages/mobile-update/mobile-update.uvue'),'utf8')
  assert.match(page,/>立即更新<\/button>/);assert.match(page,/<button v-if="!releaseGate.required".*>取消<\/button>/);assert.match(page,/if \(releaseGate.required\) return true/)
})

test('recommended update can be dismissed across relaunch, silent updates only open on explicit request',async()=>{
  const f=releaseFixture()
  await f.api.checkMobileRelease();assert.equal(f.state.page,'pages/mobile-update/mobile-update');assert.equal(f.api.releaseGate.required,false)
  f.api.cancelOptionalUpdate();assert.equal(f.state.page,'pages/login/login')
  const next=releaseFixture(f.storage);await next.api.checkMobileRelease();assert.equal(next.state.page,'pages/login/login')
  const silent=releaseFixture();silent.state.latest=227;silent.state.mode='SILENT'
  await silent.api.checkMobileRelease();assert.equal(silent.state.page,'pages/login/login')
  await silent.api.checkMobileRelease(true);assert.equal(silent.state.page,'pages/mobile-update/mobile-update')
  silent.api.installUpdate();assert.deepEqual(silent.opened,[silent.installUrl]);assert.equal(silent.state.page,'pages/login/login')
  await next.api.checkMobileRelease(true);next.state.minimum=226;await next.api.checkMobileRelease(true)
  assert.equal(next.api.releaseGate.required,true);assert.equal(next.previous.length,0)
})

test('work starts recheck location even with saved coordinates and after a token refresh', () => {
  for (const platform of ['android', 'ios', 'harmony']) {
    const f = apiFixture()
    f.config.workbenchPlatform = () => platform
    f.device.scope='foreground'
    f.api.requestApi('/sales/work-days/check-in','POST',new Obj({}),()=>{},error=>f.errors.push(error))
    assert.match(f.errors.pop(),/始终允许/); assert.equal(f.requests.length,0)
    f.device.scope='always'
    const submit = path => f.api.requestApi(path, 'POST', new Obj({location: {latitude: 30, longitude: 120}, checkout: {idempotencyKey: 'checkout'}}), () => {}, error => f.errors.push(error))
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
    for (const path of ['/sales/work-days/check-in','/sales/work-days/day/check-out','/sales/me/visits/id/check-out','/sales/me/visits/id/complete']) submit(path)
    assert.equal(f.requests.length,0)
    for (const path of ['/sales/me/visits/id/interrupt','/sales/me/visits/id/cancel','/sales/work-days/day/interruptions']) submit(path)
    assert.equal(f.requests.splice(0).length,3)
    f.device.microphone = 'authorized'
    submit('/sales/work/store-visits')
    assert.equal(f.requests[0].header['X-Workbench-Platform'], platform)
    assert.equal(f.requests[0].header['X-Workbench-Build'], '225')
    f.requests[0].success({statusCode: 401, data: '{}'})
    f.device.authorization = 'denied'
    f.rotate()
    assert.equal(f.requests.length, 1)
    submit('/sales/me/visits/visit/complete')
    assert.equal(f.requests.length, 1)
    f.api.requestApi('/sales/me/visits/visit/complete','POST', new Obj({result:{},checkout:null}),()=>{},error=>f.errors.push(error))
    assert.equal(f.requests.length, 2)
  }
})

test('work request receipts correlate the HTTP decision without capturing coordinates or messages', () => {
  const f = apiFixture()
  f.api.requestApi('/sales/work/store-visits', 'POST', {requestId:'crm-m1b2c3d4-1234abc', longitude:120}, () => {}, () => {})
  f.requests[0].success({statusCode:409, data:JSON.stringify({code:'CRM_STORE_VISIT_OUTSIDE_RADIUS',
    requestId:'fea1eac26425402788a70dab93085921', message:'internal private message'})})
  assert.deepEqual(JSON.parse(JSON.stringify(f.diagnostics)), [['VISIT_ENTRY','HTTP_FAILED',{
    durationMs:0,operationId:'crm-m1b2c3d4-1234abc',httpStatus:409,requestId:'fea1eac26425402788a70dab93085921',
    serviceCode:'CRM_STORE_VISIT_OUTSIDE_RADIUS', reason:'REJECTED'}]])
  f.api.requestApi('/sales/me/work-diagnostics', 'POST', {}, () => {}, () => {})
  f.requests[1].fail({errMsg:'timeout'})
  assert.equal(f.diagnostics.length,1)
})

test('visit recovery recognizes transient transport failures only',()=>{
  for(const status of [0,408,500,502,503,504,400,401,403,409,429]){
    const f=apiFixture(); f.request()
    if(status===0) f.requests[0].fail({errMsg:'request:fail network'})
    else f.requests[0].success({statusCode:status,data:'{}'})
    assert.equal(f.api.isTransientReadError(f.errors[0]),[0,408,500,502,503,504].includes(status))
  }
  const f=apiFixture(); f.request(); f.requests[0].fail({errMsg:'timeout'})
  assert.equal(f.api.isTransientReadError(f.errors[0]),true)
})

test('only the workday unfinished reason or legacy active-visit response triggers checkout recovery',()=>{
 const {api}=apiFixture()
 const expected=api.apiErrorMessage('UNFINISHED_VISITS',409)
 const reason={field:'workDayId',reason:'UNFINISHED_VISITS'}
 for(const payload of [{details:[reason]},{message:'请先结束进行中的拜访再签退工作日'}]){
  assert.equal(api.apiResponseErrorMessage('SALES_WORK_DAY_INVALID_STATE',409,new Obj(payload)),expected)
 }
 for(const payload of [{details:[{...reason,field:'other'}]},{details:[]},{message:'状态变化'}]){
  assert.notEqual(api.apiResponseErrorMessage('SALES_WORK_DAY_INVALID_STATE',409,new Obj(payload)),expected)
 }
})
