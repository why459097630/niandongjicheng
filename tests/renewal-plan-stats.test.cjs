const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const vm = require("node:vm");

function load(file, imports = {}) {
  const source = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText;
  const module = { exports: {} };
  vm.runInNewContext(source, { module, exports: module.exports, Date,
    require: name => { if (!(name in imports)) throw Error(name); return imports[name]; } });
  return module.exports;
}
const types = load("lib/admin/businessTypes.ts");
const { summarizeRenewalPlans } = load("lib/admin/renewalPlanStats.ts", { "./businessTypes": types });
const bounds = { today: 3000, "7d": 2000, "30d": 1000, all: 0 };
const order = (user, plan, at, extra = {}) => ({
  user_id: user, renew_id: plan, order_kind: "renew_cloud", status: "processed",
  amount_total: 4900, currency: "usd", paid_at: new Date(at).toISOString(),
  processed_at: null, created_at: new Date(at).toISOString(), ...extra,
});
const plain = value => JSON.parse(JSON.stringify(value));

test("套餐人数按账号和期间去重，收入按订单累计并分币种", () => {
  const result = plain(summarizeRenewalPlans([
    order("a", "30d", 3000), order("a", "30d", 3100),
    order("b", "30d", 2000, { currency: "eur", amount_total: 1000 }),
    order("a", "90d", 1000, { amount_total: 13900 }),
    order("c", "180d", 999, { amount_total: 26900 }),
  ], bounds));
  assert.deepEqual(result["30d"].accounts, { today: 1, "7d": 2, "30d": 2, all: 2 });
  assert.deepEqual(result["30d"].revenue, { USD: 9800, EUR: 1000 });
  assert.deepEqual(result["90d"].accounts, { today: 0, "7d": 0, "30d": 1, all: 1 });
  assert.equal(result["180d"].accounts.all, 1);
  assert.equal(result["180d"].accounts["30d"], 0);
});

test("排除退款、其他订单、未知套餐和无效时间，支持支付时间回退", () => {
  const result = plain(summarizeRenewalPlans([
    order("a", "30d", 3000, { status: "refunded" }),
    order("b", "30d", 3000, { status: "refund_pending" }),
    order("c", "30d", 3000, { order_kind: "generate_app" }),
    order("d", null, 3000), order("e", "unknown", 3000),
    order("f", "90d", 3000, { paid_at: "invalid" }),
    order("g", "180d", 3000, { paid_at: null, processed_at: new Date(2000).toISOString() }),
  ], bounds));
  assert.equal(result["30d"].accounts.all, 0);
  assert.equal(result["90d"].accounts.all, 0);
  assert.equal(result["180d"].accounts.today, 0);
  assert.equal(result["180d"].accounts["7d"], 1);
});
