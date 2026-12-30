// API mock state tests only. This does not compile UTS to native code, exercise
// microphones/GPS, or establish background recording and crash recovery support.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('typescript')

const appRoot = path.resolve(__dirname, '../app')
const flushCallbacks = () => new Promise((resolve) => setImmediate(resolve))

function selectAppBranch(source, app) {
  const active = [true]
  return source.split('\n').filter((line) => {
    const directive = line.match(/^\s*\/\/ #(ifdef|ifndef) (.+)$/)
    if (directive) {
      const matches = directive[2].split('||').some(flag => app && (flag.trim() === 'APP' || flag.trim() === app))
      active.push(active.at(-1) && (directive[1] === 'ifdef' ? matches : !matches))
      return false
    }
    if (line.match(/^\s*\/\/ #endif$/)) { active.pop(); return false }
    return active.at(-1)
  }).join('\n')
}

function loadService(name, app, uni, clock = Date, background = { recentBackgroundLocation: () => null }) {
  const source = selectAppBranch(fs.readFileSync(path.join(appRoot, 'services', name), 'utf8'), app)
  const result = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  })
  assert.deepEqual(result.diagnostics, [], 'UTS-compatible TypeScript syntax check')
  const module = { exports: {} }
  new Function('exports', 'module', 'uni', 'Date', 'require', result.outputText)(module.exports, module, uni, clock, () => background)
  return module.exports
}

function harness(platform=true, files=new Map(), storage=new Map()) {
  const handlers = new Map()
  const removed = []
  const unlinks = []
  const copies = []
  const writes = []
  let now = 10000
  let startOptions = null
  let startCount = 0
  let stopCount = 0
  let resumeCount = 0
  const recorder = {
    start: (options) => { startOptions = options; startCount += 1 },
    pause() {}, resume() { resumeCount++ }, stop: () => { stopCount += 1 },
  }
  for (const event of ['Start', 'Pause', 'Resume', 'Stop', 'Error', 'InterruptionBegin', 'InterruptionEnd']) {
    recorder['on' + event] = (callback) => handlers.set(event, [...(handlers.get(event) || []), callback])
    recorder['off' + event] = () => { removed.push(event); handlers.delete(event) }
  }
  const fileSystem = {
    getFileInfo: options => queueMicrotask(() => {
      const value=files.get(options.filePath)
      if(value==null) options.fail({errMsg:'No such file or directory'})
      else {
        const bytes=Buffer.from(value)
        options.success({size:bytes.length,digest:require('node:crypto').createHash('sha256').update(bytes).digest('hex')})
      }
    }),
    access: (options) => queueMicrotask(() => {
      if (options.path === '/data/rigour-capture' || files.has(options.path)) options.success({})
      else options.fail({ errMsg: 'File missing', errCode:1300002 })
    }),
    mkdir: (options) => queueMicrotask(() => options.success({})),
    unlink: options => { unlinks.push(options.filePath); files.delete(options.filePath); queueMicrotask(() => options.success?.({})) },
    copyFile: (options) => copies.push(options),
    writeFile: (options) => writes.push(options),
    readdir: (options) => queueMicrotask(() => options.success({ files: [...files.keys()].map((name) => path.basename(name)) })),
    readFile: (options) => queueMicrotask(() => files.has(options.filePath) ? options.success({ data: files.get(options.filePath) }) : options.fail({errCode:1300002,errMsg:'File missing'})),
  }
  const service = loadService('capture.uts', platform, {
    env: { USER_DATA_PATH: '/data' },
    getStorageInfoSync: () => ({keys:[...storage.keys()]}), getStorageSync:key=>storage.get(key),
    setStorageSync:(key,value)=>storage.set(key,value), removeStorageSync:key=>storage.delete(key),
    convert2AbsFullPath:path=>path.replace('unifile://temp/','/tmp/'),
    getRecorderManager: () => recorder,
    getFileSystemManager: () => fileSystem,
  }, { now: () => now })
  const states = []
  const session = service.createCaptureSession((state) => states.push(state))
  return {
    service, session, states, files, storage, removed, copies, writes, unlinks, fileSystem,
    setTime: (value) => { now = value },
    getStartOptions: () => startOptions,
    getStartCount: () => startCount,
    getStopCount: () => stopCount,
    getResumeCount: () => resumeCount,
    getListeners: (name) => [...(handlers.get(name) || [])],
    event: (name, result = {}) => [...(handlers.get(name) || [])].forEach((callback) => callback(result)),
    completeCopy: (error = null) => {
      const request = copies.shift()
      assert.ok(request, 'copy request exists')
      if (error) request.fail({ errMsg: error })
      else { files.set(request.destPath,files.get(request.srcPath) ?? 'mock audio bytes'); request.success({}) }
    },
    completeWrite: (error = null) => {
      const request = writes.shift()
      assert.ok(request, 'metadata request exists')
      if (error) request.fail({ errMsg: error })
      else { files.set(request.filePath, request.data); request.success({}) }
    },
  }
}

async function stopWithFile(h) {
  h.session.stop()
  h.event('Stop', { tempFilePath: '/tmp/capture.aac' })
  await flushCallbacks()
}

const visitBinding = {owner:'tenant:user',captureId:'visit',clockOffsetMs:250}
function startVisit(h) {
  const capture=h.service.createVisitCaptureSession(state=>h.states.push(state),visitBinding,300000,()=>true)
  capture.start();h.event('Start')
  return capture
}
test('five-minute Android stop tolerates delayed file visibility, URI paths and a failed native copy without extending time',async()=>{
  const h=harness('APP-ANDROID'), capture=startVisit(h)
  h.setTime(311500)
  h.event('Stop',{tempFilePath:'file:///tmp/live%20visit.aac'})
  await flushCallbacks()
  assert.equal(capture.snapshot().phase,'saving')
  const bytes=new Uint8Array([3,2,1]).buffer
  h.files.set('/tmp/live visit.aac',bytes)
  await new Promise(resolve=>setTimeout(resolve,240))
  assert.equal(h.copies[0].srcPath,'/tmp/live visit.aac')
  h.completeCopy('No such file or directory');await flushCallbacks()
  assert.equal(h.writes[0].data,bytes)
  h.completeWrite();await flushCallbacks()
  assert.equal(capture.snapshot().phase,'saving')
  h.completeWrite();await flushCallbacks()
  const {savedClip,phase}=capture.snapshot()
  assert.equal(phase,'saved');assert.equal(savedClip.activeDurationEstimateMs,300000)
  assert.equal(savedClip.savedAt,311500);assert.equal(savedClip.clockOffsetMs,250)
  assert.equal(h.storage.size,0);assert.equal(h.files.get('/tmp/live visit.aac'),bytes)
  assert.equal(h.unlinks.length,0)
})
test('a failed index is recoverable from a verified copy after restart without a temp file or a second copy',async()=>{
  const h=harness('APP-HARMONY'), capture=startVisit(h)
  h.files.set('/tmp/visit.aac','segment bytes')
  h.setTime(310000);h.event('Stop',{tempFilePath:'unifile://temp/visit.aac'});await flushCallbacks()
  h.completeCopy();await flushCallbacks()
  h.completeWrite('No space');await flushCallbacks()
  assert.equal(capture.snapshot().phase,'save-error')
  h.files.delete('/tmp/visit.aac')
  const resumed=harness('APP-HARMONY',h.files,h.storage)
  await resumed.service.recoverPendingVisitClips('other:owner',assert.fail,assert.fail)
  assert.equal(resumed.storage.size,1)
  const recovered=[]
  const finished=resumed.service.recoverPendingVisitClips(visitBinding.owner,c=>recovered.push(c),assert.fail)
  await flushCallbacks();assert.equal(resumed.copies.length,0)
  resumed.completeWrite();await finished
  assert.equal(recovered.length,1)
  assert.equal(recovered[0].activeDurationEstimateMs,300000)
  assert.equal(recovered[0].captureId,'visit')
  assert.equal(resumed.storage.size,0)
  await resumed.service.recoverPendingVisitClips(visitBinding.owner,assert.fail,assert.fail)
})
test('a real zero-byte segment is never indexed, deleted or counted after a restart',async()=>{
  const h=harness('APP-ANDROID'),capture=startVisit(h)
  h.files.set('/tmp/visit.aac','')
  h.setTime(310000);h.event('Stop',{tempFilePath:'/tmp/visit.aac'})
  await new Promise(resolve=>setTimeout(resolve,1800))
  assert.equal(capture.snapshot().phase,'save-error')
  assert.equal(capture.snapshot().missingSegment,false)
  assert.equal(await capture.retainMissing(),false)
  assert.equal(capture.snapshot().savedClip,null)
  assert.equal(h.writes.length,0);assert.equal(h.copies.length,0);assert.equal(h.storage.size,1)
  h.files.set('/tmp/visit.aac','unrelated recording')
  const resumed=harness('APP-ANDROID',h.files,h.storage)
  const warnings=[]
  await resumed.service.recoverPendingVisitClips(visitBinding.owner,assert.fail,message=>warnings.push(message))
  assert.equal(warnings.length,1);assert.equal(resumed.files.get('/tmp/visit.aac'),'unrelated recording')
  assert.equal(resumed.storage.size,1)
})
test('confirmed missing file retention checks storage and reacquires only the verified original for its visit',async()=>{
  const h=harness('APP-ANDROID'),capture=startVisit(h)
  const path='/tmp/missing.aac', bytes=new Uint8Array([1,5,8]).buffer
  h.files.set(path,bytes);h.setTime(310000);h.event('Stop',{tempFilePath:path});await flushCallbacks()
  h.files.delete(path);h.completeCopy('No such file or directory');await flushCallbacks()
  assert.equal(capture.snapshot().missingSegment,true)
  const access=h.fileSystem.access
  h.fileSystem.access=o=>o.fail({errCode:1300013})
  assert.equal(await capture.retainMissing(),false)
  h.fileSystem.access=access
  const set=h.storage.set
  h.storage.set=()=>{throw Error('quota exceeded')}
  assert.equal(await capture.retainMissing(),false)
  h.storage.set=()=>{}
  assert.equal(await capture.retainMissing(),false)
  h.storage.set=set
  h.files.set(path,bytes)
  assert.equal(await capture.retainMissing(),false)
  h.files.delete(path)
  assert.equal(await capture.retainMissing(),true)
  const journal=JSON.parse([...h.storage.values()][0])
  assert.equal(journal.retained,true)
  assert.equal(journal.clip.captureId,'visit')
  assert.equal(capture.snapshot().savedClip,null)
  capture.dispose()
  h.files.set(path,bytes)
  const resumed=harness('APP-ANDROID',h.files,h.storage)
  const recovered=[]
  const pending=resumed.service.recoverPendingVisitClips(visitBinding.owner,clip=>recovered.push(clip),assert.fail)
  await flushCallbacks();resumed.completeCopy();await flushCallbacks();resumed.completeWrite();await pending
  assert.deepEqual(recovered,[journal.clip])
  assert.equal(resumed.storage.size,0)
})
test('retained segment whose file never existed warns only once across repeated foreground recoveries',async()=>{
  const h=harness('APP-ANDROID'),capture=startVisit(h)
  const path='/tmp/never-written.aac'
  h.setTime(310000);h.event('Stop',{tempFilePath:path})
  await new Promise(resolve=>setTimeout(resolve,1800))
  assert.equal(capture.snapshot().missingSegment,true)
  assert.equal(await capture.retainMissing(),true)
  const journal=JSON.parse([...h.storage.values()][0])
  assert.equal(journal.retained,true);assert.equal(journal.digest,'')
  const warnings=[], recovered=[]
  for (let i=0;i<3;i++) {
    await h.service.recoverPendingVisitClips(visitBinding.owner,clip=>recovered.push(clip),msg=>warnings.push(msg))
  }
  assert.equal(warnings.length,1)
  assert.equal(recovered.length,0)
  assert.equal(h.storage.size,1)
})
test('a reused temporary path cannot be assigned to an older visit when the original copy failed',async()=>{
  const h=harness('APP-ANDROID'),capture=startVisit(h)
  h.files.set('/tmp/reused.aac',new Uint8Array([2,4,6]).buffer)
  h.setTime(310000);h.event('Stop',{tempFilePath:'/tmp/reused.aac'});await flushCallbacks()
  h.completeCopy('No space');await flushCallbacks();h.completeWrite('No space');await flushCallbacks()
  assert.equal(capture.snapshot().phase,'save-error')
  h.files.set('/tmp/reused.aac',new Uint8Array([2,4,8]).buffer)
  const resumed=harness('APP-ANDROID',h.files,h.storage)
  const failures=[]
  await resumed.service.recoverPendingVisitClips(visitBinding.owner,assert.fail,(_,capture)=>failures.push(capture))
  assert.deepEqual(failures,['visit'])
  assert.equal(resumed.storage.size,1);assert.equal(resumed.unlinks.length,0)
  assert.equal(resumed.copies.length,0);assert.equal(resumed.writes.length,0)
})

test('Web preview never calls native APIs or reports a successful recording', () => {
  const inaccessible = new Proxy({}, { get() { assert.fail('Web branch accessed a native API') } })
  const recording = loadService('capture.uts', false, inaccessible).createCaptureSession(() => {})
  recording.start()
  assert.equal(recording.snapshot().phase, 'unsupported')
  let error = ''
  loadService('location.uts', false, inaccessible).requestDeviceLocation(assert.fail, (message) => { error = message })
  assert.match(error, /浏览器/)
})

test('saved receipt follows asynchronous file and metadata writes; pauses do not count', async () => {
  const h = harness()
  h.session.start(); h.event('Start')
  assert.equal(h.getStartOptions().duration, 7200000)
  assert.equal(h.getStartOptions().format, 'aac')
  h.setTime(11000); h.event('Pause')
  h.setTime(21000); h.event('Resume')
  h.setTime(23000)
  await stopWithFile(h)
  assert.equal(h.session.snapshot().activeDurationEstimateMs, 3000)
  assert.equal(h.session.snapshot().phase, 'saving')
  h.completeCopy()
  assert.equal(h.session.snapshot().phase, 'saving')
  assert.ok(h.states.every((state) => state.phase !== 'saved'))
  h.completeWrite()
  assert.equal(h.session.snapshot().phase, 'saved')
  assert.equal(h.session.snapshot().temporaryPath, '')
  let clips
  h.service.loadSavedClips((value) => { clips = value }, assert.fail)
  await flushCallbacks()
  assert.equal(clips.length, 1)
  assert.equal(clips[0].activeDurationEstimateMs, 3000)
  assert.equal(h.service.savedClipPath(clips[0]), h.session.snapshot().savedPath)
})

test('an interruption does not claim automatic resume or count interrupted time', () => {
  const h = harness()
  h.session.start(); h.event('Start')
  h.setTime(11000); h.event('InterruptionBegin')
  h.setTime(30000); h.event('InterruptionEnd')
  assert.equal(h.session.snapshot().phase, 'interrupted')
  assert.equal(h.session.snapshot().activeDurationEstimateMs, 1000)
  h.session.resume()
  assert.equal(h.session.snapshot().phase, 'interrupted', 'resume waits for the native event')
  h.event('Resume')
  h.setTime(31000)
  assert.equal(h.session.snapshot().activeDurationEstimateMs, 2000)
})

test('a live visit resumes the same clip after the system releases the mic and excludes the interruption', async () => {
  const h = harness()
  let mayResume = true
  const capture = h.service.createCaptureSession(() => {}, { owner: 'tenant:user', captureId: 'visit' }, 300000, 0, true, () => mayResume)
  capture.start(); h.event('Start')
  h.setTime(11000); h.event('InterruptionBegin')
  h.setTime(20000); h.event('InterruptionEnd')
  assert.equal(h.getResumeCount(), 1)
  assert.equal(capture.snapshot().phase, 'interrupted')
  h.event('Resume'); h.setTime(22000)
  assert.equal(capture.snapshot().systemInterrupted, false)
  assert.equal(capture.snapshot().activeDurationEstimateMs, 3000)
  mayResume = false; h.event('InterruptionBegin'); h.event('InterruptionEnd')
  assert.equal(h.getResumeCount(), 1)
  capture.stop(); h.event('InterruptionEnd'); h.event('Stop', { tempFilePath: '/tmp/visit.aac' })
  await flushCallbacks(); h.completeCopy(); h.completeWrite()
  assert.equal(capture.snapshot().savedClip.interrupted, true)
  assert.equal(capture.snapshot().savedClip.activeDurationEstimateMs, 3000)
})

test('an interruption ending during an intentional pause does not restart the microphone', () => {
  const h = harness()
  const capture = h.service.createCaptureSession(() => {}, { owner: 'tenant:user', captureId: 'visit' }, 300000, 0, true, () => true)
  capture.start(); h.event('Start')
  capture.pause(); h.event('Pause')
  h.event('InterruptionBegin'); h.event('InterruptionEnd')
  assert.equal(h.getResumeCount(), 0)
  assert.equal(capture.snapshot().phase, 'paused')
})

for (const failure of ['copy', 'metadata']) {
  test(`${failure} failure keeps the temporary file and requires successful retry`, async () => {
    const h = harness()
    h.session.start(); h.event('Start')
    await stopWithFile(h)
    h.completeCopy(failure === 'copy' ? 'No space' : null)
    if (failure === 'metadata') h.completeWrite('Index write failed')
    assert.equal(h.session.snapshot().phase, 'save-error')
    assert.equal(h.session.snapshot().temporaryPath, '/tmp/capture.aac')
    assert.ok(h.states.every((state) => state.phase !== 'saved'))
    h.session.retrySave()
    await flushCallbacks()
    h.completeCopy(); h.completeWrite()
    assert.equal(h.session.snapshot().phase, 'saved')
  })
}

test('page disposal stops and saves without notifying dead UI, then removes listeners', async () => {
  const h = harness()
  h.session.start(); h.event('Start')
  const notifications = h.states.length
  h.session.dispose()
  assert.equal(h.getStopCount(), 1)
  h.event('Stop', { tempFilePath: '/tmp/disposed.aac' })
  await flushCallbacks()
  h.completeCopy(); h.completeWrite()
  assert.equal(h.session.snapshot().phase, 'saved')
  assert.equal(h.states.length, notifications)
  assert.equal(h.removed.length, 7)
})

test('quick page re-entry cannot consume the old Stop or remove the new listeners', async () => {
  const h = harness()
  h.session.start(); h.event('Start')
  const queuedOldStart = h.getListeners('Start')[0]
  h.session.dispose()
  const nextStates = []
  const next = h.service.createCaptureSession((state) => nextStates.push(state))
  assert.equal(h.getListeners('Stop').length, 1, 'creating a page must not bind another listener')
  next.start()
  assert.equal(next.snapshot().phase, 'busy')
  assert.equal(h.getStartCount(), 1)
  h.event('Stop', { tempFilePath: '/tmp/old-page.aac' })
  await flushCallbacks()
  assert.equal(next.snapshot().phase, 'busy', 'the old file was not delivered to the new session')
  assert.equal(next.snapshot().temporaryPath, '')
  h.setTime(20000)
  next.start(); h.event('Start')
  assert.equal(h.getStartCount(), 2, 'new recording can start while old file copying completes')
  const stopCount = h.getStopCount()
  queuedOldStart({})
  assert.equal(h.getStopCount(), stopCount, 'a stale disposed callback cannot stop the new owner')
  h.completeCopy(); h.completeWrite()
  assert.equal(h.getListeners('Stop').length, 1)
  assert.equal(next.snapshot().phase, 'recording')
  assert.ok(nextStates.every((state) => state.phase !== 'saved'))
  next.stop(); h.event('Stop', { tempFilePath: '/tmp/new-page.aac' })
  await flushCallbacks()
  h.completeCopy(); h.completeWrite()
  const indexes = [...h.files.entries()].filter(([name]) => name.endsWith('.json')).map(([, value]) => JSON.parse(value))
  assert.equal(indexes.length, 2)
  assert.deepEqual(indexes.map((entry) => entry.createdAt).sort(), [10000, 20000])
  assert.ok(indexes.every((entry) => entry.id.length > 0 && entry.fileName !== '.aac'))
})

test('microphone rejection before Start releases ownership so permission can be retried', () => {
  const h = harness()
  h.session.start()
  h.event('Error', { errCode: 1107601, errMsg: 'Microphone denied' })
  assert.equal(h.session.snapshot().phase, 'error')
  assert.equal(h.getListeners('Stop').length, 0)
  h.session.start(); h.event('Start')
  assert.equal(h.getStartCount(), 2)
  assert.equal(h.session.snapshot().phase, 'recording')
})

test('disposing during Start keeps ownership until a native terminal callback', () => {
  const h = harness()
  h.session.start(); h.session.dispose()
  const next = h.service.createCaptureSession(() => {})
  next.start()
  assert.equal(next.snapshot().phase, 'busy')
  h.event('Start')
  assert.equal(h.getStopCount(), 2, 'late successful Start is stopped by its disposed owner')
  h.event('Stop', { tempFilePath: '' })
  next.start(); h.event('Start')
  assert.equal(next.snapshot().phase, 'recording')
})

test('a corrupt index or missing audio does not hide intact recordings or delete evidence', async () => {
  const h = harness()
  h.session.start(); h.event('Start')
  await stopWithFile(h)
  h.completeCopy(); h.completeWrite()
  const validMetadata = JSON.parse([...h.files.entries()].find(([name]) => name.endsWith('.json'))[1])
  h.files.set('/data/rigour-capture/native.m4a', 'audio')
  h.files.set('/data/rigour-capture/native.json', JSON.stringify({ ...validMetadata, id: 'native', fileName: 'native.m4a' }))
  h.files.set('/data/rigour-capture/broken.json', '{broken')
  h.files.set('/data/rigour-capture/missing.json', JSON.stringify({ ...validMetadata, fileName: 'missing.aac' }))
  const before = h.files.size
  let clips
  let warning = ''
  h.service.loadSavedClips((value) => { clips = value }, assert.fail, (message) => { warning = message })
  await flushCallbacks()
  assert.deepEqual(Array.from(clips, clip => clip.fileName).sort(), [validMetadata.fileName, 'native.m4a'].sort())
  assert.match(warning, /损坏/)
  assert.match(warning, /不可读取/)
  assert.equal(h.files.size, before)
})

test('legacy minimum-duration sessions discard only their new temporary audio', async () => {
  const h = harness(), states = []
  const capture = h.service.createCaptureSession(state => states.push(state), { owner: 'tenant:user', captureId: 'visit' }, 300000, 30000)
  capture.start(); h.event('Start'); h.setTime(39999); capture.stop()
  h.event('Stop', { tempFilePath: '/tmp/new-short.aac' }); await flushCallbacks()
  assert.equal(capture.snapshot().phase, 'discarded')
  assert.equal(capture.snapshot().discardedClip.activeDurationEstimateMs, 29999)
  assert.equal(capture.snapshot().discardedClip.fileName, '')
  assert.deepEqual(h.unlinks, ['/tmp/new-short.aac'])
  assert.equal(h.copies.length, 0); assert.equal(h.writes.length, 0)
})
test('native visit short tails reach durable storage with the full-recording policy', async () => {
  const h = harness()
  const capture = h.service.createCaptureSession(() => {}, { owner: 'tenant:user', captureId: 'visit' }, 300000, 0)
  capture.start(); h.event('Start'); h.setTime(11500); capture.stop()
  h.event('Stop', { tempFilePath: '/tmp/tail.aac' }); await flushCallbacks()
  assert.equal(h.copies.length, 1); assert.deepEqual(h.unlinks, [])
  h.completeCopy(); h.completeWrite()
  assert.equal(capture.snapshot().phase, 'saved')
  let clips
  h.service.loadSavedClips(value => { clips = value }, assert.fail); await flushCallbacks()
  assert.equal(clips[0].activeDurationEstimateMs, 1500)
})
test('legacy thirty-second recording reaches durable storage and is not discarded', async () => {
  const h = harness()
  const capture = h.service.createCaptureSession(() => {}, { owner: 'tenant:user', captureId: 'visit' }, 300000, 30000)
  capture.start(); h.event('Start'); h.setTime(40000); capture.stop()
  h.event('Stop', { tempFilePath: '/tmp/thirty.aac' }); await flushCallbacks()
  assert.equal(h.copies.length, 1); assert.deepEqual(h.unlinks, [])
})

test('voice enrollment keeps no visit index and deletes its temporary sample on disposal', async () => {
  const h=harness(),states=[]
  const sample=h.service.createCaptureSession(s=>states.push(s),{owner:'tenant:user',captureId:'voice-profile'},30000,0,false)
  sample.start();h.event('Start');h.setTime(31000);sample.stop();h.event('Stop',{tempFilePath:'/tmp/voice.aac'})
  assert.equal(sample.snapshot().savedPath,'/tmp/voice.aac');assert.equal(h.copies.length,0);assert.equal(h.writes.length,0)
  sample.dispose();await flushCallbacks();assert.deepEqual(h.unlinks,['/tmp/voice.aac'])
})
test('a late enrollment Stop after leaving deletes audio without creating visit evidence', async () => {
  const h=harness(),sample=h.service.createCaptureSession(()=>{},null,30000,0,false)
  sample.start();h.event('Start');sample.dispose();h.event('Stop',{tempFilePath:'/tmp/late-voice.aac'})
  await flushCallbacks();assert.deepEqual(h.unlinks,['/tmp/late-voice.aac']);assert.equal(h.copies.length,0);assert.equal(h.writes.length,0)
})
