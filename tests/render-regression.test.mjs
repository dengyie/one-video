import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { psnr, regionRgb } from "../cli/lib/review/psnr.mjs";
import { frameRgb } from "../cli/lib/vision/screen.mjs";
import { ROOT } from "./helpers.mjs";

const template = join(ROOT, "template");

test("render source lint catches remote dependencies and nondeterministic frame inputs", {
  skip: !existsSync(join(template, "node_modules", "@babel", "parser")) && "run npm run setup to install the render parser",
}, async () => {
  const { lintRenderSource, lintRenderTree } = await import("../template/render-lint.mjs");
  const source = `// fetch("https://example.test");
    window.fetch(path);
    globalThis["fetch"](path);
    new XMLHttpRequest();
    Math.random?.();
    Date["now"]();
    <Img src="https://example.test/a.png" />;
    const style = \`url(https://example.test/\${name})\`;
    <svg xmlns="http://www.w3.org/2000/svg" />;
    random("seed"); staticFile("image.png"); getCurrentFrame();`;
  const issues = lintRenderSource(source, "sample.tsx");
  assert.deepEqual(issues.map((s) => Number(s.split(":")[1])), [2, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(lintRenderTree(join(template, "src")), []);
});

test("RGB PSNR rejects invalid buffers and distinguishes identical, near, and changed stills", () => {
  const before = Buffer.from([4, 100, 200]);
  assert.equal(psnr(before, before), Infinity);
  assert.ok(psnr(before, Buffer.from([6, 102, 202])) > 38);
  assert.ok(psnr(before, Buffer.from([4, 100, 255])) < 38);
  assert.throws(() => psnr(before, Buffer.alloc(1)), /equal/);
});

test("regional PSNR catches a small defect that passes the whole-frame threshold", () => {
  const baseline = Buffer.alloc(100 * 100 * 3, 100), changed = Buffer.from(baseline);
  changed.fill(200, (20 * 100 + 20) * 3, (20 * 100 + 22) * 3);
  assert.ok(psnr(changed, baseline) >= 38);
  assert.ok(psnr(regionRgb(changed, 100, [19, 19, 23, 22]), regionRgb(baseline, 100, [19, 19, 23, 22])) < 38);
});

test("bundled FFmpeg writes pixel-diff evidence from packed RGB", async () => {
  const { writeRegressionDiff } = await import("../template/render-regression.mjs");
  const dir = mkdtempSync(join(tmpdir(), "ov-regression-diff-"));
  try {
    const output = join(dir, "diff.png");
    const actual = Buffer.from([10, 0, 80, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    await writeRegressionDiff(join(dir, "diff.rgb"), output, actual, Buffer.alloc(12), 2, 2);
    assert.deepEqual((await frameRgb(output, { width: 2 })).rgb, Buffer.from([40, 0, 255, ...Array(9).fill(0)]));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("Postman keyframes match the checked-in PNG baselines", {
  skip: process.env.ONEVIDEO_RENDER_REGRESSION !== "1" && "requires Remotion, Chromium and Noto CJK; set ONEVIDEO_RENDER_REGRESSION=1",
}, async () => {
  const { postmanRegression } = await import("../template/render-regression.mjs");
  const report = await postmanRegression({ artifacts: process.env.ONEVIDEO_REGRESSION_ARTIFACTS });
  assert.equal(report.pass, true);
  assert.match(report.network.blocked, /onevideo-qc\.invalid/);
  assert.equal(report.results.find((r) => r.scene === "portrait").localAssetVisible, true);
});
