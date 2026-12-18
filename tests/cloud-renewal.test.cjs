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
    module, exports: module.exports, process: { env: { APP_CLOUD_SUPABASE_URL: 'https://cloud.test', APP_CLOUD_SUPABASE_SECRET_KEY: 'test' } },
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
function authorization({ user = { id: 'auth-user' }, membership = { store_id: 'store' }, store = { plan_type: 'paid', service_status: 'active' }, builds = [{ user_id: 'web-user', plan: 'pro' }] } = {}) {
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
test('renewal requires an authenticated active store membership and paid build', async () => {
  const result = await authorization()('token', 'store')
  assert.equal(result.userId, 'web-user')
  for (const options of [
    { user: null }, { user: { id: 'anon', is_anonymous: true } }, { membership: null },
    { store: { plan_type: 'trial', service_status: 'active' } },
    { store: { plan_type: 'paid', service_status: 'deleted' } },
    { store: { plan_type: 'paid', service_status: 'read_only', delete_at: '2000-01-01' } },
    { builds: [] }, { builds: [{ user_id: 'a', plan: 'pro' }, { user_id: 'b', plan: 'pro' }] }
  ]) await assert.rejects(authorization(options)('token', 'store'))
  await assert.rejects(authorization()('', 'store'))
})
