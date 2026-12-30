const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const ts = require("typescript");
const sharp = require("sharp");

const source = ts.transpileModule(fs.readFileSync("lib/pwa/iconProcessing.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText;
const compiled = { exports: {} };
new Function("require", "module", "exports", source)(require, compiled, compiled.exports);
const { renderPwaIconPng, optimizeIconPng } = compiled.exports;

test("ordinary and maskable icons retain dimensions and correct transparency", async () => {
  const input = await sharp({ create: { width: 512, height: 512, channels: 4,
    background: { r: 200, g: 30, b: 40, alpha: 0.5 } } }).png().toBuffer();
  for (const size of [180, 192, 512]) {
    for (const maskable of [false, true]) {
      const output = await renderPwaIconPng({ sourceBytes: input, size, maskable });
      const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      assert.equal(info.width, size);
      assert.equal(info.height, size);
      if (maskable) {
        assert.deepEqual([...data.subarray(0, 4)], [255, 255, 255, 255]);
        assert.equal(data[(Math.floor(size / 2) * size + Math.floor(size / 2)) * 4 + 3], 255);
      } else {
        assert.ok(data[3] > 0 && data[3] < 255);
      }
    }
  }
});

test("optimization never chooses a larger encoding than the lossless result", async () => {
  const size = 512;
  const pixels = Buffer.alloc(size * size * 3);
  let seed = 42;
  for (let i = 0; i < pixels.length; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    pixels[i] = seed >>> 24;
  }
  const input = await sharp(pixels, { raw: { width: size, height: size, channels: 3 } }).png().toBuffer();
  const lossless = await sharp(input).png({ compressionLevel: 9, adaptiveFiltering: true }).toBuffer();
  const output = await optimizeIconPng(input, size);
  assert.ok(output.length <= lossless.length);
  assert.equal((await sharp(output).metadata()).width, size);
});
