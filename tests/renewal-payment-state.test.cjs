const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const vm = require("node:vm");
const source = ts.transpileModule(fs.readFileSync("lib/payments/renewalPaymentState.ts","utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const moduleExports = {};
vm.runInNewContext(source, { exports: moduleExports });
const { unpaidCheckoutCanClose: close } = moduleExports;
const provider = (status, ...captures) => ({ status, purchase_units: [{ payments: { captures: captures.map(status => ({ status })) } }] });
test("未尝试扣款的过期订单可以关闭，已尝试且结果未知必须保留", () => {
  assert.equal(close(provider("APPROVED"), false), true);
  for (const status of ["APPROVED","CREATED","PAYER_ACTION_REQUIRED","UNKNOWN"]) assert.equal(close(provider(status), true), false);
  assert.equal(close(provider("VOIDED"), true), true);
});
test("已完成、待处理、退款或混合捕获不可按未付款释放", () => {
  for (const status of ["COMPLETED","PENDING","REFUNDED","PARTIALLY_REFUNDED","REVERSED"]) {
    assert.equal(close(provider("COMPLETED", status), true), false);
    assert.equal(close(provider("VOIDED", status), true), false);
  }
  assert.equal(close(provider("COMPLETED","DECLINED"), true), true);
  assert.equal(close(provider("COMPLETED","DECLINED","COMPLETED"), true), false);
  assert.equal(close(provider("COMPLETED"), false), false);
});
