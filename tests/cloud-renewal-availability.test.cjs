const DOMAIN_PATH = 'lib/paypal/cloudRenewalDomain.ts'
const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const vm = require('node:vm')
const code = ts.transpileModule(fs.readFileSync(DOMAIN_PATH, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS }
}).outputText
const mod = { exports: {} }
vm.runInNewContext(code, { module: mod, exports: mod.exports, Date, URL })
const { renewalAvailability, estimateRenewalEnd } = mod.exports
const now = Date.parse('2027-01-01T12:00:00Z')
test('renewal availability follows expiry and deletion boundaries', () => {
  const cases = [
    ['active', '2027-02-01T12:00:00Z', null, 'scheduled'],
    ['active', '2027-01-01T12:00:00Z', null, 'payment'],
    ['read_only', '2026-12-31T12:00:00Z', '2027-01-02T12:00:00Z', 'payment'],
    ['active', null, null, 'payment'],
    ['deleted', '2027-02-01T12:00:00Z', null, 'unavailable'],
    ['read_only', '2026-12-31T12:00:00Z', '2027-01-01T12:00:00Z', 'unavailable'],
    [null, null, null, 'unknown']
  ]
  for (const [status, end, deletion, expected] of cases) {
    assert.equal(renewalAvailability(status, end, deletion, now), expected)
  }
})
test('renewal estimates use 24-hour days and the later base', () => {
  assert.equal(estimateRenewalEnd('2026-12-31T12:00:00Z', 30, now), '2027-01-31T12:00:00.000Z')
  assert.equal(estimateRenewalEnd('2027-03-13T12:00:00-05:00', 1, now), '2027-03-14T17:00:00.000Z')
  assert.equal(estimateRenewalEnd(null, 30, now), '2027-01-31T12:00:00.000Z')
})

test('remaining days use elapsed 24-hour periods rounded up', () => {
  const { cloudDaysRemaining } = mod.exports
  for (const [offset, expected] of [[-1, 0], [0, 0], [1, 1], [86400000, 1],
    [86400001, 2], [11.5 * 86400000, 12]]) {
    assert.equal(cloudDaysRemaining(new Date(now + offset).toISOString(), now), expected)
  }
  assert.equal(cloudDaysRemaining(null, now), null)
  assert.equal(cloudDaysRemaining('invalid', now), null)
})
