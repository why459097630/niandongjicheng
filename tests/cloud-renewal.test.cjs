const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const vm = require('node:vm')

function loadModule(file, mocks) {
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 }
  }).outputText
  const module = { exports: {} }
  vm.runInNewContext(source, {
    module, exports: module.exports, Date,
    process: { env: { APP_CLOUD_SUPABASE_URL: 'https://cloud.test', APP_CLOUD_SUPABASE_SECRET_KEY: 'test' } },
    require: name => {
      if (!(name in mocks)) throw new Error('Unexpected import ' + name)
      return mocks[name]
    }
  }, { filename: file })
  return module.exports
}
class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status }
}
function authorization({ user = { id: 'auth-user' }, membership = { store_id: 'store' }, store = { plan_type: 'standard', service_status: 'active' }, builds = [{ user_id: 'web-user', plan: 'free' }] } = {}) {
  const cloud = {
    auth: { getUser: async () => ({ data: { user }, error: user ? null : new Error('invalid') }) },
    from: table => ({ select() { return this }, eq() { return this },
      async maybeSingle() { return { data: table === 'stores' ? store : membership, error: null } } })
  }
  const admin = { from() { return { select() { return this }, eq() { return this }, async limit() { return { data: builds, error: null } } } } }
  return loadModule('lib/paypal/merchantCloudRenewal.ts', {
    '@supabase/supabase-js': { createClient: () => cloud },
    '@/lib/supabase/admin': { createAdminClient: () => admin },
    '@/lib/paypal/cloudRenewalCheckout': { RenewalRequestError: RequestError }
  }).authorizeMerchantRenewal
}
test('all store types can renew with a verified membership and unique Web owner', async () => {
  for (const plan_type of ['standard', 'trial', 'paid']) {
    const result = await authorization({ store: { plan_type, service_status: 'active' } })('token', 'store')
    assert.equal(result.userId, 'web-user')
  }
})
test('renewal rejects unverified, foreign, deleted and ambiguous stores', async () => {
  for (const options of [
    { user: null }, { user: { id: 'anon', is_anonymous: true } }, { membership: null },
    { store: { service_status: 'deleted' } },
    { store: { service_status: 'read_only', delete_at: '2000-01-01' } },
    { builds: [] }, { builds: [{ user_id: 'a' }, { user_id: 'b' }] }
  ]) await assert.rejects(authorization(options)('token', 'store'))
  await assert.rejects(authorization()('', 'store'))
  assert.equal((await authorization({ store: { service_status: 'read_only', delete_at: '2000-01-01' } })('token', 'store', true)).userId, 'web-user')
})

test('status and quote can read deleted stores without allowing checkout', async () => {
  const authorize = authorization({ store: { service_status: 'deleted' } })
  assert.equal((await authorize('token', 'store', true)).store.service_status, 'deleted')
  await assert.rejects(authorize('token', 'store'))
  await assert.rejects(authorization({ store: { service_status: 'unknown' } })('token', 'store'))
})
