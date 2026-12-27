const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const vm = require("node:vm");
const source = ts.transpileModule(fs.readFileSync("lib/paypal/client.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const exportsObject = {};
vm.runInNewContext(source, { exports: exportsObject, require: () => ({}), Date });
const { readPayPalPaidAt } = exportsObject;
test("使用平台支付时间，拒绝缺失、无效或异常未来时间", () => {
  const now = Date.parse("2026-12-27T10:00:00Z");
  assert.equal(readPayPalPaidAt({ create_time: "2026-12-27T08:00:00Z", update_time: "2026-12-27T09:00:00Z" }, now), "2026-12-27T09:00:00.000Z");
  assert.equal(readPayPalPaidAt({ create_time: "2026-12-27T08:00:00Z" }, now), "2026-12-27T08:00:00.000Z");
  assert.throws(() => readPayPalPaidAt({}, now), /missing or invalid/);
  assert.throws(() => readPayPalPaidAt({ update_time: "2027-01-01T00:00:00Z" }, now), /missing or invalid/);
  assert.equal(readPayPalPaidAt({ update_time: "2026-12-27T10:01:00Z" }, now), "2026-12-27T10:00:00.000Z");
});
