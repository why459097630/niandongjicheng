const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

function route({ user = { id: 'owner' }, build = { store_id: 'store' }, store = { store_id: 'store', service_status: 'deleted' }, failure = false } = {}) {
  const source = ts.transpileModule(fs.readFileSync('app/api/cloud-renewal-status/route.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;
  const mod = { exports: {} };
  let cloudCalls = 0;
  const mocks = {
    '@/lib/supabase/server': { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user }, error: null }) },
      from: () => ({ select() { return this; }, eq() { return this; }, limit() { return this; },
        maybeSingle: async () => ({ data: build, error: failure ? new Error('offline') : null }) })
    }) },
    '@/lib/paypal/webCloudRenewalStatus': { getWebCloudRenewalStore: async () => { cloudCalls++; return store; } }
  };
  vm.runInNewContext(source, { module: mod, exports: mod.exports, Response, URL,
    require: name => { if (!(name in mocks)) throw new Error(name); return mocks[name]; } });
  return { get: mod.exports.GET, calls: () => cloudCalls };
}

test('status requires a signed-in owner before reading cloud data', async () => {
  for (const [options, code] of [[{ user: null }, 401], [{ build: null }, 403], [{ failure: true }, 503]]) {
    const r = route(options);
    const response = await r.get(new Request('https://web.test/api/cloud-renewal-status?storeId=store'));
    assert.equal(response.status, code);
    assert.equal(r.calls(), 0);
  }
});
test('owner can view deleted status without authorizing payment', async () => {
  const r = route();
  const response = await r.get(new Request('https://web.test/api/cloud-renewal-status?storeId=store'));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).store.service_status, 'deleted');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(r.calls(), 1);
});
