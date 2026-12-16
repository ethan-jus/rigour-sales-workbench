const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('iOS 页面及共享组件不再直接生成异步 UniImageComponent', () => {
  const files = ['pages', 'components'].flatMap(folder =>
    fs.readdirSync('app/' + folder, { recursive: true }).filter(name => name.endsWith('.uvue'))
      .map(name => path.join('app', folder, name)))
  const wrapper = 'app/components/work-image/work-image.uvue'
  const bypass = files.filter(file => file !== wrapper && /<image\b/.test(fs.readFileSync(file, 'utf8')))
  assert.deepEqual(bypass, [])
  const source = fs.readFileSync(wrapper, 'utf8')
  assert.match(source, /#ifdef APP-IOS[\s\S]*<native-view/)
  assert.match(source, /#ifndef APP-IOS[\s\S]*<image\b/)
  assert.match(source, /onBeforeUnmount/)
})

test('换图与卸载后迟到的结果不能写回旧视图', { skip: process.platform !== 'darwin' }, () => {
  const { execFileSync } = require('node:child_process')
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'work-image-'))
  try {
    const swift = fs.readFileSync('app/uni_modules/rigour-image/utssdk/app-ios/WorkImageView.swift', 'utf8')
    const mocks = fs.readFileSync('scripts/ios-image-test/mocks.swift', 'utf8')
    const scenarios = fs.readFileSync('scripts/ios-image-test/scenarios.swift', 'utf8')
    const file = path.join(dir, 'main.swift')
    fs.writeFileSync(file, [mocks, swift.replace(/^import .*$/gm, ''), scenarios].join('\n'))
    execFileSync('xcrun', ['swift', file])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
