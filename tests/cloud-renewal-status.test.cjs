const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const vm = require('node:vm');

const orderId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
function route({
  user = { id: 'owner' }, build = { store_id: 'store' },
  store = { store_id: 'store', service_status: 'deleted' }, failure = false,
  order = null, receipt = null, receiptError = false,
} = {}) {
  const source = ts.transpileModule(fs.readFileSync('app/api/cloud-renewal-status/route.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;
  const mod = { exports: {} };
  let cloudCalls = 0;
  let receiptCalls = 0;
  const mocks = {
    '@/lib/supabase/server': { createClient: async () => ({
      auth: { getUser: async () => ({ data: { user }, error: null }) },
      from: () => ({ select() { return this; }, eq() { return this; }, limit() { return this; },
        maybeSingle: async () => ({ data: build, error: failure ? new Error('offline') : null }) })
    }) },
    '@/lib/paypal/webCloudRenewalStatus': { getWebCloudRenewalStore: async () => { cloudCalls++; return store; } },
    '@/lib/stripe/orders': { getOrderById: async id => { assert.equal(id, orderId); return order; } },
    '@/lib/build/appCloud': { appCloud: () => ({
      from: () => ({ select() { return this; }, eq() { return this; },
        order() { return this; }, range: async () => ({ data: [], error: null }),
        maybeSingle: async () => { receiptCalls++; return { data: receipt, error: receiptError ? new Error('offline') : null }; } })
    }) },
    '@/lib/paypal/pricing': { getPayPalCurrency: () => 'USD', getPayPalRenewAmountCents: id => ({ '30d': 4900, '90d': 13900, '180d': 26900 })[id] },
  };
  const helperSource = ts.transpileModule(fs.readFileSync('lib/payments/renewalCheckoutView.ts','utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;
  const helper = { exports: {} };
  const helperMocks = { ...mocks, 
    '@/lib/supabase/admin': { createAdminClient: () => ({
      from: () => ({select(){return this},eq(){return this},order(){return this},range:async()=>({data:[],error:null})})
    }) },
    '@/lib/paypal/renewalEnvironment': { matchesRenewalEnvironment: () => true },
    './renewalPresentation': require('../lib/payments/renewalPresentation.ts')
  };
  vm.runInNewContext(helperSource, { module: helper, exports: helper.exports,
    require: name => { if (!(name in helperMocks)) throw new Error(name); return helperMocks[name]; } });
  mocks['@/lib/payments/renewalCheckoutView'] = helper.exports;
  class RenewalRequestError extends Error {
    constructor(status, message) { super(message); this.status = status; }
  }
  mocks['@/lib/paypal/cloudRenewalCheckout'] = { RenewalRequestError };
  mocks['@/lib/paypal/cancelCloudRenewalCheckout'] = { cancelCloudRenewalCheckout: async () => {} };
  mocks['@/lib/paypal/client'] = { getPayPalOrder: async () => { throw new Error('Unexpected PayPal call'); } };
  mocks['@/lib/paypal/completeOrder'] = { completePayPalOrder: async () => {} };
  mocks['@/lib/paypal/renewalEnvironment'] = { matchesRenewalEnvironment: () => true };
  mocks['@/lib/payments/renewalPaymentRecovery'] = { closeCloudHold: async () => {} };
  mocks['@/lib/payments/renewalPaymentState'] = { userCanCancelRenewal: () => false };
  const statusSource = ts.transpileModule(fs.readFileSync('lib/paypal/cloudRenewalOrderStatus.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS }
  }).outputText;
  const statusModule = { exports: {} };
  vm.runInNewContext(statusSource, { module: statusModule, exports: statusModule.exports,
    require: name => { if (!(name in mocks)) throw new Error(name); return mocks[name]; } });
  mocks['@/lib/paypal/cloudRenewalOrderStatus'] = statusModule.exports;
  vm.runInNewContext(source, { module: mod, exports: mod.exports, Response, URL,
    require: name => { if (!(name in mocks)) throw new Error(name); return mocks[name]; } });
  return { get: mod.exports.GET, calls: () => cloudCalls, receipts: () => receiptCalls };
}
const request = (id = '') => new Request('https://web.test/api/cloud-renewal-status?storeId=store' + (id ? '&orderId=' + id : ''));

test('status requires a signed-in owner before reading cloud data', async () => {
  for (const [options, code] of [[{ user: null }, 401], [{ build: null }, 403], [{ failure: true }, 503]]) {
    const r = route(options);
    assert.equal((await r.get(request())).status, code);
    assert.equal(r.calls(), 0);
  }
});
test('owner can view deleted status without authorizing payment', async () => {
  const r = route();
  const response = await r.get(request());
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.store.service_status, 'deleted');
  assert.equal(body.periods.length, 3);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(r.calls(), 1);
});
test('order status requires matching owner, store and renewal kind', async () => {
  const valid = { user_id: 'owner', store_id: 'store', order_kind: 'renew_cloud', status: 'processed' };
  for (const change of [{ user_id: 'other' }, { store_id: 'other' }, { order_kind: 'generate_app' }]) {
    const r = route({ order: { ...valid, ...change } });
    assert.equal((await r.get(request(orderId))).status, 404);
    assert.equal(r.receipts(), 0);
  }
  assert.equal((await route().get(request('invalid'))).status, 400);
});
test('only a processed order with an unreversed receipt is fulfilled', async () => {
  const order = { id: orderId, user_id:'owner', store_id:'store', order_kind:'renew_cloud', status:'processed', renew_id:'30d', paid_at:'2026-12-31T00:00:00Z', stripe_payment_intent_id:'CAPTURE' };
  const matching = { order_id: orderId, store_id: 'store', renew_id:'30d', applied_at:'2026-12-31T00:01:00Z' };
  for (const [receipt, fulfilled] of [[null, false], [{ ...matching, reversed_at: '2026-01-01' }, false], [{ ...matching, reversed_at: null }, true]]) {
    const response = await route({ order, receipt }).get(request(orderId));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).fulfilled, fulfilled);
  }
  assert.equal((await route({ order, receiptError: true }).get(request(orderId))).status, 503);
});
