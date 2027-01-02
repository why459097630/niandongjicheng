const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const QRCode = require("qrcode");
const sharp = require("sharp");

const source = ts.transpileModule(fs.readFileSync("lib/pwa/createPrintableQrPoster.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const compiled = { exports: {} };
new Function("require", "module", "exports", source)(require, compiled, compiled.exports);
const { createPrintableQrPoster } = compiled.exports;

test("Chinese business names render distinct poster titles", async () => {
  const qrCodeBuffer = await QRCode.toBuffer("https://example.com/pwa/store_000002");
  const first = await createPrintableQrPoster({ businessName: "福州美甲", qrCodeBuffer });
  const second = await createPrintableQrPoster({ businessName: "上海美发", qrCodeBuffer });
  const crop = image => sharp(image).extract({ left: 0, top: 240, width: 1080, height: 130 }).raw().toBuffer();
  assert.notDeepEqual(await crop(first), await crop(second));
  const metadata = await sharp(first).metadata();
  assert.equal(metadata.width, 1080);
  assert.equal(metadata.height, 1600);
});

test("long mixed-language names and XML characters render successfully", async () => {
  const qrCodeBuffer = await QRCode.toBuffer("https://example.com/pwa/store_000002");
  const image = await createPrintableQrPoster({
    businessName: "福州美甲工作室 & <Beauty Studio> ".repeat(4),
    qrCodeBuffer,
  });
  assert.equal((await sharp(image).metadata()).format, "png");
});
