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
const orders = load("lib/payments/adminOrders.ts");
const safety = load("lib/payments/orderSafety.ts");
const policy = load("lib/payments/renewalPresentation.ts");
const { getAdminOrderActions } = load("lib/payments/adminOrderActions.ts", {
  "./adminOrders": orders, "./orderSafety": safety, "./renewalPresentation": policy,
});
const base = {
  order_kind: "renew_cloud", status: "manual_review_required", paid_at: "2026-12-01T00:00:00Z",
  price_id: "paypal:renew_cloud:30d", stripe_payment_intent_id: "CAPTURE1", fulfillment_state: "missing",
};
const actions = overrides => {
  const { canRenew, canRefund, otherRetry } = getAdminOrderActions({ ...base, ...overrides });
  return [canRenew, canRefund, otherRetry];
};
test("已付款且权益确认缺失时允许续期和退款", () => {
  assert.deepEqual(actions({}), [true, true, null]);
});
test("已发放可补写或退款，已完成只允许退款", () => {
  assert.deepEqual(actions({ fulfillment_state: "applied", renewal_applied_at: "date", reversal_eligible: true }), [false, true, "finalize"]);
  assert.deepEqual(actions({ status: "processed", fulfillment_state: "applied", renewal_applied_at: "date", reversal_eligible: true }), [false, true, null]);
  assert.deepEqual(actions({ status: "processed", fulfillment_state: "applied", renewal_applied_at: "date", reversal_eligible: false }), [false, false, null]);
});
test("未知权益、未付款、处理中及退款标记禁止重复操作", () => {
  for (const value of [{ fulfillment_state: "unknown" }, { fulfillment_state: "reversed" },
    { paid_at: null }, { status: "processing" }, { status: "failed", compensation_status: "pending_retry" }, { status: "refund_pending" }, { status: "refunded" },
    { refund_started_at: "date" }, { provider_refund_id: "refund" }, { stripe_refund_id: "refund" }]) {
    assert.deepEqual(actions(value), [false, false, null]);
  }
});
test("历史生成订单保留原重试和补写入口", () => {
  assert.deepEqual(actions({ order_kind: "generate_app" }), [false, true, "retry"]);
  assert.deepEqual(actions({ order_kind: "generate_app", build_started_at: "date" }), [false, false, "finalize"]);
});
