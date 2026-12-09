// Check the JS shipped to iOS. UTS source tests run before HBuilder rewrites local bindings.
const assert = require('node:assert/strict')
const path = require('node:path')
const ts = require('typescript')

const file = process.argv[2]
assert.ok(file, 'Pass the app-service.js from the Release xcarchive')
const filename = path.resolve(file)
const program = ts.createProgram([filename], { allowJs: true, noLib: true, noResolve: true })
const source = program.getSourceFile(filename)
assert.ok(source, 'Release bundle is missing')
const checker = program.getTypeChecker()
let checked = 0

function inspect(node) {
  if (ts.isObjectLiteralExpression(node)) {
    const fields = new Map(node.properties.filter(ts.isPropertyAssignment)
      .map(field => [field.name.getText(source), field.initializer]))
    if (['priorSessionId', 'priorPeriod', 'path', 'command'].every(key => fields.has(key))) {
      for (const key of ['path', 'command']) {
        const value = fields.get(key)
        if (!ts.isIdentifier(value)) continue
        const declaration = checker.getSymbolAtLocation(value)?.valueDeclaration
        assert.ok(declaration && declaration.end <= value.getStart(source),
          'iOS punch draft reads ' + key + ' before initialization in the Release bundle')
      }
      checked++
    }
  }
  ts.forEachChild(node, inspect)
}
inspect(source)
assert.ok(checked > 0, 'No attendance draft found in the Release bundle')
console.log('Verified iOS Release attendance draft bindings:', checked)
