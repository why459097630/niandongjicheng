const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const vm = require('node:vm')

function setup({ reserve = true, provision = true, generate = true, activationFailures = 0 } = {}) {
  const calls = []
  const provisionCalls = []
  const source = ts.transpileModule(fs.readFileSync('lib/build/generateFreeHub.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  const module = { exports: {} }
  const mocks = {
    'node:crypto': { randomUUID: () => 'request' },
    '@/lib/build/appCloud': { cloudRpc: async (name, args) => {
      calls.push([name, args])
      if (name === 'ndjc_reserve_generation') return reserve
      if (name === 'ndjc_activate_store' && activationFailures-- > 0) throw new Error('temporary')
    } },
    '@/lib/build/provisionStore': { provisionStore: async input => {
      provisionCalls.push(input)
      return provision ? { ok: true, storeId: 'store_000001' } : { ok: false, error: 'bad password' }
    } },
    '@/lib/build/storage': { insertOperationLog: async () => {} },
    '@/lib/pwa/startPwaGeneration': { createRunId: () => 'run', startPwaGeneration: async () => generate ? { ok: true, runId: 'run' } : { ok: false, error: 'failed' } }
  }
  vm.runInNewContext(source, { module, exports: module.exports, Date, console, require: name => {
    if (!(name in mocks)) throw new Error(name)
    return mocks[name]
  } })
  return { ...module.exports, calls, provisionCalls }
}
const user = { id: 'user', email: 'merchant@example.com', email_confirmed_at: 'now', app_metadata: { provider: 'google' } }
const web = { from: () => ({ select() { return this }, eq() { return this }, not() { return this },
  gte() { return this }, async limit() { return { data: [], error: null } } }) }
const input = { appName: 'Shop', module: 'feature-showcase', uiPack: 'pack', plan: 'free', adminName: user.email, adminPassword: 'password' }
test('only verified Google admin is exempt', () => {
  const { isGenerationAdmin } = setup()
  assert.equal(isGenerationAdmin({ ...user, email: 'whywhy9264@gmail.com' }), true)
  assert.equal(isGenerationAdmin({ ...user, email: 'whywhy9264@gmail.com', email_confirmed_at: null }), false)
  assert.equal(isGenerationAdmin(user), false)
})
test('reservation is attached and activated, with safe activation retry', async () => {
  const t = setup({ activationFailures: 1 })
  assert.equal((await t.generateFreeHub(web, user, input)).storeId, 'store_000001')
  assert.deepEqual(t.calls.map(x => x[0]), ['ndjc_reserve_generation','ndjc_attach_generation','ndjc_activate_store','ndjc_activate_store'])
})
test('quota and identity are enforced; failed generation releases reservation', async () => {
  let t = setup({ reserve: false })
  await assert.rejects(t.generateFreeHub(web, user, input), e => e.status === 429)
  t = setup()
  await assert.rejects(t.generateFreeHub(web, user, { ...input, adminName: 'invalid' }), e => e.status === 400)
  assert.equal(t.calls.length, 0)
  t = setup({ generate: false })
  await assert.rejects(t.generateFreeHub(web, user, input))
  assert.equal(t.calls.at(-1)[0], 'ndjc_abort_generation')
})

test('a different PWA admin email keeps the Web account quota identity', async () => {
  const t = setup()
  await t.generateFreeHub(web, user, { ...input, adminName: '  Shop@Example.com  ' })
  assert.equal(t.provisionCalls[0].adminName, 'shop@example.com')
  assert.equal(t.calls[0][1].p_user_id, user.id)
})

test('unverified Web accounts cannot generate with a different admin email', async () => {
  const t = setup()
  await assert.rejects(t.generateFreeHub(web, { ...user, email_confirmed_at: null },
    { ...input, adminName: 'shop@example.com' }), e => e.status === 401)
  assert.equal(t.calls.length, 0)
})
